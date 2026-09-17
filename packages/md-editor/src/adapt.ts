/**
 * 把上游语法树转成**中性形状**。纯数据 —— 用**结构等价**的接口接住，
 * 不 import `@lezer/common`。
 *
 * ## 为什么不直接 `import { type SyntaxNode } from '@lezer/common'`
 *
 * 那样本包就会多一个**运行时依赖**（类型导入在 `verbatimModuleSyntax` 下会被
 * 擦掉，但 `import type` 仍然让 `tsc` 要求那个包在 `node_modules` 里 ——
 * 也就是说它得进 `devDependencies` 甚至 `dependencies`）。
 * 本包的定位是"零依赖的纯数据层"，而它真正需要的只是**四个字段**。
 *
 * 于是这里声明一个**结构等价**的最小接口（`name` / `from` / `to` /
 * `firstChild` / `nextSibling`），任何满足它的东西都能传进来：
 * `@lezer/common` 的 `Tree`、测试里手搭的假树、将来换了别的语法引擎。
 * 这是项目里反复用的同一种手法（`HighlightSource` / `GraphRenderSource` /
 * `MathRenderer` 都是"只声明用得到的形状"）。
 *
 * ## 这条转换在**生产路径**上，不在测试里
 *
 * 应用层（`apps/desktop/src/editor/`）每帧都调它。所以它不能被写成"测试专用"——
 * 工作约定 21 那条（"测试不许跑在生产不走的路径上"）在这里是**反着用**的：
 * 正因为生产要调它，测试才必须用**真语法树**喂它（`kinds.test.ts` 与
 * `plan.test.ts` 都是拿 `@lezer/markdown` 真解析出来的树调这个函数）。
 *
 * ⚠️ 子节点**只走 `firstChild` / `nextSibling`**，不用 `node.children`
 * （后者在 Lezer 里是带具名/匿名标记的数组，口径不同）。
 */

import { type SyntaxNode } from './syntax.ts';

/**
 * Lezer 语法节点的**结构等价形状**（只取本层用得到的五个成员）。
 */
export interface TreeLikeNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly firstChild: TreeLikeNode | null;
  readonly nextSibling: TreeLikeNode | null;
}

/**
 * 转换。**递归 + 兄弟链**：Lezer 的树是"首子 + 兄弟链"表示，
 * 而 `SyntaxNode.children` 是数组。
 *
 * 兄弟链可能很深（一个文档的顶层块有几十个），但那是**兄弟**不是嵌套 ——
 * 用 `while` 走兄弟、用递归走层级，深度只与"块的嵌套层数"有关（个位数）。
 * 写成全递归会让深文档（几百个顶层块）把调用栈吃掉。
 */
export function fromLezerTree(top: TreeLikeNode): SyntaxNode {
  return {
    name: top.name,
    from: top.from,
    to: top.to,
    children: childrenOf(top),
  };
}

function childrenOf(parent: TreeLikeNode): SyntaxNode[] {
  const children: SyntaxNode[] = [];
  let child = parent.firstChild;
  while (child !== null) {
    children.push(fromLezerTree(child));
    child = child.nextSibling;
  }
  return children;
}
