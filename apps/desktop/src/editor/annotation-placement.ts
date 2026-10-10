/**
 * 批注**落点**的判据 —— "这条批注插到哪儿，才不会改变渲染结果"。
 *
 * ## 它回答的问题
 *
 * 用户在编辑态选中一段文字、按下 `Mod+Shift+R`。要插进去的东西是
 * `<!-- 批注 -->` 这一串**源码**，而往源码里插字符**会改变 markdown 的解析**
 * （`docs/04` §3 T11e 记着两条实测出来的破口：围栏里的注释会变成内容、
 * 紧贴强调闭合定界符的注释会让强调**当场掉格式**）。所以"插哪儿"必须有一个
 * 能说出理由的判据，而不是"插在选区右边就完了"。
 *
 * 这个模块只回答**位置**；选区的合法性（空 / 全空白 / 跨行 / 越界）在
 * `md-editor` 的 `selectionRejection` 里，这里只是**转交**它的结论
 * （不重写一遍 —— 两份口径分叉的症状是"界面说能挂、`insertAnnotation` 说不能"）。
 *
 * ## 判据是**两段**：一张便宜的表，加一次真的渲染
 *
 * | 段 | 是什么 | 为什么 |
 * |---|---|---|
 * | **守卫表** | 语法树上"不许碰"的节点（代码 / 目的地 / 标记类…） | 便宜（O(树)），且能一次挡掉一整片 —— 表格分隔行、围栏整块 |
 * | **渲染对拍** | 真把注释插进去、真渲染一遍，与原文的树**逐节点比** | 这是**判据本身**：`docs/05-T11` 给 T11e 定的那句话就是"批注不改变渲染结果" |
 *
 * ## ⚠️ 为什么光有守卫表不够（这是本模块最重要的一个决定）
 *
 * 因为"哪一段源码里插一个字符会改解析"这件事**没有一张能穷举的表**。实测过的
 * 反例至少有四类，而且它们**长得完全不像**：
 *
 * | 落点 | 症状 | 靠哪个节点能认出来？ |
 * |---|---|---|
 * | `` `代码` `` 之后 | 剥完注释**多出一个空文本节点** | 认不出 —— 那是"行内 token 边界"的事 |
 * | `- 一层\n  - 二层` 第一行末 | 嵌套列表被吞成**懒续行** | 认不出 —— 那是"行与行的关系"的事 |
 * | 缩进代码块**前面那四个空格里** | 整块塌成普通段落 | `CodeBlock` 的区间在缩进**之后**（实测） |
 * | `$x$` 里 | 公式源码变成 `$<!-- 注 -->x`，KaTeX 画的是这一串 | 认不出 —— `$` 是注入的扫描器的事 |
 *
 * 所以分工是：**守卫表负责"便宜"，渲染对拍负责"对"**。
 *
 * ⚠️ **守卫表允许漏** —— 这是这一层的分工，不是将就。漏掉一个位置时，扫描会
 * 多做一次对拍然后接着往右找，**结论一个字都不差**（对拍是权威）。
 * 漏掉的代价只有一个：多渲染一次。所以守卫表**不是正确性的一部分**，
 * 它是一张"让成本别失控"的提示表；`annotation-insert.test.ts` 里有一张
 * `KNOWN_LOOSE` 把今天已知漏掉的位置**逐条列出来**（两向核对：多一条要红、
 * 修好了也要红），以及一条"对拍次数不超过 N"的成本判据。
 *
 * 反过来说，守卫表**允许过拒**吗？不允许太多：它是"从选区右端往右找第一个
 * 过关的位置"那道扫描的筛子，筛得太狠会让一整行都判成"没有安全位"。
 * 所以它只收"碰到就一定出事"的那几类节点，**不**把 `Link` / `Paragraph` /
 * `TableRow` 这种外壳收进来。
 *
 * ## ⚠️ 渲染对拍**不比字符串**
 *
 * `JSON.stringify` 比两棵树看着更短，但它把判据押在"两边的键顺序一定一样"上
 * —— 而那件事没有任何东西守着。差一个键序就会得到"看起来变了"的假警报，
 * 而假警报的症状是**批注插不进去**（往右一路挪到行尾，然后报"找不到安全位"），
 * 不报错、也不指向真因。所以 `sameTree` 是逐字段比的。
 *
 * ## ⚠️ 对拍用的渲染选项与正文那一路**可以不同**
 *
 * 两次渲染用**同一套**选项，而 `resolveImage` 这类选项只影响属性的**值**
 * （`src` 从相对路径换成 asset 地址），两棵树会一起变。所以比的是
 * "插这一串源码有没有改变结构"，与"正文那边怎么渲染"无关 —— 用默认选项即可。
 *
 * ## 一处如实写下的上限
 *
 * `MAX_RENDER_PROBES` —— 对拍最多做这么多次。走到上限说明"从选区右端一路到
 * 行尾，要么被守卫表挡住、要么渲染变了"，此时如实报告"这一行找不到安全落点"。
 * 它不是"为了快"：`renderDocument` 是整篇的（与正文那条去抖重解析同一个量级），
 * 而落点扫描在一行里是逐字符的 —— 没有上限的话，一行几万字符的文档会卡住。
 * 语料上的实测值（`annotation-insert.test.ts`）远低于它。
 */

