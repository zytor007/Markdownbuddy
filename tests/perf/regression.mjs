#!/usr/bin/env node
/**
 * 性能回归门禁 —— 把 §6.3 那句"回归超过 15% 即失败"变成**会红**的脚本。
 *
 *     node tests/perf/regression.mjs              # 跑基准 → 与基线比 → 超容差就红
 *     node tests/perf/regression.mjs --write      # 重新记录基线（换机器 / 有意优化之后）
 *     node tests/perf/regression.mjs --print      # 只打印基线内容，不跑基准
 *
 * ## 为什么"只在 CI 才跑的判据等于没跑过"这句话在这里尤其要紧
 *
 * 这个脚本的第一版设计（也是 `docs/05-T12` 里提醒过的那个）很容易写成
 * "CI 上跑一下，红了看一眼"。那条路的结局是确定的：**它红的时候没人能判断
 * 是真回归还是 runner 忙**，于是被加 `|| true`，然后永远绿。
 *
 * 所以本脚本的判据是**分层**的，而且每一层的牙口都写在报告第一行：
 *
 * | 层 | 判据 | 在哪 | 机器无关？ |
 * |---|---|---|---|
 * | 1 | 缩放比 ≤ 3×（输入翻倍） | 两个基准脚本**自己** | ✅ 是 |
 * | 2 | 绝对回归天花板（2000ms / 300ms） | 同上 | ✅ 是（余量 20 倍） |
 * | 3 | 比值回归 > 15% | **本脚本** | ❌ 否（只在同机同 Node 时有牙） |
 *
 * 第 3 层是本脚本新增的，也是唯一会被机器差异影响的一层。它不可比时
 * **一条硬判据都不会生效** —— 这个事实由 `unguarded=N/M` 打在报告第一行，
 * 不许静默。
 *
 * ## 判据的可测性（工作约定 5）
 *
 * `fail()` **抛异常**、退出码由 `main()` 返回、`invokedDirectly()` 的 `argv[1]`
 * 过 `realpathSync` —— 三条都是为了让这个脚本能被 `regression.test.mjs`
 * 直接 `import` 并断言"它在坏输入上真的会红"。写成 `process.exit` 的话，
 * 测试进程会当场被杀，那条断言永远写不出来。
 */

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROXIES } from './metrics.mjs';
import {
  DEFAULT_TOLERANCE,
  VERDICT,
  compareToBaseline,
  currentEnv,
  formatReport,
  hardFailures,
  makeRecord,
  parseBaseline,
  runBench,
  serializeBaseline,
  staleEntries,
} from './baseline.mjs';

/** 仓库根 —— 本文件在 `tests/perf/` 下。 */
export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** 存档位置。**进仓库**：否则每次 CI 都是"没有基线"，第 3 层永远没牙。 */
export const BASELINE_PATH = join(REPO_ROOT, 'tests', 'perf', 'baseline.json');

/**
 * 在某个仓库根下，存档该在哪。
 *
 * ⚠️ **`cwd` 与存档路径必须来自同一个地方。** 第一版里 `cwd` 是"门禁守哪个仓库"、
 * 存档却是写死的仓库根 —— 两者在真仓库里恰好相同，所以看不出问题；
 * 而用例一造**假仓库**就露了：`--write` 把假仓库的数字写进了**真仓库**的
 * `baseline.json`，把真基线覆盖掉了。这个缺陷在真实使用里永远不会出现，
 * 但它说明"两个该同源的路径各自写死"是错的。
 */
export function baselinePathIn(cwd) {
  return join(cwd, 'tests', 'perf', 'baseline.json');
}

/**
 * 由**基准脚本**产出、进存档的那些指标。
 *
 * ⚠️ 判据是 `script.endsWith('.bench.mjs')` 而不是"手写一个名单"：
 * 手写名单会在有人加第三个基准时**静默漏掉**它 —— 那个基准跑了、数字打印了、
 * 但没进存档，于是它的回归永远没人判。
 *
 * ⚠️ **`proxies` 这个入参是给判据用的，不是给生产用的。** 加它之前，
 * "不许手写名单"这条**没法测** —— 把实现换成按 `id` 写死两个名字，
 * 在当前这两项上**行为完全一样**（突变验证里它就是靠这一点逃逸的）。
 * 有了入参，用例可以喂一张**第三个基准 id 完全不同**的假清单，
 * 于是"漏掉第三个"这件事当场可测。（生产调用一律用默认值。）
 *
 * `frontend-assets`（体积）刻意**不在**这里：它是**确定性**的量，
 * 该用"预算"判（`bundle-size.mjs`），而不是"与上次的比值"判。
 * 而且 fresh clone 没有 `dist`，拿它进存档会让基线在某些机器上缺一项。
 */
export function benchmarkProxies(proxies = PROXIES) {
  return proxies.filter((proxy) => proxy.script.endsWith('.bench.mjs'));
}

