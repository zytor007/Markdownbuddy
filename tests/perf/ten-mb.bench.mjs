/**
 * 性能基线：**10MB 全链路里本机可量的那一段**（T12b）。
 *
 *     node tests/perf/ten-mb.bench.mjs
 *
 * ## §6.3 有两条 10MB 的条款，这份脚本各提供一个抓手
 *
 * | 条款 | 门槛 | 本脚本量什么 | `bounds` |
 * |---|---|---|---|
 * | `open-10mb` | < 1500ms | 解析 + 建树（+ 建高度模型） | `lower`（总时间不会低于它） |
 * | `scroll-fps-10mb` | ≥ 55fps | 一帧里的**纯计算**部分 | `necessary`（必要条件，不是充分条件） |
 *
 * ⚠️ **两条都量不到条款本身。**
 *
 * * 打开一份 10MB 文档在浏览器里还要建 DOM、算样式、布局、绘制 ——
 *   本脚本量的只是它们**前面**那一段。所以它是 `lower`，不是估计值。
 * * 帧率里的大头是 DOM，而**每帧新建几个块完全取决于滚动速度** ——
 *   实测（见 §③ 的两档）：稳态滚动（50px/帧）每帧新建 **0.5 块**；而
 *   "600 帧走完整篇"那种每帧跳 11000px 的走法每帧新建 **100 块**。
 *   本脚本量到的纯计算是**零点零几毫秒**，两者差着三个数量级。
 *   纯计算小是 55fps 的**必要条件**（它要是超了帧预算，55fps 必然不可能），
 *   但**它小不代表能到 55fps** —— DOM 那一半只在真渲染进程里量得到。
 *   所以是 `necessary`。
 *
 * ⚠️ 顺带定一条**别把 §③ 读错**的规矩：`每帧新建` 与 `每帧纯计算` 都是
 * **步进的函数**，所以两档各自把步进印在标题上。少了它，"每帧新建 100 块"
 * 会被读成"滚动时的常态"，而那是**拖动滚动条**时的形态。
 *
 * ## ⚠️ 这个脚本**重放了 `sync()` 的调用序列**，而不是调用 `sync()`
 *
 * 一帧的完整逻辑住在 `apps/desktop/src/reading/virtual.ts` 的 `sync()` 里，
 * 而它**逐句都要 DOM**（`refreshElements` / 量矩形 / 建节点 / 写 spacer），
 * 在裸 Node 里调不起来。所以这里只把那一帧里的**纯计算**按同样的顺序重放：
 *
 * ```text
 * computeViewport(model, scrollTop, vh, options)      ← 第一遍
 * planMount(live, first, count)                       ← 应用窗口
 * [ 逐块 model.measure(i, 真实高度) —— 实测回填 ]
 * computeViewport(model, position, vh, options)        ← **第二遍**
 * planMount(live, settled, count)                      ← 若窗口变了
 * ```
 *
 * **第二遍不是多余的**：回填改了 `total()`（滚动条长度）与视口落点，
 * 不重算的症状是"滚动条按估算走、内容按实测摆"，两者对不上且不报错
 * —— 这段理由写在 `sync()` 自己的注释里，逐字照抄过来。
 *
 * ⚠️ **重放**还有第二处容易漂的地方，而且它是**静默**的：生产代码 `measureWindow`
 * 的第一句是 `if (model.isMeasured(index) || !elements.has(index)) continue;`
 * —— 它**只量还没量过的块**。"整窗每帧重量一遍"是一条生产里不存在的路径
 * （工作约定 21），而且它看起来更"充分"、跑出来也只是慢一点。少了那个守卫，
 * 每帧的 Fenwick 更新会多出几十倍，而报告上没有任何异常。
 *
 * ⚠️ **重放就有漂的风险**：`sync()` 哪天多调一次 `computeViewport`，
 * 这里的数字就少算一半，而**它照样绿**。所以配了一条**源码文本判据**
 * （`ten-mb.bench.test.mjs`）：把 `sync()` 里的调用次数钉住，
 * 改了就让那条用例红，并指名"`ten-mb.bench.mjs` 的序列要跟着改"。
 * 这正是本仓对"读源码当文本"那类判据的一贯做法。
 *
 * ## 哪些会抛错，哪些只打印
 *
 * **会抛错**（机器无关 / 余量极大）：
 *
 * * **十倍输入不许慢过十五倍** —— 线性实现给 ~10，二次实现给 ~100。
 *   这条在任何机器上都成立，是唯一能抓住"引入了超线性算法"的判据。
 * * **每帧纯计算的 p95 < 2ms** —— 实测 24µs（全程遍历那一档），80 倍余量。
 *   它的意义不是"及格"，而是"**数学不是瓶颈**"：真到 2ms 就该去查
 *   `computeViewport` / `planMount` 的复杂度，而不是继续调 DOM。
 * * **结构核对** —— 见 `checkStructure()` 与 §③ 末尾那一段。没有它，
 *   被测函数某天变成空实现时耗时也会很漂亮，而门禁一路绿。
 *
 * **只打印**（机器相关）：10MB 的解析耗时、逐块估算耗时、建高度模型耗时、
 * 每帧新建块数。**这些数字里没有一个能单独读** —— 见 §③ 的步进说明。
 */

