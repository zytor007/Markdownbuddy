/**
 * `@markdownbuddy/md-render` —— Markdown 静态渲染器。
 *
 * 六层 + 一个适配层，依赖方向单向：
 *
 * ```text
 * slug.ts     锚点生成（纯函数 + 计数器）
 * node.ts     渲染树的数据结构
 * render.ts   markdown-it token → 渲染树      ← 核心，零 DOM 依赖
 * tasklist.ts 渲染树 → 任务列表形态（GFM 扩展）  ← 纯数据工序
 * callout.ts  渲染树 → 提示框形态（GitHub alert）← 纯数据工序
 * footnote.ts markdown-it 规则 → 脚注 token    ← 注册引擎规则的两处之一
 * math/       T4 公式                          ← 另一处（TeX 定界符）
 *   syntax.ts           定界符识别（块 + 行内规则）+ 节点形态
 *   tex.ts              渲染契约 + 有序渲染器链（失败降级成"能读的源码"）
 *   katex.ts            KaTeX 适配器（注入式；生产依赖不引 katex）
 *   mathjax.ts          MathJax 适配器（链上第二个；注入部件、不引 @mathjax/src）
 *   paint.ts            公式 → 元素（`innerHTML` / `textContent`）← 只写不建
 * html.ts     渲染树 → HTML 字符串             ← 与 cmark 逐字节对齐
 * block.ts    渲染树 → 块（顶层节点 + 身份 + 源码区间）
 * registry.ts 块插件注册表（判定 / 估算 / 调度）← 纯数据
 * blocks.ts   内置块插件表（估算公式 + 公式/图片的 mounter）← 判定/估算是纯数据
 * image/      T4e 图片块                        ← 判据纯数据；figure 与灯箱在 DOM 侧
 *   figure.ts           图注判据 + 换标签成 <figure> + 灯箱触发器
 *   lightbox.ts         灯箱控制器（遮罩 / Esc / 焦点）← 只在 DOM 侧
 * code/       T2 代码块契约层                  ← 纯数据
 *   language.ts         围栏 info → 规范语言 id（未知语言保留原文）
 *   fold.ts             折叠账本（阈值 / 可见+隐藏=总数）
 *   highlight.ts        tokenizer 契约 + 逐字符覆盖校验 |
 *   worker-protocol.ts  协议三面：客户端 / Worker 侧入口 / 主线程传输 |
 *   paint.ts            高亮结果 → 换掉 code 的子树（建 span，不拼 HTML）← 只换不建
 *   plan.ts             代码块 → 界面要的四样（源码 / 标签 / 折叠 / 高亮）
 * table/      T3 表格契约层                    ← 纯数据
 *   number.ts           单元格数值判定（保守；排序与对齐共用一份）
 *   model.ts            渲染树 → 表格模型（与树不共享引用）
 *   columns.ts          列类型判定与对齐决策（显式优先）
 *   width.ts            列宽（单位是全角字符宽）
 *   sort.ts             稳定排序 + 全序比较器
 *   plan.ts             渲染计划（唯一接缝：排序 → 列宽 → 是否横滚）
 * virtual/    T6 块级虚拟化                    ← 纯数据（**判据全部可在裸 Node 里跑**）
 *   fenwick.ts          高度索引（树状数组：前缀和 / 单点更新 / 定位 都是 O(log n)）
 *   heights.ts          双轨高度模型（估算值**永不**被实测覆盖 + 实测回填）
 *   compensate.ts       回填后的滚动补偿 + 整篇重排的锚点（"不跳"的落点）
 *   viewport.ts         滑动窗口（该挂哪几块 + 上下 spacer）
 * workers/    T7 Worker 池                      ← 纯数据（真 Worker 由应用层注入）
 *   circuit.ts          熔断状态机（连续失败 / 冷却退避 / 半开只放一个探测）
 *   pool.ts             池：选 Worker + 看门狗 + 崩溃路由（N 只 Worker 当**一条** transport）
 *   compose.ts          组装：把"看门狗 < 客户端超时"用代码强制下来
 * graph/      T8 图形块                         ← 纯数据（引擎适配器由应用层注入）
 *   kind.ts             围栏标识 → 引擎（复用 code/language.ts 的归一化）
 *   cache-key.ts        结果缓存的键（源码 + 主题 + 宽高 + 引擎版本）
 *   fallback.ts         失败 → 源码块 + 一行小字（可翻译的键 + 参数）
 *   zoom.ts             缩放 / 平移状态机（夹取 + 非有限值挡在入口）
 * incremental/ T14 增量解析地基（位置映射 + 全局输入指纹）← 纯数据
 *   change.ts           一次编辑 → 每个旧块挪到哪 / 谁被碰到 / 有没有洞
 * mount.ts    渲染树 → DOM（**建**节点树）       ← 平台适配层
 * fake-dom.ts 录制式 DOM 替身（只给测试用）      ← 不在运行时链路上
 * ```
 *
 * 核心（`slug` / `node` / `render` / `tasklist` / `callout` / `footnote` / `html` /
 * `block` / `registry` / `blocks` / `code/*` / `table/*` / `math/*` / `virtual/*` /
 * `workers/*` / `graph/*` / `incremental/*`）
 * 不引用任何 DOM 或框架 API，因此能在裸 Node 里直接测试、能原样跨 Worker 边界传递。
 * 桌面端只用到 `mount.ts` 这一句适配，React 前端再用它包一个容器组件。
 *
 * ⚠️ `virtual/*` 的纯度不是"反正没 import DOM"那种巧合，它是**设计前提**：
 * "回填之后滚动位置不跳"这条验收，如果判据落在 DOM 上就只能等真机 E2E；
 * 拆成"纯数据算补偿量"之后，`applyMeasurement` 的返回值可以在裸 Node 里断言
 * （含那条**顺序**判据 —— 它写反了不会有任何报错）。DOM 侧将来只做两件事：
 * 量高度、把 `scrollTop` 写回去。
 *
 * ⚠️ 唯一的例外是公式的**渲染**：KaTeX / MathJax 只有 `renderToString()` 这一个
 * 出口，拿不到"TeX → 结构化片段"的中间层，所以树里只带源码、HTML 在 `math/paint.ts`
 * 里画上去（它是全包**唯一**把字符串当 HTML 注入的地方，安全论证写在那个文件头）。
 * 于是 DOM 侧的边界是两条：`mount.ts` **建**节点树、`math/paint.ts` **换**子树内容，
 * 两者都只吃传进来的元素、都不读全局 `document`。
 *
 * `html.ts` 除了"导出 HTML"之外还有个作用：有了它才能拿 CommonMark 官方 spec
 * 做精确比对（见 `spec.test.ts`）—— 正确性因此是可验证的，而不是靠信心。
 *
 * `registry.ts` / `blocks.ts` 的纯度是**有断言守着的**：`registry.test.ts` 里的
 * "DOM 哨兵"把 `document` 换成抛异常的 getter，再走一遍全部公开 API。
 */

