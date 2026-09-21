/**
 * 性能基线：Markdown 解析 + 建树（`md-render` 的核心路径）。
 *
 *     node tests/perf/parse.bench.mjs
 *
 * ## 这个数字**覆盖了什么、没覆盖什么**（先说清楚，免得被当成"首屏 300ms"的证据）
 *
 * 覆盖：`renderDocument()` —— markdown-it 解析 token 流 + 我们把它转成渲染树
 * 的全程。这正是"首屏"里**纯计算**的那一段，也是唯一能在裸 Node 里
 * 如实测量的那一段。
 *
 * **没覆盖**：浏览器里的样式计算、布局、绘制，以及 `mount.ts` 真的建 DOM 的开销。
 * 那些必须在真机的渲染进程里量 —— 同一个 90ms 的解析，在真机上可能对应
 * 一个 300ms 的首屏，也可能对应 120ms，取决于布局复杂度。
 * **所以本文件不声称它验证了"1MB / 2 万行首屏 < 300ms"**；
 * 它给出的是那条验收的下界估算，以及一个**回归报警器**。
 *
 * ## 为什么耗时只报不断，但仍然有断言
 *
 * 硬编一个 `p50 < 300ms` 的断言在共享 runner 上等于随机红 —— 而随机红的
 * 门禁会被绕过，最后没人看。所以：
 *
 * * `TARGET_MS`（300ms，来自 M0 验收）**只打印、只判定、不抛错**
 * * `REGRESSION_CEILING_MS` 才抛错，它定在预算的 6 倍以上，
 *   只负责抓"慢了一个数量级"那种真事故（换了 O(n²) 的写法、解析器被替换）
 * * **缩放比**才是真正机器无关的硬断言：输入翻倍、耗时不许超过三倍。
 *   线性实现给 ~2，二次实现给 ~4 —— 这条在任何机器上都成立
 *
 * 三条一起，门禁既有牙、又不会因为 runner 忙而撒谎。
 *
 * ## 断言不只盯时间，还盯"到底跑没跑"
 *
 * 时间断言有个经典的失效方式：被测函数某天被改成早退 / 空实现，
 * 耗时变得漂亮极了，而门禁一路绿灯。所以每个规模都核对渲染树的**结构**：
 * 标题数、各块标签数、顶层节点数，以及"最后一节的标记真的出现在正文里"
 * （防止解析被截断 —— 那也会让数字很漂亮）。
 */

import { flattenText, findAll, renderDocument } from '../../packages/md-render/src/index.ts';
import { LARGE_SECTIONS, describeDocument, makeDocument } from './corpus.mjs';

/** 存档里记的脚本名（相对仓库根）—— 与 `metrics.mjs` 的 `PROXIES[].script` 同一个写法。 */
const SCRIPT = 'tests/perf/parse.bench.mjs';

// ---------------------------------------------------------------------------
// 阈值
// ---------------------------------------------------------------------------

/** M0 验收里的真实预算。**只报不断**（原因见文件头）。 */
const TARGET_MS = 300;

/**
 * 回归天花板。**这条会抛错。**
 *
 * 取 2000ms：本机 p50 约 90ms，即 20 倍余量 —— 足够容忍一个慢得多的 CI runner，
 * 又远低于"引入 O(n²)"那种事故（2 万行下会到秒级甚至更久）。
 */
const REGRESSION_CEILING_MS = 2000;

/** 相邻规模之间允许的最大耗时倍率。输入翻倍 → 线性 ~2，二次 ~4。 */
const SCALING_MAX_RATIO = 3.0;

/** 1MB 的解析不可能低于 1ms。低于它说明这个"测量"根本没在测东西。 */
const VACUITY_FLOOR_MS = 1;

