/**
 * 三种导出的测试。
 *
 * 这里守的几件事**全都不会报错**：
 *
 * 1. **TSV 里留了一个 tab。** 下游看到的是一列凭空多出来。
 * 2. **CSV 少了一层引号。** 含逗号的字段会把后面整行推偏。
 * 3. **行尾少一个换行。** 下游每次 diff 都不同。
 * 4. **Markdown 的转义顺序反了。** 不报错、**也能往返**，但字节不对 ——
 *    所以这条只能用**逐字节断言**钉（只断言往返是抓不住的）。
 * 5. **参差的行没补齐。** CSV 尤其会被下游按列对齐，少一格整行错位。
 *
 * 往返断言（导出 → 重新解析 → 对齐与内容一致）是"导出的还是一张表"的证明：
 * 光断言字符串长得对不够 —— 一个把 `|` 忘了转义的实现，导出的字符串"看起来像
 * 一张表"，但解析回来会多出一列。
 *
 * ⚠️ 往返语料刻意**不含**：前后空格（Markdown 表格语法会 trim 掉）、Markdown
 * 标记（`**粗**` / `` `代码` `` —— `flattenText` 丢格式信息，往返回来只剩文字）。
 * 这两种不是本模块的缺陷，是 Markdown 表格语法本身的性质。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { columnAlignments } from './columns.ts';
import { allCellTexts, readTable, readTableNode, type TableModel } from './model.ts';
import {
  EXPORT_FORMATS,
  serializeTable,
  toCsv,
  toMarkdown,
  toTsv,
  type ExportFormat,
} from './serialize.ts';

// ---------------------------------------------------------------------------
// 造表的小工具
// ---------------------------------------------------------------------------

/** 从 markdown 读一张表。 */
function fromMarkdown(markdown: string): TableModel {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined, '前置：应该有一个块');
  const model = readTable(block);
  assert.ok(model !== null, '前置：应该读出表格模型');
  return model;
}

/** 手造一张表（可以带制表符 / 换行 / 参差的行）。 */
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

/** 手造一张**没有表头**的表（`thead` 缺席，`tbody` 在 ⇒ `readTable` 给 `header: null`）。 */
function headless(rows: readonly (readonly string[])[]): TableModel {
  const node = element('table', {}, [
    element(
      'tbody',
      {},
      rows.map((cells) => element('tr', {}, cells.map((cell) => element('td', {}, [text(cell)])))),
    ),
  ]);

  const model = readTableNode(node);
  assert.ok(model !== null, '前置：手造的表应该能读出模型');
  assert.equal(model.header, null, '前置：这张表没有表头');
  return model;
}

/** 把若干行拼成带尾随换行的文本 —— 断言里比 `join('\n') + '\n'` 可读。 */
function lines(...rows: readonly string[]): string {
  return [...rows, ''].join('\n');
}

// ---------------------------------------------------------------------------
// TSV
// ---------------------------------------------------------------------------

test('TSV：制表符分隔，行尾 LF，最后一行也有换行', () => {
  assert.equal(toTsv(fromMarkdown(lines('| a | b |', '| --- | --- |', '| 1 | 2 |'))), 'a\tb\n1\t2\n');
});

test('⚠️ TSV：单元格里的 tab 与换行折成一个空格（TSV 没有转义机制）', () => {
  assert.equal(toTsv(gridOf([['x\ty', 'z']], ['h1', 'h2'])), 'h1\th2\nx y\tz\n');
  assert.equal(toTsv(gridOf([['a\nb', 'z']], ['h1', 'h2'])), 'h1\th2\na b\tz\n');
});

test('⚠️ TSV：`\\r\\n` 折成**一个**空格，不是两个', () => {
  assert.equal(toTsv(gridOf([['a\r\nb', 'z']], ['h1', 'h2'])), 'h1\th2\na b\tz\n');
  assert.equal(toTsv(gridOf([['a\t\r\n\tb', 'z']], ['h1', 'h2'])), 'h1\th2\na b\tz\n');
});

test('TSV：只有一个单元格也照常', () => {
  assert.equal(toTsv(fromMarkdown(lines('| a |', '| --- |', '| 1 |'))), 'a\n1\n');
});

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

test('CSV：逗号分隔，行尾 CRLF（RFC 4180），最后一行也有行尾', () => {
  assert.equal(toCsv(fromMarkdown(lines('| a | b |', '| --- | --- |', '| 1 | 2 |'))), 'a,b\r\n1,2\r\n');
});

test('CSV：含逗号的字段加引号', () => {
  assert.equal(toCsv(gridOf([['x,y', 'z']], ['h1', 'h2'])), 'h1,h2\r\n"x,y",z\r\n');
});

test('CSV：内部的双引号双写，且外面加引号', () => {
  assert.equal(toCsv(gridOf([['x"y', 'z']], ['h1', 'h2'])), 'h1,h2\r\n"x""y",z\r\n');
});