import {
  ANNOTATION_OPEN,
  buildAnnotation,
  lineEndAt,
  normalizeToLines,
  selectionRejection,
  walkSyntax,
  type SelectionRejection,
  type SourceRange,
  type SyntaxNode,
} from '@markdownbuddy/md-editor';
import { MESSAGE_KEYS, renderDocument, type MessageKey, type RenderNode } from '@markdownbuddy/md-render';

import { t } from '../locales/i18n.ts';

/**
 * **碰到就一定出事**的节点名 —— 闭区间语义：`from <= at <= to` 都算碰到。
 *
 * ## 为什么是闭区间
 *
 * 因为"插在它**紧前面**"与"插在它里面"一样危险，而两种危险各有实测：
 *
 * * `EmphasisMark` 闭合那一半的 `from`（`**加粗**` 的第 4 位）—— 插在那里，
 *   闭合的 `**` 前面变成 `>`（标点）、后面是正文 ⇒ 按 CommonMark 的 flanking
 *   规则**不再是右翼** ⇒ 强调当场掉（`docs/04` §3 T11e 记着这一条）；
 * * `HeaderMark` 的 `to`（`# 标题` 的第 1 位）—— 插在那里，`#` 后面不再是空格
 *   ⇒ ATX 标题规则整个不成立 ⇒ 标题塌成段落。
 *
 * ## 逐条理由
 *
 * | 节点 | 插进去会怎样 |
 * |---|---|
 * | `InlineCode` / `CodeMark` | 注释变成**代码的内容**（渲染出来看得见） |
 * | `FencedCode` / `CodeInfo` / `CodeText` / `CodeBlock` | 同上；写在闭合围栏之后还会让围栏**收不了口** |
 * | `URL` / `LinkTitle` / `LinkLabel` | 目的地 / 标题 / 引用标签变了 ⇒ 链接解析结果变 |
 * | `LinkReference` | 整条定义失效（`[ref]: url` 不再成立） |
 * | `Escape` | `\*` 的反斜杠改了目标 ⇒ 转义结果变 |
 * | `Comment` / `CommentBlock` | 注释嵌套：外层在**第一个** `-->` 处闭合（`commentSpans` 的口径） |
 * | `TableDelimiter` | 表格分隔行被破坏 ⇒ 整张表塌成段落 |
 * | `HeaderMark` / `QuoteMark` / `ListMark` | 行首标记失效 ⇒ 块结构变 |
 * | `TaskMarker` | `[ ]` / `[x]` 不再被认成任务框 |
 * | `EmphasisMark` / `StrikethroughMark` / `LinkMark` | 强调 / 删除线 / 链接的定界符失效 |
 * | `HorizontalRule` | 分隔线塌成段落（`---` 与 `***` 都会被收成这个节点） |
 * | `HardBreak` | 行尾两空格的硬换行失效 |
 *
 * ## 刻意**不在**表里的（每一条都有实测理由）
 *
 * * `Paragraph` / `Heading` / `Blockquote` / `ListItem` / `TableRow` / `TableCell`
 *   —— 它们是**容器**，正文就在里面；收进来等于"整行都不许插"。
 * * `StrongEmphasis` / `Emphasis` / `Strikethrough` / `Link` / `Image` 外壳
 *   —— **标签内部**是合法的落点（`**加粗文字**` 中间插注释，强调照样成立）。
 *   它们各自那四种"边界"的事由里面的 `*Mark` 与 `Link` 外壳特判管着。
 * * `HTMLBlock` / `HTMLTag` —— M0 的引擎以 `html: false` 构造，HTML 就是普通文字
 *   （`md-editor/plan.ts` 的 `MATH_BLOCKED_NODES` 头注记着同一条）。
 * * `Autolink` —— 它的两个 `LinkMark` 加一个 `URL` 已经把 `[0, to]` 全盖住了，
 *   单独收进来只是重复一遍。
 */