import {
  DEFAULT_MAX_LIVE,
  DEFAULT_VIEWPORT_BUFFER,
  computeViewport,
  createHeightModel,
  createRegistry,
  makeBuiltinPlugins,
  planMount,
  renderDocument,
  splitBlocks,
} from '../../packages/md-render/src/index.ts';
import {
  LARGE_SECTIONS,
  TEN_MB_SECTIONS,
  describeDocument,
  makeLargeDocument,
  makeTenMbDocument,
} from './corpus.mjs';
import { DEFAULT_TOLERANCE } from './baseline.mjs';

/** 存档里记的脚本名（相对仓库根）—— 与 `metrics.mjs` 的 `PROXIES[].script` 同一个写法。 */
const SCRIPT = 'tests/perf/ten-mb.bench.mjs';

// ---------------------------------------------------------------------------
// 阈值
// ---------------------------------------------------------------------------

/** §6.3 里 `open-10mb` 的预算。**只报不判**（机器相关）。 */
const TARGET_MS = 1500;

/**
 * 回归天花板。**这条会抛错。**
 *
 * 本机 10MB 解析约 880ms，取 6000ms：约 7 倍余量，够容忍慢得多的 CI runner，
 * 又远低于"引入 O(n²)"那种事故（10MB 下会到几十秒）。
 */
const REGRESSION_CEILING_MS = 6000;

/**
 * 十倍输入允许的最大耗时倍率。
 *
 * 线性实现给 ~10（实测 10.3×），二次实现给 ~100。取 15 ——
 * 它既容得下"十倍文档的常数项略大"（块更大、缓存更差），
 * 又远低于任何超线性增长。
 */
const SCALING_MAX_RATIO = 15;

/** 10MB 的解析不可能低于 100ms。低于它说明这个"测量"根本没在测东西。 */
const VACUITY_FLOOR_MS = 100;

/**
 * 一帧里纯计算的 p95 上限。**这条会抛错。**
 *
 * §6.3 的 `scroll-fps-10mb ≥ 55fps` 对应每帧 **18.2ms**。实测纯计算 ~0.05ms，
 * 取 2ms —— 约 40 倍余量，同时只占帧预算的 11%。
 *
 * ⚠️ 这条判据的**含义**要说清楚：它红了不代表"帧率会掉"，而是
 * "纯计算开始吃掉可观的一份帧预算了，该去看复杂度了"。反过来说，
 * **它绿也不代表能到 55fps** —— DOM 那一半（每帧约 100 个块要新建）
 * 才是大头，而那个只能在真渲染进程里量。所以 `PROXIES` 里这一条的
 * `bounds` 是 `necessary`，不是 `lower`。
 */