test('⚠️ CSV：换行**原样保留**（用引号包住），与 TSV 的"折成空格"相反', () => {
  assert.equal(toCsv(gridOf([['a\nb', 'z']], ['h1', 'h2'])), 'h1,h2\r\n"a\nb",z\r\n');
  assert.equal(toCsv(gridOf([['a\r\nb', 'z']], ['h1', 'h2'])), 'h1,h2\r\n"a\r\nb",z\r\n');
});

test('CSV：不需要引号时**不加**引号（最小惊讶）', () => {
  const out = toCsv(gridOf([['plain', ' 空格 ']], ['h1', 'h2']));
  assert.equal(out, 'h1,h2\r\nplain, 空格 \r\n');
  assert.ok(!out.includes('"'), '没有一个字段需要引号');
});

test('CSV：制表符不是分隔符，原样留着', () => {
  assert.equal(toCsv(gridOf([['a\tb', 'z']], ['h1', 'h2'])), 'h1,h2\r\na\tb,z\r\n');
});

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

test('Markdown：基本形态（表头 + 分隔行 + 表体）', () => {
  // 用文本值：数字值会让列判成数字列、于是分隔行写成 `---:` —— 那是下一条的事。
  assert.equal(
    toMarkdown(fromMarkdown(lines('| a | b |', '| --- | --- |', '| x | y |'))),
    lines('| a | b |', '| --- | --- |', '| x | y |'),
  );
});

test('Markdown：数字列（没写对齐）导出成右对齐 `---:`', () => {
  // `columnAlignments` 是屏幕上那一份判据：`1` / `2` 让两列判成数字列 ⇒ 右对齐。
  // 导出跟着它走，于是"复制出去的表"与"屏幕上看到的表"对齐一致。
  assert.equal(
    toMarkdown(fromMarkdown(lines('| a | b |', '| --- | --- |', '| 1 | 2 |'))),
    lines('| a | b |', '| ---: | ---: |', '| 1 | 2 |'),
  );
});

test('Markdown：分隔行按对齐输出（左 `---` / 中 `:---:` / 右 `---:`）', () => {
  const table = fromMarkdown(lines('| a | b | c |', '| :--- | :---: | ---: |', '| 1 | 2 | 3 |'));
  assert.deepEqual(columnAlignments(table), ['left', 'center', 'right'], '前置：三种对齐都在');

  assert.equal(
    toMarkdown(table),
    lines('| a | b | c |', '| --- | :---: | ---: |', '| 1 | 2 | 3 |'),
  );
});

test('Markdown：单元格里的 `|` 转义成 `\\|`', () => {
  assert.equal(toMarkdown(gridOf([['x|y']], ['h'])), lines('| h |', '| --- |', '| x\\|y |'));
});

test('Markdown：单元格里的反斜杠翻倍', () => {
  assert.equal(toMarkdown(gridOf([['x\\y']], ['h'])), lines('| h |', '| --- |', '| x\\\\y |'));
});

test('⚠️ Markdown：转义顺序 —— 反斜杠**先**转，所以 `x \\| y` 写成三个反斜杠', () => {
  // 文字是「反斜杠 + 管道」。先转反斜杠、再转管道 ⇒ `\\` + `\|` = 三个反斜杠 + 管道。
  // 反过来先转管道会得到四个反斜杠 —— 不报错、也能往返，但字节不对。
  assert.equal(
    toMarkdown(gridOf([['x \\| y']], ['h'])),
    lines('| h |', '| --- |', String.raw`| x \\\| y |`),
  );
});

test('⚠️ Markdown：单元格里的换行写 `<br>`，表格的**行数不变**', () => {
  const out = toMarkdown(gridOf([['a\nb', 'c']], ['h1', 'h2']));

  assert.equal(out, lines('| h1 | h2 |', '| --- | --- |', '| a<br>b | c |'));
  // 结构判据：换行若原样写出去，一张两行的表会变成三行。
  assert.equal(out.split('\n').length, 4, '三行 + 末尾空串 —— 换行不许把表格行拆开');
});

test('Markdown：`\\r\\n` 也写成一个 `<br>`', () => {
  assert.equal(
    toMarkdown(gridOf([['a\r\nb']], ['h'])),
    lines('| h |', '| --- |', '| a<br>b |'),
  );
});

test('Markdown：没有表头的表造一行空表头（保住列数与行数）', () => {
  const table = headless([['a', 'b']]);
  assert.equal(table.columnCount, 2, '前置：列数从表体读出来');

  assert.equal(toMarkdown(table), lines('|  |  |', '| --- | --- |', '| a | b |'));
});

test('Markdown：空单元格写成两个空格之间没有内容', () => {
  assert.equal(
    toMarkdown(fromMarkdown(lines('| a | b |', '| --- | --- |', '|  | z |'))),
    lines('| a | b |', '| --- | --- |', '|  | z |'),
  );
});

