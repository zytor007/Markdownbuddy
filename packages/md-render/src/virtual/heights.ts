/**
 * 高度模型 —— 估算值与实测值两条轨道。
 *
 * ## 为什么两条都要留
 *
 * 虚拟化里"未挂载的块占多高"只有估算值可用（`registry.estimateHeight()`：
 * 段落按可见字数与全宽字符算、代码块按行数算）。已挂载的块量出真高度之后，
 * 估算值**不能丢**，理由有三条，都不是洁癖：
 *
 * 1. **回落**。宽度变化会让所有段落重排，实测值一夜作废（`forgetAll`）；
 *    文档换掉之后旧模型直接丢掉重建。没有估算值就无路可退。
 * 2. **对账**。"估算偏高 2.3 倍"这种结论只有在两个值都留着时才说得出口 ——
 *    而它正是决定"要不要改估算公式"的唯一依据。
 * 3. **不变量可断言**。`差 = 实测 - 估算` 在测试里是可核对的量；
 *    只留一个值的话，"回填是否真的生效"就只能靠"滚动没跳"这种间接证据。
 *
 * ## `measure()` 为什么返回"布局高度是否变了"，而不是 `void`
 *
 * 唯一的消费者紧接着要问的问题就是"**要不要补偿滚动**"，而答案恰好等于
 * "这块的布局高度变没变"。把它做成返回值，调用方既忘不掉比较，也不会比较错
 * 一对东西（拿"实测 vs 实测"去比，而不是"布局 vs 布局"）。
 *
 * ⚠️ 一个容易写错的边界：**首次实测、而实测值恰好等于估算值**时，布局高度
 * **没变**，于是 `measure()` 返回 `false`。这不是优化，是语义 —— 那一瞬间
 * 屏幕上确实什么都没有移动，报 `true` 会让调用方去算一次恒等于 0 的补偿，
 * 并把"这次测量没有改变任何东西"这件事从日志里抹掉。
 *
 * ## 复杂度
 *
 * 单块回填 O(log n)、前缀和 O(log n)、定位 O(log n)（都在 `fenwick.ts` 里）。
 * `reset()` / `forgetAll()` 是 O(n) —— 它们只在**重排 / 换文档**时发生，
 * 不在滚动帧里，所以不值得为它做增量。
 *
 * ## 守卫
 *
 * 高度值域守卫**不在这里再写一份**：`fenwick.set()` 已经会拒收非法值，而且它在
 * 自身发生任何改动**之前**就抛。所以这里按"先调 `set`、后写实测标记"的
 * 顺序写 —— `set` 抛了的话，模型的实测标记还没被动过，不会留下半更新的状态。
 */

import { indexLayout } from './fenwick.ts';

/** 块高度的双轨模型。所有下标以块为单位，`[0, count)`。 */
export interface HeightModel {
  /** 块数。 */
  readonly count: number;
  /** 参与布局的高度：实测过就用实测值，否则用估算值。 */
  height(index: number): number;
  /** 估算值。**永远不会被实测值覆盖** —— 见头注。 */
  estimate(index: number): number;
  /** 这一块量过没有。 */
  isMeasured(index: number): boolean;
  /** 已经量过的块数（诊断 / 测试用：能直接看出"挂载是否真的在回填"）。 */
  measuredCount(): number;
  /**
   * 回填实测高度。O(log n)。
   *
   * @returns 这一块的**布局高度**是否真的变了（变了才需要补偿滚动）。
   */
  measure(index: number, height: number): boolean;
  /** 丢掉某一块的实测值，回落到估算。 */
  forget(index: number): void;
  /** 丢掉全部实测值（宽度变化等于所有段落重排）。O(n)。 */
  forgetAll(): void;
  /** 换一套估算值并丢掉全部实测值（换文档 / 重排后重新估算）。O(n)。 */
  reset(estimates: readonly number[]): void;
  /** 前 `index` 块的总高（也就是第 `index` 块在内容坐标里的顶边）。O(log n)。 */
  offsetOf(index: number): number;
  /** 全部块的总高。O(1)。 */
  total(): number;
  /** 偏移量 `offset` 落在第几块（超出末尾返回 `count`）。O(log n)。 */
  blockAt(offset: number): number;
}

/**
 * 建一个高度模型。
 *
 * `estimates` 就是初始的布局高度 —— 尚未挂载任何块时，屏幕上每一块的位置都
 * 由它决定，所以**第一屏的滚动条长度取决于这些数字准不准**。
 */
export function createHeightModel(estimates: readonly number[]): HeightModel {
  return new IndexedHeights(estimates);
}

// Share methods between documents and between successive layout passes.
class IndexedHeights implements HeightModel {
  private estimatesValues: Float64Array;
  private layout: Float64Array;
  private measuredFlags: Uint8Array;
  private index: ReturnType<typeof indexLayout>;
  private measuredTotal = 0;

  constructor(estimates: readonly number[]) {
    this.estimatesValues = Float64Array.from(estimates);
    // The index owns the active layout, so no extra measured-height array is needed.
    this.layout = this.estimatesValues.slice();
    this.measuredFlags = new Uint8Array(estimates.length);
    this.index = indexLayout(this.layout);
  }

  private requireIndex(at: number): number {
    if (!Number.isInteger(at) || at < 0 || at >= this.layout.length) {
      throw new RangeError(`高度模型的块下标越界：${String(at)}，合法范围是 [0, ${this.layout.length})。`);
    }
    return at;
  }

  get count(): number { return this.layout.length; }
  height(at: number): number { return this.layout[this.requireIndex(at)] ?? 0; }
  estimate(at: number): number { return this.estimatesValues[this.requireIndex(at)] ?? 0; }
  isMeasured(at: number): boolean { return this.measuredFlags[this.requireIndex(at)] === 1; }
  measuredCount(): number { return this.measuredTotal; }

  measure(at: number, height: number): boolean {
    const i = this.requireIndex(at);
    const previous = this.layout[i];
    // Check the height before marking the block as measured.
    this.index.set(i, height);
    if (this.measuredFlags[i] === 0) {
      this.measuredFlags[i] = 1;
      this.measuredTotal++;
    }
    return height !== previous;
  }

  forget(at: number): void {
    const i = this.requireIndex(at);
    if (!this.measuredFlags[i]) return;
    this.index.set(i, this.estimatesValues[i] ?? 0);
    this.measuredFlags[i] = 0;
    this.measuredTotal--;
  }

  forgetAll(): void {
    this.layout.set(this.estimatesValues);
    this.index = indexLayout(this.layout);
    this.measuredFlags.fill(0);
    this.measuredTotal = 0;
  }

  reset(next: readonly number[]): void {
    // Validate the whole replacement before discarding the active model.
    const estimates = Float64Array.from(next);
    const layout = estimates.slice();
    const index = indexLayout(layout);
    this.measuredFlags = new Uint8Array(next.length);
    this.estimatesValues = estimates;
    this.layout = layout;
    this.index = index;
    this.measuredTotal = 0;
  }

  offsetOf(at: number): number { return this.index.prefix(at); }
  total(): number { return this.index.total(); }
  blockAt(offset: number): number { return this.index.indexAt(offset); }
}
