/**
 * 块级前缀：**这一行的内容从哪里开始**。
 *
 * ## 为什么需要它
 *
 * `md-render` 的 `findBlockMath` 只看源码那一行的行首，而阅读态在**块解析**阶段
 * 就把 `>` 与列表前缀剥掉了。于是同一段源码在两种模式里认出来的东西不一样：
 *
 * ```text
 *   > $$x$$     阅读态：显示公式      编辑态（本批之前）：显示源码
 *   - $$x$$     同上
 *   > a
 *   $$x$$       阅读态：字面文字      编辑态（本批之前）：**画成了公式**
 * ```
 *
 * 后两行是同一个根因的两面：**"这一行的内容从哪开始"这件事，只有块解析器知道**。
 * 本模块就是那个答案的来源 —— 但答案不是靠"再写一遍块解析器"算出来的（那正是
 * `math/syntax.ts` 头注里说"一定会漏"的那种活），而是**问语法树**。
 *
 * ## 三个事实，各有各的来源，而且都只有一个来源
 *
 * | 事实 | 谁答 | 为什么它答得准 |
 * |---|---|---|
 * | 这一行在几层引用里 | 语法树（`Blockquote` 区间） | 引用块跨视口也**相交**视口，所以它在树上一定看得见 |
 * | 这一行有几个 `>` 标记 | **源码**（见下） | 标记是不是在树上，等价于"源码这一行以 `>` 开头"，而后者是 O(前缀长度) 的 |
 * | 这一行的内容从哪开始 | 语法树（块起点） | 缩进 / 制表符展开 / 标记宽度那些算术，块解析器已经算过了 |
 *
 * ⚠️ **第二条刻意不用树**。树的 `QuoteMark` 节点会被"视口外剪枝"剪掉：一行在视口
 * 之上、却属于同一条公式的那一行，它的标记**收不到**。用树答这一条的症状是
 * "滚动时公式一会儿画出来一会儿塌回源码"—— 与 `findBlockMath` 的 `safeScanStart`
 * 要解决的是同一类问题，但方向相反（那个是少认，这个是**误判成懒惰续行**）。
 *
 * ## 为什么"懒惰续行"必须拒掉（这一条是**内容丢失**的反方向）
 *
 * `> a\n$$x$$` 里第二行**没有** `>`，markdown-it 把它当成引用里那个段落的
 * **懒惰续行**（`<p>a\n$$x$$</p>`）—— 块规则在那一行**根本不跑**，所以它不是公式。
 * 而源码扫描器只看行首，看到 `$$` 就认了 ⇒ 编辑态把那一行换成一颗公式，
 * 阅读态却显示字面文字。
 *
 * 判据因此是**数标记**：这一行在 `depth` 层引用里，就必须有 `depth` 个 `>`。
 * 少了就是懒惰续行 ⇒ 交回 `null`（"这一行不能起一个块"）。
 *
 * ## ⚠️ 代价（已知、方向保守、写在 `docs/07` §5）
 *
 * **只有一格**：`>` 之后**制表符再一个空格**（`>\t $$x$$`）。制表符从第 1 列展开
 * 到第 4 列（相当于 3 个空格），再加 1 个 ⇒ 块解析器算的相对缩进是 3 < 4 ⇒ 阅读态
 * 仍是公式；而块起点的 `from` 已经在标记与空白之后，这里交回去的是 `$$x$$` 的
 * **绝对列**，`md-render` 按绝对列判成缩进代码块 ⇒ **不装饰**。宁可少画一个，
 * 也不要把缩进代码块画成公式。修它得在这里重做制表符展开 + `sCount - blkIndent`，
 * 那是重写块解析器的一部分，本批刻意不做。
 *
 * ⚠️ **不要**顺手把"引用之后按行首绝对列数判缩进"当成本批的代价 —— 实测
 * `>` 之后 **0–4 个空格两边都认**（5 个起才是缩进代码块），因为块起点那一支走的是
 * 语法树，而块解析器算的正是 `sCount - blkIndent`。曾经在头注里写成"4 个空格会少认"，
 * 那是**推断错**，`apps/desktop/src/editor/block-math-agreement.test.ts` 用 3/4/5 三条
 * 语料把它钉住了。
 * * 一行里有多个块起点时取**最深**那个（`from` 最大）。理论上"最深"与"内容起点"
 *   不是同一个概念，但块起点的 `from` 一定在行内递增地嵌套，所以取最大就是最内层。
 */

