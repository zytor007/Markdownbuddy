/**
 * 表格原地编辑的纯数据核心：`(行, 列) → 源文档区间`。
 *
 * ## 夹具全部是**真语法树**
 *
 * `parseMarkdown` 走的是真的 `@lezer/markdown`（`test-syntax.ts`）。这里的断言
 * 逐个盯着"源码里哪一段"，用假树测等于自问自答 —— 而这一层最怕的错法恰恰是
 * "区间偏了一格"，那种错在假树上永远测不出来。
 *
 * ## 每条断言都带**反向**那一半
 *
 * 只断言"返回了 `{kind:'cell'}`"是没有牙的：`readTableCells` 里那段"相邻竖线
 * 之间"的推导，即使完全忽略 `TableCell` 节点也能凑出一堆区间。所以每条都要求
 * `source.slice(from, to)` **正好**是那一格的文字（首尾空格已去掉），
 * 并另有一条专门证明"节点真的被用上了"（见"前后多空格"那条）。
 *
 * ## 反向映射（`cellAtOffset`）与正映射**互相对账**
 *
 * 后半段的用例守的是"光标在哪一格"。它与 `cellAt` 是**两条独立路径**，对账方式是：
 * 拿 `cellAtOffset` 的结果去问 `cellAt`，答案必须是**真格**（不是 `no-cell`）。
 * 幽灵列的判据就落在这里 —— 见文件末尾那条逐字节扫描。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findAllNodes, findNode, parseMarkdown } from './test-syntax.ts';
import {
  cellAt,
  cellAtOffset,
  nextCell,
  prevCell,
  readTableCells,
  tableAt,
  tableOnLine,
  type CellLookup,
  type CellRef,
  type TableCells,
  type TableRowCells,
} from './table.ts';
import { type SourceRange, type SyntaxNode } from './syntax.ts';

/** 解析 + 读出表格；顺手把"这真的是表"这条前置钉住。 */
function tableOf(source: string): { cells: TableCells; table: SyntaxNode } {
  const { root } = parseMarkdown(source);
  const table = findNode(root, 'Table');
  assert.notEqual(table, null, `前置：这段源码没有被解析成表格 —— ${JSON.stringify(source)}`);

  const cells = readTableCells(table as SyntaxNode);
  assert.notEqual(cells, null, '前置：Table 节点交回 null（readTableCells 的守卫反了？）');
  return { cells: cells as TableCells, table: table as SyntaxNode };
}

/** 一整行的切片文本，用来断言行号 ↔ 源码行真的对得上。 */
function slice(source: string, range: { from: number; to: number }): string {
  return source.slice(range.from, range.to);
}

/** 断言"这一格就要这个文本"，并且是**精确**那一段。 */
function assertCell(
  lookup: CellLookup,
  source: string,
  expected: string,
  why: string,
): void {
  assert.equal(lookup.kind, 'cell', `${why}：应当是 cell，实际是 ${lookup.kind}`);
  if (lookup.kind !== 'cell') {
    return;
  }
  assert.equal(slice(source, lookup.range), expected, `${why}：区间取出来的不是那一格`);
  // ⚠️ 反向：一格的内容里**不该有裸竖线** —— 有就说明切分点算错了
  // （转义的 `\|` 不算：它是内容的一部分，`x \| y` 那一条正是靠它成立）。
  assert.equal(
    /(^|[^\\])\|/.test(expected),
    false,
    `${why}：格子里出现了没转义的竖线 —— 区间跨过了分隔符`,
  );
}

/**
 * 断言一行的格区间**严格按源码顺序、互不重叠**。
 *
 * 这条比"逐个断言文本"更狠：格与节点**下标错配**时，报出来的区间会跳来跳去
 * （第 2 格报第 3 格的位置），而逐个断言只要碰巧写对文本就看不出来 ——
 * 顺序断言则一定红。它是"配对按包含关系、不按下标"那条的**结构性判据**。
 */
function assertRowOrdered(
  row: { readonly cells: readonly { readonly from: number; readonly to: number }[] },
  why: string,
): void {
  for (let index = 1; index < row.cells.length; index += 1) {
    const previous = row.cells[index - 1];
    const current = row.cells[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    assert.ok(
      previous.to <= current.from,
      `${why}：第 ${index} 格与第 ${index + 1} 格的区间重叠或倒序（${previous.to} > ${current.from}）`,
    );
  }
}

/**
 * 把 `[from, to)` 换成 `text`。
 *
 * ⚠️ 这**就是** CodeMirror 6 应用一次变更时的算术（`slice` + 插入），刻意手写在测试里，
 * **不在生产代码里多造一个入口** —— 工作约定 21：没有生产调用者的函数 = 一条没人走的路。
 * 生产上"把光标放进某一格"是 CM 的事务 + 光标定位，不需要这个函数。
 */
function splice(source: string, range: { readonly from: number; readonly to: number }, text: string): string {
  return source.slice(0, range.from) + text + source.slice(range.to);
}

/**
 * 断言"这次改动**只**动了那一段"（往返判据的字节级那一半）。
 *
 * ⚠️ 刻意**不写** `assert.equal(after, splice(before, range, text))` —— 那与调用方的
 * `after` 是同一个算式，等于用自己证明自己（工作约定 3）。这里只钉两件事：
 * 区间**左边**与**右边**逐字节相同，以及"真的变了"（防"空操作"也能让前两句成立）。
 */
function assertOnlyRangeChanged(
  before: string,
  after: string,
  range: { readonly from: number; readonly to: number },
  text: string,
  why: string,
): void {
  assert.equal(after.slice(0, range.from), before.slice(0, range.from), `${why}：区间左边应当逐字节相同`);
  assert.equal(
    after.slice(range.from + text.length),
    before.slice(range.to),
    `${why}：区间右边应当逐字节相同`,
  );
  assert.notEqual(after, before, `${why}：改一格必须真的改字节`);
}

/**
 * 断言"光标在 `offset` 处属于哪一格"（`expected` 传 `null` 表示"不在任何格里"）。
 *
 * ⚠️ 除了比坐标，它还钉**反向**那一半：这个坐标必须是**真格** —— 拿它去问 `cellAt`，
 * 回答不能是 `no-cell`。那正是**幽灵格 / 幽灵列**的判据：实现若把行尾留白也算一格，
 * 这里就会拿到一个不存在的列号，而"坐标比对了"那半句照样绿。
 */
function assertOffsetCell(
  cells: TableCells,
  source: string,
  offset: number,
  expected: CellRef | null,
  why: string,
): void {
  const found = cellAtOffset(cells, offset);
  const here = JSON.stringify(source.slice(offset, offset + 1));

  if (expected === null) {
    assert.equal(found, null, `${why}：offset ${offset}（${here}）不该归属任何一格`);
    return;
  }

  assert.deepEqual(found, expected, `${why}：offset ${offset}（${here}）归属错了`);
  // 反向：坐标必须指向**真格**（幽灵列的判据 —— 见函数头注）。
  assert.equal(
    cellAt(cells, expected).kind,
    'cell',
    `${why}：offset ${offset} 指到了 ${JSON.stringify(expected)}，而它不是一个真格`,
  );
}

test('夹具自检：基本表真的解析成 Table，且表头/表体的格数与源码一致', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 2, '表头应当两格');
  assert.equal(cells.body.length, 1, '表体应当一行');
  assert.equal(cells.range.from, 0);
  assert.equal(slice(source, cells.range), '| a | b |\n| --- | --- |\n| 1 | 2 |', 'Table 区间不该含行尾换行');
});

test('基本：每一格都精确对上源码那一段（表头 + 表体）', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  assertCell(cellAt(cells, { row: 0, column: 0 }), source, 'a', '表头第 1 格');
  assertCell(cellAt(cells, { row: 0, column: 1 }), source, 'b', '表头第 2 格');
  // ⚠️ `row` 是 `TableRow.index`：表头 0、表体从 1 起（**不是**数组下标）。
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '1', '表体第 1 行第 1 格');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, '2', '表体第 1 行第 2 格');
});

test('⚠️ 行号 ↔ 源码行对得上：分隔行占掉一行，表体第 i 行在第 2+i 行', () => {
  // 这条守的是"分隔行被漏算"这类错：`body[0]` 必须落在分隔行的**下一行**。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n';
  const { cells } = tableOf(source);

  const lines = source.split('\n');
  const lineOf = (range: { from: number; to: number }): number =>
    source.slice(0, range.from).split('\n').length - 1;

  assert.equal(lineOf(cells.header.range), 0, '表头在第 0 行');
  assert.equal(lineOf(cells.body[0]?.range ?? cells.range), 2, '表体第 1 行在第 2 行（分隔行占了第 1 行）');
  assert.equal(lineOf(cells.body[1]?.range ?? cells.range), 3, '表体第 2 行在第 3 行');

  assert.equal(lines[1], '| --- | --- |', '前置：第 1 行确实是分隔行');
  assertCell(cellAt(cells, { row: 2, column: 1 }), source, '4', '第 2 行（原始行号）第 2 格');
});

test('无首尾竖线：`a | b` 也是两格（行首行尾没有竖线可省的说法）', () => {
  const source = 'a | b\n--- | ---\n1 | 2\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 2);
  assertCell(cellAt(cells, { row: 0, column: 0 }), source, 'a', '行首那格');
  assertCell(cellAt(cells, { row: 0, column: 1 }), source, 'b', '行尾那格');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, '2', '表体行尾那格');
});

