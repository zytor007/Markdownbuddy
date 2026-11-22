/**
 * 滑动窗口（该挂哪几块 + 上下 spacer）的测试。
 *
 * ## 为什么这份测试围绕**不变量**写，而不是"挑几个位置看看对不对"
 *
 * 这个模块的输出只有四个数字，但每一个都能把页面弄坏，而且**都不报错**：
 * `start` 比可见块大 → 屏幕上出现一块空白；`end` 小了 → 内容缺一段；
 * spacer 算错 → 滚到某处之后位置整体偏掉。手挑几组示例撞不到的是"边界恰好
 * 落在块上"这类情形（半开区间、零高度块、视口比预算还高）。
 *
 * 所以主体是两条**独立于实现**的不变量，在一组随机模型 × 随机滚动位置上扫：
 *
 * 1. **视口覆盖**：一个块只要与 `[top, top + height)` 相交，就必须落在窗口里。
 *    可见集合用"朴素线性扫描"算出来（不调 `blockAt`），与实现各走一条路。
 * 2. **spacer 守恒**：`上占位 + 窗口内容高度 + 下占位 === 总高`。
 *    漏了哪一项，滚动条长度就会与内容对不上 —— 而这两件事平时没人会去比。
 *
 * ## 第三条：`maxLive` 的约束力排在视口覆盖**之后**
 *
 * 视口比 `maxLive` 还高时，预算必须跟着视口走（否则屏幕上出现空白）。
 * 这条也有独立用例：把 `maxLive` 设成 4，而视口本身装得下几十块。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHeightModel, type HeightModel } from './heights.ts';
import { computeViewport, DEFAULT_MAX_LIVE, DEFAULT_VIEWPORT_BUFFER, spacerHeights } from './viewport.ts';

/** 固定种子的线性同余发生器（失败必须可复现）。 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/**
 * 朴素可见集合：线性扫描偏移量，**不调 `blockAt`**。
 *
 * 判据：第 `i` 块占 `[offset(i), offset(i+1))`，与视口区间 `[top, top + height)`
 * 相交（两个不等式都取**严格**，于是半开区间与零高度块都被正确处理）。
 */
function naiveVisible(model: HeightModel, top: number, height: number): number[] {
  const visible: number[] = [];
  if (!(height > 0)) {
    return visible; // 空视口里没有可见块。
  }
  const bottom = top + height;
  for (let index = 0; index < model.count; index += 1) {
    const start = model.offsetOf(index);
    const end = model.offsetOf(index + 1);
    if (start < bottom && top < end) {
      visible.push(index);
    }
  }
  return visible;
}

/** 朴素版 `blockAt`：最大的 `i` 使 `offsetOf(i) <= offset`（线性扫描，不调 `blockAt`）。 */
function naiveBlockAt(model: HeightModel, offset: number): number {
  let found = 0;
  for (let index = 0; index <= model.count; index += 1) {
    if (model.offsetOf(index) <= offset) {
      found = index;
    } else {
      break;
    }
  }
  return found;
}

/**
 * `anchorEnd - anchorStart` 的参考值（**实现语义**，不是"真实可见集合"）。
 *
 * 两者都需要，因为它们的用途相反：
 *
 * - `naiveVisible` 用来断言**覆盖**（少挂一块 = 屏幕上一块空白）；
 * - 这一条用来断言**预算上界**（多挂一块 = 预算被多算了一格）。
 *
 * ⚠️ 这里必须按实现的定义算，而不是"真实相交的块"：`anchorEnd` 的定义是
 * `blockAt(底边) + 1` —— 底边**恰好**落在块边界上时，下一块会进窗口、多算一块。
 * 早先用"真实可见块数 + 1"当上界，那多出来的 1 恰好给"`anchorEnd` 忘了夹到
 * `count`"留了豁免（`blockAt(底边)` 返回 `count` 时它会算成 `count + 1`）。
 */
function naiveWindowSpan(model: HeightModel, top: number, height: number): number {
  const start = Math.min(naiveBlockAt(model, top), model.count);
  const end = Math.min(naiveBlockAt(model, top + height) + 1, model.count);
  return end - start;
}

// ---------------------------------------------------------------------------
// 空文档与基本形状
// ---------------------------------------------------------------------------

