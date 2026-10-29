/**
 * **结构对照矩阵的真源表** —— `docs/06` §P1-03 要的那张矩阵的数据形态。
 *
 * ## 它回答的问题
 *
 * 同一份 Markdown 经过五条不同的路径（阅读态 markdown-it、编辑态 Lezer、
 * 保存、HTML 导出、Typst 导出），**每条路径认不认这个结构、认不出来时留不留痕**。
 * 两套解析器（`md-render` 的 markdown-it / `md-editor` 的 Lezer）对同一个结构的
 * 边界与降级规则此前从来没有一张逐结构的契约 —— 症状是
 * "同一份文件在阅读态是表格、在编辑态是普通段落"，而**两边都不报错**。
 *
 * ## 表里写的是**期望**，不是观测
 *
 * 观测在 `observe.ts` 里跑真实链路取。`structures.test.ts` 拿这张表逐格对账，
 * 所以"表改了、行为没改"与"行为改了、表没改"**都会红** —— 这正是矩阵要有牙的地方。
 * 表里任何一个数字都不是抄观测的：抄一份观测进表，等于让表变成观测的复印件，
 * 而复印件与原件一起错的时候，两边都是绿的。
 *
 * ## 覆盖度不是手数的
 *
 * `docs/06` §P1-03 用一句话点名了要覆盖的结构（"标题、段落、……、异常输入"）。
 * 那张名单**从文档原文里解析出来**（见 `PLAN_SENTENCE_ANCHOR`），
 * 判据要求每个被点名的词都能在这张表里找到归属 —— 手抄一份名单进代码，
 * 文档加了第 21 个结构时不会有任何东西响。结构总数同样从文档里解析
 * （"至少 20 个"），不写死在代码里。
 *
 * ## 文件结构那几族为什么不在这里给夹具
 *
 * 混合行尾 / BOM / 非 UTF-8 / 长行 / 异常输入考的是**字节**，不是语法。
 * 它们的真源已经是 `tests/roundtrip/corpus.json`（由 `tools/gen-roundtrip-corpus.py`
 * 生成），这里只声明"哪一族认哪几份语料"，判据做**两向**核对：
 * 引用不存在的语料要红，语料里冒出一份不属于任何一族的也要红。
 *
 * 重新推一遍字节语义会有两个后果，都是坏的：一是造出第二份真源（弱的那一份），
 * 二是把 `md-fs` 的解码规则在 JS 里再实现一遍 —— 那是**冻结模块**的职责。
 */

import { type DecorationKind } from '@markdownbuddy/md-editor';
import { type DegradedKind } from '@markdownbuddy/md-export';

// ---------------------------------------------------------------------------
// 期望的形状
// ---------------------------------------------------------------------------

/** 阅读态期望。 */
export interface ReadExpectation {
  /** **顶层**元素的标签序列（按文档顺序）—— 块级结构的骨架。 */
  readonly topTags: readonly string[];
  /** 整棵子树里出现过的标签（升序、去重）—— 行内结构靠它露面（`em` / `del` / `img`…）。 */
  readonly allTags: readonly string[];
  /** 必须**原样**出现在阅读态正文里的源码片段（内容保全）。 */
  readonly keeps: readonly string[];
  /** 阅读态应当**消化掉**的源码片段（本表里唯一一例是批注的注释标记）。 */
  readonly drops?: readonly string[];
  /** `<img>` 的 `src`（升序、去重）。只有图片结构给。 */
  readonly imageSrcs?: readonly string[];
}

/** 编辑态期望。 */
export interface EditExpectation {
  /**
   * **产出**的装饰种类，升序、去重。
   *
   * 这是一条**精确**判据（不是"包含"）：多一个少一个都要红。
   * 写成包含式的话，"某个种类悄悄不再产出"永远不会被看见。
   */
  readonly kinds: readonly DecorationKind[];
  /**
   * `kinds` 为空时**必须**给：为什么这一行没有装饰。
   *
   * 它同时是给用户的**文案**（`docs/06` §P1-03 要"每个差异都有理由和用户文案"）。
   * 空着 = 这一格没人解释过，判据当场红。
   */
  readonly gap?: string;
  /** 与另一列口径不同时写清差别（进文档）。 */
  readonly note?: string;
}

/** 导出态期望（HTML 与 Typst 共用形状）。 */
export interface ExportExpectation {
  /** 产物里必须出现的片段（内容保全）。 */
  readonly keeps: readonly string[];
  /** 降级台账的种类，升序、去重。 */
  readonly degraded: readonly DegradedKind[];
  readonly note?: string;
}

