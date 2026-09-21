#!/usr/bin/env node
/**
 * `baseline.mjs`（回归判定的纯逻辑）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 为什么这份最要紧
 *
 * 因为它的失败模式**不对称**：
 *
 * * **误报**（把没回归的判成回归）→ 门禁红一次，有人去查，发现是噪声。烦，但看得见。
 * * **漏报**（把回归判成没回归）→ **CI 全绿，性能一路烂下去**。没有任何症状。
 *
 * 而漏报的入口只有几个，每一个都在下面单独钉住：
 * ① 机器不同却照样判（比值不可比）② 地板定得比容差还大（把容差吞掉）
 * ③ 单位变了还去算比值 ④ 基线里没这项就当成"没问题"
 *
 * 所以下面每一条都不只是"跑一下不报错"，而是**把判定逼到边界上**。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BASELINE_VERSION,
  COMPARABLE_ENV_FIELDS,
  DEFAULT_TOLERANCE,
  VERDICT,
  compareToBaseline,
  currentEnv,
  envDifferences,
  formatReport,
  hardFailures,
  makeRecord,
  parseBaseline,
  serializeBaseline,
  staleEntries,
} from './baseline.mjs';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 一份"本机"环境。用例里改字段就能造出"换了机器"那种情形。 */
function env(overrides = {}) {
  return {
    platform: 'darwin',
    arch: 'arm64',
    machine: 'Apple M4',
    osRelease: '25.5.0',
    node: 'v22.20.0',
    nodeMajor: '22',
    recordedAt: '2026-09-21T00:00:00.000Z',
    ...overrides,
  };
}

/** 一条测量记录。`floor` 默认 0，好让"地板"只在专门考它的用例里起作用。 */
function entry(p50, { unit = 'ms', floor = 0 } = {}) {
  return { unit, p50, min: p50 * 0.95, p95: p50 * 1.1, max: p50 * 1.1, floor };
}

/** 打包一份记录。 */
function record(metrics, envOverrides = {}) {
  return makeRecord({ env: env(envOverrides), metrics });
}

/** 比一次，返回报告。 */
function compare(currentMetrics, baselineMetrics, options = {}) {
  return compareToBaseline(
    record(currentMetrics, options.currentEnv),
    baselineMetrics === null ? null : record(baselineMetrics, options.baselineEnv),
    options,
  );
}

/** 取报告里某一行的判定。取不到就抛 —— 静默 `undefined` 会让断言变成恒假。 */
function verdictOf(report, id) {
  const row = report.rows.find((candidate) => candidate.id === id);
  if (row === undefined) {
    throw new Error(`报告里没有 ${id}`);
  }
  return row.verdict;
}

// ---------------------------------------------------------------------------
// 契约：九个判定与那个 15%
// ---------------------------------------------------------------------------

test('九个判定值逐字冻结', () => {
  // 它们会进报告、进 CI 日志、进文档。改一个字，所有"看日志找 verdict"的地方全废。
  assert.deepEqual(Object.values(VERDICT).sort(), [
    'improved',
    'incomparable',
    'missing-now',
    'no-baseline',
    'noise',
    'ok',
    'regressed',
    'unit-changed',
  ]);
});

test('容差就是 §6.3 写的 15%', () => {
  // 另写死一次（工作约定 18）：这个数字是**条款**，不是调参空间。
  assert.equal(DEFAULT_TOLERANCE, 0.15);
});

test('存档版本从 1 起，参与可比性判断的字段是这四个', () => {
  assert.equal(BASELINE_VERSION, 1);
  assert.deepEqual(COMPARABLE_ENV_FIELDS, ['platform', 'arch', 'machine', 'nodeMajor']);
});

// ---------------------------------------------------------------------------
// 环境
// ---------------------------------------------------------------------------

test('本机标识取全了，且 machine 不为空', () => {
  const env2 = currentEnv();
  for (const field of COMPARABLE_ENV_FIELDS) {
    assert.equal(typeof env2[field], 'string', `${field} 不是字符串`);
    assert.ok(env2[field].length > 0, `${field} 是空串`);
  }
  // ⚠️ 这条是重点：`machine` 退化成空串的后果是**两台不同的机器都被判成可比**
  // （两边都是 `''`）—— 判据被反过来装。所以取不到时必须退化成别的**非空**标识。
  assert.notEqual(env2.machine.trim(), '');
  assert.equal(typeof env2.recordedAt, 'string');
});