test('⚠️ 前后多空格：区间是**去空格**的内容（证明节点的精确区间真的被用上了）', () => {
  // ⚠️ 这条是"推导没顶掉节点"的**唯一**判据：若哪天配对逻辑退化成"整段 region 都算格"，
  // 那么下面第一句会拿到 `  a  `（带空格）—— 而替换它会写出 `|x|` 这种把格式吃掉的形态。
  const source = '|  a  |  b  |\n| --- | --- |\n|  1  |  2  |\n';
  const { cells } = tableOf(source);

  assertCell(cellAt(cells, { row: 0, column: 0 }), source, 'a', '两侧两格空格的那一格');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, '2', '表体右列');
  // 反向：相邻那格的区间必须**不含**空格边 —— 否则"去空格"这条只是看起来成立。
  const first = cellAt(cells, { row: 0, column: 0 });
  const second = cellAt(cells, { row: 0, column: 1 });
  assert.equal(first.kind === 'cell' && second.kind === 'cell', true);
  if (first.kind === 'cell' && second.kind === 'cell') {
    const gap = source.slice(first.range.to, second.range.from);
    assert.notEqual(first.range.to, second.range.from, '两格之间应当隔着东西，不该首尾相接');
    // ⚠️ 别把间隔写死成 `' | '`：这一段的宽度取决于**填充了几个空格**，
    // 而"填充几个空格"是用户写的，不是约定。这里只钉"间隔里必须有分隔符"。
    assert.ok(gap.includes('|'), `两格之间应当隔着竖线，实际是 ${JSON.stringify(gap)}`);
    assert.equal(gap.trim(), '|', `两格之间除了竖线不该有别的内容，实际是 ${JSON.stringify(gap)}`);
  }
});

test('转义竖线 `\\|` 不切格：一格，且区间含那对转义字符', () => {
  const source = '| a | b |\n| --- | --- |\n| x \\| y | 2 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.body[0]?.cells.length, 2, '带转义竖线的那一行仍然只有两格');
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, 'x \\| y', '带转义竖线的那一格');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, '2', '它右边那格');
});

test('⚠️ 行内代码里的竖线**会**切格 —— 两边一致，这是记下来的共识', () => {
  // 实测（`_probe` 那一轮）：语法树与 markdown-it **都**先按竖线切、再解析行内。
  // 所以 `` `x | y` `` 是**两格**，而不是"一格里有段代码"。
  // 这条是**共识**的判据：哪天上游改成"尊重代码段"，这里会红，届时两边都要动。
  const source = '| a | b |\n| --- | --- |\n| `x | y` | 2 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.body[0]?.cells.length, 3, '切成了三格（`` `x `` / `` y` `` / `2`）');
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '`x', '第一格是半个代码段');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, 'y`', '第二格是它的后半截');
});

test('链接里的竖线同样会切格（与行内代码同一条口径）', () => {
  const source = '| a | b |\n| --- | --- |\n| [x | y](http://e.com) | 2 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.body[0]?.cells.length, 3, '链接里的竖线也切');
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '[x', '第一格');
});

test('全角竖线 `｜` 不是分隔符：一格', () => {
  const source = '| a ｜ b |\n| --- |\n| 1 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 1, '全角竖线不该切格');
  assertCell(cellAt(cells, { row: 0, column: 0 }), source, 'a ｜ b', '整段都在一格里面');
});

test('⚠️ 空格子：语法树**不发** `TableCell` 节点，但这一格必须能编辑', () => {
  // 实测：`|  |  |` 里**一个** TableCell 节点都没有（只有三个竖线节点），
  // 而 markdown-it 那边是两格空串 —— 这是"节点缺席"与"格缺席"的区别。
  // 若照搬节点列表，用户点空格子想打字会得到"这一格不存在"，而那是表格里最常见的动作。
  const source = '|  |  |\n| --- | --- |\n|  |  |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 2, '空格子仍然要算两格');
  assert.equal(cells.body[0]?.cells.length, 2, '表体同理');

  const first = cellAt(cells, { row: 1, column: 0 });
  assert.equal(first.kind, 'cell', '空格子要有区间（不然没法原地编辑）');
  if (first.kind === 'cell') {
    // 区间就是竖线之间那一段（可能全是空格）—— 用 ` x ` 替换它正好得到 `| x |`。
    assert.equal(slice(source, first.range), '  ', '空格子的区间是竖线之间的那段');
    const patched = `${source.slice(0, first.range.from)} x ${source.slice(first.range.to)}`;
    assert.equal(patched.split('\n')[2], '| x |  |', '用 ` x ` 替换之后，形态与别处一致');
  }
});

test('⚠️ 表体比表头窄：多出来的列是 `no-cell`（源码里没有那一格的位置）', () => {
  // 实测分叉：markdown-it 会补空成 3 格，语法树只认 1 格。
  // 本模块**不替它补齐** —— 补了就等于在源码里凭空捏一个位置出来，
  // 而那正是"编辑 = 改源文档的字节"最容易出错的地方。如实报 `no-cell`。
  const source = '| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 4 | 5 | 6 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.body[0]?.cells.length, 1, '第一行只写了一格');
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '1', '第一格照旧可编辑');
  assert.equal(cellAt(cells, { row: 1, column: 1 }).kind, 'no-cell', '第二格在源码里没有位置');
  assert.equal(cellAt(cells, { row: 1, column: 2 }).kind, 'no-cell', '第三格同理');
  assertCell(cellAt(cells, { row: 2, column: 2 }), source, '6', '下一行是完整的，照旧可编辑');
});

test('⚠️ 表体比表头宽：多出来的格**有区间但没有阅读态位置**（已知分叉，写下来）', () => {
  // 实测分叉的另一半：markdown-it 把多出来的格**截断**（渲染成 2 列），
  // 而语法树如实给出 4 格。于是编辑态那一行会显示 4 格、阅读态只有 2 格。
  // 这不是缺陷而是"编辑态以源码为准"的必然结果 —— 但它必须**被记着**，
  // 否则下一个人会以为是区间算错了。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 | 3 | 4 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 2, '阅读态列数 = 2');
  assert.equal(cells.body[0]?.cells.length, 4, '源码里写了 4 格 —— 多出来的两格没有阅读态位置');
  assertCell(cellAt(cells, { row: 1, column: 3 }), source, '4', '第 4 格照样能查到区间');
});

test('⚠️ 表头列数 ≠ 分隔行列数：**整张表不是表**（两侧一致，退化成段落）', () => {
  // 两侧都是这个立场（实测）：分隔行是"这张表有几列"的定义，对不上就连表都不算。
  // 所以这里要断言的是 `Table` 节点**不存在** —— 免得将来有人"顺手放宽"它。
  for (const source of [
    '| a | b | c |\n| --- | --- |\n| 1 | 2 | 3 |\n',
    '| a | b |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n',
  ]) {
    const { root } = parseMarkdown(source);
    assert.equal(findNode(root, 'Table'), null, `不该是表：${JSON.stringify(source)}`);
    assert.notEqual(findNode(root, 'Paragraph'), null, '应当退化成段落');
  }
});

test('只有表头与分隔行：表体是空的，`row: 1` 是越界而不是 `no-cell`', () => {
  const source = '| a | b |\n| --- | --- |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.body.length, 0, '没有表体行');
  assert.equal(cellAt(cells, { row: 1, column: 0 }).kind, 'out-of-range', '不存在的行');
  assertCell(cellAt(cells, { row: 0, column: 1 }), source, 'b', '表头照旧');
});

test('值域守卫：负数 / 小数 / 非有限值一律 `out-of-range`，**不夹取**', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  for (const ref of [
    { row: -1, column: 0 },
    { row: 0, column: -1 },
    { row: 0.5, column: 0 },
    { row: 0, column: 1.5 },
    { row: Number.NaN, column: 0 },
    { row: Number.POSITIVE_INFINITY, column: 0 },
  ]) {
    assert.equal(cellAt(cells, ref).kind, 'out-of-range', `坐标 ${JSON.stringify(ref)} 应当被判越界`);
  }
  // 反向：合法的边界值必须是 `cell`（否则上面那条可以被"全部判越界"骗过）。
  assert.equal(cellAt(cells, { row: 0, column: 0 }).kind, 'cell', '第 0 行第 0 列是合法的');
  assert.equal(cellAt(cells, { row: 1, column: 1 }).kind, 'cell', '最后一格是合法的');
});

test('⚠️ 不是 `Table` 节点就交回 `null`（守卫，不是硬凑）', () => {
  const { root } = parseMarkdown('| a | b |\n| --- | --- |\n');
  const document = root;

  assert.equal(readTableCells(document), null, 'Document 节点不该被当成表');
  const paragraph = findNode(parseMarkdown('普通段落\n').root, 'Paragraph');
  assert.notEqual(paragraph, null);
  assert.equal(readTableCells(paragraph as SyntaxNode), null, '段落节点不该被当成表');
});

test('⚠️ 一张文档里的多张表各自独立：区间不串台', () => {
  // 两张表挨着（中间隔一个空行）—— 若"取第一张表的竖线"这类实现走偏，
  // 第二张表的格会指到第一张表里去，而那种错不报错。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| c | d |\n| --- | --- |\n| 3 | 4 |\n';
  const { root } = parseMarkdown(source);

  // ⚠️ 用 `findAllNodes`（FIFO，**文档顺序**）而不是自己写一遍遍历：
  // 第一版我手写了个 `stack.pop()` 的版本，那是**倒序**（后进先出），
  // 于是"第一张表"其实是第二张 —— 用例红得莫名其妙，而实现完全是对的。
  const tables = findAllNodes(root, 'Table');
  assert.equal(tables.length, 2, '前置：这段源码里有两张表');

  const first = readTableCells(tables[0] as SyntaxNode);
  const second = readTableCells(tables[1] as SyntaxNode);
  assert.notEqual(first, null);
  assert.notEqual(second, null);

  assertCell(cellAt(first as TableCells, { row: 1, column: 1 }), source, '2', '第一张表的最后一格');
  assertCell(cellAt(second as TableCells, { row: 1, column: 1 }), source, '4', '第二张表的最后一格');
  assert.ok(
    (first as TableCells).range.to <= (second as TableCells).range.from,
    '两张表的区间不该重叠',
  );
});