/** 一个**语法**结构。 */
export interface StructureRow {
  readonly id: string;
  /** 中文名（进文档）。 */
  readonly name: string;
  /** `docs/06` §P1-03 点名的那几个词。判据拿它跟文档原文对账。 */
  readonly docNames: readonly string[];
  /** 夹具。**最小可复现**：只覆盖这一个结构，不夹带别的。 */
  readonly source: string;
  readonly read: ReadExpectation;
  readonly edit: EditExpectation;
  readonly html: ExportExpectation;
  readonly typst: ExportExpectation;
}

/**
 * 一族**文件**结构 —— 认 `tests/roundtrip/corpus.json` 里的哪几份。
 *
 * ⚠️ 与 `StructureRow` 的差别不是"分类偏好"：这几族没有 `source` 夹具，
 * 因为它们的判据在**字节**上，而字节的真源是语料清单，不是这里。
 */
export interface CorpusFamily {
  readonly id: string;
  readonly name: string;
  readonly docNames: readonly string[];
  /** 语料清单里的文件名（判据会核对它们在清单里真的存在）。 */
  readonly cases: readonly string[];
  /** 这一族考的是什么（进文档）。 */
  readonly what: string;
}

// ---------------------------------------------------------------------------
// 语法结构（18 行）
// ---------------------------------------------------------------------------

