/**
 * 装饰计划。**纯数据**，能在裸 Node 里跑。
 *
 * 输入是"一份语法树 + 可见范围 + 光标位置"，输出是"要在哪些区间上放哪种装饰"。
 * 这里**一个 CodeMirror 类型都不出现** —— 理由见 `syntax.ts` 头注。
 *
 * ## 四步，顺序不能换
 *
 * ```
 * ① 收集候选   前序遍历，视口外的子树整棵剪掉
 * ② 归一化     块级区间撑到覆盖整行（实测：缩进代码块的 from 在缩进之后）
 * ③ 光标过滤   行内 / 整块替换类与选区重叠 → 挪进 skipped；版式类块级**永不**过滤
 * ④ 合并       同 kind 且相接/重叠 → 收成一条
 * ```
 *
 * ③ 必须在 ④ 之前。合并只会**扩大**区间，所以"过滤完再合并"的结果
 * 一定不与选区重叠 —— 反过来说，先合并再过滤的话，两个相邻的同类装饰会被
 * 一起跳过，而光标只压住了其中一个。这条有断言（`plan.test.ts`）。
 */

import {
  decorationKindFor,
  decorationScopeOf,
  fenceInfoOf,
  isVisible,
  type DecorationKind,
} from './kinds.ts';
import { normalizeToLines } from './lines.ts';
import { rangeContains, walkSyntax, type SourceRange, type SyntaxNode } from './syntax.ts';

/** 一条装饰。**只有区间与种类** —— 不带文本、不带节点引用、不带载荷。 */
export interface DecorationSpec {
  readonly from: number;
  readonly to: number;
  readonly kind: DecorationKind;
}

/**
 * 计划器的输入。
 *
 * ⚠️ `source` 是**必须**的，虽然"计划"看起来只跟语法树有关。用途有两处：
 * 归一化要问"这一行的行首在哪"（`lines.ts`），围栏细分要读信息串
 * （`fenceInfoOf`）。两处都只能从源码里得到。
 */
export interface PlanInput {
  readonly source: string;
  readonly root: SyntaxNode;
  /**
   * 视口内的区间（CodeMirror 的 `view.visibleRanges`）。
   *
   * ⚠️ 传**空数组**的语义是"什么都不在视口里"（计划为空），**不是**"全都可见"。
   * 这条容易写反，而写反的症状是"大文档一打开就把全文都装饰了一遍"——
   * 也就是视口优化整个失效，且**不报错**。要"全都可见"就传 `[{from:0,to:source.length}]`。
   */
  readonly visibleRanges: readonly SourceRange[];
  /** 光标 / 选区。`null` 表示没有选区（等价于"什么都不压住"）。 */
  readonly selection: SourceRange | null;
  /**
   * 围栏信息串 → 装饰种类。**应用层注入**。
   *
   * 不注入时一律当 `code-fence`（照常渲染成代码块，源码可读）—— 这是**诚实降级**，
   * 不是缺口：` ```mermaid ` 在不知道引擎的情况下显示成一段代码，比猜成图、
   * 渲染失败、再降级回源码要少一次闪烁。
   *
   * ⚠️ 真实现**必须**复用 `md-render` 的语言归一化（`code/language.ts`），
   * 不要在这里再写一遍小写化 —— 两个归一化口径分叉的症状是"某一种写法被认成图、
   * 另一种被认成代码"，**不报错**（`graph/kind.ts` 头注里那条同款）。
   */
  readonly classifyFence?: (info: string) => DecorationKind;
}

/**
 * 计划。`skipped` 不是错误也不是调试信息 —— 它是**可断言的产物**：
 * "光标压住 `**粗体**` 时那一条 strong 必须出现在 skipped 里、而不在
 * decorations 里"，这是 §4.3 第 4 步唯一能被机器检查的形态。
 */
export interface DecorationPlan {
  readonly decorations: readonly DecorationSpec[];
  readonly skipped: readonly DecorationSpec[];
}

/** 空计划。`visibleRanges` 为空时的结果，也是"还没算"时的初值。 */
export const EMPTY_PLAN: DecorationPlan = { decorations: [], skipped: [] };

/**
 * 排序口径。**必须显式写死**，`Array.prototype.sort` 的默认序是字符串序。
 *
 * 导出是为了让 `invariants.ts` 的"排好序了吗"用**同一个**口径 ——
 * 两处各写一份的话，判据写错时两边会一起错，于是双双静默。
 */
