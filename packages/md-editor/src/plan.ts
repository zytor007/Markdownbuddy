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
  hasLinkDestination,
  isVisible,
  type DecorationKind,
} from './kinds.ts';
import { COMMENT_NODES, commentRanges } from './comment.ts';
import { lineEndAt, lineStartAt, normalizeToLines } from './lines.ts';
import { collectBlockLayout, type LineContentResolver } from './prefix.ts';
import { definitionLabels, isDefinedReference } from './references.ts';
import {
  rangeContains,
  rangesIntersect,
  walkSyntax,
  type SourceRange,
  type SyntaxNode,
} from './syntax.ts';

/** 一条装饰。**只有区间与种类** —— 不带文本、不带节点引用、不带载荷。 */
export interface DecorationSpec {
  readonly from: number;
  readonly to: number;
  readonly kind: DecorationKind;
}

/**
 * 计划器的输入。
 *
 * ⚠️ `source` 是**必须**的，虽然"计划"看起来只跟语法树有关。用途有四处：
 * 归一化要问"这一行的行首在哪"（`lines.ts`），围栏细分要读信息串
 * （`fenceInfoOf`），行内公式要按行切窗交给注入的扫描器（`mathWindows`），
 * 块级公式要把源码递给注入的扫描器（`mathBlocks`）。四处都只能从源码里得到。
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
  /**
   * 源码的一段窗口 → 落在里面的**行内公式**区间（`$…$`，含定界符）。**应用层注入**。
   *
   * 不注入时编辑态**不装饰公式**（照旧显示 LaTeX 源码，可正常编辑）—— 与
   * `classifyFence` 同一条立场：不知道就别猜，猜错的代价比降级大。
   *
   * ## 为什么是"窗口"而不是"整篇"
   *
   * 行内公式**不跨行**（`md-render` 的 `scanInlineMathAt` 见到换行就否），
   * 所以"整篇有哪些公式"可以拆成"每一行各自扫一遍"，而计划器只关心视口。
   * 不给窗口的话，每敲一个字都要扫一遍全文 —— 那是 O(文档) 的每帧成本，
   * 而本仓的性能红线是"编辑成本 O(变更)"。
   *
   * ⚠️ 传进来的窗口**必须按行对齐**（`plan.ts` 自己切：见 `mathWindows`）。
   * 切到半行的后果不是"慢"，是**视口边缘的公式时有时无** —— 而且不报错。
   *
   * ## ⚠️ 真实现必须复用 `md-render` 的 `findInlineMath`
   *
   * 与 `classifyFence` 那条同样的理由（`md-render` 的语言归一化），而且更硬：
   * 这里要判的是 `$` 的边界（`\$` / `$$` / 空白 / 数字），
   * 阅读态那一条 markdown-it 规则与它必须**逐字同口径**，否则同一段源码
   * 在两种模式里认出来的公式不一样。本仓的分法是：**边界判据一份
   * （`md-render` 的 `scanInlineMathAt`），走位两份**（tokenizer 是上游的）。
   */
  readonly mathRanges?: (source: string, range: SourceRange) => readonly SourceRange[];
  /**
   * 一段窗口 → 与它**相交**的**块级公式**区间（`$$…$$`，含定界符）。**应用层注入**。
   *
   * ## 与 `mathRanges` 的三处不同，每一处都不是风格
   *
   * | | `mathRanges`（行内） | `mathBlocks`（块级） |
   * |---|---|---|
   * | 窗口的含义 | **裁剪**：`$` 必须在窗口内 | 只决定"哪些公式**与我相交**" |
   * | 公式可以越过窗口吗 | **不可以**（`max` 就是窗口右端） | **可以**（一条公式比视口高是常态） |
   * | 窗口要不要按行对齐 | **要**（`mathWindows` 自己切） | **不要** —— 扫描器自己回溯到上一个空行 |
   *
   * 第三行是第二行的直接后果：行内公式不跨行，所以"按行切窗"是精确的；
   * 块级公式跨行、而且可能比视口高，所以窗口必须**往前撑到能看见它的开头** ——
   * 那件事由 `md-render` 的 `findBlockMath` 做（它知道"公式不跨空行"这条性质），
   * 计划器**不重复一遍**。不做的话症状是滚动时公式一会儿画出来一会儿塌回源码。
   *
   * 不注入时编辑态**不装饰块级公式**（照旧显示 `$$…$$` 源码，可正常编辑）——
   * 与 `classifyFence` / `mathRanges` 同一条立场。
   *
   * ## ⚠️ 第三个参数是本批（2026-10-25）加的，而且**必须**往下传
   *
   * 阅读态在**块解析**阶段就剥掉了 `>` 与列表前缀，所以 `> $$x$$` 在阅读态是公式、
   * 而只看行首的扫描器看不见它。第三个参数就是"这一行的内容从哪开始"的答案，
   * 由本包用**语法树**算（`prefix.ts` 的 `collectBlockLayout`）——
   * 计划器把它传给注入器，注入器原样交给 `findBlockMath`。
   *
   * 计划器**不自己**剥前缀：那是块解析器的活，写第二遍一定会漏（见 `prefix.ts` 头注）。
   * 反过来，注入器**不自己**算内容起点：它只认识源码，不认识语法树。
   */
  readonly mathBlocks?: (
    source: string,
    range: SourceRange,
    contentStartOf?: LineContentResolver,
  ) => readonly SourceRange[];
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
  /** 定义表。**懒建** —— 第一次撞上"没有目的地的 `Link`"时才走那一遍全树。 */
  let definitions: ReadonlySet<string> | null = null;

  walkSyntax(root, (node: SyntaxNode) => {
    if (!isVisible(node, visibleRanges)) {
      return false; // 整棵子树剪掉
    }
    // ── 链接定义行（`[ref]: url` / `[^1]: 脚注`）**整棵剪掉** ──
    //
    // 它的 `LinkMark`（那个 `:`）会被映成 `hide-mark`，而**没有任何东西接替它** ——
    // 阅读态那一行整个不出现（定义不是内容），编辑态却只剩 `[ref] url`，
    // 用户看到的是一行"少了个冒号"的源码。定义行是**要能改**的，所以照原样显示。
    // （判据：`plan.test.ts` 的"链接定义行不被藏冒号"。）
    if (node.name === 'LinkReference') {
      return false;
    }
    let kind = decorationKindFor(node.name);
    if (kind === null) {
      return undefined;
    }
    // ── 没有目的地的方括号**不是链接**（2026-10-25）──
    //
    // `[TODO]` / `[^1]` / `[!NOTE]` 在 Lezer 里都是 `Link`，而它们的目的地
    // **根本不存在**。于是 `link` 会给它们上链接色、`LinkMark` 会把方括号**藏掉** ——
    // 屏幕上剩一个蓝色的 `TODO` / `^1` / `!NOTE`，而**方括号是用户写下的字符**。
    // 这是**内容丢失**，不是观感问题：阅读态那里是原样文字。
    //
    // ## 两个来源，顺序有意义
    //
    // ① **目的地就在这段源码里**（`hasLinkDestination`：子树里有 `URL`）⇒ 一定是链接。
    // ② 否则查**定义表**（`definitionLabels`：同一棵树里别处的 `[ref]: url`）——
    //    查得到就仍是链接（`[abc]` / `[abc][ref]`），查不到才剪掉。
    //
    // ② 是 2026-10-25 之后补的那一半。当时只有 ①，于是"有定义的快捷引用 `[abc]`"
    // 也从"显示 abc"退回"显示 [abc]"—— 代价记在 `docs/07` §5 第 5 条。
    // 定义表在同一棵语法树里就能拿到，不必再解析一遍，所以那个代价可以收掉。
    //
    // ⚠️ 定义表**懒建**：一篇没有引用式链接的文档，这一遍全树走一次都不发生
    // （见 `references.ts` 文件头"成本"）。
    if (kind === 'link' && !hasLinkDestination(node)) {
      definitions ??= definitionLabels(root, source);
      if (!isDefinedReference(node, source, definitions)) {
        return false;
      }
    }
    if (kind === 'code-fence' && classifyFence !== undefined) {
      const info = fenceInfoOf(source, node);
      if (info !== null) {
        kind = classifyFence(info);
      }
    }
    // ── 注释的右边界是**第一个 `-->`**，不是行尾（2026-10-25 第四批）──
    //
    // `CommentBlock` 在 Lezer 里吃到行尾，于是 `<!-- a -->$x$` 的染色会盖住
    // `$x$`（`mark` 形态，只是染色 —— 但它染的是**正文**）。`comment.ts` 头注
    // 有实测表。⚠️ 一个节点里可能有**多条**注释（`<!-- a --> <!-- b -->` 是
    // 一个 `CommentBlock`），所以按条产装饰；一条都没有时**整条跳过** ——
    // 那时阅读态根本不把 `<!--` 当注释。
    if (kind === 'comment') {
      for (const span of commentRanges(source, node)) {
        candidates.push({ from: span.from, to: span.to, kind });
      }
      return false;
    }
    candidates.push({ from: node.from, to: node.to, kind });
    return undefined;
  });

  return candidates;
}