/** 区块结构（`docs/06` §P1-03 点名的那一批）。 */
export const STRUCTURES: readonly StructureRow[] = [
  {
    id: 'heading',
    name: '标题',
    docNames: ['标题'],
    source: '# 标题一\n\n正文一段\n',
    read: { topTags: ['h1', 'p'], allTags: ['h1', 'p'], keeps: ['标题一', '正文一段'] },
    edit: {
      kinds: ['heading', 'hide-mark'],
      note: '`heading` 是版式类（`block-layout`，永不跳过），藏起来的是 `#`，由标题样式接替。',
    },
    html: { keeps: ['<h1 data-level="1"', '标题一'], degraded: [] },
    typst: { keeps: ['= 标题一'], degraded: [] },
  },
  {
    id: 'paragraph',
    name: '段落',
    docNames: ['段落'],
    source: '第一段。\n\n第二段。\n',
    read: {
      topTags: ['p', 'p'],
      allTags: ['p'],
      keeps: ['第一段。', '第二段。'],
    },
    edit: {
      kinds: [],
      gap: '段落没有装饰 —— 它就是"什么都没有"，不需要样式也不藏任何标记（`DECORATION_KINDS` 里刻意没有 `Paragraph`）。',
    },
    html: { keeps: ['<p>第一段。</p>', '<p>第二段。</p>'], degraded: [] },
    typst: { keeps: ['第一段。', '第二段。'], degraded: [] },
  },
  {
    id: 'emphasis',
    name: '强调',
    docNames: ['强调'],
    source: '**粗体** 与 *斜体* 与 ~~删除~~ 与 `行内代码`\n',
    read: {
      topTags: ['p'],
      allTags: ['code', 'del', 'em', 'p', 'strong'],
      keeps: ['粗体', '斜体', '删除', '行内代码'],
    },
    edit: {
      kinds: ['emphasis', 'hide-mark', 'inline-code', 'strikethrough', 'strong'],
      note: '四种行内样式共用 `hide-mark` 藏标记（`**` / `*` / `~~` / 反引号），各自的样式由对应的行内种类接替。',
    },
    html: {
      keeps: ['<strong>粗体</strong>', '<em>斜体</em>', '<del>删除</del>', '<code>行内代码</code>'],
      degraded: [],
    },
    typst: {
      keeps: ['*粗体*', '_斜体_', '#strike[删除]', '`行内代码`'],
      degraded: [],
      note: '用星号/下划线而不是 `#strong[…]` —— Typst 的 `*x*` 就是加粗，少一层函数调用。',
    },
  },
  {
    id: 'link',
    name: '链接',
    docNames: ['链接'],
    source: '[链接](https://example.com "链接标题")\n',
    read: { topTags: ['p'], allTags: ['a', 'p'], keeps: ['链接'] },
    edit: {
      kinds: ['hide-mark', 'link'],
      note: '藏掉 `[` `]` `(` `)`，链接样式接替；`title` 不参与装饰。⚠️ **引用式**（`[文字][ref]`）另有第二段标签 `[ref]` 也映到 `hide-mark` —— 阅读态根本不出现它，留着会让屏幕上是 `文字[ref]`（2026-10-25 后半批，见 `md-editor` 的 `references.ts`）。',
    },
    html: {
      keeps: ['href="https://example.com"', 'title="链接标题"', 'rel="noopener noreferrer"', '链接'],
      degraded: [],
      note: '外链自动带 `rel="noopener noreferrer"` 与 `data-external="true"` —— 目标 `_blank` 的配套。',
    },
    typst: { keeps: ['#link("https://example.com")[链接]'], degraded: [] },
  },
  {
    id: 'image',
    name: '图片',
    docNames: ['图片'],
    source: '![图注](figure.png "图 1")\n',
    read: { topTags: ['p'], allTags: ['img', 'p'], keeps: [], imageSrcs: ['figure.png'] },
    edit: {
      kinds: ['hide-mark', 'image'],
      note: '`alt` 在阅读态**不进纯文本**（`flattenText` 只收文本节点），所以这一行的阅读列靠 `imageSrcs` 证明"图被认出来了"。',
    },
    html: {
      keeps: ['alt="图注"', 'data-export-missing="figure.png"'],
      degraded: ['image'],
      note: '读不到图时换成 1×1 占位并把原地址写进 `data-export-missing` —— 删掉整个元素会连 `alt` 一起丢。',
    },
    typst: {
      keeps: ['caption: [图 1]', '图片无法读取'],
      degraded: ['image'],
      note: '图注保留在 `caption:` 里，图本身是可见的占位框。',
    },
  },
  {
    id: 'code',
    name: '围栏代码块',
    docNames: ['代码'],
    source: '```ts\nconst a = 1;\n```\n',
    read: { topTags: ['pre'], allTags: ['code', 'pre'], keeps: ['const a = 1;'] },
    edit: {
      kinds: ['code-fence', 'hide-mark'],
      note: '`code-fence` 是整块替换类（`block-replace`）—— 光标压住时必须跳过，否则改不了里面的内容。',
    },
    html: { keeps: ['data-language="ts"', 'const a = 1;'], degraded: [] },
    typst: { keeps: ['#raw("const a = 1;", lang: "ts", block: true)'], degraded: [] },
  },
  {
    id: 'table',
    name: '表格',
    docNames: ['表格'],
    source: '| 名称 | 值 |\n| --- | ---: |\n| 甲 | 1 |\n',
    read: {
      topTags: ['table'],
      allTags: ['table', 'tbody', 'td', 'th', 'thead', 'tr'],
      keeps: ['名称', '值', '甲'],
    },
    edit: {
      kinds: ['table'],
      note: '`TableDelimiter`（`|` 与整条分隔行）**刻意不藏** —— 藏了表格会塌成普通文字，那是内容丢失。',
    },
    html: { keeps: ['<th>名称</th>', 'data-align="right"'], degraded: [] },
    typst: { keeps: ['table.header([名称], [值])', 'align: (auto, right)'], degraded: [] },
  },
  {
    id: 'tasklist',
    name: '任务列表',
    docNames: ['任务列表'],
    source: '- [x] 做完\n- [ ] 没做\n',
    read: { topTags: ['ul'], allTags: ['input', 'li', 'ul'], keeps: ['做完', '没做'] },
    edit: {
      kinds: ['list', 'task'],
      note: '`task` 是**行内**种类（实测 `Task` 节点的 `from` 在行中，拿它当块级会当场违约）。`ListMark` 不藏，圆点由样式接替。',
    },
    html: { keeps: ['type="checkbox"', 'disabled=""', '做完'], degraded: [] },
    typst: { keeps: ['- ☑ 做完', '- ☐ 没做'], degraded: [] },
  },
  {
    id: 'blockquote',
    name: '引用',
    docNames: ['引用'],
    source: '> 引用第一行\n> 引用第二行\n',
    read: { topTags: ['blockquote'], allTags: ['blockquote', 'p'], keeps: ['引用第一行', '引用第二行'] },
    edit: { kinds: ['blockquote', 'hide-mark'], note: '藏 `>`，左边框接替。' },
    html: { keeps: ['<blockquote>', '引用第一行'], degraded: [] },
    typst: { keeps: ['#quote(block: true)'], degraded: [] },
  },
  {
    id: 'footnote',
    name: '脚注',
    docNames: ['脚注'],
    source: '正文[^1]\n\n[^1]: 脚注定义\n',
    read: {
      topTags: ['p', 'section'],
      allTags: ['a', 'li', 'ol', 'p', 'section', 'sup'],
      keeps: ['正文', '脚注定义'],
    },
    edit: {
      kinds: [],
      gap: '⚠️ **阅读/编辑语义分叉**：阅读态认成脚注（`section[data-footnotes]` + `sup`），编辑态把 `[^1]` 当**普通源码**显示 —— 用户看到的是自己写下的 `[^1]`，可正常编辑、可改标签。2026-10-25 之前它被当成链接（`link` + 方括号被藏），屏幕上剩一个蓝色的 `^1`，那是**内容丢失**：方括号是用户写的字符。⚠️ **判据已经有了**（`md-editor` 的 `references.ts` 能查定义表，"这个 `[^1]` 是不是脚注引用"问得出来），缺的是**渲染形态**：上标要的是 `sup` + 一个**编号**，而编号按"首次引用顺序"排（`md-render` 的 `footnote.ts` 规则 1），那是整篇文档的事 —— 按标签字面显示一个数字会与阅读态分叉，比现在更糟。',
    },
    html: { keeps: ['data-footnote-ref', 'data-footnotes', '脚注定义'], degraded: [] },
    typst: {
      keeps: ['#footnote[脚注定义]'],
      degraded: [],
      note: '定义体在**引用处**展开，文末那一段不再单独输出（分页排版里没有那个编号体系）。',
    },
  },
  {
    id: 'math',
    name: '公式',
    docNames: ['公式'],
    source: '行内 $E = mc^2$ 结束\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n',
    read: {
      topTags: ['p', 'div'],
      allTags: ['div', 'p', 'span'],
      keeps: ['E = mc^2', '\\int_0^1 x^2\\,dx = \\frac{1}{3}'],
    },
    edit: {
      kinds: ['math-block', 'math-inline'],
      note: '编辑态**两种形态都装饰**（2026-10-09 补齐块级）—— 行内由 `PlanInput.mathRanges`、块级由 `PlanInput.mathBlocks` 注入的扫描产出（`md-render` 的 `findInlineMath` / `findBlockMath`，与阅读态共用同一份 `$` 边界判据），结构判据在 `md-editor` 的 `MATH_BLOCKED_NODES` / `MATH_BLOCK_BLOCKED_NODES`。⚠️ 两者的**作用域不同**：行内是 `inline`（压住就跳过，文字仍在行内），块级是 `block-replace`（压住就跳过，整块换成一棵 DOM）—— 所以这一行的两项都落在 `skipped` 里。',
    },
    html: { keeps: ['data-math="inline"', 'data-latex="E = mc^2"', 'data-math="display"'], degraded: [] },
    typst: {
      keeps: ['$E = m c^2$'],
      degraded: [],
      note: '块级公式变成 `$ integral_0^1 x^2 thin d x = frac(1, 3) $`：`\\,` 映射为 `thin`，裸字母与相邻符号名之间保留 Typst 分词边界。',
    },
  },
  {
    id: 'math-unsupported',
    name: '认不出的公式',
    docNames: ['公式'],
    source: '行内 $\\nope$ 结束\n\n$$\n\\begin{cases} a & b \\end{cases}\n$$\n',
    read: {
      topTags: ['p', 'div'],
      allTags: ['div', 'p', 'span'],
      keeps: ['行内 \\nope 结束', '\\begin{cases} a & b \\end{cases}'],
    },
    edit: {
      kinds: ['math-block', 'math-inline'],
      note: '与公式同一支：编辑态**也**装饰它（边界判据只看 `$` 配对，不认识 `\\nope`）。⚠️ 这一列只记**装饰种类**，所以"渲染得出来"与"渲染不出来"在矩阵里看不出区别 —— 那件事发生在 widget **里面**（`math/paint.ts` 降级成源码 + `data-math-state="degraded"`），编辑态的那套外观在 `app.css` 的 `.cm-md-math-widget` 与 `[data-block="math"]` 两处规则里。',
    },
    html: {
      keeps: ['data-latex="\\nope"', 'data-math="display"'],
      degraded: [],
      note: 'HTML 侧不记账：公式在 HTML 里是**建树时同步渲染**的（`paintMathTree` 那条路），本层看不到渲染失败 —— 它的降级由 `renderHtmlBody` 记，而那段需要真 DOM（见 `observe.ts` 头注）。',
    },
    typst: {
      keeps: [
        '公式未能转换',
        '#box(stroke: 0.4pt, inset: 3pt)',
        '#block(stroke: 0.4pt, inset: 6pt)',
        // ⚠️ `#raw("…")` 是 **Typst 字符串字面量**，所以里面的反斜杠被**翻倍**了
        // （`escapeTypstString` 干的）—— 这里写四个反斜杠，运行时是**两个**。
        '#raw("\\\\nope")',
        '\\\\begin{cases} a & b \\\\end{cases}',
      ],
      degraded: ['math'],
      note: '⚠️ 行内降级走 `#box`（**不打断段落**）、块级走 `#block`；两条都留了等宽源码与一条说明。源码进的是 `#raw("…")`，所以反斜杠在产物里是**翻倍**的。',
    },
  },
  {
    id: 'footnote-dangling',
    name: '悬空脚注引用',
    docNames: [],
    source: '正文[^9]\n',
    read: {
      topTags: ['p'],
      allTags: ['p'],
      keeps: ['正文[^9]'],
    },
    edit: {
      kinds: [],
      gap: '⚠️ 与脚注同一支：阅读态**根本不认**（脚注规则要求有定义），编辑态照旧显示源码 —— 这一格是**两边完全一致**的那一种（都是字面文字）。2026-10-25 之前编辑态把它当成链接，反而比阅读态"多渲染了一层"。',
    },
    html: { keeps: ['正文[^9]'], degraded: [] },
    typst: { keeps: ['正文\\[^9\\]'], degraded: [], note: '按普通文字输出，方括号转义。' },
  },
  {
    id: 'footnote-unreferenced',
    name: '未引用的脚注定义',
    docNames: [],
    source: '正文\n\n[^9]: 没人引用我\n',
    read: {
      topTags: ['p'],
      allTags: ['p'],
      keeps: ['正文'],
      drops: ['没人引用我'],
    },
    edit: {
      kinds: [],
      gap: '定义行在编辑态**照原样显示**（`[^9]:` 的冒号不再被藏）—— 阅读态整行不出现（定义不是内容），但编辑态必须看得见它才改得动，这是"源码编辑器"与"渲染结果"的固有差别，不是缺口。2026-10-25 之前那个冒号被 `LinkMark → hide-mark` 藏掉了，屏幕上是一行少了个冒号的源码。',
    },
    html: {
      keeps: ['正文'],
      degraded: [],
      note: '定义**不进产物** —— 与阅读态一致。',
    },
    typst: {
      keeps: ['正文'],
      degraded: [],
      note: '⚠️ **内容真的丢了**，而且是**上游**丢的：定义被脚注规则收进 env，而那一节只在有引用时才输出。所以导出侧看不到它、也就无从保留。`md-export` 的 `typst.ts` 头注与 `typst.test.ts` 各有一条专门记着这件事（那一条还写着"红了怎么办"）—— 本行是把这件事放进对照矩阵，让它在**跨列**视角下也看得见。',
    },
  },
  {
    id: 'mermaid',
    name: 'Mermaid 图',
    docNames: ['Mermaid'],
    source: '```mermaid\ngraph TD\n  A --> B\n```\n',
    read: { topTags: ['pre'], allTags: ['code', 'pre'], keeps: ['graph TD'] },
    edit: {
      kinds: ['code-fence', 'hide-mark'],
      note: '⚠️ 编辑态显示成**代码块**（源码可读）：`PlanInput.classifyFence` 是应用层注入的，而生产**还没有调用者** —— 于是 `graph-fence` 这个种类今天不可能被产出（见 `UNCOVERED_DECORATION_KINDS`）。',
    },
    html: {
      keeps: ['data-language="mermaid"', 'graph TD'],
      degraded: ['graph'],
      note: 'HTML 侧**记了账**（`htmlSourceDegradations`）：图没画出来，源码以代码块形态留着。',
    },
    typst: {
      keeps: ['lang: "mermaid"', 'graph TD'],
      degraded: [],
      note: 'Typst 侧**不记账**：源码一字不丢、肉眼可辨（`#raw(…, block: true)`），这在 `typst.ts` 头注里是有意为之。两列口径不同，但两列都不丢内容。',
    },
  },
  {
    id: 'echarts',
    name: 'ECharts 图',
    docNames: ['ECharts'],
    source: '```echarts\n{"xAxis":{"type":"category"}}\n```\n',
    read: { topTags: ['pre'], allTags: ['code', 'pre'], keeps: ['xAxis'] },
    edit: {
      kinds: ['code-fence', 'hide-mark'],
      note: '与 Mermaid 同一支：编辑态是代码块，`classifyFence` 未接线。',
    },
    html: { keeps: ['data-language="echarts"', 'xAxis'], degraded: ['graph'] },
    typst: { keeps: ['lang: "echarts"', 'xAxis'], degraded: [] },
  },
  {
    id: 'html',
    name: '原始 HTML 块',
    docNames: ['HTML'],
    source: '<div class="x">原始 HTML 块</div>\n',
    read: {
      topTags: ['p'],
      allTags: ['p'],
      keeps: ['<div class="x">原始 HTML 块</div>'],
    },
    edit: {
      kinds: ['html-block'],
      note: '`html-block` 是**版式类**（`block-layout`，永不跳过）而不是整块替换：编辑态要真渲染它就得把白名单后的 HTML 注入 DOM，而全仓只有一条 `innerHTML` 边界。所以本批如实降级 —— 显示源码 + 样式。',
    },
    html: { keeps: ['&lt;div class=&quot;x&quot;&gt;', '原始 HTML 块'], degraded: [] },
    typst: { keeps: ['\\<div'], degraded: [] },
  },
  {
    id: 'comment',
    name: '批注',
    docNames: ['批注'],
    source: '正文<!-- 批注 -->后续\n',
    read: { topTags: ['p'], allTags: ['p'], keeps: ['正文后续'], drops: ['<!-- 批注 -->'] },
    edit: {
      kinds: ['comment'],
      note: '编辑态把整条 `<!-- 批注 -->` 染上底色（`comment` 种类，`mark` 形态 —— 源码一个字符都不替换，能直接点进去改）。⚠️ 刻意**不藏** `<!--` / `-->`：删掉那串注释是"取消批注"的**唯一**手法，看不见的定界符等于没法取消（`mapping.ts` 的 `RENDER_MODES` 里那条注）。',
    },
    html: { keeps: ['正文后续'], degraded: [], note: '批注内容**不进产物**（这是它的语义，不是丢失）：注释被消化掉。' },
    typst: { keeps: ['正文后续'], degraded: [] },
  },
  {
    id: 'nested-list',
    name: '嵌套列表',
    docNames: ['嵌套列表'],
    source: '- 一层\n  - 二层\n    - 三层\n',
    read: { topTags: ['ul'], allTags: ['li', 'ul'], keeps: ['一层', '二层', '三层'] },
    edit: {
      kinds: ['list'],
      note: '三层列表被合并规则收成 decoration（`BulletList`/`ListItem` 区间重叠），不是三层嵌套的重复装饰。',
    },
    html: { keeps: ['<ul>', '三层'], degraded: [] },
    typst: { keeps: ['    - 二层', '        - 三层'], degraded: [], note: '每层缩进 4 个空格。' },
  },
  {
    id: 'thematic-break',
    name: '分隔线',
    docNames: [],
    source: '前一段\n\n---\n\n后一段\n',
    read: { topTags: ['p', 'hr', 'p'], allTags: ['hr', 'p'], keeps: ['前一段', '后一段'] },
    edit: { kinds: ['thematic-break'], note: '版式类块级。' },
    html: {
      keeps: ['<hr />'],
      degraded: [],
      note: '必须写成 `<hr />`（cmark 的写法）—— GFM 规范产物逐字节如此。',
    },
    typst: {
      keeps: ['#line(length: 100%)'],
      degraded: [],
      note: '⚠️ 不能直接写 `---` —— Typst 会把它渲染成一个破折号而不是一条线。',
    },
  },
  {
    id: 'callout',
    name: '提示框',
    docNames: [],
    source: '> [!NOTE]\n> 提示框正文\n',
    read: { topTags: ['blockquote'], allTags: ['blockquote', 'p'], keeps: ['提示框正文'] },
    edit: {
      kinds: ['blockquote', 'hide-mark'],
      note: '⚠️ **阅读/编辑语义分叉**：阅读态认成提示框（`blockquote[data-callout="note"]`），编辑态只有引用块样式 —— `[!NOTE]` **照原样显示**。2026-10-25 之前它的方括号被当成链接（`link` + `[` `]` 被藏），屏幕上剩 `!NOTE`；现在留下的 `hide-mark` 只有那两个 `>`（左边框接替它）。⚠️ 提示框那层"彩色左边线 + 类型标题"在编辑态**还没有**，见 `docs/07` §5。',
    },
    html: { keeps: ['data-callout="note"', '提示框正文'], degraded: [] },
    typst: { keeps: ['attribution: "注"'], degraded: [] },
  },
];