test('⚠️ 行尾留白不多发格：`| a | b |␣␣␣` 仍是两格（lezer 的行节点右边界在行尾）', () => {
  // 实测：`| a | b |   ` 的 `TableHeader` 子节点列表与 `| a | b |` **一模一样**
  // （都以那根收尾竖线结尾），只有 `node.to` 落在空格之后 —— 于是"最后一个子节点
  // 是竖线"判不出"行尾还有没有东西"。旧写法在这里多报一格，内容是那段空白：
  // 那种格在阅读态根本不存在，点进去就开始编辑一段空白。
  for (const [tail, label] of [
    [' ', '一个空格'],
    ['   ', '三个空格'],
    ['\t', '一个 Tab'],
  ] as const) {
    const source = `| a | b |${tail}\n| --- | --- |\n| 1 | 2 |\n`;
    const { cells } = tableOf(source);

    assert.equal(cells.header.cells.length, 2, `行尾留了${label}：表头仍是两格`);
    assert.equal(cells.body[0]?.cells.length, 2, `行尾留了${label}：表体仍是两格`);
    assertCell(cellAt(cells, { row: 0, column: 1 }), source, 'b', `行尾留了${label}：最后一格是 b`);
    assertRowOrdered(cells.header, `行尾留了${label}的表头`);
  }

  // 反向①：单列表 `| a |␣␣` —— 分隔行只定义了 1 列，行尾那两格空格不是"第 2 格"。
  // 判据必须是"行尾段里**有内容**"，不能是"行尾段非空"：这里它非空，但没有内容。
  {
    const source = '| a |  \n| --- |\n| 1 |  \n';
    const { cells } = tableOf(source);
    assert.equal(cells.header.cells.length, 1, '单列表的表头不该因为行尾留白变成两格');
    assert.equal(cells.body[0]?.cells.length, 1, '表体同理');
    assertCell(cellAt(cells, { row: 1, column: 0 }), source, '1', '唯一那一格照旧可编辑');
  }

  // 反向②：**没有**收尾竖线时，行尾段里就是最后一格本身 —— 不能被一起削掉，
  // 而且要拿节点的精确区间（行尾那两格空格不该算进格子里）。
  {
    const source = '| a | b  \n| --- | --- |\n';
    const { cells } = tableOf(source);
    assert.equal(cells.header.cells.length, 2, '没有收尾竖线时行尾段就是第二格');
    assertCell(cellAt(cells, { row: 0, column: 1 }), source, 'b', '行尾空格不该被算进格子里');
  }
});

test('⚠️ 空格子与有内容的格混在一行：配对**不能按下标**（缺节点会把下标带偏）', () => {
  // 实测：`| a |  | c |` 的子节点里只有 `a` 与 `c` 两个 `TableCell`（空格那格没有节点）。
  // 于是"第 i 个节点配第 i 段区间"会错位：第二格报出 `c`、第三格报出 ` c `（带空格）。
  // 症状是"改完的间距和别人写的表格不一样"，不报错 —— 所以断言必须落到**精确文本**上。
  const source = '| a |  | c |\n| --- | --- | --- |\n|  | 2 |  |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 3, '表头三格（中间那格是空的）');
  assertCell(cellAt(cells, { row: 0, column: 0 }), source, 'a', '表头第 1 格');
  assertCell(cellAt(cells, { row: 0, column: 1 }), source, '  ', '表头第 2 格是空的（但必须有区间）');
  assertCell(cellAt(cells, { row: 0, column: 2 }), source, 'c', '表头第 3 格 —— 不能因为第 2 格没节点就前移');
  assertRowOrdered(cells.header, '混空格行的表头');

  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '  ', '表体第 1 格是空的');
  assertCell(cellAt(cells, { row: 1, column: 1 }), source, '2', '表体第 2 格');
  assertCell(cellAt(cells, { row: 1, column: 2 }), source, '  ', '表体第 3 格是空的');
  assertRowOrdered(cells.body[0] ?? cells.header, '混空格行的表体');

  // 反向：拿空格子的区间写进去，形态要与别处一致（既不吃掉邻居，也不留下原来的空格）。
  const middle = cellAt(cells, { row: 0, column: 1 });
  assert.equal(middle.kind, 'cell', '空格子必须可编辑');
  if (middle.kind === 'cell') {
    const patched = `${source.slice(0, middle.range.from)} x ${source.slice(middle.range.to)}`;
    assert.equal(patched.split('\n')[0], '| a | x | c |', '替换空格子之后的形态与别处一致');
  }
});

test('⚠️ 运行时来的坐标不保证是 `number`：JSON 里解出来的字符串行号一律 `out-of-range`', () => {
  // ⚠️ 这条**刻意**喂一个类型层说不通的输入 —— 因为那道 `Number.isInteger` 守卫对
  // 合法 `number` 是**冗余**的（`0.5` / `NaN` 去查数组下标本来就得到 `undefined`），
  // 它唯一的靶子就是这类值：`'1' - 1 === 0` 会**算出一个合法下标**，于是字符串行号
  // 被静默当成第 1 行 —— 编辑落到了另一行上。坐标将来从 `data-row` 这类 DOM 属性
  // （那**是**字符串）或 IPC 载荷里来，所以这道闸不是摆设。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  const decoded = JSON.parse('{"row":"1","column":0}') as CellRef;
  assert.equal(cellAt(cells, decoded).kind, 'out-of-range', '字符串行号必须被挡在入口');

  const truthy = { row: true as unknown as number, column: 0 };
  assert.equal(cellAt(cells, truthy).kind, 'out-of-range', '`true - 1 === 0` 同样会算出一个合法下标');

  // 反向：同一个坐标用真的 `number` 传进来必须合法 —— 否则"全部判越界"也能骗过上面两句。
  assertCell(cellAt(cells, { row: 1, column: 0 }), source, '1', '同样的坐标写成 number 就是合法的');
});

test('⚠️ 前提：行里的竖线全是单字符，整条分隔行挂在 `Table` 底下（`readRow` 那道宽度闸的前提）', () => {
  // `readRow` 里 `child.to - child.from <= 1` 那道闸**现在不生效**：整条分隔行
  // （`| --- | --- |`）确实是**一个** `TableDelimiter`，但它挂在 `Table` 底下、与行
  // 平级，而 `readRow` 只收 `TableHeader` / `TableRow`，永远见不到它 ——
  // 所以那道闸是**保险**，不是当下的判据。本用例守的就是这条前提：
  // 上游哪天把宽的分隔行塞进行里，这里会先红，那道闸随即从"保险"变成"载荷"
  // （届时需要给它补一条**直接**的用例，而不是只靠本前提用例）。
  for (const source of [
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
    // 第三行也是分隔行 —— 它会被解析成**一个 TableRow**（内容是两个 `---` 格），
    // 这正是"宽分隔行会不会出现在行里"的最可疑构造。
    '| a | b |\n| --- | --- |\n| --- | --- |\n| 1 | 2 |\n',
    '| a |\n| --- |\n| --- |\n',
    'a | b\n--- | ---\n1 | 2\n',
  ]) {
    const { root } = parseMarkdown(source);
    const table = findNode(root, 'Table');
    assert.notEqual(table, null, `前置：应当是表 —— ${JSON.stringify(source)}`);
    if (table === null) {
      continue;
    }

    const wide = findAllNodes(table, 'TableDelimiter').filter((node) => node.to - node.from > 1);
    assert.equal(wide.length, 1, `前置：应当正好有一条"整条分隔行" —— ${JSON.stringify(source)}`);
    assert.equal(
      table.children[1]?.name,
      'TableDelimiter',
      '整条分隔行在 `Table` 的子节点里排第 2（表头之后、表体之前）',
    );

    for (const row of table.children) {
      if (row.name !== 'TableHeader' && row.name !== 'TableRow') {
        continue;
      }
      for (const child of row.children) {
        if (child.name !== 'TableDelimiter') {
          continue;
        }
        assert.equal(
          child.to - child.from,
          1,
          `行里的竖线应当只有一个字符宽，实际是 ${JSON.stringify(source.slice(child.from, child.to))}`,
        );
      }
    }
  }
});

test('夹具自检：`assertOnlyRangeChanged` 对"什么都没改"必须报错（否则它的反向断言是摆设）', () => {
  // 工作约定 4：判据自己也要有牙。把 `a` 换回 `a` —— 字节完全没变，那种情况下
  // "左右两段逐字节相同"**照样成立**，所以必须靠"真的变了"那一句拦住。
  const source = '| a | b |\n| --- | --- |\n';
  const same = splice(source, { from: 2, to: 3 }, 'a');
  assert.equal(same, source, '前置：这一句真的什么都没改');

  assert.throws(
    () => {
      assertOnlyRangeChanged(source, same, { from: 2, to: 3 }, 'a', '自检');
    },
    /必须真的改字节/,
    '空操作必须被抓住',
  );
});

test('⚠️ 往返：改完一格**重新解析**，那一格读回新文字、邻居与行列数不变', () => {
  // 交接提示词要的那条往返断言：纯文本切片看着对没有用，得让**真的语法树**再读一遍。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  for (const [ref, text, why] of [
    [{ row: 0, column: 0 }, 'X', '表头第 1 格'],
    [{ row: 1, column: 1 }, 'yz', '表体第 2 格'],
  ] as const) {
    const target = cellAt(cells, ref);
    assert.equal(target.kind, 'cell', `${why}：前置，这一格要能查到区间`);
    if (target.kind !== 'cell') {
      continue;
    }

    const patched = splice(source, target.range, text);
    assertOnlyRangeChanged(source, patched, target.range, text, why);

    const reparsed = tableOf(patched);
    assertCell(cellAt(reparsed.cells, ref), patched, text, `${why}：往返后要读回新文字`);
    assert.equal(reparsed.cells.header.cells.length, 2, `${why}：列数不变`);
    assert.equal(reparsed.cells.body.length, 1, `${why}：行数不变`);

    // 反向：**别的**格一个都不许受影响（只钉被改的那一格 = 区间跨过邻居也会过）。
    const untouched: readonly (readonly [number, number, string])[] = [
      [0, 1, 'b'],
      [1, 0, '1'],
      [1, 1, '2'],
    ];
    for (const [row, column, expected] of untouched) {
      if (row === ref.row && column === ref.column) {
        continue;
      }
      assertCell(
        cellAt(reparsed.cells, { row, column }),
        patched,
        expected,
        `${why}：改了 (${ref.row},${ref.column}) 之后 (${row},${column}) 不该动`,
      );
    }
  }
});