test('环境差异逐字段报出来，并说清差在哪', () => {
  const base = env();
  assert.deepEqual(envDifferences(base, env()), []);

  const differences = envDifferences(env({ machine: 'Intel i7-9750H' }), base);
  assert.equal(differences.length, 1);
  assert.deepEqual(differences[0], {
    field: 'machine',
    current: 'Intel i7-9750H',
    baseline: 'Apple M4',
  });
});

test('Node 只比大版本：补丁版不同不算换了环境', () => {
  // 逐位比的话，每次升级补丁版都把整份基线判成不可比 ——
  // 而 V8 的补丁升级确实会动性能，于是判据会**大部分时间没牙**。
  assert.deepEqual(
    envDifferences(env({ node: 'v22.22.2' }), env({ node: 'v22.20.0' })),
    [],
    '同为大版本 22，不该判成不可比',
  );
  assert.equal(envDifferences(env({ nodeMajor: '24' }), env()).length, 1);
});

test('⚠️ `currentEnv().nodeMajor` 必须是**裸大版本号**，不是完整版本', () => {
  // ⚠️ **这条是突变验证逼出来的**：上面那条测的是"大版本不同会被判成不可比"，
  // 而**没人测"记下来的那个字段真的是大版本"**。把 `currentEnv()` 改成记
  // `process.versions.node`（`22.20.0`）之后全套不红（当时 116 条）——
  // 后果是**每次升级补丁版，整份基线都判成不可比**，第 3 层判据永远没牙，
  // 而报告里只会出现一行 `comparable=no`（看着像"换了机器"，其实是补丁升级）。
  const env2 = currentEnv();
  assert.match(env2.nodeMajor, /^\d+$/, `nodeMajor 应当是裸大版本号，现在是 ${env2.nodeMajor}`);
  assert.equal(env2.nodeMajor, process.versions.node.split('.')[0]);
  // 反向：`node` 那一格反过来要是**完整**版本（它给人看"基线记在哪个 Node 上"）。
  assert.match(env2.node, /^v\d+\.\d+\.\d+/, `node 应当是完整版本，现在是 ${env2.node}`);
  assert.notEqual(env2.node, env2.nodeMajor);
});

// ---------------------------------------------------------------------------
// 记录的校验：坏记录不许进仓库
// ---------------------------------------------------------------------------

test('makeRecord 缺 env / metrics 就抛', () => {
  assert.throws(() => makeRecord({ metrics: {} }), /需要 env/);
  assert.throws(() => makeRecord({ env: env() }), /需要 metrics/);
});

test('⚠️ 坏记录在**记录时**就抛，不留到比较时', () => {
  // 理由：坏记录一旦写进 `baseline.json`，**所有后续比较**都被它污染，
  // 而那时已经没人知道它是哪一次、被谁写进去的。
  const bad = [
    [{}, /缺 unit/],
    [{ unit: 'ms' }, /p50/],
    [{ unit: 'ms', p50: Number.NaN, min: 0, p95: 1, max: 1, floor: 0 }, /p50/],
    [{ unit: 'ms', p50: -1, min: -1, p95: 1, max: 1, floor: 0 }, /p50/],
    [{ unit: 'ms', p50: 5, min: 9, p95: 5, max: 5, floor: 0 }, /min ≤ p50 ≤ max/],
    [{ unit: 'ms', p50: 5, min: 1, p95: 9, max: 3, floor: 0 }, /min ≤ p50 ≤ max/],
    [{ unit: 'ms', p50: 5, min: 1, p95: 9, max: 9 }, /floor/],
    [{ unit: 'ms', p50: 5, min: 1, p95: 9, max: 9, floor: -1 }, /floor/],
  ];
  for (const [badEntry, pattern] of bad) {
    assert.throws(() => makeRecord({ env: env(), metrics: { x: badEntry } }), pattern);
  }
});

test('⚠️ `floor` 是必需的，不许省略', () => {
  // 缺了它，比较函数会退化成纯比值 —— 于是 0.02ms → 0.03ms 这种抖动
  // 会被报成 +50% 的回归。这条单独钉一次，因为"省略一个字段"看起来无害。
  assert.throws(
    () => makeRecord({ env: env(), metrics: { x: { unit: 'ms', p50: 1, min: 1, p95: 1, max: 1 } } }),
    /floor 必须是非负有限数/,
  );
});

// ---------------------------------------------------------------------------
// 存档的往返
// ---------------------------------------------------------------------------