export function compareSpecs(a: DecorationSpec, b: DecorationSpec): number {
  if (a.from !== b.from) {
    return a.from - b.from;
  }
  if (a.to !== b.to) {
    return a.to - b.to;
  }
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}

/**
 * 收集候选。**视口外的子树整棵剪掉**（`walkSyntax` 返回 `false`）。
 *
 * 剪枝是**可靠**的，不是启发式：子节点的区间一定被父节点包含，所以父节点
 * 与所有可见范围都不相交时，子节点也一定不相交。这条性质让本函数的总成本
 * 与"视口里有多少内容"成正比，而不是与文档大小成正比（§4.3 第 2 步）。
 */
function collectCandidates(input: PlanInput): DecorationSpec[] {
  const { source, root, visibleRanges } = input;
  const classifyFence = input.classifyFence;
  const candidates: DecorationSpec[] = [];

  walkSyntax(root, (node: SyntaxNode) => {
    if (!isVisible(node, visibleRanges)) {
      return false; // 整棵子树剪掉
    }
    let kind = decorationKindFor(node.name);
    if (kind === null) {
      return undefined;
    }
    if (kind === 'code-fence' && classifyFence !== undefined) {
      const info = fenceInfoOf(source, node);
      if (info !== null) {
        kind = classifyFence(info);
      }
    }
    candidates.push({ from: node.from, to: node.to, kind });
    return undefined;
  });

  return candidates;
}

/**
 * 合并**同 kind** 且相接或重叠的装饰。
 *
 * * 相接（`next.from === current.to`）也合并：中间没有空隙，视觉上就是一段，
 *   留成两条会让渲染层在那里多画一个接缝。
 * * **不同 kind 一律不合并** —— `**a *b* c**` 里的 `strong` 与 `emphasis` 是
 *   嵌套关系，合成一条就把"里面还有一层强调"这件事丢了。
 *
 * ⚠️ 实现是**按 kind 分组**再各自扫一遍，不是"排序后一次扫描"。
 * 一次扫描有个反例：`X[0,10)` / `Y[2,3)` / `X[5,20)` 排序后 X 被 Y 隔开，
 * 于是两条 X 都不会被合并 —— 结果里留着两条重叠的同 kind 装饰，
 * 而"同 kind 不重叠"是下游（`invariants.ts`）会检查的不变量。
 * 分组扫描没有这个洞，代价只是一张 `Map`。
 */
export function mergeDecorations(specs: readonly DecorationSpec[]): DecorationSpec[] {
  const byKind = new Map<DecorationKind, DecorationSpec[]>();
  for (const spec of specs) {
    const group = byKind.get(spec.kind);
    if (group === undefined) {
      byKind.set(spec.kind, [spec]);
    } else {
      group.push(spec);
    }
  }

  const merged: DecorationSpec[] = [];
  for (const group of byKind.values()) {
    group.sort(compareSpecs);
    let current: DecorationSpec | null = null;
    for (const spec of group) {
      if (current === null) {
        current = { from: spec.from, to: spec.to, kind: spec.kind };
        continue;
      }
      if (spec.from <= current.to) {
        current = {
          from: current.from,
          to: Math.max(current.to, spec.to),
          kind: current.kind,
        };
        continue;
      }
      merged.push(current);
      current = { from: spec.from, to: spec.to, kind: spec.kind };
    }
    if (current !== null) {
      merged.push(current);
    }
  }

  merged.sort(compareSpecs);
  return merged;
}

/**
 * 选区是否压住这条装饰。**闭区间**。
 *
 * 闭区间的取舍在这里有一个具体后果：光标停在 `**粗体**` 的**紧后面**
 * （偏移正好等于 `to`）也算压住，于是标记露出来 —— 这是**想要的**，
 * 因为"把光标移到末尾接着打字"是编辑 `**` 的常见姿势。
 * 若用半开区间，光标停在末尾时标记会突然藏回去，用户就看到一个闪烁。
 */
function selectionHits(spec: DecorationSpec, selection: SourceRange): boolean {
  return spec.from <= selection.to && spec.to >= selection.from;
}

