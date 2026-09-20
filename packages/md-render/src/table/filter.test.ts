/**
 * 筛选的测试。
 *
 * 这里每一条都属"写错了不报错"那一类：
 *
 * 1. **列号越界 ⇒ 全部行被筛掉。** 越界会让每一格都读成空，于是表格空了，
 *    而用户看不出原因。判据是"原样返回同一个模型"（不是"行数一样"——
 *    行数一样也可能是重建了一份内容相同的）。
 * 2. **比较值非有限 ⇒ 同上。** `NaN > x` 恒假。
 * 3. **非数值格在数字比较下不匹配。** 当成 0 的话 `> -1` 会把一列 `N/A` 全选上。
 * 4. **筛选重编号。** `index` 是映射回 DOM 的钥匙，重编号的症状是"筛完再排序，
 *    行被搬到别的行上去"。
 * 5. **"包含"用了 locale 版的大小写折叠。** 结果会依赖运行环境的 ICU 数据。
 *
 * ⚠️ 六个比较符**每个都要有语料**（T9e 第二批的教训：一条判据写在几支里，就要有
 * 每一支的语料）。期望值在下面**手写一份**，不由 `COMPARE_OPS` 算出来 —— 否则
 * 断言与实现一起动，怎么改都绿（工作约定 18）。另配一条表级不变量，保证"每个 op
 * 都有语料"这件事本身也是判据。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { allCellTexts, readTable, readTableNode, type TableModel } from './model.ts';
import {
  COMPARE_OPS,
  filterRows,
  isActiveFilter,
  matchesFilter,
  type CompareOp,
  type Filter,
} from './filter.ts';
import { sortRows } from './sort.ts';

// ---------------------------------------------------------------------------
// 造表的小工具
// ---------------------------------------------------------------------------

/** 用一组值造一张两列的表：`键 | 载`。第二列写着原始行号，用来看"留下了哪几行"。 */
function tableOf(values: readonly string[], headers: readonly string[] = ['键', '载']): TableModel {
  return gridOf(
    values.map((value, index) => [value, `第${index}行`]),
    headers,
  );
}

/** 用一组行造一张表（列数取最宽的那一行，与 `readTable` 同口径）。 */
function gridOf(rows: readonly (readonly string[])[], headers: readonly string[]): TableModel {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, headers.map((head) => element('th', {}, [text(head)])))]),
    element(
      'tbody',
      {},
      rows.map((cells) => element('tr', {}, cells.map((cell) => element('td', {}, [text(cell)])))),
    ),
  ]);

  const model = readTableNode(node);
  assert.ok(model !== null, '前置：手造的表应该能读出模型');
  return model;
}

/** 筛完之后留下的行的**第二列**（载荷 = 原始行号）。 */
function keptPayloads(values: readonly string[], filters: readonly Filter[]): readonly string[] {
  return filterRows(tableOf(values), filters).body.map((row) => row.cells[1]?.text ?? '');
}

/** 一个"包含"条件。 */
function contains(query: string, column = 0): Filter {
  return { kind: 'contains', column, query };
}

/** 一个数字比较条件。 */
function compare(op: CompareOp, value: number, column = 0): Filter {
  return { kind: 'compare', column, op, value };
}

// ---------------------------------------------------------------------------
// 1. 空条件 / 没有一条生效 —— 原样返回
// ---------------------------------------------------------------------------

test('条件数组为空 ⇒ 原样返回同一个模型（取消筛选不需要重建）', () => {
  const table = tableOf(['a', 'b']);
  assert.equal(filterRows(table, []), table);
});

test('⚠️ 没有一条条件生效 ⇒ 原样返回，而不是把行全筛掉', () => {
  const table = tableOf(['a', 'b']);

  // 列号越界：越界会让每一格读成空 ⇒ 天真实现会把两行全筛掉，表格变空。
  assert.equal(filterRows(table, [contains('a', 9)]), table);
  // 比较值非有限：`NaN > x` 恒假 ⇒ 同上。
  assert.equal(filterRows(table, [compare('gt', Number.NaN)]), table);
});

