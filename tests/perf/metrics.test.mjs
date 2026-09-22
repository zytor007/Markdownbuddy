#!/usr/bin/env node
/**
 * `metrics.mjs`（§6.3 九项门槛的唯一真源）的测试。
 *
 *     node --test tests/perf/*.test.mjs
 *
 * ## 这份表为什么值得专门测
 *
 * 因为它是一张**账**。账的两种出错方式不对称：
 *
 * * **多一项**（把一条不存在的门槛写进来）→ 有人照着它去优化一个假目标。烦，但看得见。
 * * **少一项 / 改一项**（把 300ms 写成 500ms、把九项删成八项）→ 仓库里**没有任何症状**：
 *   门禁全绿、文档照旧、下一批的人以为"九项都覆盖了"。**这才是要防的。**
 *
 * 所以下面每一条都是把表里的值**另写死一次**（工作约定 18 —— 这个仓库已经在这条上
 * 撞过两次：T9d 的键位表、T11e 的定界符常量）。用例里的字面量是"我以为应该是这样"，
 * 表里的值是"代码实际是这样"，两者不一致就红。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  METRICS,
  PROXIES,
  WHERE,
  metricById,
  nodeMeasurable,
  proxyById,
  withoutProxy,
} from './metrics.mjs';

/** `docs/02-实施方案.md` —— §6.3 那张表的出处。 */
const SPEC = fileURLToPath(new URL('../../docs/02-实施方案.md', import.meta.url));

/**
 * §6.3 那张表，**逐字**抄一遍。
 *
 * ⚠️ 这份拷贝是**故意**的：它让"有人改了表里的值"变成一条会红的用例。
 * 直接 `import { METRICS }` 然后拿它自己跟自己比，等于没测。
 */
const FROZEN = [
  ['first-screen-1mb', '1MB / 2万行 首屏渲染', 300, 'ms', 'max'],
  ['open-10mb', '10MB 文档打开', 1500, 'ms', 'max'],
  ['scroll-fps-10mb', '滚动帧率（10MB）', 55, 'fps', 'min'],
  ['input-latency', '输入延迟', 16, 'ms', 'max'],
  ['sort-1000-rows', '1000 行表格排序', 50, 'ms', 'max'],
  ['mermaid-30-nodes', 'Mermaid 30 节点渲染', 100, 'ms', 'max'],
  ['cold-start', '冷启动', 500, 'ms', 'max'],
  ['installer-size', '安装包体积', 15, 'MB', 'max'],
  ['idle-memory', '空闲内存', 120, 'MB', 'max'],
];

// ---------------------------------------------------------------------------
// 条数与身份：这是整份表存在的理由
// ---------------------------------------------------------------------------

test('恰好九项，id 与顺序都冻结', () => {
  assert.equal(METRICS.length, 9, `§6.3 是九项，现在是 ${METRICS.length} 项`);
  assert.deepEqual(
    METRICS.map((metric) => metric.id),
    FROZEN.map((row) => row[0]),
    'id 列表变了 —— 改 id 会让历史基线全部失效，加项要先想清楚是不是真属于 §6.3',
  );
});

test('每项的场景名 / 门槛 / 单位 / 方向逐字一致', () => {
  for (const [id, scenario, budget, unit, direction] of FROZEN) {
    const metric = metricById(id);
    assert.equal(metric.scenario, scenario, `${id} 的场景名被改了`);
    assert.equal(metric.budget, budget, `${id} 的门槛被改成 ${metric.budget}（应为 ${budget}）`);
    assert.equal(metric.unit, unit, `${id} 的单位被改了`);
    assert.equal(metric.direction, direction, `${id} 的方向被改了`);
  }
});

test('只有滚动帧率是"不许低于"，其余八项都是"不许超过"', () => {
  // 单独钉一次方向：把帧率写成 `max` 会让"帧率 ≥ 55"变成"帧率 ≤ 55" ——
  // 一个**恰好反过来**的门槛，而且它照样会打印出一行看着很正常的结论。
  const minimums = METRICS.filter((metric) => metric.direction === 'min');
  assert.deepEqual(
    minimums.map((metric) => metric.id),
    ['scroll-fps-10mb'],
  );
});

test('九项的场景名真的出现在 docs/02 的 §6.3 里', () => {
  // 这条防的是"两边各写各的"：表里的场景名与验收条款脱钩之后，
  // 优化得再好也可能优化的不是条款里的那件事。
  const spec = readFileSync(SPEC, 'utf8');
  const section = spec.slice(spec.indexOf('### 6.3'));

  for (const metric of METRICS) {
    assert.ok(
      section.includes(`| ${metric.scenario} |`),
      `docs/02 §6.3 里找不到场景「${metric.scenario}」—— 表与条款脱钩了`,
    );
  }
});

