/**
 * 图片块：`<p>` 里"只有一张图" → Typst 的 `#figure(…)`。
 *
 * ## 为什么这里又有一份判据
 *
 * `md-render` 的 `image/figure.ts` 是这条判据的**所有者**（`imageFigure()` /
 * `captionOf()` / `figureNode()`，都是纯数据）。但导出包要满足"零运行时依赖"，
 * 不能 import 它 —— 同一条理由写在 `attrs.ts` 的文件头里。
 *
 * 于是这里是**判据的一份拷贝**，"两份不漂移"由 `figure.test.ts` 钉住：
 * 它 import `md-render` 的 `imageFigure()`（那是 **devDependency**），
 * 拿一批语料把两边的结果**逐字段对照**。谁改了真源而没改这里，测试当场红。
 *
 * ## 为什么非做不可（这不是"顺手加个功能"）
 *
 * 少了这一步，`![alt](a.png "图 1 · 渲染管线")` 里的 `title` 会**整条消失** ——
 * 那是作者显式写下的说明文字，属于本仓最不能接受的"内容凭空没了"。
 * 而且它不会报错：产物照样编译、照样出 PDF，只是少了一行图注。
 *
 * ## 与真源**有意**保留的差异：`link`
 *
 * `md-render` 那边还要回答"灯箱该不该接管点击"，所以 `ImageFigure` 带着 `link`。
 * 这里带 `link` 的理由不同：Typst 的 figure 里那张图可以继续被 `#link(…)` 包着，
 * 丢掉它同样是丢内容。判据本身（唯一元素子节点 + 非空白文本否掉整条判定）
 * 与真源**逐字一致**。
 */

import { isElement, type ElementNode, type RenderNode } from './attrs.ts';

/** 图注的来源属性。与 `md-render` 的 `FIGURE_CAPTION_ATTR` 同值（`figure.test.ts` 钉住）。 */
export const FIGURE_CAPTION_ATTR = 'title';

/** 认出来的图片块。`null` 表示这一块不是图片块。 */
export interface ExportFigure {
  /** 那张 `<img>` 节点。 */
  readonly img: ElementNode;
  /** 包着它的 `<a>`（`[![…](…)](…)`）；裸图片是 `null`。 */
  readonly link: ElementNode | null;
  /** 图注文字（来自 `title`）；没有就是 `null`。 */
  readonly caption: string | null;
}

/** 图注属性值 → 图注文字。空白串按"没有图注"处理。 */
export function captionOf(img: ElementNode): string | null {
  const raw = img.attrs[FIGURE_CAPTION_ATTR];
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 唯一的元素子节点；还有**非空白文本**或第二个元素就是 `null`。
 *
 * 判据与 `md-render` 的 `soleElementChild` 逐字一致 —— 特别是"非空白文本会否掉
 * 整个判定"那条：`看这张图 ![a](x.png)` 是"段落里有一张图"，不是图片块。
 */
function soleElementChild(node: ElementNode): ElementNode | null {
  let found: ElementNode | null = null;

  for (const child of node.children) {
    if (isElement(child)) {
      if (found !== null) {
        return null;
      }
      found = child;
      continue;
    }
    if (child.text.trim() !== '') {
      return null;
    }
  }

  return found;
}

/** 这一块是不是"只含一张图片"的段落？是的话把认出来的东西交出来。 */
export function exportFigure(node: RenderNode | undefined): ExportFigure | null {
  if (!isElement(node) || node.tag !== 'p') {
    return null;
  }

  const only = soleElementChild(node);
  if (only === null) {
    return null;
  }

  if (only.tag === 'img') {
    return { img: only, link: null, caption: captionOf(only) };
  }

  if (only.tag === 'a') {
    const inner = soleElementChild(only);
    if (inner !== null && inner.tag === 'img') {
      return { img: inner, link: only, caption: captionOf(inner) };
    }
  }

  return null;
}
