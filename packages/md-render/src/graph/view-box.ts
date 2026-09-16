/**
 * 从 SVG 字符串里读出它的**固有尺寸**（`viewBox`）。纯字符串处理。
 *
 * ## 为什么这件事必须在这里做，而且必须在**渲染之前**做
 *
 * Viewer 要回答的第一个问题是"适应窗口之后 scale 是多少"，而那需要内容的
 * **固有尺寸** —— 也就是 `viewBox` 的宽高。这份尺寸有两个来源，只有一个是可靠的：
 *
 * | 来源 | 为什么不行 |
 * |---|---|
 * | 量 DOM（`getBoundingClientRect`） | 遮罩还没挂上、样式还没算，量到的是 **0**；而且 `zoom.ts` 对"尺寸是 0"的处置是**退回 100%**（那是给"容器还没布局"用的兜底）—— 于是"打开 Viewer 看到的图没有适应窗口"，而**没有任何报错** |
 * | 读 `viewBox` | 它是产物自带的、与布局无关的固有尺寸 |
 *
 * 所以尺寸在**字符串**上读出来（本文件），与"节点"无关 —— 于是它能在裸 Node 里断言，
 * 不必等浏览器。
 *
 * ## 只认**根** `svg` 标签上的 `viewBox`
 *
 * 一份 mermaid 产物里可能有嵌套的 `<svg>`（图标、`foreignObject` 里的子图）。
 * 拿第一个匹配到的 `viewBox` 有可能拿到子图那个 —— 于是"适应窗口"按子图的尺寸算，
 * 图会缩放成错误的倍率。所以先定位**第一个 `<svg …>` 开标签**，再只在这个标签的
 * 文本范围内找 `viewBox`。
 *
 * ## 读不出来就交回 `null`，不猜
 *
 * 没有 `viewBox`（有些引擎只给 `width` / `height`）、数字不是有限正数、属性写成
 * `viewBox=""` —— 一律 `null`。调用方据此退回"100% 居中"（`zoom.ts` 的
 * `resetGraphView`），那是**明确**的降级形态；在这里猜一个默认尺寸只会让
 * "图缩放得不对"变成一条查不到源头的现象。
 */

import { type GraphSize } from './zoom.ts';

/** 根 `<svg …>` 的开标签。`[^>]*` 不会跨越标签边界（属性值里不会出现裸 `>`）。 */
const SVG_OPEN_TAG = /<svg\b[^>]*>/i;

/**
 * `viewBox` 属性。大小写不敏感：SVG 规范里它写作 `viewBox`，但产物经 HTML 解析器
 * 过一遍之后可能变成全小写（`viewbox`），而这两种都该认。
 */
const VIEW_BOX_ATTR = /\bviewbox\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/**
 * 读根 `svg` 的固有尺寸。
 *
 * @returns `viewBox` 的宽高（第 3、4 个数）；读不出来返回 `null`。
 */
export function readViewBox(svg: string): GraphSize | null {
  const tag = SVG_OPEN_TAG.exec(svg);
  if (tag === null) {
    return null;
  }

  // 只在**这个标签**的文本里找属性 —— 见文件头"只认根 svg 标签"。
  const attr = VIEW_BOX_ATTR.exec(tag[0]);
  if (attr === null) {
    return null;
  }

  const raw = attr[1] ?? attr[2];
  if (raw === undefined) {
    // 两个捕获组都缺席：属性写了但没有引号（`viewBox=0 0 10 10` 不是合法属性值）。
    return null;
  }

  // 分隔符按规范是空白与逗号，且**可以混用**（`0 0 10,10` 合法）。
  const parts = raw.trim().split(/[\s,]+/);
  if (parts.length < 4) {
    return null;
  }

  // 取第 3、4 个（`min-x min-y width height`）—— 前两个是原点，与"内容多大"无关。
  const width = Number(parts[2]);
  const height = Number(parts[3]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }

  return { width, height };
}
