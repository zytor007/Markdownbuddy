/**
 * 高度索引（树状数组）的测试。
 *
 * ## 为什么这份测试的主线是**交叉校验**而不是逐条举例
 *
 * `indexAt` 用的是二进制提升，不是"对 `prefix` 做二分"那种一眼能看懂直白的写法。
 * 而它**每个滚动帧都会跑**，写错了的症状是"跳到某一段之后内容位置开始整体偏移"
 * —— 只在特定高度组合下出现，靠手挑几个例子基本撞不到。
 *
 * 所以这里的主体是：写一份**朴素实现**（普通数组 + 线性累加，慢但一眼正确），
 * 然后在**固定种子的随机高度**上把所有操作逐项对一遍。两条独立路径产出同一个
 * 结果，比"我认为这几组数据是对的"可靠得多。
 *
 * 种子固定而不是 `Math.random()`：失败必须可复现。随机测试一旦不可复现，
 * 它下一次红的时候你手里什么都没有。
 *
 * ## 另一条主线：值域守卫**必须抛**，不许静默夹取
 *
 * `NaN` / 负数 / 越界下标都不能被悄悄变成 0 或某个默认值 —— 那会把"上游守卫被
 * 绕过"压成静默，而症状是滚动位置错乱且什么都不报（见 `fenwick.ts` 头注）。
 * 所以每一条守卫都配一条"它确实抛了"的用例：断言不抛就等于没断言。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFenwick, HeightIndexError } from './fenwick.ts';

// ---------------------------------------------------------------------------
// 朴素参考实现 —— 慢、一眼正确，只用来对账
// ---------------------------------------------------------------------------

/**
 * 朴素参考实现：普通数组 + 线性累加。
 *
 * ⚠️ 它**故意不**复用被测代码的任何东西（连 lowbit 都不出现），否则两边一起错
 * 就一起绿了。这是这个项目里"测试语料不用被测代码造"那条的同一逻辑。
 */
function naive(heights: readonly number[]) {
  const sum = (count: number): number => {
    let total = 0;
    for (let index = 0; index < count; index += 1) {
      total += heights[index] ?? 0;
    }
    return total;
  };

  return {
    prefix: sum,
    total: (): number => sum(heights.length),
    /** 最大的 i 使 `prefix(i) <= offset`。线性扫，没有任何技巧。 */
    indexAt: (offset: number): number => {
      let found = 0;
      for (let index = 0; index <= heights.length; index += 1) {
        if (sum(index) <= offset) {
          found = index;
        } else {
          break;
        }
      }
      return found;
    },
  };
}

/**
 * 固定种子的线性同余发生器。
 *
 * 不用 `Math.random()`：随机用例失败时若不可复现，红一次之后手里什么都没有。
 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** 一维浮点求和的顺序不同，末位会差一点。整数高度是精确的，只有含小数的用例需要它。 */
function closeTo(actual: number, expected: number, what: string): void {
  assert.ok(
    Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
    `${what}: 期望 ${expected}，实得 ${actual}`,
  );
}

// ---------------------------------------------------------------------------
// 构造与三项基本操作
// ---------------------------------------------------------------------------

test('空索引：size 0，一切查询都退化成 0', () => {
  const tree = createFenwick([]);
  assert.equal(tree.size, 0);
  assert.equal(tree.total(), 0);
  assert.equal(tree.prefix(0), 0);
  assert.equal(tree.indexAt(0), 0);
  assert.equal(tree.indexAt(999), 0);
});

test('单项：get / prefix / total 都对得上', () => {
  const tree = createFenwick([42]);
  assert.equal(tree.size, 1);
  assert.equal(tree.get(0), 42);
  assert.equal(tree.prefix(0), 0);
  assert.equal(tree.prefix(1), 42);
  assert.equal(tree.total(), 42);
});

test('前缀和是半开区间 [0, count)，不是闭区间', () => {
  const tree = createFenwick([10, 20, 30]);
  assert.equal(tree.prefix(0), 0, '前 0 项就是 0 —— 写成"含第 0 项"会让每一块的起点都偏一格');
  assert.equal(tree.prefix(1), 10);
  assert.equal(tree.prefix(2), 30);
  assert.equal(tree.prefix(3), 60);
  assert.equal(tree.total(), 60);
});

