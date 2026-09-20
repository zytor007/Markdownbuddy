/**
 * md-export 依赖的**渲染树词汇表**（标签名与属性名）。
 *
 * ## 为什么在这里"重复"一遍，而不是从 `md-render` 里 import
 *
 * `md-render` 是这套渲染树契约的**所有者**，这些常量在那里有唯一真源。
 * 但导出管线要满足"零运行时依赖、能裸 Node 测"（这是它被单独拆成一个包的
 * 全部理由）。`import { MATH_SOURCE_ATTR } from '@markdownbuddy/md-render'`
 * 会把 `markdown-it` 连同整棵渲染核心的模块图拖进导出包 —— 一个纯函数包不该
 * 背这个。
 *
 * 所以这里是**值的一份拷贝**，而"两份不会漂移"由 `attrs.test.ts` 钉住：
 * 它 import `md-render`（那是 **devDependency**，只在测试里出现）逐条断言
 * 这里的值与那边的常量**相等**。谁改了真源而没改这里，测试当场红。
 *
 * 这与仓库里已有的做法同源：`apps/desktop/src/styles/app.test.ts` 拿
 * `ALIGN_ATTR` 去断言 CSS 选择器，而不是让 CSS 去 import TS。
 */

import type { ElementNode, RenderNode, TextNode } from '@markdownbuddy/md-render';

/** 渲染树节点。**类型**从 `md-render` 来（`import type` 会被完全擦除）。 */
export type { ElementNode, RenderNode, TextNode };

/** 公式源码属性（`data-latex`）。 */
export const MATH_SOURCE_ATTR = 'data-latex';
/** 公式形态属性（`data-math`）。 */
export const MATH_ATTR = 'data-math';
/** 公式形态：行内。 */
export const MATH_INLINE_VALUE = 'inline';
/** 公式形态：显示。 */
export const MATH_DISPLAY_VALUE = 'display';

/** 块类型属性（`data-block`）。代码块与公式块共用它，**靠值区分**。 */
export const BLOCK_ATTR = 'data-block';
/** `data-block` 的值：代码块。 */
export const BLOCK_CODE_VALUE = 'code';
/** `data-block` 的值：显示公式。 */
export const BLOCK_MATH_VALUE = 'math';
/** `data-block` 的值：图表块（ECharts / mermaid）。 */
export const BLOCK_CHART_VALUE = 'chart';

/** 代码块的语言属性（`data-language`）。 */
export const CODE_LANGUAGE_ATTR = 'data-language';

/** 表格单元格对齐属性（`data-align`，值 `left|center|right`）。 */
export const ALIGN_ATTR = 'data-align';

/** 未解析的原始 HTML。 */
export const RAW_HTML_ATTR = 'data-raw-html';

/** 脚注区容器（挂在 `<section>` 上）。 */
export const FOOTNOTE_SECTION_ATTR = 'data-footnotes';
/** 脚注引用（挂在引用处的 `<a>` 上）。 */
export const FOOTNOTE_REF_ATTR = 'data-footnote-ref';
/** 脚注返回链接（挂在定义末尾的 `<a>` 上）。 */
export const FOOTNOTE_BACKREF_ATTR = 'data-footnote-backref';

/** 提示框类型（挂在 `blockquote` 上，值是 `note|tip|important|warning|caution`）。 */
export const CALLOUT_ATTR = 'data-callout';

/** 提示框类型 → 导出时的中文标签。 */
export const CALLOUT_LABELS: Readonly<Record<string, string>> = {
  note: '注',
  tip: '提示',
  important: '重要',
  warning: '警告',
  caution: '当心',
};

/**
 * 是不是元素节点。
 *
 * 入参放宽到 `RenderNode | undefined`：`Array.prototype.find` 的结果正是这个类型，
 * 而调用点每次都要写 `x !== undefined && isElement(x)` 只是噪音。`undefined`
 * 一律返回 `false`。
 */
export function isElement(node: RenderNode | undefined): node is ElementNode {
  return node !== undefined && node.kind === 'element';
}

/** 把一棵子树压成纯文本（用于代码块内容、`alt` 兜底等）。 */
export function flattenText(nodes: readonly RenderNode[]): string {
  let out = '';
  for (const node of nodes) {
    out += node.kind === 'text' ? node.text : flattenText(node.children);
  }
  return out;
}
