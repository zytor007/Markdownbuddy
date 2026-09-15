/**
 * 滚动补偿的测试 —— "回填之后滚动位置不跳"这条验收的落点。
 *
 * ## 这份测试最要紧的一件事：把"顺序"变成可判定的
 *
 * `applyMeasurement` 里 `previousLayout` 必须在 `measure()` **之前**读到。写反了
 * **不会有任何报错**：补偿量会基于新高度算成 `newHeight - newHeight = 0`，于是
 * 抖动照旧发生，而"补偿量不该乱来"这类断言**全部照过**（它的确什么都没做错，
 * 它做的是"什么都没做"）。这就是典型的静默故障。
 *
 * 所以这里有一条**判别性**用例（`顺序反了会被抓出来`）：构造成"旧高度 ≠ 新高度、
 * 且块整体在锚点上方"，那么正确实现给出 `delta = 新 - 旧 ≠ 0`，而顺序写反的实现
 * 给出 `delta = 0`。两个实现的结果**不相等** —— 用例才有牙。
 * （反例：如果只断言"scrollTop 变了没"，两种实现都能凑出非零，那就是假绿。）
 *
 * ## 第二条主线："用旧高度判断在不在锚点上方"
 *
 * 判据是 `start + 旧高度 <= 锚点`。用新高度会有**两个方向**的错：
 * 块长高时（旧 100 → 新 500）会漏补；块变矮时（旧 500 → 新 100）会凭空补一下
 * 本来不该补的。两条都各有一个用例，且两条的期望值都能把"用新高度"的实现排除掉。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  anchorScrollTop,
  applyMeasurement,
  readAnchor,
  resizeCompensation,
} from './compensate.ts';
import { createHeightModel } from './heights.ts';

/** 固定种子的线性同余发生器（失败必须可复现）。 */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

// ---------------------------------------------------------------------------
// resizeCompensation：三种相对位置
// ---------------------------------------------------------------------------

test('块整体在锚点上方 → 补 delta', () => {
  // 第 0 块占 [0, 100)，锚点在 150（已经滚过这一块了）。
  assert.equal(resizeCompensation(0, 100, 130, 150), 30);
  assert.equal(resizeCompensation(0, 100, 40, 150), -60);
});

test('块就是锚点所在的那一块 → 不补（用户正在读的那一行不该动）', () => {
  // 第 1 块占 [100, 200)，锚点 150 落在它内部。
  assert.equal(resizeCompensation(100, 100, 300, 150), 0, '块顶没动，补一下等于把用户读的那一行往上拽');
  assert.equal(resizeCompensation(100, 100, 20, 150), 0);
  assert.equal(resizeCompensation(100, 100, 300, 100), 0, '锚点恰好等于块顶：块还没被滚过');
});

test('块整体在锚点下方 → 不补（视口里什么都没移动）', () => {
  assert.equal(resizeCompensation(200, 100, 999, 150), 0);
  assert.equal(resizeCompensation(150, 100, 999, 150), 0, '块顶恰好等于锚点：它还在下面');
});

test('判据是"块**曾经**整体在锚点上方" —— 边界取闭区间', () => {
  // 第 0 块占 [0, 100)，锚点恰好 100：这一块已经整个滚过去了，要补。
  assert.equal(resizeCompensation(0, 100, 150, 100), 50);
  assert.equal(resizeCompensation(0, 100, 50, 100), -50);
});

test('用旧高度判断，不是新高度（块长高的一侧）', () => {
  const startOffset = 0;
  const oldHeight = 100;
  const newHeight = 500;
  const anchor = 200;

  // 旧高度：0 + 100 <= 200 → 这块曾经整个在锚点上方，要补 400。
  // 若误用新高度：0 + 500 <= 200 不成立 → 会漏补，delta 变成 0。
  assert.equal(
    resizeCompensation(startOffset, oldHeight, newHeight, anchor),
    400,
    '块长高之后"它曾经在锚点上方"这个判断会失效 —— 所以必须用旧高度问',
  );
});

test('用旧高度判断，不是新高度（块变矮的一侧）', () => {
  const startOffset = 0;
  const oldHeight = 500;
  const newHeight = 100;
  const anchor = 200;

  // 旧高度：0 + 500 <= 200 不成立 → 这块没有整个在锚点上方（锚点还在它内部），不补。
  // 若误用新高度：0 + 100 <= 200 成立 → 会凭空补一下，把内容往上推 400。
  assert.equal(
    resizeCompensation(startOffset, oldHeight, newHeight, anchor),
    0,
    '块变矮之后"它曾经整个在锚点上方"不成立 —— 用新高度会凭空造出一次跳动',
  );
});