test('非 2 的幂的尺寸也正确（树状数组最经典的坑）', () => {
  // 3 / 5 / 6 / 9 都让"最高位那一格"覆盖不满，自底向上建树时最容易漏。
  for (const heights of [[1, 2, 3], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
    const tree = createFenwick(heights);
    const reference = naive(heights);
    assert.equal(tree.total(), reference.total(), `尺寸 ${heights.length} 的总高`);
    for (let count = 0; count <= heights.length; count += 1) {
      assert.equal(tree.prefix(count), reference.prefix(count), `尺寸 ${heights.length} 的前 ${count} 项`);
    }
  }
});

test('set 是覆盖而不是累加', () => {
  const tree = createFenwick([10, 20, 30]);
  tree.set(1, 5);
  assert.equal(tree.get(1), 5);
  assert.equal(tree.total(), 45, '覆盖 20 → 5 之后总和该减 15');
  assert.equal(tree.prefix(2), 15);

  tree.set(1, 5);
  assert.equal(tree.total(), 45, '再设一次同一个值不该翻倍 —— 那是"累加"的症状');

  tree.set(1, 0);
  assert.equal(tree.total(), 40);
  assert.equal(tree.get(1), 0);
});

test('连续多次 set 之后，索引与朴素实现一致', () => {
  const heights = [3, 0, 7, 1, 9, 2];
  const tree = createFenwick(heights);
  const reference = naive(heights);
  const changes = [
    [0, 100],
    [3, 0],
    [5, 4],
    [2, 1],
    [0, 0],
    [1, 12],
  ] as const;

  for (const [index, value] of changes) {
    heights[index] = value;
    tree.set(index, value);
    assert.equal(tree.get(index), value);
    assert.equal(tree.total(), reference.total(), `改完第 ${index} 项的总高`);
    for (let count = 0; count <= heights.length; count += 1) {
      assert.equal(
        tree.prefix(count),
        reference.prefix(count),
        `改完第 ${index} 项后前 ${count} 项`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// indexAt：视口定位
// ---------------------------------------------------------------------------

test('indexAt 的边界：负数、0、块内、块边界、末项之后', () => {
  const tree = createFenwick([10, 20, 30]);

  assert.equal(tree.indexAt(-5), 0, '负偏移夹到第 0 块');
  assert.equal(tree.indexAt(0), 0);
  assert.equal(tree.indexAt(9.9), 0, '第 0 块内部');
  assert.equal(tree.indexAt(10), 1, '恰好落在第 0 块的末尾：第 0 块已结束，下一块开始');
  assert.equal(tree.indexAt(10.5), 1);
  assert.equal(tree.indexAt(29.9), 1);
  assert.equal(tree.indexAt(30), 2);
  assert.equal(tree.indexAt(59.9), 2);
  assert.equal(tree.indexAt(60), 3, '整篇末尾 = 哨兵值 size');
  assert.equal(tree.indexAt(60.1), 3);
  assert.equal(tree.indexAt(10_000), 3);
});

test('零高度块：indexAt 落在平台期的右端', () => {
  // prefix 是 0,0,0,5 —— offset 0 时 i 取 0/1/2 都满足，定义取最大者。
  const tree = createFenwick([0, 0, 5]);
  assert.equal(tree.indexAt(0), 2, '零高度块不占位，下一块直接接上');
  assert.equal(tree.indexAt(4.9), 2);
  assert.equal(tree.indexAt(5), 3);
});

test('indexAt 随偏移量单调不减', () => {
  const tree = createFenwick([5, 0, 12, 3, 0, 8, 1, 1]);
  let previous = 0;
  for (let offset = -1; offset <= 40; offset += 0.25) {
    const index = tree.indexAt(offset);
    assert.ok(index >= previous, `offset=${offset} 时 indexAt 从 ${previous} 退回到了 ${index}`);
    previous = index;
  }
});

// ---------------------------------------------------------------------------
// 交叉校验：与朴素实现在随机数据上逐项对账
// ---------------------------------------------------------------------------

test('随机高度上与朴素实现逐项一致（prefix / total / indexAt）', () => {
  const random = prng(20260915);
  const sizes = [0, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 100, 257];

  for (const size of sizes) {
    const heights: number[] = [];
    for (let index = 0; index < size; index += 1) {
      // 刻意混入 0（零高度块）与较大的值：平台期与长块都是边界。
      const roll = random();
      heights.push(roll < 0.2 ? 0 : Math.floor(roll * 400));
    }

    const tree = createFenwick(heights);
    const reference = naive(heights);

    assert.equal(tree.size, size);
    assert.equal(tree.total(), reference.total(), `尺寸 ${size} 的总高`);

    for (let count = 0; count <= size; count += 1) {
      assert.equal(tree.prefix(count), reference.prefix(count), `尺寸 ${size} 的前 ${count} 项`);
    }

    // 偏移量扫一遍：包含块内的非整数位置、块边界、以及越界。
    const total = reference.total();
    const offsets = [0, total / 2, total, total + 1, Math.max(0, total - 0.25)];
    for (let step = 0; step < 40; step += 1) {
      offsets.push(random() * (total + 5));
    }
    for (const offset of offsets) {
      assert.equal(
        tree.indexAt(offset),
        reference.indexAt(offset),
        `尺寸 ${size}、offset=${offset} 的定位`,
      );
    }
  }
});

test('随机 set 之后仍与朴素实现一致（更新路径也要交叉校验）', () => {
  const random = prng(19700101);
  const size = 64;
  const heights: number[] = Array.from({ length: size }, () => Math.floor(random() * 100));
  const tree = createFenwick(heights.slice());
  const reference = naive(heights);

  for (let round = 0; round < 200; round += 1) {
    const index = Math.floor(random() * size);
    const value = random() < 0.25 ? 0 : Math.floor(random() * 500);
    heights[index] = value;
    tree.set(index, value);

    assert.equal(tree.total(), reference.total(), `第 ${round} 轮的总高`);
    // 全量前缀和逐项对账太慢，抽几处就够 —— 但**必须包含被改的那一项的边界**。
    for (const count of [0, index, index + 1, size]) {
      assert.equal(tree.prefix(count), reference.prefix(count), `第 ${round} 轮的前 ${count} 项`);
    }
  }

  // 最后整篇扫一遍，确认 200 轮更新没有攒下漂移。
  for (let count = 0; count <= size; count += 1) {
    assert.equal(tree.prefix(count), reference.prefix(count), `收尾前 ${count} 项`);
  }
});

test('含小数的高度也一致（对账用容差，因为求和顺序不同）', () => {
  const heights = [1.5, 0.25, 33.75, 0, 2.125, 10.5];
  const tree = createFenwick(heights);
  const reference = naive(heights);

  closeTo(tree.total(), reference.total(), '总高');
  for (let count = 0; count <= heights.length; count += 1) {
    closeTo(tree.prefix(count), reference.prefix(count), `前 ${count} 项`);
  }
});

test('O(n) 建树与逐项 set 等价', () => {
  const heights = [7, 0, 3, 11, 2, 5, 8, 1];
  const built = createFenwick(heights);

  const incremental = createFenwick(heights.map(() => 0));
  heights.forEach((height, index) => incremental.set(index, height));

  assert.equal(built.total(), incremental.total());
  for (let count = 0; count <= heights.length; count += 1) {
    assert.equal(built.prefix(count), incremental.prefix(count), `前 ${count} 项`);
  }
  for (let offset = 0; offset <= built.total(); offset += 0.5) {
    assert.equal(built.indexAt(offset), incremental.indexAt(offset), `offset=${offset} 的定位`);
  }
});

test('较大的规模上 indexAt 与线性扫描一致', () => {
  const size = 5000;
  const heights = Array.from({ length: size }, (_, index) => (index % 7 === 0 ? 0 : 3));
  const tree = createFenwick(heights);
  const reference = naive(heights);

  assert.equal(tree.total(), reference.total());
  for (let step = 0; step <= 200; step += 1) {
    const offset = (reference.total() / 200) * step;
    assert.equal(tree.indexAt(offset), reference.indexAt(offset), `offset=${offset} 的定位`);
  }
});

// ---------------------------------------------------------------------------
// 值域守卫：必须抛，不许静默夹取
// ---------------------------------------------------------------------------

test('构造时拒收 NaN / Infinity / 负数，并点名是第几项', () => {
  for (const [heights, bad] of [
    [[1, Number.NaN], 'NaN'],
    [[1, Number.POSITIVE_INFINITY], 'Infinity'],
    [[Number.NEGATIVE_INFINITY], '-Infinity'],
    [[1, -1], '负数'],
  ] as const) {
    assert.throws(
      () => createFenwick(heights),
      (error: unknown) => {
        assert.ok(error instanceof HeightIndexError, `${bad} 应该抛 HeightIndexError`);
        return true;
      },
      `${bad} 不该被静默夹成 0`,
    );
  }
});

test('set 拒收非法值与非法下标', () => {
  const tree = createFenwick([1, 2, 3]);
  assert.throws(() => tree.set(0, Number.NaN), HeightIndexError);
  assert.throws(() => tree.set(0, -1), HeightIndexError);
  assert.throws(() => tree.set(-1, 5), HeightIndexError);
  assert.throws(() => tree.set(3, 5), HeightIndexError, '越上界');
  assert.throws(() => tree.set(1.5, 5), HeightIndexError, '非整数下标');

  // 抛完之后树本身必须还是好的 —— 守卫不能把数据结构改坏一半。
  assert.equal(tree.total(), 6);
});

test('get / prefix 拒收越界范围', () => {
  const tree = createFenwick([1, 2, 3]);
  assert.throws(() => tree.get(-1), HeightIndexError);
  assert.throws(() => tree.get(3), HeightIndexError);
  assert.throws(() => tree.prefix(-1), HeightIndexError);
  assert.throws(() => tree.prefix(4), HeightIndexError);
  assert.throws(() => tree.prefix(1.5), HeightIndexError);
});

test('indexAt 拒收非有限偏移量', () => {
  const tree = createFenwick([1, 2, 3]);
  assert.throws(() => tree.indexAt(Number.NaN), HeightIndexError);
  assert.throws(() => tree.indexAt(Number.POSITIVE_INFINITY), HeightIndexError);
});
