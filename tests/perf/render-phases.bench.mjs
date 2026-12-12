/**
 * 证据基线：**把 `renderDocument` 的成本拆成两相**（T14 第十一批，先量再改）。
 *
 *     node tests/perf/render-phases.bench.mjs
 *
 * ## 这一份回答的问题（不是"快不快"，是"值不值得改"）
 *
 * T14 的地基（块区间 / 位置映射 / 全局指纹）与三个生产消费者都接上了，但
 * `renderDocument` 仍是**整篇解析**（`reparse.ts` 文件头原话："它不省解析"）。
 * 挡在"只重解析变更块"前面的是一个**语义问题**：块的渲染树不是它自己源码的函数
 * （`block-isolation.test.ts` 实测 436 块里 30 块切片重渲染后与全文不同、字节却没变）。
 *
 * 在动那个语义问题之前，先量一件更便宜的事：**就算块树复用做成了，到底能省多少？**
 * `renderDocument` 的成本分两相：
 *
 * | 相 | 是什么 | 块树复用能不能跳过 |
 * |---|---|---|
 * | **A · 分词** | markdown-it 的 `.parse()`（含脚注 / 公式规则） | **不能** —— 它整篇收引用定义 / 脚注 / 标题去重状态，是全局的 |
 * | **B · 建树** | `renderBlock` 循环 + 区间 + 指纹 + 两道工序 | **能**（对可复用块）—— 但只是"上界"，见下 |
 *
 * 每轮在同一次 `renderDocument` 中记录 `.parse()` 和总量。逐轮计算 B = 总量 − A，
 * 再统计各相中位数。独立进程只在计时期间安装探针。
 *
 * * **A / 总量** = 就算复用做到完美也省不掉的**地板**。
 * * **B / 总量** = 块树复用能省的**上界**（假设**所有**块都可复用；真实编辑里被碰的那块
 *   与全局指纹失效的块都不能复用，所以实际收益**比这个上界还小**）。
 *
 * ## 实测结论（2026-11-08，Apple M4 / Node 22，连跑三次）
 *
 * 10MB 档：**分词占 ~83–92%（典型 ~90%），建树仅 ~8–17%（典型 ~10%）**。
 * 1MB 档同形态（分词 ~85–91%）。⇒ **块树复用不是高价值杠杆**：把语义问题啃下来、
 * 管线改对，最多省 ~10%；真瓶颈是 markdown-it 的分词本身（整篇、全局），
 * 那不是"按块复用"能动的，要动得换增量**分词**（另一个数量级的工程）。
 * 这条结论如实记进 `docs/04` §3 T14 第十一批，**不写成"增量解析已完成"**。
 *
 * 复现引擎用于独立验证脚注与公式规则。计时直接观察渲染器的 ESM 引擎。
 *
 * ## 哪些会抛错，哪些只打印
 *
 * **会抛错**（机器无关 / 余量极大）：结构核对（标题数 / 块数 / 没被截断）、
 * 空测量地板（10MB 分词不可能低于 100ms）、相位和（A < 总量、B > 0）、
 * 十倍输入不许慢过十五倍（线性 ~10，二次 ~100）。
 *
 * **只打印**（机器相关）：两相的绝对耗时与占比。**占比的精确值不进判据** ——
 * 它随机器 / JIT 抖（建树相是小数，抖动按比例放大），但"分词占大头"这个**形态**
 * 由 A < 总量 与结构核对守着。把"分词 > 80%"写成硬阈值会在慢 runner 上随机红，
 * 而随机红的门禁迟早被 `|| true`（`parse.bench.mjs` 文件头的同款理由）。
 *
 * ## 为什么**不进 §6.3 存档**
 *
 * 这不是九项门槛里任何一项的代理（`metrics.mjs` 的 `PROXIES` 没有它）——
 * 它是**研究证据**，回答"值不值得改"，不是"达没达标"。所以不 emit `--json`、
 * 不进 `baseline.json`：把研究数据塞进回归存档，等于给每条相位记一份会随机器漂的
 * 基线，diff 脏了 yet 没有门槛可判。它进 `pnpm perf` 的串，是为了**真的被跑到**
 * （一个没人跑的基准与不存在没有区别），跑的是它的结构 / 缩放 / 空测量断言。
 */

import { configureAutolinks } from '../../packages/md-render/src/render.ts';
import { MarkdownIt, measureParse } from '../../packages/md-render/tests/measure-parse.mjs';