test('非有限输入 → 0（这段代码跑在 ResizeObserver 回调里，抛出去会被吞掉）', () => {
  assert.equal(resizeCompensation(Number.NaN, 100, 200, 150), 0);
  assert.equal(resizeCompensation(0, Number.NaN, 200, 150), 0);
  assert.equal(resizeCompensation(0, 100, Number.NaN, 150), 0);
  assert.equal(resizeCompensation(0, 100, 200, Number.NaN), 0);
  assert.equal(resizeCompensation(0, 100, 200, Number.POSITIVE_INFINITY), 0);
  assert.equal(resizeCompensation(Number.NEGATIVE_INFINITY, 100, 200, 150), 0);
  assert.equal(resizeCompensation(0, Number.POSITIVE_INFINITY, 200, 150), 0);
});

test('负高度按 0 读（夹取，不是抛）', () => {
  // before 被夹成 0：0 + 0 <= 0 成立 → 补 (after - 0)。
  assert.equal(resizeCompensation(0, -5, 8, 0), 8);
  // after 被夹成 0：补 (0 - 100) = -100。
  assert.equal(resizeCompensation(0, 100, -30, 150), -100);
  // 负的 startOffset 被夹成 0（否则它会把"在锚点上方"判成真）。
  assert.equal(resizeCompensation(-1000, 10, 20, 0), 0, 'start 被夹成 0 之后 0+10 <= 0 不成立');
});

test('非有限的锚点不补偿 —— 即使"在锚点上方"恰好成立（0 高度块的那一格）', () => {
  // 这一格是**唯一**能让"非有限 scrollTop 守卫"承重的输入：`before` 为 0 时
  // `start + before <= anchor` 退化成 `0 <= safeOffset(NaN) = 0` → 成立，
  // 于是没有守卫的话会算出 `delta = 50`：一个 NaN 位置配一个 50px 的补偿量。
  assert.equal(
    resizeCompensation(0, 0, 50, Number.NaN),
    0,
    '锚点没有意义时不该给出补偿量（给出来的是一个和 NaN 位置自相矛盾的 delta）',
  );
  // 同一格用普通锚点做对照：补偿**该**生效（说明上面那条不是恒等式）。
  assert.equal(resizeCompensation(0, 0, 50, 0), 50);
});

// ---------------------------------------------------------------------------
// applyMeasurement：顺序是载荷性的
// ---------------------------------------------------------------------------

test('回填 + 补偿：块在锚点上方时滚动位置要被补回来', () => {
  const model = createHeightModel([100, 50, 50]);
  const outcome = applyMeasurement(model, 0, 40, 100);

  assert.equal(outcome.changed, true);
  assert.equal(outcome.delta, -60, '第 0 块从 100 缩到 40，它下面的内容整体上移 60');
  assert.equal(outcome.scrollTop, 40);
  assert.equal(model.height(0), 40, '回填本身也要真的落进模型');
});

test('顺序反了会被抓出来（previousLayout 必须在 measure 之前读）', () => {
  const model = createHeightModel([100, 50, 50]);
  const outcome = applyMeasurement(model, 0, 40, 100);

  // 正确顺序：previousLayout = 100（旧布局高度）→ delta = 40 - 100 = -60。
  // 写反的顺序：previousLayout = 40（已经被回填过了）→ delta = 40 - 40 = 0，
  //   而这个"什么都没做"的实现**照样**返回 changed: true、照样没有报错。
  assert.notEqual(
    outcome.delta,
    0,
    'delta 为 0 说明 previousLayout 是在 measure 之后读的 —— 补偿静默失效，抖动照旧',
  );
  assert.equal(outcome.scrollTop - 100, outcome.delta, 'scrollTop 的增量必须恰好等于 delta');
});

test('首次实测恰好等于估算 → changed false，什么都不做', () => {
  const model = createHeightModel([100, 50, 50]);
  const outcome = applyMeasurement(model, 0, 100, 100);

  assert.equal(outcome.changed, false);
  assert.equal(outcome.delta, 0);
  assert.equal(outcome.scrollTop, 100, '布局没变就不该动滚动位置');
  assert.equal(model.isMeasured(0), true, '没变化也得记住"量过了"');
});

test('锚点所在块自己长高 → changed true 但 delta 0', () => {
  const model = createHeightModel([100, 100, 100]);
  const outcome = applyMeasurement(model, 1, 300, 150);

  assert.equal(outcome.changed, true);
  assert.equal(outcome.delta, 0);
  assert.equal(outcome.scrollTop, 150, '块顶没动，滚动位置也就不该动');
});