// ---------------------------------------------------------------------------
// 文件结构（10 族）
// ---------------------------------------------------------------------------

/**
 * ⚠️ 这十一族合起来必须**恰好**覆盖 `tests/roundtrip/corpus.json` 的每一份语料 ——
 * 多一份没归属的语料要红，引用一份不存在的语料也要红。
 * 前五族对上了 `docs/06` 点名的五个词（混合行尾 / BOM / 非 UTF-8 / 长行 / 异常输入），
 * 后六族是语料里剩下的、文档没有点名的那些（行尾基准 / 空白 / 引用式链接 / 排不齐的表 /
 * 带批注的正文 / 跨块状态）。
 */
export const CORPUS_FAMILIES: readonly CorpusFamily[] = [
  {
    id: 'mixed-eol',
    name: '混合行尾',
    docNames: ['混合行尾'],
    cases: ['mixed-eol-utf8.md'],
    what: '合并冲突后的典型样貌：CRLF / LF / CR 三种行尾交错，必须**逐行**保留，不许统一。',
  },
  {
    id: 'bom',
    name: 'BOM',
    docNames: ['BOM'],
    cases: ['bom-lf-utf8.md', 'bom-crlf-utf8.md', 'utf16le-bom-crlf.md', 'utf16be-bom-lf.md'],
    what: 'UTF-8 与 UTF-16 的 BOM 必须原样写回，且不许进入正文；UTF-16 的字节序由 BOM 确定。',
  },
  {
    id: 'legacy-encoding',
    name: '非 UTF-8',
    docNames: ['非 UTF-8'],
    cases: ['gbk-crlf.md', 'gb18030-lf.md', 'big5-lf.md'],
    what: 'GBK / GB18030 / Big5 三种传统编码。**自动保存必须被关闭** —— 写错编码会把整份文件毁掉。',
  },
  {
    id: 'long-lines',
    name: '长行',
    docNames: ['长行'],
    cases: ['long-lines.md'],
    what: '五条长度恰为 4000 字符、没有自然断点的行（压测）。',
  },
  {
    id: 'degenerate',
    name: '异常输入',
    docNames: ['异常输入'],
    cases: ['empty.md', 'only-newlines.md', 'no-trailing-newline.md'],
    what: '0 字节 / 只有换行 / 结尾没有换行。最后一种**不能被"顺手补一个换行"**。',
  },
  {
    id: 'eol-baseline',
    name: '行尾基准',
    docNames: [],
    cases: ['lf-utf8.md', 'crlf-utf8.md', 'cr-utf8.md'],
    what: 'LF（最常见）/ CRLF（Windows 主战场）/ CR（classic Mac）三种单一尾。',
  },
  {
    id: 'whitespace',
    name: '空白与缩进',
    docNames: [],
    cases: ['tabs-and-trailing-ws.md'],
    what: 'Tab 缩进 + 行尾空格 + 两个空格造成的硬换行 —— 都不许被"顺手清理"。',
  },
  {
    id: 'reference-links',
    name: '引用式链接',
    docNames: [],
    cases: ['reference-links.md'],
    what: '引用式链接定义块（解析器迁移时最容易出问题的一块）。',
  },
  {
    id: 'gfm-table',
    name: '排不齐的 GFM 表格',
    docNames: [],
    cases: ['gfm-table-lf.md'],
    what: '刻意排得不齐的表：任何一处重新对齐都会改变字节，而"排齐"是表格视图最想做的事。',
  },
  {
    id: 'annotated',
    name: '带批注的正文',
    docNames: [],
    cases: ['annotated-lf.md'],
    what: '六种批注形态（行内 / 段末 / 标题里 / 列表项 / 引用块 / 表格格）+ 未闭合 + 代码块里的注释。',
  },
  {
    id: 'global-state',
    name: '跨块状态',
    docNames: [],
    cases: ['global-state-lf.md'],
    what:
      '三样跨块输入各占一段：**同名标题的锚点去重**（三个 `## 参数`）、' +
      '**脚注首次引用顺序**（先 `[^b]` 再 `[^a]`，定义却是 `a` 在前）、' +
      '**引用定义集合**（`[规格][spec]` / `[方案][plan]`）。' +
      '它考的不是"能不能渲染"，而是"改一处、别处会不会跟着变" —— 三种症状全都**不报错**。',
  },
];