test('九项的测量方式也都写在条款里', () => {
  const spec = readFileSync(SPEC, 'utf8');
  const section = spec.slice(spec.indexOf('### 6.3'));

  for (const metric of METRICS) {
    assert.ok(
      section.includes(metric.measurement),
      `${metric.id} 的测量方式「${metric.measurement}」不在 §6.3 里`,
    );
  }
});

test('门槛那一格的限定语单独一个字段，不并进"测量方式"', () => {
  // ⚠️ 这是抄表时**真的踩过一次**的坑：§6.3 里 Mermaid 那行是
  //   `| Mermaid 30 节点渲染 | < 100ms（Worker 内） | 微基准 |`
  // —— 「（Worker 内）」属于**门槛**那一格，测量方式那一格只有"微基准"三个字。
  // 把两者并起来写成「微基准（Worker 内）」之后，`measurement` 就在文档里
  // 找不到了（这条断言会红），而人眼扫过去**完全看不出问题**。
  const spec = readFileSync(SPEC, 'utf8');
  const section = spec.slice(spec.indexOf('### 6.3'));

  for (const metric of METRICS) {
    if (metric.budgetNote === null) {
      assert.ok(
        !metric.measurement.includes('（'),
        `${metric.id} 没有 budgetNote，测量方式里却带了括号限定：${metric.measurement}`,
      );
    } else {
      assert.ok(
        section.includes(`（${metric.budgetNote}）`),
        `${metric.id} 的门槛限定「（${metric.budgetNote}）」不在 §6.3 里`,
      );
      assert.ok(
        !metric.measurement.includes(metric.budgetNote),
        `${metric.id} 把门槛限定并进了测量方式 —— 抄表串格了`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 字段完整性
// ---------------------------------------------------------------------------

test('每项的字段齐、类型对，没有 undefined 混进来', () => {
  const strings = ['id', 'scenario', 'unit', 'direction', 'measurement', 'where'];
  for (const metric of METRICS) {
    for (const key of strings) {
      assert.equal(typeof metric[key], 'string', `${metric.id}.${key} 不是字符串`);
      assert.ok(metric[key].length > 0, `${metric.id}.${key} 是空串`);
    }
    assert.equal(typeof metric.budget, 'number', `${metric.id}.budget 不是数字`);
    assert.ok(Number.isFinite(metric.budget) && metric.budget > 0, `${metric.id}.budget 不是正数`);
    assert.ok(
      metric.direction === 'max' || metric.direction === 'min',
      `${metric.id}.direction 只能是 max / min`,
    );
    assert.ok(Object.values(WHERE).includes(metric.where), `${metric.id}.where 不认识：${metric.where}`);
    // `proxy` 与 `blockedBy` 允许是 null，但**必须显式写出来**（漏字段与写 null 是两件事）。
    assert.ok('proxy' in metric, `${metric.id} 缺 proxy 字段`);
    assert.ok('blockedBy' in metric, `${metric.id} 缺 blockedBy 字段`);
  }
});

test('⚠️ where=node ⟺ blockedBy=null，且 node 项必须已有替代指标', () => {
  // 这条把"量得了"与"量不了"的分界钉死。三种错法都会让它红：
  // ① 把一项本该要真机的写成 `node`（于是它**看起来**已覆盖，其实没有脚本）
  // ② 把一项能本机量的写成 `browser`（于是它被划走、进"等真机"清单）
  // ③ 声明能本机量却不给替代指标（那就是"没量"与"量不了"又混在一起了）
  for (const metric of METRICS) {
    if (metric.where === WHERE.NODE) {
      assert.equal(metric.blockedBy, null, `${metric.id} 说能在裸 Node 量，却又列了 blockedBy`);
      assert.notEqual(metric.proxy, null, `${metric.id} 说能在裸 Node 量，却没有替代指标 —— 那就是没量`);
    } else {
      assert.equal(typeof metric.blockedBy, 'string', `${metric.id} 不能在裸 Node 量，必须写清缺什么`);
      assert.ok(metric.blockedBy.length > 10, `${metric.id} 的 blockedBy 太短，说不出缺什么`);
    }
  }
});

test('恰好一项能在裸 Node 里如实量', () => {
  // 本仓今天只有一条纯计算路径（表格排序）够格 —— 解析建树那一项也**不够格**：
  // 它只是首屏的**下界**，所以它的 `where` 是 `browser`、靠 `proxy` 提供抓手。
  // 这个集合变大是**好消息**（说明又有一条路能在本机量了），
  // 但必须是有人**明确**把它从 `browser` 挪过来的结果，不能是手滑。
  assert.deepEqual(
    nodeMeasurable().map((metric) => metric.id),
    ['sort-1000-rows'],
  );
});

test('今天还没有替代指标的条款恰好四项', () => {
  // 同样单独钉一次：这个集合**变小**是好消息（又一项有抓手了），
  // **变大**意味着有人把一个能在本机量的条款划走了。
  // T12b 让 `open-10mb` / `scroll-fps-10mb` 从这里毕业（六项 → 四项）。
  const ids = withoutProxy().map((metric) => metric.id);
  assert.deepEqual(ids, [
    'input-latency',
    'mermaid-30-nodes',
    'cold-start',
    'idle-memory',
  ]);
});

// ---------------------------------------------------------------------------
// 替代指标
// ---------------------------------------------------------------------------

test('每个替代指标都指向一条真条款，且反向也对得上', () => {
  for (const proxy of PROXIES) {
    const metric = metricById(proxy.metricId); // 取不到会抛
    assert.equal(metric.proxy, proxy.id, `${proxy.id} 与 ${metric.id}.proxy 对不上`);
  }
  // 反向：条款里声明的 proxy 必须真的存在于 PROXIES。
  for (const metric of METRICS) {
    if (metric.proxy !== null) {
      assert.equal(proxyById(metric.proxy).metricId, metric.id, `${metric.proxy} 的归属不对`);
    }
  }
});

test('⚠️ 每个基准代理的 id 都真的写在它那个脚本里', () => {
  // 这条**只保证"字面量出现过"**，不保证"脚本会产出它" —— 后者由
  // `regression.mjs` 的 `collect` 在真跑时兜底（"的 JSON 里没有 xxx（度量口径变了？）"，
  // 有专门的用例钉着）。两条判据管的是**不同的事**：
  // 这一条在**毫秒级**发现"改了一边"，那一条要跑完 10MB 基准（十几秒）才发现。
  for (const proxy of PROXIES.filter((item) => item.script.endsWith('.bench.mjs'))) {
    const source = readFileSync(fileURLToPath(new URL(`../../${proxy.script}`, import.meta.url)), 'utf8');
    assert.ok(
      source.includes(`'${proxy.id}':`),
      `${proxy.script} 里找不到 '${proxy.id}': —— id 只改了一边，门禁会报"度量口径变了"`,
    );
  }
});

test('替代指标必须说清它是"下界"还是"必要条件"', () => {
  // 这一条是本文件里最要紧的一条。`bounds` 决定了一个超标数字意味着什么：
  //   * `lower`     —— 条款的真实值**不会低于**它 ⇒ 它超标，条款必然超标
  //   * `necessary` —— 它是条款成立的**必要条件** ⇒ 它超标，条款必然不成立
  // 两者都**不能**反过来读（"它没超标 ⇒ 条款达标"是错的）。不写清的话，
  // "解析 90ms"会被当成"首屏 90ms"用。
  for (const proxy of PROXIES) {
    assert.ok(
      proxy.bounds === 'lower' || proxy.bounds === 'necessary',
      `${proxy.id}.bounds 只能是 lower / necessary，现在是 ${proxy.bounds}`,
    );
    assert.equal(typeof proxy.script, 'string');
    assert.ok(proxy.script.endsWith('.mjs'), `${proxy.id}.script 应当是个脚本`);
    assert.equal(typeof proxy.label, 'string');
    assert.ok(proxy.label.length > 8, `${proxy.id}.label 太短`);
  }
});

test('⚠️ 每一项的 `bounds` 到底是哪一档，逐字冻结（工作约定 18）', () => {
  // ⚠️ **这条是突变验证逼出来的**：上面那条只断言"是这两个字符串之一"，
  // 于是把 `lower` 改成 `necessary` **全套不红（当时 116 条）** —— 而那是一次
  // **语义翻转**：它把"超标 ⇒ 条款必然超标"悄悄换成了"超标 ⇒ 条款必然不成立"，
  // 读报告的人会得出完全相反的结论。
  // 常量的**值**必须另写死一次（工作约定 18），否则断言与常量一起动。
  const FROZEN_BOUNDS = {
    'parse-1mb': 'lower',
    'sort-1000': 'lower',
    'parse-10mb': 'lower',
    'viewport-frame-10mb': 'necessary',
    'frontend-assets': 'necessary',
  };
  assert.deepEqual(
    Object.fromEntries(PROXIES.map((proxy) => [proxy.id, proxy.bounds])),
    FROZEN_BOUNDS,
    '有代理的 bounds 变了 —— 改它等于改"超标意味着什么"，要单独说明理由',
  );
  // 反向：冻结表不许漏项（少写一项会让"新增代理"绕过这条判据）。
  assert.deepEqual(
    Object.keys(FROZEN_BOUNDS).sort(),
    PROXIES.map((proxy) => proxy.id).sort(),
  );
});

test('只报不判的替代指标必须写清理由', () => {
  // 工作约定 5 的另一面：一个"只报不判"的项，如果不说清为什么，
  // 下一批的人会以为它是漏了。反过来，说清了理由的"只报不判"是**有意的设计**。
  for (const proxy of PROXIES) {
    if (proxy.hard) {
      assert.equal(proxy.softReason, null, `${proxy.id} 会抛错，不该有 softReason`);
    } else {
      assert.equal(typeof proxy.softReason, 'string', `${proxy.id} 只报不判，必须写清理由`);
      assert.ok(proxy.softReason.length > 10, `${proxy.id} 的 softReason 太短`);
    }
  }
});

test('⚠️ 进比值比较的替代指标必须写清自己的跑间重现性', () => {
  // 这条是**从一次误判里补出来的**：第 3 层判据（比值超 15% 即红）看着很硬，
  // 但它的牙口取决于这个代理自己有多稳。实测：机器安静时两个 Node 代理
  // 极差 4.8% / 7.6%（15% 有约 2 倍余量），而机器上有重活时同一份代码
  // 能涨 39% —— **单次结果区分不了这两种情况**。
  // 不把这个数字写在代理身上，下一个人就会以为"基线一比就准"。
  const bench = PROXIES.filter((proxy) => proxy.script.endsWith('.bench.mjs'));
  assert.equal(bench.length, 4, '进存档的基准代理数量变了，这条判据要跟着改');
  for (const proxy of bench) {
    assert.equal(typeof proxy.reproducibility, 'string', `${proxy.id} 没写跑间重现性`);
    assert.ok(proxy.reproducibility.length > 15, `${proxy.id} 的 reproducibility 太短`);
    // ⚠️ **这一句在 T12b 开工时不存在，是补回来的。**
    //
    // T12a 的突变脚本自检② 干的事就是"把这句话掏空 + 把百分数抹掉"，
    // 但 `metrics.test.mjs` **不在那份脚本的 `FILES` 名单里** ⇒ `restoreAll()`
    // 不还原它 ⇒ 掏空之后没人补回来，而半突变态被提交进了仓库（提交 `7fa21c1`）。
    // 后果：`assert.ok(length > 15)` 是**唯一**一道闸，而
    // `'安静机器 79.3–85.5ms'` 有 16 个字符 —— 抹掉百分数**照样绿**。
    // 也就是说 T12a 自检② 声称"只有它一个抓手"的那条抓手，其实当时已经没了。
    // 实测见 `docs/04` §3 T12b 的突变块。
    assert.match(proxy.reproducibility, /%/, `${proxy.id} 的 reproducibility 里要有一个百分数`);
  }
  // 反向：不进比值比较的项**不该**有这个字段 —— 有的话会让人以为它也要比值判。
  for (const proxy of PROXIES) {
    if (!proxy.script.endsWith('.bench.mjs')) {
      assert.equal(proxy.reproducibility, undefined, `${proxy.id} 不参与比值比较，不该有 reproducibility`);
    }
  }
});

// ---------------------------------------------------------------------------
// 查询函数：取不到必须抛
// ---------------------------------------------------------------------------

test('取不存在的条款 / 替代指标都抛错，不安静返回 undefined', () => {
  // 静默返回 `undefined` 的后果是：调用方 `metric.budget` 得到 `NaN`，
  // 比较 `x <= NaN` 恒为 false ⇒ **一项永远失败的判据**，
  // 或者更糟：`x >= NaN` 也恒 false，被当成"没有回归"。两种都不该发生。
  assert.throws(() => metricById('nope'), /没有这条性能条款/);
  assert.throws(() => proxyById('nope'), /没有这个替代指标/);
});

test('查询函数认得所有合法 id', () => {
  for (const metric of METRICS) {
    assert.equal(metricById(metric.id), metric);
  }
  for (const proxy of PROXIES) {
    assert.equal(proxyById(proxy.id), proxy);
  }
});
