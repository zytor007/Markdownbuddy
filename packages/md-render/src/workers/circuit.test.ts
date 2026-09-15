/**
 * 熔断器的测试 —— 时间全部由用例**手推**（`clock` 变量），没有一处真的等。
 *
 * ## 这一层验什么
 *
 * `circuit.ts` 有四条"写错了不报错、只在生产上表现为某天开始高亮没了"的规则
 * （连续 vs 累计、open 期间不放行、半开只放一个、退避有上限）。下面的用例逐条钉它们，
 * 另外钉两条**余波**规则 —— 那是这一层最容易想当然的地方：
 *
 * * `open` 期间到达的**成功**不许把熔断关掉（否则刚熔断就立刻回去打坏 Worker）；
 * * `open` 期间到达的**失败**不许移动熔断时钟（否则一次崩溃带的 20 条在途请求
 *   会把恢复时刻往后拖 20 次）。
 *
 * 两者的来源是同一件事：**熔断之前就已经派出去、之后才回来**的那些请求。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCircuitBreaker, type CircuitOptions } from './circuit.ts';

/** 一个手推的时钟。断言里直接写绝对时刻，读起来就是"第几毫秒发生了什么"。 */
function makeClock(): { now(): number; advance(ms: number): void } {
  let value = 0;
  return {
    now: () => value,
    advance: (ms) => {
      value += ms;
    },
  };
}

/**
 * 连续失败 `count` 次。返回值便于链式继续断言。
 *
 * ⚠️ `now` 必须能被指定：这个助手最初把时刻写死成 `0`，于是"`open` 期间的失败**不许**
 * 移动熔断时刻"那条用例**永远测不到东西** —— 余波报失败时传的也是 0，把 `openedAt`
 * 挪成 0 与不动它结果一样。突变验证就是这么发现的（`openAt(now)` 塞进 `open`
 * 分支里跑出来是全绿）。默认 0 只是给"时钟本来就在 0"的用例省事。
 */
function failTimes(
  breaker: ReturnType<typeof createCircuitBreaker>,
  count: number,
  now = 0,
): void {
  for (let index = 0; index < count; index += 1) {
    breaker.fail(now);
  }
}

// ---------------------------------------------------------------------------
// 连续失败才熔断
// ---------------------------------------------------------------------------

test('阈值默认 3：连挂两次仍放行，第三次才熔断', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker();

  assert.equal(breaker.allow(clock.now()), true, '一开始必须放行');
  failTimes(breaker, 1);
  assert.equal(breaker.allow(clock.now()), true, '挂一次不该熔断');
  failTimes(breaker, 1);
  assert.equal(breaker.snapshot(clock.now()).state, 'closed', '挂两次仍在 closed');

  failTimes(breaker, 1);

  assert.equal(breaker.snapshot(clock.now()).state, 'open', '连续三次必须熔断');
  assert.equal(breaker.allow(clock.now()), false);
});

test('**成功会清零**连续失败 —— 累计的话偶发失败会攒够阈值', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 3 });

  // 交替 10 轮：累计失败 10 次、但从来没有**连续** 3 次。
  for (let round = 0; round < 10; round += 1) {
    failTimes(breaker, 2);
    breaker.succeed();
    assert.equal(
      breaker.snapshot(clock.now()).state,
      'closed',
      `第 ${round} 轮之后仍在 closed —— 累计失败不该熔断`,
    );
    assert.equal(breaker.snapshot(clock.now()).consecutiveFailures, 0, '成功必须把计数清零');
  }
});

test('`threshold: 1` 是合法值：第一次失败就熔断', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1 });

  breaker.fail(clock.now());

  assert.equal(breaker.snapshot(clock.now()).state, 'open');
});

