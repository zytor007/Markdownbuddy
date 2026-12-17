/**
 * SVG 字符串 → 节点。**第八条 DOM 边界在应用侧的（唯一）实现。**
 *
 * ## 为什么它单独有一个模块
 *
 * 它有两个消费者，而两者的安全前提完全一样：
 *
 * * **正文**（`graph/paint.ts` 的 mounter）—— 把内联那块图画出来；
 * * **Viewer**（`graphViewer.ts`）—— 把放大之后那张图画出来。
 *
 * 两份实现迟早分叉，而分叉的表现是"同一份产物在正文里画得出来、在 Viewer 里画不出来"
 * —— 那种现象只会让人怀疑"到底哪份产物是对的"。所以只有一份（工作约定 7：
 * 测试替身与实现都只能有一份真源）。
 *
 * 它**不放在 `graph.ts` 里**是为了避开一个循环 import：`graph.ts` 要用
 * `openGraphViewer`（在 `graphViewer.ts` 里），而 `graphViewer.ts` 要用本函数 ——
 * 两者互相 import 在 ESM 里虽然能靠"推迟到函数体里才读"跑起来，
 * 但那是一条**看不出为什么不能改**的约束。挪出来就没有这条约束了。
 *
 * ## 为什么必须自己判"解析失败"
 *
 * `DOMParser.parseFromString` **不抛异常** —— 解析失败时它交回一个含
 * `<parsererror>` 元素的文档。不判的话，那个错误文档会被当成"渲染结果"
 * 挂进页面，用户看到一块空白，而 `data-graph-state` 写着 `rendered`。
 * 这条与 mermaid 那条"不抛错但产物是错误图"是同一类陷阱（红线 11）。
 *
 * ## `importNode` 而不是直接 append
 *
 * `parseFromString` 产出的节点属于**另一个文档**，`append` 到本文档会抛
 * `WrongDocumentError`。`importNode(node, true)` 深拷贝进本文档 —— 顺带把
 * "解析出的文档是非活跃的、里面的脚本不会跑"这条性质带过来（`graph/paint.ts` 头注）。
 */

import { type GraphSvgParser } from '@markdownbuddy/md-render';

/** 应用唯一的 SVG 解析器。正文与 Viewer 共用这一个。 */
export const parseSvg: GraphSvgParser = (svg, doc) => {
  // Mermaid serializes XHTML line breaks using the HTML void syntax.
  // Normalize bare breaks only. Keep strict XML parsing for the SVG tree.
  const xml = svg.replace(/<br\s*>/gi, '<br/>');
  const parsed = new DOMParser().parseFromString(xml, 'image/svg+xml');

  // 见上：解析失败不抛异常，交回的是含 parsererror 的文档。
  if (parsed.getElementsByTagName('parsererror').length > 0) {
    return null;
  }

  const root = parsed.documentElement;
  if (root === null || root.tagName.toLowerCase() !== 'svg') {
    return null;
  }

  return doc.importNode(root, true) as unknown as Element;
};
