/**
 * 排序性能基线：GFM 表格点一下表头的**纯计算**那一段。
 *
 *     node tests/perf/sort.bench.mjs
 *
 * ## 这个数字覆盖了什么、没覆盖什么
 *
 * 覆盖：`sortRows()` —— 从"排好序的新模型"这一步的全部计算（含每行的
 * 数值解析、比较、以及新数组的构造）。顺带报 `readTable + sortRows`，
 * 那是用户点表头时真正在等的那一整段。
 *
 * **没覆盖**：真机上的重排与绘制。"点一下表头 50ms 内看到结果"这句里，
 * 50ms 只是**计算**，绘制那半截必须在真机渲染进程里量。
 * 所以本文件不声称它验证了那条验收，它给的是下界估算 + 回归报警器。
 *
 * ## 三层阈值（同 `parse.bench.mjs`）
 *
 * * `TARGET_MS`（50ms，来自 T3 验收）**只打印、只判定、不抛错** ——
 *   硬编绝对时间在共享 runner 上等于随机红，而随机红的门禁会被绕过
 * * `REGRESSION_CEILING_MS` 才抛错，定在预算的 6 倍，只抓"慢了一个数量级"
 * * **缩放比**才是机器无关的硬断言：输入翻倍、耗时不许超过三倍。
 *   `n log n` 给 ~2.1，二次实现给 ~4
 *
 * ## 断言不只盯时间，还盯"排对了没有"
 *
 * 时间断言有个经典的失效方式：`sortRows` 某天被改成直接 `return table`，
 * 耗时变得漂亮极了而门禁一路绿灯。所以每一档都核对：
 * 行数没变、**排序键真的非降序**、**内容的多重集不变**（没丢格子）、
 * **并列保持文档顺序**（稳定性）。最后一条在 1000 行语料上尤其有份量 ——
 * 语料刻意让名称列只有 50 个取值，所以并列遍地都是。
 */

import {
  allCellTexts,
  numericValue,
  readTable,
  sortRows,
  splitBlocks,
  renderDocument,
} from '../../packages/md-render/src/index.ts';
import { TABLE_COLUMNS, TABLE_ROWS, describeDocument, makeTable } from './corpus.mjs';

// ---------------------------------------------------------------------------
// 阈值
// ---------------------------------------------------------------------------

/** T3 验收里的真实预算。**只报不断**（原因见文件头）。 */
const TARGET_MS = 50;

/** 回归天花板。**这条会抛错。** 本机 p50 约 1ms 级，300ms 是给慢 runner 留的余量。 */
const REGRESSION_CEILING_MS = 300;

/** 相邻规模之间允许的最大耗时倍率。输入翻倍 → n log n 约 2.1，二次约 4。 */
const SCALING_MAX_RATIO = 3.0;

/** 1000 行排序不可能低于这个数。低于它说明这个"测量"根本没在测东西。 */
const VACUITY_FLOOR_MS = 0.005;

/**
 * **噪声地板**：与基线比时，差值小于它就不判（不管比值多大）。
 *
 * **0.02ms 是实测出来的**（2026-09-21，Apple M4 / darwin-arm64 / Node 22，连跑 6 次）：
 *
 * ```
 * 0.1765 / 0.1825 / 0.1826 / 0.1846 / 0.1848 / 0.1950 ms
 * ```
 *
 * 极差 0.0185ms（10.1%），取 0.02ms。
 *
 * ⚠️ **第一版写的是 0.05ms，那是个错。** 0.05 / 0.184 = **28%** ——
 * 比 §6.3 的 15% 容差还大，于是这条地板会把容差**整个吞掉**，
 * `sort-1000` 那一项永远返回 `noise`、永远不判。而且它照样打印出一行
 * 看着很正常的报告，**没有任何症状**。
 * 教训：地板要用**实测的跑间极差**定，不能"取个看着保险的数"。
 */
const NOISE_FLOOR_MS = 0.02;

/** 存档里记的脚本名（相对仓库根）。 */
const SCRIPT = 'tests/perf/sort.bench.mjs';

const WARMUP = 3;
const ITERATIONS = 20;

/** 一档规模：行数。最后一档用来验缩放。 */
const CASES = [TABLE_ROWS, TABLE_ROWS * 2, TABLE_ROWS * 4];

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
  };
}

const ms = (value) => `${value.toFixed(3)} ms`;

