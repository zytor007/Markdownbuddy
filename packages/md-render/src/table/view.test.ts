/**
 * 视图管线的测试。
 *
 * 这个文件里最值钱的两条是"**隐藏一列之后，排序 / 筛选仍然按源码列号生效**"。
 * 它们不是"顺序对了"的同义反复 —— 它们是**唯一**能区分"先投影"与"后投影"的
 * 判据，而"先投影"这个错法的症状是"排的是旁边那一列"，屏幕上只是顺序有点怪。
 *
 * 其余的用例守三件事：空视图要早退（原样返回同一个模型）、三件一起时要按
 * 筛→排→投影的顺序、`viewSummary` 的三个数字要从管线结果推出来。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { renderDocument } from '../render.ts';
import { allCellTexts, readTable, type TableModel } from './model.ts';
import {
  applyView,
  EMPTY_VIEW,
  viewSummary,
  withColumnFilter,
  withSort,
  withToggledColumn,
  type TableView,
} from './view.ts';

// ---------------------------------------------------------------------------
// 语料
// ---------------------------------------------------------------------------

/**
 * 四行三列。
 *
 * 刻意让**每列的值都能区分开**：`名` 各不相同、`量` 有大小关系、`备注` 互不相同。
 * 这样"排错了列""筛错了列"都会给出不同的结果，而不是碰巧相同。
 */
const FOUR_ROWS = [
  '| 名 | 量 | 备注 |',
  '| :--- | ---: | :--- |',
  '| 苹果 | 10 | 脆 |',
  '| 梨 | 100 | 甜 |',
  '| 桃 | 9 | 软 |',
  '| 橙 | 50 | 酸 |',
].join('\n');

function fourRows(): TableModel {
  const [block] = splitBlocks(renderDocument(FOUR_ROWS).nodes);
  assert.ok(block !== undefined, '前置：应该有一个块');
  const model = readTable(block);
  assert.ok(model !== null, '前置：应该读出表格模型');
  assert.equal(model.columnCount, 3, '前置：三列');
  assert.equal(model.body.length, 4, '前置：四行');
  return model;
}

/** 投影后每一行的前两格（`名` 与 `量`）—— 报错时看得清是哪一行。 */
function namesAndAmounts(table: TableModel): readonly (readonly string[])[] {
  return table.body.map((row) => row.cells.map((cell) => cell.text));
}

// ---------------------------------------------------------------------------
// 1. 空视图 / 单件
// ---------------------------------------------------------------------------

test('空视图 ⇒ 原样返回同一个模型，映射是恒等', () => {
  const table = fourRows();
  const projection = applyView(table, EMPTY_VIEW);

  assert.equal(projection.model, table);
  assert.deepEqual(projection.sourceColumns, [0, 1, 2]);
});

test('只排序', () => {
  const table = fourRows();
  const { model } = applyView(table, { ...EMPTY_VIEW, sort: { column: 1, direction: 'asc' } });

  assert.deepEqual(
    model.body.map((row) => row.cells[0]?.text ?? ''),
    ['桃', '苹果', '橙', '梨'],
  );
});

test('只筛选', () => {
  const table = fourRows();
  const { model } = applyView(table, {
    ...EMPTY_VIEW,
    filters: [{ kind: 'compare', column: 1, op: 'ge', value: 50 }],
  });

  assert.deepEqual(
    model.body.map((row) => row.cells[0]?.text ?? ''),
    ['梨', '橙'],
  );
});

test('只隐藏列', () => {
  const table = fourRows();
  const { model, sourceColumns } = applyView(table, { ...EMPTY_VIEW, visibility: [true, false, true] });

  assert.deepEqual(sourceColumns, [0, 2]);
  assert.deepEqual(namesAndAmounts(model)[0], ['苹果', '脆']);
});

// ---------------------------------------------------------------------------
// 2. ⚠️ 投影必须最后做 —— 两条核心判据
// ---------------------------------------------------------------------------