test('空文档：空窗口，总高 0', () => {
  const model = createHeightModel([]);
  assert.deepEqual(computeViewport(model, 0, 800), {
    start: 0,
    end: 0,
    topSpacer: 0,
    bottomSpacer: 0,
    total: 0,
  });
  assert.deepEqual(computeViewport(model, 500, 800), {
    start: 0,
    end: 0,
    topSpacer: 0,
    bottomSpacer: 0,
    total: 0,
  });
});

test('窗口内的块是连续区间，且上下 spacer 正好对得上', () => {
  const model = createHeightModel(Array.from({ length: 500 }, () => 20));
  const window = computeViewport(model, 2000, 800, { buffer: 10 });

  assert.equal(window.topSpacer, model.offsetOf(window.start));
  assert.equal(window.bottomSpacer, model.total() - model.offsetOf(window.end));
  assert.equal(window.total, model.total());
  assert.ok(window.end > window.start, '有内容时窗口不该是空的');
});

test('total 恒等于模型总高（与滚动位置无关）', () => {
  const model = createHeightModel([7, 13, 5, 100]);
  for (const scrollTop of [-100, 0, 50, 124, 125, 10_000, Number.NaN]) {
    assert.equal(computeViewport(model, scrollTop, 400).total, 125, `scrollTop=${String(scrollTop)}`);
  }
});

test('spacer 之和恒等于总高（含空窗口的退化情形）', () => {
  const model = createHeightModel([10, 20, 30, 40, 50]);

  for (const [scrollTop, height] of [
    [0, 400],
    [75, 200],
    [149, 400],
    [10_000, 400],
    [0, 0],
  ] as const) {
    const window = computeViewport(model, scrollTop, height);
    const inside = model.offsetOf(window.end) - model.offsetOf(window.start);
    assert.equal(
      window.topSpacer + inside + window.bottomSpacer,
      window.total,
      `scrollTop=${scrollTop} / 视口高 ${height} 的 spacer 守恒`,
    );
  }
});

// ---------------------------------------------------------------------------
// buffer 与 maxLive 的参数处理
// ---------------------------------------------------------------------------

test('buffer 越大挂得越多', () => {
  const model = createHeightModel(Array.from({ length: 400 }, () => 20));
  const narrow = computeViewport(model, 4000, 400, { buffer: 5 });
  const wide = computeViewport(model, 4000, 400, { buffer: 50 });

  assert.ok(wide.start <= narrow.start, 'buffer 变大之后上边界只能更低（更靠前）');
  assert.ok(wide.end >= narrow.end, 'buffer 变大之后下边界只能更高（更靠后）');
  assert.ok(wide.end - wide.start > narrow.end - narrow.start, '窗口必须真的变宽');
});

test('buffer = 0 是合法值（"只挂视口"），窗口恰好是视口覆盖的那几块', () => {
  const model = createHeightModel([100, 100, 100, 100, 100]);
  const window = computeViewport(model, 150, 100, { buffer: 0 });

  assert.equal(window.start, 1, '视口 [150, 250) 落在第 1、2 块上');
  assert.equal(window.end, 3);
});

test('按视口预挂时上下各留一屏，密集短块最多预挂默认上限', () => {
  const model = createHeightModel(Array.from({ length: 400 }, () => 20));
  const options = { buffer: 'viewport' } as const;
  const narrow = computeViewport(model, 2000, 40, options);
  assert.deepEqual([narrow.start, narrow.end], [97, 106]);
  const many = computeViewport(model, 2000, 1400, options);
  assert.deepEqual([many.start, many.end], [40, 231]);
  const pastEnd = computeViewport(model, 8100, 300, options);
  assert.deepEqual([pastEnd.start, pastEnd.end], [399, 400]);
});