test('非法的 threshold 回落默认，而不是"立刻熔断"', () => {
  const clock = makeClock();

  // `0` 是最危险的那个：它会让 allow 在**谁都没失败过**时就是 false。
  for (const threshold of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const breaker = createCircuitBreaker({ threshold });
    assert.equal(breaker.allow(clock.now()), true, `threshold=${String(threshold)} 应当回落默认`);

    // 断言**恰好是 3**（默认值），不是"大于 2"：只写"两次不熔断"的话，
    // 回落成 5 / 6 / 100 都能过 —— 那条断言就没在钉这个常量。
    failTimes(breaker, 2);
    assert.equal(
      breaker.snapshot(clock.now()).state,
      'closed',
      `threshold=${String(threshold)}：两次失败还不该熔断`,
    );
    failTimes(breaker, 1);
    assert.equal(
      breaker.snapshot(clock.now()).state,
      'open',
      `threshold=${String(threshold)} 应当回落成 3 —— 第三次必须熔断`,
    );
  }
});

// ---------------------------------------------------------------------------
// 冷却与半开
// ---------------------------------------------------------------------------

test('冷却没到不放行；到点放行一次并转 `half-open`', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 5000 });

  breaker.fail(clock.now());
  assert.equal(breaker.snapshot(clock.now()).remainingCooldownMs, 5000);

  clock.advance(4999);
  assert.equal(breaker.allow(clock.now()), false, '差 1ms 也不放行');
  assert.equal(breaker.snapshot(clock.now()).remainingCooldownMs, 1);
  assert.equal(breaker.snapshot(clock.now()).state, 'open', '被拒的 allow 不该转状态');

  clock.advance(1);
  assert.equal(breaker.allow(clock.now()), true, '到点必须放行');
  assert.equal(breaker.snapshot(clock.now()).state, 'half-open');
  assert.equal(breaker.snapshot(clock.now()).remainingCooldownMs, 0);
});

test('冷却早已过去时 `remainingCooldownMs` 报 0 而不是负数（`snapshot` 不替调用方转状态）', () => {
  // 状态栏直接把这个数显示出来 —— 负数会显示成"还要 -59 秒"，比不显示更糟。
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000 });

  breaker.fail(clock.now());
  clock.advance(60_000);

  assert.equal(breaker.snapshot(clock.now()).state, 'open', '`snapshot` 无副作用：不替调用方转状态');
  assert.equal(
    breaker.snapshot(clock.now()).remainingCooldownMs,
    0,
    '早该到点了 ⇒ 报 0（`Math.max(0, …)` 那一下不能省）',
  );
  assert.equal(breaker.allow(clock.now()), true, '真正的到点判断仍然照常');
});

test('**半开一次只放一个** —— 放多个就是惊群', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000 });

  breaker.fail(clock.now());
  clock.advance(1000);

  assert.equal(breaker.allow(clock.now()), true, '第一个探测放行');
  assert.equal(breaker.allow(clock.now()), false, '第二个必须被拒 —— 探测只能有一个在飞');
  assert.equal(breaker.allow(clock.now()), false, '第三次也一样');
});

test('探测里的请求**从没回来**时，名额不会自己归还（要显式收尾）', () => {
  // 这条是"问了 allow 就欠一次上报"这个契约的断言。池那边必须保证每条领到名额的
  // 请求最后一定调 succeed / fail（崩溃路径也要），否则半开会永远卡住。
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000 });

  breaker.fail(clock.now());
  clock.advance(1000);
  assert.equal(breaker.allow(clock.now()), true);

  clock.advance(60_000);
  assert.equal(breaker.allow(clock.now()), false, '没人收尾 ⇒ 一直卡在半开，不回 open 也不放行');
  assert.equal(breaker.snapshot(clock.now()).state, 'half-open');
});

