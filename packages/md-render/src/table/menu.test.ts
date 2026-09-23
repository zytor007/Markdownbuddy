/**
 * 交互条**判据层**（`menu.ts`）的测试。
 *
 * 这个文件守的是四类"写在界面里就测不出来的判断"：
 *
 * 1. **空输入框 vs 一条条件**（`filterFromQuery`）。若实现把空串交成
 *    `{kind:'contains', query:''}`，结果上等价（`includes('')` 恒真）—— 但摘要会虚报
 *    "已筛选"，而表格一行没少。所以这里既断言"空 ⇒ `null`"，也**断言它不是一条恒真条件**。
 * 2. **解析不出来的数字**（`filterFromCompare`）。`abc` 必须交 `null`（=这一条不生效），
 *    不许交 `{value: NaN}` —— 后者会让表格**空掉**，而用户看不出原因。
 * 3. **菜单按源码列数列，不按投影后列数**（`menuColumns`）。这一条没有报错点：
 *    按投影结果列菜单时，藏掉第 0 列之后菜单里只剩两项，用户**再也没有入口**
 *    把那一列放回来。这里的用例把"投影后的模型交给 `menuColumns`"长什么样也钉下来，
 *    好让这条错法有一个可指认的指纹。
 * 4. **"什么都没改就不显示摘要"**（`summaryText`）。一个永远显示"显示 20 / 20 行"
 *    的提示条会让用户学会无视它，于是它在该出现时也看不见了。
 * 5. **复制按钮的清单与文案从格式表派生**（`copyButtons` / `COPY_FORMAT_LABELS`）。
 *    加一种导出格式而忘了加按钮文案是**类型错误**（`Record<ExportFormat, …>`），
 *    但"三种格式的文案串位了"不是 —— 那是一条只会在用户点了才发现的错法。
 *
 * ⚠️ 期望值一律**另写死一份**（工作约定 18）：`COMPARE_OP_ITEMS` 那条不变量遍历
 * `COMPARE_OPS` 生成语料，但六个 op 的**字面量**与六条文案都另写一遍 —— 否则
 * "给 op 改名"这种改动会让断言跟着一起动。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { COPY_DONE, COPY_FAILED, COPY_IDLE, COPY_KEYS } from '../copy.ts';
import { MESSAGE_KEYS, message } from '../i18n.ts';
import { renderDocument } from '../render.ts';
import { columnKinds } from './columns.ts';
import {
  columnHeaderText,
  COMPARE_OP_ITEMS,
  COMPARE_OP_KEYS,
  COPY_FORMAT_KEYS,
  DEFAULT_COMPARE_OP,
  copyButtons,
  filterFromCompare,
  filterFromQuery,
  hiddenSortColumn,
  isCompareOp,
  MENU_KEYS,
  menuColumns,
  noticeFor,
  predicateFor,
  summaryMessages,
} from './menu.ts';
import { readTable, type TableCell, type TableModel, type TableRow } from './model.ts';
import { EXPORT_FORMATS } from './serialize.ts';
import { EMPTY_VIEW, applyView, type TableView } from './view.ts';

// ---------------------------------------------------------------------------
// 语料
// ---------------------------------------------------------------------------

/**
 * 四行三列。每列的值都互不相同，于是"筛错列""排错列"会给出**不同的**结果，
 * 而不是碰巧一样。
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

/** 手造一格。 */
function cell(text: string): TableCell {
  return { text, align: null };
}

/** 手造一行。 */
function row(index: number, ...texts: string[]): TableRow {
  return { index, cells: texts.map(cell) };
}

// ---------------------------------------------------------------------------
// 1. predicateFor —— 数字列给"比较"、其余给"包含"
// ---------------------------------------------------------------------------

test('`predicateFor`：只有数字列给比较', () => {
  assert.equal(predicateFor('number'), 'compare');
  assert.equal(predicateFor('text'), 'contains');
  // 空列给"包含"而不是"比较"：一列全是空时没有可比的数值，给个比较框只会
  // 让用户输入数字、然后看着一张空表（`filter.ts` 里非数值格在比较下不匹配）。
  assert.equal(predicateFor('blank'), 'contains');
});