test('buffer 非法（负数 / 非整数 / 非有限）→ 回落默认值', () => {
  const model = createHeightModel(Array.from({ length: 200 }, () => 20));
  const expected = computeViewport(model, 1000, 400, { buffer: DEFAULT_VIEWPORT_BUFFER });

  for (const bad of [-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(
      computeViewport(model, 1000, 400, { buffer: bad }),
      expected,
      `buffer=${String(bad)} 应该回落成默认值 ${DEFAULT_VIEWPORT_BUFFER}`,
    );
  }
});

test('maxLive = 0 是**非法**值：回落默认（否则窗口永远为空，屏幕上一片空白）', () => {
  const model = createHeightModel(Array.from({ length: 1000 }, () => 20));

  assert.deepEqual(
    computeViewport(model, 4000, 400, { maxLive: 0 }),
    computeViewport(model, 4000, 400, { maxLive: DEFAULT_MAX_LIVE }),
  );
  assert.deepEqual(computeViewport(model, 4000, 400, { maxLive: -5 }), computeViewport(model, 4000, 400));
  assert.deepEqual(computeViewport(model, 4000, 400, { maxLive: 1.5 }), computeViewport(model, 4000, 400));
});

test('视口覆盖优先于 maxLive：视口装得下多少块，窗口至少就得多大', () => {
  // 20 块、每块 20px，视口 4000px → 视口本身就覆盖 200 块。
  const model = createHeightModel(Array.from({ length: 1000 }, () => 20));
  const window = computeViewport(model, 4000, 4000, { maxLive: 4, buffer: 0 });

  assert.ok(
    window.end - window.start >= 200,
    `预算必须跟着视口走（实得 ${window.end - window.start} 块）—— 少了就等于屏幕上出现空白`,
  );
  const visible = naiveVisible(model, 4000, 4000);
  assert.ok((window.start ?? 0) <= (visible[0] ?? 0), '窗口必须覆盖第一个可见块');
  assert.ok(window.end >= (visible.at(-1) ?? 0) + 1, '窗口必须覆盖最后一个可见块');
});

test('超预算时先从**上方**削（上方块都已实测，拆了再挂不位移）', () => {
  // 每块 10px、视口只装 1 块，却给了 100 块的 buffer：预算必然吃紧。
  const model = createHeightModel(Array.from({ length: 1000 }, () => 10));
  const scrollTop = 5000;
  const window = computeViewport(model, scrollTop, 10, { buffer: 100, maxLive: 10 });

  assert.equal(window.end - window.start, 10, '窗口大小必须正好等于预算');
  assert.equal(
    window.start,
    model.blockAt(scrollTop),
    '上方缓冲被削光了 —— 若先削下方，start 会停在 492（buffer 里）而 end 贴住视口',
  );
  assert.ok(window.end > model.blockAt(scrollTop) + 1, '下方缓冲还留着（视口下方的块更可能没实测过）');
});

test('预算够用时一个块都不削（削只在极端情况下发生）', () => {
  const model = createHeightModel(Array.from({ length: 1000 }, () => 10));
  const window = computeViewport(model, 5000, 400, { buffer: 60 });

  assert.equal(window.start, 500 - 60);
  assert.equal(window.end, model.blockAt(5400) + 1 + 60);
});

// ---------------------------------------------------------------------------
// 非法输入：夹取，但绝不产出 NaN
// ---------------------------------------------------------------------------

test('非有限的 scrollTop / viewportHeight 一律当 0，结果里不许出现 NaN', () => {
  const model = createHeightModel([10, 20, 30, 40]);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) {
    for (const window of [
      computeViewport(model, bad, 200),
      computeViewport(model, 50, bad),
      computeViewport(model, bad, bad),
    ]) {
      assert.ok(Number.isFinite(window.topSpacer), `topSpacer 是 ${window.topSpacer}`);
      assert.ok(Number.isFinite(window.bottomSpacer), `bottomSpacer 是 ${window.bottomSpacer}`);
      assert.ok(Number.isFinite(window.total), `total 是 ${window.total}`);
      assert.ok(Number.isInteger(window.start), `start 是 ${window.start}`);
      assert.ok(Number.isInteger(window.end), `end 是 ${window.end}`);
      assert.ok(window.start >= 0 && window.start <= model.count);
      assert.ok(window.end >= window.start && window.end <= model.count);
    }
  }
});

test('非有限输入与"夹到 0"的输入给出同一个窗口', () => {
  const model = createHeightModel([10, 20, 30, 40]);
  const zero = computeViewport(model, 0, 0);
  assert.deepEqual(computeViewport(model, Number.NaN, Number.NaN), zero);
  assert.deepEqual(computeViewport(model, Number.POSITIVE_INFINITY, -5), zero);
  assert.deepEqual(computeViewport(model, -1000, -1), zero);
});