test('⚠️ 往返：空格子写进内容之后，重新解析仍是同一张表（不是把表写坏）', () => {
  const source = '| a |  | c |\n| --- | --- | --- |\n|  | 2 |  |\n';
  const { cells } = tableOf(source);

  const target = cellAt(cells, { row: 1, column: 0 });
  assertCell(target, source, '  ', '表体第 1 格是空的（空格子必须可编辑）');
  if (target.kind !== 'cell') {
    return;
  }

  const patched = splice(source, target.range, ' x ');
  assertOnlyRangeChanged(source, patched, target.range, ' x ', '空格子');

  const reparsed = tableOf(patched);
  assert.equal(reparsed.cells.header.cells.length, 3, '列数不变');
  assert.equal(reparsed.cells.body[0]?.cells.length, 3, '行里的格数不变');
  assertCell(cellAt(reparsed.cells, { row: 1, column: 0 }), patched, 'x', '写进去的那一格');
  assertCell(cellAt(reparsed.cells, { row: 1, column: 1 }), patched, '2', '旁边那格不许动');
  assert.equal(patched.split('\n')[2], '| x | 2 |  |', '写进去之后的形态与别处一致');
});

test('⚠️ 往返：行尾留白的那一行，改中间那格既不碰行尾、也不多出一格', () => {
  // 这条把上一轮修掉的那个**真 bug**（行节点的右边界在行尾 ⇒ 幽灵格）钉在**后果**上：
  // 修之前，重新解析之后会多出一格（内容是那三个空格），而列数就与分隔行对不上了。
  const source = '| a | b |   \n| --- | --- |\n';
  const { cells } = tableOf(source);

  const target = cellAt(cells, { row: 0, column: 0 });
  assertCell(target, source, 'a', '表头第 1 格');
  if (target.kind !== 'cell') {
    return;
  }

  const patched = splice(source, target.range, 'X');
  assert.equal(patched.split('\n')[0], '| X | b |   ', '行尾那三格空格一个都不许动');

  const reparsed = tableOf(patched);
  assert.equal(reparsed.cells.header.cells.length, 2, '不许因为行尾留白多出一格');
  assertCell(cellAt(reparsed.cells, { row: 0, column: 1 }), patched, 'b', '最后一格仍是 b');
});

test('⚠️ 在格子里打 `|` 会**真的切格**，转义 `\\|` 不会 —— 我们不替用户转义（源码是唯一真源）', () => {
  // 这是**行为钉子**，不是缺陷：格子暴露的是**源码那一段**，用户在源码里打 `|` 就是切格。
  // 后果很硬：表头变成 3 格而分隔行只定义 2 列 ⇒ 两侧都不再认它是表（退化成段落）。
  // 记下来有两个用处：①widget 那批要想清"要不要在粘贴时转义"；②免得下一个人把它当 bug 查。
  const source = '| a | b |\n| --- | --- |\n';
  const { cells } = tableOf(source);
  const target = cellAt(cells, { row: 0, column: 0 });
  assertCell(target, source, 'a', '前置：表头第 1 格');
  if (target.kind !== 'cell') {
    return;
  }

  const broken = splice(source, target.range, 'a|b');
  const brokenRoot = parseMarkdown(broken).root;
  assert.equal(findNode(brokenRoot, 'Table'), null, '打一个裸 `|` 之后整张表不再成立');
  assert.notEqual(findNode(brokenRoot, 'Paragraph'), null, '它退化成段落');

  // 反向：转义的 `\|` 不切格，而且转义字符**原样留在格子里**（我们不替用户剥）。
  const escaped = splice(source, target.range, 'a\\|b');
  const escapedCells = tableOf(escaped).cells;
  assert.equal(escapedCells.header.cells.length, 2, '转义竖线不切格');
  assertCell(cellAt(escapedCells, { row: 0, column: 0 }), escaped, 'a\\|b', '转义竖线留在格子里');
});

test('夹具自检：`assertOffsetCell` 认得出"幽灵列"（否则它的反向断言是摆设）', () => {
  const source = '| a | b |\n| --- | --- |\n';
  const { cells } = tableOf(source);

  // 前置：第 3 列确实不存在 —— 否则下面那句 throws 会因为别的原因成立。
  assert.equal(cellAt(cells, { row: 0, column: 2 }).kind, 'no-cell', '前置：表头只有两列');

  assert.throws(
    () => {
      assertOffsetCell(cells, source, 0, { row: 0, column: 2 }, '自检');
    },
    /归属错了/,
    '指到一个不存在的列必须被抓住',
  );
});

test('反向：每一格的内容起点都反查回那一格（行号是 `TableRow.index`，不是数组下标）', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  assertOffsetCell(cells, source, 2, { row: 0, column: 0 }, '表头第 1 格的内容起点');
  assertOffsetCell(cells, source, 6, { row: 0, column: 1 }, '表头第 2 格的内容起点');
  // ⚠️ 表体第 1 **项** → `row: 1`（`TableRow.index`）。写成数组下标会得到 `row: 0`，
  // 而那正是"排完序点一格、改到了另一行"那类静默故障的入口。
  assertOffsetCell(cells, source, 26, { row: 1, column: 0 }, '表体第 1 格的内容起点');
  assertOffsetCell(cells, source, 30, { row: 1, column: 1 }, '表体第 2 格的内容起点');
});

test('⚠️ 内容末尾（`offset === cell.to`）仍是**那一格** —— 不许提前跳到下一格', () => {
  // 这条钉的是"归左"规则**为什么**是这样：刚在一格里打完字时，光标就在内容末尾
  // （`offset === cell.to`），那一刻按 Tab 必须落到**下一格**。若判据写成
  // `cell.to > offset`（"归右"），光标在内容末尾会被判成"已经在下一格里"，
  // Tab 于是**跳过一格** —— 而归左让这是表格编辑里最频繁的一下。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  for (const [offset, expected, why] of [
    [3, { row: 0, column: 0 }, '表头第 1 格的内容末尾（刚打完一个 a）'],
    [7, { row: 0, column: 1 }, '表头第 2 格的内容末尾'],
    [27, { row: 1, column: 0 }, '表体第 1 格的内容末尾'],
    [31, { row: 1, column: 1 }, '表体最后一格的内容末尾'],
  ] as const) {
    assertOffsetCell(cells, source, offset, expected, why);
  }
});

test('⚠️ 竖线与填充的归属统一为"归左边那一格"（行首那根归第 0 格）', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  // 行首竖线、以及它右边那格填充 —— 左边没有格 ⇒ 落第 0 格。
  // （不这样规定的话，"光标在首格最左端"按 Tab 会没有反应。）
  assertOffsetCell(cells, source, 0, { row: 0, column: 0 }, '行首那根竖线');
  assertOffsetCell(cells, source, 1, { row: 0, column: 0 }, '首格内容左边的填充');
  // 两格之间那根竖线、以及两侧填充 ⇒ 归**左边**那格（与上一条同一个理由：
  // 光标在内容末尾那一格时按 Tab 要看下一格，不能先被"右边那格"劫走）。
  assertOffsetCell(cells, source, 4, { row: 0, column: 0 }, '两格之间那根竖线');
  assertOffsetCell(cells, source, 5, { row: 0, column: 0 }, '第二格内容左边的填充');
  // 行尾那根竖线 ⇒ 归最后一格（它右边没有格）。
  assertOffsetCell(cells, source, 8, { row: 0, column: 1 }, '行尾那根竖线');
  assertOffsetCell(cells, source, 28, { row: 1, column: 0 }, '表体两格之间那根竖线');
});

test('⚠️ 空格子：光标落在它的填充里必须反查到**那一格**（不是邻居，也不是 `null`）', () => {
  // "空格子也必须能编辑"（正向映射那条）的**逆命题**：`| a |  | c |` 的中间那格是
  // 一段两格空白的区间。光标在那儿若报成第 0 格或 `null`，用户就从键盘上永远进不去
  // 那个空格子 —— 而那是表格里最常见的编辑动作。
  const source = '| a |  | c |\n| --- | --- | --- |\n|  | 2 |  |\n';
  const { cells } = tableOf(source);
  assert.equal(cells.header.cells.length, 3, '前置：表头三格（中间那格是空的）');

  assertOffsetCell(cells, source, 5, { row: 0, column: 1 }, '空格子填充的第 1 个字符');
  assertOffsetCell(cells, source, 6, { row: 0, column: 1 }, '空格子填充的第 2 个字符');
  assertOffsetCell(cells, source, 7, { row: 0, column: 1 }, '空格子右边那根竖线');
  // 反向：两个邻居都不能被顶掉（"全部报成第 1 格"也能骗过上面三句）。
  assertOffsetCell(cells, source, 2, { row: 0, column: 0 }, '左边那格照旧是第 0 格');
  assertOffsetCell(cells, source, 9, { row: 0, column: 2 }, '右边那格照旧是第 2 格');
});

test('⚠️ 行尾留白：光标在留白里归**最后一格**，且绝不产生"多出来的一列"', () => {
  // 上一批修掉的那个真 bug（行尾留白带出幽灵格）的反向判据：光标站在
  // `| a | b |␣␣␣` 的留白里，答案可以是"第二格"（视觉上确实还在表里），但**不许**
  // 是"第三格" —— 那是源码里不存在的列（`cellAt` 会说 `no-cell`），
  // 而 `assertOffsetCell` 的反向断言正是拿这个当判据。
  for (const [tail, label] of [
    [' ', '一个空格'],
    ['   ', '三个空格'],
  ] as const) {
    const source = `| a | b |${tail}\n| --- | --- |\n| 1 | 2 |\n`;
    const { cells } = tableOf(source);

    const line = source.split('\n')[0] ?? '';
    assert.equal(line.trimEnd().length, 9, `行尾留了${label}：前置 —— 表头去掉留白后是 9 个字符`);
    // ⚠️ 前置：行节点的右边界落在**行尾**（含留白）—— 留白若是被行节点裁掉的，
    // 下面那个循环就是空的，用例会**静默变成假绿**。
    assert.equal(cells.header.range.to, line.length, `行尾留了${label}：行节点右边界应当含留白`);
    assert.equal(cells.header.cells.length, 2, `行尾留了${label}：表头仍是两格`);

    for (let offset = 9; offset < cells.header.range.to; offset += 1) {
      assertOffsetCell(
        cells,
        source,
        offset,
        { row: 0, column: 1 },
        `行尾留了${label}：留白第 ${offset - 9 + 1} 个字符`,
      );
    }
  }

  // 单列表同理：分隔行只定义了 1 列，留白不能反查出"第 2 列"。
  {
    const source = '| a |  \n| --- |\n| 1 |  \n';
    const { cells } = tableOf(source);
    assert.equal(cells.header.cells.length, 1, '前置：单列表');
    assertOffsetCell(cells, source, 4, { row: 0, column: 0 }, '行尾竖线');
    assertOffsetCell(cells, source, 5, { row: 0, column: 0 }, '行尾留白');
  }
});