/**
 * 行内公式"**不是正文流**"的节点名。落在这张表里的节点，区间内的 `$` 一律不认。
 *
 * ## 为什么必须有这张表（而不是让扫描器自己判）
 *
 * `findInlineMath` 只看 `$` 与反斜杠，它**不知道**"这一段是行内代码"。
 * 而"哪一段是代码 / 目的地 / 批注"这件事**只有语法树说得准**
 * （`md-render` `math/syntax.ts` 头注那句"判据要在能看到反斜杠的那一层做"
 * 讲的是另一半）。于是分工是：**边界判据一份（`md-render`），结构判据一份（这里）**。
 *
 * ## 逐条理由（每一条都对着探针实测过的一种形态）
 *
 * | 节点名 | 挡掉的写法 | 另一边是什么样 |
 * |---|---|---|
 * | `InlineCode` | `` `$x$` `` | 阅读态：反引号扫描器先吃掉，不是公式 |
 * | `FencedCode` | ```` ```\n$x$\n``` ```` | 同上（子树 `CodeText` / `CodeInfo` 一并挡住） |
 * | `CodeBlock` | `    $x$` | 缩进代码块优先 |
 * | `URL` | `[a](b$c$d)`、`<https://a/$x$>`、`[^1]: $$x$$` | 目的地不是行内流 |
 * | `LinkTitle` | `[t](u "x $y$ z")` | 同上 |
 * | `Image` | `![$x$](a.png)` | ⚠️ **token 流里有公式、渲染树里没有** —— alt 被压成纯文本（实测 alt 是 `x`）。编辑态跟的是**渲染树**那一边 |
 * | `Comment` / `CommentBlock` | `正文 <!-- $x$ -->` | 注释整段被摘掉（`comment.ts`），公式跟着没了 |
 *
 * ## ⚠️ 三条**刻意不挡**的（挡了才会分叉）
 *
 * * **`HTMLBlock` / `HTMLTag`** —— M0 的引擎以 `html: false` 构造，HTML 就是普通文字，
 *   于是 `<div>$x$</div>` 在阅读态**照样画出公式**（探针实测）。挡掉它才是分叉。
 * * **`Link`（外壳）** —— 只挡目的地（`URL`）：链接**正文**里的公式两边都认。
 * * **`Escape`（`\$`）** —— 那是**走位**的事，由 `findInlineMath` 按 markdown-it 的
 *   `escape` 规则成对消费。塞进这张表反而会把 `$a\$$`（公式**内部**有个 `\$`）毙掉。
 *   ⚠️ 这一条踩过：第一版表里有 `Escape`，探针当场把它否了。
 *
 * ## ⚠️ 注释这一条**只挡到 `-->`**（2026-10-25 第四批收掉的旧分叉）
 *
 * `<!-- a -->$x$` —— Lezer 的 `CommentBlock` 吃到**行尾**，而 `md-render` 只摘
 * `-->` 之前那一段。本批之前这里的禁区用的是**节点原区间**，于是阅读态画公式、
 * 编辑态不画（方向保守、不丢内容，记在 `docs/07` §5）。现在两处（这张表和
 * 装饰染色）都过 `comment.ts` 的 `commentRanges`：**第一个 `-->` 之后就不是注释**。
 * ⚠️ 没有闭合串时它交回**空数组** ⇒ **连挡都不挡** —— 那一支在阅读态
 * 是字面文字（`'<!-- 未闭合 $x$'` 实测画公式），挡了才是分叉。
 * ⚠️ 一个节点里可能有**多条**注释（`<!-- a --> <!-- b -->` 是一个 `CommentBlock`），
 * 所以是**每条都进**禁区，不是只取第一条。
 */
