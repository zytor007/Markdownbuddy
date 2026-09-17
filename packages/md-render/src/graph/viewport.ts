/**
 * 引擎画布尺寸：把"挂载那一刻量到的容器矩形"换算成"引擎该按多大的画布渲染"。
 * **纯数据**，能在裸 Node 里跑。
 *
 * ## 为什么这件事在 T8d 才冒出来
 *
 * Mermaid 不需要它 —— `mermaid.render(id, text)` 自己决定图多大，容器只影响换行。
 * ECharts 的 SSR 模式**必须**给宽高：`echarts.init(null, null, { ssr: true, width, height })`
 * 里没有 DOM 可量，缺一个数就画不出来。于是"尺寸"从"引擎自己的事"变成了
 * **本层要负责的事**，也就需要一份判据、一个兜底、和一条"谁来喂它"的说明。
 *
 * ## 唯一的数据来源：挂载那一刻量到的矩形
 *
 * `paint.ts` 的 mounter 在挂载时已经量过一次（`el.getBoundingClientRect()`），
 * 那次测量原本只喂给缓存键。现在它**喂两处** —— 缓存键与引擎画布 ——
 * 而这两处必须是**同一份数**：
 *
 * * 键按 800 存、图按 801 画 ⇒ 缓存永远命不中（每次都重渲染，看起来像性能问题）；
 * * 键按 800 存、图按 640 画 ⇒ 更糟：命中时拿到的是一张按别的宽度画的图，
 *   而界面上**看不出任何异常**（SVG 有 `max-width: 100%`，它会安静地缩放）。
 *
 * 所以这里**不接受**第二个尺寸来源。引擎要用的尺寸只能从这一处来。
 *
 * ## 高度为什么也取测量值（而不是一个写死的常数）
 *
 * 因为图块的骨架**已经按估算高度占住了位置**（`virtual.ts` 的 `SKELETON_ATTR` +
 * `style.minHeight = estimateHeight(block)`，图块那一支是 `metrics.chartHeight`）。
 * 取测量值 ⇒ 引擎画出来的高度**正好**等于已经占住的高度 ⇒ 换标签之后
 * `onHeightChange` 报"没变" ⇒ 虚拟化的高度模型不用修正、**滚动不跳**。
 *
 * 这与 `imageHeight` / `chartHeight` 那两个估算常数是同一套逻辑的两端：
 * 常数负责"还没量到之前先占住"，本模块负责"量到之后按它画"。
 *
 * ⚠️ 反过来说：**在这里写死一个 360 就是造第二份口径**。真值在
 * `DEFAULT_BLOCK_METRICS.chartHeight`（而应用层还会注入自己算的那一份），
 * 写死的那个数字在有人改估算时不会被想起 —— 于是"骨架占 400、图按 360 画"，
 * 每块图挂上时都跳一下。`viewport.test.ts` 有一条断言把两者钉在一起。
 *
 * ## 非正 / 非有限：**兜底**，与 `graphCacheKey` 的"抛"刻意相反
 *
 * `cache-key.ts` 的头注写着"宽高只有一个来源，非有限只可能是调用方写错了 ⇒ 抛"。
 * 那条口径说的是**它的入参**，本模块不去违反它 —— 本模块是它的**上游**，
 * 负责在调用它之前把坏值消化掉。
 *
 * 上游为什么必须兜底：这个数来自 `getBoundingClientRect()`，而它量的是**真实布局**。
 * 元素还没进文档、`display: none`、祖先被折叠 —— 都会给出 0，而这些都是**合法状态**，
 * 不是程序错误。那时按 0 画只会得到一张退化成一像素的图（或者引擎直接报错），
 * 而 §4.5 明令"绝不显示空白"。所以兜底成一份文档化的默认尺寸。
 *
 * 兜底的那一次**不进缓存**（键算不出来）—— 那条判据在 `paint.ts` 里，
 * 因为"要不要缓存"是它的决定，不是本模块的。
 *
 * ## 取整：与缓存键同一口径
 *
 * `graphCacheKey` 内部 `Math.round` 杀掉亚像素抖动。这里也取整，于是
 * **引擎拿到的数就是键里的那个数** —— 不必让读的人自己推"两边是不是都取了整"。
 * 取整是幂等的，两处都做不会打架。
 */

import { type GraphSize, normalizeGraphSize } from './zoom.ts';

/**
 * 量不出尺寸时的兜底画布。
 *
 * `width: 800` —— 正文栏宽的量级（`md-tokens` 的版心上限是 72ch，按默认字号约
 * 700–900px）。它是一个**占位**，不是设计值：真机上的量测几乎总能成功，
 * 走到这里的只可能是"元素还没布局"。
 *
 * `height: 360` —— **与 `DEFAULT_BLOCK_METRICS.chartHeight` 必须相等**。
 * 理由见文件头：这两个数描述的是同一件事（一块图在文档里占多高），
 * 分叉的症状是"每块图挂上时跳一下"。`viewport.test.ts` 有断言钉住。
 */
export const GRAPH_FALLBACK_VIEWPORT: GraphSize = Object.freeze({
  width: 800,
  height: 360,
});

/** 兜底尺寸的字段名，供门禁逐个比对（"共几处"由脚本复算，不靠肉眼）。 */
export const GRAPH_FALLBACK_VIEWPORT_FIELDS = ['height', 'width'] as const;

/**
 * 挂载时量到的容器矩形 → 引擎画布尺寸。
 *
 * @param measured 直接来自 `getBoundingClientRect()` 的 `width` / `height`。
 */
export function graphViewport(measured: GraphSize): GraphSize {
  // 先过 `zoom.ts` 的入口守卫（非有限 / 负数 → 0），再逐维兜底。
  const safe = normalizeGraphSize(measured);

  // 逐维而不是整体：宽度量到了、高度没量到（或反过来）是可能的，
  // 整体兜底会把好的一半也丢掉。
  return {
    width: usableExtent(safe.width, GRAPH_FALLBACK_VIEWPORT.width),
    height: usableExtent(safe.height, GRAPH_FALLBACK_VIEWPORT.height),
  };
}

/**
 * 一个维度：**先取整，再判可用**。
 *
 * 顺序不能反。先判后取整的话，`0.4` 会通过判据、然后被取整成 `0` —— 于是这个
 * 函数把一个 **0 宽的画布**交给了引擎。而它的全部意义就是"保证交出去的画布可用"：
 * 引擎收到 0 只会画出一张退化成一像素的图（或者直接报错），而 §4.5 明令
 * "绝不显示空白"。
 *
 * 0.4px 的容器是荒唐的输入，但它确实是**量到了**的值 —— 与"量不到"（0 / NaN）
 * 归到同一支处理是刻意的：两者对引擎的可用性没有区别。
 */
function usableExtent(value: number, fallback: number): number {
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : fallback;
}