import { isVisible } from './kinds.ts';
import type { SourceRange, SyntaxNode } from './syntax.ts';

/**
 * 这一行从哪里开始找块级内容。`null` = **这一行不能起一个块**（引用里的懒惰续行）。
 *
 * ## 返回值的口径（两档，差别是**故意的**）
 *
 * * 这一行**自带 `>` 标记** ⇒ 交回的位置**已经跳过**标记之后的空白。
 *   理由：那时的缩进是**相对容器**的（`>\t$$x$$` 里制表符从第 1 列展开到第 4 列，
 *   而引用已经吃掉了 2 列），按行首绝对列数算会误判成缩进代码块。
 * * 这一行**没有**标记 ⇒ 交回**行首**（或块起点），空白留给调用方跳 ——
 *   它要用**绝对列数**判"是不是缩进代码块"（`    $$x$$` 必须是代码）。
 *
 * 两档合起来是一条：**"从哪里开始找"是这里答的，"是不是缩进代码块"是
 * `md-render` 的 `contentStartAt` 答的**，而后者只在绝对列数有意义时才该被问。
 *
 * ⚠️ 与 `md-render` 的 `LineContentResolver` **同形**，而且是**结构上的一致**，
 * 不是靠 import 维持的：依赖方向是 `apps → md-render` 与 `apps → md-editor`，
 * 两个包互不依赖（`md-render` 的 `MathRange` 与 `md-editor` 的 `SourceRange`
 * 也是这样一对）。计划器把本模块造出来的这个函数**传给**注入的扫描器，
 * 传的是函数本身，不是类型。
 */
export type LineContentResolver = (lineStart: number, lineEnd: number) => number | null;

const CH_GREATER = 0x3e;
const CH_SPACE = 0x20;
const CH_TAB = 0x09;

/**
 * 这些节点的子节点算**块级**。`Document` 是文档，另两个是仅有的两种容器。
 *
 * 用"父节点是谁"来定义块级，而不是列一张 `Paragraph` / `ATXHeading1` / … 的名字表：
 * 名字表要跟着 Lezer 的扩展长（表格、脚注……），漏一个的症状是"那一种块里的
 * 公式永远不装饰"，而且**不报错**。
 */
const CONTAINERS: ReadonlySet<string> = new Set(['Document', 'Blockquote', 'ListItem']);

/**
 * 标记节点的名字都以 `Mark` 结尾（`QuoteMark` / `ListMark` / `CodeMark` / …）。
 *
 * 它们的父节点可能是容器（`QuoteMark` 的父节点就是 `Blockquote`），于是会被
 * "父节点是容器"那条判据收进块起点表。**必须排除**：标记是**前缀本身**，
 * 不是内容起点。少了这一条，一行只有 `>` 的那种续行会被算成"内容从行首开始"，
 * 于是 `$$x\n>\n$$` 里的空行判不出来、整段被吞掉。
 */
function isMark(node: SyntaxNode): boolean {
  return node.name.endsWith('Mark');
}

/** 一行里引用标记的扫描结果。 */
interface QuotePrefix {
  /** 行首连续 `>` 的个数。 */
  readonly marks: number;
  /** 最后一个 `>` 之后那一位（没有标记时就是行首）。**不跳空白**。 */
  readonly end: number;
}

/**
 * 从行首数 `>`，中间允许空白（`> >` 是两层、`>>` 也是两层）。
 *
 * 只认"空白 + `>`"这个循环，不做别的判断 —— 缩进 ≥ 4 的那些行是代码，
 * 但它们**不会**有引用标记（源码里那一行不以 `>` 开头），所以数出来是 0，
 * 与"不在引用里"一致。
 */
function scanQuotePrefix(source: string, lineStart: number, lineEnd: number): QuotePrefix {
  let pos = lineStart;
  let marks = 0;
  // ⚠️ `end` 单独记，不能用"跳出循环时的 `pos`"：那个 `pos` 已经把标记**之后**的
  // 空白也跳过了。本模块的返回契约要求"没有标记时交回行首 / 标记之后**不跳空白**"
  // —— 跳不跳空白由调用方按两档规则决定（见 `LineContentResolver` 的注）。
  let afterMark = lineStart;
  for (;;) {
    while (pos < lineEnd) {
      const code = source.charCodeAt(pos);
      if (code !== CH_SPACE && code !== CH_TAB) {
        break;
      }
      pos += 1;
    }
    if (pos >= lineEnd || source.charCodeAt(pos) !== CH_GREATER) {
      return { marks, end: afterMark };
    }
    marks += 1;
    pos += 1;
    afterMark = pos;
  }
}