export const ANNOTATION_GUARD_NODES: readonly string[] = [
  // ── 内容 / 目的地：插进去就变成它的一部分 ──
  'InlineCode',
  'CodeMark',
  'FencedCode',
  'CodeInfo',
  'CodeText',
  'CodeBlock',
  'URL',
  'LinkTitle',
  'LinkLabel',
  'LinkReference',
  'Escape',
  // ── 批注自己：不许嵌套 ──
  'Comment',
  'CommentBlock',
  // ── 表格的分隔行（Lezer 把整行收成一个节点） ──
  'TableDelimiter',
  // ── 标记类：碰一下改解析 / 改块结构 ──
  'HeaderMark',
  'QuoteMark',
  'EmphasisMark',
  'StrikethroughMark',
  'LinkMark',
  'ListMark',
  'TaskMarker',
  'HorizontalRule',
  'HardBreak',
];

const GUARD: ReadonlySet<string> = new Set(ANNOTATION_GUARD_NODES);

/**
 * 守卫表里**必须撑到整行**的那几个（见 `guardRanges` 第 2 条）。
 *
 * 只有代码块两类：它们的"内容"是从**行首**开始的（缩进也算内容的一部分），
 * 而语法树给的 `from` 在缩进之后。其余的守卫节点都是行内的东西，
 * 撑到整行会把一整行都挡掉。
 */
const BLOCK_GUARD: ReadonlySet<string> = new Set(['CodeBlock', 'FencedCode']);

/**
 * **外壳里没有 `URL` 子节点**的链接类节点 —— 整段（闭区间）不许碰。
 *
 * ## 为什么这一条不是"多收一个节点名"就能表达的
 *
 * `Link` 有两种完全不同的形态，而它们的**区别不在节点类型上**：
 *
 * | 源码 | 树 | 在标签中间插注释会怎样 |
 * |---|---|---|
 * | `[文字](http://a.b)` | `Link` 里有 `URL` | 没事 —— 标签是**照原样渲染**的文字 |
 * | `[文字][ref]` | `Link` 里是 `LinkLabel`，**没有** `URL` | **链接没了** —— 引用式链接是拿**标签原文**去查定义的，而标签里多了一串 `<!-- … -->` ⇒ 查不到 |
 * | `[文字]`（快捷式，有定义） | 同上，也没有 `URL` | 同上 |
 * | `正文[^1]` | 脚注引用也被 Lezer 收成 `Link`（**实测**），同样没有 `URL` | 同上 —— 引用查不到，`sup` 整个消失 |
 *
 * 那三种"没有 `URL`"的形态，危险区域是**整个 `Link`**（含标签内部的文字），
 * 因为决定成败的是标签的**原文**而不是某一段子区间。有 `URL` 的那种则只有
 * 定界符与目的地危险 —— 而它们已经由 `LinkMark` / `URL` 管着了。
 *
 * ⚠️ 判据是"**子节点里有 `URL`**"，不是"标签文字是不是纯文字"。写成后者的话
 * `[**粗**][ref]` 这种带格式的标签会漏掉。
 */
const LINK_SHELLS: ReadonlySet<string> = new Set(['Link', 'Autolink']);

/** 一次对拍最多做多少次渲染。见文件头"一处如实写下的上限"。 */
export const MAX_RENDER_PROBES = 64;

