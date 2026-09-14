/**
 * 表格模型的测试。
 *
 * 这个文件里最要紧的一条是**"模型与渲染树不共享引用"**：它守的是项目红线
 * "排序筛选绝不落盘"。排序只能重排模型里的行；如果模型的行数组就是渲染树的
 * `children`，一次排序就会把渲染树也改了 —— 而渲染树是重新渲染的唯一依据。
 *
 * 所以下面不是"断言 `readTable` 返回了新数组"（那种断言写起来很别扭，而且
 * 实现随手改一下就不成立了），而是**直接对返回的模型做破坏性操作，
 * 再读一次看树有没有被影响**。这是"行为"而不是"实现"。
 *
 * 另一头从真实 Markdown 夹：`renderDocument()` 产出的表格树长什么样、行内标记
 * 有没有被拍平成文字，这些假设错了这里要红。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import {
  allCellTexts,
  cellAt,
  columnBodyTexts,
  columnTexts,
  readTable,
  readTableNode,
  rowCount,
  type Align,
} from './model.ts';

// ---------------------------------------------------------------------------
// 造树的小工具
// ---------------------------------------------------------------------------

function th(value: string, align?: Align) {
  return element('th', align === undefined ? {} : { 'data-align': align }, [text(value)]);
}

function td(value: string, align?: Align) {
  return element('td', align === undefined ? {} : { 'data-align': align }, [text(value)]);
}

function rowOf(cells: ReturnType<typeof td>[]) {
  return element('tr', {}, cells);
}

/** 一张正常的、矩形的表。 */
function rectTable() {
  return element('table', {}, [
    element('thead', {}, [rowOf([th('名称'), th('数量', 'right')])]),
    element('tbody', {}, [rowOf([td('苹果'), td('10')]), rowOf([td('香蕉'), td('20')])]),
  ]);
}

/** 只读一次，断言拿到了模型（避免每个用例都写一遍 `assert.ok(x !== null)`）。 */
function mustRead(node: ReturnType<typeof rectTable>) {
  const table = readTableNode(node);
  assert.ok(table !== null, '前置：这张树应该能读出模型');
  return table;
}

// ---------------------------------------------------------------------------
// 从真实渲染输出读
// ---------------------------------------------------------------------------

test('从真的 GFM 表格读出表头、表体与对齐', () => {
  const markdown = ['| 名称 | 数量 |', '| :--- | ---: |', '| 苹果 | 10 |', '| 香蕉 | 20 |'].join('\n');
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);

  const table = readTable(block);
  assert.ok(table !== null, '真实表格块应该能读出模型');

  assert.ok(table.header !== null);
  assert.deepEqual(
    table.header.cells.map((cell) => cell.text),
    ['名称', '数量'],
  );
  assert.deepEqual(
    table.header.cells.map((cell) => cell.align),
    ['left', 'right'],
  );

  assert.equal(rowCount(table), 2);
  assert.deepEqual(
    table.body.map((row) => row.cells.map((cell) => cell.text)),
    [
      ['苹果', '10'],
      ['香蕉', '20'],
    ],
  );
  assert.equal(table.columnCount, 2);
});

test('行内标记被拍平成可见文字（**粗体** / 链接 / 代码）', () => {
  const markdown = ['| 名称 | 值 |', '| --- | --- |', '| **苹果** | [梨](http://x) |', '| `code` | 普通 |'].join(
    '\n',
  );
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);

  const table = readTable(block);
  assert.ok(table !== null);

  // 单元格文字里**不能**出现 Markdown 标记，否则排序、复制 TSV、列宽全都会带上 `**`。
  assert.deepEqual(
    table.body.map((row) => row.cells.map((cell) => cell.text)),
    [
      ['苹果', '梨'],
      ['code', '普通'],
    ],
  );
});

test('非表格块读出 null', () => {
  const markdown = ['# 标题', '', '段落。', '', '```rust', 'let a = 1;', '```', '', '- 甲'].join('\n');

  for (const block of splitBlocks(renderDocument(markdown).nodes)) {
    assert.equal(readTable(block), null, '只有 table 块能读出模型');
  }
});