test('⚠️ 隐藏一列之后，排序仍按**源码列号**生效', () => {
  const table = fourRows();

  // 藏掉第 0 列（名），剩下的两列是源码第 1、2 列。`sort.column` 仍写 **1**。
  const { model } = applyView(table, {
    ...EMPTY_VIEW,
    sort: { column: 1, direction: 'asc' },
    visibility: [false, true, true],
  });

  // 按"量"升序：9(桃) / 10(苹果) / 50(橙) / 100(梨)。
  assert.deepEqual(
    model.body.map((row) => row.cells[0]?.text ?? ''),
    ['9', '10', '50', '100'],
  );

  // 若实现**先投影再排序**：投影后列号 1 落到"备注"上，按备注码点升序
  // （酸 / 脆 / 软 / 甜 是 `U+9178` / `U+8106` / `U+8F6F` / `U+751C` ⇒ 甜 / 脆 / 软 / 酸）
  // ⇒ 量的顺序会变成 `100 / 10 / 9 / 50`，与上面完全不同。
  assert.notDeepEqual(
    model.body.map((row) => row.cells[0]?.text ?? ''),
    ['100', '10', '9', '50'],
    '这一条是"先投影再排序"那个错法的指纹',
  );
});

test('⚠️ 隐藏一列之后，筛选仍按**源码列号**生效', () => {
  const table = fourRows();

  // 藏掉第 2 列（备注），但筛的正是源码第 2 列。
  const { model, sourceColumns } = applyView(table, {
    ...EMPTY_VIEW,
    filters: [{ kind: 'contains', column: 2, query: '软' }],
    visibility: [true, true, false],
  });

  assert.deepEqual(sourceColumns, [0, 1]);
  assert.deepEqual(namesAndAmounts(model), [['桃', '9']]);

  // 若实现**先投影再筛选**：投影后只有两列，`column: 2` 越界 ⇒ 那一条**不生效**
  // ⇒ 四行全留下（`filterRows` 的口径是"坏条件跳过"，不是"筛掉全部"）。
  assert.notEqual(model.body.length, 4, '这一条是"先投影再筛选"那个错法的指纹');
});

// ---------------------------------------------------------------------------
// 3. 三件一起
// ---------------------------------------------------------------------------

test('三件一起：先筛、再排、最后投影', () => {
  const table = fourRows();

  const view: TableView = {
    sort: { column: 1, direction: 'desc' },
    filters: [{ kind: 'compare', column: 1, op: 'ge', value: 10 }],
    visibility: [true, true, false],
  };

  const { model, sourceColumns } = applyView(table, view);

  // 筛：量 ≥ 10 ⇒ 苹果(10) / 梨(100) / 橙(50)
  // 排：量降序 ⇒ 梨(100) / 橙(50) / 苹果(10)
  // 投影：藏掉备注 ⇒ [名, 量]
  assert.deepEqual(sourceColumns, [0, 1]);
  assert.deepEqual(namesAndAmounts(model), [
    ['梨', '100'],
    ['橙', '50'],
    ['苹果', '10'],
  ]);
});

test('筛掉的行不会出现在排序结果里，排的是留下的那些', () => {
  const table = fourRows();
  const { model } = applyView(table, {
    ...EMPTY_VIEW,
    sort: { column: 1, direction: 'asc' },
    filters: [{ kind: 'compare', column: 1, op: 'lt', value: 50 }],
  });

  assert.deepEqual(
    model.body.map((row) => row.cells[0]?.text ?? ''),
    ['桃', '苹果'],
  );
});

// ---------------------------------------------------------------------------
// 4. viewSummary
// ---------------------------------------------------------------------------

test('`viewSummary` 的三个数字', () => {
  const table = fourRows();
  const view: TableView = {
    sort: { column: 1, direction: 'desc' },
    filters: [{ kind: 'compare', column: 1, op: 'ge', value: 10 }],
    visibility: [true, true, false],
  };

  assert.deepEqual(viewSummary(table, view), { total: 4, shown: 3, hiddenColumns: 1 });
});