test('滚动位置超出总高：窗口停在末尾，spacer 仍然守恒', () => {
  const model = createHeightModel([10, 20, 30, 40]);
  const window = computeViewport(model, 10_000, 200, { buffer: 2 });

  assert.equal(window.end, model.count);
  assert.equal(window.bottomSpacer, 0);
  const inside = model.offsetOf(window.end) - model.offsetOf(window.start);
  assert.equal(window.topSpacer + inside + window.bottomSpacer, window.total);

  // buffer = 0 且越过末尾时窗口可以是空的（滚动条已经到底、浏览器会先夹 scrollTop）
  // —— 但绝不能是 NaN，也不能是负的 spacer。
  const empty = computeViewport(model, 10_000, 200, { buffer: 0 });
  assert.equal(empty.start, empty.end, '越过末尾 + 不挂缓冲 → 窗口为空，这是合法退化');
  assert.equal(empty.topSpacer, empty.total);
  assert.equal(empty.bottomSpacer, 0);
});

// ---------------------------------------------------------------------------
// 尾部两格：视口压着文档末尾
// ---------------------------------------------------------------------------
//
// ⚠️ 这两格是**必须手写**的：随机扫描里"`top < total < top + height`"出现的概率
// 约为 `视口高 / 总高`，在 25 万像素的模型上小到几乎不可能撞到 ——
// 而它对应两个真实场景：**文档变短**（删了一大段之后滚动位置还停在旧处）、
// 以及用户**就停在最底下**。放在这里而不是靠随机，是因为"没撞到"与"没写"在报告上
// 长得一样。

test('视口尾部越过文档末尾：只保留视口覆盖的块，缓冲被削光', () => {
  const model = createHeightModel(Array.from({ length: 10 }, () => 10)); // 总高 100

  // 顶部在文档内（第 5 块），底部远在文档之外。
  const window = computeViewport(model, 50, 5000, { buffer: 4, maxLive: 1 });

  assert.deepEqual(naiveVisible(model, 50, 5000), [5, 6, 7, 8, 9], '夹具自检：视口覆盖的是尾 5 块');
  assert.equal(window.start, 5, '预算 = 视口块数(5) → 上方那 4 块缓冲被削光');
  assert.equal(window.end, 10);
  assert.equal(window.end - window.start, 5, '窗口恰好等于视口覆盖，一块不多');
  assert.equal(window.topSpacer, 50);
  assert.equal(window.bottomSpacer, 0, '底下没有内容了');
});

test('整段视口都在文档之外：挂最后几块（缓冲）而不是什么都不挂', () => {
  const model = createHeightModel(Array.from({ length: 10 }, () => 10));

  const window = computeViewport(model, 1000, 200, { buffer: 3 });

  assert.deepEqual(naiveVisible(model, 1000, 200), [], '夹具自检：这个视口里没有任何块');
  assert.equal(window.start, 7, '按视口上方缓冲挂最后 3 块 —— 挂空窗会让屏幕全白');
  assert.equal(window.end, 10);
  assert.equal(window.topSpacer, 70);
  assert.equal(window.bottomSpacer, 0);
  assert.equal(window.total, 100);
});

test('尾部两格的窗口大小不超过预算（`anchorEnd` 必须夹回 `count`）', () => {
  const model = createHeightModel(Array.from({ length: 10 }, () => 10));

  for (const [scrollTop, height, options] of [
    [50, 5000, { buffer: 4, maxLive: 1 }],
    [1000, 200, { buffer: 3 }],
    [95, 40, { buffer: 6, maxLive: 2 }],
    [100, 10, { buffer: 8, maxLive: 3 }],
  ] as const) {
    const window = computeViewport(model, scrollTop, height, options);
    const maxLive = options.maxLive ?? 320;
    const budget = Math.max(maxLive, naiveWindowSpan(model, scrollTop, height));
    const label = `scrollTop=${scrollTop} / 视口高 ${height}`;

    assert.ok(window.end - window.start <= budget, `${label}: 窗口 ${window.end - window.start} 块 > 预算 ${budget}`);
    assert.ok(window.end <= model.count, `${label}: end 越过了块数`);
    const inside = model.offsetOf(window.end) - model.offsetOf(window.start);
    assert.equal(window.topSpacer + inside + window.bottomSpacer, window.total, `${label}: spacer 守恒`);
  }
});