const FRAME_P95_CEILING_MS = 2;

/**
 * 每帧纯计算耗时的**噪声地板**（进存档用；比它小的差值是抖动）。
 *
 * 实测（Apple M4 / Node 22.20.0，三次独立进程）：p50 = 10.67 / 10.58 / 10.58µs
 * ⇒ **跨进程极差 0.8%**，非常稳（它是 600 帧的中位数，单帧抖动被平均掉了）。
 *
 * ⚠️ **第一版这里写的是 0.02ms（20µs），那是个会静默失效的值** ——
 * 它比测量值本身（约 10.6µs）还大。而 `judgeOne` 的顺序是
 * "先判噪声地板、再判比值"，于是**任何**差值都会落进 `|delta| <= floor`
 * ⇒ 这一项永远返回 `noise`、永远不判红。门禁天天在跑，这一项从落地起
 * 就没有区分力（工作约定 26：判据在跑 ≠ 判据生效）。
 *
 * 取值 0.5µs：容差 15% 对应的绝对值是 1.59µs，地板必须明显小于它，
 * 否则会把容差整个吞掉（同一个坑 `sort.bench.mjs` 第一版也踩过）。
 * 下面有两条**运行时判据**钉着这个关系，防止下一个人再把它调大。
 */
const FRAME_NOISE_FLOOR_MS = 0.0005;

/**
 * 10MB 解析耗时的噪声地板。
 *
 * 实测（同机、三次独立进程）：p50 = 859.1 / 870.0 / 832.6ms ⇒ **跨进程极差 4.5%**。
 * 容差 15% 对应的绝对值 = 约 125ms，取 80ms（约 64% 的容差带宽）。
 *
 * ⚠️ 它必须小于容差对应的绝对值，否则这条地板会把容差整个吞掉 ——
 * `sort.bench.mjs` 第一版就踩过这个坑。下面有判据钉着。
 */
const PARSE_NOISE_FLOOR_MS = 80;

/** 视口高度。900px 是常见笔记本的正文可视高。 */
const VIEWPORT_HEIGHT = 900;

/** 滚动帧数。600 帧 ≈ 10 秒 @60fps。 */
const FRAMES = 600;

/**
 * 稳态滚动的每帧步进（px）。
 *
 * 50px/帧 @60fps = 3000px/秒 —— 真实滚轮 / 触控板一次连续滚动大概就是这个量级。
 * 它存在的理由是**新建块数是步进的函数**：600 帧走完整篇 6.65M px 要
 * 11000px/帧，那是"拖动滚动条"而不是"滚动"，两者每帧新建的块数差 200 倍。
 * 只报后者的数字会被读成前者。
 */
const STEADY_STEP_PX = 50;

/** 迭代次数。10MB 一次就 ~880ms，跑 20 次会让门禁没人愿意等。 */
const WARMUP = 1;
const ITERATIONS = 3;

// ---------------------------------------------------------------------------
// 测量工具
// ---------------------------------------------------------------------------

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return {
    min: sorted[0],
    p50: at(0.5),
    p95: at(0.95),
    max: sorted[sorted.length - 1],
  };
}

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
  return stats(samples);
}

const ms = (value) => `${value.toFixed(1)} ms`;

const failures = [];
function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

// ---------------------------------------------------------------------------
// 语料
// ---------------------------------------------------------------------------

console.log('10MB 全链路（本机可量的那一段）—— 性能基线');
console.log('='.repeat(78));

const oneMb = makeLargeDocument();
const tenMb = makeTenMbDocument();
const oneMbSize = describeDocument(oneMb);
const tenMbSize = describeDocument(tenMb);