export {
  element,
  findAll,
  flattenText,
  isElement,
  isText,
  text,
} from './node.ts';
export type { ElementNode, RenderNode, TextNode } from './node.ts';

export { renderDocument } from './render.ts';
export type { RenderedDocument, RenderOptions } from './render.ts';

export { renderHtml, serializeHtml } from './html.ts';

export { slugify, Slugger } from './slug.ts';
export type { Heading } from './slug.ts';

export { blockTag, blockText, isElementBlock, lineCount, splitBlocks, visualWidth } from './block.ts';
export type { Block, BlockRange } from './block.ts';

// ── T14 · 增量解析地基（**只到位置，没到树**） ────────────────────────────
//
// ⚠️ 这一层的名字里没有"增量渲染"，因为它不做那件事：它只回答
// "一次编辑之后每个旧块挪到哪了、谁的字节被碰过、有没有块看不见的改动"。
// "这块的渲染树变没变" 不是它能回答的（`block-isolation.test.ts` 实测：
// 412 块里 22 块的切片渲染与全文不同，而字节一个字都没变）——
// 谁把 `touched` 当缓存键用，症状就是"改了正文、别处的链接停在旧地址"，不报错。
export { mapChange, shiftPosition, SourceChangeError } from './incremental/change.ts';
export type { ChangeMap, SourceChange } from './incremental/change.ts';
export {
  differingInputs,
  EMPTY_GLOBAL_INPUTS,
  globalInputsOf,
  planReuse,
  sameGlobalInputs,
} from './incremental/globals.ts';
export type {
  GlobalInputName,
  GlobalInputs,
  ReferenceEntry,
  ReusePlan,
} from './incremental/globals.ts';

