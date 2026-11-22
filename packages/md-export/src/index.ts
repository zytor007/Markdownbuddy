/**
 * `@markdownbuddy/md-export` —— 导出管线。
 *
 * 交付了四层地基，全部是**纯函数、零运行时依赖、能裸 Node 测**：
 *
 * * **T11a** 渲染树 → Typst 正文（`typst.ts` + `escape.ts` / `math.ts` / `figure.ts`）；
 * * **T11c** 模板与版式 → Typst 前导（`template.ts` + `layout.ts`）；
 * * **T11d** 正文 + CSS → **自包含单文件 HTML**（`html.ts`）—— 资源内联、零外链、体积报告；
 * * **T11f** 同一组版式的 **CSS 出口**（`css.ts`）—— 导出的 HTML 从此吃 `layout`，
 *   在此之前那一份 CSS 是写死的、四档只对 PDF 生效；
 * * 真正去 `spawn typst` 出 PDF 的是 `crates/md-typst`（T11b），不在这里。
 *
 * 这里的出口全部是**纯数据进出**：不吃全局状态、不碰文件系统。
 */

export {
  escapeTypst,
  escapeTypstString,
  TYPST_ESCAPE_PREFIX,
  TYPST_ESCAPES,
  TYPST_HARMLESS,
  TYPST_MUST_ESCAPE,
} from './export/escape.ts';

export {
  A4_HEIGHT_MM,
  A4_WIDTH_MM,
  DEFAULT_LAYOUT,
  LAYOUT_IDS,
  LAYOUTS,
  MARGIN_BOTTOM_MM,
  MARGIN_TOP_MM,
} from './export/layout.ts';
export type { FontRole, LayoutId, LayoutTokens } from './export/layout.ts';

export {
  CSS_LAYOUTS,
  CSS_LAYOUT_IDS,
  EXPORT_BASE_CSS,
  exportCssFor,
  layoutCssVars,
  pageMarginMm,
} from './export/css.ts';
export type { CssLayoutTokens } from './export/css.ts';

export {
  buildPreamble,
  CODE_BLOCK_GUARD,
  DEFAULT_TIER,
  LIST_INDENT_GUARD,
  TABLE_ROW_GUARD,
  TEMPLATE_TIERS,
} from './export/template.ts';
export type { TemplateOptions, TemplateTier, TypstTier } from './export/template.ts';

export {
  convertTexMath,
  GREEK_UPPER,
  MATH_ANNOTATED,
  MATH_BINARY,
  MATH_BLACKBOARD,
  MATH_DROPPED,
  MATH_KNOWN_DEVIATIONS,
  MATH_OP,
  MATH_PHANTOM,
  MATH_SPACING,
  MATH_SYMBOLS,
  MATH_TEXTUAL,
  MATH_UNARY,
} from './export/math.ts';
export type { MathConversion } from './export/math.ts';

export { DEGRADED_KINDS, exportTypst } from './export/typst.ts';
export type { DegradedItem, DegradedKind, ExportOptions, TypstExport } from './export/typst.ts';

export { captionOf, exportFigure, FIGURE_CAPTION_ATTR } from './export/figure.ts';
export type { ExportFigure } from './export/figure.ts';

export {
  base64,
  buildHtmlDocument,
  dataUri,
  externalRefs,
  inlineBody,
  inlineCss,
  MISSING_ATTR,
  MISSING_PLACEHOLDER,
  utf8Bytes,
} from './export/html.ts';
export type {
  AssetReport,
  AssetResolver,
  ExternalRef,
  HtmlDocumentOptions,
  HtmlExport,
  HtmlMeta,
  HtmlSizeReport,
  InlinedAsset,
  MissingAsset,
  ResolvedAsset,
} from './export/html.ts';

export {
  ALIGN_ATTR,
  BLOCK_ATTR,
  BLOCK_CHART_VALUE,
  BLOCK_CODE_VALUE,
  BLOCK_MATH_VALUE,
  CALLOUT_ATTR,
  CALLOUT_LABELS,
  CODE_LANGUAGE_ATTR,
  flattenText,
  FOOTNOTE_BACKREF_ATTR,
  FOOTNOTE_REF_ATTR,
  FOOTNOTE_SECTION_ATTR,
  isElement,
  MATH_ATTR,
  MATH_DISPLAY_VALUE,
  MATH_INLINE_VALUE,
  MATH_SOURCE_ATTR,
  RAW_HTML_ATTR,
} from './export/attrs.ts';
export type { ElementNode, RenderNode, TextNode } from './export/attrs.ts';