export const MATH_BLOCKED_NODES: readonly string[] = [
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'URL',
  'LinkTitle',
  'Image',
  'Comment',
  'CommentBlock',
];

const MATH_BLOCKED: ReadonlySet<string> = new Set(MATH_BLOCKED_NODES);

/**
 * **块级**公式"不是公式内容"的节点名。只有两类，而且判据是**包含**而不是相交。
 *
 * ## 为什么比行内那张表短得多
 *
 * 行内那张表要挡 8 类，是因为行内公式的区间**落在正文流里** —— 行内代码、
 * 链接目的地、图片 alt、批注都可以和它挨着。块级公式的区间是**整行到整行**，
 * 它自己就是一段块，能"包住"一段块的只有另外两种块：
 *
 * | 节点名 | 挡掉的写法 | 不挡会怎样 |
 * |---|---|---|
 * | `FencedCode` | ```` ```\n$$x$$\n``` ```` | 扫描器认了那个 `$$` ⇒ **整段代码被 `block-replace` 藏掉** |
 * | `CodeBlock` | `    $$x$$` | 同上（这一条缩进判据已经挡住，留着是不依赖"缩进判据恰好对我有利"） |
 *
 * ## ⚠️ 判据是"代码节点**包含**公式区间"，不是"相交"
 *
 * 这个差别是**实测**出来的，而且方向很具体：`$$\n```\ncode\n```\n$$` 在阅读态
 * **是一条公式**（`mathBlockRule` 抢在 `fence` 之前，TeX 源码里就是那三行）。
 * 用"相交"的话，公式区间里那个 `FencedCode` 会把它整条毙掉 ⇒ 编辑态显示源码而
 * 阅读态画公式 —— 白丢一次装饰。用"包含"就对了：那个 `FencedCode` 被公式区间
 * **包住**，它不是"这段是代码"，而是"这段代码是公式的一部分"。
 *
 * ## ⚠️ 刻意**不挡** `Comment` / `CommentBlock`（虽然第一版想挡）
 *
 * `<!--\n$$x$$\n-->` 在阅读态**照样画公式**（实测：`$$` 那一行会**中断**注释
 * 那个段落 —— `math_block` 带 `alt: ['paragraph']`，注释的 `<!--` 与 `-->` 分属
 * 两个段落，于是"整段注释"根本不存在）。挡掉它等于白丢一次装饰。
 * 代价是编辑态多画一个公式、而注释是**看不见**的 —— 但那与阅读态**一致**
 * （阅读态也看不见那个注释、也画公式），一致比"更保守"重要。
 */
