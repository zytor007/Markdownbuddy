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
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findAllNodes, findNode, parseMarkdown } from './test-syntax.ts';
import { cellAt, readTableCells, type CellLookup, type CellRef, type TableCells } from './table.ts';
import { type SyntaxNode } from './syntax.ts';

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