test('探测成功 → 回 `closed`，计数与冷却都复位', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000, backoffFactor: 2 });

  // ⚠️ 前置必须让冷却**已经不等于基础值**：否则"成功把冷却复位"这条根本无从观察
  // （复位前后的值一样）。突变验证发现过这一点。
  breaker.fail(clock.now());
  clock.advance(1000);
  assert.equal(breaker.allow(clock.now()), true, '第一轮探测');
  breaker.fail(clock.now());
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 2000, '前置：冷却已被退避加深');

  clock.advance(2000);
  assert.equal(breaker.allow(clock.now()), true, '第二轮探测');
  breaker.succeed();

  assert.equal(breaker.snapshot(clock.now()).state, 'closed');
  assert.equal(breaker.snapshot(clock.now()).consecutiveFailures, 0);
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 1000, '冷却回到基础值，不是被退避加深过的那一份');
  assert.equal(breaker.allow(clock.now()), true, '恢复之后照常放行（不再受"只放一个"限制）');
});

test('探测失败 → 回 `open` 且冷却**翻倍**', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000, backoffFactor: 2 });

  breaker.fail(clock.now());
  clock.advance(1000);
  assert.equal(breaker.allow(clock.now()), true, '第一轮探测');
  breaker.fail(clock.now());

  assert.equal(breaker.snapshot(clock.now()).state, 'open');
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 2000, '冷却应当翻倍');
  assert.equal(breaker.allow(clock.now()), false, '回 open 之后要重新等');

  clock.advance(1999);
  assert.equal(breaker.allow(clock.now()), false);
  clock.advance(1);
  assert.equal(breaker.allow(clock.now()), true, '翻倍之后的冷却到点才放行');
});

test('退避有上限 —— 否则跑够久就"这辈子不再恢复"', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({
    threshold: 1,
    cooldownMs: 1000,
    backoffFactor: 10,
    maxCooldownMs: 4000,
  });

  breaker.fail(clock.now());

  // 反复"冷却到期 → 探测失败"，冷却应当停在 4000 而不是一路涨到天上。
  for (let round = 0; round < 6; round += 1) {
    const cooldown = breaker.snapshot(clock.now()).cooldownMs;
    clock.advance(cooldown);
    assert.equal(breaker.allow(clock.now()), true, `第 ${round} 轮探测应当放行`);
    breaker.fail(clock.now());
    assert.ok(
      breaker.snapshot(clock.now()).cooldownMs <= 4000,
      `第 ${round} 轮之后冷却 ${breaker.snapshot(clock.now()).cooldownMs} 超过了上限`,
    );
  }

  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 4000, '最终停在上限上');
});

test('非法的 cooldown / 退避参数回落默认（含"退避倍率 ≤ 1"）', () => {
  const clock = makeClock();

  // `0` 冷却 = 立刻进半开；`backoffFactor: 1` = 不退避，`0.5` = 越等越短。
  // 三个都是配置错误，一律回落，且回落之后行为要**正常**（不是静默变成别的语义）。
  for (const backoffFactor of [1, 0.5, 0, -2, Number.NaN]) {
    const options: CircuitOptions = { threshold: 1, cooldownMs: 1000, backoffFactor };
    const breaker = createCircuitBreaker(options);

    breaker.fail(clock.now());
    assert.equal(breaker.snapshot(clock.now()).cooldownMs, 1000, `backoffFactor=${backoffFactor}`);
    clock.advance(1000);
    assert.equal(breaker.allow(clock.now()), true);
    breaker.fail(clock.now());
    assert.equal(
      breaker.snapshot(clock.now()).cooldownMs,
      2000,
      `backoffFactor=${backoffFactor} 应当回落成 2（默认）`,
    );
  }

  for (const cooldownMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const breaker = createCircuitBreaker({ threshold: 1, cooldownMs });
    breaker.fail(clock.now());
    assert.equal(breaker.snapshot(clock.now()).cooldownMs, 5000, `cooldownMs=${String(cooldownMs)}`);
  }

  for (const maxCooldownMs of [0, -1, Number.NaN]) {
    // 倍率给 100 让原始冷却（1000 × 100 = 100000）**超过**任何合理的默认上限 ——
    // 这样"上限到底回落成了多少"就跑进断言里了（回落成 0 会被 min 裁到 0，
    // 回落成 5000 会停在 5000）。
    const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000, backoffFactor: 100, maxCooldownMs });
    breaker.fail(clock.now());
    clock.advance(1000);
    assert.equal(breaker.allow(clock.now()), true);
    breaker.fail(clock.now());
    assert.equal(
      breaker.snapshot(clock.now()).cooldownMs,
      60_000,
      `maxCooldownMs=${String(maxCooldownMs)} 应当回落成 60000`,
    );
  }
});

