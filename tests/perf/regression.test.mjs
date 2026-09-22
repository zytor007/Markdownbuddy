#!/usr/bin/env node
/**
 * `regression.mjs`（回归门禁的 CLI）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 怎么做到"不跑真基准也能测门禁"
 *
 * 真基准要跑十几秒（2 万行 × 20 次迭代 × 两个脚本），拿它当测试的输入
 * 会让这个文件没人愿意跑。所以这里造一个**假仓库**：目录结构与真的一样，
 * 但 `tests/perf/*.bench.mjs` 是两个只会打印 JSON 段的壳。
 *
 * ⚠️ 假仓库**不绕过被测代码** —— `benchmarkProxies()` / `runBench` /
 * `compareToBaseline` / `main` 全都是真的，被换掉的只有"被测的那个函数"。
 * 这比"把 collect 也 mock 掉"强得多：后者会让"脚本路径拼错"这类缺陷
 * 从测试里溜过去（工作约定 21：测试不许跑在生产不走的路径上）。
 *
 * ## 反向验证（工作约定 5）
 *
 * 门禁自己的两条命门必须会红，而且要在测试里**看到它红**：
 * ① 同机超容差 ⇒ 退出码 1 ② 基准自己报失败 ⇒ 退出码 1 且**一个字都不许落盘**。
 * 第二条尤其要紧：写反顺序（先写后查）会让坏测量静默变成"正常水位"。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PROXIES } from './metrics.mjs';
import { currentEnv, makeRecord, serializeBaseline } from './baseline.mjs';
import { REPO_ROOT, benchmarkProxies, invokedDirectly, main, readBaseline } from './regression.mjs';
import { cleanupTemp } from './tmp.mjs';

const SCRIPT_PATH = fileURLToPath(new URL('./regression.mjs', import.meta.url));

/** 一个测量条目。`floor` 默认 0，好让地板只在专门考它的用例里起作用。 */
const entry = (p50, floor = 0) => ({
  unit: 'ms',
  p50,
  min: p50 * 0.95,
  p95: p50 * 1.05,
  max: p50 * 1.05,
  floor,
});

/**
 * 每个基准在假仓库里**默认**产出的值。
 *
 * ⚠️ **必须覆盖每一个基准。** 漏一个的症状不是"某条用例红"，而是**所有**
 * 假仓库用例都开始报"的 JSON 里没有 xxx（度量口径变了？）" —— 那看起来像
 * 门禁坏了，而不是像夹具该更新了。`makeRepo` 里有自检，下面还有一条用例钉着。
 *
 * ⚠️ 值是**假的但同量级**（10MB 解析几百毫秒、一帧几十微秒），这样
 * `formatReport` 打印出来的那几行与真跑时长得一样 —— 报告格式本身也是被测对象。
 */
const DEFAULT_EMITTED = {
  'parse-1mb': 100,
  'sort-1000': 1,
  'parse-10mb': 900,
  'viewport-frame-10mb': 0.011,
};

/**
 * 造一个假仓库。
 *
 * `emitted` 是**覆盖表**（缺的键取 `DEFAULT_EMITTED`）；值为 `null` 表示
 * **这一项不产出** —— 专门用来考"缺项"那条路。
 *
 * @param {{ emitted?: Record<string, number|null>, failures?: string[], exitCode?: number, baseline?: object|null }} options
 */