/**
 * 跑齐所有基准，取回一张 `id → 记录` 的表。
 *
 * 同时收下每个基准**自己**报的失败项 —— 那是第 1、2 层判据的结果，
 * 必须与本脚本的判定一起呈现（否则"基准自己红了"会被埋成"取不到数据"）。
 */
export function collect(cwd = REPO_ROOT, { node = process.execPath } = {}) {
  const metrics = {};
  const benchFailures = [];

  for (const proxy of benchmarkProxies()) {
    const { payload, exitCode } = runBench(join(cwd, proxy.script), { cwd, node });

    const entry = payload.metrics[proxy.id];
    if (entry === undefined) {
      // 基准跑通了、JSON 也解析了，但**没有这一项** —— 说明脚本改了度量口径。
      // 静默跳过会让这一项从存档里消失，而 `MISSING_NOW` 只在"基线里有"时才报。
      benchFailures.push(`${proxy.script} 的 JSON 里没有 ${proxy.id}（度量口径变了？）`);
      continue;
    }
    metrics[proxy.id] = entry;

    for (const message of payload.failures) {
      benchFailures.push(`${proxy.script}：${message}`);
    }
    if (exitCode !== 0 && payload.failures.length === 0) {
      benchFailures.push(
        `${proxy.script} 以退出码 ${String(exitCode)} 结束，却没有报告任何失败项 —— 疑似崩了`,
      );
    }
  }

  return { metrics, benchFailures };
}

/** 读存档。文件不在 ⇒ 返回 `null`（首次记录，不是错误）。 */
export function readBaseline(path = BASELINE_PATH) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  return parseBaseline(text, path);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function fail(message) {
  throw new Error(message);
}

/**
 * 跑一遍。**返回退出码，不调用 `process.exit`。**
 *
 * @param {string[]} argv
 * @param {{ cwd?: string, log?: (line: string) => void, node?: string, baselinePath?: string }} [io]
 */