export const MATH_BLOCK_BLOCKED_NODES: readonly string[] = ['FencedCode', 'CodeBlock'];

const MATH_BLOCK_BLOCKED: ReadonlySet<string> = new Set(MATH_BLOCK_BLOCKED_NODES);

/**
 * 把可见范围撑到**整行**。
 *
 * 行内公式不跨行，所以"与视口相交的公式"一定落在"与视口相交的那些行"里 ——
 * 撑到整行之后切窗就是**精确**的，不是"多切一点以防万一"。
 * 半行窗口的后果不是少扫一点，是**视口边缘的公式时有时无**，而且不报错。
 */
function mathWindows(source: string, visibleRanges: readonly SourceRange[]): SourceRange[] {
  return visibleRanges.map((visible) => ({
    from: lineStartAt(source, visible.from),
    to: lineEndAt(source, visible.to),
  }));
}

/**
 * 行内公式的第二来源：**扫描 + 用树挡**。不注入 `mathRanges` 时交回空数组。
 *
 * 两步，顺序有意义：
 *
 * 1. **先收禁区**（`MATH_BLOCKED_NODES` 的区间）。剪枝口径与 `collectCandidates`
 *    同源（视口外整棵剪掉），所以这一步的成本只跟"视口里有多少代码 / 批注"成正比。
 * 2. **再按行切窗扫**，逐条过两道筛：**可见**（与 `collectCandidates` 同一条
 *    相交判据）与**不在禁区里**（相交即丢）。
 *
 * 扫出来的区间**一定落在窗口内**（`scanInlineMathAt` 的 `max` 就是窗口右端），
 * 但**不一定在可见范围内** —— 窗口是整行，可见范围可能只是这一行的中段。
 * 所以第 2 步里那道可见性筛不能省。
 */