/** 落点的结论。**判别联合**：三种收场各自带着自己那一半事实。 */
export type AnnotationPlacement =
  /**
   * 插在 `at`（原文坐标 —— 它就是要交给编辑器的那个偏移）。
   *
   * `shifted` = 为了避开守卫表与渲染对拍，落点从选区右端往右挪了多少格。
   * 状态栏不必显示它，但用例要能断言"该挪的时候挪了、不该挪的时候没挪"。
   *
   * `probes` = 这次一共做了几次**渲染对拍**（被守卫表挡掉的候选不计）。
   * 它是**性能事实**，不是正确性事实 —— 但"守卫表哪天被人删了"这件事
   * 只有它能看见（删掉之后结论照样对，只是每个候选都要渲染一次）。
   * 所以它如实交出来，让判据能分开报这两件事。
   */
  | { readonly kind: 'at'; readonly at: number; readonly shifted: number; readonly probes: number }
  /** 选区本身就不能挂（四种理由见 `SelectionRejection`）。 */
  | { readonly kind: 'rejected'; readonly reason: SelectionRejection }
  /**
   * 从选区右端一路到行尾都没有安全落点。`searched` 就是**试过的候选位置的范围**
   * （含两端）—— 即 `[selection.to, 行尾]`，**不是**整行。
   *
   * ⚠️ 这个字段叫 `searched` 而不是 `line`：它曾经叫 `line`，而那个名字撒了谎
   * （起点是选区右端，不是行首），症状是读的人以为 `from` 是行首、把它当
   * "这一行的起点"去用。`probes` 同上（撞上限时它就等于 `MAX_RENDER_PROBES`）。
   */
  | { readonly kind: 'no-safe-spot'; readonly searched: SourceRange; readonly probes: number };

/** 一次插入要派给编辑器的东西。**不含任何 CodeMirror 类型**（纯偏移）。 */
export interface AnnotationEdit {
  /** 插入位置（原文坐标）。 */
  readonly from: number;
  /** 插进去的源码，`<!-- 内容 -->`。 */
  readonly insert: string;
  /**
   * 插完之后，**占位内容**在新文档里的区间 —— 界面据此把它选中，
   * 于是用户一打字就把它替换掉（`Mod+Shift+R` 的"就地打字"形态）。
   */
  readonly content: SourceRange;
}

/**
 * 落点在不在守卫表里。**闭区间**（理由见 `ANNOTATION_GUARD_NODES`）。
 *
 * 交回 `true` 只代表"这里**大概**不能插" —— 权威是 `sameTree` 那一次对拍。
 * 反过来（交回 `false` 但实际不能插）是**允许**的：扫描会往右接着找。
 */
export function guardedAt(ranges: readonly SourceRange[], at: number): boolean {
  return ranges.some((range) => range.from <= at && at <= range.to);
}

/**
 * 把源码与语法树收成一张"不许碰"的区间表。
 *
 * 一次遍历（`walkSyntax` 前序）+ 一次扫换行，所以每一条批注只付一次
 * O(源码 + 树) —— 而不是"每一个候选落点都重新走一遍树"（那会让一行几百字符的
 * 文档变成 O(行 × 树)）。
 *
 * ## 三类区间，各自的理由都不是"多挡一点更保险"
 *
 * 1. **`ANNOTATION_GUARD_NODES` 里那些节点** —— 见那张表。
 * 2. **块级代码块撑到整行**（`normalizeToLines`）。语法树给的 `CodeBlock.from`
 *    在缩进**之后**（实测 `    indented` ⇒ `CodeBlock [4,12)`），而往那四个空格里
 *    插注释会让整块塌成普通段落。这条不是新发现 —— `md-editor/lines.ts` 的头注
 *    早就把它写下来了（块级装饰必须归一化到整行，同一个原因）。
 * 3. **空行**（零宽区间）。往空行里插一条注释，那一行就成了"独占一行的注释" ——
 *    而独占一行的注释会把**前后两段并成一段**（实测：`'正文\n\n第二段'` 的第 3 位
 *    插进去，两个段落变成一个）。零宽区间配上闭区间判据正好表达"只有这一个位置"。
 */
export function guardRanges(source: string, root: SyntaxNode): SourceRange[] {
  const ranges: SourceRange[] = [];

  walkSyntax(root, (node) => {
    if (GUARD.has(node.name)) {
      // ⚠️ 收了它就不再往下走：`FencedCode` 里面的 `CodeText` / `CodeMark`
      // 都在它里面，重复收只是让表变长（判定是"任一命中"）。
      // 而 `Comment` 也不该往下 —— 注释内部没有比它更该管的节点。
      ranges.push(
        BLOCK_GUARD.has(node.name) ? normalizeToLines(source, node) : { from: node.from, to: node.to },
      );
      return false;
    }
    if (LINK_SHELLS.has(node.name) && !hasUrlChild(node)) {
      ranges.push({ from: node.from, to: node.to });
      return false;
    }
    return undefined;
  });

  ranges.push(...emptyLineSpots(source));
  return ranges;
}