test('序列化收成 4 位小数，于是**序列化之后是幂等的**', () => {
  // ⚠️ 这里刻意**不**断言"parse(serialize(x)) 逐字段等于 x" —— 那是错的：
  // 序列化会把 85.67130987654 收成 85.6713（不让噪声进 git），
  // 所以第一趟必然有差。真正的不变量是**收敛**：跑完一趟之后，再怎么跑都不变。
  const original = record({ 'parse-1mb': entry(85.67130987654, { floor: 6 }) });
  const once = serializeBaseline(original);
  const twice = serializeBaseline(parseBaseline(once));
  assert.equal(twice, once, '序列化不是幂等的 —— 每跑一次 --write 都会产生新 diff');

  // 收敛的幅度在 1e-4 以内（就是那 4 位小数）。
  const round = parseBaseline(once);
  assert.ok(Math.abs(round.metrics['parse-1mb'].p50 - 85.67130987654) < 1e-4);
});

test('存档往返保住了 env 与每一项的字段', () => {
  const original = record({ 'parse-1mb': entry(85.6713, { floor: 6 }) });
  const round = parseBaseline(serializeBaseline(original));
  assert.deepEqual(round.env, original.env);
  assert.deepEqual(Object.keys(round.metrics), ['parse-1mb']);
  assert.deepEqual(round.metrics['parse-1mb'], {
    unit: 'ms',
    p50: 85.6713,
    min: 81.3877,
    p95: 94.2384,
    max: 94.2384,
    floor: 6,
  });
});

test('序列化是确定性的，且键按字典序', () => {
  // 不然每次 `--write` 都产生一大片无意义 diff，真正的变化被埋掉。
  const first = serializeBaseline(record({ b: entry(2), a: entry(1) }));
  const second = serializeBaseline(record({ a: entry(1), b: entry(2) }));
  assert.equal(first, second);
  assert.ok(first.indexOf('"a"') < first.indexOf('"b"'), '键没有排序');
  assert.ok(first.endsWith('\n'), '文件末尾要有换行');
});

test('序列化把浮点收成 4 位，不让噪声进 git', () => {
  const text = serializeBaseline(record({ x: entry(85.67130987654) }));
  assert.ok(text.includes('85.6713'), '应当保留 4 位小数');
  assert.ok(!text.includes('85.67130987'), '多余的位数没被收掉');
});

test('解析拒绝：坏 JSON / 顶层不是对象 / 版本不对', () => {
  assert.throws(() => parseBaseline('{'), /不是合法 JSON/);
  assert.throws(() => parseBaseline('[]'), /顶层应当是对象/);
  assert.throws(() => parseBaseline('null'), /顶层应当是对象/);
  assert.throws(
    () => parseBaseline(JSON.stringify({ version: 99, env: env(), metrics: {} })),
    /只认 1/,
  );
});

test('⚠️ 解析时也走同一套校验 —— 手改基线抹平回归这条路要堵上', () => {
  // 存档是文本文件，谁都能改。如果解析不做校验，`"p50": 0` 就能把一条回归抹掉。
  const tampered = JSON.stringify({
    version: BASELINE_VERSION,
    env: env(),
    metrics: { x: { unit: 'ms', p50: 5, min: 9, p95: 5, max: 5, floor: 0 } },
  });
  assert.throws(() => parseBaseline(tampered), /min ≤ p50 ≤ max/);
});

// ---------------------------------------------------------------------------
// 判定：这一节是本文件的主体
// ---------------------------------------------------------------------------

test('没有基线 ⇒ 每条都是 no-baseline，且一条硬失败都没有', () => {
  const report = compare({ x: entry(100) }, null);
  assert.equal(report.comparable, false);
  assert.equal(verdictOf(report, 'x'), VERDICT.NO_BASELINE);
  assert.deepEqual(hardFailures(report), []);
  assert.equal(report.counts[VERDICT.NO_BASELINE], 1);
});

test('同机同 Node、超容差 ⇒ regressed，并进 hardFailures', () => {
  // 100ms → 130ms 是 +30%，远超 15%。
  const report = compare({ x: entry(130) }, { x: entry(100) });
  assert.equal(report.comparable, true);
  assert.equal(verdictOf(report, 'x'), VERDICT.REGRESSED);

  const failures = hardFailures(report);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /\+30\.0%/);
  assert.match(failures[0], /100\.000 ms/);
});