test('`predicateFor` 的两个结果互不相同 —— 否则这条判据没有区分力', () => {
  assert.notEqual(predicateFor('number'), predicateFor('text'));
});

// ---------------------------------------------------------------------------
// 2. filterFromQuery —— 空输入框交 null，而不是一条恒真条件
// ---------------------------------------------------------------------------

test('`filterFromQuery`：正常文字交一条 contains', () => {
  assert.deepEqual(filterFromQuery(2, '软'), { kind: 'contains', column: 2, query: '软' });
});

test('⚠️ 空输入框交 `null`（= 不筛），而不是一条恒真的条件', () => {
  assert.equal(filterFromQuery(0, ''), null);

  // 指纹：下面这两种写法都不许出现。`includes('')` 恒真 ⇒ 结果上等价，
  // 但 `filterRows` 的早退按"有没有条件"走，于是空输入框会让表格每帧重建模型，
  // 而且摘要会虚报"已筛选：显示 4 / 4 行"。
  const vacuous = filterFromQuery(0, '');
  assert.notDeepEqual(vacuous, { kind: 'contains', column: 0, query: '' });
});

test('⚠️ 只有空白的输入框也交 `null` —— 剥空白之后才判', () => {
  // 若按字面用，`includes('  ')` 会把几乎所有行筛掉，而用户以为自己什么都没输。
  assert.equal(filterFromQuery(1, '   '), null);
  assert.equal(filterFromQuery(1, '\t\n '), null);
});

test('`filterFromQuery`：前后的空白被剥掉，中间的保留', () => {
  assert.deepEqual(filterFromQuery(0, '  苹果  '), { kind: 'contains', column: 0, query: '苹果' });
  assert.deepEqual(filterFromQuery(0, ' 苹 果 '), { kind: 'contains', column: 0, query: '苹 果' });
});

test('`filterFromQuery` 交回的列号就是参数里的列号', () => {
  assert.equal(filterFromQuery(7, 'x')?.column, 7);
});

// ---------------------------------------------------------------------------
// 3. filterFromCompare —— 解析不出来就不生效，而不是筛掉全部
// ---------------------------------------------------------------------------

/** 比较条件里解析出来的数值。不是 `compare` 条件时直接炸 —— 免得断言写在一个 `undefined` 上。 */
function compareValue(text: string): number {
  const filter = filterFromCompare(1, 'ge', text);
  assert.ok(filter !== null && filter.kind === 'compare', `「${text}」应该解析成一条比较条件`);
  return filter.value;
}

test('`filterFromCompare`：认得的数值写法', () => {
  assert.deepEqual(filterFromCompare(1, 'ge', '50'), { kind: 'compare', column: 1, op: 'ge', value: 50 });
  // 解析走 `numericValue()` —— 与排序、列类型同一份（`number.ts` 那张表里的写法）。
  assert.equal(compareValue('1,024'), 1024);
  assert.equal(compareValue('12,345,678'), 12345678);
  assert.equal(compareValue('¥12'), 12);
  assert.equal(compareValue('12%'), 12);
  assert.equal(compareValue('-3.5'), -3.5);
  assert.equal(compareValue('+3'), 3);
});

test('⚠️ 解析不出来的数字交 `null`（这一条不生效），而不是"筛掉全部"', () => {
  for (const bad of ['abc', '1.2.3', 'v1.2', '2026-09-13', '１２３', '', '   ']) {
    assert.equal(filterFromCompare(1, 'ge', bad), null, `「${bad}」不该变成一条条件`);
  }

  // 指纹：`{value: NaN}` 会让 `compare` 谓词的每一格都不匹配 ⇒ **表格空掉**，
  // 而屏幕上没有任何东西说明"是那一格输入有问题"。
  assert.notDeepEqual(filterFromCompare(1, 'ge', 'abc'), { kind: 'compare', column: 1, op: 'ge', value: NaN });
});