test('⚠️ 分隔行 / 行尾换行位 / 表外：一律不在任何格里（半开区间的后果）', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  assert.equal(source[9], '\n', '前置：偏移 9 是表头的换行位');
  assert.equal(source[23], '\n', '前置：偏移 23 是**分隔行**的换行位');
  assert.equal(source[33], '\n', '前置：偏移 33 是**表体**的换行位');
  assert.equal(slice(source, { from: 10, to: 23 }), '| --- | --- |', '前置：分隔行在 10..22');

  // ⚠️ 分隔行不是任何行的成员（文件头第 2 条：它挂在 `Table` 底下、与行平级）
  // ⇒ 它**每一个**偏移都落空。哪天有人"顺手"把分隔行也塞进 `body`，这里会红。
  for (let offset = 10; offset < 23; offset += 1) {
    assert.equal(
      cellAtOffset(cells, offset),
      null,
      `分隔行第 ${offset - 10 + 1} 个字符不该归属任何一格`,
    );
  }

  // ⚠️ 行尾的换行位：行的判据是**半开** `[from, to)`，而 `to` 正好落在 `\n` 上。
  //
  // ⚠️ 这一条**逐行**扫、不能只挑表头那一行 —— 本批突变验证里"表体行尾改成闭区间"
  // （`offset <= row.range.to`）曾经**逃逸**：表头那行有人断言，表体那行没有。
  // 症状是"光标停在表体行末尾按 Tab，被当成还在这一行里"，而那不报错。
  for (const [rowNumber, row] of [[0, cells.header], ...cells.body.map((r, i) => [i + 1, r] as const)] as const) {
    assert.equal(
      source[row.range.to],
      '\n',
      `前置：第 ${rowNumber} 行的右边界应当落在换行符上`,
    );
    assert.equal(
      cellAtOffset(cells, row.range.to),
      null,
      `第 ${rowNumber} 行的换行位不属于本行（闭区间会让它被吃进这一行）`,
    );
  }
  // 锚点（常量另写死一次）：上面那个循环若因为 `body` 空了而空转，这两句会在。
  assert.equal(cellAtOffset(cells, 9), null, '表头换行位不属于本行');
  assert.equal(cellAtOffset(cells, 33), null, '表体换行位同理');

  // 反向：换行位**两侧**都必须有答案 —— 否则"全部交回 null"也能骗过上面两句。
  assertOffsetCell(cells, source, 8, { row: 0, column: 1 }, '表头换行位左边那根竖线');
  assertOffsetCell(cells, source, 24, { row: 1, column: 0 }, '表体行首竖线');
  assertOffsetCell(cells, source, 32, { row: 1, column: 1 }, '表体换行位左边那根竖线');

  // 表外（表前 / 表后）。
  for (const offset of [-1, 34, 99]) {
    assert.equal(cellAtOffset(cells, offset), null, `表外偏移 ${offset} 不该归属任何一格`);
  }
});

test('值域守卫：非整数偏移一律交回 `null`（`Infinity` 会让"最后一格"那个比较成立）', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { cells } = tableOf(source);

  for (const offset of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2.5, 0.1]) {
    assert.equal(cellAt(cells, { row: 0, column: 0 }).kind, 'cell', '前置：表本身是好的');
    assert.equal(cellAtOffset(cells, offset), null, `偏移 ${String(offset)} 应当交回 null`);
  }

  // ⚠️ 刻意喂一个类型层说不通的输入：坐标将来会从 DOM 属性 / IPC 载荷那类**字符串**
  // 来源进来，而比较运算符会把 `'26'` 转成数字、静默指到第 1 行第 1 格。
  assert.equal(cellAtOffset(cells, '26' as unknown as number), null, '字符串偏移必须被挡在入口');

  // 反向：同一个位置用真的 `number` 传进来必须**有**答案 —— 否则"全部交回 null"也能骗过上面几句。
  assertOffsetCell(cells, source, 26, { row: 1, column: 0 }, '同样的位置写成 number');
});

test('⚠️ 拿第二张表的偏移问第一张表：区间不串台，交回 `null`', () => {
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| c | d |\n| --- | --- |\n| 3 | 4 |\n';
  const { root } = parseMarkdown(source);
  // ⚠️ `findAllNodes` 是 FIFO（**文档顺序**）—— 手写 `stack.pop()` 那版是倒序，会拿反。
  const tables = findAllNodes(root, 'Table');
  assert.equal(tables.length, 2, '前置：两张表');

  const first = readTableCells(tables[0] as SyntaxNode);
  const second = readTableCells(tables[1] as SyntaxNode);
  assert.notEqual(first, null);
  assert.notEqual(second, null);

  const secondBodyStart = (second as TableCells).body[0]?.range.from;
  assert.notEqual(secondBodyStart, undefined, '前置：第二张表的表体区间要拿得到');
  const probe = (secondBodyStart as number) + 2;

  assert.equal(cellAtOffset(first as TableCells, probe), null, '第一张表不该认领第二张表的偏移');
  // 反向：同一个偏移对它**自己**那张表必须有答案。
  assertOffsetCell(second as TableCells, source, probe, { row: 1, column: 0 }, '第二张表自己的偏移');
});

test('⚠️ 逐字节扫描：表内**每一个**偏移的归属（内容归属是唯一真值，填充区只许落在真格上）', () => {
  // 这是"整张表上没有一个偏移会指错格"的判据，分两半，两半都**不复述**实现：
  //   ① 偏移落在**某一格的内容区间里** ⇒ 归属**必须**是那一格（唯一真值）；
  //   ② 偏移落在填充 / 竖线 / 留白里（不在任何内容区间里）⇒ 要么 `null`，
  //      要么必须是个**真格**（`cellAt` 认得出它）。
  // ② 就是"幽灵格 / 幽灵列"的判据：行尾留白若被算成一格，这里会拿到不存在的列。
  // ⚠️ 零宽的格（相邻两根竖线之间）没有"内部"，因此扫不到它 —— 这是**对的**：
  // 它里面没有能放光标的位置，反查不到它不算缺陷。
  const corpus = [
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
    'a | b\n--- | ---\n1 | 2\n',
    '|  a  |  b  |\n| --- | --- |\n|  1  |  2  |\n',
    '|  |  |\n| --- | --- |\n|  |  |\n',
    '| a | b |   \n| --- | --- |\n| 1 | 2 |\n',
    '| a |  \n| --- |\n| 1 |  \n',
    '| a | b  \n| --- | --- |\n',
    '| a |  | c |\n| --- | --- | --- |\n|  | 2 |  |\n',
    '| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 4 | 5 | 6 |\n',
    '| a | b |\n| --- | --- |\n| 1 | 2 | 3 | 4 |\n',
    '| a | b |\n| --- | --- |\n| --- | --- |\n| 1 | 2 |\n',
    '| x \\| y | 2 |\n| --- | --- |\n| 1 | 2 |\n',
    '| a ｜ b |\n| --- |\n| 1 |\n',
    '| a | b |\n| --- | --- |\n\n| c | d |\n| --- | --- |\n',
  ];

  let scanned = 0;
  for (const source of corpus) {
    const { cells } = tableOf(source);

    // 独立的"归属"参考实现：只用**格自身的区间**，与生产实现那两条判据
    // （行区间 + `from <= offset` 的最后一格）刻意不同源。
    const rows: readonly (readonly [number, TableRowCells])[] = [
      [0, cells.header],
      ...cells.body.map((row, index) => [index + 1, row] as const),
    ];
    const ownerOf = (offset: number): CellRef | null => {
      for (const [rowIndex, row] of rows) {
        for (let column = 0; column < row.cells.length; column += 1) {
          const cell = row.cells[column];
          if (cell !== undefined && offset >= cell.from && offset < cell.to) {
            return { row: rowIndex, column };
          }
        }
      }
      return null;
    };

    let seen = 0;
    for (let offset = cells.range.from; offset < cells.range.to; offset += 1) {
      const found = cellAtOffset(cells, offset);
      const owner = ownerOf(offset);

      if (owner !== null) {
        seen += 1;
        assert.deepEqual(
          found,
          owner,
          `${JSON.stringify(source)}：偏移 ${offset} 在 ${JSON.stringify(owner)} 的内容里，归属却报成 ${JSON.stringify(found)}`,
        );
        continue;
      }

      if (found !== null) {
        assert.equal(
          cellAt(cells, found).kind,
          'cell',
          `${JSON.stringify(source)}：偏移 ${offset} 报成 ${JSON.stringify(found)}，而它不是真格（幽灵列？）`,
        );
      }
    }

    // 哨兵（逐条）：这条语料真的扫到了"内容里的偏移"—— 否则空转也能算绿。
    assert.ok(seen > 0, `哨兵：${JSON.stringify(source)} 一个内容偏移都没扫到，语料没造出区分条件`);
    scanned += seen;
  }

  // 哨兵（全局）：语料数量自己缩水了，上面那条也照样绿（它只看单条）。
  // 门槛刻意留出余量：实测这一版语料扫到 **77** 个内容偏移，闸定在 50 ——
  // 将来删语料时它还有说话的机会，而不是刚好等于当前值（那就成了一条恒真断言）。
  assert.ok(scanned > 50, `哨兵：内容偏移一共只扫到 ${scanned} 个 —— 扫描体或语料没跑起来`);
});