// ---------------------------------------------------------------------------
// 覆盖度声明（"这个种类今天没有结构产生它"必须写下来）
// ---------------------------------------------------------------------------

/**
 * **没有任何一行会产出的**装饰种类 → 为什么。
 *
 * 判据拿它跟 `DECORATION_SCOPES` 的键做两向核对：
 * 漏掉一个没被任何结构产出的种类 = 红（清册不完整）；"
 * 声明了却被某个结构产出了 = 也红（声明过期了 —— 那说明接线补上了，注释该改）。
 */
export const UNCOVERED_DECORATION_KINDS: Readonly<Record<string, string>> = {
  'graph-fence':
    '只能由 `PlanInput.classifyFence` 注入产出（围栏是不是图取决于**信息串的内容**，而信息串是 `CodeInfo` 节点的文本、不是节点类型）。' +
    '今天**生产没有调用者** —— `apps/desktop/src/editor/livePreview.ts` 不传它，于是图表围栏在编辑态一律是 `code-fence`（源码可读，诚实降级）。判据会扫源码核对这一点。',
};

/**
 * **没有任何一行会产出**的降级种类 → 为什么。
 *
 * 与上一份同理，对的是 `DEGRADED_KINDS`。
 *
 * ⚠️ 这三条**不是"漏了"**，每一条都指向一个具体的、今天走不到的入口。
 * 写理由时踩过一次坑：第一版把 `footnote` 的理由写成"需要脚注渲染失败，
 * 而本表不注入渲染器"—— 那是**错的**。`footnote` 这一条来自
 * "引用找不到定义"（`ctx.footnotes.get(id) === undefined`），
 * 而真源**根本不产出**那种树（见本表 `footnote-dangling` 那一行的阅读列：
 * `正文[^9]` 没有定义时就是普通文字）。理由写错的代价是它看起来像一条判据，
 * 其实只是一句话。现在每条都指着**另一个文件里**一条会说话的判据。
 */
