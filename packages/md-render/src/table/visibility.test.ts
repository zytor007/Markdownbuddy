/**
 * 列显隐的测试。
 *
 * 这里守的几件事**全都不会报错**：
 *
 * 1. **投影之后列号错位。** 整列移除的目的就是让"新列号 = 新位置"，所以
 *    `sourceColumns` 必须如实说"第 i 个可见列是源码第几列" —— 它是
 *    "点一格定位回编辑态"的前提（`paint.ts` 的 `data-column` 要写源码列号）。
 * 2. **一个可见列都不剩。** 表格变成没有列的空壳，屏幕上看起来像"表格坏了"。
 * 3. **坏数据静默藏掉一列。** 会话文件里什么都可能有，判据要落在安全侧。
 * 4. **投影改了输入。** 与"排序筛选绝不落盘"同源：模型与渲染树不许共享引用。
 *
 * 核心不变量（一条顶几条）：**投影后第 i 列的对齐 = 原表第 `sourceColumns[i]`
 * 列的对齐**。它同时钉住"格子搬对了"与"对齐跟着列走"两件事。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { columnAlignments } from './columns.ts';
import { allCellTexts, readTable, readTableNode, type TableModel } from './model.ts';
import {
  allColumnsVisible,
  isColumnVisible,
  normalizeVisibility,
  projectTable,
  toggleColumnVisibility,
  visibleColumns,
  type ColumnVisibility,
} from './visibility.ts';

// ---------------------------------------------------------------------------
// 造表的小工具
// ---------------------------------------------------------------------------

/** 从 markdown 读一张表（需要**显式对齐**的语料用这个）。 */
function fromMarkdown(markdown: string): TableModel {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined, '前置：应该有一个块');
  const model = readTable(block);
  assert.ok(model !== null, '前置：应该读出表格模型');
  return model;
}

/** 手造一张表（行可以参差）。 */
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

/** 三列、三种不同对齐的语料 —— 对齐那条不变量的判别输入。 */
const THREE_COLUMNS = ['| a | b | c |', '| :--- | ---: | :---: |', '| 1 | 2 | 3 |'].join('\n');

/** 把可见性数组写成 `101` 这样的记号，报错时看得清是哪一格。 */
function mark(visibility: ColumnVisibility): string {
  return visibility.map((visible) => (visible ? '1' : '0')).join('');
}

// ---------------------------------------------------------------------------
// 1. 归一化：长度、坏数据、兜底
// ---------------------------------------------------------------------------

test('全可见', () => {
  assert.deepEqual(allColumnsVisible(3), [true, true, true]);
  assert.deepEqual(allColumnsVisible(0), []);
});

test('短了补 `true` —— 文档多出一列时它不该凭空消失', () => {
  assert.deepEqual(normalizeVisibility([false], 3), [false, true, true]);
  assert.deepEqual(normalizeVisibility([], 2), [true, true]);
});

test('长了截断', () => {
  assert.deepEqual(normalizeVisibility([true, false, true], 2), [true, false]);
});

test('⚠️ 只有显式的 `false` 才算隐藏（坏数据一律按可见）', () => {
  // 会话文件（JSON 恢复）里什么都可能有。判据落在安全侧：多显示一列只是没藏住，
  // 静默藏掉一列会让用户以为文档里没有那一列。
  const raw = [undefined, 0, '', null, false] as unknown as ColumnVisibility;
  assert.deepEqual(normalizeVisibility(raw, 5), [true, true, true, true, false]);
});

test('⚠️ 一个可见列都不剩 ⇒ 兜底保留第一列', () => {
  assert.deepEqual(normalizeVisibility([false, false, false], 3), [true, false, false]);
  assert.deepEqual(normalizeVisibility([false], 1), [true]);
});

test('`columnCount` 本身是坏的（负数 / 非有限 / 小数）', () => {
  assert.deepEqual(normalizeVisibility([true], -1), []);
  assert.deepEqual(normalizeVisibility([true], Number.NaN), []);
  assert.deepEqual(normalizeVisibility([true], Number.POSITIVE_INFINITY), [], '非有限 ⇒ 挡在入口');
  assert.deepEqual(normalizeVisibility([true], 2.7), [true, true], '小数截断成 2');
});

// ---------------------------------------------------------------------------
// 2. 读：可见列 / 单列
// ---------------------------------------------------------------------------

test('`visibleColumns` 是纯读：全 `false` 交回空数组（兜底不在这里）', () => {
  assert.deepEqual(visibleColumns([false, false]), []);
  assert.deepEqual(visibleColumns([true, false, true]), [0, 2]);
  assert.deepEqual(visibleColumns([]), []);
});

test('⚠️ `visibleColumns` 与归一化**同一口径**：非 `false` 的一切都算可见', () => {
  // 合法布尔数组上 `!== false` 与 `=== true` 给出同一个结果 ⇒ 只有坏数据能区分
  // 两种写法。这条语料就是那个判别输入（突变验证逼出来的）。
  const raw = [true, undefined, false, 0] as unknown as ColumnVisibility;
  assert.deepEqual(visibleColumns(raw), [0, 1, 3], '`undefined` 与 `0` 都不是 `false`');
});

test('越界（数组里没有这一位）按可见处理', () => {
  assert.equal(isColumnVisible([false], 0), false);
  assert.equal(isColumnVisible([false], 1), true);
  assert.equal(isColumnVisible([false], -1), true);
});

// ---------------------------------------------------------------------------
// 3. 切换
// ---------------------------------------------------------------------------

test('切换一列', () => {
  assert.deepEqual(toggleColumnVisibility([true, true, true], 1), [true, false, true]);
  assert.deepEqual(toggleColumnVisibility([true, false, true], 1), [true, true, true]);
});