function collectMathCandidates(input: PlanInput): DecorationSpec[] {
  const scan = input.mathRanges;
  if (scan === undefined) {
    return [];
  }
  const { source, root, visibleRanges } = input;

  const blocked: SourceRange[] = [];
  walkSyntax(root, (node) => {
    if (!isVisible(node, visibleRanges)) {
      return false;
    }
    if (!MATH_BLOCKED.has(node.name)) {
      return undefined;
    }
    // 注释**只挡到 `-->`**（与上面那处染色同一个判据、同一个模块）：
    // `<!-- a -->$x$` 里 `$x$` 是正文，阅读态真的画公式。一条闭合的注释都没有时
    // 什么都不挡 —— 那一支在阅读态是字面文字。
    if (COMMENT_NODES.has(node.name)) {
      for (const span of commentRanges(source, node)) {
        blocked.push(span);
      }
      return false;
    }
    blocked.push({ from: node.from, to: node.to });
    return false; // 子树整片都在同一个禁区内，不必再往下
  });

  const candidates: DecorationSpec[] = [];
  for (const window of mathWindows(source, visibleRanges)) {
    for (const range of scan(source, window)) {
      if (!isVisible(range, visibleRanges)) {
        continue;
      }
      if (blocked.some((block) => rangesIntersect(block, range))) {
        continue;
      }
      candidates.push({ from: range.from, to: range.to, kind: 'math-inline' });
    }
  }
  return candidates;
}

/**
 * 块级公式的第二来源：**扫描 + 用树挡**（判据是"包含"，见 `MATH_BLOCK_BLOCKED_NODES`）。
 *
 * 与 `collectMathCandidates` 的三处不同，都是块级带来的：
 *
 * 1. **窗口原样传下去**，不切行 —— 扫描器自己往前回溯到上一个空行
 *    （`findBlockMath` 的 `safeScanStart`），计划器不重复一遍那条性质。
 * 2. **可见性筛仍然要**：扫描器只保证"与窗口相交"，而窗口是**整行对齐**的
 *    （可见范围可能只是某一行的一部分）。
 * 3. **禁区判据用 `rangeContains(block, range)`**（代码节点包住公式），
 *    不是相交 —— 理由见那张表的注。
 *
 * ## 第四条（2026-10-25 加的）：还要告诉扫描器"这一行的内容从哪开始"
 *
 * `> $$x$$` / `- $$x$$` 在阅读态是公式，因为它们的前缀在**块解析**阶段就被剥掉了。
 * 那个答案由 `prefix.ts` 的 `collectBlockLayout` 从语法树里算 —— 而且**与禁区表
 * 共用同一次遍历**：这个函数每次按键都会跑，走两遍可见节点是白付一倍。
 * 共用的手法是那个 `visit` 回调：`collectBlockLayout` 负责走，本函数负责
 * "看到代码块就把它的整棵子树剪掉并记进禁区表"。
 */
function collectBlockMathCandidates(input: PlanInput): DecorationSpec[] {
  const scan = input.mathBlocks;
  if (scan === undefined) {
    return [];
  }
  const { source, root, visibleRanges } = input;

  const blocked: SourceRange[] = [];
  const contentStartOf = collectBlockLayout(root, source, visibleRanges, (node) => {
    if (!MATH_BLOCK_BLOCKED.has(node.name)) {
      return undefined;
    }
    blocked.push({ from: node.from, to: node.to });
    return false; // 子树整片都在同一个禁区内，不必再往下
  });

  const candidates: DecorationSpec[] = [];
  for (const visible of visibleRanges) {
    for (const range of scan(source, visible, contentStartOf)) {
      if (!isVisible(range, visibleRanges)) {
        continue;
      }
      if (blocked.some((block) => rangeContains(block, range))) {
        continue;
      }
      candidates.push({ from: range.from, to: range.to, kind: 'math-block' });
    }
  }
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
  //
  // ⚠️ 三个来源**并列**，没有谁调谁：`collectCandidates` 走语法树（节点名 → 种类），
  // `collectMathCandidates` / `collectBlockMathCandidates` 走注入的扫描器 + 树的禁区。
  // 三条路都不认识对方的判据（树不知道 `$` 的边界，扫描器不知道哪一段是代码），
  // 顺序因此无所谓 —— 排序与合并都在后面按 kind 做。
  const specs: DecorationSpec[] = [];
  for (const candidate of [
    ...collectCandidates(input),
    ...collectMathCandidates(input),
    ...collectBlockMathCandidates(input),
  ]) {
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
