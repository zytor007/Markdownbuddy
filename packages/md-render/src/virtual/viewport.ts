/**
 * 滑动窗口 —— 该挂哪几块、上下各留多高的 spacer。
 *
 * ## 为什么必须虚拟化（这不是优化，是生死线）
 *
 * 10 万块的文档全挂进 DOM：光是节点数就能让样式计算与布局每帧跑几十毫秒，
 * 滚动直接掉到个位数帧率。所以窗口之外只能留**空白**（spacer），不能留节点。
 *
 * 但 spacer 一旦算错，用户看到的是"内容缺了一段"或"滚到某处之后位置整体偏掉"
 * —— 两种都不报错。所以这个模块的每一条规则都配断言，重点在**不变量**上。
 *
 * ## 窗口的单位是**块**，不是像素
 *
 * 实施方案 §4.6 给的口径就是数量：`maxLiveNodes≈320` / `liveNodeBuffer≈60`。
 * 按块算还省一次高度查询 —— 而且"上下各多挂 N 块"正是 DOM 层要做的事。
 *
 * （§4.6 另有一条"提前 200px 触发"是给**窗口内部的重组件**用的
 * —— 图 / 表 / Mermaid 各自再等 `IntersectionObserver`。那个属于 T8，
 * 与窗口本身的边界是两回事。）
 *
 * ## 视口覆盖是硬不变量，`maxLive` 让位于它
 *
 * `maxLive` 存在的意义是"别把 DOM 撑爆"。但它的约束力**排在视口覆盖之后**：
 * 一个不包含滚动锚点的窗口，症状是**屏幕上出现一块空白**，而空白是这个项目里
 * 最不能接受的一类事故（与"内容凭空消失"同族）。所以：
 *
 * ```text
 * budget = max(maxLive, 视口本身占的块数)
 * ```
 *
 * 视口比 `maxLive` 还高时（超长屏 + 极短的块），预算就跟着视口走。
 *
 * ## 超预算时先从**上方**削
 *
 * 缓冲是先按 `buffer` 上下对等展开、再按 `budget` 削的。削的方向是一个**取舍**，
 * 依据是"上方的块高度都已经实测过了"：
 *
 * 用户是从上往下滚过来的，所以视口**上方**那些块必然挂载过、模型里存着实测高度
 * —— 把它们拆掉再挂回来**不会引起任何位移**（几何已经是对的）。而**下方**的块
 * 可能一次都没量过，少动它们更稳。
 *
 * 顺带说明这条规则**很少真的触发**：默认 `maxLive=320` / `buffer=60`，只有在
 * 视口本身就能装下 200 块以上时才需要削。所以它是一条"极端情况下也得有确定解"
 * 的规则，不是一个日常路径。
 *
 * ## 非法输入夹取，不抛
 *
 * `scrollTop` / `viewportHeight` 直接来自 DOM，在窗口最小化、拆卸、字号切换的
 * 瞬间会出现 `0` / 非有限值；而这段代码跑在滚动帧里，抛出去只会被吞掉。
 * 与 `compensate.ts` 同一立场（那边的论证写得更全）。
 *
 * 关键后果：**结果里的 spacer 永远不可能是 `NaN`** —— 夹取发生在任何算术之前，
 * 而 spacer 只是模型里的前缀和。这一点有专门的用例（`NaN` 输入不得产出 `NaN`）。
 */

import { type HeightModel } from './heights.ts';

/** 视口外上下各多挂几块。 */
export const DEFAULT_VIEWPORT_BUFFER = 60;

/** 最多同时挂几块（实施方案 §4.6 的 `maxLiveNodes≈320`）。 */
export const DEFAULT_MAX_LIVE = 320;

/** 一个滚动位置该挂哪一段、上下各留多高。 */
export interface ViewportWindow {
  /** 第一个挂载的块下标（含）。 */
  readonly start: number;
  /** 最后一个挂载的块下标 + 1（不含）。`end === start` 表示窗口是空的。 */
  readonly end: number;
  /** 窗口上方的占位高度（px）。 */
  readonly topSpacer: number;
  /** 窗口下方的占位高度（px）。 */
  readonly bottomSpacer: number;
  /** 整篇内容的总高（px）—— 滚动条长度由它决定。 */
  readonly total: number;
}

/** `computeViewport` 的选项。 */
export interface ViewportOptions {
  /**
   * 视口外上下各多挂几块。`0` 是**合法**的（"只挂视口"）；
   * 'viewport' 按可见块数在上下各预挂一屏，上限仍为 60 块。
   * 非整数或负数回落默认值。
   */
  readonly buffer?: number | 'viewport';
  /**
   * 最多同时挂几块。必须 ≥ 1 —— `0` 会让窗口永远为空（屏幕上什么都没有），
   * 所以它是非法值，回落默认值。
   */
  readonly maxLive?: number;
}

/** 有限、非负且是整数；否则给 `fallback`。 */
function safeCount(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 0) {
    return fallback;
  }
  return value;
}

/** 有限、≥ 1 且是整数；否则给 `fallback`。 */
function safeLive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return fallback;
  }
  return value;
}