test('锚点下方的块回填 → delta 0', () => {
  const model = createHeightModel([100, 100, 100]);
  const outcome = applyMeasurement(model, 2, 5, 150);

  assert.equal(outcome.changed, true);
  assert.equal(outcome.delta, 0);
  assert.equal(outcome.scrollTop, 150);
});

test('scrollTop 非有限 → 不补偿，并原样把输入还回来（不谎称修好了）', () => {
  const model = createHeightModel([100, 50, 50]);
  const outcome = applyMeasurement(model, 0, 40, Number.NaN);

  assert.equal(outcome.changed, true, '回填本身照做 —— 布局是真的变了');
  assert.equal(outcome.delta, 0, '"不补偿"就是 delta 为 0；给个非零 delta 配上 NaN 位置是自相矛盾的');
  assert.ok(Number.isNaN(outcome.scrollTop), '输入是 NaN 就该原样返回 NaN，而不是悄悄变成 0');
});

test('零高度块上方的回填：锚点非法时也不会算出非零 delta', () => {
  // 第 0 块估算 0 高度 → `start + 旧高度 = 0`，于是"在锚点上方"对任何锚点都成立。
  // 这正是"delta 非零 + scrollTop 是 NaN"能够同时出现的那一格 ——
  // 没有非有限守卫的话，调用方会拿到一个 NaN 位置配一个 50px 的补偿量。
  const model = createHeightModel([0, 50, 50]);
  const outcome = applyMeasurement(model, 0, 50, Number.NaN);

  assert.equal(outcome.delta, 0);
  assert.ok(Number.isNaN(outcome.scrollTop));
});

test('同一块重复回填同一个值 → 第二次什么都不做', () => {
  const model = createHeightModel([100, 50, 50]);
  const first = applyMeasurement(model, 0, 40, 100);
  assert.equal(first.delta, -60);

  const second = applyMeasurement(model, 0, 40, first.scrollTop);
  assert.equal(second.changed, false);
  assert.equal(second.delta, 0);
  assert.equal(second.scrollTop, first.scrollTop, '量到同一个值不该让页面再动一次');
});

// ---------------------------------------------------------------------------
// readAnchor / anchorScrollTop：整篇重排后不跳
// ---------------------------------------------------------------------------

test('锚点往返：读出来再摆回去，位置不变', () => {
  const model = createHeightModel([100, 100, 100, 100]);
  for (const scrollTop of [0, 1, 99, 100, 150, 299, 300, 399]) {
    const anchor = readAnchor(model, scrollTop);
    assert.equal(anchorScrollTop(model, anchor), scrollTop, `scrollTop=${scrollTop} 的往返`);
  }
});

test('整篇重排之后，锚点块与块内偏移都保住（这才是"不跳"）', () => {
  const model = createHeightModel([100, 100, 100, 100]);
  const before = readAnchor(model, 210);
  assert.equal(before.block, 2);
  assert.equal(before.offsetInBlock, 10);

  // 宽度变化 → 所有段落重排 → 每一块的高度都变了。
  model.reset([50, 50, 50, 50]);
  const restored = anchorScrollTop(model, before);

  assert.equal(restored, 110, '第 2 块的顶边挪到了 100，块内偏移还是 10');
  assert.notEqual(restored, 210, '绝对位置必须变了 —— 否则这条用例只是在检查"原样返回"');
  assert.equal(model.blockAt(restored), 2, '重排后用户停在同一块上');
  assert.equal(restored - model.offsetOf(2), 10, '块内偏移保住了');
});

test('scrollTop 超过总高 → 锚点夹到最后一块，不返回 count', () => {
  const model = createHeightModel([100, 100, 100]);
  const anchor = readAnchor(model, 10_000);

  assert.equal(anchor.block, 2, 'count 是哨兵、不是一块；夹到最后一块才摆得回去');
  assert.ok(anchor.offsetInBlock <= model.height(2));
  assert.ok(anchorScrollTop(model, anchor) <= model.total());
});

test('空文档：锚点是 (0, 0)，摆回去是 0', () => {
  const model = createHeightModel([]);
  assert.deepEqual(readAnchor(model, 123), { block: 0, offsetInBlock: 0 });
  assert.equal(anchorScrollTop(model, { block: 5, offsetInBlock: 99 }), 0);
});

test('非法 scrollTop / 越界锚点都夹取，不抛', () => {
  const model = createHeightModel([10, 20, 30]);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -50]) {
    assert.deepEqual(readAnchor(model, bad), { block: 0, offsetInBlock: 0 }, `scrollTop=${String(bad)}`);
  }

  // 锚点块下标非整数 / 越界，块内偏移过大或为负 —— 都夹。
  assert.equal(anchorScrollTop(model, { block: 1.7, offsetInBlock: 999 }), 30);
  assert.equal(anchorScrollTop(model, { block: -3, offsetInBlock: 5 }), 5);
  assert.equal(anchorScrollTop(model, { block: 99, offsetInBlock: 5 }), 35, '块下标越界夹到最后一块(顶边 30)再加 5');
  assert.equal(anchorScrollTop(model, { block: 1, offsetInBlock: -5 }), 10);
  assert.equal(
    anchorScrollTop(model, { block: 1, offsetInBlock: Number.NaN }),
    10,
    '块内偏移是 NaN 就当 0，不能算出 NaN 的滚动位置',
  );
});