/**
 * **噪声地板**：与基线比时，差值小于它就不判（不管比值多大）。
 *
 * ⚠️ 它与 `VACUITY_FLOOR_MS` 是两件事，虽然今天取值接近：
 * 那个说"测量是不是空的"，这个说"两次测量之间的差是不是抖动"。
 * 分开写是因为它们的**失效方向相反** —— 把噪声地板抬太高会掩盖真回归，
 * 把空测量地板抬太高会让门禁自己红。
 *
 * **6ms 是实测出来的**（2026-09-21，Apple M4 / darwin-arm64 / Node 22，连跑 6 次）：
 *
 * ```
 * 80.94 / 82.19 / 85.04 / 85.24 / 85.77 / 86.47 ms
 * ```
 *
 * 极差 5.53ms（6.5%），取 6ms —— 刚好把整段观测到的抖动圈进去。
 *
 * ⚠️ **它必须小于容差对应的绝对值，否则这条地板会把容差架空**：
 * 15% 容差在 84ms 上是 12.6ms > 6ms ⇒ 有效阈值仍是 15%，地板只负责压抖动。
 * 反例就在隔壁：`sort.bench.mjs` 的第一版地板是 0.05ms，而它那一档的 p50 是
 * 0.18ms —— 0.05/0.18 = **28%**，等于把 15% 的容差整个吞掉，
 * 那条判据会永远返回 `noise`。地板定多大，**要用实测的跑间极差说话**，不能凭感觉。
 */
const NOISE_FLOOR_MS = 6;

/** 每节的顶层节点数：h2 / p / ul / table / pre / blockquote。 */
const TOP_LEVEL_PER_SECTION = 6;

const WARMUP = 3;
const ITERATIONS = 20;

// ---------------------------------------------------------------------------
// 测量工具
// ---------------------------------------------------------------------------

/** 跑 `warmup` 次预热（让 JIT 收敛），再逐次计时取分布。 */
function measure(fn) {
  for (let index = 0; index < WARMUP; index += 1) {
    fn();
  }

  const samples = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);

  return {
    min: samples[0],
    p50: samples[Math.floor(samples.length * 0.5)],
    p95: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))],
    max: samples[samples.length - 1],
    mean: samples.reduce((total, value) => total + value, 0) / samples.length,
  };
}

const ms = (value) => `${value.toFixed(1)} ms`;

/** 按标签计数（递归：数进嵌套层级里的同名元素）。 */
const countTag = (nodes, tag) => findAll(nodes, (node) => node.tag === tag).length;

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

/** 四档规模：125 / 250 / 500 / 1000 节，最后两档用来验缩放。 */
const CASES = [
  { label: '1/8 节', sections: Math.round(LARGE_SECTIONS / 8) },
  { label: '1/4 节', sections: Math.round(LARGE_SECTIONS / 4) },
  { label: '1/2 节', sections: Math.round(LARGE_SECTIONS / 2) },
  { label: '全量', sections: LARGE_SECTIONS },
];

const failures = [];
function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

console.log('Markdown 解析 + 建树 —— 性能基线');
console.log('='.repeat(74));

const rows = [];

for (const testCase of CASES) {
  const markdown = makeDocument(testCase.sections);
  const size = describeDocument(markdown);

  // ── 先核对"真的跑了"，再谈快不快 ──
  const rendered = renderDocument(markdown);
  const scope = `${testCase.label}（${testCase.sections} 节 / ${size.bytes} 字节）`;

  check(
    rendered.headings.length === testCase.sections,
    `${scope}：标题数 ${rendered.headings.length} ≠ ${testCase.sections}`,
  );
  check(
    rendered.nodes.length === testCase.sections * TOP_LEVEL_PER_SECTION,
    `${scope}：顶层节点数 ${rendered.nodes.length} ≠ ${testCase.sections * TOP_LEVEL_PER_SECTION}`,
  );
  for (const tag of ['h2', 'table', 'pre', 'blockquote']) {
    check(
      countTag(rendered.nodes, tag) === testCase.sections,
      `${scope}：<${tag}> 数 ${countTag(rendered.nodes, tag)} ≠ ${testCase.sections}`,
    );
  }
  // 最后一节的标记必须出现在正文里：解析被截断的话耗时也会很漂亮。
  check(
    flattenText(rendered.nodes).includes(`第 ${testCase.sections} 节`),
    `${scope}：正文里找不到"第 ${testCase.sections} 节"，解析疑似被截断`,
  );

  // ── 再计时 ──
  const stats = measure(() => renderDocument(markdown));
  rows.push({ ...testCase, size, stats });

  console.log(
    `${testCase.label.padEnd(7)} ${String(testCase.sections).padStart(5)} 节 ` +
      `${String(size.lines).padStart(6)} 行 ${String(size.bytes).padStart(9)} B  ` +
      `min ${ms(stats.min).padStart(9)}  p50 ${ms(stats.p50).padStart(9)}  ` +
      `p95 ${ms(stats.p95).padStart(9)}  max ${ms(stats.max).padStart(9)}`,
  );
}