const failures = [];
function check(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

// ---------------------------------------------------------------------------
// 正确性核对（"排对了没有"）
// ---------------------------------------------------------------------------

/** 一个单元格的排序签名 —— 与 `sortRows` 内部的键同口径。 */
function signature(text) {
  const numeric = numericValue(text);
  return numeric === null ? `s:${text}` : `n:${numeric}`;
}

/** 把一张表的某一列文字取出来（按当前行序）。 */
function columnTextsOf(model, column) {
  return model.body.map((row) => row.cells[column]?.text ?? '');
}

/**
 * 核对 `sorted` 真的是 `model` 按第 `column` 列、按 `direction` 排出来的。
 *
 * 四件事一起查，任何一件坏了都会让"耗时很漂亮"变成假象：
 * 行数、方向、内容多重集（没丢格子）、并列时的文档顺序（稳定）。
 *
 * 空值单独一条规则：**永远在最后，与方向无关** —— 所以它不参与"方向"那一段的
 * 比较，只由"非空值不许出现在空值之后"这一条守住。
 */
function verifySorted(model, sorted, column, direction, scope) {
  check(sorted.body.length === model.body.length, `${scope}：排序后行数变了`);
  check(sorted.header === model.header, `${scope}：表头不该被重排`);
  check(sorted.columnCount === model.columnCount, `${scope}：列数变了`);

  const beforeKeys = columnTextsOf(model, column).map(signature).sort();
  const afterKeys = columnTextsOf(sorted, column).map(signature).sort();
  check(
    beforeKeys.length === afterKeys.length &&
      beforeKeys.every((value, index) => value === afterKeys[index]),
    `${scope}：这一列的取值集合被排序改变了`,
  );

  const beforeAll = allCellTexts(model).slice().sort();
  const afterAll = allCellTexts(sorted).slice().sort();
  check(
    beforeAll.length === afterAll.length &&
      beforeAll.every((value, index) => value === afterAll[index]),
    `${scope}：排序丢了或改了格子内容`,
  );

  let seenBlank = false;

  for (let index = 0; index < sorted.body.length; index += 1) {
    const row = sorted.body[index];
    if (row === undefined) {
      continue;
    }

    const text = row.cells[column]?.text ?? '';
    const blank = text.trim() === '';

    if (blank) {
      seenBlank = true;
    } else {
      check(!seenBlank, `${scope}：第 ${index} 行在空值之后又出现了非空值`);
    }

    if (index === 0) {
      continue;
    }

    const previous = sorted.body[index - 1];
    if (previous === undefined || blank) {
      continue;
    }

    const previousText = previous.cells[column]?.text ?? '';
    if (previousText.trim() === '') {
      continue; // 非空跟在空值后面，上面那条已经报过，这里别重复报
    }

    const previousNumeric = numericValue(previousText);
    const currentNumeric = numericValue(text);

    if (previousNumeric !== null && currentNumeric !== null) {
      check(
        direction === 'asc' ? previousNumeric <= currentNumeric : previousNumeric >= currentNumeric,
        `${scope}：第 ${index} 行的数值顺序不对`,
      );
    } else {
      check(
        direction === 'asc' ? previousText <= text : previousText >= text,
        `${scope}：第 ${index} 行的文本顺序不对`,
      );
    }

    if (signature(previousText) === signature(text)) {
      check(row.index > previous.index, `${scope}：并列的两行没有保持文档顺序（第 ${index} 行）`);
    }
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

console.log('GFM 表格排序 —— 性能基线');
console.log('='.repeat(78));

const rows = [];

for (const rowCount of CASES) {
  const markdown = makeTable(rowCount);
  const size = describeDocument(markdown);

  const [block] = splitBlocks(renderDocument(markdown).nodes);
  check(block !== undefined, `${rowCount} 行：没有解析出任何块`);
  const model = block === undefined ? null : readTable(block);
  check(model !== null, `${rowCount} 行：没读出表格模型`);

  const scope = `${rowCount} 行（${size.bytes} 字节）`;

  if (model === null) {
    // 前置没造出来 → 后面的断言会恒真，直接判失败并跳过（别让它静默变绿）。
    failures.push(`${scope}：模型没读出来，本档无法测量`);
    continue;
  }

  check(model.body.length === rowCount, `${scope}：表体 ${model.body.length} 行 ≠ ${rowCount}`);
  check(model.columnCount === TABLE_COLUMNS, `${scope}：列数 ${model.columnCount} ≠ ${TABLE_COLUMNS}`);

  // ── 先核对"排对了没有"，再谈快不快 ──
  verifySorted(model, sortRows(model, { column: 1, direction: 'asc' }), 1, 'asc', `${scope} 数量列升序`);
  verifySorted(model, sortRows(model, { column: 1, direction: 'desc' }), 1, 'desc', `${scope} 数量列降序`);
  verifySorted(model, sortRows(model, { column: 0, direction: 'asc' }), 0, 'asc', `${scope} 名称列升序`);
  verifySorted(model, sortRows(model, { column: 0, direction: 'desc' }), 0, 'desc', `${scope} 名称列降序`);
  verifySorted(model, sortRows(model, { column: 3, direction: 'asc' }), 3, 'asc', `${scope} 备注列（含空值）`);

  // ── 再计时 ──
  const numericAsc = measure(() => sortRows(model, { column: 1, direction: 'asc' }));
  const textAsc = measure(() => sortRows(model, { column: 0, direction: 'asc' }));
  const readAndSort = measure(() => {
    const [fresh] = splitBlocks(renderDocument(markdown).nodes);
    const freshModel = fresh === undefined ? null : readTable(fresh);
    if (freshModel !== null) {
      sortRows(freshModel, { column: 1, direction: 'asc' });
    }
  });

  rows.push({ rowCount, size, numericAsc, textAsc, readAndSort });

  console.log(
    `${String(rowCount).padStart(5)} 行 ${String(size.bytes).padStart(8)} B  ` +
      `数值排序 min ${ms(numericAsc.min).padStart(10)}  p50 ${ms(numericAsc.p50).padStart(10)}` +
      `    文本排序 p50 ${ms(textAsc.p50).padStart(10)}` +
      `    解析+排序 p50 ${ms(readAndSort.p50).padStart(10)}`,
  );
}

console.log('='.repeat(78));

// ── 缩放比：机器无关的硬断言 ──
console.log('\n缩放（输入翻倍 → 耗时倍率，n log n ~2.1 / 二次 ~4）：');
for (let index = 1; index < rows.length; index += 1) {
  const previous = rows[index - 1]?.numericAsc.p50 ?? 0;
  const current = rows[index]?.numericAsc.p50 ?? 0;
  // 两边都太小的时候比值是噪声（纳秒级抖动就能给出 5×），所以设一个地板。
  const ratio = previous < 0.05 ? 1 : current / previous;
  const verdict = ratio <= SCALING_MAX_RATIO ? 'ok ' : 'FAIL';
  console.log(
    `  ${rows[index - 1]?.rowCount} → ${rows[index]?.rowCount}：${ratio.toFixed(2)}×  ${verdict}`,
  );
  check(
    ratio <= SCALING_MAX_RATIO,
    `缩放异常：${rows[index - 1]?.rowCount} → ${rows[index]?.rowCount} 耗时涨了 ${ratio.toFixed(2)}×` +
      `（上限 ${SCALING_MAX_RATIO}×）—— 是不是引入了超线性的算法？`,
  );
}

// ── 绝对阈值：压在验收条款那一档（1000 行）上 ──
const acceptance = rows.find((row) => row.rowCount === TABLE_ROWS);
console.log();

if (acceptance === undefined) {
  check(false, `没有 ${TABLE_ROWS} 行那一档，验收条款没法核对`);
} else {
  const value = acceptance.numericAsc.p50;
  console.log(`验收档（${TABLE_ROWS} 行）排序 p50：${ms(value)}`);
  console.log(`  T3 预算 ${TARGET_MS}ms → ${value <= TARGET_MS ? 'PASS' : 'FAIL'}（仅报告，不抛错）`);
  console.log(
    `  回归天花板 ${REGRESSION_CEILING_MS}ms → ${value <= REGRESSION_CEILING_MS ? 'PASS' : 'FAIL'}（会抛错）`,
  );
  console.log(
    `  解析+排序 p50 ${ms(acceptance.readAndSort.p50)}（参考：点表头时用户实际等的那一段）`,
  );
  console.log(
    `  budget_status=${value <= TARGET_MS ? 'PASS' : 'FAIL'} ceiling_status=${value <= REGRESSION_CEILING_MS ? 'PASS' : 'FAIL'}`,
  );

  check(value <= REGRESSION_CEILING_MS, `排序 p50 ${ms(value)} 超过回归天花板 ${REGRESSION_CEILING_MS}ms`);
  check(
    value >= VACUITY_FLOOR_MS,
    `排序 p50 ${ms(value)} 低于 ${VACUITY_FLOOR_MS}ms —— 1000 行排序不可能这么快，这个测量是空的`,
  );
}

console.log();
if (failures.length > 0) {
  console.log(`✗ ${failures.length} 项未达标：`);
  for (const message of failures) {
    console.log(`  - ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log('✓ 正确性核对与缩放断言全部通过。');
}

// ---------------------------------------------------------------------------
// 机器可读的存档段（`tests/perf/regression.mjs` 靠它取数据）
// ---------------------------------------------------------------------------
//
// 与 `parse.bench.mjs` 同款：**加一段**而不是换一套输出。
// 只报**验收档**（1000 行）那一项 —— 它就是 §6.3 里 `sort-1000-rows` 的代理。
// 更大的两档由缩放断言守着，不进存档。
if (process.argv.includes('--json')) {
  const payload =
    acceptance === undefined
      ? { script: SCRIPT, metrics: {}, failures: [...failures, `没有 ${TABLE_ROWS} 行那一档`] }
      : {
          script: SCRIPT,
          metrics: {
            'sort-1000': {
              unit: 'ms',
              p50: acceptance.numericAsc.p50,
              min: acceptance.numericAsc.min,
              p95: acceptance.numericAsc.p95,
              max: acceptance.numericAsc.max,
              floor: NOISE_FLOOR_MS,
            },
          },
          failures,
        };
  process.stdout.write(`\n<<<PERF-JSON>>>\n${JSON.stringify(payload)}\n<<<END-PERF-JSON>>>\n`);
}