// ---------------------------------------------------------------------------
// 列数 = 最宽的那一行
// ---------------------------------------------------------------------------

test('列数取所有行里的最大值，不取表头长度', () => {
  // 手造的参差表：GFM 语法保证矩形，走不到这里 —— 但将来别的渲染路径可能会，
  // 而"按表头长度算列数"会让多出来的列**凭空消失**（本项目最忌讳的那类事故）。
  const node = element('table', {}, [
    element('thead', {}, [rowOf([th('a'), th('b')])]),
    element('tbody', {}, [rowOf([td('1')]), rowOf([td('2'), td('3'), td('4'), td('5')])]),
  ]);

  const table = mustRead(node);
  assert.equal(table.columnCount, 4, '最宽的一行有 4 格');
  assert.equal(table.header?.cells.length, 2, '表头只有 2 格');
});

test('参差行的越界格子是 null，不抛异常', () => {
  const node = element('table', {}, [
    element('thead', {}, [rowOf([th('a'), th('b')])]),
    element('tbody', {}, [rowOf([td('1')])]),
  ]);

  const table = mustRead(node);
  const [firstBodyRow] = table.body;
  assert.ok(firstBodyRow !== undefined);

  assert.equal(cellAt(firstBodyRow, 0)?.text, '1');
  assert.equal(cellAt(firstBodyRow, 1), null, '第 2 列这一行没有');
  assert.equal(cellAt(firstBodyRow, 99), null);

  // 越界的列在"整列取字"里也应该只是缺一格，而不是出现 `undefined` 字样。
  assert.deepEqual(columnTexts(table, 1), ['b']);
  assert.deepEqual(columnBodyTexts(table, 1), []);
});

// ---------------------------------------------------------------------------
// 红线：模型与渲染树不共享引用
// ---------------------------------------------------------------------------

test('对模型做破坏性操作，渲染树不受影响（排序绝不落盘）', () => {
  const node = rectTable();
  const treeBefore = JSON.stringify(node);

  const table = mustRead(node);

  // ① 往表体里塞一行 —— 排序/筛选会做这类操作。
  (table.body as unknown as unknown[]).push({ index: 99, cells: [] });
  // ② 往表头的格子里塞一格。
  assert.ok(table.header !== null);
  (table.header.cells as unknown as unknown[]).push({ text: '伪造', align: null });
  // ③ 改一行上的字段。
  const [firstBodyRow] = table.body;
  assert.ok(firstBodyRow !== undefined);
  (firstBodyRow as { index: number }).index = 77;
  // ④ 改一格上的文字。
  const [firstCell] = firstBodyRow.cells;
  assert.ok(firstCell !== undefined);
  (firstCell as { text: string }).text = '被改了';

  assert.equal(JSON.stringify(node), treeBefore, '破坏模型之后，渲染树必须逐字节不变');

  const reread = mustRead(node);
  assert.equal(reread.body.length, 2, '重新读出来的表体仍然是 2 行');
  assert.equal(reread.header?.cells.length, 2, '重新读出来的表头仍然是 2 格');
  assert.equal(reread.body[0]?.index, 1, '行号仍然是 1');
  assert.equal(reread.body[0]?.cells[0]?.text, '苹果', '格子文字没有被上一次的改动污染');
});

test('两次读出的模型互相独立，也都不指向树', () => {
  const node = rectTable();

  const a = mustRead(node);
  const b = mustRead(node);

  assert.notEqual(a, b, '每次读都是新对象');
  assert.notEqual(a.body, b.body, '表体数组不是同一个');
  assert.notEqual(a.body[0], b.body[0], '行对象不是同一个');
  assert.notEqual(a.body[0]?.cells, b.body[0]?.cells, '行的格子数组不是同一个');
  assert.notEqual(a.body[0]?.cells[0], b.body[0]?.cells[0], '格子对象不是同一个');

  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), '内容相同');
});

test('读模型是纯函数：同样输入 → 同样输出', () => {
  const node = rectTable();
  assert.deepEqual(JSON.parse(JSON.stringify(mustRead(node))), JSON.parse(JSON.stringify(mustRead(node))));
});

// ---------------------------------------------------------------------------
// 对齐属性的读取
// ---------------------------------------------------------------------------