test('空视图的账：一行不少、一列不藏', () => {
  const table = fourRows();
  assert.deepEqual(viewSummary(table, EMPTY_VIEW), { total: 4, shown: 4, hiddenColumns: 0 });
});

test('⚠️ `hiddenColumns` 从投影结果推出来，而不是数 `visibility` 里几个 `false`', () => {
  // 可见性数组比列数**长**（会话文件里的旧数据）：多出来的那些不算列。
  const table = fourRows();
  const view: TableView = { ...EMPTY_VIEW, visibility: [true, false, false, false, false] };

  assert.deepEqual(viewSummary(table, view), { total: 4, shown: 4, hiddenColumns: 2 });
});

// ---------------------------------------------------------------------------
// 5. 不改输入 / 可序列化
// ---------------------------------------------------------------------------

test('`applyView` 不改输入', () => {
  const table = fourRows();
  const before = allCellTexts(table);

  const { model } = applyView(table, {
    ...EMPTY_VIEW,
    sort: { column: 0, direction: 'desc' },
    visibility: [true, false, false],
  });
  (model.body as { length: number }).length = 0;

  assert.deepEqual(allCellTexts(table), before);
});

test('视图状态是纯数据，能过 JSON 往返（可以进会话文件）', () => {
  const table = fourRows();
  const view: TableView = {
    sort: { column: 2, direction: 'asc' },
    filters: [{ kind: 'contains', column: 0, query: '梨' }],
    visibility: [true, false, true],
  };

  const back = JSON.parse(JSON.stringify(view)) as TableView;
  assert.deepEqual(applyView(table, back).model, applyView(table, view).model);
});

// ---------------------------------------------------------------------------
// 6. 界面动作 → 新视图（T10b）
//
// 界面（`paint.ts` 的监听 + `blocks.ts` 的 mounter）只把一次点击 / 一次输入
// **翻译**成下面三个函数之一。判断全在这里，于是"点第二列的复选框藏了第三列"
// 这类错法在裸 Node 里就能钉住。
//
// 三个函数都**返回新对象、永不改输入**；唯一的例外是"这次动作被拒绝"——那时
// 交回的是**同一个引用**，所以判据写 `assert.equal(next, before)` 而不是"内容相等"
//（内容相等在"切换一个已经可见的列"时也会成立，那正是突变验证里逃逸过的形状）。
// ---------------------------------------------------------------------------

test('`withSort`：换排序，筛选与显隐原样带过去', () => {
  const view: TableView = {
    sort: { column: 0, direction: 'asc' },
    filters: [{ kind: 'contains', column: 1, query: '量' }],
    visibility: [true, false, true],
  };

  const next = withSort(view, { column: 2, direction: 'desc' });

  assert.deepEqual(next.sort, { column: 2, direction: 'desc' });
  assert.deepEqual(next.filters, view.filters);
  assert.deepEqual(next.visibility, view.visibility);
  assert.notEqual(next, view, '交回新对象');
});

test('`withSort(view, null)`：回到文档顺序', () => {
  const view: TableView = { ...EMPTY_VIEW, sort: { column: 1, direction: 'desc' } };
  assert.equal(withSort(view, null).sort, null);
});

test('`withColumnFilter`：加一条条件', () => {
  const next = withColumnFilter(EMPTY_VIEW, 2, { kind: 'contains', column: 2, query: '软' });
  assert.deepEqual(next.filters, [{ kind: 'contains', column: 2, query: '软' }]);
});

test('⚠️ `withColumnFilter`：换同列的条件 ⇒ 旧的被**顶掉**，不留两条', () => {
  // 同列只有一个输入框，允许两条的话"清空输入框"就不知道该删哪一条 ——
  // 于是取消筛选会静默删错（或者根本没删掉）。
  const view: TableView = {
    ...EMPTY_VIEW,
    filters: [
      { kind: 'contains', column: 0, query: 'a' },
      { kind: 'compare', column: 1, op: 'ge', value: 1 },
      { kind: 'contains', column: 2, query: 'c' },
    ],
  };

  const next = withColumnFilter(view, 1, { kind: 'compare', column: 1, op: 'lt', value: 9 });

  assert.deepEqual(next.filters, [
    { kind: 'contains', column: 0, query: 'a' },
    { kind: 'contains', column: 2, query: 'c' },
    { kind: 'compare', column: 1, op: 'lt', value: 9 },
  ]);
  assert.equal(
    next.filters.filter((filter) => filter.column === 1).length,
    1,
    '第 1 列只剩一条',
  );
});