test('⚠️ 拒绝把最后一列也藏起来 —— 返回**同一个引用**', () => {
  // 内容相等在"切换一个已经可见的列"时也成立，所以判据必须是引用相等。
  const only = [true, false];
  assert.equal(toggleColumnVisibility(only, 0), only, '藏掉它之后一列都不剩 ⇒ 不该响应');
});

test('列号越界 / 非整数 ⇒ 原样返回同一个引用', () => {
  const visibility: ColumnVisibility = [true, true];

  for (const column of [-1, 2, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(toggleColumnVisibility(visibility, column), visibility, `列号 ${String(column)}`);
  }
});

test('切换不改输入', () => {
  const before: ColumnVisibility = [true, true, true];
  const after = toggleColumnVisibility(before, 0);
  assert.deepEqual(before, [true, true, true], '输入不许被改');
  assert.notEqual(after, before);
});

// ---------------------------------------------------------------------------
// 4. 投影：整列移除
// ---------------------------------------------------------------------------

test('全可见 ⇒ 原样返回同一个模型，映射是恒等', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const projection = projectTable(table, allColumnsVisible(3));

  assert.equal(projection.model, table);
  assert.deepEqual(projection.sourceColumns, [0, 1, 2]);
});

test('⚠️ 隐藏中间一列：整列移除，新列号 = 新位置', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const { model, sourceColumns } = projectTable(table, [true, false, true]);

  assert.deepEqual(sourceColumns, [0, 2]);
  assert.equal(model.columnCount, 2);
  assert.deepEqual(model.header?.cells.map((cell) => cell.text), ['a', 'c']);
  assert.deepEqual(model.body[0]?.cells.map((cell) => cell.text), ['1', '3']);
  assert.deepEqual(model.body.map((row) => row.index), [1], '列变了，行号不变');
});

test('⚠️ 隐藏第 0 列之后，DOM 里第 0 格的源码列号是 1（`data-column` 要写它）', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const { model, sourceColumns } = projectTable(table, [false, true, true]);

  assert.deepEqual(sourceColumns, [1, 2]);
  assert.equal(model.body[0]?.cells[0]?.text, '2', '前置：投影后第 0 格是源码第 1 列的内容');
});

test('⚠️ 核心不变量：投影后第 i 列的对齐 = 原表第 `sourceColumns[i]` 列的对齐', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const before = columnAlignments(table);

  // 夹具自检：三列的对齐必须**互不相同**，否则"搬对了"与"搬错了"给出同一个结果。
  // ⚠️ 这里摊开成 `[...before]` 再比：`assert.deepEqual` 带 `asserts actual is T`，
  // 直接把 `before` 传进去会让它的类型被那句断言收窄，而下面那个箭头函数的返回类型
  // 推断会跟着成环（TS7024）。摊开一份就绕开了 —— 断言的意图一个字没变。
  assert.deepEqual([...before], ['left', 'right', 'center'], '前置：三列对齐互不相同');

  const cases: readonly ColumnVisibility[] = [
    [true, false, true],
    [false, true, true],
    [true, true, false],
    [false, true, false],
    [true, false, false],
  ];

  for (const visibility of cases) {
    const { model, sourceColumns } = projectTable(table, visibility);
    assert.deepEqual(
      columnAlignments(model),
      sourceColumns.map((column) => before[column]),
      `可见性 ${mark(visibility)} 下的对齐映射不对`,
    );
  }
});

test('参差的行：投影保留"这一格本来就不存在"这个事实', () => {
  const table = gridOf([['a', 'b', 'c'], ['x', 'y']], ['h1', 'h2', 'h3']);
  assert.equal(table.columnCount, 3, '前置：列数取最宽的那一行');

  const { model, sourceColumns } = projectTable(table, [true, false, true]);

  assert.deepEqual(sourceColumns, [0, 2]);
  assert.deepEqual(model.body[1]?.cells.map((cell) => cell.text), ['x']);
  assert.equal(model.columnCount, 2, '列数按可见列算，不按"最宽的行"重算');
});

test('投影不改输入，也不共享 `body`', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const before = allCellTexts(table);

  const { model } = projectTable(table, [true, false, true]);
  assert.notEqual(model.body, table.body);

  (model.body as { length: number }).length = 0;
  assert.deepEqual(allCellTexts(table), before, '对结果做破坏性操作，输入不受影响');
});

test('列全藏（坏输入）⇒ 兜底保留第一列，表格不会变成空壳', () => {
  const table = fromMarkdown(THREE_COLUMNS);
  const { model, sourceColumns } = projectTable(table, [false, false, false]);

  assert.deepEqual(sourceColumns, [0]);
  assert.equal(model.columnCount, 1);
  assert.deepEqual(model.header?.cells.map((cell) => cell.text), ['a']);
});

// ---------------------------------------------------------------------------
// 5. 从真实的 GFM 表格投影
// ---------------------------------------------------------------------------

test('从真实的 GFM 表格投影', () => {
  const markdown = [
    '| 名称 | 数量 | 备注 |',
    '| :--- | ---: | :--- |',
    '| 苹果 | 10 | 脆 |',
    '| 梨 | 100 | 甜 |',
  ].join('\n');

  const table = fromMarkdown(markdown);
  const { model, sourceColumns } = projectTable(table, [true, false, true]);

  assert.deepEqual(sourceColumns, [0, 2]);
  assert.deepEqual(
    model.body.map((row) => row.cells.map((cell) => cell.text)),
    [
      ['苹果', '脆'],
      ['梨', '甜'],
    ],
  );
  assert.deepEqual(columnAlignments(model), ['left', 'left'], '数量那一列（右对齐）被藏掉了');
});