test('⚠️ 手造的树：一行里一个格都没有时交回 `null`（不许编出一个第 0 格）', () => {
  // 解析器不会产出"没有格的行"（GFM 保证表头有格），但 `readTableCells` 只认形状 ——
  // 于是这个状态是**类型上可能**的（`table.ts` 里 `TableCells.header` 的注释就写着
  // "手造的树里可能是空的"）。若从它里面编出第 0 格，`cellAtOffset` 会说"你在第 0 格"
  // 而 `cellAt` 说"没有这一格" —— 两条路径的说法打架，比直接交回 `null` 危险。
  //
  // ⚠️ 这条**刻意**用假树：它守的是"这个形状是可能的"这一类型层事实，不是区间算术
  // （文件头那条"夹具全用真语法树"针对的是后者）。
  const header: SyntaxNode = { name: 'TableHeader', from: 0, to: 5, children: [] };
  const table: SyntaxNode = { name: 'Table', from: 0, to: 5, children: [header] };

  const cells = readTableCells(table);
  assert.notEqual(cells, null, '前置：形状合法（`readTableCells` 只认 `name`）');
  if (cells === null) {
    return;
  }

  assert.equal(cells.header.cells.length, 0, '前置：这一行确实没有格');
  assert.equal(cellAtOffset(cells, 2), null, '没有格的行走不到任何格上');
  // 反向：`cellAt` 对同一个坐标也没得给 —— 否则上面那句可以用"其实有格但反查不到"骗过。
  assert.equal(cellAt(cells, { row: 0, column: 0 }).kind, 'no-cell', '确实没有第 0 格');
});

// ---------------------------------------------------------------------------
// `tableAt` —— 光标落在哪张表里（Tab 导航的第一步）
// ---------------------------------------------------------------------------

test('⚠️ 前提：`Table.to` 正好落在最后一行的那个 `\\n` 上（差一位就把表写坏）', () => {
  // 这条**不是**在测 `tableAt`，它钉的是一条**上游事实**，而应用层那条
  // "Tab 出表时落到 `range.to + 1`"的判断整个建立在它之上：
  //
  // * `Table.to` = `\n` 的位置 ⇒ 落在 `range.to` 就是"最后一行的行尾"，
  //   用户接着打字会被追加进表格最后一行（轻则多一格、重则表塌掉，且**不报错**）。
  // * 所以要 `+1`（下一行行首 / 文末）。
  //
  // 哪天上游把 `Table.to` 挪到 `\n` 之后，`+1` 就变成"跳过一整行"——
  // 那时先红的是这一条，而不是某个用户在某台机器上把表写坏了。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  const { table } = tableOf(source);

  assert.equal(source[table.to], '\n', `前置变了：Table.to=${table.to} 处的字符是 ${JSON.stringify(source[table.to])}`);
  assert.equal(table.to, source.length - 1, '前置变了：Table.to 不是"最后一行那个 \\n"的位置');
  assert.equal(source.slice(table.from, table.to), '| a | b |\n| --- | --- |\n| 1 | 2 |', '前置：表区间不含收尾换行');
});

test('⚠️ `tableAt` 的右边界是**半开**的：`Table.to` 那一位不算在表里', () => {
  // `cellAtOffset` 用半开判据（`rowAt` 那段注），`tableAt` 必须**同一个口径** ——
  // 两边差一位的症状是"Tab 在最后一行行尾按一下，人跳到**这张表自己**的第一格"
  // （表找得到、格找不到，于是 `pass` 与"跳回表头"之间会飘）。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  // ⚠️ 只解析**一次**：`tableAt` 交回的是它走的那棵树里的节点，
  // 再 `parseMarkdown` 一遍会得到**结构相同但不是同一个对象**的节点，
  // `assert.equal`（引用比较）会红 —— 而那条红说明不了任何真实问题。
  const { root } = parseMarkdown(source);
  const table = findNode(root, 'Table');
  assert.notEqual(table, null, '前置：这段源码里有一张表');
  if (table === null) {
    return;
  }

  assert.equal(tableAt(root as SyntaxNode, table.from), table, '表首必须命中');
  assert.equal(tableAt(root as SyntaxNode, table.to - 1), table, '表内最后一个字符必须命中');
  assert.equal(tableAt(root as SyntaxNode, table.to), null, '`Table.to` 那一位（`\\n`）不算在表里');
  assert.equal(tableAt(root as SyntaxNode, table.to + 1), null, '表后更不算');
});

test('⚠️ `tableAt` 只认**真在表里**的偏移，表前 / 表外一律 `null`', () => {
  // 反向那一半：如果实现是"随手交回找到的第一张表"，上面那两条也全绿。
  // 所以这里要求**表外必须没有** —— 前导段落里、表格之后的行里都要 null。
  const source = 'x\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\ny\n';
  const { root } = parseMarkdown(source);
  const table = findNode(root, 'Table');
  assert.notEqual(table, null, '前置：这段源码里有一张表');

  assert.equal(tableAt(root as SyntaxNode, 0), null, '前导段落的 `x` 不在表里');
  assert.equal(tableAt(root as SyntaxNode, 1), null, '前导段落的 `\\n` 不在表里');
  assert.equal(tableAt(root as SyntaxNode, 2), null, '表前的空行不在表里');
  assert.equal(tableAt(root as SyntaxNode, source.length - 1), null, '表后那个 `y` 不在表里');
  // 表内随便挑一位，必须命中同一张表（否则上面那四条可以用"永远返回 null"骗过）。
  assert.equal(tableAt(root as SyntaxNode, 5), table, '表里的 `a` 必须命中这张表');
});

test('⚠️ 两张表各归各的：中间的偏移谁都不属于', () => {
  // 一条偏移落在**哪一张**表里，不能靠"文档里有表"来答。
  const source = '| a |\n| --- |\n| 1 |\n\ntext\n\n| b |\n| --- |\n| 2 |\n';
  const { root } = parseMarkdown(source);
  const tables = findAllNodes(root, 'Table');
  assert.equal(tables.length, 2, `前置：这段源码里应当是两张表，实际 ${tables.length}`);
  const [first, second] = tables;
  if (first === undefined || second === undefined) {
    return;
  }

  // `| a |` 的 `a` 在第一张表里、`| 2 |` 的 `2` 在第二张表里（位置从源码里数）。
  const a = source.indexOf('a');
  const two = source.lastIndexOf('2');
  assert.equal(tableAt(root as SyntaxNode, a), first, '第一张表里的偏移串到第二张去了');
  assert.equal(tableAt(root as SyntaxNode, two), second, '第二张表里的偏移串到第一张去了');
  // 中间那段普通文本（`text` 的 `t`）—— 两张表都不认。
  assert.equal(tableAt(root as SyntaxNode, source.indexOf('text')), null, '表外的正文不该归任何表');
});

test('⚠️ `tableAt` 的值域守卫：非整数一律 `null`（`Infinity` 会让"最后一个字符"那个比较成立）', () => {
  const source = '| a |\n| --- |\n| 1 |\n';
  const { root } = parseMarkdown(source);

  for (const offset of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2.5, -0.5]) {
    assert.equal(tableAt(root as SyntaxNode, offset), null, `偏移 ${String(offset)} 不该命中任何表`);
  }
  // ⚠️ 字符串那条**不是**凑数：坐标将来会从 `data-row` 那类**字符串**属性来
  // （阅读态 → 编辑态定位那一批），而 JS 的 `<` 在字符串与数字之间会做隐式转换。
  assert.equal(
    tableAt(root as SyntaxNode, '26' as unknown as number),
    null,
    '字符串偏移（IPC / DOM 属性那条路）不该命中任何表',
  );
  // 反向：合法的整数偏移**必须**命中 —— 否则上面那六条可以用"永远返回 null"骗过。
  assert.notEqual(tableAt(root as SyntaxNode, 2), null, '表内的合法偏移必须命中（守卫不能宽到把正常输入也挡了）');
});

// ---------------------------------------------------------------------------
// `nextCell` / `prevCell` —— Tab 与 Shift+Tab（行主序上的一步）
// ---------------------------------------------------------------------------

/**
 * 语料：**参差行**是这批的重点，所以刻意凑齐了三种宽窄。
 *
 * | 语料 | 造的是什么区分条件 |
 * |---|---|
 * | 2×2 正方表 | 基准（行内跳、跨行跳、表尾） |
 * | 3×3 加一行 | "跨行"与"表尾"不是同一件事 |
 * | `\| a \|\| c \|` | **零宽格**（`[5,5)`，两根相邻竖线之间）：它到底算不算一格 |
 * | `\| a \|  \| c \|` | **全空格格**（`[5,7)`，两格空格）：与零宽格**同一种机制、宽度不同** |
 * | 单列表 | 一格的行：往右一步就跨行 |
 * | **表体比表头窄**（`\| 1 \|` 在 3 列的表里） | "用这一行自己的格数"vs"用表头列数"的**唯一**区别 |
 * | **表体比表头宽**（4 格写在 2 列的表里） | 反方向：阅读态看不见的格**该不该**跳得到 |
 */
const NAV_CORPUS = [
  '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
  '| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n',
  '| a || c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n',
  '| a |  | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n',
  '| a |\n| --- |\n| 1 |\n',
  '| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 4 | 5 | 6 |\n',
  '| a | b |\n| --- | --- |\n| 1 | 2 | 3 | 4 |\n',
];

/**
 * 按 Tab 的走法把格列出来（行内从左到右、行自上而下）。
 *
 * ⚠️ 这是**独立于 `nextCell` 的一份枚举**，两者对账才有意义（工作约定 3）。
 * 共享的假设只剩一条：行号口径（表头 0、表体从 1 起）—— 那是这个模块的
 * **定义**，别处已经单独钉过（`cellAt` 那些用例），这里不重复钉。
 * 被验的那件事是"**一格一格怎么数**"（用这一行自己的格数），两份实现不同源。
 */
function refsInOrder(cells: TableCells): CellRef[] {
  const rows: readonly TableRowCells[] = [cells.header, ...cells.body];
  const refs: CellRef[] = [];
  for (let row = 0; row < rows.length; row += 1) {
    const current = rows[row];
    if (current === undefined) {
      continue;
    }
    for (let column = 0; column < current.cells.length; column += 1) {
      refs.push({ row, column });
    }
  }
  return refs;
}

