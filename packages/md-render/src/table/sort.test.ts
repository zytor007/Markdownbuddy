/**
 * 排序的测试。
 *
 * 这个文件里四条规则都属"写错了不报错"那一类：
 *
 * 1. **数字按数值比。** 按字符串比的话 `'10' < '9'`，用户会以为排序坏了，
 *    界面上没有任何异常。
 * 2. **空值永远排最后，不随方向翻转。** 天真的写法是"降序就把整段反向"，
 *    于是空值跑到最前面。
 * 3. **并列保持文档顺序，降序时也不能反。** 同一个"整段反向"的写法会把并列的行
 *    倒过来 —— 而列表里两行看起来一样时，谁在前面**完全看不出来**。
 * 4. **列号越界 = 不排序。** 越界会让每格都读成空，于是所有行并列，
 *    排出一个看起来像乱序的排列。
 *
 * 第 2、3 条一起说明同一件事：**"算一个基准值再统一取反"是错的**。
 * 方向只该作用在"两个都非空"那一段上。
 *
 * 1000 行的**性能**不在这里（绝对时间在共享 runner 上是噪声），
 * 在 `tests/perf/sort.bench.mjs`；这里只管"排对了没有"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { allCellTexts, readTable, readTableNode, type TableModel } from './model.ts';
import { columnSortKeys, compareCellText, nextSortDirection, sortRows, type SortDirection } from './sort.ts';

// ---------------------------------------------------------------------------
// 造表的小工具
// ---------------------------------------------------------------------------

/** 用一组值造一张两列的表：`第一列 | 载荷`。 */
function twoColumn(values: readonly string[]): TableModel {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', {}, [text('键')]), element('th', {}, [text('载')])])]),
    element('tbody', {}, values.map((value, index) => element('tr', {}, [
      element('td', {}, [text(value)]),
      element('td', {}, [text(`第${index}行`)]),
    ]))),
  ]);

  const model = readTableNode(node);
  assert.ok(model !== null, '前置：手造的表应该能读出模型');
  return model;
}

/** 排序后第一列的文字。 */
function sortedColumn(values: readonly string[], direction: SortDirection, column = 0): readonly string[] {
  const model = twoColumn(values);
  const sorted = sortRows(model, { column, direction });
  return sorted.body.map((row) => row.cells[0]?.text ?? '');
}

/** 排序后第二列（载荷）。载荷里带着原始行号 —— 用来看"稳定性"。 */
function sortedPayloads(values: readonly string[], direction: SortDirection): readonly string[] {
  const model = twoColumn(values);
  const sorted = sortRows(model, { column: 0, direction });
  return sorted.body.map((row) => row.cells[1]?.text ?? '');
}

// ---------------------------------------------------------------------------
// 1. 数字按数值比
// ---------------------------------------------------------------------------

test('纯数字列按数值排，不是按字符串排', () => {
  // 字符串序里 `'10' < '9'`，所以这条一旦退回字符串比较就会红。
  assert.deepEqual(sortedColumn(['10', '9', '100'], 'asc'), ['9', '10', '100']);
  assert.deepEqual(sortedColumn(['10', '9', '100'], 'desc'), ['100', '10', '9']);
});

test('货币符号与千分位也按数值排', () => {
  assert.deepEqual(sortedColumn(['¥1,024', '¥9', '¥100'], 'asc'), ['¥9', '¥100', '¥1,024']);
  assert.deepEqual(sortedColumn(['12%', '3%', '100%'], 'asc'), ['3%', '12%', '100%']);
});

test('混了非数值时按格判：两边都是数就按数值比', () => {
  // 整列有 `N/A` → 整列算"文本列"，但**按格**判让 9 仍然排在 10 前面。
  // 若按整列类型走字符串比较，这里会得到 ['10', '9', 'N/A']。
  assert.deepEqual(sortedColumn(['10', 'N/A', '9'], 'asc'), ['9', '10', 'N/A']);
});