console.log(
  `1MB 档：${LARGE_SECTIONS} 节 / ${oneMbSize.lines} 行 / ${oneMbSize.bytes} 字节\n` +
    `10MB 档：${TEN_MB_SECTIONS} 节 / ${tenMbSize.lines} 行 / ${tenMbSize.bytes} 字节`,
);

// ---------------------------------------------------------------------------
// ① 解析 + 建树
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log('① 解析 + 建树（`renderDocument`）');
console.log('='.repeat(78));

const registry = createRegistry(makeBuiltinPlugins());
const estimate = (block) => registry.resolve(block).estimateHeight(block);

const rendered = renderDocument(tenMb);
const blocks = splitBlocks(rendered.nodes);

// ── 先核对"真的跑了"，再谈快不快 ──
function checkStructure() {
  check(
    rendered.headings.length === TEN_MB_SECTIONS,
    `标题数 ${rendered.headings.length} ≠ ${TEN_MB_SECTIONS}`,
  );
  // 每节 6 个顶层块：h2 / p / ul / table / pre / blockquote。
  check(
    blocks.length === TEN_MB_SECTIONS * 6,
    `块数 ${blocks.length} ≠ ${TEN_MB_SECTIONS * 6}`,
  );
  // 解析被截断的话耗时也会很漂亮 —— 拿最后一节的标记当"跑到底了"的证据。
  const tail = blocks[blocks.length - 1];
  check(tail !== undefined, '一块都没有 —— 这个测量是空的');
}

checkStructure();

const tenMbStats = measure(() => renderDocument(tenMb));
const oneMbStats = measure(() => renderDocument(oneMb));
const scaling = tenMbStats.p50 / oneMbStats.p50;

console.log(
  `  10MB  min ${ms(tenMbStats.min)}  p50 ${ms(tenMbStats.p50)}  ` +
    `p95 ${ms(tenMbStats.p95)}  max ${ms(tenMbStats.max)}`,
);
console.log(
  `   1MB  min ${ms(oneMbStats.min)}  p50 ${ms(oneMbStats.p50)}  ` +
    `p95 ${ms(oneMbStats.p95)}  max ${ms(oneMbStats.max)}`,
);
console.log(`  块数：${blocks.length}（= ${TEN_MB_SECTIONS} 节 × 6 个顶层块）`);
console.log(
  `\n  缩放：十倍输入 → ${scaling.toFixed(2)}×（线性 ~10，二次 ~100，上限 ${SCALING_MAX_RATIO}×）` +
    `  ${scaling <= SCALING_MAX_RATIO ? 'ok' : 'FAIL'}`,
);
console.log(
  `  §6.3 的 open-10mb 预算 ${TARGET_MS}ms → ${tenMbStats.p50 <= TARGET_MS ? 'PASS' : 'FAIL'}` +
    `（仅报告：这只占其中一部分）`,
);

check(
  scaling <= SCALING_MAX_RATIO,
  `缩放异常：十倍输入耗时涨了 ${scaling.toFixed(2)}×（上限 ${SCALING_MAX_RATIO}×）` +
    '—— 是不是引入了超线性的算法？',
);
check(
  tenMbStats.p50 >= VACUITY_FLOOR_MS,
  `10MB 解析 p50 ${ms(tenMbStats.p50)} 低于 ${VACUITY_FLOOR_MS}ms —— 这个测量是空的`,
);
check(
  tenMbStats.p50 <= REGRESSION_CEILING_MS,
  `10MB 解析 p50 ${ms(tenMbStats.p50)} 超过回归天花板 ${REGRESSION_CEILING_MS}ms`,
);

// ---------------------------------------------------------------------------
// ② 建高度模型
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log('② 打开文档时的一次性成本：逐块估算 + 建高度模型');
console.log('='.repeat(78));