test('⚠️ `nextCell` / `prevCell` 走出来的序，与独立枚举出的行主序**逐项相同**', () => {
  let refs = 0;
  let transitions = 0;

  for (const source of NAV_CORPUS) {
    const { cells } = tableOf(source);
    const expected = refsInOrder(cells);
    // ⚠️ 门槛是 `2` 而不是 4：单列表那条语料**只有 2 格**（表头 + 一行）——
    // 它造的是"一格的行上往右一步就跨行"这个区分条件，格数少是它的特征。
    assert.ok(expected.length >= 2, `前置：${JSON.stringify(source)} 枚举出的格太少（${expected.length}）`);

    for (let index = 0; index < expected.length; index += 1) {
      const ref = expected[index];
      if (ref === undefined) {
        continue;
      }

      const wantNext = expected[index + 1] ?? null;
      const gotNext = nextCell(cells, ref);
      assert.deepEqual(
        gotNext,
        wantNext,
        `${JSON.stringify(source)}：${JSON.stringify(ref)} 的下一格应是 ${JSON.stringify(wantNext)}，实际 ${JSON.stringify(gotNext)}`,
      );

      const wantPrev = index === 0 ? null : (expected[index - 1] ?? null);
      const gotPrev = prevCell(cells, ref);
      assert.deepEqual(
        gotPrev,
        wantPrev,
        `${JSON.stringify(source)}：${JSON.stringify(ref)} 的上一格应是 ${JSON.stringify(wantPrev)}，实际 ${JSON.stringify(gotPrev)}`,
      );

      transitions += 1;
    }
    refs += expected.length;
  }

  // 哨兵：语料缩水或扫描体空转时，上面那条**一条断言都不会跑**（循环体一次没进），
  // 于是它照样绿。门槛留余量（不与当前值相等，否则就是恒真断言）。
  assert.ok(refs > 30, `哨兵：语料一共只枚举出 ${refs} 格 —— 语料或扫描体没跑起来`);
  assert.ok(transitions > 30, `哨兵：只走了 ${transitions} 步`);
});

test('⚠️ 交回的坐标**一定是真格**（不然 Tab 会跳到"看起来对"的一格上）', () => {
  // 这是 `md-editor` 侧那条**等价**的机器判据：`tableNavigation.ts` 里的
  // `cellAt(cells, target)` 收窄看起来"不可能失败"，靠的就是这一条。
  // 一旦 `nextCell` 与 `cellAt` 的行列口径分叉（比如一个按这一行、一个按表头），
  // 反查出来的会是 `no-cell` —— 而调用方那边表现为"Tab 跳到了一个空的格上"。
  let checked = 0;
  for (const source of NAV_CORPUS) {
    const { cells } = tableOf(source);
    for (const ref of refsInOrder(cells)) {
      for (const target of [nextCell(cells, ref), prevCell(cells, ref)]) {
        if (target === null) {
          continue;
        }
        const lookup = cellAt(cells, target);
        assert.equal(
          lookup.kind,
          'cell',
          `${JSON.stringify(source)}：${JSON.stringify(ref)} 跳到了 ${JSON.stringify(target)}，而它不是真格（${lookup.kind}）`,
        );
        checked += 1;
      }
    }
  }
  assert.ok(checked > 30, `哨兵：只反查了 ${checked} 个目标`);
});

test('⚠️ 一行的格数取**这一行自己的**，不是表头的列数（参差行唯一能被区分的地方）', () => {
  // 表头 3 列、中间那行只写了 1 格。**"用表头列数"与"用这一行自己的格数"
  // 只在这条语料上分得开** —— 其余语料里两个数相等，怎么写都绿。
  const source = '| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 4 | 5 | 6 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 3, '前置：表头 3 列');
  assert.equal(cells.body[0]?.cells.length, 1, '前置：表体第 1 行只有 1 格');

  // 往右：这一行只有一格 ⇒ **直接跨到下一行第一格**（不是"停在第 1 列"）。
  assert.deepEqual(
    nextCell(cells, { row: 1, column: 0 }),
    { row: 2, column: 0 },
    '参差行往右必须跨行 —— 交回"第 1 列"就是编出了一格源码里没有的格',
  );
  // ⚠️ 反向那一半：确认"跨行"不是因为**整张表**只有一列。
  // 下面这一句如果也返回 `null`，说明实现是"按表头列数算"的另一种错法。
  assert.deepEqual(
    nextCell(cells, { row: 2, column: 1 }),
    { row: 2, column: 2 },
    '宽的那一行内部照样要逐格走（说明列数不是被写死成 1）',
  );

  // 往回：**上一行的最后一格**是那一行自己的最后一格（第 0 列），不是表头的第 2 列。
  assert.deepEqual(
    prevCell(cells, { row: 2, column: 0 }),
    { row: 1, column: 0 },
    '往回跳必须落在上一行**自己的**最后一格上 —— 落在表头第 2 列就是编出了一格',
  );
});

test('⚠️ 表体比表头**宽**时那些格也跳得到（它们在阅读态看不见，但有源码位置）', () => {
  // 立场：**能编辑才该能跳**。红线 2 说源码是真源 —— 阅读态被截断的是视图，
  // 不是源码。反过来的情形（比表头窄）才该跳过，因为那边**没有源码位置**。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 | 3 | 4 |\n';
  const { cells } = tableOf(source);

  assert.equal(cells.header.cells.length, 2, '前置：表头 2 列');
  assert.equal(cells.body[0]?.cells.length, 4, '前置：表体那一行有 4 格');

  assert.deepEqual(nextCell(cells, { row: 1, column: 1 }), { row: 1, column: 2 }, '第 3 格要跳得到');
  assert.deepEqual(nextCell(cells, { row: 1, column: 2 }), { row: 1, column: 3 }, '第 4 格要跳得到');
  assert.equal(nextCell(cells, { row: 1, column: 3 }), null, '第 4 格之后是表尾');
  // 反向：跳过去的确实是那两格的内容（坐标对了、区间错了是最阴的错法）。
  const third = cellAt(cells, { row: 1, column: 2 });
  assert.equal(third.kind, 'cell', '第 3 格要反查得到');
  if (third.kind === 'cell') {
    assert.equal(source.slice(third.range.from, third.range.to), '3', '坐标对了但区间错了');
  }
});

test('⚠️ 零宽格（`||`）与全空格格**都算一格**，Tab 跳得到', () => {
  // ⚠️ 两种"空的格"**是同一种机制**，只是宽度不同 —— 这里刻意把实测的语法树
  // 抄下来，因为**我第一版把这个机制写反了**：
  //
  //   `| a || c |` 的表头子节点 =
  //   `Delimiter[0,1) Cell[2,3) Delimiter[4,5) Delimiter[5,6) Cell[7,8) Delimiter[9,10)`
  //
  // 中间那格（两根**相邻**竖线 `[4,5)` `[5,6)` 之间）**一个 `TableCell` 都没有** ——
  // 也就是说 lezer **不发**节点，`[5,5)` 这个零宽区间来自 `readRow` 里
  // "相邻竖线之间就是这一格的位置"那段**推导**（不是"节点照样发"）。
  // 全空格格 `| a |  | c |` 同理：`Delimiter[4,5) Delimiter[7,8)` ⇒ 推导出 `[5,7)`。
  // 整行空（`| | |`）更彻底：表头子节点是**三根竖线、零个 `TableCell`**。
  //
  // 结论不变（两者都是一格、Tab 都跳得到），但**理由**必须写对：靠的是那条推导，
  // 而那条推导的兜底性质是**第一批**就定下来的（有节点用节点的精确区间、
  // 没节点就用整段 region）—— 所以上游哪天开始给空格发节点，这段推导会自动让位。
  const zero = tableOf('| a || c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n').cells;
  assert.deepEqual(nextCell(zero, { row: 0, column: 0 }), { row: 0, column: 1 }, '零宽格跳得到');
  assert.deepEqual(prevCell(zero, { row: 0, column: 2 }), { row: 0, column: 1 }, '零宽格回得来');
  const zeroWidth = cellAt(zero, { row: 0, column: 1 });
  assert.equal(zeroWidth.kind, 'cell', '零宽格在正映射里也是 `cell`');
  if (zeroWidth.kind === 'cell') {
    assert.equal(zeroWidth.range.from, zeroWidth.range.to, '前置：这一格确实是零宽的');
    assert.equal(zeroWidth.range.from, 5, '前置：零宽格就是那两根相邻竖线之间的位置');
  }

  // 全空格格是**另一种**：它有宽度（两格空格）⇒ 推导出来的区间不是零宽。
  // 两者都对 Tab **同等对待**（都不需要为它写分支）。
  const blank = tableOf('| a |  | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n').cells;
  assert.deepEqual(nextCell(blank, { row: 0, column: 0 }), { row: 0, column: 1 }, '全空格格跳得到');
  const wide = cellAt(blank, { row: 0, column: 1 });
  assert.equal(wide.kind, 'cell', '全空格格在正映射里也是 `cell`');
  if (wide.kind === 'cell') {
    assert.equal(wide.range.to - wide.range.from, 2, '前置：它宽两格（与零宽格不是同一种）');
  }
});

test('⚠️ `ref` 不是真格时交回 `null`（**不夹取** —— 夹取会把"算错了坐标"变成"跳到另一格"）', () => {
  const { cells } = tableOf('| a | b |\n| --- | --- |\n| 1 | 2 |\n');

  // 坐标本身不成立。
  for (const ref of [
    { row: Number.NaN, column: 0 },
    { row: 0, column: Number.POSITIVE_INFINITY },
    { row: 0, column: 2.5 },
    { row: -1, column: 0 },
    { row: 0, column: -1 },
    { row: 0, column: '1' as unknown as number },
  ]) {
    assert.equal(nextCell(cells, ref), null, `nextCell 不该接 ${JSON.stringify(ref)}`);
    assert.equal(prevCell(cells, ref), null, `prevCell 不该接 ${JSON.stringify(ref)}`);
  }

  // 行号越界（这一张表只有表头 + 1 行 ⇒ 合法行号 0 / 1）。
  assert.equal(nextCell(cells, { row: 99, column: 0 }), null, '不存在的行没有"下一格"');
  assert.equal(prevCell(cells, { row: 99, column: 0 }), null, '不存在的行也不该往前找');

  // 列号越界：**不许**折成最后一列（那正是"夹取"那种错法的症状）。
  assert.equal(nextCell(cells, { row: 0, column: 99 }), null, '越界的列号不许夹到最后一列');
  assert.equal(prevCell(cells, { row: 0, column: 99 }), null, '越界的列号不许夹到最后一列');

  // ⚠️ **差一位**那一条单独钉：`column === cells.length`（正好多一位）是最容易漏的越界
  // —— 判据写成 `<=` 的话它就过关，而症状是"从最后一格的**右边**还能再往右跳一格"。
  assert.equal(nextCell(cells, { row: 0, column: 2 }), null, '`column === 格数` 不是真格（判据不能写成 `<=`）');
  assert.equal(prevCell(cells, { row: 0, column: 2 }), null, '`column === 格数` 不是真格');

  // ⚠️ 反向：合法的 `ref` 必须**有**结果 —— 否则上面十二条可以用"永远返回 null"骗过。
  assert.deepEqual(nextCell(cells, { row: 0, column: 0 }), { row: 0, column: 1 }, '合法坐标必须有下一格');
  assert.equal(prevCell(cells, { row: 0, column: 0 }), null, '表头第 0 格之前确实没有了（这一条本身就说明 null 不是"逃逸值"）');
});