export function main(argv = process.argv.slice(2), io = {}) {
  const cwd = io.cwd ?? REPO_ROOT;
  const log = io.log ?? ((line) => process.stdout.write(`${line}\n`));
  const write = argv.includes('--write');
  const printOnly = argv.includes('--print');
  // `--baseline <path>`：给用例用（也让"拿另一台机器的基线比一比"成为可能）。
  // 没有它的话，唯一能改基线路径的办法是改常量 —— 那样就没法测"坏基线会红"。
  //
  // ⚠️ 默认值从 **`cwd`** 推，不用模块级的 `BASELINE_PATH`：`cwd` 是"门禁守哪个
  // 仓库"，存档必须跟着它。写死仓库根的话，测试造假仓库时会**写坏真基线**。
  const baselinePath = readOption(argv, '--baseline') ?? io.baselinePath ?? baselinePathIn(cwd);

  if (write) {
    // ⚠️ **`--write` 只许写进它守的那个仓库里面。**
    //
    // 这不是洁癖，是一条**真发生过**的缺陷。当时的 `main` 里 `cwd` 是"门禁守
    // 哪个仓库"、存档路径却写死在仓库根；两者在真仓库里恰好相同，所以看不出
    // 问题。而测试一造**假仓库**（`cwd` 在 tmp、夹具数字是 `p50: 42`），
    // 写就落到了**真** `tests/perf/baseline.json` 上 —— 而且**毫无症状**：
    // 文件是合法 JSON、`parseBaseline` 照过、`--print` 照打。
    //
    // 后果是那份假基线在仓库里躺了很久，直到拿它跟真测量比才露：
    // `42ms` 对实测 `85.0ms`。**门禁会永远报"快了 50%"，第 3 层判据
    // 看上去一直在工作、其实一次都没生效** —— 正是本脚本文件头警告的那类结局。
    //
    // 所以这里把"写"限制在 `cwd` 之内：那件事**做不到**，而不是"没人测到"。
    // 读（`--print` / 比较）不受限 —— 拿另一台机器的基线比一比是正当用法。
    const escaped = relative(cwd, baselinePath);
    if (escaped.startsWith('..') || isAbsolute(escaped)) {
      fail(
        `--write 只许写进 ${cwd} 里面，收到 ${baselinePath}\n` +
          '  （假仓库的夹具数字不许落进真仓库 —— 详见本文件 main() 里的注释）',
      );
    }
  }

  if (printOnly) {
    const baseline = readBaseline(baselinePath);
    if (baseline === null) {
      log(`没有基线（${baselinePath} 不存在）—— 用 \`--write\` 记录一份。`);
      return 0;
    }
    log(serializeBaseline(baseline));
    return 0;
  }

  const env = currentEnv();
  log(`本机：${env.machine} / ${env.platform}-${env.arch} / Node ${env.node}`);
  log(`跑基准中（${benchmarkProxies().map((proxy) => proxy.id).join(' / ')}）…`);

  const { metrics, benchFailures } = collect(cwd, { node: io.node });
  const current = makeRecord({ env, metrics });

  if (write) {
    // ⚠️ **先查再写，顺序不能反。** 基准自己红了还去记基线，等于把一次**坏**测量
    // 固化成"正常水位" —— 之后所有回归都被它掩盖，而且**没有任何症状**。
    // （第一版就是先写后查的：文件已经落盘，退出码才变红。用例把它抓出来了。）
    if (benchFailures.length > 0) {
      log('');
      log(`✗ 基准自身报了 ${benchFailures.length} 项失败 —— 不许把坏测量记成基线，**一个字都没写**：`);
      for (const message of benchFailures) {
        log(`  - ${message}`);
      }
      return 1;
    }

    writeFileSync(baselinePath, serializeBaseline(current), 'utf8');
    log('');
    log(`已写入 ${baselinePath}`);
    log(serializeBaseline(current));
    return 0;
  }

  const baseline = readBaseline(baselinePath);
  const report = compareToBaseline(current, baseline, { tolerance: DEFAULT_TOLERANCE });
  log('');
  log(formatReport(report, { title: '性能回归（§6.3「回归超过 15% 即失败」）' }));

  if (baseline !== null) {
    log(
      `\n基线记录于 ${baseline.env.recordedAt} —— ` +
        `${baseline.env.machine} / ${baseline.env.platform}-${baseline.env.arch} / Node ${baseline.env.node}`,
    );
  }

  const stale = staleEntries(report);
  if (stale.length > 0) {
    // 不失败，但必须说出来：基线过期之后，第 3 层判据会一路绿到底。
    log(`\n⚠️ 基线该重新记录了（${stale.length} 项）—— 用 \`--write\`：`);
    for (const row of stale) {
      const detail =
        row.verdict === VERDICT.IMPROVED
          ? `快了 ${(((1 - row.ratio) * 100) | 0)}%`
          : '是新指标，基线里没有';
      log(`  - ${row.id}（${detail}）`);
    }
  }

  const regressed = hardFailures(report);
  const problems = [...regressed, ...benchFailures];

  if (problems.length > 0) {
    log('');
    log(`✗ ${problems.length} 项未达标：`);
    for (const message of problems) {
      log(`  - ${message}`);
    }
    if (regressed.length > 0) {
      log('');
      log('  这些是**同机同 Node** 下超容差的项。**先重跑一次再说** ——');
      log('  这两个 Node 代理的重现性是实测过的：机器安静时极差 ~5–8%，');
      log('  机器上有别的重活时同一份代码能涨到 +30% 以上（实测：4 个燃烧进程');
      log('  让 `parse-1mb` 从 84ms 涨到 117ms）。**单次结果区分不了这两种情况。**');
      log('  所以：');
      log('    ① 重跑一次（`pnpm perf:regression`）。两次都红 ⇒ 当真回归。');
      log('    ② 当真回归了：要么修回，要么在 PR 里说明原因；');
      log('       如果这次变慢是**有意**的（换了实现、加了功能），用 `--write` 重记基线。');
    }
    return 1;
  }

  log('');
  log('✓ 没有超过容差的回归。');
  if (!report.comparable) {
    log(`  ⚠️ 但本次 unguarded=${report.unguarded}/${report.rows.length} —— 第 3 层判据没有生效，`);
    log('     上面那行"✓"只说明第 1、2 层（机器无关的缩放与天花板）过了。');
  }
  return 0;
}

/** 取 `--key value` 形式的选项值。缺值或后面跟着另一个选项时抛错（别静默取到 `--write`）。 */
function readOption(argv, key) {
  const index = argv.indexOf(key);
  if (index < 0) {
    return null;
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    fail(`${key} 后面要跟一个路径`);
  }
  return value;
}

/**
 * 判断本文件是不是被**直接执行**的。
 *
 * ⚠️ `argv[1]` 必须过 `realpathSync`：`node tests/perf/regression.mjs` 在
 * 有符号链接（macOS 的 `/tmp` → `/private/tmp`）的路径下，`argv[1]` 是**未归一化**的
 * 那条，而 `import.meta.url` 是归一化之后的 —— 不比就永远不相等，
 * 于是门禁**静默空转并退出 0**。这个坑在 `tools/check-js-licenses.mjs` 的文件头
 * 有完整记述，这里照抄同一个写法。
 */
export function invokedDirectly() {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// 只有被直接执行时才跑主流程；被 import 时（测试）不要有副作用。
// 用 `process.exitCode` 而不是 `process.exit()`：后者在 stdout 被管道接住时
// **会截断还没刷出去的输出**，而 CI 正是管道。
if (invokedDirectly()) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`\n✗ ${error.message}\n`);
    process.exitCode = 1;
  }
}