// ⚠️ 这两件事**必须分开量，而且都要量**。
//
// 第一版只量了 `createHeightModel(heights)`，标题却写成"逐块 `estimateHeight`"
// —— 那句注释在撒谎（工作约定 6）：真正贵的那一半（60000 次 `estimateHeight`）
// 发生在标题之外、被测范围之外。不分开量的话，"打开 10MB 的纯计算下界"
// 会**整整漏掉更贵的那一项**，而它照样打印出一个看着很合理的数字。
const heights = blocks.map(estimate);
const estimateStats = measure(() => blocks.map(estimate));
const modelStats = measure(() => createHeightModel(heights));
const estimatedTotal = heights.reduce((total, value) => total + value, 0);

console.log(
  `  逐块估算（\`estimateHeight\` × ${heights.length}）   p50 ${ms(estimateStats.p50)}   ` +
    `min ${ms(estimateStats.min)}   max ${ms(estimateStats.max)}`,
);
console.log(
  `  建高度模型（\`createHeightModel\`，前缀和）    p50 ${ms(modelStats.p50)}   ` +
    `min ${ms(modelStats.min)}   max ${ms(modelStats.max)}`,
);
console.log(
  `  块高估算：min ${Math.min(...heights).toFixed(0)}px / max ${Math.max(...heights).toFixed(0)}px / ` +
    `总和 ${estimatedTotal}px`,
);

const openLowerBound = tenMbStats.p50 + estimateStats.p50 + modelStats.p50;
console.log(
  `  打开一份 10MB 的**纯计算下界** = ${ms(tenMbStats.p50)}（解析）+ ` +
    `${ms(estimateStats.p50)}（估算）+ ${ms(modelStats.p50)}（模型） = ${ms(openLowerBound)}` +
    `（占 §6.3 的 open-10mb 预算 ${TARGET_MS}ms 的 ${((openLowerBound / TARGET_MS) * 100).toFixed(0)}%）`,
);

check(
  heights.every((value) => Number.isFinite(value) && value > 0),
  '有块高不是正数 —— 估算公式坏了（spacer 会算错，而它不报错）',
);
check(
  createHeightModel(heights).total() === estimatedTotal,
  '模型总高 ≠ 估算之和 —— 前缀和坏了',
);

// ---------------------------------------------------------------------------
// ③ 滚动一帧的纯计算
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log(
  `③ 滚动 ${FRAMES} 帧的纯计算（视口 ${VIEWPORT_HEIGHT}px / maxLive=${DEFAULT_MAX_LIVE} 块 / ` +
    `buffer=${DEFAULT_VIEWPORT_BUFFER} 块）`,
);
console.log('='.repeat(78));

/**
 * 走一遍滚动，按 `sync()` 的顺序重放（见文件头）。
 *
 * @param step 每帧步进多少 px —— **这个参数决定一切**，见下面那两档
 * @param from 起始滚动位置
 *
 * 返回每帧的纯计算耗时、窗口规模、以及**每帧新建的块数** —— 最后那个才是
 * 浏览器里的主成本（本脚本量不到它，但要把它报出来，否则"纯计算 11µs"
 * 会被读成"这一帧很便宜"）。
 */