test('`filterFromCompare` 原样带上 op 与列号', () => {
  assert.deepEqual(filterFromCompare(3, 'ne', '7'), { kind: 'compare', column: 3, op: 'ne', value: 7 });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 4. columnHeaderText —— 只回答"这一列**有没有自己的名字**"
// ---------------------------------------------------------------------------

test('`columnHeaderText`：有表头就交表头文字', () => {
  const table = fourRows();
  assert.equal(columnHeaderText(table, 0), '名');
  assert.equal(columnHeaderText(table, 1), '量');
  assert.equal(columnHeaderText(table, 2), '备注');
});

test('`columnHeaderText`：空表头 / 纯空白 ⇒ `null`（名字由界面兜底）', () => {
  const table: TableModel = {
    header: row(0, '', '量', '   '),
    body: [row(1, 'a', '1', 'x')],
    columnCount: 3,
  };

  assert.equal(columnHeaderText(table, 0), null);
  assert.equal(columnHeaderText(table, 1), '量');
  // 只有空白的表头也算空（与 `filterFromQuery` 同样先 trim）。
  assert.equal(columnHeaderText(table, 2), null);
});

test('`columnHeaderText`：连表头行都没有时交 `null`，不抛', () => {
  const table: TableModel = { header: null, body: [row(1, 'a')], columnCount: 1 };
  assert.equal(columnHeaderText(table, 0), null);
});

test('⚠️ 空表头必须交 `null`（不能交空串）—— 兜底那条键的存在理由就是这个', () => {
  // 交空串的话，界面拿到的就是"有名字、名字是空的"⇒ 复选框与输入框没有可读名字，
  // 而那是**静默**的（读屏只念"复选框"三个字）。
  // ⚠️ 兜底那句中文（`第 {index} 列`）现在钉在应用层（`locales.test.ts`）——
  // 字符串不在这里了，判据也不能留在这里。
  const table: TableModel = { header: row(0, ''), body: [row(1, 'a')], columnCount: 1 };
  assert.equal(columnHeaderText(table, 0), null, '空表头必须交 null');
});


// 5. menuColumns —— 全部**源码**列（含已隐藏的）
// ---------------------------------------------------------------------------

test('`menuColumns`：列出全部列，列号是源码列号、升序', () => {
  const table = fourRows();
  assert.deepEqual(menuColumns(table).map((column) => column.column), [0, 1, 2]);
});

test('`menuColumns`：每列带上名字、类型、控件种类', () => {
  const table = fourRows();
  const columns = menuColumns(table);

  assert.deepEqual(columns.map((column) => column.header), ['名', '量', '备注']);
  assert.deepEqual(columns.map((column) => column.kind), ['text', 'number', 'text']);
  assert.deepEqual(columns.map((column) => column.predicate), ['contains', 'compare', 'contains']);
});

test('`menuColumns` 的 predicate 与 columnKinds 一致（不是另算一遍）', () => {
  const table = fourRows();
  const kinds = columnKinds(table);
  assert.deepEqual(
    menuColumns(table).map((column) => column.predicate),
    kinds.map((kind) => predicateFor(kind)),
  );
});

test('⚠️ `menuColumns` 收的是**表**不是视图 —— 藏掉一列之后菜单项一个不少', () => {
  const table = fourRows();
  const view: TableView = { ...EMPTY_VIEW, visibility: [false, true, true] };

  // 视图只影响 `applyView` 的结果；菜单仍然按 `table.columnCount` 列。
  assert.deepEqual(view.visibility, [false, true, true], '前置：视图确实藏了第 0 列');
  assert.deepEqual(menuColumns(table).map((column) => column.column), [0, 1, 2]);
});

test('⚠️ 指纹：把**投影后**的模型交给 `menuColumns` 会少一项、且列号错位', () => {
  const table = fourRows();
  const projected = applyView(table, { ...EMPTY_VIEW, visibility: [false, true, true] }).model;

  assert.equal(projected.columnCount, 2, '前置：投影后模型只剩两列');

  const columns = menuColumns(projected);
  // 这就是"按投影结果列菜单"的样子：只剩两项 ⇒ 用户没有入口把第 0 列放回来；
  // 而且第一项的名字是「量」（源码第 1 列）却挂着列号 0 —— 点它藏错列。
  assert.deepEqual(columns.map((column) => column.column), [0, 1]);
  assert.deepEqual(columns.map((column) => column.header), ['量', '备注']);
  assert.notDeepEqual(columns.map((column) => column.column), [0, 1, 2]);
});

test('`menuColumns`：全空列按"包含"给控件（`blank` 不是 `compare`）', () => {
  const table: TableModel = {
    header: row(0, '空', '有'),
    body: [row(1, '', 'x')],
    columnCount: 2,
  };
  assert.deepEqual(menuColumns(table).map((column) => column.kind), ['blank', 'text']);
  assert.deepEqual(menuColumns(table).map((column) => column.predicate), ['contains', 'contains']);
});

test('`menuColumns`：混了数字与文字的列按文本（与 `columns.ts` 同一刀）', () => {
  const table: TableModel = {
    header: row(0, '值'),
    body: [row(1, '10'), row(2, 'N/A')],
    columnCount: 1,
  };
  assert.deepEqual(menuColumns(table).map((column) => column.predicate), ['contains']);
});

test('`menuColumns` 不改输入，交回的数组不共享内部结构', () => {
  const table = fourRows();
  const first = menuColumns(table);
  const second = menuColumns(table);
  assert.notEqual(first, second);
  assert.deepEqual(first.map((column) => column.column), second.map((column) => column.column));
});

// ---------------------------------------------------------------------------
// 6. 比较符：表级不变量 + 另写死一份的字面量
// ---------------------------------------------------------------------------

test('`COMPARE_OP_ITEMS` 一条不落：六个 op、顺序与 `COMPARE_OPS` 一致', () => {
  assert.deepEqual(
    COMPARE_OP_ITEMS.map((item) => item.op),
    ['gt', 'ge', 'lt', 'le', 'eq', 'ne'],
  );
});

test('`COMPARE_OP_ITEMS` 每一项的文案**键**来自 `COMPARE_OP_KEYS`，且互不相同', () => {
  const keys = COMPARE_OP_ITEMS.map((item) => item.key);
  // ⚠️ 键的**取值**逐字写死（工作约定 18）。那六个中文词（`大于 >` …）钉在应用层
  // —— 字符串已经不在这里了，判据也不能留在这里（`locales.test.ts`）。
  assert.deepEqual(keys, [
    'table.op.gt',
    'table.op.ge',
    'table.op.lt',
    'table.op.le',
    'table.op.eq',
    'table.op.ne',
  ]);
  for (const item of COMPARE_OP_ITEMS) {
    assert.equal(item.key, COMPARE_OP_KEYS[item.op]);
    assert.ok(item.key.length > 0, `「${item.op}」的键不该为空`);
  }
  assert.equal(new Set(keys).size, keys.length, '六条键两两不同');
});

test('`COMPARE_OP_KEYS` 的键齐全（加一个 op 忘加文案是类型错误，这里是运行时兜底）', () => {
  assert.deepEqual(
    Object.keys(COMPARE_OP_KEYS).sort(),
    ['eq', 'ge', 'gt', 'le', 'lt', 'ne'],
  );
});

test('`DEFAULT_COMPARE_OP` 是"不小于"', () => {
  // 选它不是选"大于"：数字列最常见的用法是"不低于某个数"，而 `>` 会把等于那行也筛掉。
  assert.equal(DEFAULT_COMPARE_OP, 'ge');
  assert.ok(isCompareOp(DEFAULT_COMPARE_OP), '默认值本身必须是合法 op');
});

test('`isCompareOp`：六个都认，其余一律不认', () => {
  for (const op of ['gt', 'ge', 'lt', 'le', 'eq', 'ne']) {
    assert.equal(isCompareOp(op), true, `「${op}」应该被认`);
  }
  for (const bad of ['', 'GE', 'gt ', ' gte', 'nt', 'equals', 'toString', 'constructor']) {
    assert.equal(isCompareOp(bad), false, `「${bad}」不该被认`);
  }
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 7. hiddenSortColumn —— 只有"排的那列被藏了"才交**列号**
// ---------------------------------------------------------------------------

test('`hiddenSortColumn`：没排序时交 `null`', () => {
  assert.equal(hiddenSortColumn(EMPTY_VIEW), null);
});

test('`hiddenSortColumn`：排的那列**可见**时交 `null`（`aria-sort` 自己说得清）', () => {
  const view: TableView = { ...EMPTY_VIEW, sort: { column: 1, direction: 'asc' }, visibility: [true, true, true] };
  assert.equal(hiddenSortColumn(view), null);
});

test('⚠️ `hiddenSortColumn`：排的那列**被藏了**时交**列号**（名字由界面翻）', () => {
  // T12d 之前这里交的是**列名**（内部走兜底）⇒ 中文落在渲染核心里。
  // 现在它只回答"是哪一列"：`noticeFor` 的第三个参数收"翻好的名字"。
  const view: TableView = { ...EMPTY_VIEW, sort: { column: 1, direction: 'asc' }, visibility: [true, false, true] };
  assert.equal(hiddenSortColumn(view), 1);
});

test('`hiddenSortColumn`：藏的是**别的**列时交 `null`', () => {
  const view: TableView = { ...EMPTY_VIEW, sort: { column: 1, direction: 'asc' }, visibility: [false, true, true] };
  assert.equal(hiddenSortColumn(view), null);
});

test('`hiddenSortColumn`：把排的那列藏了之后**排序本身仍在生效**', () => {
  const table = fourRows();
  const view: TableView = { ...EMPTY_VIEW, sort: { column: 1, direction: 'asc' }, visibility: [true, false, true] };

  // 说明文字说的是"它还在生效、只是那一列看不见" —— 所以行序必须真的变了。
  const { model } = applyView(table, view);
  assert.deepEqual(model.body.map((entry) => entry.cells[0]?.text ?? ''), ['桃', '苹果', '橙', '梨']);
  assert.equal(hiddenSortColumn(view), 1);
});


// ⚠️ 这里原先还有一条"空表头时照交列号"的用例，T12d 把它**删了**：
// `hiddenSortColumn` 现在只收 `view`（表头根本进不来），于是那条用例无论实现怎么改
// 都会绿 —— 造不出区分输入的判据不该留着（工作惯例：先问"这是缺用例，还是这道守卫
// 本来就多余"）。兜底名字那一半由应用层钉着（`locales.test.ts`）。

// ---------------------------------------------------------------------------
// 8. summaryMessages —— 什么都没改就交空数组
// ---------------------------------------------------------------------------

test('⚠️ `summaryMessages`：什么都没改 ⇒ 空数组（那一行不显示）', () => {
  assert.deepEqual(summaryMessages({ total: 4, shown: 4, hiddenColumns: 0, hiddenSortName: null }), []);
});

test('`summaryMessages`：只筛了', () => {
  assert.deepEqual(summaryMessages({ total: 4, shown: 2, hiddenColumns: 0, hiddenSortName: null }), [
    message(MESSAGE_KEYS.tableSummaryFiltered, { shown: '2', total: '4' }),
  ]);
});

test('`summaryMessages`：只藏了列', () => {
  assert.deepEqual(summaryMessages({ total: 4, shown: 4, hiddenColumns: 2, hiddenSortName: null }), [
    message(MESSAGE_KEYS.tableSummaryHiddenColumns, { count: '2' }),
  ]);
});

test('`summaryMessages`：只藏了排序的那列', () => {
  assert.deepEqual(summaryMessages({ total: 4, shown: 4, hiddenColumns: 0, hiddenSortName: '量' }), [
    message(MESSAGE_KEYS.tableSummarySortedHidden, { label: '量' }),
  ]);
});

test('`summaryMessages`：三段齐全、顺序固定为 筛→藏→排（连接在界面层）', () => {
  // ⚠️ T12d 起这里**交回三段**而不是拼好的中文串：分隔符本身也是界面文案
  // （不同语言的分隔习惯不一样）⇒「连起来长什么样」那条判据搬到了
  // `apps/desktop/src/locales/locales.test.ts`。
  assert.deepEqual(summaryMessages({ total: 4, shown: 3, hiddenColumns: 1, hiddenSortName: '量' }), [
    message(MESSAGE_KEYS.tableSummaryFiltered, { shown: '3', total: '4' }),
    message(MESSAGE_KEYS.tableSummaryHiddenColumns, { count: '1' }),
    message(MESSAGE_KEYS.tableSummarySortedHidden, { label: '量' }),
  ]);
});

test('`summaryMessages`：`hiddenColumns: 0` 与 `> 0` 的边界 —— 0 不出话', () => {
  const withZero = summaryMessages({ total: 4, shown: 4, hiddenColumns: 0, hiddenSortName: null });
  const withOne = summaryMessages({ total: 4, shown: 4, hiddenColumns: 1, hiddenSortName: null });
  assert.deepEqual(withZero, []);
  assert.equal(withOne.length, 1);
});

test('`summaryMessages`：`shown === total` 时不出「已筛选」（即使总数不是 4）', () => {
  assert.deepEqual(summaryMessages({ total: 0, shown: 0, hiddenColumns: 0, hiddenSortName: null }), []);
});

// ---------------------------------------------------------------------------
// 9. noticeFor —— 三个事实一次算完
// ---------------------------------------------------------------------------

test('`noticeFor`：空视图 ⇒ 空数组', () => {
  assert.deepEqual(noticeFor(fourRows(), EMPTY_VIEW, null), []);
});

test('`noticeFor`：筛选 + 藏列 + 藏了排序列，三段一次算出来', () => {
  const table = fourRows();
  const view: TableView = {
    sort: { column: 1, direction: 'desc' },
    filters: [{ kind: 'compare', column: 1, op: 'ge', value: 50 }],
    visibility: [false, true, true],
  };

  // 筛：量 ≥ 50 ⇒ 梨(100) / 橙(50) 两行；藏：第 0 列；排：第 1 列（可见 ⇒ 不出话）。
  assert.deepEqual(noticeFor(table, view, null), [
    message(MESSAGE_KEYS.tableSummaryFiltered, { shown: '2', total: '4' }),
    message(MESSAGE_KEYS.tableSummaryHiddenColumns, { count: '1' }),
  ]);
});

test('`noticeFor`：排序列被藏时把那段也带上', () => {
  const table = fourRows();
  const view: TableView = {
    sort: { column: 2, direction: 'asc' },
    filters: [],
    visibility: [true, true, false],
  };

  // ⚠️ 第三个参数就是"那一列叫什么" —— 界面翻好了传进来（T12d）。
  assert.deepEqual(noticeFor(table, view, '备注'), [
    message(MESSAGE_KEYS.tableSummaryHiddenColumns, { count: '1' }),
    message(MESSAGE_KEYS.tableSummarySortedHidden, { label: '备注' }),
  ]);
});

test('`noticeFor` 与 `summaryMessages(viewSummary)` 是同一份口径（不各算一遍）', () => {
  const table = fourRows();
  const view: TableView = {
    sort: { column: 0, direction: 'asc' },
    filters: [{ kind: 'contains', column: 2, query: '酸' }],
    visibility: [true, true, true],
  };

  const { model } = applyView(table, view);
  assert.deepEqual(noticeFor(table, view, null), [
    message(MESSAGE_KEYS.tableSummaryFiltered, { shown: String(model.body.length), total: '4' }),
  ]);
});

// ---------------------------------------------------------------------------
// 10. MENU_KEYS —— 文案**键**的真源非空
// ---------------------------------------------------------------------------

test('`MENU_KEYS` 每一条都是非空键（真源在这里，`paint.ts` 只渲染）', () => {
  for (const [name, key] of Object.entries(MENU_KEYS)) {
    assert.ok(key.length > 0, `MENU_KEYS.${name} 不该为空`);
  }
});

// ---------------------------------------------------------------------------
// 11. 复制按钮的清单与文案**键** —— 从格式表派生
// ---------------------------------------------------------------------------

test('三种格式的文案键：逐字写死（不是从 `COPY_FORMAT_KEYS` 读回来的）', () => {
  // 工作约定 18：断言引用的常量，值要**另写死一次**。否则"换一个键"这个改动
  // 会让断言跟着一起动，怎么改都绿。
  assert.equal(COPY_FORMAT_KEYS.tsv, 'table.copy.tsv');
  assert.equal(COPY_FORMAT_KEYS.csv, 'table.copy.csv');
  assert.equal(COPY_FORMAT_KEYS.markdown, 'table.copy.markdown');
});

test('按钮清单与 `EXPORT_FORMATS` **一一对应**，顺序也一致', () => {
  // 顺序不是随手定的：TSV 排第一是因为"粘进表格软件"最常用，而它必须是
  // **格式表自己的**顺序 —— 在 `menu.ts` 里再排一遍顺序，加一种格式时
  // 两处迟早不一致（而两处不一致的样子是"按钮的顺序看着有点怪"）。
  assert.deepEqual(
    EXPORT_FORMATS,
    ['tsv', 'csv', 'markdown'],
    '前置：格式表就是这三种、这个顺序',
  );

  const buttons = copyButtons();
  assert.deepEqual(
    buttons.map((item) => item.format),
    ['tsv', 'csv', 'markdown'],
    '按钮的格式与格式表逐位相同',
  );
});

test('每颗按钮的文案键取自它自己那个格式（不许串位）', () => {
  for (const item of copyButtons()) {
    assert.equal(item.key, COPY_FORMAT_KEYS[item.format], `格式 ${item.format} 的文案键`);
  }
});

test('三颗按钮的文案键两两不同 —— 否则用户分不出哪颗是哪颗', () => {
  const keys = copyButtons().map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length, `文案键不许重复：${keys.join(' / ')}`);
});

test('复制那三个词住在 `copy.` 域下（两处共用，不是代码块专属）', () => {
  // T12d 之前这三个词挂在 `code.` 下面（`code.copy` 等），而表格的交互条也用它们
  // —— 那让"表格的复制按钮为什么用一个 code 的键"变成每次读代码都要重新解释一遍
  // 的问题。搬进 `copy.` 域之后，域与"谁在用"一致了。
  //
  // ⚠️ "空闲态与反馈态同一个词根"那条判据**搬到了应用层**
  // （`locales.test.ts`：`table.copy.tsv` 的值必须以 `copy.idle` 的值为前缀）：
  // 那是**字符串**的性质，而字符串已经不在这里了。留在这里的话，它只能退化成
  // "两个键都是字符串"这种恒真的废话。
  const shared = [COPY_KEYS[COPY_IDLE], COPY_KEYS[COPY_DONE], COPY_KEYS[COPY_FAILED]];
  assert.ok(shared.every((key) => key.startsWith('copy.')), shared.join(' / '));
  assert.ok(
    Object.values(COPY_FORMAT_KEYS).every((key) => key.startsWith('table.copy.')),
    Object.values(COPY_FORMAT_KEYS).join(' / '),
  );
});

test('⚠️ 三个反馈态各有键，而且三条互不相同', () => {
  // 真源在 `copy.ts`（代码块的头部条也用同一份），这里只确认它没有退化成
  // "三个状态一个键" —— 那种情况下按钮会亮一下又亮回来，看着像没生效。
  const keys = [COPY_KEYS[COPY_IDLE], COPY_KEYS[COPY_DONE], COPY_KEYS[COPY_FAILED]];
  assert.equal(new Set(keys).size, 3, `三个状态应当三条不同的键：${keys.join(' / ')}`);
});