test('数字整组排在非数字之前（比较器必须是全序）', () => {
  // 这条守的是一个真踩过的隐患：**一边是数、一边不是**时若落到字符串比较上，
  // 比较器会**不满足传递性**。反例（见 `sort.ts` 的注释）：
  //   '2' < '10'（数值）· '10' < '1a'（字符串）· '1a' < '2'（字符串）→ 成环
  // 成环时 `Array.prototype.sort` 的结果是**实现定义**的 ——
  // 同一份输入在不同引擎/版本上可能排出不同顺序，静默且无法复现。
  //
  // 排名规则（数在前）让它成为全序：数字组内部按大小，数字组整体在文本组之前。
  assert.deepEqual(sortedColumn(['2', '1a', '10'], 'asc'), ['2', '10', '1a']);
  assert.deepEqual(sortedColumn(['2', '1a', '10'], 'desc'), ['1a', '10', '2']);
});

test('比较器满足全序：任意三个取值两两比较都不成环', () => {
  // ⚠️ 这条**必须**直接对比较器做，不能从排序结果反推 —— 由排序结果本身推出的
  // 顺序当然是全序（那是"排序"的定义），那种断言永远不会红。
  //
  // 样本刻意混得厉害：纯数字、带货币/百分号/千分位、看起来像数字的文本、空值。
  // 成环就出现在"一边是数、一边不是"的那些组合上（见 `sort.ts` 的反例）。
  const samples = ['2', '10', '1a', '¥9', 'N/A', '100%', '-3', '', '  ', '1,024'];

  for (const a of samples) {
    for (const b of samples) {
      // 反自反：自己跟自己比必须是 0
      assert.equal(compareCellText(a, a), 0, `compareCellText("${a}", "${a}") 应当为 0`);
      // 反对称：两边换号（用"两个 sign 相加为 0"而不是比较 `-0`，
      // 因为 `Math.sign(0)` 是 `0`、取负是 `-0`，而 strict equal 走 `Object.is`）
      assert.equal(
        Math.sign(compareCellText(a, b)) + Math.sign(compareCellText(b, a)),
        0,
        `compareCellText("${a}","${b}") 与反向结果不同号`,
      );
      for (const c of samples) {
        if (compareCellText(a, b) <= 0 && compareCellText(b, c) <= 0) {
          assert.ok(
            compareCellText(a, c) <= 0,
            `成环："${a}" ≤ "${b}" ≤ "${c}" 但 "${a}" > "${c}"`,
          );
        }
      }
    }
  }
});

test('导出的比较器与 sortRows 实际用的排序一致', () => {
  // 生产路径走的是"预先算好的键"（装饰-排序-去装饰，每行只解析一次），
  // 而导出的比较器是给视图和测试用的。两者**必须**同口径 ——
  // 否则将来有人在一边改了规则，另一边会静默分叉。
  //
  // 从排序结果反推比较器的符号：两行的表排完序，谁在前就说明谁"不大于"。
  const samples = ['2', '10', '1a', '¥9', 'N/A', '100%', '-3', '', '  ', '1,024'];

  for (const left of samples) {
    for (const right of samples) {
      const sorted = sortedColumn([left, right], 'asc');
      const leftFirst = sorted[0] === left;
      const comparatorSaysLeftFirst = compareCellText(left, right) <= 0;

      assert.equal(
        leftFirst,
        comparatorSaysLeftFirst,
        `"${left}" / "${right}"：排序给出 ${JSON.stringify(sorted)}，比较器却说 ${comparatorSaysLeftFirst}`,
      );
    }
  }
});

test('纯文本列按码点排（已知取舍：不是拼音序）', () => {
  // 码点比较是**完全确定**的（不依赖 ICU / locale），代价是中文不按拼音。
  // 这条断言把这个取舍写在测试里：将来换 collator 会先在这里红。
  assert.deepEqual(sortedColumn(['乙', '甲', '丙'], 'asc'), ['丙', '乙', '甲']);
  assert.deepEqual(sortedColumn(['a', 'Z', 'b'], 'asc'), ['Z', 'a', 'b'], 'ASCII 大写在小写前');
});

// ---------------------------------------------------------------------------
// 2. 空值永远最后
// ---------------------------------------------------------------------------

test('空值永远排最后 —— 升序和降序都一样', () => {
  const values = ['', '5', '', '1'];

  assert.deepEqual(sortedColumn(values, 'asc'), ['1', '5', '', '']);
  assert.deepEqual(sortedColumn(values, 'desc'), ['5', '1', '', '']);
});