/**
 * 把一棵（已剪枝的）树收成"回答一行的问题"所需要的那几样东西。
 *
 * 只在**可见范围**里走（与 `plan.ts` 的 `collectCandidates` 同一个剪枝口径），
 * 所以成本与"视口里有多少内容"成正比，而不是与文档大小成正比。
 *
 * @param visit 顺带看一眼每个可见节点（`plan.ts` 用它收块级公式的禁区表，
 *   并借它的 `false` 剪掉代码块的整棵子树）—— 两件事共用**一次**遍历，
 *   而不是各走一遍：这个函数每次按键都会被调用。
 */
export function collectBlockLayout(
  root: SyntaxNode,
  source: string,
  visibleRanges: readonly SourceRange[],
  visit?: (node: SyntaxNode) => boolean | void,
): LineContentResolver {
  const quotes: SourceRange[] = [];
  const starts: number[] = [];

  const walk = (node: SyntaxNode, parent: SyntaxNode | null): void => {
    if (!isVisible(node, visibleRanges)) {
      return; // 整棵子树剪掉（子节点区间一定被父节点包含）
    }
    if (visit !== undefined && visit(node) === false) {
      return;
    }
    if (node.name === 'Blockquote') {
      quotes.push({ from: node.from, to: node.to });
    }
    if (parent !== null && CONTAINERS.has(parent.name) && !isMark(node)) {
      starts.push(node.from);
    }
    for (const child of node.children) {
      walk(child, node);
    }
  };
  walk(root, null);

  // 按位置排序一次：查询时只要"这一行里最靠后的那个起点"，二分就够。
  starts.sort((a, b) => a - b);

  return (lineStart: number, lineEnd: number): number | null => {
    const prefix = scanQuotePrefix(source, lineStart, lineEnd);
    // 懒惰续行：在 `depth` 层引用里，却少了 `depth` 个标记。
    let depth = 0;
    for (const quote of quotes) {
      if (quote.from <= lineStart && lineStart < quote.to) {
        depth += 1;
      }
    }
    if (depth > prefix.marks) {
      return null;
    }

    const deepest = deepestStartWithin(starts, lineStart, lineEnd);
    if (deepest !== null) {
      return deepest;
    }
    // ⚠️ 这一行**自带**前缀标记（`>`）时，把标记之后的空白自己跳掉，让
    // `md-render` 的缩进判据从 0 列起算：`> a\n>\t$$x$$` 里那个制表符相对引用
    // 是 2 列，按行首绝对列数算会变成 4 列 ⇒ 误判成缩进代码块。
    //
    // 为什么**只**在 `marks > 0` 时这么做：装饰区间最终会被**撑到整行**
    // （`normalizeToLines`），而那个 widget 是拿**这一段源码**单独过一遍
    // `renderDocument` 的。标记在行内 ⇒ 这一段自带容器前缀，单独渲染与全文渲染
    // 一致（`> $$x$$` → 引用里的公式）；标记在**上一行**（`- a\n    $$x$$`）⇒
    // 这一段是 `    $$x$$`，单独渲染是**缩进代码块**，画出来就是一颗代码块
    // —— 那比"照旧显示源码"更坏。所以那一族**刻意**留成已知缺口（`docs/07` §5）。
    if (prefix.marks > 0) {
      return skipWhitespace(source, prefix.end, lineEnd);
    }
    return prefix.end;
  };
}

/** 从 `from` 跳过空格与制表符。 */
function skipWhitespace(source: string, from: number, to: number): number {
  let pos = from;
  while (pos < to) {
    const code = source.charCodeAt(pos);
    if (code !== CH_SPACE && code !== CH_TAB) {
      break;
    }
    pos += 1;
  }
  return pos;
}

/**
 * `starts` 里落在 `[from, to)` 的**最后一个**。没有就交回 `null`。
 *
 * 二分找"第一个 `at >= to`"，它前面那一个就是答案。
 */
function deepestStartWithin(starts: readonly number[], from: number, to: number): number | null {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const item = starts[mid];
    if (item !== undefined && item < to) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const last = starts[low - 1];
  return last !== undefined && last >= from ? last : null;
}