test('⚠️ 手造的树：中间夹一条没有格的行，跳的时候**跳过**它（不许返回一格）', () => {
  // 解析器不产出"没有格的行"，但类型上可能（见上一条同族用例）。若返回那一行，
  // 调用方 `cellAt` 会得到 `no-cell` ⇒ `pass` ⇒ 表现成"Tab 按了一下什么都没发生"。
  //
  // ⚠️ 与上一条同族，刻意用假树：守的是**类型层**事实，不是区间算术。
  // 树是"表头有格 / 中间一条空行 / 后面又有格"—— 这样"跳过"才是**看得见**的
  // （全是空行的树只能证明"返回 null"，证明不了跳过）。
  const header: SyntaxNode = {
    name: 'TableHeader',
    from: 0,
    to: 6,
    children: [{ name: 'TableCell', from: 1, to: 2, children: [] }],
  };
  const empty: SyntaxNode = { name: 'TableRow', from: 6, to: 7, children: [] };
  const real: SyntaxNode = {
    name: 'TableRow',
    from: 7,
    to: 13,
    children: [{ name: 'TableCell', from: 8, to: 9, children: [] }],
  };
  const table: SyntaxNode = { name: 'Table', from: 0, to: 13, children: [header, empty, real] };

  const cells = readTableCells(table);
  assert.notEqual(cells, null, '前置：形状合法');
  if (cells === null) {
    return;
  }
  assert.equal(cells.header.cells.length, 1, '前置：表头 1 格');
  assert.equal(cells.body.length, 2, '前置：表体两行');
  assert.equal(cells.body[0]?.cells.length, 0, '前置：表体第 1 行没有格');
  assert.equal(cells.body[1]?.cells.length, 1, '前置：表体第 2 行 1 格');

  // ⚠️ 这一条是这条用例的**全部意义**：`{row:1,...}` 那一行是空的，
  // 交回它 Caller 那边会 `no-cell` ⇒ 表现成"Tab 没反应"。所以要**跨过去**。
  assert.deepEqual(
    nextCell(cells, { row: 0, column: 0 }),
    { row: 2, column: 0 },
    '往右必须**跳过**那条空行（交回 `{row:1,...}` 就是编出了一格）',
  );
  assert.deepEqual(
    prevCell(cells, { row: 2, column: 0 }),
    { row: 0, column: 0 },
    '往回同理，也要跳过那条空行',
  );
  // 反向：空行自己作为 `ref` 传进来时应当被 `isRealCell` 挡掉（它确实不是真格）。
  assert.equal(nextCell(cells, { row: 1, column: 0 }), null, '空行本身不是真格，不该有"下一格"');
});

// ---------------------------------------------------------------------------
// T9c 第六批：`tableOnLine` —— "起点落在这一行里"的那张**顶层**表
// ---------------------------------------------------------------------------

/**
 * 第 `offset` 位所在那一行的范围。与 CM 的 `Text.lineAt` 同口径
 * （半开、**不含**那个 `\n`）。
 *
 * ⚠️ 这里手算一份是因为本包零 CM。生产那条路走的是 `state.doc.lineAt` ——
 * 由 `apps/desktop` 的 `tableReveal.test.ts` 用真 `EditorState` 覆盖，
 * 所以"两侧行切分同口径"这件事有断言守着，不是靠这两处长得像。
 */
function lineAt(source: string, offset: number): SourceRange {
  const from = source.lastIndexOf('\n', offset - 1) + 1;
  const to = source.indexOf('\n', offset);
  return { from, to: to === -1 ? source.length : to };
}

/** 缩进 `n` 个空格的顶层表。 */
function indented(n: number): string {
  const pad = ' '.repeat(n);
  return `${pad}| a | b |\n${pad}| --- | --- |\n`;
}

test('⚠️ 缩进 1–3 空格的顶层表必须找得到 —— 这是 `tableAt(行首)` 抓不住的那一类', () => {
  for (const n of [1, 2, 3]) {
    const source = indented(n);
    const root = parseMarkdown(source).root;
    const line = lineAt(source, 0);

    // 先把"为什么需要本函数"钉住：行首偏移喂给 `tableAt` 是**交回 `null`** 的。
    // ⚠️ 这条前提哪天变了（有人把 `tableAt` 改成也认缩进），本函数的存在理由
    // 就要重想一遍 —— 所以它必须是一条断言，而不是注释里的一句话。
    assert.equal(
      tableAt(root, line.from),
      null,
      `前提变了：${n} 空格缩进的表，tableAt(行首) 居然命中了 —— 本函数要不要留得重新想`,
    );

    const table = tableOnLine(root, line);
    assert.equal(table?.name, 'Table', `${n} 空格缩进的表没被找到（行首 ${line.from}）`);
    // 反向：找回来的必须是**能读出格**的那张表，光"节点名对"没有牙。
    const cells = table === null ? null : readTableCells(table);
    assert.equal(cells?.header.cells.length, 2, `${n} 空格缩进：找回来的表读不出头 2 格`);
  }
});

test('无缩进：两种查法都命中（本函数只是"更宽容"，不是另一样东西）', () => {
  const source = '| a | b |\n| --- | --- |\n';
  const root = parseMarkdown(source).root;
  const line = lineAt(source, 0);

  assert.notEqual(tableAt(root, line.from), null, '前提：无缩进时 tableAt(行首) 本来就命中');
  assert.deepEqual(
    tableOnLine(root, line),
    tableAt(root, line.from),
    '两条路必须交回**同一个**节点（不然就是两份口径）',
  );
});

test('⚠️ 只收顶层表：引用块 / 列表项里的表一律不命中（与 `tableStarts` 的口径一字不差）', () => {
  for (const source of ['> | a | b |\n> | --- | --- |\n', '- | a | b |\n  | --- | --- |\n']) {
    const root = parseMarkdown(source).root;

    // 前置：表**真的**解析出来了（否则"没命中"只是因为压根没有表，这条用例就是空的）。
    assert.equal(findAllNodes(root, 'Table').length, 1, `前置：${JSON.stringify(source)} 里有表`);
    assert.equal(
      root.children.filter((child) => child.name === 'Table').length,
      0,
      '前置：它不是**顶层**块',
    );

    // 逐行问一遍 —— 一行都不许命中。
    for (let offset = 0; offset < source.length; offset += 1) {
      assert.equal(
        tableOnLine(root, lineAt(source, offset)),
        null,
        `第 ${offset} 位那一行不该命中嵌套表（收了它，"第 i 张表"就错位）`,
      );
    }
  }
});

test('⚠️ 两张顶层表各归各的行：拿第 1 张的行问不到第 2 张', () => {
  const source = '| a |\n| --- |\n| 1 |\n\n一段话。\n\n  | b |\n  | --- |\n  | 2 |\n';
  const root = parseMarkdown(source).root;
  const tables = root.children.filter((child) => child.name === 'Table');
  const first = tables[0];
  const second = tables[1];

  assert.equal(tables.length, 2, '前置：两张顶层表（第 2 张还带 2 空格缩进）');
  assert.ok(first !== undefined && second !== undefined, '前置：两张都在');
  if (first === undefined || second === undefined) {
    return;
  }

  assert.deepEqual(tableOnLine(root, lineAt(source, first.from)), first, '第 1 张那一行归第 1 张');
  assert.deepEqual(tableOnLine(root, lineAt(source, second.from)), second, '第 2 张那一行归第 2 张');

  // 反向：中间那段话那一行谁都不命中（不许"往上/往下凑一张"）。
  assert.equal(tableOnLine(root, lineAt(source, source.indexOf('一段话'))), null);
});

test('表外的行 / 空行 / 整篇没有表：一律 `null`', () => {
  const withTable = parseMarkdown('| a |\n| --- |\n| 1 |\n\n尾巴。\n');
  const root = withTable.root;

  assert.equal(tableOnLine(root, lineAt(withTable.source, withTable.source.indexOf('尾巴'))), null);
  // 空行：`from === to`。⚠️ 这一条不需要生产代码里另写守卫（空区间本来就恒假），
  // 但它值得被钉住 —— 哪天有人把判据写成 `from <= line.to`，这里先红。
  assert.equal(tableOnLine(root, { from: 0, to: 0 }), null);

  const noTable = parseMarkdown('# 标题\n\n一段话。\n');
  assert.equal(tableOnLine(noTable.root, lineAt(noTable.source, 0)), null, '整篇没有表时不许凭空命中');
});

test('⚠️ 行范围的**两个端点**都是半开的：`to` 那一位不算、`from` 那一位算', () => {
  const source = indented(2);
  const root = parseMarkdown(source).root;
  const table = tableOnLine(root, lineAt(source, 0));

  assert.notEqual(table, null, '前置：先得找到它');
  if (table === null) {
    return;
  }

  // 上界：行的 `to` 正好等于表的起点 ⇒ **不**命中（半开）。
  assert.equal(
    tableOnLine(root, { from: table.from - 1, to: table.from }),
    null,
    '`to` 是开区间端点 —— 写成 `<=` 就会把"表的起点正好落在行尾之后"也算进来',
  );
  // 下界：行的 `from` 正好等于表的起点 ⇒ 命中（闭）。
  assert.deepEqual(
    tableOnLine(root, { from: table.from, to: table.from + 1 }),
    table,
    '`from` 是闭端点 —— 写成 `>` 就会漏掉"表正好从行首开始"这一大类',
  );
  // 反向：整行都在表起点**之前** ⇒ 不命中。
  assert.equal(tableOnLine(root, { from: 0, to: table.from }), null, '整行在表之前，不该命中');
});