export {
  BlockRegistryError,
  createRegistry,
  DEFAULT_BLOCK_HEIGHT,
  FALLBACK_BLOCK_NAME,
  MIN_BLOCK_HEIGHT,
} from './registry.ts';
export type { BlockHandle, BlockMountContext, BlockPlugin, BlockRegistry } from './registry.ts';

export { BUILTIN_PLUGINS, DEFAULT_BLOCK_METRICS, makeBuiltinPlugins } from './blocks.ts';
export type { BlockMetrics, BuiltinPluginOptions, GraphRenderOptions } from './blocks.ts';

// ── T2 · 代码块（纯数据部分） ────────────────────────────────────────────
export {
  canonicalLanguages,
  isKnownLanguage,
  LANGUAGE_ALIASES,
  normalizeLanguage,
  PLAIN_TEXT,
} from './code/language.ts';

export { copyText, FOLD_THRESHOLD, foldPlan, foldPlanFor } from './code/fold.ts';
export type { FoldPlan } from './code/fold.ts';

export {
  checkCoverage,
  createHighlightRegistry,
  HighlightRegistryError,
  plainResult,
  plainTokens,
} from './code/highlight.ts';
export type {
  CodeToken,
  CoverageCheck,
  HighlightRegistry,
  HighlightResult,
  Tokenizer,
} from './code/highlight.ts';

export { createHighlightClient, respondToHighlight } from './code/worker-protocol.ts';
export type {
  HighlightClient,
  HighlightClientOptions,
  HighlightError,
  HighlightOk,
  HighlightRequest,
  HighlightResponse,
  HighlightTransport,
} from './code/worker-protocol.ts';

export { codeChrome, codePlan, readCodeBlock } from './code/plan.ts';
export type { CodeBlockSource, CodeChrome, CodePlan } from './code/plan.ts';

// 代码块的**装具**（头部条 / 语言标签 / 复制按钮 / 折叠控件）—— 界面的 DOM 落点。
export {
  ARIA_EXPANDED_ATTR,
  buildCodeChrome,
  CODE_COPY_ATTR,
  CODE_FOLD_ATTR,
  CODE_FOLD_BAR_ATTR,
  CODE_HEAD_ATTR,
  CODE_LABEL_ATTR,
  CODE_TOGGLE_ATTR,
  FOLD_COLLAPSED,
  FOLD_EXPANDED,
  foldToggleMessage,
} from './code/chrome.ts';
export type { CodeChromeHandle, CodeChromeHooks } from './code/chrome.ts';

// ── 「复制」的公共词汇（T10c 抽出来的一份真源） ──────────────────────────
//
// 代码块的装具与表格的交互条都出复制按钮：**状态值域 / 三个词的文案 / 复位时长
// 必须是同一套**。两处各写一份的话，分叉时不会有任何报错（只是时长不一样、
// 或者一处写"已复制"另一处写"复制好了"），而界面上的不一致最难被自动化抓到。
export { COPY_DONE, COPY_FAILED, COPY_IDLE, COPY_KEYS, COPY_RESET_MS } from './copy.ts';
export type { ClipboardWriter, CopyState } from './copy.ts';

// ── T12d · 渲染核心的文案词汇（键 + 参数 + 谁来翻）──────────────────────
//
// 渲染核心**不出字符串**：代码块装具与表格交互条的文案都是 `{ key, params }`，
// 由应用层注入的 `t` 去查表（图块早在 T8 就这么做了，见 `graph/fallback.ts`）。
// 理由写在 `i18n.ts` 的头注里：带一张语言表会把"当前语言"这份全局状态拖进来，
// 于是同一棵渲染树在不同语言下产出不同的结果，spec 门禁与往返校验的口径就说不清了。
export { MESSAGE_KEYS, message, requireTranslator } from './i18n.ts';
export type { Message, MessageKey, Translator } from './i18n.ts';

