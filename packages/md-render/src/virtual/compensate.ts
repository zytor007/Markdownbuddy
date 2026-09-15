/**
 * 实测高度回填后的**滚动补偿** —— "回填之后滚动位置不跳"这条验收的落点。
 *
 * ## 症状为什么必须在这里解决
 *
 * 块一挂上去就量到真高度，而估算值可能差一倍（一行 CJK 与一行拉丁字母差两倍宽）。
 * 回填会改变某一块占的高度，于是**它下面所有内容整体平移**。如果不管，
 * 用户看到的是：
 *
 * * 往上滚时，正在读的那一段**突然往下滑走**；
 * * 往下滚时，回填恰好压在光标下方 → 内容**先出现再说**地跳一下。
 *
 * 每次挂载都可能触发一批回填，所以这不是"偶发的小抖动"，是持续存在的。
 *
 * ## 规则：只补偿**整体位于滚动锚点上方**的块
 *
 * 设被改的块原本占据 `[start, start + oldHeight)`，滚动位置是 `scrollTop`：
 *
 * | 被改的块相对锚点 | 补偿量 | 为什么 |
 * |---|---|---|
 * | 整体在上方：`start + oldHeight <= scrollTop` | `newHeight - oldHeight` | 它下方的一切（含锚点）被平移了 `delta`，要原样补回来 |
 * | 就是锚点所在那一块 | `0` | 该块的**顶边**没动，用户正盯着的那一行不该动 |
 * | 整体在下方：`start >= scrollTop` | `0` | 视口里什么都没有移动 |
 *
 * 第三行与第二行的区别值得说清：锚点块自己长高时，把滚动补偿 `delta` 会让
 * **用户正在读的那一行向上跑**（因为块顶没变、而我们主动滚了）—— 那是凭空制造
 * 出来的跳动。所以只有"块完全在锚点之上"才补。
 *
 * `start + oldHeight <= scrollTop` 用的是**旧**高度：它问的是"这块**曾经**整个
 * 在锚点上方吗"，而不是"改完之后还在不在"。
 *
 * ## 为什么把"读旧值 → 回填 → 算补偿"合成一个入口（`applyMeasurement`）
 *
 * 其中一步的顺序是**载荷性**的：`previousLayout` 必须在回填**之前**读出来。
 * 写反了不会报错 —— 补偿量会基于新高度算成 `newHeight - newHeight = 0`，
 * 于是抖动照旧发生，而所有断言都会通过（它确实没做错事，它做的是"什么都没做"）。
 *
 * （`startOffset` 恰好**不**受顺序影响：它是 `prefix(index)`，即第 `index` 块
 * **之前**那些块的和，而回填只改第 `index` 块本身。所以这一句读前读后一样 ——
 * 但它仍然写在前面，理由是"先把要读的都读完、再动数据结构"这个习惯不会腐烂。
 * 别因为这一句看着多余就把它挪到后面 —— 它旁边的 `previousLayout` 挪不得，
 * 而两条并排的读取是记住这件事的唯一提示。）
 *
 * 与其把这条顺序写在注释里祈求它被遵守，不如让调用方**没有机会**写反：
 * DOM 层只调 `applyMeasurement` 一个函数，顺序发生在它内部。
 *
 * ## 非法值：夹取，不抛
 *
 * 这里与 `fenwick.ts` 的立场**故意不同**。那边的 NaN 会污染整棵索引、症状是
 * 滚动位置永久错乱，所以必须响亮地抛。这边：
 *
 * * 输入来自 DOM（`scrollTop` / `getBoundingClientRect().height`），在拆卸、
 *   字号切换、窗口最小化的瞬间**真的**会出现 `0` / 负值 / 非有限值；
 * * 而这段代码跑在 `ResizeObserver` 回调里 —— **回调里抛出的异常会被浏览器
 *   吞掉**，既看不到堆栈也不会中断那一帧，等于把事故压成静默。
 *
 * 所以：非有限值一律夹成"不补偿"（返回 0 / 原样返回 `scrollTop`），负高度按 0 读。
 * 这个方向的错法是**安全且可恢复**的（顶多抖一下），比抛出去被吞掉好。
 */

import { type HeightModel } from './heights.ts';