test('⚠️ 列号是负数 / 非整数 / 非有限 ⇒ 那一条不生效', () => {
  const table = tableOf(['a', 'b']);

  for (const column of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      filterRows(table, [contains('a', column)]),
      table,
      `列号 ${String(column)} 不该生效`,
    );
  }
});

test('⚠️ 比较值非有限 ⇒ 那一条不生效（`NaN` / 两个无穷都算）', () => {
  const table = tableOf(['a', 'b']);

  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      filterRows(table, [compare('gt', value)]),
      table,
      `比较值 ${String(value)} 不该生效`,
    );
  }
});

test('没有一条生效时，剩下的那些生效条件照常筛（坏的那条只是被跳过）', () => {
  // 三条里只有第二条生效 ⇒ 结果等于"只有第二条"。
  const filters: readonly Filter[] = [contains('a', 99), contains('a'), compare('gt', Number.NaN)];
  assert.deepEqual(keptPayloads(['a', 'b'], filters), ['第0行']);
});

// ---------------------------------------------------------------------------
// 2. 文本包含
// ---------------------------------------------------------------------------

test('文本包含：命中与不命中', () => {
  assert.deepEqual(keptPayloads(['苹果', '香蕉', '苹果派'], [contains('苹果')]), ['第0行', '第2行']);
});

test('⚠️ 文本包含折叠大小写 —— 且用的是确定的那一个 `toLowerCase()`', () => {
  // 用 `toLocaleLowerCase()` 的实现会依赖运行环境的 ICU 数据；本机两种都对，
  // 所以这条只钉"折叠了"这一半，另一半在下面的"确定"那条里。
  assert.deepEqual(keptPayloads(['Apple', 'apple', 'APPLE', '梨'], [contains('aPPle')]), [
    '第0行',
    '第1行',
    '第2行',
  ]);
});

test('⚠️ 大小写折叠是确定的：同一份输入在任何 locale 下都给同一个结果', () => {
  // 土耳其语 locale 下 `'I'.toLocaleLowerCase('tr')` 是 `'ı'`（无点），
  // 于是 `toLocaleLowerCase` 的实现在 `tr` 环境下筛不出 `i`。本仓用的是
  // `toLowerCase()`，它不看环境 —— 这条钉住"折叠之后仍然是 ASCII 的 i"。
  assert.deepEqual(keptPayloads(['I', 'i'], [contains('i')]), ['第0行', '第1行']);
});

test('空查询恒真（等于没在筛）', () => {
  assert.deepEqual(keptPayloads(['a', 'b'], [contains('')]), ['第0行', '第1行']);
});

test('文本包含是**子串**，不是全等', () => {
  assert.deepEqual(keptPayloads(['abc'], [contains('b')]), ['第0行']);
  assert.deepEqual(keptPayloads(['abc'], [contains('abcd')]), []);
});

// ---------------------------------------------------------------------------
// 3. 数字比较 —— 六个 op 每个一条语料
// ---------------------------------------------------------------------------

/**
 * ⚠️ 期望值**手写**一份（工作约定 18）。语料里刻意混了非数值（`N/A`）与空 ——
 * `ne` 那一条是它们的判别输入：把"非数值格"实现成"当 0"或"当不匹配"，
 * `ne` 的期望集合会差两行。
 */
const COMPARE_CASES: Readonly<Record<CompareOp, readonly string[]>> = {
  gt: ['第2行'],
  ge: ['第1行', '第2行'],
  lt: ['第0行'],
  le: ['第0行', '第1行'],
  eq: ['第1行'],
  ne: ['第0行', '第2行'],
};

test('六个比较符：每一个都有一条语料', () => {
  const values = ['1', '2', '3', 'N/A', ''];

  for (const op of COMPARE_OPS) {
    assert.deepEqual(
      keptPayloads(values, [compare(op, 2)]),
      COMPARE_CASES[op],
      `op = ${op} 的期望不对`,
    );
  }
});