test('认不出的 data-align 当没写', () => {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', { 'data-align': 'justify' }, [text('a')])])]),
    element('tbody', {}, [element('tr', {}, [element('td', { 'data-align': '' }, [text('1')])])]),
  ]);

  const table = mustRead(node);
  assert.equal(table.header?.cells[0]?.align, null, 'justify 不是我们认的对齐');
  assert.equal(table.body[0]?.cells[0]?.align, null, '空字符串当没写');
});

test('th 与 td 一视同仁 —— 表头只是位置，不是标签', () => {
  // 取字与取对齐都不该看标签：`toRow` 里 `th` / `td` 走同一条路。
  // 真实渲染里表头是 `th`、表体是 `td`，所以"只认 td"这种写错法在真实输出上
  // 表现为"表头整行文字消失"，而手造树里可能恰好全用 td 而完全正常。
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, [element('th', { 'data-align': 'center' }, [text('头')])])]),
    element('tbody', {}, [element('tr', {}, [element('td', { 'data-align': 'center' }, [text('体')])])]),
  ]);

  const table = mustRead(node);
  assert.equal(table.header?.cells[0]?.text, '头', 'th 的文字要读出来');
  assert.equal(table.body[0]?.cells[0]?.text, '体', 'td 的文字要读出来');
  assert.deepEqual(
    table.body.map((row) => row.cells.map((cell) => cell.align)),
    [['center']],
  );
});

// ---------------------------------------------------------------------------
// 边角：没有 thead/tbody、空表、行号
// ---------------------------------------------------------------------------

test('没有 thead/tbody 时，第一个 tr 当表头', () => {
  const node = element('table', {}, [rowOf([th('a'), th('b')]), rowOf([td('1'), td('2')])]);

  const table = mustRead(node);
  assert.deepEqual(
    table.header?.cells.map((cell) => cell.text),
    ['a', 'b'],
  );
  assert.deepEqual(
    table.body.map((row) => row.cells.map((cell) => cell.text)),
    [['1', '2']],
  );
});

test('空表格：没有表头、没有行、列数为 0', () => {
  const table = mustRead(element('table', {}, []));

  assert.equal(table.header, null);
  assert.deepEqual(table.body, []);
  assert.equal(table.columnCount, 0);
  assert.equal(rowCount(table), 0);
  assert.deepEqual(allCellTexts(table), []);
});

test('只有表头、没有表体', () => {
  const node = element('table', {}, [element('thead', {}, [rowOf([th('a')])])]);

  const table = mustRead(node);
  assert.equal(rowCount(table), 0);
  assert.equal(table.columnCount, 1, '只有表头时列数来自表头');
  assert.deepEqual(columnTexts(table, 0), ['a']);
  assert.deepEqual(columnBodyTexts(table, 0), [], '表头不进数据格');
});

test('行号：表头是 0，表体从 1 开始', () => {
  const table = mustRead(rectTable());

  assert.equal(table.header?.index, 0);
  assert.deepEqual(
    table.body.map((row) => row.index),
    [1, 2],
  );
});

test('allCellTexts 行优先、含表头；columnTexts 表头在前', () => {
  const table = mustRead(rectTable());

  assert.deepEqual(allCellTexts(table), ['名称', '数量', '苹果', '10', '香蕉', '20']);
  assert.deepEqual(columnTexts(table, 0), ['名称', '苹果', '香蕉']);
  assert.deepEqual(columnBodyTexts(table, 0), ['苹果', '香蕉']);
});

test('渲染树里的非单元格子节点被忽略（不产生空洞）', () => {
  // `tbody` 下的空白文本节点（渲染器可能产出）不该变成一格。
  const node = element('table', {}, [
    element('thead', {}, [rowOf([th('a'), th('b')])]),
    element('tbody', {}, [element('tr', {}, [text('\n'), td('1'), text('\n'), td('2')])]),
  ]);

  const table = mustRead(node);
  assert.deepEqual(
    table.body.map((row) => row.cells.map((cell) => cell.text)),
    [['1', '2']],
    '空白文本不该占一列',
  );
  assert.equal(table.columnCount, 2);
});