// ---------------------------------------------------------------------------
// 参差的行 / 空表
// ---------------------------------------------------------------------------

test('⚠️ 参差的行按 `columnCount` 补齐（三种格式都是矩形）', () => {
  const table = gridOf([['a', 'b', 'c'], ['x']], ['h1', 'h2', 'h3']);
  assert.equal(table.columnCount, 3, '前置：列数取最宽的那一行');

  assert.equal(toTsv(table), 'h1\th2\th3\na\tb\tc\nx\t\t\n');
  assert.equal(toCsv(table), 'h1,h2,h3\r\na,b,c\r\nx,,\r\n');
  assert.equal(
    toMarkdown(table),
    lines('| h1 | h2 | h3 |', '| --- | --- | --- |', '| a | b | c |', '| x |  |  |'),
  );
});

test('列数为 0 的表交回空串（不是一串空行）', () => {
  const model = readTableNode(element('table', {}, []));
  assert.ok(model !== null);
  assert.equal(model.columnCount, 0, '前置：没有列');

  for (const format of EXPORT_FORMATS) {
    assert.equal(serializeTable(model, format), '', `格式 ${format} 应当是空串`);
  }
});

// ---------------------------------------------------------------------------
// 往返：导出的还是一张表
// ---------------------------------------------------------------------------

test('⚠️ 往返：Markdown 导出 → 重新解析 → 对齐与内容一致', () => {
  const before = fromMarkdown(
    lines('| 名称 | 数量 | 备注 |', '| :--- | ---: | :---: |', '| 苹果 | 10 | 脆 |', '| 梨 | 100 | 甜 |'),
  );

  // 夹具自检：三种对齐都要在，否则"对齐一致"没有判别力。
  assert.deepEqual(columnAlignments(before), ['left', 'right', 'center'], '前置：三种对齐都在');

  const after = fromMarkdown(toMarkdown(before));

  assert.deepEqual(columnAlignments(after), columnAlignments(before), '对齐必须一致');
  assert.deepEqual(allCellTexts(after), allCellTexts(before), '内容必须一致');
  assert.equal(after.body.length, before.body.length, '行数必须一致');
  assert.deepEqual(
    after.body.map((row) => row.index),
    before.body.map((row) => row.index),
    '行号必须一致',
  );
});

test('⚠️ 往返：含管道与反斜杠的单元格', () => {
  // 这几种是转义的判别输入：`x \| y` 尤其 —— 转义顺序反了会让那个 `|` 变成分隔符，
  // 一张单列表会解析成两列（内容还在，只是位置错了）。
  for (const value of ['x | y', 'x \\ y', 'x \\| y', 'a|b|c', '\\', '|']) {
    const before = gridOf([[value]], ['h']);
    const after = fromMarkdown(toMarkdown(before));

    assert.deepEqual(
      allCellTexts(after),
      allCellTexts(before),
      `文字 ${JSON.stringify(value)} 往返不一致`,
    );
    assert.equal(after.columnCount, 1, `文字 ${JSON.stringify(value)} 往返之后列数变了`);
  }
});

test('⚠️ 往返：参差的行**会被补齐成矩形** —— 这是 Markdown 表格语法的性质', () => {
  // 如实记下来，不假装"往返一致"：`| x |` 这种少一格的写法在语法上就补不出空位，
  // 解析回来一定是三格。内容一个不丢，补齐的那些是空串。
  const before = gridOf([['a', '', 'c'], ['x']], ['h1', 'h2', 'h3']);
  assert.equal(before.body[1]?.cells.length, 1, '前置：第二行本来只有 1 格');

  const after = fromMarkdown(toMarkdown(before));

  assert.deepEqual(columnAlignments(after), columnAlignments(before), '对齐不受影响');
  assert.deepEqual(after.body[1]?.cells.map((cell) => cell.text), ['x', '', ''], '补齐成三格');
  assert.deepEqual(allCellTexts(after), ['h1', 'h2', 'h3', 'a', '', 'c', 'x', '', '']);
});

// ---------------------------------------------------------------------------
// 分发
// ---------------------------------------------------------------------------

test('`serializeTable` 分发到三种实现', () => {
  const table = fromMarkdown(lines('| a |', '| --- |', '| 1 |'));

  assert.equal(serializeTable(table, 'tsv'), toTsv(table));
  assert.equal(serializeTable(table, 'csv'), toCsv(table));
  assert.equal(serializeTable(table, 'markdown'), toMarkdown(table));
});

test('⚠️ 表级不变量：`EXPORT_FORMATS` 与上面的分发用例逐字对上', () => {
  // 加一种格式时，上面那条分发用例不会自己长出一条 —— 这条挡住它（工作约定 18：
  // 常量的值要另写死一次）。
  const expected: readonly ExportFormat[] = ['tsv', 'csv', 'markdown'];
  assert.deepEqual([...EXPORT_FORMATS].sort(), [...expected].sort());
});
