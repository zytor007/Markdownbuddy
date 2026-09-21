/**
 * 性能基线：**存档 + 比值比较**的纯逻辑。裸 Node 可跑，零依赖。
 *
 * ## §6.3 那句"回归超过 15% 即失败"为什么不能直译
 *
 * 直译就是"绝对毫秒超了 15% 就红"。问题在于绝对毫秒**不是**被测代码的属性 ——
 * 它是"被测代码 × 这台机器 × 当时的负载"的联合分布。同一份代码在
 * 一台安静的本机与一台共享 CI runner 上可以差 3 倍以上，而这个差值
 * 与代码质量毫无关系。
 *
 * 后果不是"偶尔红一下"那么轻：**随机红的门禁一定会被绕过**，
 * 绕过的方式包括但不限于 `|| true`、加白名单、把阈值一次次抬高。
 * 那之后它就从"守门"退化成"装饰"。所以 `parse.bench.mjs` 从一开始就把
 * 绝对时间写成"只报不断"，只留两条机器无关的硬断言（缩放比、回归天花板）。
 *
 * 本文件把那句条款换成**它真正想说的事**：
 *
 * > 同一台机器、同一个 Node 上，这次比上次慢了 15% 以上 ⇒ 失败。
 *
 * 做法是把"上次"存档成 `tests/perf/baseline.json`（**进仓库**，带机器与运行时标注），
 * 然后量"本次 p50 / 基线 p50"这个**比值**。比值把机器差异大部分约掉了 ——
 * 慢机器上分子分母一起变大。
 *
 * ## 三档判定（这是本文件的核心）
 *
 * | 档 | 什么时候 | 会不会红 |
 * |---|---|---|
 * | **可比** | 机器 + 平台/架构 + Node 大版本**全部一致** | 会（超容差即红） |
 * | **不可比** | 上面任一项不同 | **不会**，只打印"换机器了，比值仅供参考" |
 * | **噪声** | 差值小于该项的 `floor` | 不会（0.02ms → 0.03ms 是 +50%，但它是抖动） |
 *
 * ⚠️ 第二档是本文件最容易写错的地方。**"不可比"不等于"没问题"** ——
 * 它意味着"这条判据今天没有牙"。所以报告里会把它单独计一档，
 * 而不是混进 `ok` 里假装守住了。
 *
 * ## 为什么"变快了"也不静默通过
 *
 * 因为它同样是一条**信号**：基线过期了。基线过期之后，那条"回归 15%"的判据
 * 会一路绿到底 —— 分子一直在涨，而分母停在很久以前。所以 `improved`
 * 不失败，但报告里会明确写"基线该重新记录了"，并且退出码里带一个**独立的**
 * 提示位（`staleCount`），让 CI 上的人看得见。
 *
 * ## 为什么不在这里 `process.exit`
 *
 * 工作约定 5 的同一条纪律：判据要能被**测试**。`process.exit` 会当场杀掉
 * 测试进程，于是"这条判据在坏输入上真的会红吗"永远没法验证。
 * 所以这里全部是**纯函数 + 返回值**，`fail()` 抛异常，退出码由 CLI 那一层
 * （`regression.mjs`）负责设置。
 */

import { spawnSync } from 'node:child_process';
import { arch, cpus, platform, release } from 'node:os';

/** 存档格式的版本。改了格式就抬它 —— 旧基线会被明确拒绝，而不是被误读。 */
export const BASELINE_VERSION = 1;

/**
 * 默认容差：**15%**，逐字来自 §6.3 的"性能回归超过 15% 即视为失败"。
 *
 * 写成常量而不是散在调用处，是为了让"这条 15% 从哪来"只有一个答案。
 */
export const DEFAULT_TOLERANCE = 0.15;

/**
 * 参与"可比性"判断的环境字段。
 *
 * ⚠️ **Node 只比大版本**（`v22.22.2` → `22`）。逐位比会让每次升级补丁版
 * 都把整份基线判成不可比 —— 而 V8 的小版本升级确实会动性能，
 * 逐位比等于**大部分时间都在不可比**，判据就白设了。大版本变了才重记。
 */
export const COMPARABLE_ENV_FIELDS = ['platform', 'arch', 'machine', 'nodeMajor'];

// ---------------------------------------------------------------------------
// 环境与记录
// ---------------------------------------------------------------------------