/**
 * **空行**的位置（零宽区间）。见 `guardRanges` 第 3 条。
 *
 * 口径与 `lineStartAt` / `lineEndAt` 同源（都只认 `\n`）：一个位置 `p` 是空行
 * 当且仅当它**同时**是行首与行尾。
 *
 * * 文件开头那一行是空的（`source[0] === '\n'`）；
 * * 两个换行**相邻**时，后一个换行所在的位置是空行（`'\n\n'` 的中间那个位置）；
 * * 文件以换行结尾时，末尾那个"幻影空行"也算（`'a\n'` 的位置 2）。
 *
 * ## ⚠️ 两个分支**不等价**，而其中一半是冗余的（突变验证实测，2026-10-10）
 *
 * `source[index - 1] === '\n'` 那一半与后半分支在**同一个位置**上重复：两个换行
 * 相邻时（位置 `p` / `p + 1`），后半在 `index = p` 处推的是 `p + 1`，而前半在
 * `index = p + 1` 处推的**也是** `p + 1` ⇒ 删掉前半的这一半，结论一个字都不变。
 * 只有 `index === 0` 那一半是独有的，而位置 0 今天**到不了**：`planAnnotation`
 * 的候选从 `selection.to` 起，而空选区在 `selectionRejection` 就被拒了 ⇒
 * `at ≥ 1` 恒成立。所以它是"留着不吃亏"的保险，不是承重的那一半。
 *
 * 差分探针实测（不是推理）：把**整个前半**删掉，全套用例**全绿**；而 `'\n正文' @0`
 * 确实**不安全**（`<!-- 注 -->\n正文` 的树与原文不同 —— 开头一条独占一行的注释
 * 会把后面那一段并进来），所以这一半**不是错的**，只是今天用不上。
 */
function emptyLineSpots(source: string): SourceRange[] {
  const spots: SourceRange[] = [];

  for (let index = source.indexOf('\n'); index >= 0; index = source.indexOf('\n', index + 1)) {
    if (index === 0 || source[index - 1] === '\n') {
      spots.push({ from: index, to: index });
    }
    const next = index + 1;
    if (next === source.length || source[next] === '\n') {
      spots.push({ from: next, to: next });
    }
  }

  return spots;
}

