/**
 * 高度模型（估算 / 实测双轨）的测试。
 *
 * ## 两条主线
 *
 * **1. "估算值永不被覆盖"必须是一条断言，不是一句注释。**
 * 它的失败模式很安静：某天有人图省事把回填写成"直接覆盖数组"，于是
 * （a）宽度变化后 `forgetAll` 无处可退（估算值没了）、
 * （b）"估算偏高几倍"这个结论再也算不出来，而这正是改估算公式的唯一依据。
 * 两者都不会立刻炸。所以 `estimate()` 在回填之后必须仍然返回**原值**。
 *
 * **2. 回填的守卫必须是"全有或全无"。**
 * `measure(i, NaN)` 该抛（`fenwick.set` 负责），但**抛完之后模型不能被改坏一半**
 * ——实测标记、实测值、`measuredCount`、索引，四者要么一起变要么都不变。
 * 这条靠的是 `heights.ts` 里"先调 `set`（它在改自身之前先校验）、再写实测标记"的顺序。把顺序写反了不会有任何报错，只会在很久以后表现为
 * "这一块有时算实测、有时算估算"。所以下面有一条专门的用例。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HeightIndexError } from './fenwick.ts';
import { createHeightModel } from './heights.ts';

// ---------------------------------------------------------------------------
// 朴素参考实现 —— 普通数组 + 线性扫描，只用来对账
// ---------------------------------------------------------------------------

/**
 * 朴素参考实现。
 *
 * ⚠️ 它**不复用被测代码的任何结构**（没有树状数组、没有 `Float64Array`、
 * 没有 `measuredFlags` 的双数组编码 —— 这里就是 `undefined` 表示"没量过"），
 * 否则"两边一起错"就一起绿了。
 */
function naiveModel(estimates: readonly number[]) {
  /** `undefined` = 没量过。故意用最笨的表示法。 */
  const measured: (number | undefined)[] = estimates.map(() => undefined);

  const layoutAt = (index: number): number => measured[index] ?? estimates[index] ?? 0;

  const offsetOf = (index: number): number => {
    let sum = 0;
    for (let step = 0; step < index; step += 1) {
      sum += layoutAt(step);
    }
    return sum;
  };

  return {
    measured,
    layoutAt,
    offsetOf,
    total: (): number => offsetOf(estimates.length),
    /** 最大的 i 使 `offsetOf(i) <= offset`（零高度平台期取右端，与树状数组定义一致）。 */
    blockAt: (offset: number): number => {
      let found = 0;
      for (let index = 0; index <= estimates.length; index += 1) {
        if (offsetOf(index) <= offset) {
          found = index;
        } else {
          break;
        }
      }
      return found;
    },
  };
}