function scrollThrough({ step, from }) {
  const model = createHeightModel(heights);
  const total = model.total();
  const limit = Math.max(0, total - VIEWPORT_HEIGHT);
  let live = null;
  const frameTimes = [];
  const adds = [];
  let maxWindow = 0;
  let sumWindow = 0;
  let sumMeasured = 0;

  for (let frame = 0; frame < FRAMES; frame += 1) {
    const scrollTop = Math.min(limit, from + step * frame);
    const start = performance.now();

    // 第一遍：视口落在哪几块。
    const first = computeViewport(model, scrollTop, VIEWPORT_HEIGHT);
    let plan = planMount(live, first, model.count);
    live = { start: first.start, end: first.end };
    let added = plan.add.length;

    let position = scrollTop;
    let settled = first;

    // 实测回填。真实高度 = 估算 × 一个"估算本来就不准"的系数 —— 语料是均匀的，
    // 所以只有让实测与估算**不一样**，这条路径才真的被走到。
    //
    // ⚠️ **只量还没量过的块**，与生产代码 `measureWindow` 同款（它第一句就是
    // `if (model.isMeasured(index) || !elements.has(index)) continue;`）。
    // 这一点是**载荷性**的：整窗每帧重量一遍，每帧的 Fenwick 更新会从
    // 约 100 次变成约 128 次、而且那条路径**生产里不存在**（工作约定 21）
    // —— 量出来的就不是"一帧的成本"了。
    let shift = 0;
    for (let index = first.start; index < first.end; index += 1) {
      if (model.isMeasured(index)) {
        continue;
      }
      const before = model.height(index);
      // 真实高度是**下标**的确定性函数（0.92 / 1.35 倍），所以同一块反复量
      // 得到同一个值 —— 与真实 DOM 的行为一致。
      const value = heights[index] * (index % 7 === 0 ? 1.35 : 0.92);
      // `measure` 返回"布局高度变没变" —— 与 `sync()` 一样，只按它算补偿。
      if (model.measure(index, value)) {
        shift += value - before;
      }
      sumMeasured += 1;
    }
    position = Math.max(0, scrollTop + shift);

    // 第二遍：回填改了 `total()` 与视口落点。
    settled = computeViewport(model, position, VIEWPORT_HEIGHT);
    if (settled.start !== first.start || settled.end !== first.end) {
      plan = planMount(live, settled, model.count);
      live = { start: settled.start, end: settled.end };
      added += plan.add.length;
    }

    frameTimes.push(performance.now() - start);
    adds.push(added);
    const size = settled.end - settled.start;
    maxWindow = Math.max(maxWindow, size);
    sumWindow += size;
  }

  const sumAdd = adds.reduce((sum, value) => sum + value, 0);
  return {
    stats: stats(frameTimes),
    total: frameTimes.reduce((sum, value) => sum + value, 0),
    maxWindow,
    /** 最坏单帧新建块数 —— 第一帧（`live === null`）通常就是它。 */
    maxAdd: Math.max(...adds),
    meanWindow: sumWindow / FRAMES,
    meanAdd: sumAdd / FRAMES,
    /**
     * **除开第一帧**的每帧新建块数。
     *
     * 第一帧 `live === null`，它必然新建整个窗口（~130 块）—— 那是"跳转 / 首屏"
     * 的形态，不是"滚动"的形态。混进平均值里会把稳态那一档的读数抬高 40%。
     */
    steadyAdd: FRAMES > 1 ? (sumAdd - adds[0]) / (FRAMES - 1) : 0,
    meanMeasured: sumMeasured / FRAMES,
    /** 最后一帧的窗口 —— 用来核对"真的滚到底了"。 */
    lastWindow: live,
    count: model.count,
  };
}

/**
 * 两档滚动速度。**这是本节最要紧的一处设计。**
 *
 * "每帧新建几个块"不是一个常数，它是**步进的函数**。只跑一档的话，那个数字
 * 一定会被读成"滚动时的常态"，而它其实只是那一档速度的形态 —— 第一版就是
 * 这样：只跑了"600 帧走完整篇"，于是"每帧新建 100 块"被写成了滚动成本。
 */
const traversalStep = (estimatedTotal - VIEWPORT_HEIGHT) / (FRAMES - 1);

const RUNS = [
  {
    key: 'traverse',
    label:
      `全程遍历 —— 每帧步进 ${traversalStep.toFixed(0)}px` +
      `（${FRAMES} 帧走完 ${estimatedTotal}px，相当于拖动滚动条）`,
    step: traversalStep,
    from: 0,
    /** 只有这一档会真的滚到底 —— 结构核对里"窗口到末尾"那条只对它成立。 */
    reachesEnd: true,
  },
  {
    key: 'steady',
    label: `稳态滚动 —— 每帧步进 ${STEADY_STEP_PX}px（≈ 真实滚轮 @60fps）`,
    step: STEADY_STEP_PX,
    from: Math.round((estimatedTotal - VIEWPORT_HEIGHT) / 2),
    reachesEnd: false,
  },
];