console.log('='.repeat(74));

// ── 缩放比：机器无关的硬断言 ──
console.log('\n缩放（输入翻倍 → 耗时倍率，线性 ~2 / 二次 ~4）：');
for (let index = 1; index < rows.length; index += 1) {
  const previous = rows[index - 1].stats.p50;
  const current = rows[index].stats.p50;
  const ratio = current / previous;
  const verdict = ratio <= SCALING_MAX_RATIO ? 'ok ' : 'FAIL';
  console.log(
    `  ${rows[index - 1].label} → ${rows[index].label}：${ratio.toFixed(2)}×  ${verdict}`,
  );
  check(
    ratio <= SCALING_MAX_RATIO,
    `缩放异常：${rows[index - 1].label} → ${rows[index].label} 耗时涨了 ${ratio.toFixed(2)}×` +
      `（上限 ${SCALING_MAX_RATIO}×）—— 是不是引入了超线性的算法？`,
  );
}

// ── 绝对阈值 ──
const full = rows[rows.length - 1].stats;
console.log(`\n全量 p50：${ms(full.p50)}`);
console.log(`  M0 预算 ${TARGET_MS}ms  → ${full.p50 <= TARGET_MS ? 'PASS' : 'FAIL'}（仅报告，不抛错）`);
console.log(`  回归天花板 ${REGRESSION_CEILING_MS}ms → ${full.p50 <= REGRESSION_CEILING_MS ? 'PASS' : 'FAIL'}（会抛错）`);
console.log(`  budget_status=${full.p50 <= TARGET_MS ? 'PASS' : 'FAIL'} ceiling_status=${full.p50 <= REGRESSION_CEILING_MS ? 'PASS' : 'FAIL'}`);

check(
  full.p50 <= REGRESSION_CEILING_MS,
  `全量 p50 ${ms(full.p50)} 超过回归天花板 ${REGRESSION_CEILING_MS}ms`,
);
check(
  full.p50 >= VACUITY_FLOOR_MS,
  `全量 p50 ${ms(full.p50)} 低于 ${VACUITY_FLOOR_MS}ms —— 1MB 解析不可能这么快，这个测量是空的`,
);

// ── 结论 ──
console.log();
if (failures.length > 0) {
  console.log(`✗ ${failures.length} 项未达标：`);
  for (const message of failures) {
    console.log(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log('✓ 结构核对与缩放断言全部通过。');
}

// ---------------------------------------------------------------------------
// 机器可读的存档段（`tests/perf/regression.mjs` 靠它取数据）
// ---------------------------------------------------------------------------
//
// ⚠️ **刻意做成"加一段"而不是"换一套输出"**：`pnpm perf` 直接跑这个文件时
// 仍然要看到那张人读的表。标记用一对醒目的哨兵包住，取数据的一端按标记切，
// 于是"人看的"与"机器看的"不必二选一。
//
// ⚠️ 只报**全量那一档**（1MB / 2 万行）—— 它就是 §6.3 里 `first-screen-1mb`
// 的代理。小档的数字由缩放断言守着，不进存档：进存档就等于给每条规模都
// 记一份基线，而它们**本来就该同涨同落**，记三份只会让 diff 变脏。
if (process.argv.includes('--json')) {
  const acceptance = rows[rows.length - 1];
  const payload =
    acceptance === undefined
      ? { script: SCRIPT, metrics: {}, failures: [...failures, '没有任何一档跑成功'] }
      : {
          script: SCRIPT,
          metrics: {
            'parse-1mb': {
              unit: 'ms',
              p50: acceptance.stats.p50,
              min: acceptance.stats.min,
              p95: acceptance.stats.p95,
              max: acceptance.stats.max,
              floor: NOISE_FLOOR_MS,
            },
          },
          failures,
        };
  process.stdout.write(`\n<<<PERF-JSON>>>\n${JSON.stringify(payload)}\n<<<END-PERF-JSON>>>\n`);
}