/**
 * 光标压住 `**粗体**` 时，要露出来的**不只是**那一条 `strong` ——
 * 两个 `**` 标记（`hide-mark`）也得露。否则用户看到的是"粗体渲染着、
 * 但光标进不去中间那两个字"，而**唯一**能进去的办法是把光标放到行尾再按方向键。
 *
 * 于是跳过规则有三条，缺一条就会留下一个进不去的地方：
 *
 * 1. **直接重叠** —— 光标/选区与它相交。
 * 2. **落在被压住的那条里面** —— `hide-mark` 属于外层那个 `strong` / `emphasis`，
 *    外层被跳过时它跟着跳过。这条**同时**管住了代码围栏：光标进到围栏里时
 *    那条 `block-replace` 被直接命中，围栏的两个 ``` 落在它里面 ⇒ 一起露出来。
 * 3. **落在光标所在的块里** —— 光标点进标题时，`#` 要露出来（否则改不了标题级别）。
 *    这条只对**有块级装饰**的块生效：普通段落没有块级装饰，所以点进段落不会
 *    把这一行所有的行内标记都放出来 —— 那与真机上"点哪露哪"的观感一致。
 *
 * ## 三个作用域各自走哪几条（这是 `kinds.ts` 里那个三分表的落点）
 *
 * | 作用域 | 规则 1（直接重叠） | 规则 2 / 3 |
 * |---|---|---|
 * | `inline` | 跳过 | 走 |
 * | `block-layout` | **永不跳过**（一个字符都不替换，跳了 = 版式跳） | — |
 * | `block-replace` | 跳过（光标在里面时必须露源码，否则改不了） | **不走** |
 *
 * `block-replace` 不走 2/3 是刻意的：它只该按"光标是不是真的在我这里面"决定，
 * 不该被"我落在外层某个块里"连带跳过 —— 否则光标停在引用行上，引用里嵌的
 * 整个代码围栏会莫名其妙塌成源码。
 */
function shouldSkip(
  spec: DecorationSpec,
  index: number,
  specs: readonly DecorationSpec[],
  directHits: ReadonlySet<number>,
  coveringBlocks: readonly DecorationSpec[],
): boolean {
  const scope = decorationScopeOf(spec.kind);
  if (scope === 'block-layout') {
    return false;
  }
  if (directHits.has(index)) {
    return true;
  }
  if (scope === 'block-replace') {
    return false;
  }
  for (const hitIndex of directHits) {
    const hit = specs[hitIndex];
    if (hit !== undefined && rangeContains(hit, spec)) {
      return true;
    }
  }
  return coveringBlocks.some((block) => rangeContains(block, spec));
}

/**
 * 算一份装饰计划。
 *
 * 返回的对象是**新造的**（不缓存、不共享），所以调用方可以随便持有 ——
 * "上一次的计划"这种状态由调用方（`diff.ts` 的 `planGate`）管。
 * 计划器自己**无状态**是刻意的：有状态的话"同一份输入两次调用结果不同"
 * 就会变成可能，而那种 bug 的症状是"偶尔少一条装饰"，无法复现。
 */
export function planDecorations(input: PlanInput): DecorationPlan {
  const { source, selection } = input;

  // ① 收集候选 + ② 归一化（块级撑到整行）
  const specs: DecorationSpec[] = [];
  for (const candidate of collectCandidates(input)) {
    const scope = decorationScopeOf(candidate.kind);
    const spec =
      scope === 'inline'
        ? candidate
        : { ...normalizeToLines(source, candidate), kind: candidate.kind };
    // 归一化可能把区间撑成空的（整行都是空白的块），那种装饰没有意义。
    if (spec.from >= spec.to) {
      continue;
    }
    specs.push(spec);
  }

  // ③ 光标过滤
  const coveringBlocks: DecorationSpec[] =
    selection === null
      ? []
      : specs.filter(
          (spec) =>
            decorationScopeOf(spec.kind) !== 'inline' && rangeContains(spec, selection),
        );

  const directHits = new Set<number>();
  if (selection !== null) {
    specs.forEach((spec, index) => {
      if (
        decorationScopeOf(spec.kind) !== 'block-layout' &&
        selectionHits(spec, selection)
      ) {
        directHits.add(index);
      }
    });
  }

  const kept: DecorationSpec[] = [];
  const skipped: DecorationSpec[] = [];
  specs.forEach((spec, index) => {
    if (shouldSkip(spec, index, specs, directHits, coveringBlocks)) {
      skipped.push(spec);
      return;
    }
    kept.push(spec);
  });

  // ④ 合并（**必须在过滤之后**：合并只会扩大区间，先合并会把只压住一半的那条也整条跳过）
  return {
    decorations: mergeDecorations(kept),
    skipped: mergeDecorations(skipped),
  };
}