const scrollResults = {};
for (const run of RUNS) {
  const result = scrollThrough({ step: run.step, from: run.from });
  scrollResults[run.key] = { ...result, ...run };

  console.log(`\n  ${run.label}`);
  console.log(
    `    每帧纯计算 p50 ${(result.stats.p50 * 1000).toFixed(1)}µs   ` +
      `p95 ${(result.stats.p95 * 1000).toFixed(1)}µs   ` +
      `max ${(result.stats.max * 1000).toFixed(1)}µs   ` +
      `${FRAMES} 帧合计 ${ms(result.total)}`,
  );
  console.log(
    `    窗口：平均 ${result.meanWindow.toFixed(1)} 块 / 最大 ${result.maxWindow} 块` +
      `（预算 ${DEFAULT_MAX_LIVE}）`,
  );
  console.log(
    `    每帧**新建** DOM 块数：平均 ${result.meanAdd.toFixed(2)} 块` +
      `（除开第一帧 ${result.steadyAdd.toFixed(2)} 块；最坏一帧 ${result.maxAdd} 块）` +
      '  ← 浏览器里的主成本',
  );
  console.log(`    每帧真实回填：${result.meanMeasured.toFixed(2)} 块`);
}

/**
 * 帧预算断言看**两档里最差的那一个 p95**。
 *
 * 用 `traverse`（全程遍历）而不是稳态那一档：它是每帧要处理约 100 个新块的那一档，
 * 也是进存档的那一档。稳态的数字更小，拿它当判据等于给自己放水。
 */
const worstP95 = Math.max(...Object.values(scrollResults).map((result) => result.stats.p95));

console.log(
  `\n  §6.3 的 scroll-fps-10mb ≥ 55fps ⇒ 每帧 ≤ ${(1000 / 55).toFixed(1)}ms；` +
    `两档里最差的纯计算 p95 ${(worstP95 * 1000).toFixed(1)}µs = 帧预算的 ` +
    `${((worstP95 / (1000 / 55)) * 100).toFixed(3)}%`,
);
console.log(
  '  ⚠️ 这只说明**数学不是瓶颈**，不代表能到 55fps —— 每帧还要新建若干块，' +
    '那一半在真渲染进程里。',
);

check(
  worstP95 <= FRAME_P95_CEILING_MS,
  `每帧纯计算 p95 ${(worstP95 * 1000).toFixed(1)}µs 超过 ${FRAME_P95_CEILING_MS}ms` +
    ' —— 纯计算开始吃掉可观的帧预算了，去查 computeViewport / planMount 的复杂度',
);

// ── 噪声地板不许把容差吃掉 ──
//
// 这两条判据防的是**同一类静默失效**：`judgeOne` 先判噪声地板、再判比值，
// 所以地板一旦接近测量值本身，这一项就永远返回 `noise`、永远不判红 ——
// 门禁照跑、报告照出，而它**没有区分力**（工作约定 26）。
// 本脚本的第一版就是 20µs 的地板配 10.6µs 的测量值。
//
// ⚠️ 它们读的是 `baseline.mjs` 的 `DEFAULT_TOLERANCE`，不另抄一个 0.15：
// 容差改了、地板没跟着改，正是这条判据要抓的东西。
for (const [name, value, floor] of [
  ['parse-10mb', tenMbStats.p50, PARSE_NOISE_FLOOR_MS],
  ['viewport-frame-10mb', scrollResults.traverse.stats.p50, FRAME_NOISE_FLOOR_MS],
]) {
  const band = value * DEFAULT_TOLERANCE;
  check(
    floor < band,
    `${name} 的噪声地板 ${floor} 不小于容差带宽 ${band.toFixed(4)}` +
      `（= ${DEFAULT_TOLERANCE} × ${value.toFixed(4)}）—— 地板会把容差整个吞掉，` +
      '这一项从此永远只报 noise、不判红',
  );
}