// ---------------------------------------------------------------------------
// 交叉校验：与朴素实现（线性扫描）在随机序列上逐项对账
// ---------------------------------------------------------------------------

/**
 * 朴素参考实现：普通数组 + 线性扫描，**不做增量**。
 *
 * ⚠️ 诚实说明它的价值边界：`applyMeasurement` 的逻辑本身很短，所以这份参考实现
 * 与它在推理上是同构的 —— 它能守住的是**几何**（`offsetOf` 是否线性累加得出）
 * 与**长序列里的状态一致性**（有没有哪一步留下半更新的洞），守不住"我对补偿
 * 规则的理解本身错了"。规则本身由上面那几条判别性用例守着。
 */
function naiveState(estimates: readonly number[]) {
  const measured: (number | undefined)[] = estimates.map(() => undefined);
  const layoutAt = (index: number): number => measured[index] ?? estimates[index] ?? 0;
  const offsetOf = (index: number): number => {
    let sum = 0;
    for (let step = 0; step < index; step += 1) {
      sum += layoutAt(step);
    }
    return sum;
  };
  return { measured, layoutAt, offsetOf };
}

function naiveApply(
  state: ReturnType<typeof naiveState>,
  index: number,
  height: number,
  scrollTop: number,
): { scrollTop: number; changed: boolean; delta: number } {
  const startOffset = state.offsetOf(index);
  const previousLayout = state.layoutAt(index);
  const changed = height !== previousLayout;

  // 无论变没变都要记住"量过了" —— 与实现一致。
  state.measured[index] = height;

  if (!changed) {
    return { scrollTop, changed: false, delta: 0 };
  }
  const delta = startOffset + previousLayout <= scrollTop ? height - previousLayout : 0;
  if (delta === 0) {
    return { scrollTop, changed: true, delta: 0 };
  }
  return { scrollTop: scrollTop + delta, changed: true, delta };
}

test('随机回填序列：与朴素实现在每一步的 delta / scrollTop 上都一致', () => {
  const random = prng(20260915);
  const size = 12;
  const estimates = Array.from({ length: size }, () => Math.floor(random() * 120) + 1);

  const model = createHeightModel(estimates);
  const reference = naiveState(estimates);

  let scrollTop = 0;
  for (let round = 0; round < 400; round += 1) {
    const index = Math.floor(random() * size);
    const height = random() < 0.15 ? 0 : Math.floor(random() * 300) + 1;

    const expected = naiveApply(reference, index, height, scrollTop);
    const actual = applyMeasurement(model, index, height, scrollTop);

    assert.equal(actual.changed, expected.changed, `第 ${round} 轮的 changed`);
    assert.equal(actual.delta, expected.delta, `第 ${round} 轮的 delta`);
    assert.equal(actual.scrollTop, expected.scrollTop, `第 ${round} 轮的 scrollTop`);

    scrollTop = actual.scrollTop;

    // 不依赖参考实现的独立不变量：总高 = 各块布局高度之和。
    let sum = 0;
    for (let step = 0; step < size; step += 1) {
      sum += model.height(step);
    }
    assert.equal(model.total(), sum, `第 ${round} 轮的总高与逐块相加不符`);
  }
});

test('滚动位置只在"上方块变高变矮"时才动，且方向正确', () => {
  const model = createHeightModel([200, 200, 200]);
  let scrollTop = 400; // 落在第 2 块里

  // 第 0 块（在锚点上方）长高 100 → 下面的一切被推下去 100 → 滚动位置也要 +100。
  const grown = applyMeasurement(model, 0, 300, scrollTop);
  assert.equal(grown.delta, 100);
  assert.equal(grown.scrollTop, 500);
  scrollTop = grown.scrollTop;
  assert.equal(model.blockAt(scrollTop), 2, '补偿之后仍停在第 2 块');

  // 第 1 块（仍在锚点上方：它占 [300, 500)，锚点 500）变矮 → 补负值。
  const shrunk = applyMeasurement(model, 1, 150, scrollTop);
  assert.equal(shrunk.delta, -50);
  assert.equal(shrunk.scrollTop, 450);
  assert.equal(model.blockAt(shrunk.scrollTop), 2);
});