test('只有空白字符也算空值', () => {
  const values = ['   ', '5', '\t', '1'];

  assert.deepEqual(sortedColumn(values, 'asc'), ['1', '5', '   ', '\t']);
  assert.deepEqual(sortedColumn(values, 'desc'), ['5', '1', '   ', '\t']);
});

test('整列都是空值时，全部并列且保持文档顺序', () => {
  assert.deepEqual(sortedColumn(['', '', ''], 'asc'), ['', '', '']);
  assert.deepEqual(sortedPayloads(['', '', ''], 'desc'), ['第0行', '第1行', '第2行']);
});

// ---------------------------------------------------------------------------
// 3. 稳定：并列保持文档顺序，降序也不倒
// ---------------------------------------------------------------------------

test('并列保持文档顺序（升序）', () => {
  const payloads = sortedPayloads(['b', 'a', 'b', 'a', 'b'], 'asc');
  assert.deepEqual(payloads, ['第1行', '第3行', '第0行', '第2行', '第4行'], 'a 在前，组内按原顺序');
});

test('并列保持文档顺序（降序）—— 这是"整段反向"写法会踩的那条', () => {
  // 统一取反 / 整段反向的写法会把组内顺序也倒过来，得到
  // ['第4行','第2行','第0行','第3行','第1行']。两行看起来一样时，谁在前面完全看不出来。
  const payloads = sortedPayloads(['b', 'a', 'b', 'a', 'b'], 'desc');
  assert.deepEqual(payloads, ['第0行', '第2行', '第4行', '第1行', '第3行'], 'b 在前，组内**仍**按原顺序');
});

// ⚠️ 下面这两条测的是**行为**（并列保持文档顺序）。`sortRows` 里那句
// `return a.position - b.position` 是**把这件事显式写出来**，但它在今天的引擎上
// **无法被行为断言区分** —— `position` 就是 `table.body` 的下标，
// 而 ES2019 起 `Array.prototype.sort` 规定是稳定的，所以"显式兜底"与
// "什么都不写、靠引擎"算出同一个结果。
//
// 留着它是因为纪律是"**实现不许依赖引擎**"（见 `sort.ts` 文件头）：哪天排序从
// `Array.prototype.sort` 换成别的实现、或引擎行为变了，它才是唯一保证。
// 但请**不要**为了让它"有牙"而写一条断言 —— 那条断言一定是假的。
// 判定它是否还在，只能靠读代码。

test('同列切换方向、换列和更新内容时沿用正确的排序键，原表和之前的结果不变', () => {
  const source = twoColumn(['10', '2', '02', '3']);
  const order = (table: TableModel) => table.body.map(row => row.index);
  const first = sortRows(source, { column: 0, direction: 'asc' });
  assert.deepEqual(order(sortRows(source, { column: 0, direction: 'desc' })), [1, 4, 2, 3]);
  assert.deepEqual(order(sortRows(source, { column: 1, direction: 'desc' })), [4, 3, 2, 1]);
  assert.deepEqual(order(sortRows(source, { column: 0, direction: 'asc' })), [2, 3, 4, 1]);
  const updated = twoColumn(['1', '2', '02', '3']);
  assert.deepEqual(order(sortRows(updated, { column: 0, direction: 'asc' })), [1, 2, 3, 4]);
  assert.deepEqual(order(first), [2, 3, 4, 1]);
  assert.deepEqual(order(source), [1, 2, 3, 4]);
});

test('并列的行保持原始 index', () => {
  const model = twoColumn(['x', 'x', 'x']);
  const sorted = sortRows(model, { column: 0, direction: 'desc' });

  assert.deepEqual(
    sorted.body.map((row) => row.index),
    [1, 2, 3],
    'index 是原始行号（重排后不再表示位置），视图要靠它映射回文档',
  );
});

// ---------------------------------------------------------------------------
// 4. 不改输入 / 不排序的情形
// ---------------------------------------------------------------------------

test('排序不改输入模型，也不改渲染树', () => {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', {}, [text('键')])])]),
    element('tbody', {}, [
      element('tr', {}, [element('td', {}, [text('b')])]),
      element('tr', {}, [element('td', {}, [text('a')])]),
    ]),
  ]);
  const treeBefore = JSON.stringify(node);
  const model = readTableNode(node);
  assert.ok(model !== null);
  const modelBefore = JSON.stringify(model);

  const sorted = sortRows(model, { column: 0, direction: 'asc' });

  assert.equal(JSON.stringify(model), modelBefore, '输入模型必须逐字节不变');
  assert.equal(JSON.stringify(node), treeBefore, '渲染树必须逐字节不变（排序绝不落盘）');
  assert.deepEqual(
    model.body.map((row) => row.cells[0]?.text),
    ['b', 'a'],
    '输入模型仍然是文档顺序',
  );
  assert.deepEqual(
    sorted.body.map((row) => row.cells[0]?.text),
    ['a', 'b'],
  );
});