function makeRepo({ emitted = {}, failures = [], exitCode = 0, baseline } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mbb-reg-'));
  const perfDir = join(root, 'tests', 'perf');
  mkdirSync(perfDir, { recursive: true });

  const proxies = benchmarkProxies();
  for (const proxy of proxies) {
    // 夹具自检：每个基准都要有一个默认值，否则假仓库会缺项。
    assert.ok(
      proxy.id in DEFAULT_EMITTED,
      `假仓库夹具没有 ${proxy.id} 的默认值 —— 加了新基准之后要在这里补一行，` +
        '否则所有假仓库用例都会报"度量口径变了"',
    );
  }

  // ⚠️ **按脚本分组，不是按代理。**
  //
  // `parse-10mb` 与 `viewport-frame-10mb` 住在**同一个** `ten-mb.bench.mjs` 里
  // （一次运行、一份 JSON、两个指标）。按代理逐个写文件的话，后写的会把先写的
  // 覆盖掉 —— 于是前一项永远"没产出"，而门禁报出来的是"度量口径变了"。
  // 假仓库必须像真仓库一样：**一个脚本、一次输出、多个指标**。
  const values = { ...DEFAULT_EMITTED, ...emitted };
  const byScript = new Map();
  for (const proxy of proxies) {
    byScript.set(proxy.script, [...(byScript.get(proxy.script) ?? []), proxy]);
  }

  for (const [script, group] of byScript) {
    const metrics = {};
    for (const proxy of group) {
      const value = values[proxy.id];
      if (value === undefined || value === null) {
        continue; // `null` = 这一项不产出
      }
      metrics[proxy.id] = entry(value);
    }
    const payload = JSON.stringify({ script, metrics, failures });
    writeFileSync(
      join(root, script),
      [
        `process.stdout.write('<<<PERF-JSON>>>\\n');`,
        `process.stdout.write(${JSON.stringify(`${payload}\n`)});`,
        `process.stdout.write('<<<END-PERF-JSON>>>\\n');`,
        `process.exitCode = ${exitCode};`,
        '',
      ].join('\n'),
      'utf8',
    );
  }

  if (baseline !== undefined && baseline !== null) {
    writeFileSync(join(perfDir, 'baseline.json'), serializeBaseline(baseline), 'utf8');
  }

  return root;
}

/**
 * 用**本机**的环境造一份基线，**覆盖全部基准**（否则会被判成不可比，
 * 或者一部分项落进 `no-baseline`，测不到想测的那一支）。
 *
 * `overrides` 只写用例真正关心的那几项；其余取 `DEFAULT_EMITTED` 的同名值
 * —— 于是"容差内"那条用例里所有项都是 0 差值，`unguarded` 的分母也随基准数自动走。
 */
function baselineWith(overrides = {}, envOverrides = {}) {
  return makeRecord({
    env: { ...currentEnv(), ...envOverrides },
    metrics: {
      ...Object.fromEntries(
        Object.entries(DEFAULT_EMITTED).map(([id, value]) => [id, entry(value, 0)]),
      ),
      ...overrides,
    },
  });
}

/** 跑 `main` 并把输出收成文本。 */
function runMain(argv, io) {
  const lines = [];
  const code = main(argv, { ...io, log: (line) => lines.push(line) });
  return { code, text: lines.join('\n') };
}

// ---------------------------------------------------------------------------
// 契约：哪些指标进存档
// ---------------------------------------------------------------------------

test('只有 `.bench.mjs` 产出的指标进存档', () => {
  // ⚠️ 判据是**后缀**而不是手写名单：手写名单会在有人加第三个基准时静默漏掉它 ——
  // 那个基准跑了、数字打印了，但没进存档，于是它的回归永远没人判。
  // 下面这份期望值另写死一次（工作约定 18）—— 它是"我以为应该是这四个"，
  // 与 `benchmarkProxies()` 的产出对不上就红。
  const ids = benchmarkProxies().map((proxy) => proxy.id);
  assert.deepEqual(ids, ['parse-1mb', 'sort-1000', 'parse-10mb', 'viewport-frame-10mb']);
  for (const proxy of benchmarkProxies()) {
    assert.ok(proxy.script.endsWith('.bench.mjs'), `${proxy.id} 的脚本不是基准`);
  }
});

/** 从假壳的源码里把那份 JSON 载荷**解出来**（假壳把它写成了一个 JS 字符串字面量）。 */
function payloadOf(shellSource) {
  for (const match of shellSource.matchAll(/process\.stdout\.write\("((?:[^"\\]|\\.)*)"\);/g)) {
    // 先按 JS 字符串字面量还原（去掉 `\"` 这类转义），再当 JSON 解。
    const text = JSON.parse(`"${match[1]}"`);
    if (text.includes('"metrics"')) {
      return JSON.parse(text.trim());
    }
  }
  return assert.fail('假壳里找不到带 metrics 的 JSON 载荷 —— 夹具的形状变了');
}