/** 有限且非负；否则给 0。 */
function safeMeasure(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 夹到 `[0, size]` 的整数。
 *
 * 只特判 `NaN`：`Math.trunc(±Infinity)` 仍是 ±Infinity，`Math.max` / `Math.min`
 * 会把它夹到位；而 `NaN` 会在三步算术里一路穿过去（`Math.min(NaN, size)` 还是 `NaN`）。
 */
function clampIndex(value: number, size: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.min(Math.max(Math.trunc(value), 0), size);
}

/**
 * 窗口上下该留多高的占位 —— **这条公式的真源**。
 *
 * 之所以单独抽出来（而不是只写在 `computeViewport` 里）：占位高必须反映
 * **当前**模型。而 `computeViewport` 的返回值是一次**快照** —— 调用方拿到它之后
 * 还要去挂块、量高度、回填，这些都会改 `total()`，于是快照里的 `bottomSpacer`
 * 立刻过期。DOM 层在回填之后必须重取一次占位高，走的就应该是这个函数 ——
 * 而不是把 `total - offsetOf(end)` 再抄一遍（抄一遍就等于让滚动条长度
 * 有两个实现，而它们迟早会对不上，且不报错）。
 *
 * 夹取而不是抛：调用点有一个在滚动帧里（与 `computeViewport` 同立场）。
 *
 * 顺带一条能成立的强不变量：**上占位 + 窗口内容高度 + 下占位 === 总高**，
 * 对**任何**输入都成立（`end` 非有限时退化成 `start`，于是窗口内容高度是 0）。
 * 滚动条长度就是靠它守恒的。
 */
export function spacerHeights(
  model: HeightModel,
  start: number,
  end: number,
): { readonly top: number; readonly bottom: number } {
  const size = model.count;
  const from = clampIndex(start, size);
  // `Math.max(end, from)` 让反向区间不产出负高度；`end` 非有限时退化成 `from`
  // （`Math.max(NaN, from)` 是 `NaN`，会一路穿到 `offsetOf` 里去）。
  const to = clampIndex(Number.isFinite(end) ? Math.max(end, from) : from, size);
  return boundedSpacers(model, from, to, model.total());
}

function boundedSpacers(model: HeightModel, from: number, to: number, total: number) {
  return {
    top: model.offsetOf(from),
    // `Math.max(0, …)` 是冗余防御（`offsetOf(to) <= total` 恒成立 —— 见突变验证里的
    // 等价条目）。留在原处是为了**任何**情况下都不产出负 spacer：负的占位高会让
    // 浏览器算出荒谬的滚动范围，而这类事故不值得靠"论证它不可能"来避免。
    bottom: Math.max(0, total - model.offsetOf(to)),
  };
}

/**
 * 算出这一帧该挂哪一段。
 *
 * 纯函数：给同样的模型与滚动位置，永远得到同一个窗口 —— 于是"窗口算错了"
 * 这件事可以在裸 Node 里被断言，而不必等浏览器。
 */
export function computeViewport(
  model: HeightModel,
  scrollTop: number,
  viewportHeight: number,
  options: ViewportOptions = {},
): ViewportWindow {
  const maxLive = safeLive(options.maxLive, DEFAULT_MAX_LIVE);
  const top = safeMeasure(scrollTop);
  const height = safeMeasure(viewportHeight);
  const count = model.count;

  if (count === 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0, total: model.total() };
  }

  // 视口覆盖到哪几块。
  //
  // ⚠️ 这里那个 `Math.min(..., count)` 是**冗余的防御**，不是守卫：`indexAt` 的
  // 契约已经保证返回值 ≤ `size`。留着它是为了保住"窗口下标永远合法"这条**局部**
  // 不变量（改动 `indexAt` 时不必回头检查这里）；突变验证把它记成等价突变，
  // 所以**别把它当成被测过的东西** —— 真正承重的是下面 `anchorEnd` 那个 `count`
  // 夹取（`+ 1` 会越过末尾）。
  const anchorStart = Math.min(model.blockAt(top), count);
  const anchorEnd = Math.min(model.blockAt(top + height) + 1, count);
  const viewportSpan = anchorEnd - anchorStart;
  // The desktop reader only needs nearby blocks to be ready after a jump.
  // Keep the last block mounted even when the incoming offset exceeds total().
  const buffer = options.buffer === 'viewport'
    ? Math.min(DEFAULT_VIEWPORT_BUFFER, Math.max(1, viewportSpan))
    : safeCount(options.buffer, DEFAULT_VIEWPORT_BUFFER);

  // 预算：`maxLive` 与"视口本身占的块数"取大者 —— 视口优先，见头注。
  const budget = Math.max(maxLive, viewportSpan);

  let start = Math.max(0, anchorStart - buffer);
  let end = Math.min(count, anchorEnd + buffer);

  // 超预算：先削上方（上方的块都实测过，拆了再挂不会位移），再削下方。
  let over = end - start - budget;
  if (over > 0) {
    const cutAbove = Math.min(over, anchorStart - start);
    start += cutAbove;
    over -= cutAbove;
    if (over > 0) {
      end -= Math.min(over, end - anchorEnd);
    }
  }

  // The window is already bounded. Read one consistent total for both spacers.
  const total = model.total();
  const spacers = boundedSpacers(model, start, end, total);
  return {
    start,
    end,
    topSpacer: spacers.top,
    bottomSpacer: spacers.bottom,
    total,
  };
}