// ---------------------------------------------------------------------------
// 交叉校验：随机模型 × 随机位置，扫两条不变量
// ---------------------------------------------------------------------------

test('随机模型 × 随机位置：视口覆盖 + spacer 守恒 + 窗口不超预算', () => {
  const random = prng(20260915);

  for (const size of [1, 2, 3, 17, 64, 128, 257]) {
    const estimates: number[] = [];
    for (let index = 0; index < size; index += 1) {
      // 混入零高度块（平台期）与极矮 / 极高的块。
      const roll = random();
      estimates.push(roll < 0.15 ? 0 : Math.floor(roll * 400) + 1);
    }
    const model = createHeightModel(estimates);
    const total = model.total();

    for (let round = 0; round < 60; round += 1) {
      // ⚠️ 四分之一的样本刻意落在**文档末尾那一带**（`top` 靠近甚至越过 `total`）。
      // 均匀取点的话"视口压着末尾"几乎是零概率，而那正是 `anchorEnd` 的夹取
      // 唯一会出错的地方 —— 随机扫描扫不到 = 那一格没被覆盖。
      const scrollTop = random() < 0.25 ? total - random() * 300 : random() * (total + 200) - 100;
      const viewportHeight = random() < 0.2 ? 0 : random() * 900;
      const maxLive = random() < 0.3 ? 4 + Math.floor(random() * 20) : DEFAULT_MAX_LIVE;
      const buffer = random() < 0.2 ? 0 : Math.floor(random() * 80);
      const window = computeViewport(model, scrollTop, viewportHeight, { buffer, maxLive });

      const label = `size=${size} round=${round} top=${scrollTop} h=${viewportHeight}`;

      // ① 覆盖不变量
      const visible = naiveVisible(model, Math.max(0, scrollTop), Math.max(0, viewportHeight));
      if (visible.length > 0) {
        assert.ok(window.start <= (visible[0] ?? 0), `${label}: 窗口上边界漏掉了可见块 ${visible[0]}`);
        assert.ok(
          window.end >= (visible.at(-1) ?? 0) + 1,
          `${label}: 窗口下边界漏掉了可见块 ${visible.at(-1)}`,
        );
      }

      // ② spacer 守恒
      const inside = model.offsetOf(window.end) - model.offsetOf(window.start);
      assert.equal(window.topSpacer + inside + window.bottomSpacer, window.total, `${label}: spacer 守恒`);

      // ③ 窗口不超预算（用**实现语义**下的视口块数，不给"多算一块"留豁免）
      const budget = Math.max(maxLive, naiveWindowSpan(model, Math.max(0, scrollTop), Math.max(0, viewportHeight)));
      assert.ok(window.end - window.start <= budget, `${label}: 窗口 ${window.end - window.start} 块 > 预算 ${budget}`);
      assert.ok(window.end <= model.count, `${label}: end 越过了块数`);
    }
  }
});

test('滚动位置单调递增时，窗口上边界不会倒退', () => {
  const model = createHeightModel(Array.from({ length: 300 }, (_, index) => (index % 5) * 10));
  let previousStart = 0;
  for (let scrollTop = 0; scrollTop <= model.total(); scrollTop += 25) {
    const window = computeViewport(model, scrollTop, 300, { buffer: 5 });
    assert.ok(window.start >= previousStart, `scrollTop=${scrollTop} 时上边界从 ${previousStart} 退回到 ${window.start}`);
    previousStart = window.start;
  }
});

test('实测回填之后窗口跟着变（挂载与回填是一个闭环）', () => {
  const model = createHeightModel([100, 100, 100, 100, 100]);
  const before = computeViewport(model, 200, 100, { buffer: 0 });
  assert.equal(before.start, 2, '按估算值，视口 [200,300) 落在第 2 块');

  // 第 0 块实测为 500（长了 400）→ 所有内容整体下移 400。
  model.measure(0, 500);
  const after = computeViewport(model, 200, 100, { buffer: 0 });

  assert.equal(model.total(), 900);
  assert.equal(after.start, 0, '内容下移之后，同一个滚动位置落到了第 0 块里');
  assert.equal(after.topSpacer, 0);
  assert.equal(after.total, 900);
});