test('⚠️ 夹具先自检：每个基准都有默认值，同一脚本的指标写在**一次**输出里', () => {
  // 工作约定 4：夹具自己不先自检，"看起来有判据"与"那一支被走到过"就分不开。
  //
  // 这里盯的是 `makeRepo` 的**两个**形状假设，两条都会让**所有**假仓库用例
  // 一起报出一个误导性的错（"度量口径变了"）：
  //   ① 每个基准都要有默认值 —— 否则假仓库里那一项就是"没产出"；
  //   ② 同一个脚本里的多个指标必须写进**同一份** JSON ——
  //      `parse-10mb` 与 `viewport-frame-10mb` 就住在同一个 `ten-mb.bench.mjs` 里。
  //      按代理逐个写文件的话，后一个会覆盖前一个。
  const proxies = benchmarkProxies();
  for (const proxy of proxies) {
    assert.ok(proxy.id in DEFAULT_EMITTED, `夹具没有 ${proxy.id} 的默认值`);
  }

  const root = makeRepo();
  for (const script of new Set(proxies.map((proxy) => proxy.script))) {
    const payload = payloadOf(readFileSync(join(root, script), 'utf8'));
    assert.deepEqual(
      Object.keys(payload.metrics).sort(),
      proxies
        .filter((proxy) => proxy.script === script)
        .map((proxy) => proxy.id)
        .sort(),
      `${script} 的假壳里没带齐它的全部指标 —— 同一脚本的多个指标要写在一次输出里`,
    );
  }
  cleanupTemp(root);
});

test('⚠️ "不许手写名单"是可测的：喂一张带第三个基准的清单', () => {
  // 这条是**突变验证逼出来的**。原来 `benchmarkProxies()` 没有入参，于是
  // 把实现换成"按 id 写死 parse-1mb / sort-1000"在当前这两项上**行为完全一样**
  // —— 突变逃逸，而且没有任何用例能区分它。
  // 加了入参之后，"漏掉第三个基准"当场可测（那正是这句注释声称防住的事）。
  const fake = [
    { id: 'alpha', script: 'tests/perf/alpha.bench.mjs' },
    { id: 'beta', script: 'tests/perf/beta.mjs' },
    { id: 'gamma', script: 'tests/perf/gamma.bench.mjs' },
  ];
  assert.deepEqual(
    benchmarkProxies(fake).map((proxy) => proxy.id),
    ['alpha', 'gamma'],
    '判据必须按脚本后缀筛，不能按 id 认名字 —— 否则加第三个基准时会静默漏掉它',
  );
  // 反向：默认入参必须真的是 PROXIES（不然生产上筛的是一张空表）。
  assert.deepEqual(benchmarkProxies(), benchmarkProxies(PROXIES));
  assert.ok(benchmarkProxies().length > 0);
});

test('体积那一项**不进**存档（它是确定性的量，该用预算判）', () => {
  assert.ok(
    !benchmarkProxies().some((proxy) => proxy.id === 'frontend-assets'),
    'frontend-assets 进了回归存档 —— 而 fresh clone 没有 dist，基线会缺一项',
  );
  assert.ok(PROXIES.some((proxy) => proxy.id === 'frontend-assets'), '它应当还在 PROXIES 里');
});

// ---------------------------------------------------------------------------
// 读存档
// ---------------------------------------------------------------------------

test('存档不在 ⇒ 返回 null（首次记录，不是错误）', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-none-'));
  assert.equal(readBaseline(join(root, 'baseline.json')), null);
  cleanupTemp(root);
});