// ---------------------------------------------------------------------------
// 余波：熔断之前派出去、之后才回来的那些请求
// ---------------------------------------------------------------------------

test('`open` 期间的**成功**被忽略 —— 余波不许把熔断关掉', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 5000 });

  breaker.fail(clock.now());
  assert.equal(breaker.snapshot(clock.now()).state, 'open');

  // 一条陈旧回包到了（它是熔断之前派出去的那一批）。
  breaker.succeed();

  assert.equal(
    breaker.snapshot(clock.now()).state,
    'open',
    '3 次超时刚熔断、一条陈旧成功就把熔断撤销 = 熔断器等于没有',
  );
  assert.equal(breaker.allow(clock.now()), false, '仍然不该放行');
});

test('`open` 期间的**失败**不移动时钟、不加深冷却 —— 余波不是新事故', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 5000, backoffFactor: 2 });

  breaker.fail(clock.now());
  clock.advance(1000);

  // 被崩溃的那个 Worker 上还有 20 条在途，逐条回来报失败 —— 报的是**当时**的时刻。
  failTimes(breaker, 20, clock.now());

  assert.equal(
    breaker.snapshot(clock.now()).cooldownMs,
    5000,
    '冷却被反复翻倍的话，一次崩溃带 20 条在途会让冷却瞬间顶到上限',
  );
  assert.equal(
    breaker.snapshot(clock.now()).remainingCooldownMs,
    4000,
    '恢复时刻被余波拖着走的话，事故越久恢复越晚',
  );

  clock.advance(4000);
  assert.equal(breaker.allow(clock.now()), true, '按第一次熔断的时刻算，到点就该放行');
});

// ---------------------------------------------------------------------------
// snapshot / reset
// ---------------------------------------------------------------------------

test('`snapshot()` 无副作用：不转状态、不占探测名额', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000 });

  breaker.fail(clock.now());
  clock.advance(1000);

  // 反复问状态（状态栏每帧都可能在问）。
  for (let index = 0; index < 5; index += 1) {
    assert.equal(breaker.snapshot(clock.now()).state, 'open', '问状态不该把它变成 half-open');
  }

  assert.equal(breaker.allow(clock.now()), true, '名额还在 —— snapshot 没把它吃掉');
});

test('`reset()` 回到 closed，且冷却复位到基础值', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 1, cooldownMs: 1000, backoffFactor: 3 });

  breaker.fail(clock.now());
  clock.advance(1000);
  breaker.allow(clock.now());
  breaker.fail(clock.now());
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 3000, '前置：冷却已被退避加深');

  breaker.reset();

  assert.equal(breaker.snapshot(clock.now()).state, 'closed');
  assert.equal(breaker.snapshot(clock.now()).consecutiveFailures, 0);
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 1000);
  assert.equal(breaker.allow(clock.now()), true);

  breaker.fail(clock.now());
  assert.equal(breaker.snapshot(clock.now()).cooldownMs, 1000, '复位之后从基础冷却重新开始长');
});

test('熔断时的失败计数继续累计（诊断要看得见"挂了多久 / 挂了多少"）', () => {
  const clock = makeClock();
  const breaker = createCircuitBreaker({ threshold: 2, cooldownMs: 1000 });

  failTimes(breaker, 5);

  assert.equal(breaker.snapshot(clock.now()).state, 'open');
  assert.equal(breaker.snapshot(clock.now()).consecutiveFailures, 5, '计数不该在熔断那一刻停住');
});