// 高亮的**两侧**（T7b 补齐）。协议的三面都在 `worker-protocol.ts` 里：
// 客户端（id 认领 / 超时 / 降级）、Worker 侧入口、主线程就地算的那条传输。
export { createDirectTransport, installHighlightWorker } from './code/worker-protocol.ts';
export type { HighlightWorkerScope } from './code/worker-protocol.ts';

// ── T7b · 代码块的 DOM 侧（画高亮） ──────────────────────────────────────
//
// 与公式相反，这里**不需要**注入 HTML 字符串：高亮结果是结构化 token
// （`{ text, scope }`），`paintHighlight` 建节点而不是拼 HTML，
// 于是"转义"这一层根本不存在。安全论证与状态属性口径写在 `code/paint.ts` 头注。
export {
  findCodeChild,
  HIGHLIGHT_SCOPE_ATTR,
  HIGHLIGHT_STATE_ATTR,
  HIGHLIGHT_STATE_DEGRADED,
  HIGHLIGHT_STATE_RENDERED,
  paintHighlight,
} from './code/paint.ts';
export type { HighlightSource } from './code/paint.ts';

export {
  createPrismHighlightRegistry,
  createPrismTokenizer,
  defaultPrismLanguages,
  flattenPrismTokens,
  knownCanonicalLanguages,
  mergeAdjacent,
  PRISM_COMPONENT_FOR_LANGUAGE,
  PRISM_COMPONENT_REQUIRES,
  PRISM_LANGUAGES_WITHOUT_GRAMMAR,
  resolveComponentLoadOrder,
} from './code/prism.ts';
export type { PrismLike, PrismTokenLike, PrismTokenStream } from './code/prism.ts';

export { createNode, renderInto } from './mount.ts';
export type { MountOptions } from './mount.ts';

// ── T3 · 表格（纯数据部分） ──────────────────────────────────────────────
export { classifyCell, isNumericCell, numericValue } from './table/number.ts';
export type { CellValue } from './table/number.ts';

export {
  ALIGN_ATTR,
  allCellTexts,
  cellAt,
  columnBodyTexts,
  columnTexts,
  readTable,
  readTableNode,
  rowCount,
} from './table/model.ts';
export type { Align, TableCell, TableModel, TableRow } from './table/model.ts';

export {
  columnAlignments,
  columnKinds,
  detectColumnKind,
  explicitAlignments,
  resolveAlignment,
} from './table/columns.ts';
export type { ColumnKind } from './table/columns.ts';

export {
  columnWidths,
  MAX_COLUMN_CH,
  MIN_COLUMN_CH,
  naturalColumnWidths,
  totalWidth,
} from './table/width.ts';
export type { ColumnWidth, ColumnWidthOptions } from './table/width.ts';

export { columnSortKeys, compareCellText, nextSortDirection, sortRows } from './table/sort.ts';
export type { SortDirection, SortKey, SortState } from './table/sort.ts';

export { tablePlan } from './table/plan.ts';
export type { TablePlan, TablePlanOptions } from './table/plan.ts';

export { CHART_TYPES, chartFenceSource, insertChartFence, tableChartOption } from './table/chart.ts';
export type {
  ChartFailureReason,
  ChartSeries,
  ChartType,
  TableChartFailure,
  TableChartOption,
  TableChartOutcome,
  TableChartSuccess,
} from './table/chart.ts';