/** 这个节点里（含自身）有没有 `URL` 子节点。见 `LINK_SHELLS`。 */
function hasUrlChild(node: SyntaxNode): boolean {
  let found = false;
  walkSyntax(node, (child) => {
    if (child.name === 'URL') {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

/**
 * 两棵渲染树**逐字段**相同吗。见文件头"不比字符串"那一节。
 *
 * 只认 `node.ts` 的两种判别标签。属性表按**键**比（不按键序），
 * 所以"同一批属性、写法顺序不同"不会造成假警报。
 */
export function sameTree(a: readonly RenderNode[], b: readonly RenderNode[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined || right === undefined || left.kind !== right.kind) {
      return false;
    }
    if (left.kind === 'text' && right.kind === 'text') {
      if (left.text !== right.text) {
        return false;
      }
      continue;
    }
    if (left.kind === 'element' && right.kind === 'element') {
      if (left.tag !== right.tag || !sameAttrs(left.attrs, right.attrs)) {
        return false;
      }
      if (!sameTree(left.children, right.children)) {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
}

function sameAttrs(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) {
    return false;
  }
  for (const key of keys) {
    if (a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

/**
 * 把占位**内容**摊成真正要插进源码的那串文本。
 *
 * ## 为什么要有这个函数（它是本模块的一处**改名收口**）
 *
 * 第一版里两个函数都收一个叫 `comment` 的参数，而它俩的含义**不一样**：
 * `planAnnotation` 收的是**整条注释文本**（`<!-- 注 -->`），`annotationEdit`
 * 收的是**占位内容**（`注`）。同一个名字两种含义，而它的症状是
 * "对拍用的是 `<!-- 注 -->`、真插进去的是 `<!-- 注 -->`" —— 前者是拿整条文本
 * 当内容又包了一层定界符，于是**对拍的构造与实际插的不是同一个东西**，
 * 判据于是失效，而它**不报错**（`annotation-placement.test.ts` 里那条
 * "占位内容真的落在注释里面"就是被这个抓出来的）。
 *
 * 现在统一成"**只收内容**"：定界符一律由 `md-editor` 的 `buildAnnotation`
 * 拼（那是它唯一的真源，`ANNOTATION_OPEN` / `ANNOTATION_CLOSE` 也在那边）。
 *
 * ⚠️ 内容不合法时**抛**：调用方给的是界面上那个固定的占位词（`App.tsx` 按当前
 * 语言查表），走到这里说明那是**编程错误**（不是运行时状况），宁可当场炸也别
 * 悄悄插一条读不回来的批注（`mapping.ts` 的 `lineAttributesFor` 是同一条立场）。
 */
export function annotationText(content: string): string {
  const built = buildAnnotation(content);
  if (!built.ok) {
    throw new Error(`占位批注内容不合法（${built.reason}）—— 这是编程错误，不是运行时状况`);
  }
  return built.text;
}

/** 把注释插在 `at` 之后，渲染树还一样吗。**判据本身**。 */
export function insertKeepsRendering(
  source: string,
  baseline: readonly RenderNode[],
  at: number,
  /** 要插进去的**整条注释文本**（`<!-- 注 -->`），不是内容 —— 见 `annotationText`。 */
  text: string,
): boolean {
  const inserted = source.slice(0, at) + text + source.slice(at);
  return sameTree(baseline, renderDocument(inserted).nodes);
}

/** `planAnnotation` 的输入。 */
export interface AnnotationPlanInput {
  readonly source: string;
  readonly root: SyntaxNode;
  /** 用户选中的那一段（**源码坐标**）。 */
  readonly selection: SourceRange;
  /**
   * 批注的**占位内容**（`批注` / `note`）—— 两个定界符之间那几个字。
   *
   * ⚠️ 不是整条 `<!-- 批注 -->`：定界符由 `buildAnnotation` 拼，
   * 而这个字符串会被 `annotationEdit` 用来算"插完之后要选中哪一段"。
   */
  readonly content: string;
}

/**
 * 算落点。**这是本模块唯一的入口。**
 *
 * 三步，顺序不能换：
 *
 * 1. **选区闸**（`selectionRejection`）—— 选区本身就不能挂时，落点无从谈起。
 *    转交而不是重写：两份口径分叉的症状见文件头。
 * 2. **从选区右端往右扫**（到**行尾**为止）：先过守卫表，再过渲染对拍。
 *    ⚠️ 扫描上界是**行尾**，因为锚点本来就是行级的（`md-editor/annotate.ts`
 *    的"锚点"那一节）：落点跑到下一行去，锚点会落到一段与选区无关的文字上。
 * 3. 一个都没过 ⇒ `no-safe-spot`。
 *
 * ⚠️ **往右挪是刻意的，不往回退**。往回退会越过用户选中的第一个字，
 * 于是"批注挂在选区之前"—— 那不是用户点的那一段。
 */
export function planAnnotation(input: AnnotationPlanInput): AnnotationPlacement {
  const { source, root, selection } = input;

  const rejected = selectionRejection(source, selection);
  if (rejected !== null) {
    return { kind: 'rejected', reason: rejected };
  }

  const lineEnd = lineEndAt(source, selection.to);
  const ranges = guardRanges(source, root);
  // 要插的那串文本。**在选区闸之后**才拼 —— 选区本身就不合法时没必要付这一步，
  // 而且那样"空选区"与"占位内容不合法"同时发生时，报的是前者（更贴近用户看到的事）。
  const text = annotationText(input.content);

  let probes = 0;
  /**
   * 原文的渲染树。**惰性算**，因为它是这一路最贵的一步
   * （`renderDocument` 是整篇解析，与正文那条去抖重解析同一个量级）。
   *
   * 惰性不是微优化：整块被守卫表挡掉时（选区在围栏里、或整行是表格分隔行）
   * 一个候选都不会走到对拍那一步，于是这里**一次解析都不付**。
   * 提前算的话那两种情形要白付一次整篇解析 —— 而在 10MB 文档上那是
   * 几百毫秒（`tests/perf/baseline.json` 的 `parse-10mb` 记着这个量级）。
   */
  let baseline: readonly RenderNode[] | null = null;

  for (let at = selection.to; at <= lineEnd; at += 1) {
    if (guardedAt(ranges, at)) {
      continue;
    }
    if (probes >= MAX_RENDER_PROBES) {
      break;
    }
    baseline ??= renderDocument(source).nodes;
    probes += 1;
    if (insertKeepsRendering(source, baseline, at, text)) {
      return { kind: 'at', at, shifted: at - selection.to, probes };
    }
  }

  return { kind: 'no-safe-spot', searched: { from: selection.to, to: lineEnd }, probes };
}

/**
 * 把一次落点摊成"要派给编辑器的改动"。
 *
 * ⚠️ 占位内容的位置用 `indexOf` 在**构造出来的文本里**定位，而不是
 * 硬编"两个定界符与内容之间各一个空格"那条形状约定 —— 那条约定住在
 * `buildAnnotation` 里，抄一份到这里就是第二处口径。
 *
 * ⚠️ `content` 是**占位内容**（`批注`），不是整条 `<!-- 批注 -->` —— 见
 * `annotationText` 那一节（那里记着把这两种含义混起来会出什么事）。
 * 不合法时**抛**，理由同 `annotationText`。
 */
export function annotationEdit(at: number, content: string): AnnotationEdit {
  const text = annotationText(content);

  const contentFrom = at + text.indexOf(content, ANNOTATION_OPEN.length);
  return {
    from: at,
    insert: text,
    content: { from: contentFrom, to: contentFrom + content.length },
  };
}

// ---------------------------------------------------------------------------
// 失败理由与用户文案
// ---------------------------------------------------------------------------

/**
 * 一次批注请求**没能插进去**的理由。
 *
 * 五条来自落点判据（`planAnnotation` 的两种收场展开），一条来自**档**：
 *
 * | 理由 | 谁判的 | 构造上到得了吗 |
 * |---|---|---|
 * | `read-mode` | 界面（`EditorPane` 看不见时） | 到得了 —— 用户在阅读态按了键 |
 * | `empty-selection` | `md-editor` 的 `selectionRejection` | 到得了 —— **最常见的一种**（只把光标放在某处就按） |
 * | `blank-selection` | 同上 | 到得了（选中了换行或一串空白） |
 * | `selection-spans-lines` | 同上 | 到得了（批注的锚点是行级的，不许跨行） |
 * | `out-of-range` | 同上 | **到不了** —— 选区来自 `EditorView`，坐标必然是本文档的合法区间 |
 * | `no-safe-spot` | 本模块的 `planAnnotation` | 到得了（选区在围栏里、或整行都是表格分隔行） |
 *
 * ⚠️ **`read-mode` 不是"落点判据"的结论**，它说的是"这一档根本做不了这件事"。
 * 把它并进这个联合而不是另开一条通路，是因为**对用户来说它们长得一模一样**：
 * 按了键、批注没出现、需要一句解释。分开处理的话，两条路的文案会各写一份，
 * 而"阅读态那条没接上"的症状恰好是**什么都不显示**。
 */
export type AnnotationMiss = SelectionRejection | 'no-safe-spot' | 'read-mode';

/**
 * 失败时要给用户看的两段字。与 `tableReveal.ts` 的 `RevealMissCopy` **同一个形状、
 * 同一条分工**：状态栏上那一项宽度是硬约束（旁边还挤着编码、行尾、字节数），
 * 所以短的那一句放 `label`，完整解释（为什么、怎么办）放 `detail`。
 */
export interface AnnotationMissCopy {
  /** 状态栏上那一小段。**尽量短** —— 它是常驻项，不是弹窗。 */
  readonly label: string;
  /** `title` 里的完整解释。 */
  readonly detail: string;
}

/**
 * 理由 → 文案的**键**表。⚠️ 存键不存字：模块级取值会在 import 那一刻就把字翻好，
 * 切语言时永远不会变（与 `tableReveal.ts` 的 `REVEAL_MISS_KEYS` 同一条坑）。
 *
 * ## 为什么是 `Partial`，以及为什么少了的那一条不是漏了
 *
 * `out-of-range` **构造上到不了**（见 `AnnotationMiss` 那张表）—— 给一条不可达的
 * 分支编一句人话，等于把"这里应该什么都不发生"改写成"这里会显示一句话"，
 * 而下一个人会以为它真的会出现。这与 `tableReveal.ts` 只给 `no-cell` 文案、
 * `app/save.ts` 的 `saveFailureMessage` 按 code 查表是同一条纪律。
 *
 * ⚠️ 反过来：**其余五条一条都不能少**。少一条的症状是"按了键、什么都没发生、
 * 也没有任何解释"—— 而那正是本仓最不愿意留的一类毛病（点得出来的失败不许静默）。
 * 用例逐个问，不问整体长度。
 */
const ANNOTATION_MISS_KEYS: Partial<
  Record<AnnotationMiss, { readonly label: MessageKey; readonly detail: MessageKey }>
> = {
  'read-mode': {
    label: MESSAGE_KEYS.annotationReadModeLabel,
    detail: MESSAGE_KEYS.annotationReadModeDetail,
  },
  'empty-selection': {
    label: MESSAGE_KEYS.annotationEmptyLabel,
    detail: MESSAGE_KEYS.annotationEmptyDetail,
  },
  'blank-selection': {
    label: MESSAGE_KEYS.annotationBlankLabel,
    detail: MESSAGE_KEYS.annotationBlankDetail,
  },
  'selection-spans-lines': {
    label: MESSAGE_KEYS.annotationMultilineLabel,
    detail: MESSAGE_KEYS.annotationMultilineDetail,
  },
  'no-safe-spot': {
    label: MESSAGE_KEYS.annotationNoSpotLabel,
    detail: MESSAGE_KEYS.annotationNoSpotDetail,
  },
};

/**
 * 这一次失败该说什么；不该说的（构造上到不了的）交回 `null`。
 *
 * 调用方**必须**把 `null` 当"什么都不显示"，不许兜一句通用文案 ——
 * 那会把"这里缺一条文案"这个可见信号盖住。
 *
 * ⚠️ **在这里取字**（而不是在表里存好）：调用方是 `StatusBar` 的渲染路径，
 * 所以每次渲染都会重取一次 —— 切语言就跟着变。
 */
export function annotationMissCopy(miss: AnnotationMiss): AnnotationMissCopy | null {
  const keys = ANNOTATION_MISS_KEYS[miss];
  if (keys === undefined) {
    return null;
  }
  return { label: t(keys.label), detail: t(keys.detail) };
}

/**
 * 把"按了一次 `Mod+Shift+R`"摊成一件**要做的事**。界面那边只剩派发。
 *
 * 两种收场：派一次插入事务，或者记下一条失败理由。**没有第三种** ——
 * 所以这个联合是穷尽的，调用方的 `switch` 漏一支 `tsc` 就红。
 */
export type AnnotationRun =
  | { readonly kind: 'edit'; readonly edit: AnnotationEdit }
  | { readonly kind: 'miss'; readonly miss: AnnotationMiss };

/** `planAnnotationRun` 的输入 —— 就是 `AnnotationPlanInput` 加上"哪一档"。 */
export interface AnnotationRunInput extends AnnotationPlanInput {
  /**
   * 编辑器此刻**可见吗**（也就是"在编辑 / 源码档吗"）。
   *
   * ## 为什么阅读态直接判失败，而不是"试着插一下"
   *
   * 阅读态**没有源码坐标可言**：用户选中的是渲染出来的 DOM 文字，而源码里
   * 同一段文字可能被标记切开（`**粗**` 的星号、链接的目的地、被剥掉的批注…），
   * 两者之间没有一份对得上的映射 —— 本仓已经在"阅读态点表格那一格"上
   * 实测过跨解析器数格子会被证伪（`app/table-selection.ts` 头注）。
   *
   * 所以这一档如实说"要切到编辑态"，而不是猜一个偏移插进去。猜错的症状是
   * **批注挂在另一段文字上**，而它不报错、也不指向真因。
   */
  readonly editable: boolean;
}

/**
 * 算这次请求要做什么。**接线层唯一的入口**（`EditorPane` 调它）。
 *
 * 顺序不能换：先判档，再判选区，最后算落点 —— 每一步都是下一步的前提，
 * 而倒过来的症状是"阅读态按一下，得到的是'先选中文字'"（说了一句对的、
 * 但不是他此刻该听的话）。
 */
export function planAnnotationRun(input: AnnotationRunInput): AnnotationRun {
  if (!input.editable) {
    return { kind: 'miss', miss: 'read-mode' };
  }

  const placement = planAnnotation(input);
  if (placement.kind === 'rejected') {
    return { kind: 'miss', miss: placement.reason };
  }
  if (placement.kind === 'no-safe-spot') {
    return { kind: 'miss', miss: 'no-safe-spot' };
  }
  return { kind: 'edit', edit: annotationEdit(placement.at, input.content) };
}
