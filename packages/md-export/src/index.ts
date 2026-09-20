/**
 * `@markdownbuddy/md-export` —— 导出管线。
 *
 * T11a 交付的是**地基那一层**：渲染树 → Typst 源码。纯函数、零运行时依赖、
 * 能裸 Node 测。真正去 `spawn typst` 出 PDF 的是下一批（T11b）。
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

export { exportTypst } from './export/typst.ts';
export type { DegradedItem, DegradedKind, ExportOptions, TypstExport } from './export/typst.ts';

export { captionOf, exportFigure, FIGURE_CAPTION_ATTR } from './export/figure.ts';
export type { ExportFigure } from './export/figure.ts';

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