test('同机同 Node、容差之内 ⇒ ok', () => {
  // 100ms → 114ms 是 +14%，在 15% 以内。
  assert.equal(verdictOf(compare({ x: entry(114) }, { x: entry(100) }), 'x'), VERDICT.OK);
  // 恰好 15% 不算超（判据是"**超过** 15%"）。
  assert.equal(verdictOf(compare({ x: entry(115) }, { x: entry(100) }), 'x'), VERDICT.OK);
});

test('变快超容差 ⇒ improved（不失败，但要提示基线过期）', () => {
  const report = compare({ x: entry(70) }, { x: entry(100) });
  assert.equal(verdictOf(report, 'x'), VERDICT.IMPROVED);
  assert.deepEqual(hardFailures(report), []);
  assert.deepEqual(
    staleEntries(report).map((row) => row.id),
    ['x'],
  );
});

test('⚠️ `no-baseline` 也算"该重记基线"（否则首次记录时没人告诉你要 `--write`）', () => {
  // ⚠️ **这条是突变验证逼出来的**：原来只测了 `improved` 那一支，
  // 把 `staleEntries` 里的 `NO_BASELINE` 删掉**全套不红（当时 116 条）**。
  // 而它的后果是：**第一次**跑门禁（没有基线）时，每一项都是 `no-baseline`，
  // 于是那句"⚠️ 基线该重新记录了 —— 用 `--write`"**一个字都不打印**，
  // 用户只看到两行 `no-baseline` 而不知道该做什么。
  const report = compare({ x: entry(70) }, null);
  assert.equal(verdictOf(report, 'x'), VERDICT.NO_BASELINE);
  assert.deepEqual(
    staleEntries(report).map((row) => row.id),
    ['x'],
    '没有基线时必须提示"该记一份"，这是首次使用的唯一引导',
  );
  // 反向：`ok` 与 `regressed` 都**不该**出现在这里 ——
  // 前者不需要重记，后者要的是"修回"而不是"重记基线"（重记等于把回归抹平）。
  const ok = compare({ x: entry(100) }, { x: entry(100) });
  assert.deepEqual(staleEntries(ok), []);
  const regressed = compare({ x: entry(200) }, { x: entry(100) });
  assert.deepEqual(staleEntries(regressed), []);
});

test('⚠️ 换了机器 ⇒ incomparable，而且**一条硬失败都不会有**', () => {
  // 这是本文件最重要的一条不变式。130ms vs 100ms 是 +30%，
  // 但如果基线来自另一台机器，它**什么也不说明** —— 判红就是随机红，
  // 而随机红的门禁一定会被绕过。
  const report = compare({ x: entry(130) }, { x: entry(100) }, {
    currentEnv: { machine: 'Intel i7-9750H' },
  });
  assert.equal(report.comparable, false);
  assert.equal(verdictOf(report, 'x'), VERDICT.INCOMPARABLE);
  assert.deepEqual(hardFailures(report), []);
  assert.equal(report.differences[0].field, 'machine');
});

test('⚠️ 不可比时 `unguarded` 要数清"有几条判据今天没牙"', () => {
  // 这一项是给报告第一行用的。"零失败"与"守住了"是两件事，
  // 而 `unguarded` 就是那个把它们分开的数字。
  const report = compare({ x: entry(130), y: entry(20) }, { x: entry(100), y: entry(20) }, {
    currentEnv: { machine: '别的机器' },
  });
  assert.equal(report.rows.length, 2);
  assert.equal(report.unguarded, 2);
  assert.equal(report.counts[VERDICT.INCOMPARABLE], 2);
});

test('⚠️ 差值在地板以下 ⇒ noise，**哪怕比值是 3×**', () => {
  // 这条是"地板吞容差"的照妖镜，也是本文件最容易写错的一处：
  // 判定顺序必须是"先地板、后比值"。反过来的话 0.02ms → 0.03ms 会被
  // 判成 +50% 回归 —— 而那只是抖动。
  const report = compare({ x: entry(0.03, { floor: 0.05 }) }, { x: entry(0.02) });
  assert.equal(verdictOf(report, 'x'), VERDICT.NOISE);
  assert.deepEqual(hardFailures(report), []);
  // 比值本身照样算出来了（报告里要看得到它），只是不据此判。
  assert.ok(report.rows[0].ratio > 1.4);
});