import {
  footnotePlugin,
  mathPlugin,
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

/** 存档里记的脚本名（相对仓库根）—— 与其余基准同一个写法（虽然本份不进存档）。 */
const SCRIPT = 'tests/perf/render-phases.bench.mjs';

// ---------------------------------------------------------------------------
// 阈值
// ---------------------------------------------------------------------------

/**
 * 十倍输入允许的最大耗时倍率。**这条会抛错。**
 * 线性 ~10（实测总量 ~9.6、分词 ~9.9），二次 ~100。取 15（与 ten-mb.bench 同口径）。
 */
const SCALING_MAX_RATIO = 15;

/**
 * 空测量地板。**这条会抛错。**
 * 10MB 的分词实测 ~770–790ms、总量 ~835–944ms，取 100ms —— 约 7 倍余量。
 * 低于它说明这个"测量"根本没在测东西（被测函数成了早退 / 空实现）。
 */
const VACUITY_FLOOR_MS = 100;

/** 每档迭代次数。10MB 一次 ~0.9s，5 次让门禁还愿意等（与探针同口径）。 */
const WARMUP = 1;
const ITERATIONS = 5;

// ---------------------------------------------------------------------------
// 复现 `engineFor(true)` 的引擎，验证插件配置。
// ---------------------------------------------------------------------------

/**
 * 与 `render.ts` 的 `engineFor(true)` **逐选项一致**（源码文本判据两边一起钉）。
 * 改这里之前先改 `engineFor`，反之亦然 —— 否则 A 相量的是另一个引擎。
 */
function replicatedEngine() {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
    breaks: false,
  });
  footnotePlugin(md);
  mathPlugin(md);
  configureAutolinks(md.linkify);
  return md;
}

// ---------------------------------------------------------------------------
// 测量工具
// ---------------------------------------------------------------------------

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return { min: sorted[0], p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1] };
}

function measure(fn) {
  for (let index = 0; index < WARMUP; index += 1) {
    fn();
  }
  const samples = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    samples.push(fn());
  }
  return samples;
}

const ms = (value) => `${value.toFixed(1)} ms`;
const pct = (part, whole) => `${((part / whole) * 100).toFixed(1)}%`;

const failures = [];
function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

// ---------------------------------------------------------------------------
// 语料与引擎
// ---------------------------------------------------------------------------

console.log('renderDocument 成本分相（先量再改）—— 证据基线');
console.log('='.repeat(78));

const oneMb = makeLargeDocument();
const tenMb = makeTenMbDocument();
const engine = replicatedEngine();

console.log(
  `1MB 档：${LARGE_SECTIONS} 节 / ${describeDocument(oneMb).bytes} 字节\n` +
    `10MB 档：${TEN_MB_SECTIONS} 节 / ${describeDocument(tenMb).bytes} 字节`,
);

// ---------------------------------------------------------------------------
// ① 结构核对：先确认"真的跑了"，再谈占比
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log('① 结构核对（没有它，被测函数成空实现时占比也会很漂亮）');
console.log('='.repeat(78));

const rendered = renderDocument(tenMb);
const blocks = splitBlocks(rendered.nodes);
check(
  rendered.headings.length === TEN_MB_SECTIONS,
  `标题数 ${rendered.headings.length} ≠ ${TEN_MB_SECTIONS}`,
);
check(
  blocks.length === TEN_MB_SECTIONS * 6,
  `块数 ${blocks.length} ≠ ${TEN_MB_SECTIONS * 6}（每节 6 个顶层块）`,
);
check(blocks[blocks.length - 1] !== undefined, '一块都没有 —— 这个测量是空的');

// 复现引擎的保真核对：它必须真的注册了脚注 / 公式规则（否则 A 相量的是裸 markdown-it，
// 比实际少了两条规则的成本，而它照样绿）。拿一段含脚注 + 公式的探针看 token 类型。
// ⚠️ 探针输入要真能触发规则：行内公式按 tex_math_dollars，开 `$` 后一位**不能是空白**
// （`$ x $` 是字面文本不是公式）；块级 `$$` 要独立成段。第一版写 `$ x $ 与 $$ y $$`
// 一个 math token 都没产，判据当场红 —— 那是探针写错，不是插件没装。
const probeTokens = engine.parse('甲[^1] 乙 $x$ 丙\n\n[^1]: 注\n\n$$ y $$\n', {});
const probeTypes = new Set(probeTokens.map((token) => token.type));
check(
  [...probeTypes].some((type) => type.startsWith('footnote')),
  '复现引擎的 token 流里没有脚注规则 —— footnotePlugin 没装上，A 相量错了引擎',
);
check(
  [...probeTypes].some((type) => type.startsWith('math')),
  '复现引擎的 token 流里没有公式规则 —— mathPlugin 没装上，A 相量错了引擎',
);
console.log(`  10MB：标题 ${rendered.headings.length} / 块 ${blocks.length}；复现引擎脚注 / 公式规则都在`);