test('返回的是新模型：表体新数组，表头原样带过去，列数保留', () => {
  const model = twoColumn(['b', 'a']);
  const sorted = sortRows(model, { column: 0, direction: 'asc' });

  assert.notEqual(sorted.body, model.body, '表体是新数组');
  assert.notEqual(sorted, model, '模型是新对象');
  assert.equal(sorted.header, model.header, '表头不重排，可以直接复用');
  assert.equal(sorted.columnCount, model.columnCount);
});

test('sort 为 null 时原样返回（模型本来就是文档顺序）', () => {
  const model = twoColumn(['b', 'a']);
  assert.equal(sortRows(model, null), model, '同一引用 —— 取消排序不需要重建');
});

test('列号越界 / 非整数时不排序，而不是排出个乱序', () => {
  const model = twoColumn(['b', 'a', 'c']);

  for (const column of [-1, 2, 99, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      sortRows(model, { column, direction: 'asc' }),
      model,
      `column=${String(column)} 应当原样返回`,
    );
  }
});

test('空表的排序是无操作', () => {
  const empty = readTableNode(element('table', {}, []));
  assert.ok(empty !== null);

  assert.equal(sortRows(empty, { column: 0, direction: 'asc' }), empty);
  assert.equal(sortRows(empty, null), empty);
});

// ---------------------------------------------------------------------------
// 内容不丢 + 从真实渲染一路走
// ---------------------------------------------------------------------------

test('排序不丢也不改任何格子（多重集不变）', () => {
  const model = twoColumn(['10', '', 'N/A', '9', '¥1,024', '']);

  for (const direction of ['asc', 'desc'] as const) {
    const sorted = sortRows(model, { column: 0, direction });
    assert.deepEqual(
      [...allCellTexts(sorted)].sort(),
      [...allCellTexts(model)].sort(),
      `按 ${direction} 排之后内容的多重集变了`,
    );
  }
});

test('从真实的 GFM 表格排序', () => {
  const markdown = ['| 名称 | 数量 |', '| :--- | ---: |', '| 苹果 | 10 |', '| 香蕉 | 9 |', '| 梨 | 100 |'].join(
    '\n',
  );
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);
  const model = readTable(block);
  assert.ok(model !== null);

  const sorted = sortRows(model, { column: 1, direction: 'asc' });
  assert.deepEqual(
    sorted.body.map((row) => row.cells[0]?.text),
    ['香蕉', '苹果', '梨'],
    '按数量升序：9 / 10 / 100',
  );
});

// ---------------------------------------------------------------------------
// columnSortKeys / nextSortDirection
// ---------------------------------------------------------------------------

test('columnSortKeys 一行一个、按文档顺序', () => {
  const model = twoColumn(['10', 'N/A', '']);

  const keys = columnSortKeys(model, 0);
  assert.equal(keys.length, model.body.length, '每行一个键（不是每次比较都解析）');
  assert.deepEqual(
    keys.map((key) => key.numeric),
    [10, null, null],
  );
  assert.deepEqual(
    keys.map((key) => key.blank),
    [false, false, true],
  );
});

test('click 表头：三态循环 无 → 升 → 降 → 无', () => {
  assert.deepEqual(nextSortDirection(null, 2), { column: 2, direction: 'asc' });
  assert.deepEqual(nextSortDirection({ column: 2, direction: 'asc' }, 2), { column: 2, direction: 'desc' });
  assert.equal(nextSortDirection({ column: 2, direction: 'desc' }, 2), null);
});

test('换一列时从升序重新开始，不继承上一列的方向', () => {
  // 继承是常见写法，但用户点了新的一列却看到降序，会以为"这列是反的"。
  assert.deepEqual(
    nextSortDirection({ column: 0, direction: 'desc' }, 3),
    { column: 3, direction: 'asc' },
  );
});