test('⚠️ 表级不变量：`COMPARE_CASES` 的键必须与 `COMPARE_OPS` 完全一致', () => {
  // 加一个 op 却忘了加期望时，上面那条会"没有语料可跑"而静默通过 —— 这条挡住它。
  assert.deepEqual([...COMPARE_OPS].sort(), Object.keys(COMPARE_CASES).sort());
});

test('⚠️ 非数值格在数字比较下**不匹配**，不是当 0 比', () => {
  // `> -1` 是这条的判别输入：把 `N/A` / 空"当 0"的实现会把三行全留下。
  assert.deepEqual(keptPayloads(['N/A', '', '0'], [compare('gt', -1)]), ['第2行']);
});

test('⚠️ 数字按数值比，不按字符串比', () => {
  // 字符串序里 `'100' < '9'` ⇒ 按字符串比只会留下 `10`。
  assert.deepEqual(keptPayloads(['9', '10', '100'], [compare('gt', 9)]), ['第1行', '第2行']);
});

test('数字比较用与排序/列类型同一份解析：千分位与百分号', () => {
  // `1,024` → 1024；`12%` → **12**（按显示的数字，不折算成 0.12）。
  assert.deepEqual(keptPayloads(['1,024', '12%', '999'], [compare('gt', 1000)]), ['第0行']);
  assert.deepEqual(keptPayloads(['1,024', '12%', '999'], [compare('ge', 12)]), [
    '第0行',
    '第1行',
    '第2行',
  ]);
});

test('负数与零也按数值比', () => {
  assert.deepEqual(keptPayloads(['-5', '0', '5'], [compare('lt', 0)]), ['第0行']);
  assert.deepEqual(keptPayloads(['-5', '0', '5'], [compare('eq', 0)]), ['第1行']);
});

// ---------------------------------------------------------------------------
// 4. 多列是 AND
// ---------------------------------------------------------------------------

test('多条生效条件之间是 AND（多列筛选是缩小范围，不是并集）', () => {
  const table = gridOf(
    [
      ['苹果', '10', '生'],
      ['苹果', '20', '熟'],
      ['香蕉', '20', '熟'],
    ],
    ['名', '量', '态'],
  );

  const kept = filterRows(table, [contains('苹果'), compare('ge', 20, 1)]);
  assert.deepEqual(kept.body.map((row) => row.cells[2]?.text ?? ''), ['熟']);

  // 反过来：只要有一条不满足就不留。
  assert.deepEqual(filterRows(table, [contains('苹果'), contains('熟', 2)]).body.length, 1);
  assert.deepEqual(filterRows(table, [contains('梨'), contains('熟', 2)]).body.length, 0);
});

test('同一条条件写两遍 = 只留同时满足的（AND 的自然结果）', () => {
  const table = tableOf(['ab', 'a', 'b']);
  assert.deepEqual(
    filterRows(table, [contains('a'), contains('b')]).body.map((row) => row.cells[0]?.text ?? ''),
    ['ab'],
  );
});

// ---------------------------------------------------------------------------
// 5. 不重编号 / 不改输入
// ---------------------------------------------------------------------------

test('⚠️ 筛选不重编号：`index` 保持原始行号', () => {
  const table = tableOf(['keep', 'drop', 'keep2']);
  const filtered = filterRows(table, [contains('keep')]);

  assert.deepEqual(
    filtered.body.map((row) => row.index),
    [1, 3],
    '筛掉中间那一行之后，留下的两行仍是原始行号 1 与 3（不是 1 与 2）',
  );
});

test('筛选返回新数组，不共享输入的 `body`', () => {
  const table = tableOf(['a', 'b']);
  const filtered = filterRows(table, [contains('a')]);

  assert.notEqual(filtered.body, table.body);
  assert.equal(filtered.header, table.header, '表头原样带过去（它没被筛）');
  assert.equal(filtered.columnCount, table.columnCount);
});