/**
 * 取本机标识。
 *
 * `machine` 用 CPU 型号字符串（macOS 上就是 `Apple M2 Pro` 这类）。
 * 取不到时退化成 `platform + arch + 核心数` —— **不许**退化成空串：
 * 空串会让两台不同的机器都"不可比"变成"可比"（两边都是 `''`），
 * 那是把判据反过来装。
 */
export function currentEnv(now = () => new Date().toISOString()) {
  let machine = '';
  try {
    const [first] = cpus();
    machine = first?.model?.trim() ?? '';
  } catch {
    machine = '';
  }
  if (machine === '') {
    machine = `${platform()}/${arch()}/${String(safeCpuCount())}`;
  }

  return {
    platform: platform(),
    arch: arch(),
    machine,
    osRelease: release(),
    node: process.version,
    nodeMajor: process.version.replace(/^v/, '').split('.')[0] ?? '',
    recordedAt: now(),
  };
}

function safeCpuCount() {
  try {
    return cpus().length;
  } catch {
    return 0;
  }
}

/**
 * 把若干条测量记录打包成一份存档。
 *
 * `metrics` 是一个 `id → { unit, p50, min, p95, max, floor }` 的普通对象。
 * 校验在这里做（而不是在比较时），因为**坏记录存进仓库之后会污染所有后续比较** ——
 * 那时再报错，已经没人知道它是什么时候坏的了。
 */
export function makeRecord({ env, metrics }) {
  if (env === undefined || env === null) {
    throw new Error('makeRecord 需要 env');
  }
  if (metrics === undefined || metrics === null || typeof metrics !== 'object') {
    throw new Error('makeRecord 需要 metrics 对象');
  }

  const checked = {};
  for (const [id, entry] of Object.entries(metrics)) {
    checked[id] = checkEntry(id, entry);
  }

  return {
    version: BASELINE_VERSION,
    env,
    metrics: checked,
  };
}

/** 一条测量记录的校验。**每一条都抛错而不是纠正** —— 静默修补过的数字没法追溯。 */
function checkEntry(id, entry) {
  if (entry === null || typeof entry !== 'object') {
    throw new Error(`${id}：记录必须是对象`);
  }
  if (typeof entry.unit !== 'string' || entry.unit === '') {
    throw new Error(`${id}：缺 unit`);
  }
  const numbers = ['p50', 'min', 'p95', 'max'];
  for (const key of numbers) {
    const value = entry[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`${id}.${key} 必须是非负有限数，收到 ${String(value)}`);
    }
  }
  if (entry.min > entry.p50 || entry.p50 > entry.max) {
    throw new Error(`${id}：min ≤ p50 ≤ max 不成立（${entry.min} / ${entry.p50} / ${entry.max}）`);
  }
  // `floor` 是"低于这个绝对差值就是噪声"的线。缺了它，比较函数会退化成
  // 纯比值 —— 于是 0.02ms → 0.03ms 这种抖动会被报成 +50% 的回归。
  const floor = entry.floor;
  if (typeof floor !== 'number' || !Number.isFinite(floor) || floor < 0) {
    throw new Error(`${id}.floor 必须是非负有限数（低于它的差值算噪声），收到 ${String(floor)}`);
  }
  return {
    unit: entry.unit,
    p50: entry.p50,
    min: entry.min,
    p95: entry.p95,
    max: entry.max,
    floor,
  };
}