// ── T3c · 表格的界面层（DOM 边界第七条） ─────────────────────────────────
export {
  ARIA_CONTROLS_ATTR,
  ARIA_LABEL_ATTR,
  ARIA_SORT_ATTR,
  buildTableChrome,
  COLUMN_ATTR,
  HIDDEN_ATTR,
  paintTable,
  readSkeleton,
  ROLE_ATTR,
  ROW_ATTR,
  SORT_ASCENDING,
  SORT_DESCENDING,
  SORT_NONE,
  TABLE_CHART_ATTR,
  TABLE_COPY_ATTR,
  TABLE_COPY_FORMAT_ATTR,
  TABLE_COPY_GROUP_ATTR,
  TABLE_FILTER_ATTR,
  TABLE_LABEL_ATTR,
  TABLE_MENU_ATTR,
  TABLE_MENU_COLUMN_ATTR,
  TABLE_MENU_ID_PREFIX,
  TABLE_MENU_TOGGLE_ATTR,
  TABLE_OP_ATTR,
  TABLE_SORT_ATTR,
  TABLE_SUMMARY_ATTR,
  TABLE_TOOLBAR_ATTR,
  TABLE_VALUE_ATTR,
  TABLE_VISIBLE_ATTR,
} from './table/paint.ts';
export type {
  PaintedRow,
  PaintedTable,
  TableChromeHandle,
  TableChromeHooks,
  TableSkeleton,
} from './table/paint.ts';

// ── T10b · 表格交互条（筛选 / 列显隐 / 三种格式的复制）的判据层（纯数据） ──
export {
  columnHeaderText,
  COMPARE_OP_ITEMS,
  COMPARE_OP_KEYS,
  COPY_FORMAT_KEYS,
  DEFAULT_COMPARE_OP,
  copyButtons,
  filterFromCompare,
  filterFromQuery,
  hiddenSortColumn,
  isCompareOp,
  MENU_KEYS,
  menuColumns,
  noticeFor,
  predicateFor,
  summaryMessages,
} from './table/menu.ts';
export type { CopyButton, MenuColumn, Predicate, SummaryInput } from './table/menu.ts';
export { applyView, EMPTY_VIEW, viewSummary, withColumnFilter, withSort, withToggledColumn } from './table/view.ts';
export type { TableView, ViewSummary } from './table/view.ts';

// ── T4a · 任务列表（GFM 扩展，纯数据工序） ───────────────────────────────
export { applyTaskLists, checkbox, matchTaskMarker } from './tasklist.ts';
export type { TaskMarker } from './tasklist.ts';

// ── T4b · 提示框（GitHub alert，纯数据工序） ─────────────────────────────
export { applyCallouts, CALLOUT_ATTR, CALLOUT_TYPES, matchCalloutLine } from './callout.ts';
export type { CalloutType } from './callout.ts';

// ── T11e · HTML 注释批注（纯数据工序，挂在 renderInline 出口） ────────────
export {
  COMMENT_CLOSE,
  COMMENT_OPEN,
  commentSpans,
  stripCommentNodes,
  stripComments,
  stripInlineComments,
} from './comment.ts';
export type { CommentSpan } from './comment.ts';

// ── T4c · 脚注（唯一占 token 流的能力：块规则 + 行内规则 + core 规则） ────
export {
  FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR,
  footnoteAnchorElement,
  footnoteContainerAttrs,
  footnotePlugin,
  footnoteRefElement,
} from './footnote.ts';

// ── T4d · 公式（TeX 定界符识别 + 注入式渲染契约） ───────────────────────
export {
  displaySource,
  findBlockMath,
  findInlineMath,
  MATH_ATTR,
  MATH_BLOCK_ATTR,
  MATH_BLOCK_VALUE,
  MATH_DISPLAY_VALUE,
  MATH_FENCE_LANGUAGE,
  MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR,
  mathElement,
  mathPlugin,
  readMath,
  scanInlineMathAt,
} from './math/syntax.ts';
export type { LineContentResolver, MathRange, MathSource } from './math/syntax.ts';

export {
  checkMathHtml,
  createMathRegistry,
  MathRegistryError,
} from './math/tex.ts';
export type {
  MathFailure,
  MathHtmlCheck,
  MathRegistry,
  MathRenderer,
  MathRequest,
  MathResult,
} from './math/tex.ts';

export {
  createKatexRenderer,
  KATEX_OPTIONS,
  KATEX_OUTPUT_MARKER,
  KATEX_RENDERER_NAME,
} from './math/katex.ts';
export type { KatexLike } from './math/katex.ts';