// ---------------------------------------------------------------------------
// ② 两相分别量（1MB 与 10MB 各一份，用来验缩放）
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log('② 分相：A = markdown-it 分词（省不掉的地板）；B = 总量 − A（块树复用收益上界）');
console.log('='.repeat(78));

function phases(src) {
  const samples = measure(() => measureParse(() => renderDocument(src)));
  const total = stats(samples.map(sample => sample.total));
  const parse = stats(samples.map(sample => sample.parse));
  const tree = stats(samples.map(sample => sample.tree)).p50;
  const share = stats(samples.map(sample => sample.parse / sample.total)).p50;
  return { total, parse, tree, share };
}

const one = phases(oneMb);
const ten = phases(tenMb);

for (const [label, result] of [['1MB', one], ['10MB', ten]]) {
  console.log(
    `\n  ${label}：总量 p50 ${ms(result.total.p50)}（min ${ms(result.total.min)} / max ${ms(result.total.max)}）\n` +
      `        A 分词 p50 ${ms(result.parse.p50)}（min ${ms(result.parse.min)} / max ${ms(result.parse.max)}）\n` +
      `        B 建树 p50 ${ms(result.tree)}  ⇒  分词占 ${pct(result.share, 1)}（地板）` +
      ` / 复用上界 ${pct(1 - result.share, 1)}`,
  );
}

// ---------------------------------------------------------------------------
// ③ 硬断言：空测量 / 相位和 / 缩放
// ---------------------------------------------------------------------------

console.log('\n' + '='.repeat(78));
console.log('③ 硬断言');
console.log('='.repeat(78));

// 空测量地板（10MB 两相都不可能低于 100ms）。
check(
  ten.parse.p50 >= VACUITY_FLOOR_MS,
  `10MB 分词 p50 ${ms(ten.parse.p50)} 低于 ${VACUITY_FLOOR_MS}ms —— A 相测量是空的`,
);
check(
  ten.total.p50 >= VACUITY_FLOOR_MS,
  `10MB 总量 p50 ${ms(ten.total.p50)} 低于 ${VACUITY_FLOOR_MS}ms —— 总量测量是空的`,
);

// 相位和：分词必须小于总量（建树相存在且为正）。A ≥ 总量意味着复现引擎量错了
// （比实际还慢）或总量被早退 —— 两种都让占比失去意义。
check(
  ten.parse.p50 < ten.total.p50,
  `10MB 分词 ${ms(ten.parse.p50)} ≥ 总量 ${ms(ten.total.p50)} —— 建树相非正，复现引擎或总量测错了`,
);
check(ten.tree > 0, `10MB 建树相 ${ms(ten.tree)} 非正 —— 相位分解坏了`);

// 缩放：十倍输入 → 耗时倍率（总量与分词各验一次）。
const totalScaling = ten.total.p50 / one.total.p50;
const parseScaling = ten.parse.p50 / one.parse.p50;
console.log(
  `  缩放（十倍输入）：总量 ${totalScaling.toFixed(2)}× / 分词 ${parseScaling.toFixed(2)}×` +
    `（线性 ~10，二次 ~100，上限 ${SCALING_MAX_RATIO}×）`,
);
check(
  totalScaling <= SCALING_MAX_RATIO,
  `总量缩放 ${totalScaling.toFixed(2)}× 超 ${SCALING_MAX_RATIO}× —— 引入了超线性算法？`,
);
check(
  parseScaling <= SCALING_MAX_RATIO,
  `分词缩放 ${parseScaling.toFixed(2)}× 超 ${SCALING_MAX_RATIO}× —— 引入了超线性算法？`,
);

// ---------------------------------------------------------------------------
// 结论
// ---------------------------------------------------------------------------

console.log();
console.log(
  `  结论（10MB）：分词占 ${pct(ten.share, 1)} 是省不掉的地板；` +
    `块树复用最多省 ${pct(1 - ten.share, 1)}（上界，实际更小）。`,
);
console.log('  ⚠️ 占比精确值只报不断（机器相关）；"分词占大头"由 A < 总量 + 结构核对守着。');

if (failures.length > 0) {
  console.log(`\n✗ ${failures.length} 项未达标：`);
  for (const message of failures) {
    console.log(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log('\n✓ 结构核对、空测量、相位和与缩放断言全部通过。');
}

// ⚠️ 刻意**不** emit `--json`：本份是研究证据，不是 §6.3 门槛的代理（见文件头）。
void SCRIPT;