test('`withColumnFilter(null)`：只删那一列的条件，别人的一个不动', () => {
  const view: TableView = {
    ...EMPTY_VIEW,
    filters: [
      { kind: 'contains', column: 0, query: 'a' },
      { kind: 'compare', column: 1, op: 'ge', value: 1 },
      { kind: 'contains', column: 2, query: 'c' },
    ],
  };

  const next = withColumnFilter(view, 1, null);

  assert.deepEqual(next.filters, [
    { kind: 'contains', column: 0, query: 'a' },
    { kind: 'contains', column: 2, query: 'c' },
  ]);
});

test('`withColumnFilter(null)` 在那一列本来就没条件时也不出错', () => {
  const next = withColumnFilter(EMPTY_VIEW, 3, null);
  assert.deepEqual(next.filters, []);
});

test('⚠️ `withColumnFilter`：条件的列号与参数不符 ⇒ 当场抛', () => {
  // 宽容地"按参数里的列号存起来"会让"点第三列的输入框筛了第二列"变成一条
  // **不报错**的错法 —— 而屏幕上只是"筛出来的行不对"。
  assert.throws(
    () => withColumnFilter(EMPTY_VIEW, 2, { kind: 'contains', column: 3, query: 'x' }),
    /必须一致/,
  );
  // `null` 没有列号可对，任何列号都合法（那是"这一列不筛"）。
  assert.doesNotThrow(() => withColumnFilter(EMPTY_VIEW, 7, null));
});

test('⚠️ `withToggledColumn`：初始视图（`visibility` 是**空数组**）上第一下必须生效', () => {
  // `EMPTY_VIEW.visibility` 是 `[]`，而 `toggleColumnVisibility` 对"列号不小于
  // 数组长度"一律原样返回（那是它自己的越界口径）。不先归一化的话，用户点的
  // **第一下**会被静默拒绝 —— 界面上就是"勾选框点不动"，而 `projectTable` 那边
  // 照旧把空数组当成"全部可见"，于是渲染完全正常。
  assert.deepEqual(EMPTY_VIEW.visibility, [], '前置：初始视图的可见性是空数组');

  const next = withToggledColumn(EMPTY_VIEW, 1, 3);

  assert.deepEqual(next.visibility, [true, false, true]);
  assert.notEqual(next, EMPTY_VIEW, '第一下是**生效**的（不是"原样退回"）');
});

test('`withToggledColumn`：切换两次回到全可见', () => {
  const once = withToggledColumn(EMPTY_VIEW, 0, 2);
  const twice = withToggledColumn(once, 0, 2);
  assert.deepEqual(twice.visibility, [true, true]);
});

test('⚠️ `withToggledColumn`：藏掉最后一列会被拒绝，且交回**同一个引用**', () => {
  // 判据写在 `visibility.ts`（"至少留一列"），这里只是把视图那一格换掉。
  // 判据必须是**引用相等**：内容相等在"切换一个已经可见的列"时也会成立。
  const view: TableView = { ...EMPTY_VIEW, visibility: [true, false] };

  const next = withToggledColumn(view, 0, 2);

  assert.equal(next, view, '被拒绝时必须交回同一个引用');
});

test('三个动作都**不改输入**视图', () => {
  const view: TableView = {
    sort: { column: 1, direction: 'asc' },
    filters: [{ kind: 'contains', column: 0, query: 'a' }],
    visibility: [true, false],
  };
  const before = JSON.stringify(view);

  withSort(view, null);
  withColumnFilter(view, 0, null);
  withToggledColumn(view, 1, 2);

  assert.equal(JSON.stringify(view), before);
});