/** 有限且非负；否则给 0。 */
function safeHeight(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 有限且非负的滚动偏移；否则给 0。 */
function safeOffset(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 回填某一块的高度之后，`scrollTop` 该**加**多少。
 *
 * @param startOffset 这一块的顶边在内容坐标里的位置（**改之前**读的）。
 * @param oldHeight   这一块改之前的**布局**高度。
 * @param newHeight   回填进来的高度。
 * @param scrollTop   当前滚动位置。
 * @returns 要加到 `scrollTop` 上的量。`0` 表示"这块不在锚点上方，不需要补偿"。
 */
export function resizeCompensation(
  startOffset: number,
  oldHeight: number,
  newHeight: number,
  scrollTop: number,
): number {
  if (!Number.isFinite(startOffset) || !Number.isFinite(oldHeight) || !Number.isFinite(newHeight)) {
    return 0;
  }
  if (!Number.isFinite(scrollTop)) {
    return 0;
  }

  const start = safeOffset(startOffset);
  const before = safeHeight(oldHeight);
  const after = safeHeight(newHeight);
  const anchor = safeOffset(scrollTop);

  // "这块**曾经**整体在锚点上方吗" —— 用旧高度问，理由见头注。
  if (start + before <= anchor) {
    return after - before;
  }
  return 0;
}

/** `applyMeasurement` 的结果。 */
export interface MeasurementOutcome {
  /** 更新之后的滚动位置（`delta` 为 0 时原样返回）。 */
  readonly scrollTop: number;
  /** 这一块的布局高度是否真的变了。 */
  readonly changed: boolean;
  /** 实际施加的补偿量。 */
  readonly delta: number;
}

/**
 * 把一次实测回填**完整地**做掉：读旧值 → 回填 → 按需补偿滚动。
 *
 * 这是 DOM 层唯一该调用的入口（顺序写在里面，调用方无从写反）。
 */
export function applyMeasurement(
  model: HeightModel,
  index: number,
  height: number,
  scrollTop: number,
): MeasurementOutcome {
  // ⚠️ `previousLayout` 必须在 `measure()` **之前**读。顺序反了的话补偿恒等于 0，
  // 而所有断言照样通过 —— 见头注（`startOffset` 则与顺序无关，但仍一起前置）。
  const startOffset = model.offsetOf(index);
  const previousLayout = model.height(index);

  const changed = model.measure(index, height);
  if (!changed) {
    return { scrollTop, changed: false, delta: 0 };
  }

  const delta = resizeCompensation(startOffset, previousLayout, height, scrollTop);
  if (delta === 0 || !Number.isFinite(scrollTop)) {
    return { scrollTop, changed: true, delta: 0 };
  }

  return { scrollTop: scrollTop + delta, changed: true, delta };
}

/** 滚动锚点：视口顶端落在哪一块、块内偏了多少。 */
export interface ScrollAnchor {
  /** 块下标。空文档时是 0（调用方要先看 `model.count`）。 */
  readonly block: number;
  /** 块内偏移，恒在 `[0, height(block)]` 内。 */
  readonly offsetInBlock: number;
}

/**
 * 读出当前滚动锚点。
 *
 * 它存在的理由与 `applyMeasurement` 相同，方向相反：**整篇重排**（宽度变化、
 * 字号调整、换文档）会让**所有**高度一起变，此时逐块补偿毫无意义 —— 唯一稳定的
 * 量是"锚点块 + 块内偏移"。先 `readAnchor` 记下来，重排完再 `anchorScrollTop`
 * 摆回去，就是"重排后不跳"。
 *
 * `scrollTop` 超过总高（惯性滚动 / `total` 刚变小）时把锚点夹到**最后一块**，
 * 而不是返回 `count`（那不是一块）。
 */
export function readAnchor(model: HeightModel, scrollTop: number): ScrollAnchor {
  if (model.count === 0) {
    return { block: 0, offsetInBlock: 0 };
  }

  const anchor = safeOffset(scrollTop);
  const found = model.blockAt(anchor);
  const block = Math.min(found, model.count - 1);
  const within = Math.max(0, anchor - model.offsetOf(block));
  return { block, offsetInBlock: Math.min(within, safeHeight(model.height(block))) };
}

/** 把锚点换算回滚动位置。整篇重排之后用它摆回去。 */
export function anchorScrollTop(model: HeightModel, anchor: ScrollAnchor): number {
  if (model.count === 0) {
    return 0;
  }
  const block = Math.min(Math.max(Math.trunc(anchor.block), 0), model.count - 1);
  const within = safeHeight(anchor.offsetInBlock);
  return model.offsetOf(block) + Math.min(within, safeHeight(model.height(block)));
}