export {
  createMathJaxRenderer,
  hasMathJaxError,
  mathJaxErrorMessage,
  MATHJAX_ERROR_MARKERS,
  MATHJAX_OUTPUT_MARKER,
  MATHJAX_RENDERER_NAME,
  MATHJAX_SVG_OPTIONS,
} from './math/mathjax.ts';
export type {
  MathJaxAdaptor,
  MathJaxDocument,
  MathJaxModules,
} from './math/mathjax.ts';

// ── T4d 收尾 · 公式的 DOM 侧（唯一把字符串当 HTML 注入的地方） ───────────
export {
  isInlineMath,
  MATH_STATE_ATTR,
  MATH_STATE_DEGRADED,
  MATH_STATE_RENDERED,
  paintMath,
} from './math/paint.ts';

// ── T4e · 图片块（图注 + 灯箱，**全在 DOM 侧**） ─────────────────────────
//
// ⚠️ 这两个模块的产物**不进渲染树也不进 HTML**：`figure` / `figcaption` 只在
// `mount.ts` 那条通道上生成。谁把 `figureNode` 接进 `render.ts`，
// CommonMark / GFM 两道门禁会当场红（判据写在 `image/figure.ts` 的头注里）。
export {
  createImageMounter,
  FIGURE_CAPTION_ATTR,
  figureLightboxImage,
  figureNode,
  IMAGE_ZOOM_ATTR,
  IMAGE_ZOOM_OPEN,
  imageFigure,
} from './image/figure.ts';
export type {
  FigureZoom,
  ImageFigure,
  ImageLightbox,
  LightboxFactory,
} from './image/figure.ts';

export { createLightbox, LIGHTBOX_ATTR, LIGHTBOX_OPEN } from './image/lightbox.ts';
export type { Lightbox, LightboxImage } from './image/lightbox.ts';

// ── T6 · 块级虚拟化（纯数据核心） ────────────────────────────────────────
//
// ⚠️ 这一层的四个模块是**判据**，不是接线：DOM 侧（T6b）只负责量高度、
// 调 `applyMeasurement`、把 `scrollTop` 写回去。任何"顺手在 React 组件里
// 再算一遍补偿"的写法都会让这里的一整套断言失去意义。
export { createFenwick, HeightIndexError } from './virtual/fenwick.ts';
export type { FenwickTree } from './virtual/fenwick.ts';

export { createHeightModel } from './virtual/heights.ts';
export type { HeightModel } from './virtual/heights.ts';

export {
  anchorScrollTop,
  applyMeasurement,
  readAnchor,
  resizeCompensation,
} from './virtual/compensate.ts';
export type { MeasurementOutcome, ScrollAnchor } from './virtual/compensate.ts';

export {
  computeViewport,
  DEFAULT_MAX_LIVE,
  DEFAULT_VIEWPORT_BUFFER,
  spacerHeights,
} from './virtual/viewport.ts';
export type { ViewportOptions, ViewportWindow } from './virtual/viewport.ts';

// 挂载计划（T6b）：把"上一帧挂着哪几块"与"这一帧该挂哪几块"变成**最小**的拆装动作。
// 判据的核心是"重叠区不许重挂"—— 全拆全挂的实现能通过其余每条断言，
// 却每滚动一帧就丢掉整窗口的 DOM 状态（图片重新解码 / 灯箱监听重接）。
export { planMount } from './virtual/plan.ts';
export type { LiveRange, MountPlan } from './virtual/plan.ts';

// ── T7 · Worker 池（纯数据核心；真 Worker 由应用层 spawn） ────────────────
//
// 三层，各自只回答一个问题，**判据全在纯数据里**：
//
// ```text
// compose.ts  组装：把"看门狗 < 客户端超时"这个顺序**用代码强制**下来
//                 （不让调用方自己传客户端超时 —— 传了就可能反）
// pool.ts     池：这条请求送去哪儿、什么时候算它没救了（崩溃 / 看门狗 / 熔断）
// circuit.ts  熔断：还要不要相信 Worker 这条路（连续失败 / 冷却 / 半开探测）
// ```
//
// ⚠️ 池是"一条 transport"，**id 认领只在 `code/worker-protocol.ts` 一处** ——
// 池不做第二遍判断（陈旧回包照样转发，客户端按 id 丢弃）。
// ⚠️ 每一条"送不出去"的路径都指向必填的 `fallback`（主线程）：熔断 / 池空 /
// 大小为 0 / Worker 崩溃 / 看门狗到点 / `post` 抛错。丢一条 = 那个 Promise 永不 resolve。
export {
  createCircuitBreaker,
} from './workers/circuit.ts';
export type {
  CircuitBreaker,
  CircuitOptions,
  CircuitSnapshot,
  CircuitState,
} from './workers/circuit.ts';