test('存档坏掉 ⇒ 抛，而不是拿半份数据去比', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-bad-'));
  const path = join(root, 'baseline.json');
  writeFileSync(path, '{ not json', 'utf8');
  assert.throws(() => readBaseline(path), /不是合法 JSON/);
  writeFileSync(path, JSON.stringify({ version: 99, env: {}, metrics: {} }), 'utf8');
  assert.throws(() => readBaseline(path), /只认 1/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// --print
// ---------------------------------------------------------------------------

test('`--print` 打印存档内容，退出码 0，不跑基准', () => {
  const baseline = baselineWith({ 'parse-1mb': entry(123.4567, 6) });
  const root = makeRepo({ baseline });
  const { code, text } = runMain(['--print'], { cwd: root });
  assert.equal(code, 0);
  assert.match(text, /"parse-1mb"/);
  assert.match(text, /123\.4567/);
  assert.ok(!text.includes('跑基准中'), '--print 不该跑基准');
  cleanupTemp(root);
});

test('`--print` 在存档不存在时说清"用 --write"', () => {
  const root = makeRepo();
  const { code, text } = runMain(['--print'], { cwd: root });
  assert.equal(code, 0);
  assert.match(text, /没有基线/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// 三条出口
// ---------------------------------------------------------------------------

test('同机、容差内 ⇒ 退出码 0，且报告里 comparable=yes', () => {
  const root = makeRepo({ baseline: baselineWith() });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 0);
  // 分母是**基准数**（4），不是写死的 2 —— 加第五个基准时这条不会变成假红。
  assert.match(text, /comparable=yes unguarded=0\/4/);
  assert.match(text, /没有超过容差的回归/);
  cleanupTemp(root);
});

test('⚠️ 同机、超容差 ⇒ 退出码 1，并点名是哪一项、超了多少', () => {
  const root = makeRepo({ emitted: { 'parse-1mb': 200 }, baseline: baselineWith() });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 1);
  assert.match(text, /✗ 1 项未达标/);
  assert.match(text, /parse-1mb：p50 100\.000 ms → 200\.000 ms（\+100\.0%，容差 15%）/);
  // ⚠️ 红了还不够 —— **必须同时把"先重跑一次"这条协议打出来**。
  // 理由：这两个 Node 代理在机器受扰时会凭同一份代码涨 39%（实测），
  // 单次结果区分不了"真回归"与"机器被占"。一条只喊"超容差"、不说这件事的
  // 门禁，下一个人红两次就会给它加 `|| true` —— 那正是本文件头警告的结局。
  assert.match(text, /先重跑一次/);
  cleanupTemp(root);
});

test('⚠️ 换了机器 ⇒ 退出码 0，但报告必须写明"没有任何硬判据生效"', () => {
  // 这是本门禁最容易被人误读的一处：`✓` 出现了，但第 3 层判据根本没生效。
  // 退出码 0 是对的（不可比 ⇒ 不判），**但输出必须把这件事说清**。
  const root = makeRepo({
    emitted: { 'parse-1mb': 300 },
    baseline: baselineWith({}, { machine: '别的机器' }),
  });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 0);
  assert.match(text, /comparable=no unguarded=4\/4/);
  assert.match(text, /没有任何硬判据生效/);
  assert.match(text, /unguarded=4\/4 —— 第 3 层判据没有生效/);
  cleanupTemp(root);
});

test('没有基线 ⇒ 退出码 0，但每项都是 no-baseline', () => {
  const root = makeRepo();
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 0);
  assert.match(text, /no-baseline 4/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// 基准自身的失败：第 1、2 层
// ---------------------------------------------------------------------------

test('⚠️ 基准自己报了失败 ⇒ 退出码 1，哪怕比值全在容差内', () => {
  // 第 1、2 层判据（缩放比、回归天花板）住在基准脚本里。它们红了而门禁说
  // "没有回归"，等于把真正的原因埋掉。
  const root = makeRepo({
    failures: ['缩放异常：全量 耗时涨了 4.20×'],
    baseline: baselineWith(),
  });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 1);
  assert.match(text, /缩放异常/);
  // ⚠️ 假仓库把同一份 `failures` 写进了**每一个**基准脚本，所以条数是脚本数 ——
  // 这个数字写成常量会让"加第三个基准"变成一条假红。
  assert.match(text, new RegExp(`✗ ${benchmarkProxies().length} 项未达标`));
  cleanupTemp(root);
});

test('⚠️ 基准的 JSON 里没有它该产出的那一项 ⇒ 红（不许静默跳过）', () => {
  // ⚠️ 这条是**突变验证逼出来的真缺口**：`collect` 里 `entry === undefined`
  // 那一支原本**一次都没走到过**（每个用例都把两项都产出）。把它换成裸的
  // `continue` 之后，门禁**完全静默**，而且两条路都没有症状：
  //   * 基线里有这一项 ⇒ 只报 `missing-now`，而那一档**只报不判**（退出码 0）；
  //   * 基线里没有（首次记录）⇒ 这一项**从存档里直接消失**，一行字都没有。
  // 而真实原因恰恰是本脚本最该喊出来的那件事：**基准改了度量口径、或者 id 被改名**
  // —— 门禁从此对那一项永远失明。
  const root = makeRepo({
    emitted: { 'parse-1mb': null }, // `null` = 这一项不产出（夹具的"缺项"写法）
    baseline: baselineWith(),
  });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 1, '基准少产出一项，门禁不许绿');
  assert.match(text, /的 JSON 里没有 parse-1mb/);
  assert.match(text, /度量口径变了/);
  // 反向：它**不是**靠 `missing-now` 红的 —— 把这一档升成硬失败之前先看清楚，
  // 否则这条用例会悄悄变成"其实测的是另一件事"（工作约定 3）。
  assert.match(text, /missing-now/, 'missing-now 只报不判，红的理由必须是 benchFailures');
  assert.match(text, /✗ 1 项未达标/);
  cleanupTemp(root);
});

test('⚠️ 基准异常退出却没报失败项 ⇒ 也要红（疑似崩了）', () => {
  // 这条堵的是"退出码被忽略"那个洞：`runBench` **刻意不看退出码**
  // （否则基准红一次会变成"取不到数据"）。代价是非零码就没人看了 ——
  // 所以必须单独补一条"非零码 + 零失败项 = 异常"。
  const root = makeRepo({
    exitCode: 7,
    baseline: baselineWith(),
  });
  const { code, text } = runMain([], { cwd: root });
  assert.equal(code, 1);
  assert.match(text, /退出码 7 结束，却没有报告任何失败项/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// --write
// ---------------------------------------------------------------------------

test('`--write` 落盘，且落下去的内容能被读回来', () => {
  const root = makeRepo({ emitted: { 'parse-1mb': 77.5, 'sort-1000': 0.5 } });
  const path = join(root, 'tests', 'perf', 'baseline.json');
  const { code, text } = runMain(['--write'], { cwd: root });
  assert.equal(code, 0);
  assert.match(text, /已写入/);
  assert.ok(existsSync(path), '基线文件没落盘');

  const written = readBaseline(path);
  assert.equal(written.metrics['parse-1mb'].p50, 77.5);
  assert.equal(written.env.machine, currentEnv().machine);
  cleanupTemp(root);
});

test('⚠️ 基准报失败时 `--write` 必须**一个字都不写**', () => {
  // 这条是本文件最值钱的一条。第一版是"先写后查"：文件已经落盘、退出码才变红。
  // 后果是**坏测量被固化成正常水位**，之后所有回归都被它掩盖 ——
  // 而那个文件长得完全正常。
  const root = makeRepo({
    failures: ['结构核对失败：解析疑似被截断'],
  });
  const path = join(root, 'tests', 'perf', 'baseline.json');
  const { code, text } = runMain(['--write'], { cwd: root });
  assert.equal(code, 1);
  assert.match(text, /一个字都没写/);
  assert.equal(existsSync(path), false, '坏测量被写进基线了');
  cleanupTemp(root);
});

test('`--write` 会覆盖旧基线（这是它的用途）', () => {
  const root = makeRepo({
    emitted: { 'parse-1mb': 42, 'sort-1000': 0.5 },
    baseline: baselineWith({ 'parse-1mb': entry(9999, 0) }),
  });
  const path = join(root, 'tests', 'perf', 'baseline.json');
  assert.equal(readBaseline(path).metrics['parse-1mb'].p50, 9999);

  const { code } = runMain(['--write'], { cwd: root });
  assert.equal(code, 0);
  assert.equal(readBaseline(path).metrics['parse-1mb'].p50, 42);
  cleanupTemp(root);
});

test('⚠️ `--write` 拒绝写到自己守的仓库之外', () => {
  // 这条是从一次**真实事故**里补出来的：当时 `cwd` 与存档路径各自写死，
  // 假仓库的数字（`p50: 42`）被写进了**真** `baseline.json`，
  // 而它长得完全合法 —— `parseBaseline` 照过、`--print` 照打。
  // 那份假基线让第 3 层判据**永远报"快了 50%"、一次都没生效**。
  // 所以这里要求这条路是**做不到**的，不只是"没人测到"。
  const root = makeRepo({ emitted: { 'parse-1mb': 100, 'sort-1000': 1 } });
  const outside = join(tmpdir(), `mbb-outside-${String(process.pid)}.json`);

  assert.throws(
    () => runMain(['--write', '--baseline', outside], { cwd: root }),
    /只许写进/,
  );
  assert.equal(existsSync(outside), false, '拒绝之后还写出了文件');

  // 同一个口子也走 `io.baselinePath`（测试用的注入点），别只堵 argv。
  assert.throws(
    () => runMain(['--write'], { cwd: root, baselinePath: outside }),
    /只许写进/,
  );
  assert.equal(existsSync(outside), false);
  cleanupTemp(root);
});

test('⚠️ 跑假仓库的 `--write` 不许动真仓库的基线（事故的直接判据）', () => {
  // 上一条堵的是"路径逃出去"，这条盯的是**结果**：真仓库那份文件
  // 跑完之后必须一个字节都没变。两者都要有 —— 路径判据可能被绕过
  // （比如有人给 `baselinePathIn` 加了相对路径拼接），而字节比对不会。
  const realPath = join(REPO_ROOT, 'tests', 'perf', 'baseline.json');
  const before = existsSync(realPath) ? readFileSync(realPath, 'utf8') : null;

  const root = makeRepo({ emitted: { 'parse-1mb': 42, 'sort-1000': 0.5 } });
  const { code } = runMain(['--write'], { cwd: root });
  assert.equal(code, 0, '假仓库自己应当写成功');

  const after = existsSync(realPath) ? readFileSync(realPath, 'utf8') : null;
  assert.equal(after, before, '真仓库的 baseline.json 被假仓库的数字改动了');
  // 顺带确认它写进了**假仓库**（不然上一条断言可能是"两边都没写"）。
  assert.equal(readBaseline(join(root, 'tests', 'perf', 'baseline.json')).metrics['parse-1mb'].p50, 42);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// 选项
// ---------------------------------------------------------------------------

test('`--baseline <path>` 能换一份基线来比', () => {
  const root = makeRepo({ emitted: { 'parse-1mb': 200, 'sort-1000': 1 } });
  const other = join(root, 'other.json');
  writeFileSync(
    other,
    serializeBaseline(baselineWith({ 'parse-1mb': entry(100, 0), 'sort-1000': entry(1, 0) })),
    'utf8',
  );

  const { code, text } = runMain(['--baseline', other], { cwd: root });
  assert.equal(code, 1);
  assert.match(text, /parse-1mb/);
  cleanupTemp(root);
});

test('`--baseline` 后面没跟路径 ⇒ 抛（不许静默取到下一个选项）', () => {
  const root = makeRepo();
  assert.throws(() => runMain(['--baseline', '--write'], { cwd: root }), /后面要跟一个路径/);
  assert.throws(() => runMain(['--baseline'], { cwd: root }), /后面要跟一个路径/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// 基准取不到数据 ⇒ 抛，不静默跳过
// ---------------------------------------------------------------------------

test('基准没产出 JSON 段 ⇒ 抛，并把 stdout / stderr 尾部带出来', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-silent-'));
  mkdirSync(join(root, 'tests', 'perf'), { recursive: true });
  for (const proxy of benchmarkProxies()) {
    writeFileSync(join(root, proxy.script), `process.stderr.write('boom\\n');\n`, 'utf8');
  }
  assert.throws(() => runMain([], { cwd: root }), /没有产出 <<<PERF-JSON>>> 段/);
  cleanupTemp(root);
});

test('基准的 JSON 段缺 `metrics` ⇒ 抛', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-shape-'));
  mkdirSync(join(root, 'tests', 'perf'), { recursive: true });
  for (const proxy of benchmarkProxies()) {
    writeFileSync(
      join(root, proxy.script),
      `process.stdout.write('<<<PERF-JSON>>>\\n{"script":"x"}\\n<<<END-PERF-JSON>>>\\n');\n`,
      'utf8',
    );
  }
  assert.throws(() => runMain([], { cwd: root }), /缺 metrics 对象/);
  cleanupTemp(root);
});

test('⚠️ 基准的 JSON 段缺 `failures` ⇒ 抛（这条以前**一次都没走到过**）', () => {
  // ⚠️ **这条是突变验证逼出来的**。原来这两个形状合在一条用例里，做法是
  // "第一个壳缺 metrics、其余壳缺 failures" —— 而 `collect` 是**按顺序**跑的，
  // 第一个壳就抛了 ⇒ **后面那个 `failures` 检查一次都没执行过**，
  // 把它整段删掉全套不红（当时 116 条）。
  // 后果很实在：基准自己报的失败（第 1、2 层判据的结果）会**无声地**传过来 ——
  // 正是 `regression.mjs` 文件头点名要避免的那种"取不到数据"的埋雷。
  // 所以两个形状**各自一个临时仓库**，谁都不挡谁。
  const root = mkdtempSync(join(tmpdir(), 'mbb-shape2-'));
  mkdirSync(join(root, 'tests', 'perf'), { recursive: true });
  for (const proxy of benchmarkProxies()) {
    writeFileSync(
      join(root, proxy.script),
      `process.stdout.write('<<<PERF-JSON>>>\\n{"script":"x","metrics":{}}\\n<<<END-PERF-JSON>>>\\n');\n`,
      'utf8',
    );
  }
  assert.throws(() => runMain([], { cwd: root }), /failures 应当是数组/);
  cleanupTemp(root);
});

// ---------------------------------------------------------------------------
// invokedDirectly：符号链接那个坑
// ---------------------------------------------------------------------------

test('⚠️ 通过符号链接执行时，主流程照样要跑起来', () => {
  // 这是 `invokedDirectly()` 里那个 `realpathSync` 的**唯一**理由，也是最难
  // 靠读代码发现的一处：`argv[1]` 在符号链接下是**未归一化**的那条路径，
  // 而 `import.meta.url` 是归一化之后的。不比就永远不相等 ⇒
  // 门禁**静默空转并退出 0**（什么都不打印、什么都不判）。
  //
  // 用例的做法：把真脚本软链到临时目录里执行 `--print`，断言**有输出**。
  // 没有 realpathSync 的话输出会是空的、退出码却是 0 —— 正是那个静默失效。
  const root = mkdtempSync(join(tmpdir(), 'mbb-link-'));
  const link = join(root, 'linked.mjs');
  symlinkSync(SCRIPT_PATH, link);

  const result = spawnSync(process.execPath, [link, '--print'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, `退出码 ${String(result.status)}：${result.stderr}`);
  assert.ok(
    (result.stdout ?? '').length > 0,
    '符号链接下主流程没跑 —— invokedDirectly 的 realpathSync 掉了？',
  );
  // `--print` 在真仓库上会打印那份基线（`"version": 1` 开头），或者在没有它时
  // 说一句"没有基线"。两种都算跑起来了；**空输出**才算没跑。
  assert.match(result.stdout, /"version"|没有基线/);
  cleanupTemp(root);
});

test('`invokedDirectly` 在 argv[1] 缺失时返回 false（不抛）', () => {
  // 被 `node -e "import('./regression.mjs')"` 这类方式加载时 argv[1] 可能不存在。
  // 抛错会让"只是想 import 一下"变成崩。
  const saved = process.argv[1];
  try {
    process.argv[1] = undefined;
    assert.equal(invokedDirectly(), false);
  } finally {
    process.argv[1] = saved;
  }
});

test('`invokedDirectly` 在被 import 时返回 false（这正是测试能跑的原因）', () => {
  // 本文件 import 了 `regression.mjs` 而没有触发它的主流程 ——
  // 如果这条坏了，`node --test` 会在 import 阶段就跑一遍基准。
  assert.equal(invokedDirectly(), false);
  assert.notEqual(process.argv[1], SCRIPT_PATH);
});

// ---------------------------------------------------------------------------
// 真仓库的存档：它必须在，而且是当前格式
// ---------------------------------------------------------------------------

test('仓库里真的有一份格式正确的基线', () => {
  // 基线**进版本控制**：否则每次 CI 都是"没有基线"，第 3 层判据永远没牙。
  const baseline = readBaseline(join(REPO_ROOT, 'tests', 'perf', 'baseline.json'));
  assert.notEqual(baseline, null, 'tests/perf/baseline.json 不在 —— 回归门禁会永远没牙');
  assert.deepEqual(
    Object.keys(baseline.metrics).sort(),
    benchmarkProxies()
      .map((proxy) => proxy.id)
      .sort(),
    '基线里的指标与 benchmarkProxies() 对不上',
  );
  // 基线的机器要与……不比。它可能来自另一台机器，那时判据只报不判 ——
  // 这是**设计**，不是缺陷。这里只要求它带齐环境字段。
  for (const field of ['platform', 'arch', 'machine', 'node', 'recordedAt']) {
    assert.ok(baseline.env[field], `基线缺 ${field}`);
  }
  // 每一条都要有地板（不然比较会退化成纯比值）。
  for (const [id, metric] of Object.entries(baseline.metrics)) {
    assert.ok(metric.floor > 0, `${id} 的 floor 是 0 —— 亚毫秒抖动会被报成回归`);
  }
  // 顺带核一下它是**真的** JSON 文件（不是被人手写进来的半份）。
  assert.ok(readFileSync(join(REPO_ROOT, 'tests', 'perf', 'baseline.json'), 'utf8').endsWith('\n'));
});