test('对结果做破坏性操作，输入不受影响', () => {
  const table = tableOf(['a', 'b']);
  const before = allCellTexts(table);

  const filtered = filterRows(table, [contains('a')]);
  (filtered.body as { length: number }).length = 0;

  assert.deepEqual(allCellTexts(table), before);
});

// ---------------------------------------------------------------------------
// 6. 谓词与生效判据各自可独立调用
// ---------------------------------------------------------------------------

test('`matchesFilter` 可以直接问"这一格匹配吗"', () => {
  assert.equal(matchesFilter('苹果派', contains('苹果')), true);
  assert.equal(matchesFilter('香蕉', contains('苹果')), false);
  assert.equal(matchesFilter('10', compare('gt', 9)), true);
  assert.equal(matchesFilter('N/A', compare('gt', 9)), false);
});

test('`isActiveFilter` 判的是完整条件（含列号落在表里）', () => {
  assert.equal(isActiveFilter(contains('a', 0), 2), true);
  assert.equal(isActiveFilter(contains('a', 2), 2), false, '列号等于列数 ⇒ 越界');
  assert.equal(isActiveFilter(compare('gt', 1), 1), true);
  assert.equal(isActiveFilter(compare('gt', Number.NaN), 1), false);
});

// ---------------------------------------------------------------------------
// 7. 与排序复合
// ---------------------------------------------------------------------------

test('⚠️ 筛选与排序的复合顺序无关 —— 这是两条性质推出来的，不是巧合', () => {
  // 语料要有**并列项**（两行在排序列上同值），否则两种顺序分不出来。
  const values = ['b', 'a', 'a', 'c'];
  const filters: readonly Filter[] = [contains('a')];
  const sort = { column: 0, direction: 'asc' as const };

  const filterThenSort = sortRows(filterRows(tableOf(values), filters), sort);
  const sortThenFilter = filterRows(sortRows(tableOf(values), sort), filters);

  // 两条性质：①筛选**保持相对顺序**（只 `filter`，不重排）②排序是**稳定**的
  // （`sort.ts` 里并列一律以原始位置兜底）。有这两条，"先筛后排"与"先排后筛"
  // 在并列项上才会给出同一个顺序。
  assert.deepEqual(
    filterThenSort.body.map((row) => row.cells[1]?.text ?? ''),
    sortThenFilter.body.map((row) => row.cells[1]?.text ?? ''),
  );
});

test('筛选之后排序，排的是留下的那些行', () => {
  const sorted = sortRows(filterRows(tableOf(['b', 'a', 'c']), [contains('a')]), {
    column: 0,
    direction: 'asc',
  });
  assert.deepEqual(sorted.body.map((row) => row.cells[0]?.text ?? ''), ['a']);
});

// ---------------------------------------------------------------------------
// 8. 从真实的 GFM 表格筛选
// ---------------------------------------------------------------------------

test('从真实的 GFM 表格筛选', () => {
  const markdown = [
    '| 名称 | 数量 |',
    '| :--- | ---: |',
    '| 苹果 | 10 |',
    '| 香蕉 | 9 |',
    '| 梨 | 100 |',
    '| 苹果派 | 3 |',
  ].join('\n');

  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);
  const model = readTable(block);
  assert.ok(model !== null);

  assert.deepEqual(
    filterRows(model, [contains('苹果')]).body.map((row) => row.cells[0]?.text ?? ''),
    ['苹果', '苹果派'],
  );
  // 数量在第 1 列 —— 列号写错时的症状是"一行都不剩"（那一列全是文本 ⇒ 不匹配），
  // 所以这条同时钉住了"按列筛"这件事。
  assert.deepEqual(
    filterRows(model, [compare('ge', 10, 1)]).body.map((row) => row.cells[0]?.text ?? ''),
    ['苹果', '梨'],
  );
});