export {
  createWorkerPool,
  MAX_POOL_SIZE,
  POOL_WATCHDOG_MS,
  resolvePoolSize,
  resolveWatchdogMs,
} from './workers/pool.ts';
export type { PoolOptions, PoolStatus, PoolWorker, WorkerPool } from './workers/pool.ts';

export {
  CLIENT_TIMEOUT_MARGIN_MS,
  createPooledHighlight,
  resolveClientTimeoutMs,
} from './workers/compose.ts';
export type { PooledHighlight } from './workers/compose.ts';

// ── T8 · 图形块（纯数据核心；引擎适配器由应用层注入） ─────────────────────
//
// 各模块各自只回答一个问题，**判据全在纯数据里**：
//
// ```text
// kind.ts       围栏标识 → 引擎（**复用** code/language.ts 的归一化，不自己写一遍）
// cache-key.ts  结果缓存的键（源码 + 主题 + 宽高 + 引擎版本 —— 四维缺一不可）
// viewport.ts   量到的容器矩形 → 引擎画布尺寸（取整 + 兜底；引擎与缓存键**共用这一份**）
// config.ts     图表围栏的配置 → 对象（**只认严格 JSON**，零 eval —— 安全决策）
// fallback.ts   失败 → 源码块 + 一行小字（可翻译的 { key, params }，不是写死的中文）
// mermaid.ts    Mermaid 适配器（注入式，**不** import mermaid；两类错误都判成失败）
// echarts.ts    ECharts 适配器（注入式，走 SSR 通路 —— 它在裸 Node 里能真跑）
// zoom.ts       缩放 / 平移状态机（夹取 + 非有限值挡在入口）
// ```
//
// ⚠️ `graph/kind.ts` 与 `code/language.ts` 是**交叉判据**：```mermaid 同时被
// `code` 插件与图块插件匹配到是**故意的** —— 图块插件不在 / 被禁用时要能降级成
// 一个代码块（源码可读），而不是落进兜底块变成裸文本。真正要守的是
// **注册表里图块插件的优先级严格高于代码块插件**（低了 = 围栏永远渲染成代码块、
// 不报错）。那条断言**已补**在 `blocks.test.ts`（T8c）—— 它同时断言"两个插件
// 都认这个块"（否则优先级不起作用）与"数字上严格大于"。
//
// ⚠️ **多个引擎共用一个分发层**（T8d）：`graph/paint.ts` 的 `GraphRenderInput`
// 里带着 `engine`，应用层的 `GRAPH.render` 按它挑适配器。两个具体适配器的入参
// 都比它**窄**，所以不能直接赋进来 —— 分发是应用层的活，见 `GraphRenderInput` 的注。
export { GRAPH_ENGINES, graphEngineFor } from './graph/kind.ts';
export type { GraphEngine } from './graph/kind.ts';

export { GRAPH_CACHE_KEY_SEPARATOR, GraphCacheKeyError, graphCacheKey } from './graph/cache-key.ts';
export type { GraphCacheKeyInput, GraphTheme } from './graph/cache-key.ts';

export { GRAPH_FAILURE_REASONS, GRAPH_NOTE_KEYS, graphFallback } from './graph/fallback.ts';
export type {
  GraphFailure,
  GraphFailureReason,
  GraphNote,
  GraphNoteKey,
  GraphSourceFallback,
} from './graph/fallback.ts';