/** 解析一份存档。**格式不对就抛**（宁可红，也不要拿半份数据去比）。 */
export function parseBaseline(text, source = '<memory>') {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} 不是合法 JSON：${error.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${source} 的顶层应当是对象`);
  }
  if (parsed.version !== BASELINE_VERSION) {
    throw new Error(
      `${source} 的存档版本是 ${String(parsed.version)}，本工具只认 ${BASELINE_VERSION}` +
        ' —— 用 `--write` 重新记录一份，别手改。',
    );
  }
  // 走一遍 `makeRecord` 的校验：存档里的数字也要满足同一套不变量，
  // 否则"有人手改基线把一条回归抹平"是可能的。
  return makeRecord({ env: parsed.env, metrics: parsed.metrics });
}

/** 存档序列化。**排序输出** —— 否则每次 `--write` 都产生一大片无意义 diff。 */
export function serializeBaseline(record) {
  const ids = Object.keys(record.metrics).sort();
  const metrics = {};
  for (const id of ids) {
    const entry = record.metrics[id];
    metrics[id] = {
      unit: entry.unit,
      p50: round(entry.p50),
      min: round(entry.min),
      p95: round(entry.p95),
      max: round(entry.max),
      floor: entry.floor,
    };
  }
  return `${JSON.stringify({ ...record, metrics }, null, 2)}\n`;
}

/** 保留 4 位小数 —— 再多的位数是噪声，进 git 之后只会让 diff 变脏。 */
function round(value) {
  return Math.round(value * 10_000) / 10_000;
}

// ---------------------------------------------------------------------------
// 可比性
// ---------------------------------------------------------------------------

/**
 * 两份环境能不能比。
 *
 * 返回**不一致的字段清单**（空数组 = 可比）。返回清单而不是布尔值，
 * 是为了让报告能说清"差在哪" —— "机器不一样"这句话没法让人判断
 * 该不该重记基线，`machine: Apple M2 Pro → Intel i7-9750H` 可以。
 */
export function envDifferences(current, baseline) {
  const differences = [];
  for (const field of COMPARABLE_ENV_FIELDS) {
    const left = current?.[field];
    const right = baseline?.[field];
    if (left !== right) {
      differences.push({ field, current: left, baseline: right });
    }
  }
  return differences;
}

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------

/**
 * 判定一档。这九个字符串是**稳定契约**（用例逐字钉住）——
 * 多一个少一个都会让"这条判据今天有没有牙"这个问题失去答案。
 */
export const VERDICT = {
  OK: 'ok',
  REGRESSED: 'regressed',
  IMPROVED: 'improved',
  /** 基线里没有这项（新加的指标）⇒ 只报不判。 */
  NO_BASELINE: 'no-baseline',
  /** 基线里有、这次没量到 ⇒ 报告（可能是有人把基准删了）。 */
  MISSING_NOW: 'missing-now',
  /** 机器 / 平台 / 架构 / Node 大版本不一致 ⇒ 只报不判。 */
  INCOMPARABLE: 'incomparable',
  /** 差值在噪声地板以下 ⇒ 不判（不管比值多大）。 */
  NOISE: 'noise',
  /** 单位变了 ⇒ 比值没有意义，只报不判。 */
  UNIT_CHANGED: 'unit-changed',
};

/**
 * 比一次。
 *
 * `current` 与 `baseline` 都是 `{ env, metrics }`；`baseline` 可以是 `null`
 * （首次记录），此时每一条都是 `no-baseline`。
 */
export function compareToBaseline(current, baseline, options = {}) {
  // ⚠️ 只有 `undefined` 算"没传"。**`null` 要抛** —— 用 `??` 的话
  // `tolerance: null`（比如 `tolerance: config.tolerance` 而配置里是 null）
  // 会**静默**变成 15%，而调用方以为自己设了别的值。这正是本仓反复在防的
  // "静默兜底"：一个配错的容差看起来和一个配对的容差一模一样。
  const tolerance = options.tolerance === undefined ? DEFAULT_TOLERANCE : options.tolerance;
  if (!(typeof tolerance === 'number' && Number.isFinite(tolerance) && tolerance > 0)) {
    throw new Error(`tolerance 必须是正数，收到 ${String(tolerance)}`);
  }

  const differences = baseline === null ? [] : envDifferences(current.env, baseline.env);
  const comparable = baseline !== null && differences.length === 0;

  const ids = [
    ...new Set([...Object.keys(current.metrics), ...Object.keys(baseline?.metrics ?? {})]),
  ].sort();

  const rows = ids.map((id) => judgeOne(id, current, baseline, { comparable, tolerance }));

  const counts = {};
  for (const verdict of Object.values(VERDICT)) {
    counts[verdict] = 0;
  }
  for (const row of rows) {
    counts[row.verdict] += 1;
  }

  return {
    comparable,
    differences,
    tolerance,
    rows,
    counts,
    /**
     * ⚠️ **"不可比"的条数**。它不进 `counts`（`counts` 数的是判定），
     * 单独一个字段是因为它是**判据的牙口指标**：这一项等于行数时，
     * 这次运行**什么都没守住**。放在报告第一行打出来。
     */
    unguarded: comparable ? 0 : rows.filter((row) => row.verdict !== VERDICT.NO_BASELINE).length,
  };
}

function judgeOne(id, current, baseline, { comparable, tolerance }) {
  const now = current.metrics[id];
  const before = baseline?.metrics?.[id];

  if (now === undefined) {
    // 基线里有、这次没量到。**报告，不失败**：可能是这一项被有意从基准里
    // 摘掉了（比如那条路径被删了）。但"悄悄少了一项"必须看得见。
    return { id, verdict: VERDICT.MISSING_NOW, baseline: before ?? null, current: null, ratio: null, delta: null };
  }
  if (before === undefined) {
    return { id, verdict: VERDICT.NO_BASELINE, baseline: null, current: now, ratio: null, delta: null };
  }
  if (before.unit !== now.unit) {
    return {
      id,
      verdict: VERDICT.UNIT_CHANGED,
      baseline: before,
      current: now,
      ratio: null,
      delta: null,
    };
  }

  const delta = now.p50 - before.p50;
  const ratio = before.p50 === 0 ? null : now.p50 / before.p50;
  const base = { id, baseline: before, current: now, ratio, delta };

  if (!comparable) {
    return { ...base, verdict: VERDICT.INCOMPARABLE };
  }
  // 噪声地板：差值比 `floor` 还小就不判。**先判地板、再判比值** ——
  // 反过来的话 0.02ms → 0.03ms 会先被判成 +50% 回归。
  //
  // ⚠️ 用的是**本次**那一份 `now.floor`，不是基线里存的那份。理由：
  // `floor` 是"这条测量现在的噪声水平"，由**刚刚跑过的那个脚本**自己声明；
  // 用基线里那份的话，改了脚本的地板之后旧值会一直生效，而报告里看不出这件事。
  // 为了不让"有人把地板抬上去"变成静默操作，报告里把 `floor` 打出来了。
  if (Math.abs(delta) <= now.floor) {
    return { ...base, verdict: VERDICT.NOISE };
  }
  if (ratio !== null && ratio > 1 + tolerance) {
    return { ...base, verdict: VERDICT.REGRESSED };
  }
  if (ratio !== null && ratio < 1 - tolerance) {
    return { ...base, verdict: VERDICT.IMPROVED };
  }
  return { ...base, verdict: VERDICT.OK };
}

// ---------------------------------------------------------------------------
// 硬失败与报告
// ---------------------------------------------------------------------------

/**
 * 这次运行**会红**的那些。
 *
 * 只有 `regressed` 会红，而且只有"可比"时才可能出现 —— 这是本文件最重要的
 * 一条不变式：**不可比 ⇒ 一条硬失败都没有**。所以报告必须同时打出
 * `unguarded`，否则"零失败"会被读成"守住了"。
 */
export function hardFailures(report) {
  return report.rows
    .filter((row) => row.verdict === VERDICT.REGRESSED)
    .map((row) => {
      const percent = ((row.ratio - 1) * 100).toFixed(1);
      return (
        `${row.id}：p50 ${fmt(row.baseline.p50, row.baseline.unit)} → ` +
        `${fmt(row.current.p50, row.current.unit)}（+${percent}%，容差 ${(report.tolerance * 100).toFixed(0)}%）`
      );
    });
}

/** 基线该重记的那些（`improved` + `no-baseline`）。**不是失败**，是提示。 */
export function staleEntries(report) {
  return report.rows.filter(
    (row) => row.verdict === VERDICT.IMPROVED || row.verdict === VERDICT.NO_BASELINE,
  );
}

const fmt = (value, unit) => `${value.toFixed(3)} ${unit}`;

/**
 * 人看的报告。
 *
 * ⚠️ 第一行是 `comparable=... unguarded=...` 这种**机器可读的摘要**。
 * 与 `parse.bench.mjs` 的 `budget_status=...` 同款：CI 日志里 grep 得到，
 * 而人扫一眼也知道这次到底有没有牙。
 */
export function formatReport(report, { title = '性能回归' } = {}) {
  const lines = [];
  lines.push(`${title}（容差 ${(report.tolerance * 100).toFixed(0)}%）`);
  lines.push('='.repeat(78));
  lines.push(
    `comparable=${report.comparable ? 'yes' : 'no'} ` +
      `unguarded=${report.unguarded}/${report.rows.length} ` +
      `tolerance=${report.tolerance}`,
  );

  if (!report.comparable) {
    if (report.differences.length === 0) {
      lines.push('  没有基线 —— 用 `--write` 记录一份（本次每项都只报不判）。');
    } else {
      lines.push('  ⚠️ 与基线不可比，比值仅供参考，**本次没有任何硬判据生效**。差异：');
      for (const difference of report.differences) {
        lines.push(
          `    ${difference.field}: ${String(difference.baseline)} → ${String(difference.current)}`,
        );
      }
    }
  }

  lines.push('');
  lines.push(
    `${'指标'.padEnd(18)}${'基线 p50'.padStart(14)}${'本次 p50'.padStart(14)}` +
      `${'比值'.padStart(9)}${'地板'.padStart(10)}  判定`,
  );
  for (const row of report.rows) {
    const before = row.baseline === null ? '-' : fmt(row.baseline.p50, row.baseline.unit);
    const now = row.current === null ? '-' : fmt(row.current.p50, row.current.unit);
    const ratio = row.ratio === null ? '-' : `${row.ratio.toFixed(2)}×`;
    // 地板也打出来：它是"这条判据有多粗"的唯一线索，而它是可以被抬高的。
    // 不打出来的话，"有人把地板抬到吞掉容差"这件事在报告里完全看不见。
    const floor = row.current === null ? '-' : row.current.floor.toFixed(3);
    lines.push(
      `${row.id.padEnd(18)}${before.padStart(14)}${now.padStart(14)}` +
        `${ratio.padStart(9)}${floor.padStart(10)}  ${row.verdict}`,
    );
  }

  lines.push('');
  const summary = Object.entries(report.counts)
    .filter(([, count]) => count > 0)
    .map(([verdict, count]) => `${verdict} ${count}`)
    .join(' / ');
  lines.push(`汇总：${summary}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 跑基准
// ---------------------------------------------------------------------------

/**
 * 跑一个基准脚本、取回它的 `--json` 产物。
 *
 * ⚠️ 基准脚本**自己**会打印报告并可能以非零码退出（它有那两条机器无关的硬断言）。
 * 所以这里**不看退出码**，只看有没有产出可解析的 JSON —— 否则基准红一次，
 * 回归门禁会跟着报"取不到数据"，把真正的原因（基准自己红了）埋掉。
 * 退出码与 `payload.failures` 一起由调用方在报告里呈现。
 */
export function runBench(script, { cwd, node = process.execPath } = {}) {
  const result = spawnSync(node, [script, '--json'], {
    cwd,
    encoding: 'utf8',
    // 基准要跑十几秒（2 万行的解析 × 20 次迭代），默认超时不够。
    timeout: 10 * 60 * 1000,
  });

  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const exitCode = result.status ?? 1;

  const start = stdout.indexOf(JSON_OPEN);
  if (start < 0) {
    throw new Error(
      `${script} 没有产出 ${JSON_OPEN} 段（退出码 ${String(exitCode)}）\n` +
        `--- stdout 尾部 ---\n${stdout.slice(-1200)}\n--- stderr 尾部 ---\n${stderr.slice(-1200)}`,
    );
  }

  const rest = stdout.slice(start + JSON_OPEN.length);
  const end = rest.indexOf(JSON_CLOSE);
  if (end < 0) {
    throw new Error(`${script} 的 ${JSON_OPEN} 段没有闭合标记`);
  }

  let payload;
  try {
    payload = JSON.parse(rest.slice(0, end));
  } catch (error) {
    throw new Error(`${script} 的 JSON 段解析失败：${error.message}`);
  }

  if (payload === null || typeof payload !== 'object' || typeof payload.metrics !== 'object') {
    throw new Error(`${script} 的 JSON 段形状不对：缺 metrics 对象`);
  }
  if (!Array.isArray(payload.failures)) {
    // `failures` 必须是数组（可以是空数组）。缺了它，基准自己的硬断言红了
    // 就会**没有任何痕迹**地传到这里 —— 那正是"取不到数据"那种埋雷。
    throw new Error(`${script} 的 JSON 段形状不对：failures 应当是数组`);
  }

  return { payload, exitCode, stdout, stderr };
}

/** 与两个基准脚本里写的一致。改这里必须同时改那边 —— 用例钉住了这一点。 */
export const JSON_OPEN = '<<<PERF-JSON>>>';
export const JSON_CLOSE = '\n<<<END-PERF-JSON>>>';