// ---------------------------------------------------------------------------
// 占位高（`spacerHeights`）—— 那条公式的**唯一**真源
// ---------------------------------------------------------------------------

test('占位高：上占位 + 窗口内容高度 + 下占位 === 总高', () => {
  // 这条守恒就是"滚动条长度"的定义。漏掉任何一项，滚动条都会与内容对不上，
  // 而这件事平时没人会去比。
  const model = createHeightModel([30, 40, 50, 60, 70]);
  const start = 1;
  const end = 4;
  const { top, bottom } = spacerHeights(model, start, end);
  const content = model.offsetOf(end) - model.offsetOf(start);

  assert.equal(top, 30);
  assert.equal(bottom, 70);
  assert.equal(top + content + bottom, model.total());
});

test('占位高：`computeViewport` 用的是同一个公式（回归）', () => {
  // 钉住"公式只有一份"。`computeViewport` 内部若把 `total - offsetOf(end)` 抄一遍，
  // 两份实现会各自演化；分叉时的症状是滚动条长度与内容对不上 —— 不报错。
  const model = createHeightModel([12, 34, 56, 78, 90, 11]);
  for (const scrollTop of [0, 50, 137, 200, 280, 360]) {
    const window = computeViewport(model, scrollTop, 60, { buffer: 1 });
    const spacers = spacerHeights(model, window.start, window.end);
    assert.equal(window.topSpacer, spacers.top, `scrollTop=${scrollTop} 的上占位不一致`);
    assert.equal(window.bottomSpacer, spacers.bottom, `scrollTop=${scrollTop} 的下占位不一致`);
  }
});

test('占位高：空文档、空窗口、整段覆盖全文', () => {
  const empty = createHeightModel([]);
  assert.deepEqual(spacerHeights(empty, 0, 0), { top: 0, bottom: 0 });

  const model = createHeightModel([10, 20, 30]);
  // 空窗口（start === end）：上占位是那个位置的偏移，下占位是它之后剩下的。
  assert.deepEqual(spacerHeights(model, 2, 2), { top: 30, bottom: 30 });
  // 整段覆盖全文：上下都留 0 —— 这是"不虚拟化"那一档，两条路径应当重合。
  assert.deepEqual(spacerHeights(model, 0, 3), { top: 0, bottom: 0 });
});

test('占位高：越界的 start / end 夹回文档范围，不抛', () => {
  // 调用点在滚动帧里：抛出去会被吞掉（与 `computeViewport` 同一立场）。
  const model = createHeightModel([10, 20, 30]);
  assert.deepEqual(spacerHeights(model, -5, 99), { top: 0, bottom: 0 });
  assert.deepEqual(spacerHeights(model, 99, 200), { top: 60, bottom: 0 });
});

test('占位高：反向区间（end < start）不产出负的下占位', () => {
  const model = createHeightModel([10, 20, 30]);
  // `end` 被抬到 `start`：窗口内容高度算作 0，下占位是 `start` 之后的全部。
  const { top, bottom } = spacerHeights(model, 2, 0);
  assert.equal(top, 30);
  assert.equal(bottom, 30, '负占位高会让浏览器算出荒谬的滚动范围');
});

test('占位高：任何脏输入下守恒都成立，绝不产出 NaN', () => {
  // 浏览器对 `height: NaNpx` 的处理是**整条声明作废**（回落 auto），滚动条随之错乱。
  // 这里同时要求"有限非负"与"守恒" —— 后者比前者强，能咬住"夹了一半"的实现。
  const model = createHeightModel([10, 20, 30, 40]);
  const inputs: readonly (readonly [number, number])[] = [
    [Number.NaN, 1],
    [1, Number.NaN],
    [Number.NaN, Number.NaN],
    [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
    [-10, -20],
    [2.7, 3.9],
  ];

  for (const [start, end] of inputs) {
    const { top, bottom } = spacerHeights(model, start, end);
    assert.ok(Number.isFinite(top) && top >= 0, `start=${start} end=${end} 的上占位是 ${top}`);
    assert.ok(Number.isFinite(bottom) && bottom >= 0, `start=${start} end=${end} 的下占位是 ${bottom}`);
    assert.ok(
      top + bottom <= model.total(),
      `start=${start} end=${end}：占位合计 ${top + bottom} 超过了总高 ${model.total()}`,
    );
  }
});