export {
  createMermaidAdapter,
  hasMermaidError,
  MERMAID_ENGINE,
  MERMAID_ERROR_DIAGRAM_TYPE,
  MERMAID_ERROR_MARKERS,
  MERMAID_OUTPUT_MARKER,
} from './graph/mermaid.ts';
export type {
  MermaidAdapter,
  MermaidAdapterOptions,
  MermaidFailure,
  MermaidOutcome,
  MermaidRender,
  MermaidRenderInput,
  MermaidRenderResult,
  MermaidSvg,
} from './graph/mermaid.ts';

export {
  createGraphMounter,
  GRAPH_ID_PREFIX,
  GRAPH_NOTE_ATTR,
  GRAPH_OPEN_ATTR,
  GRAPH_OPEN_VIEWER,
  GRAPH_STATE_ATTR,
  GRAPH_STATE_DEGRADED,
  GRAPH_STATE_RENDERED,
} from './graph/paint.ts';
export type {
  GraphMounterOptions,
  GraphRenderInput,
  GraphRenderOutcome,
  GraphRenderSource,
  GraphSvgFailure,
  GraphSvgParser,
  GraphSvgSuccess,
  GraphTranslator,
  GraphViewerEntry,
  GraphViewerRequest,
} from './graph/paint.ts';

export { createGraphViewer } from './graph/viewer.ts';
export {
  GRAPH_ACTION_ACTUAL,
  GRAPH_ACTION_CLOSE,
  GRAPH_ACTION_COPY_SOURCE,
  GRAPH_ACTION_FIT,
  GRAPH_ACTION_FULLSCREEN,
  GRAPH_ACTION_ZOOM_IN,
  GRAPH_ACTION_ZOOM_OUT,
  GRAPH_VIEWER_ACTION_ATTR,
  GRAPH_VIEWER_ATTR,
  GRAPH_VIEWER_BAR_ATTR,
  GRAPH_VIEWER_OPEN,
  GRAPH_VIEWER_REDUCED_MOTION_ATTR,
  GRAPH_VIEWER_STAGE_ATTR,
  GRAPH_WHEEL_STEP,
  GRAPH_ZOOM_STEP,
  graphExportAction,
} from './graph/viewer.ts';
export type {
  GraphViewer,
  GraphViewerActions,
  GraphViewerLabels,
  GraphViewerOptions,
  GraphViewerPayload,
} from './graph/viewer.ts';

export {
  GRAPH_EXPORT_FORMATS,
  GRAPH_EXPORT_MIME,
  GRAPH_EXPORT_PREFIX,
  GRAPH_EXPORT_SCALE,
  graphExportFilename,
  graphExportRequest,
} from './graph/export.ts';
export type { GraphExportFormat, GraphExportRequest } from './graph/export.ts';

export { GRAPH_BLOCK_ATTR, readGraphBlock } from './graph/plan.ts';
export type { GraphBlock } from './graph/plan.ts';

export {
  clampGraphScale,
  clampGraphView,
  DEFAULT_GRAPH_SCALE,
  fitGraphView,
  graphTransform,
  IDENTITY_GRAPH_VIEW,
  isFiniteGraphView,
  MAX_GRAPH_SCALE,
  MIN_GRAPH_SCALE,
  normalizeGraphSize,
  panGraphView,
  resetGraphView,
  zoomGraphView,
} from './graph/zoom.ts';
export type { GraphSize, GraphView } from './graph/zoom.ts';

export { createGraphResultCache, DEFAULT_GRAPH_CACHE_LIMIT } from './graph/cache.ts';
export type { GraphResultCache } from './graph/cache.ts';

export { readViewBox } from './graph/view-box.ts';

export {
  GRAPH_FALLBACK_VIEWPORT,
  GRAPH_FALLBACK_VIEWPORT_FIELDS,
  graphViewport,
} from './graph/viewport.ts';

export { parseGraphConfig } from './graph/config.ts';
export type { GraphConfigResult } from './graph/config.ts';

export {
  createEChartsAdapter,
  ECHARTS_ENGINE,
  ECHARTS_OUTPUT_MARKER,
} from './graph/echarts.ts';
export type {
  EChartsAdapter,
  EChartsAdapterOptions,
  EChartsFailure,
  EChartsOutcome,
  EChartsRender,
  EChartsRenderInput,
  EChartsRenderResult,
  EChartsSvg,
} from './graph/echarts.ts';