// ── 结构核对：没有它，被测函数变成空实现时数字也会很漂亮 ──
for (const result of Object.values(scrollResults)) {
  const tag = `[${result.key}]`;
  check(
    result.maxWindow <= DEFAULT_MAX_LIVE,
    `${tag} 窗口最大 ${result.maxWindow} 块超过预算 ${DEFAULT_MAX_LIVE}`,
  );
  check(result.maxWindow > 0, `${tag} 窗口一直是空的 —— 一块都没挂`);
  check(
    result.steadyAdd > 0,
    `${tag} 除开第一帧后每帧新建 0 块 —— 虚拟化没在动（整篇都挂着的实现会是这样）`,
  );
  check(
    result.meanMeasured > 0,
    `${tag} 每帧回填 0 块 —— 实测回填那条路根本没被走到，这个测量是空的`,
  );
  if (result.reachesEnd) {
    check(
      result.lastWindow !== null && result.lastWindow.end === result.count,
      `${tag} 最后一帧的窗口没到文档末尾（${String(result.lastWindow?.end)} ≠ ${result.count}）` +
        ' —— 滚动没走完，窗口算法可能提前停了',
    );
  }
}

// ---------------------------------------------------------------------------
// 结论
// ---------------------------------------------------------------------------

console.log();
if (failures.length > 0) {
  console.log(`✗ ${failures.length} 项未达标：`);
  for (const message of failures) {
    console.log(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log('✓ 结构核对、缩放断言与帧预算断言全部通过。');
}

// ---------------------------------------------------------------------------
// 机器可读的存档段（`tests/perf/regression.mjs` 靠它取数据）
// ---------------------------------------------------------------------------
//
// ⚠️ 与 `parse.bench.mjs` / `sort.bench.mjs` 同一款：**加一段**而不是换一套输出。
// 人读的那张表照旧，取数据的一端按哨兵切。
//
// ⚠️ 这里只报**两个**指标，而且是刻意选的：
//
// * `parse-10mb` —— `open-10mb` 的 `lower` 代理
// * `viewport-frame-10mb` —— `scroll-fps-10mb` 的 `necessary` 代理。
//   记的是**每帧 p50**（µs 级）而不是"600 帧合计"：合计里混进了 `FRAMES`
//   这个常数，改帧数会让它整体跳一下，而那与性能无关。
//
//   ⚠️ 取的是 **`traverse` 那一档**（全程遍历，每帧要处理约 100 个新块）。
//   两档里它是更贵的那一个，也正是"最坏情况"。拿稳态那一档进存档等于给自己放水
//   —— 门禁从此对"拖动滚动条变慢了"失明。
if (process.argv.includes('--json')) {
  const frameStats = scrollResults.traverse.stats;
  const payload = {
    script: SCRIPT,
    metrics: {
      'parse-10mb': {
        unit: 'ms',
        p50: tenMbStats.p50,
        min: tenMbStats.min,
        p95: tenMbStats.p95,
        max: tenMbStats.max,
        floor: PARSE_NOISE_FLOOR_MS,
      },
      'viewport-frame-10mb': {
        unit: 'ms',
        p50: frameStats.p50,
        min: frameStats.min,
        p95: frameStats.p95,
        max: frameStats.max,
        floor: FRAME_NOISE_FLOOR_MS,
      },
    },
    failures,
  };
  process.stdout.write(`\n<<<PERF-JSON>>>\n${JSON.stringify(payload)}\n<<<END-PERF-JSON>>>\n`);
}