/** 固定种子的线性同余发生器（失败必须可复现）。 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

// ---------------------------------------------------------------------------
// 初始状态
// ---------------------------------------------------------------------------

test('未测量时，布局高度就是估算值', () => {
  const model = createHeightModel([10, 20, 30]);

  assert.equal(model.count, 3);
  for (const [index, estimate] of [10, 20, 30].entries()) {
    assert.equal(model.height(index), estimate);
    assert.equal(model.estimate(index), estimate);
    assert.equal(model.isMeasured(index), false);
  }
  assert.equal(model.measuredCount(), 0);
  assert.equal(model.total(), 60);
  assert.equal(model.offsetOf(0), 0);
  assert.equal(model.offsetOf(1), 10);
  assert.equal(model.offsetOf(3), 60);
});

test('空文档：count 0，一切退化', () => {
  const model = createHeightModel([]);
  assert.equal(model.count, 0);
  assert.equal(model.measuredCount(), 0);
  assert.equal(model.total(), 0);
  assert.equal(model.offsetOf(0), 0);
  assert.equal(model.blockAt(0), 0, '空文档没有块，任何偏移都落在"第 0 块"这个哨兵上');
  assert.equal(model.blockAt(999), 0);
});

// ---------------------------------------------------------------------------
// 双轨：实测不覆盖估算
// ---------------------------------------------------------------------------

test('回填之后估算值必须还在（这条守的是"宽度变化后有路可退"）', () => {
  const model = createHeightModel([10, 20, 30]);

  model.measure(1, 55);
  assert.equal(model.height(1), 55, '参与布局的应该是实测值');
  assert.equal(model.estimate(1), 20, '估算值被覆盖了 —— 宽度变化之后就没有退路了');
  assert.equal(model.isMeasured(1), true);
  assert.equal(model.measuredCount(), 1);
  assert.equal(model.total(), 10 + 55 + 30);
  assert.equal(model.offsetOf(2), 65);
});

test('实测值恰好等于估算值时，仍然算"已测量"（不能靠比较两个值来推断）', () => {
  const model = createHeightModel([10, 20, 30]);

  model.measure(1, 20);
  assert.equal(model.isMeasured(1), true, '实测等于估算也是一次真实的测量');
  assert.equal(model.measuredCount(), 1);
});

test('测量过的块可以再量，取最后一次的值', () => {
  const model = createHeightModel([10, 20, 30]);
  assert.equal(model.measure(0, 4), true);
  assert.equal(model.measure(0, 7), true);
  assert.equal(model.height(0), 7);
  assert.equal(model.measuredCount(), 1, '同一块量多次不该把计数加上去');
  assert.equal(model.total(), 7 + 20 + 30);
});

// ---------------------------------------------------------------------------
// measure() 的返回值 = "布局高度是否变了"
// ---------------------------------------------------------------------------

test('measure 首次且实测 ≠ 估算 → true；首次且相等 → false', () => {
  const model = createHeightModel([10, 20, 30]);
  assert.equal(model.measure(0, 12), true, '布局高度 10 → 12，变了');
  assert.equal(model.measure(1, 20), false, '首次测量、恰好等于估算 → 屏幕上没有东西移动，是 false 不是优化');
  assert.equal(model.measure(2, 5), true);
});

test('measure 重复量同一个值 → false；量一个新值 → true', () => {
  const model = createHeightModel([10, 20, 30]);
  model.measure(0, 12);

  assert.equal(model.measure(0, 12), false, '值没变，不需要补偿');
  assert.equal(model.measure(0, 12.5), true);
  assert.equal(model.measure(0, 12.5), false);
});

// ---------------------------------------------------------------------------
// forget / forgetAll / reset
// ---------------------------------------------------------------------------

test('forget 回落到估算值，并把计数减回去', () => {
  const model = createHeightModel([10, 20, 30]);
  model.measure(1, 55);
  assert.equal(model.measuredCount(), 1);

  model.forget(1);
  assert.equal(model.isMeasured(1), false);
  assert.equal(model.height(1), 20, 'forget 之后该回到估算值');
  assert.equal(model.estimate(1), 20);
  assert.equal(model.measuredCount(), 0);
  assert.equal(model.total(), 60, '索引也要跟着回滚，不能只改标记');
});

test('forget 一块没量过的块是 no-op（不能把计数减成负数）', () => {
  const model = createHeightModel([10, 20, 30]);
  model.forget(0);
  model.forget(0);
  assert.equal(model.measuredCount(), 0);
  assert.equal(model.total(), 60);
  assert.equal(model.height(0), 10);
});

test('forgetAll 丢掉全部实测，估算值留下来', () => {
  const model = createHeightModel([10, 20, 30]);
  model.measure(0, 1);
  model.measure(2, 999);
  assert.equal(model.measuredCount(), 2);

  model.forgetAll();
  assert.equal(model.measuredCount(), 0);
  assert.equal(model.total(), 60);
  for (const [index, estimate] of [10, 20, 30].entries()) {
    assert.equal(model.isMeasured(index), false);
    assert.equal(model.height(index), estimate, 'forgetAll 之后每一块都该回落到估算值');
  }

  // 清完之后还能继续用。
  assert.equal(model.measure(1, 33), true);
  assert.equal(model.total(), 10 + 33 + 30);
});

test('reset 换一套估算值：长度、实测标记、索引一起换', () => {
  const model = createHeightModel([10, 20, 30]);
  model.measure(0, 111);
  model.measure(2, 222);
  assert.equal(model.measuredCount(), 2);

  model.reset([5, 6]);
  assert.equal(model.count, 2);
  assert.equal(model.measuredCount(), 0, 'reset 必须丢掉全部实测值');
  assert.equal(model.total(), 11);
  assert.equal(model.height(0), 5, '旧的实测值 111 不能串到新的一套块上');
  assert.equal(model.height(1), 6);
  assert.equal(model.isMeasured(0), false);
  assert.equal(model.blockAt(5), 1);
  assert.equal(model.blockAt(11), 2);
});

// ---------------------------------------------------------------------------
// 守卫：抛完之后模型必须是干净的
// ---------------------------------------------------------------------------

test('measure 拒收 NaN / 负数 / Infinity（由索引的守卫负责）', () => {
  const model = createHeightModel([10, 20, 30]);
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => model.measure(1, bad),
      (error: unknown) => {
        assert.ok(error instanceof HeightIndexError, `${String(bad)} 应该抛 HeightIndexError`);
        return true;
      },
      `${String(bad)} 不该被静默夹成 0`,
    );
  }
});

test('回填被拒时，模型**一个字段都不能动**（半更新比不更新更坏）', () => {
  const model = createHeightModel([10, 20, 30]);

  // 情形一：这一块还没量过 —— 拒收之后不能留下"已测量"的标记。
  assert.throws(() => model.measure(1, Number.NaN), HeightIndexError);
  assert.equal(model.isMeasured(1), false, '守卫抛了，实测标记却被设上了 —— 顺序写反的症状');
  assert.equal(model.measuredCount(), 0, '计数被加上了 —— 顺序写反的症状');
  assert.equal(model.total(), 60, '索引被改坏了 —— 校验没有发生在改动之前');

  // 情形二：这一块已经量过 —— 拒收之后必须留着上一次的好值。
  model.measure(1, 55);
  assert.throws(() => model.measure(1, -3), HeightIndexError);
  assert.equal(model.isMeasured(1), true);
  assert.equal(model.measuredCount(), 1);
  assert.equal(model.height(1), 55, '半个新值(0)盖掉了旧值 —— 顺序写反的症状');
  assert.equal(model.total(), 10 + 55 + 30);
});

test('块下标越界一律抛 RangeError', () => {
  const model = createHeightModel([10, 20, 30]);
  for (const at of [-1, 3, 1.5, Number.NaN]) {
    assert.throws(() => model.height(at), RangeError, `height(${String(at)})`);
    assert.throws(() => model.estimate(at), RangeError, `estimate(${String(at)})`);
    assert.throws(() => model.isMeasured(at), RangeError, `isMeasured(${String(at)})`);
    assert.throws(() => model.measure(at, 10), RangeError, `measure(${String(at)})`);
    assert.throws(() => model.forget(at), RangeError, `forget(${String(at)})`);
  }
});

// ---------------------------------------------------------------------------
// 交叉校验：与朴素实现在随机序列上逐项对账
// ---------------------------------------------------------------------------

test('随机 measure / forget 序列之后，与朴素实现逐项一致', () => {
  const random = prng(20260915);
  const size = 24;
  const estimates = Array.from({ length: size }, () => Math.floor(random() * 200));

  const model = createHeightModel(estimates);
  const reference = naiveModel(estimates);

  for (let round = 0; round < 300; round += 1) {
    const index = Math.floor(random() * size);

    if (random() < 0.25) {
      model.forget(index);
      reference.measured[index] = undefined;
    } else {
      // 混入 0（零高度块）：平台期是最容易把 indexAt 写错的地方。
      const height = random() < 0.2 ? 0 : Math.floor(random() * 500);
      const previousLayout = reference.layoutAt(index);
      const changed = model.measure(index, height);
      reference.measured[index] = height;

      assert.equal(
        changed,
        height !== previousLayout,
        `第 ${round} 轮：measure(${index}, ${height}) 的返回值该等于"布局高度变没变"`,
      );
    }

    assert.equal(model.height(index), reference.layoutAt(index), `第 ${round} 轮的布局高度`);
    assert.equal(model.estimate(index), estimates[index], `第 ${round} 轮的估算值不该变`);
    assert.equal(
      model.isMeasured(index),
      reference.measured[index] !== undefined,
      `第 ${round} 轮的测量标记`,
    );
  }

  // 收尾整篇扫一遍，确认 300 轮操作没攒下漂移。
  assert.equal(model.total(), reference.total(), '总高');
  assert.equal(model.measuredCount(), reference.measured.filter((value) => value !== undefined).length);
  for (let index = 0; index <= size; index += 1) {
    assert.equal(model.offsetOf(index), reference.offsetOf(index), `前 ${index} 块的偏移`);
  }
  for (let step = 0; step <= 100; step += 1) {
    const offset = (reference.total() / 100) * step;
    assert.equal(model.blockAt(offset), reference.blockAt(offset), `offset=${offset} 的定位`);
  }
});

test('forget 之后再量、量了再 forget，索引值始终跟着走', () => {
  const model = createHeightModel([8, 8, 8]);
  const reference = naiveModel([8, 8, 8]);

  for (let round = 0; round < 12; round += 1) {
    const index = round % 3;
    if (round % 2 === 0) {
      model.measure(index, 100 + round);
      reference.measured[index] = 100 + round;
    } else {
      model.forget(index);
      reference.measured[index] = undefined;
    }
    assert.equal(model.total(), reference.total(), `第 ${round} 轮的总高`);
    for (let count = 0; count <= 3; count += 1) {
      assert.equal(model.offsetOf(count), reference.offsetOf(count), `第 ${round} 轮前 ${count} 块`);
    }
  }
});

test('invalid replacement preserves the entire active height model', () => {
  const model = createHeightModel([10, 20, 30]);
  model.measure(1, 24);
  assert.equal(model.total(), 64);
  assert.throws(() => model.reset([1, -1]), HeightIndexError);
  assert.equal(model.count, 3);
  assert.equal(model.estimate(1), 20);
  assert.equal(model.height(1), 24);
  assert.equal(model.measuredCount(), 1);
  assert.equal(model.blockAt(33), 1);
  assert.equal(model.total(), 64);
  model.forgetAll();
  assert.equal(model.total(), 60);
  assert.equal(model.height(1), 20);
  assert.equal(model.measure(1, 20), false);
  assert.equal(model.isMeasured(1), true);
});

test('layout and total track fractional updates across a non-power-of-two tree', () => {
  const values = Array.from({ length: 60_000 }, (_, i) => 1 + (i % 13));
  const model = createHeightModel(values);
  const initial = model.total();
  for (let i = 0; i < values.length; i += 97) {
    model.measure(i, i / 101);
    assert.equal(model.height(i), i / 101);
    assert.equal(model.total(), model.offsetOf(model.count));
  }
  model.forgetAll();
  assert.equal(model.total(), initial);
  assert.equal(model.measuredCount(), 0);
});