test('⚠️ 地板用的是**本次**那一份，不是基线里存的', () => {
  // 用基线里那份的话，改了脚本的噪声地板之后旧值会一直生效，
  // 而报告里看不出这件事（`formatReport` 打的是 `current.floor`）。
  const baselineMetrics = { x: { unit: 'ms', p50: 100, min: 95, p95: 110, max: 110, floor: 0.001 } };
  const currentMetrics = { x: { unit: 'ms', p50: 105, min: 95, p95: 110, max: 110, floor: 50 } };
  assert.equal(verdictOf(compare(currentMetrics, baselineMetrics), 'x'), VERDICT.NOISE);

  // 反过来：基线地板大、本次地板小 ⇒ 照样判（5% 在容差内，所以是 ok 不是 regressed）。
  const baselineBig = { x: { unit: 'ms', p50: 100, min: 95, p95: 110, max: 110, floor: 50 } };
  assert.equal(verdictOf(compare({ x: entry(105) }, baselineBig), 'x'), VERDICT.OK);
});

test('单位变了 ⇒ unit-changed，不算比值', () => {
  const report = compare({ x: entry(130, { unit: 'ms' }) }, { x: entry(100, { unit: 'fps' }) });
  assert.equal(verdictOf(report, 'x'), VERDICT.UNIT_CHANGED);
  assert.equal(report.rows[0].ratio, null);
  assert.deepEqual(hardFailures(report), []);
});

test('基线里有、这次没量到 ⇒ missing-now（报告，不失败）', () => {
  const report = compare({}, { x: entry(100) });
  assert.equal(verdictOf(report, 'x'), VERDICT.MISSING_NOW);
  assert.deepEqual(hardFailures(report), []);
  assert.equal(report.counts[VERDICT.MISSING_NOW], 1);
});

test('这次量到、基线里没有 ⇒ no-baseline', () => {
  const report = compare({ y: entry(100) }, { x: entry(100) });
  assert.equal(verdictOf(report, 'y'), VERDICT.NO_BASELINE);
  assert.equal(verdictOf(report, 'x'), VERDICT.MISSING_NOW);
});

test('汇总计数覆盖全部九个判定，即使为 0', () => {
  // 报告里的"汇总"那一行是按非零项拼的。计数表缺一个键，那一行就会
  // 少一项 —— 而"少一项"与"那一项是 0"看起来一样。
  const report = compare({ x: entry(100) }, null);
  assert.deepEqual(Object.keys(report.counts).sort(), Object.values(VERDICT).sort());
  assert.equal(report.counts[VERDICT.REGRESSED], 0);
});

test('容差非法就抛（不许悄悄用默认值）', () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '0.15', null]) {
    assert.throws(
      () => compare({ x: entry(100) }, { x: entry(100) }, { tolerance: bad }),
      /tolerance/,
      `tolerance=${String(bad)} 应当抛错`,
    );
  }
});

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

test('报告第一行是机器可读的摘要，且带 comparable / unguarded', () => {
  // 与 `parse.bench.mjs` 的 `budget_status=` 同款：CI 日志里 grep 得到。
  // 少了 `unguarded`，"✓ 没有回归"会被读成"守住了"。
  const report = compare({ x: entry(100) }, { x: entry(100) });
  const text = formatReport(report);
  assert.match(text, /comparable=yes unguarded=0\/1 tolerance=0\.15/);
});

test('报告把地板打出来了', () => {
  // 地板是"这条判据有多粗"的唯一线索，而它是可以被抬高的。
  // 不打出来的话，"有人把地板抬到吞掉容差"在报告里完全看不见。
  const report = compare({ x: entry(100, { floor: 6 }) }, { x: entry(100) });
  assert.match(formatReport(report), /6\.000/);
});

test('不可比时报告要写清"没有任何硬判据生效"并列出差异', () => {
  const report = compare({ x: entry(100) }, { x: entry(100) }, {
    currentEnv: { machine: '别的机器' },
  });
  const text = formatReport(report);
  assert.match(text, /comparable=no/);
  assert.match(text, /没有任何硬判据生效/);
  assert.match(text, /machine: Apple M4 → 别的机器/);
});

test('没有基线时报告说的是"用 --write 记录一份"', () => {
  assert.match(formatReport(compare({ x: entry(100) }, null)), /没有基线/);
});

test('每一行都出现了：指标名 / 两边 p50 / 比值 / 判定', () => {
  const report = compare({ x: entry(130) }, { x: entry(100) });
  const line = formatReport(report)
    .split('\n')
    .find((candidate) => candidate.startsWith('x '));
  assert.ok(line, '报告里没有 x 那一行');
  assert.match(line, /100\.000 ms/);
  assert.match(line, /130\.000 ms/);
  assert.match(line, /1\.30×/);
  assert.match(line, /regressed/);
});