export const UNCOVERED_DEGRADED_KINDS: Readonly<Record<string, string>> = {
  html: '需要**能进树**的原始 HTML 节点（`div[data-raw-html]` / `span[data-raw-html]`）。M0 的引擎以 `html: false` 构造，`html_block` / `html_inline` 两个 token **根本不会产生**（本表 `html` 那一行的阅读列就是证据：整块 HTML 被转义成了普通文字），所以那一支今天走不到。`md-render` 的 `blocks.test.ts` 有一条用例专门记着这件事（"raw-html 与 chart 今天都没有生产者，但契约先落"）。',
  footnote:
    '需要"有引用、没定义"的渲染树（`data-footnote-ref` 指向一个 `ctx.footnotes` 里没有的 id）。⚠️ 真源产不出这种树 —— 见本表 `footnote-dangling` 那一行；它只在**手造树**的用例里存在（`typst.test.ts` 有一条，头注写着"渲染树是跨模块契约，编辑态预览完全可能造出来"）。',
  'unreferenced-footnote':
    '需要 `<section data-footnotes>` 里有定义、正文却没有任何引用。⚠️ 上游 `md-render` 让这种定义**根本进不了树**（本表 `footnote-unreferenced` 那一行的阅读列就是证据：`没人引用我` 在阅读态直接消失），所以导出侧看不到它。`typst.test.ts` 有一条【上游已知限制】用例钉着这件事。',
};

// ---------------------------------------------------------------------------
// 与 `docs/06` 的对账
// ---------------------------------------------------------------------------

/**
 * `docs/06` §P1-03 点名结构的那一句的**锚点**。
 *
 * 判据按它在文档原文里定位那一句，再解析出两样东西：**条数下限**（"至少 N 个"）
 * 与**点名名单**（"：A、B、…、"）。两样都不许手抄进代码 ——
 * 抄进代码之后文档加了第 21 个结构时不会有任何东西响，而"矩阵覆盖了哪些结构"
 * 这件事正好是这张表存在的全部理由。
 *
 * 锚点写的是句子的**开头几个字**（不含具体数字）：数字一改锚点就失配的话，
 * 判据会以"找不到那一句"的形式红，而不是安静地少解析几个结构名。
 */
export const PLAN_SENTENCE_ANCHOR = '建立至少';
