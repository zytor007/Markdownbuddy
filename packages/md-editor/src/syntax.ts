/**
 * 编辑内核的**中性语法节点形状**。纯数据，能在裸 Node 里跑。
 *
 * ## 为什么要有这一层，而不是直接吃 CodeMirror 的 `Tree`
 *
 * `docs/02` §4.3 的装饰流程第一步是 `syntaxTree(state)` —— 那是 CodeMirror 的
 * Lezer 树。但本包（`md-editor`）的定位是**零 CodeMirror、零 DOM 依赖**：
 *
 * 1. **判据要能在裸 Node 里跑。** CM 的装饰系统几乎无法在无浏览器环境里断言
 *    （`DecorationSet` / `EditorView` 都要真 DOM）。如果装饰计划直接吃 `Tree`，
 *    这一层的断言就**全部**会退化成替身测试 —— 而替身测不出"区间算错了"。
 * 2. **"区间计算"与"装饰渲染"是两件事。** 前者是纯算术（`from` / `to` / 合并 /
 *    裁剪），后者才需要 CM 的类型。把它们混在一起，等于让"算错了"这件事
 *    只能在真机上被发现。
 *
 * 于是这里定义一个**结构等价的最小形状**：`{ name, from, to, children }`。
 * 应用层（`apps/desktop/src/editor/`）负责把 Lezer 树转成它 —— 那个转换是
 * 一次平凡的遍历，且它的正确性有一条**用真语法树**的用例守着
 * （`syntax.test.ts` 里那条"真实语法树能转成中性形状"，见 `kinds.ts` 头注）。
 *
 * ## ⚠️ 为什么不直接用 `unknown` 或泛型
 *
 * 用泛型（`SyntaxNode<T>`）看起来更"零假设"，但它会把类型参数一路传染到
 * `plan.ts` / `invariants.ts` / 每一条测试上，而那些模块**一个字段都不多要**。
 * 用一个具体的窄接口，好处是"这一层只认识这四个字段"这件事**写在类型里** ——
 * 将来有人想在这里塞 CM 的 `node.type` 或 `node.tree`，`tsc` 会先拦住他。
 */

/** 源码里的一段区间。**半开区间** `[from, to)`，与 CodeMirror 一致。 */
export interface SourceRange {
  readonly from: number;
  readonly to: number;
}

/**
 * 一个语法节点。**只有渲染决策用得着的四个字段**。
 *
 * * `name` —— 节点类型名（Lezer 的 `node.name`，如 `ATXHeading1` / `Emphasis`）。
 *   它是查 `DECORATION_KINDS` 的键，也是**唯一**一个字符串字段。
 * * `from` / `to` —— 半开区间，坐标是**源码字符偏移**（与 CM 的 `state.doc` 一致）。
 * * `children` —— 子节点，**按源码顺序**。
 *
 * ⚠️ **刻意没有 `parent`**：加上它会让这个结构变成一张有环的图（`JSON.stringify`
 * 直接爆），而计划器只需要自顶向下走一遍。需要"往上找"的规则（比如"这个
 * `EmphasisMark` 属于哪个 `Emphasis`"）在遍历时用**栈**记，不往节点里塞。
 */
export interface SyntaxNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly children: readonly SyntaxNode[];
}

/**
 * 前序遍历。**访问函数返回 `false` 表示不再往下走这个子树**。
 *
 * 返回 `false` 的用途很具体：`Document` 之下的 `Paragraph` 整段在视口外时，
 * 它的子节点一个都不用看（§4.3 第 2 步"只遍历 `visibleRanges` 内的节点"
 * 在树上的落法）—— 见 `plan.ts` 的 `collectCandidates`。
 *
 * ⚠️ 遍历顺序是**前序**（父在子前），这不是随便定的：合并规则要求"外层先入列、
 * 内层后入列"，这样"同 kind 且重叠 → 合并"才会把外层与内层合成一条而不是
 * 让内层把外层截断。
 */
export function walkSyntax(
  root: SyntaxNode,
  visit: (node: SyntaxNode) => boolean | void,
): void {
  if (visit(root) === false) {
    return;
  }
  for (const child of root.children) {
    walkSyntax(child, visit);
  }
}

/**
 * 两个**半开**区间是否相交。
 *
 * ⚠️ 这里与项目里 `virtual/` 那条"补偿判据用**闭**区间"的口径**不同**，
 * 而且两者都不能改：
 *
 * * 这里判的是"两个字符区间有没有共同字符"，半开是自然口径 ——
 *   `[0,2)` 与 `[2,4)` 没有共同字符，不该算相交；
 * * `virtual/` 判的是"滚动位置有没有落在某个块的可见范围内"，那是**闭**区间
 *   （位置 `2` 同时属于第 1 块与第 2 块的边界）。
 *
 * 把两处统一成一种，一定会有一处错，而错的症状分别是"相邻装饰被误合并"
 * 与"边界块漏渲染" —— 都不报错。所以这里**刻意**用 `from < other.to && to > other.from`，
 * 并在 `syntax.test.ts` 里用"紧挨着的两段不算相交"钉住它。
 */
export function rangesIntersect(a: SourceRange, b: SourceRange): boolean {
  return a.from < b.to && a.to > b.from;
}

/**
 * 区间是否**完全包含**另一个区间（半开口径，边界相等算包含）。
 *
 * 用于 `lineRoleProfile`（"这条块级装饰盖住了整行吗"）与 `plan.ts` 的
 * "这个候选在不在某个可见范围里"。
 */
export function rangeContains(outer: SourceRange, inner: SourceRange): boolean {
  return outer.from <= inner.from && outer.to >= inner.to;
}
