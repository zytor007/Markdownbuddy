/**
 * 挂载计划 —— 从"已经挂着哪几块"与"这一帧该挂哪几块"，算出**最小**的拆装动作。
 *
 * ## 为什么需要这一层（它防的是一个不报错的退化）
 *
 * 最省事的实现是"把旧的拆光、把新的全挂上"。它**功能上看起来是对的**：
 * 屏幕上出现的永远是这一帧该有的那几块，往返判据（挂完之后等于新窗口）也照样成立。
 *
 * 但它错了两件事，而且是两件都不会报错的事：
 *
 * 1. **丢掉 DOM 状态**。被重挂的那一块是新元素：图片要重新解码、灯箱的事件监听
 *    要重接、`<details>` 的展开态归零、用户拖动过的横向滚动位置回到 0。
 *    滚动一像素就重挂整个窗口的话，这些状态**每次滚动都清零一次**。
 * 2. **虚拟化失去意义**。虚拟化的全部收益是"每帧只碰常数个块"。全拆全挂是
 *    O(窗口大小) 的 DOM 操作 —— 窗口 320 块时，滚动一帧要建 320 个元素。
 *
 * 所以这个模块的核心判据不是"结果对不对"，而是"**改动是不是最小的**"：
 * 重叠区既不许出现在 `remove` 里，也不许出现在 `add` 里。这条判据没有别的地方守着
 * —— 一个全拆全挂的实现能通过除了它以外的每一条断言。
 *
 * ## 这个模块**不管占位高**
 *
 * 占位高（spacer）不是"挂载计划"的一部分：`computeViewport` 给的那两个数是
 * **快照**，而 DOM 层拿到它之后还要挂块、量高度、回填 —— 每一步都会改 `total()`，
 * 于是快照里的下占位立刻过期（症状：滚动条长度与内容对不上，且不报错）。
 *
 * 占位高的真源是 `viewport.ts` 的 `spacerHeights`，DOM 层在回填之后用它重取一次。
 * 这里早先透传过这两个数，后来删掉了 —— 留一个"看起来能用、其实是旧值"的字段，
 * 迟早会有人图省事拿来用。
 *
 * ## 非法输入：夹取，不抛
 *
 * `previous` 通常是我们自己上一帧记下来的（不会脏），但有两条路径会让它变脏：
 * 换文档（块数变少）、`ResizeObserver` 与滚动事件交错。而这段代码跑在滚动帧里，
 * 抛出去只会被吞掉 —— 与 `viewport.ts` / `compensate.ts` 同一立场。
 */

import { type ViewportWindow } from './viewport.ts';

/**
 * 已经挂进 DOM 的块区间，`[start, end)`。
 *
 * `null` 表示"一块都没挂"（首次挂载、或者刚把文档换掉）。它与 `{start: 5, end: 5}`
 * 是**两种状态**：后者说"我算过，结论是这块区间是空的"，前者说"我还没算过"。
 * 两者在本模块里行为相同（都当作空区间），但保留这个区分是因为调用方要靠它做
 * "首次挂载"的判断。
 */
export interface LiveRange {
  readonly start: number;
  readonly end: number;
}

/** 这一帧要做的 DOM 动作。 */
export interface MountPlan {
  /**
   * 要拆掉的块下标（**升序**）。这些块离开窗口了 —— 调用方逐个
   * `handle.destroy()` 再 `element.remove()`。
   */
  readonly remove: readonly number[];
  /**
   * 要新建的块下标（**升序**）。这些块进入窗口了 —— 调用方新建元素、按序插入、
   * 再 `registry.mount()`。
   *
   * ⚠️ 它**只含新进入的**。已经挂着、且仍在窗口里的块不在其中（见头注）。
   */
  readonly add: readonly number[];
}

/** 夹到 `[low, high]` 的整数；非有限值给 `low`。 */
function clampInt(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) {
    return low;
  }
  const truncated = Math.trunc(value);
  return Math.min(Math.max(truncated, low), high);
}

/**
 * 算这一帧要拆哪些、要挂哪些。
 *
 * @param previous 上一帧挂着的区间（`null` = 一块都没挂）。
 * @param next     这一帧的窗口（`computeViewport` 的产物）。
 * @param count    文档的块数 —— 用来夹取脏掉的 `previous`。
 */
export function planMount(
  previous: LiveRange | null,
  next: ViewportWindow,
  count: number,
): MountPlan {
  const size = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;

  // 脏掉的区间在这里被夹回来。`end` 以 `start` 为下界，保证区间不会是负长度。
  const start = previous === null ? 0 : clampInt(previous.start, 0, size);
  const end = previous === null ? 0 : clampInt(previous.end, start, size);

  const nextStart = clampInt(next.start, 0, size);
  const nextEnd = clampInt(next.end, nextStart, size);

  const shared = Math.max(0, Math.min(end, nextEnd) - Math.max(start, nextStart));
  const remove = new Array<number>(end - start - shared);
  const add = new Array<number>(nextEnd - nextStart - shared);

  // 区间差，两侧各一段。两段的先后顺序保证了结果天然升序：
  // 左段的上界是 `min(end, nextStart)`，右段的下界是 `max(start, nextEnd)`，
  // 而前者 ≤ 后者（`nextEnd >= nextStart`）—— 所以不会出现逆序或重叠。
  let removed = 0;
  for (let i = start; i < Math.min(end, nextStart); i += 1) {
    remove[removed++] = i;
  }
  for (let i = Math.max(start, nextEnd); i < end; i += 1) {
    remove[removed++] = i;
  }

  let added = 0;
  for (let i = nextStart; i < Math.min(nextEnd, start); i += 1) {
    add[added++] = i;
  }
  for (let i = Math.max(nextStart, end); i < nextEnd; i += 1) {
    add[added++] = i;
  }

  return { remove, add };
}
