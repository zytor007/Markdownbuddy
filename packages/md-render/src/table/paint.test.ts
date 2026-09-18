/**
 * `table/paint.ts` 的契约测试 —— 表格的**界面层**（第七条 DOM 边界）。
 *
 * ## 为什么这一层要单独测
 *
 * `table/columns.ts` 那一批断言证明的是"这一列**该**右对齐"；而用户看到的不是
 * 那个判断，是**写在哪个元素上**。中间这一段照样存在与 `mount.test.ts` 同款的
 * 盲区：属性写到 `td` 却漏了 `th`（表头左、数据右）、写到第一行却漏了第二行、
 * 排序之后模型换了而 DOM 没换。这三件事**都不会报错**。
 *
 * ## 没有 jsdom，用录制式替身（夹具在 `../fake-dom.ts`）
 *
 * 用替身还多赚一条：它的 `log` 是调用流水，于是"顺序没变时一个节点都不搬"
 * 这种**否定式**断言写得出来（真 DOM 里要验它得数 MutationObserver 的记录）。
 *
 * ## 一条已知盲区（写出来，别当成已覆盖）
 *
 * 表头按钮要把表头原有的内容搬进按钮里，用的是 `firstChild`（真 DOM 的
 * `children` **不含文本节点**，用它会丢掉 `| 数量 |` 这种整格就是文字的标题）。
 * 而替身的 `children` 里**含**文本节点 —— 于是在替身上，那个写法也能通过。
 * 也就是说**这条错法在这个套件里杀不掉**，它属于"替身与真机的分歧"，
 * 由真机验收兜着（`docs/04` §2.3）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Block } from '../block.ts';
import { createFakeDom, type FakeDom, type FakeElement, type FakeNode } from '../fake-dom.ts';
import { createNode } from '../mount.ts';
import { element, text, type ElementNode } from '../node.ts';
import { renderDocument } from '../render.ts';
import { ALIGN_ATTR, readTable, type TableModel } from './model.ts';
import {
  ARIA_SORT_ATTR,
  buildTableChrome,
  COLUMN_ATTR,
  paintTable,
  readSkeleton,
  ROW_ATTR,
  SORT_ASCENDING,
  SORT_DESCENDING,
  SORT_NONE,
  TABLE_LABEL_ATTR,
  TABLE_SORT_ATTR,
  type TableChromeHandle,
  type TableChromeHooks,
  type TableSkeleton,
} from './paint.ts';
import { sortRows } from './sort.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 夹具里的前置断言：失败了直接抛，免得后面的断言在 `undefined` 上空转。 */
function required<T>(value: T | null | undefined, why: string): T {
  if (value === null || value === undefined) {
    throw new Error(`前置自检失败：${why}`);
  }
  return value;
}

const isElementNode = (node: FakeNode): node is FakeElement => node.kind === 'element';

/**
 * 替身元素 → 这一层要的 `Element`。
 *
 * 是**形式**转换，不是"绕过检查"：替身实现的就是这一层用到的那几个 DOM 成员，
 * 断言里的 `attrs` / `children` 恰好是替身多出来的观察面。与 `blocks.test.ts` /
 * `code/chrome.test.ts` 里同名帮手同一个写法。
 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

/**
 * 三个入口的替身包装：夹具给的是 `FakeElement`，而这一层的入口吃 `Element`。
 *
 * 包一层而不是在每个调用点写 `asElement(...)`：断言用的是替身**多出来的**观察面
 * （`attrs` / `children` / `log`），而入口要的是标准类型 —— 两个视角始终指向
 * 同一个对象，把转换收在这里就不会出现"某处漏了转换被 TS 挡下"的噪声。
 */
const skeletonOf = (table: FakeElement): TableSkeleton => readSkeleton(asElement(table));

/**
 * 直接调 `paintTable`（**内容**那一半：行序 / 对齐 / 列标签）。
 *
 * 没有"排序状态"这一路参数 —— `aria-sort` 的判据在装具那一层手里（见下面
 * "aria-sort"那两条用例，它们走 `chrome.apply`，也就是生产路径）。
 */
const paint = (table: FakeElement, model: TableModel): void =>
  paintTable(skeletonOf(table), model);

const chromeOf = (table: FakeElement, hooks?: TableChromeHooks): TableChromeHandle =>
  buildTableChrome(asElement(table), hooks);

/** 某个替身元素的直接子元素里，标签一致的那些。 */
function kids(el: FakeElement, tag: string): FakeElement[] {
  return el.children.filter(isElementNode).filter((child) => child.tag === tag);
}

/** 一行里的格子（`th` / `td`），按文档顺序 —— 与 `paint.ts` 的口径一致。 */
function cells(row: FakeElement): FakeElement[] {
  return row.children
    .filter(isElementNode)
    .filter((child) => child.tag === 'td' || child.tag === 'th');
}

/** 一个节点（含子树）的全部文字。用来断言"表头文字没被搬丢"。 */
function textOf(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map(textOf).join('');
}

/** 表头行的格子。 */
function headerCellsOf(table: FakeElement): FakeElement[] {
  const head = required(kids(table, 'thead')[0], '表头（thead）');
  return cells(required(kids(head, 'tr')[0], '表头行'));
}

/** 表体每一行的文字（格子之间用 `|` 连），按**此刻的**文档顺序。 */
function bodyTexts(table: FakeElement): string[] {
  return kids(table, 'tbody').flatMap((tbody) =>
    kids(tbody, 'tr').map((row) => cells(row).map(textOf).join('|')),
  );
}

interface Fixture {
  readonly fake: FakeDom;
  readonly table: FakeElement;
  readonly model: TableModel;
}

/** 渲染一段 Markdown，取第一块（一张表），建出替身 DOM 与模型。 */
function tableOf(markdown: string): Fixture {
  const fake = createFakeDom();
  const node = required(
    renderDocument(markdown).nodes[0],
    `这段 Markdown 应当渲染出第一块：${markdown}`,
  );
  const block: Block = { id: 'b0', index: 0, node };
  const table = createNode(node, fake.document) as unknown as FakeElement;
  assert.equal(table.tag, 'table', '前置自检：第一块应当是一张表');

  const model = required(readTable(block), '前置自检：第一块应当读得出表格模型');
  // 建树的记录不算数：下面那些否定式断言看的是**这一层**做了什么。
  fake.log.length = 0;
  return { fake, table, model };
}

/** 手造的树（GFM 保证矩形，参差表与松散行只能这样造）。 */
function handMade(children: readonly ElementNode[]): Fixture {
  const fake = createFakeDom();
  const tree = element('table', {}, children);
  const table = createNode(tree, fake.document) as unknown as FakeElement;
  const model = required(
    readTable({ id: 'b0', index: 0, node: tree }),
    '前置自检：手造的树应当读得出表格模型',
  );
  fake.log.length = 0;
  return { fake, table, model };
}

const SAMPLE = ['| 名称 | 数量 |', '| --- | --- |', '| 甲 | 1 |', '| 乙 | 20 |'].join('\n');

// ---------------------------------------------------------------------------
// 整列对齐（含表头）
// ---------------------------------------------------------------------------

test('整列对齐写在表头与**全部**数据格上', () => {
  const { table, model } = tableOf(SAMPLE);
  paint(table, model);

  const headerCells = headerCellsOf(table);
  const rows = kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr');

  // 名字列是文本列 → 左对齐；数量列是数字列 → 右对齐。
  // ⚠️ 表头那一格**也要**是 right：漏掉它就是"表头左、数据右"的错位观感 ——
  // 那正是 T3a 抓出的那个 bug 在界面上的样子（换了个成因）。
  assert.equal(headerCells[0]?.attrs[ALIGN_ATTR], 'left', '文本列的表头');
  assert.equal(headerCells[1]?.attrs[ALIGN_ATTR], 'right', '数字列的表头 —— 漏了就是错位观感');

  // 反向断言：两列的值必须不同。把"整张表都写 right"的实现在这里打红。
  assert.notEqual(headerCells[0]?.attrs[ALIGN_ATTR], headerCells[1]?.attrs[ALIGN_ATTR]);

  assert.equal(rows.length, 2, '前置自检：样例有两行数据');
  for (const row of rows) {
    const line = cells(row);
    assert.equal(line[0]?.attrs[ALIGN_ATTR], 'left', '文本列的数据格');
    assert.equal(line[1]?.attrs[ALIGN_ATTR], 'right', '数字列的数据格');
  }
});

test('数字列判定只看表体 —— 把表头算进去这一列就会变成左对齐', () => {
  // T3a 那个真 bug 的界面侧复现：表头是**标签**（`数量` 是文本），一旦参与列
  // 类型判定，整列都会判成文本列，数字右对齐**永不生效**。判据由
  // `columnAlignments()` 负责，这里钉的是"它确实被用上了"。
  const numeric = tableOf(SAMPLE);
  paint(numeric.table, numeric.model);
  assert.equal(headerCellsOf(numeric.table)[1]?.attrs[ALIGN_ATTR], 'right');

  // 反向：同一列的值换成文本之后必须变回 left —— 否则上面那条可能只是硬编码。
  const textual = tableOf(['| 名称 | 数量 |', '| --- | --- |', '| 甲 | 很多 |'].join('\n'));
  paint(textual.table, textual.model);
  assert.equal(headerCellsOf(textual.table)[1]?.attrs[ALIGN_ATTR], 'left');
});

test('显式对齐压过数字列的缺省', () => {
  const explicitLeft = tableOf(['| 数量 |', '| :--- |', '| 1 |'].join('\n'));
  paint(explicitLeft.table, explicitLeft.model);
  assert.equal(
    headerCellsOf(explicitLeft.table)[0]?.attrs[ALIGN_ATTR],
    'left',
    '作者写了 :--- 就是指令',
  );

  // 反向：去掉 `:---` 之后同一列必须是 right —— 否则上面那条可能只是"永远 left"。
  const implicitRight = tableOf(['| 数量 |', '| --- |', '| 1 |'].join('\n'));
  paint(implicitRight.table, implicitRight.model);
  assert.equal(headerCellsOf(implicitRight.table)[0]?.attrs[ALIGN_ATTR], 'right');
});

test('参差表：短行只写它有的那几格，不越界也不抛', () => {
  // 手造的树（GFM 保证矩形，所以真实渲染走不到这里）。参差表要有个定义，
  // 否则越界访问的行为是随机的 —— `model.ts` 那边也是这么处理的。
  const { table, model } = handMade([
    element('thead', {}, [
      element('tr', {}, [element('th', {}, [text('甲')]), element('th', {}, [text('乙')])]),
    ]),
    element('tbody', {}, [
      element('tr', {}, [element('td', {}, [text('1')]), element('td', {}, [text('2')])]),
      element('tr', {}, [element('td', {}, [text('3')])]),
    ]),
  ]);
  assert.equal(model.columnCount, 2, '前置自检：列数取最宽的那一行');

  paint(table, model);

  const rows = kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr');
  const short = cells(required(rows[1], '第二行'));
  assert.equal(short.length, 1, '前置自检：第二行只有一格');
  assert.equal(short[0]?.attrs[TABLE_LABEL_ATTR], '甲', '短行拿到的标签是它那一列的');
});

test('没有表头的表（只有一个 tbody）也照常写数据格', () => {
  const { table, model } = handMade([
    element('tbody', {}, [
      element('tr', {}, [element('td', {}, [text('1')])]),
      element('tr', {}, [element('td', {}, [text('2')])]),
    ]),
  ]);
  assert.equal(model.header, null, '前置自检：这张表没有表头');

  paint(table, model);

  for (const row of kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr')) {
    const cell = cells(row)[0];
    assert.equal(cell?.attrs[ALIGN_ATTR], 'right', '两个都是数字 → 整列右对齐');
    // 没表头就没有标签可写 —— 属性缺席（而不是空字符串）。
    assert.equal(cell?.attrs[TABLE_LABEL_ATTR], undefined);
  }
});

// ---------------------------------------------------------------------------
// 列标签（窄屏卡片降级的素材）
// ---------------------------------------------------------------------------

test('列标签写在数据格上、等于表头文字；表头自己不带它', () => {
  const { table, model } = tableOf(SAMPLE);
  paint(table, model);

  assert.equal(
    headerCellsOf(table)[0]?.attrs[TABLE_LABEL_ATTR],
    undefined,
    '表头不该给自己写标签',
  );

  for (const row of kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr')) {
    const line = cells(row);
    assert.equal(line[0]?.attrs[TABLE_LABEL_ATTR], '名称');
    assert.equal(line[1]?.attrs[TABLE_LABEL_ATTR], '数量');
  }
});

test('表头那一格是空的时候，那一列不写标签属性', () => {
  // 空标签会让窄屏卡片的 `content: attr(…)` 生成一个空行 + 边距。
  // 属性缺席 = 这一列没标签可显示，与代码块"没语言就没有标签元素"同一条立场。
  const { table, model } = tableOf(['| 名称 |  |', '| --- | --- |', '| 甲 | 1 |'].join('\n'));
  paint(table, model);

  const line = cells(required(kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr')[0], '第一行'));
  assert.equal(line[0]?.attrs[TABLE_LABEL_ATTR], '名称');
  assert.equal(line[1]?.attrs[TABLE_LABEL_ATTR], undefined, '表头是空的 → 不写');
});

// ---------------------------------------------------------------------------
// aria-sort
// ---------------------------------------------------------------------------

test('有按钮时每个表头都有 aria-sort，且只有被排的那一列不是 none', () => {
  const { table, model } = tableOf(SAMPLE);
  const handle = chromeOf(table, { onSort: () => undefined });

  handle.apply(model, null);
  assert.deepEqual(
    headerCellsOf(table).map((cell) => cell.attrs[ARIA_SORT_ATTR]),
    [SORT_NONE, SORT_NONE],
  );

  handle.apply(sortRows(model, { column: 1, direction: 'asc' }), {
    column: 1,
    direction: 'asc',
  });
  assert.deepEqual(
    headerCellsOf(table).map((cell) => cell.attrs[ARIA_SORT_ATTR]),
    [SORT_NONE, SORT_ASCENDING],
  );

  handle.apply(sortRows(model, { column: 0, direction: 'desc' }), {
    column: 0,
    direction: 'desc',
  });
  assert.deepEqual(
    headerCellsOf(table).map((cell) => cell.attrs[ARIA_SORT_ATTR]),
    [SORT_DESCENDING, SORT_NONE],
    '换一列之后原来那一列必须回到 none',
  );
});

test('没建按钮就一个 aria-sort 都不写（属性缺席 = 这张表没有排序这回事）', () => {
  const { table, model } = tableOf(SAMPLE);

  // ⚠️ 这条走 `chrome.apply`（生产路径）**而不是** `paintTable`：写 `aria-sort`
  // 的判据在装具那一层手里（有没有注入 `onSort`），拿 `paintTable` 验它只会得到
  // 一个恒真的断言 —— "内容那一半根本不碰这个属性"。
  chromeOf(table).apply(model, null);

  for (const cell of headerCellsOf(table)) {
    assert.equal(cell.attrs[ARIA_SORT_ATTR], undefined);
  }
});

// ---------------------------------------------------------------------------
// 行序
// ---------------------------------------------------------------------------

test('排序后 tbody 的行按模型排好，且每行的格子跟着走', () => {
  const { table, model } = tableOf(SAMPLE);
  const skeleton = skeletonOf(table);
  assert.deepEqual(bodyTexts(table), ['甲|1', '乙|20'], '前置自检：初始是文档顺序');

  // 按**数值**排（1 < 20），不是按字符串（'20' < '1' —— 那会得到 乙, 甲）。
  // 而且升序的目标顺序恰好等于文档顺序 —— 这一下该被早退接住，一个节点都不搬。
  paintTable(skeleton, sortRows(model, { column: 1, direction: 'asc' }));
  assert.deepEqual(bodyTexts(table), ['甲|1', '乙|20']);

  paintTable(skeleton, sortRows(model, { column: 1, direction: 'desc' }));
  assert.deepEqual(bodyTexts(table), ['乙|20', '甲|1'], '每一行的格子要跟着行一起走');
});

test('三态循环走完之后回到文档顺序（第二次重排也要对）', () => {
  // ⚠️ 这条守的是一个**只在第二次排序时才出现**的缺陷：行序靠 `TableRow.index`
  // （原始行号）映射回 DOM，而"第 j 行"只相对于**文档顺序**才有意义。若每次
  // 重画都重新按当前 DOM 顺序读一遍行，第一次排序之后映射就错了 ——
  // 而屏幕上只是"顺序有点怪"，不报错。所以下面按 asc → desc → 解除 连走三遍。
  const { table, model } = tableOf(['| n |', '| --- |', '| 3 |', '| 1 |', '| 2 |'].join('\n'));
  const skeleton = skeletonOf(table);
  assert.deepEqual(bodyTexts(table), ['3', '1', '2'], '前置自检：文档顺序');

  paintTable(skeleton, sortRows(model, { column: 0, direction: 'asc' }));
  assert.deepEqual(bodyTexts(table), ['1', '2', '3']);

  paintTable(skeleton, sortRows(model, { column: 0, direction: 'desc' }));
  assert.deepEqual(bodyTexts(table), ['3', '2', '1']);

  // ⚠️ 最后这一跳的目标顺序 = 文档顺序 = 骨架快照。早退若拿快照比就会在这里
  // 判成"没变"而跳过，行留在 ['3','2','1'] 上 —— 不报错，只是顺序怪。
  paintTable(skeleton, model);
  assert.deepEqual(bodyTexts(table), ['3', '1', '2'], '解除排序要回到文档顺序');
});

test('顺序没变时一个节点都不搬', () => {
  const { fake, table, model } = tableOf(SAMPLE);

  paint(table, model);

  // 注意不能断言"整个 log 为空"：写属性也会记 log（那是应该发生的）。
  // 这条问的是**有没有搬节点** —— 搬一次就是一次布局失效。
  const moved = fake.log.filter(
    (line) => line.startsWith('append') || line.startsWith('insertBefore') || line.startsWith('remove '),
  );
  assert.deepEqual(moved, [], '顺序没变时不该搬任何节点');
});

test('松散行（没有 thead / tbody）也按同样规则重排，且表头留在第一行', () => {
  const { table, model } = handMade([
    element('tr', {}, [element('th', {}, [text('n')])]),
    element('tr', {}, [element('td', {}, [text('3')])]),
    element('tr', {}, [element('td', {}, [text('1')])]),
  ]);
  assert.equal(model.body.length, 2, '前置自检：表体两行');

  paint(table, sortRows(model, { column: 0, direction: 'asc' }));

  const rows = kids(table, 'tr');
  assert.equal(textOf(required(rows[0], '第一行')), 'n', '表头必须还在第一行');
  assert.deepEqual(
    rows.slice(1).map(textOf),
    ['1', '3'],
  );
});

test('模型里有、骨架里没有的行号 → 抛（两处判据分叉不许静默）', () => {
  const { table, model } = tableOf(SAMPLE);
  const broken: TableModel = { ...model, body: [...model.body, { index: 99, cells: [] }] };

  assert.throws(() => paint(table, broken), /判据分叉/);
});

// ---------------------------------------------------------------------------
// 表头按钮（装具）
// ---------------------------------------------------------------------------

test('没注入 onSort 就不建按钮', () => {
  const { table } = tableOf(SAMPLE);
  chromeOf(table);

  for (const cell of headerCellsOf(table)) {
    assert.deepEqual(kids(cell, 'button'), [], '不建控件才是"这台机器上没这个能力"的诚实形态');
  }
});

test('每个表头各一个按钮，属性值是列号，且表头文字一个字符都没丢', () => {
  const { table } = tableOf(SAMPLE);
  chromeOf(table, { onSort: () => undefined });

  const headerCells = headerCellsOf(table);
  assert.equal(headerCells.length, 2, '前置自检：两列');

  headerCells.forEach((cell, column) => {
    const buttons = kids(cell, 'button');
    assert.equal(buttons.length, 1, '每格恰好一个按钮');
    const button = required(buttons[0], '按钮');
    assert.equal(button.attrs[TABLE_SORT_ATTR], String(column), '属性值就是列号');
    assert.equal(
      button.attrs['type'],
      'button',
      '真按钮要显式 type，否则在表单里会变成提交键',
    );
    // 内容搬进按钮之后**一个字符都不能少**（`firstChild` 那条注解说的就是它）。
    assert.equal(textOf(button), textOf(cell), `第 ${String(column)} 列的表头文字`);
  });

  // 反向：搬完之后按钮里**确实有东西** —— 否则上面那条会在两个空串之间成立。
  assert.deepEqual(headerCells.map((cell) => textOf(required(kids(cell, 'button')[0], '按钮'))), [
    '名称',
    '数量',
  ]);
});

test('点哪个按钮通知哪一列', () => {
  const { fake, table } = tableOf(SAMPLE);
  const clicked: number[] = [];
  chromeOf(table, { onSort: (column) => clicked.push(column) });

  const headerCells = headerCellsOf(table);
  const second = required(headerCells[1], '第二格');
  fake.click(required(kids(second, 'button')[0], '第二列按钮'));
  const first = required(headerCells[0], '第一格');
  fake.click(required(kids(first, 'button')[0], '第一列按钮'));

  assert.deepEqual(clicked, [1, 0]);
});

test('destroy 摘掉监听：之后再点表头没人响应', () => {
  const { fake, table } = tableOf(SAMPLE);
  const clicked: number[] = [];
  const handle = chromeOf(table, { onSort: (column) => clicked.push(column) });

  const first = required(headerCellsOf(table)[0], '第一格');
  const button = required(kids(first, 'button')[0], '第一列按钮');

  fake.click(button);
  assert.deepEqual(clicked, [0], '前置自检：拆之前点是有人管的');

  fake.log.length = 0;
  handle.destroy();
  assert.ok(
    fake.log.some((line) => line.includes('removeEventListener')),
    'destroy 必须真的摘监听，而不是空实现',
  );

  fake.click(button);
  assert.deepEqual(clicked, [0], '拆之后不该再有人响应');
});

// ---------------------------------------------------------------------------
// 源码坐标（`data-row` / `data-column`，T9c 第五批）
// ---------------------------------------------------------------------------

/** 一个格子的 `[行, 列]`。没写属性交回 `null` —— 好让"漏写"与"写错"分开报。 */
function coord(cell: FakeElement | undefined): readonly [string, string] | null {
  const row = cell?.attrs[ROW_ATTR];
  const column = cell?.attrs[COLUMN_ATTR];
  return row === undefined || column === undefined ? null : [row, column];
}

/** 一行的坐标。 */
function rowCoords(row: FakeElement): readonly (readonly [string, string] | null)[] {
  return cells(row).map(coord);
}

/** 表体每一行的坐标，按**此刻的**文档顺序。 */
function bodyCoords(table: FakeElement): readonly (readonly (readonly [string, string] | null)[])[] {
  return kids(table, 'tbody').flatMap((tbody) => kids(tbody, 'tr').map(rowCoords));
}

test('每个格子都带源码坐标：表头是第 0 行、表体从 1 起、列从 0 起', () => {
  const { table, model } = tableOf(SAMPLE);
  paint(table, model);

  assert.deepEqual(headerCellsOf(table).map(coord), [
    ['0', '0'],
    ['0', '1'],
  ]);

  // 列从 **0** 起、行从 **1** 起（表头占了 0）—— 与 `cellAt` 的口径一字不差。
  assert.deepEqual(bodyCoords(table), [
    [
      ['1', '0'],
      ['1', '1'],
    ],
    [
      ['2', '0'],
      ['2', '1'],
    ],
  ]);

  // 反向断言："把同一个值写死到每一格"的实现在这里打红。6 个格子 = 6 个不同坐标。
  const every = [
    ...headerCellsOf(table).map(coord),
    ...bodyCoords(table).flat(),
  ].map((pair) => pair?.join(','));
  assert.equal(new Set(every).size, 6, '6 个格子应当得到 6 个互不相同的坐标');
});

test('⚠️ 排序之后 `data-row` 不跟着排序变 —— 它是**源码行号**，不是视图位置', () => {
  // 这是本批最容易写错的一条：骨架的 `body[j]` 恒指"原始第 j+1 行"，而 DOM 的
  // 行顺序会被排序改掉。按**此刻 DOM 的顺序**数第几行，就会把源码坐标写成
  // 一个视图量 —— 症状是"在一张排过序的表上点第 2 行，光标跳到别处"，不报错。
  const { table, model } = tableOf(SAMPLE);
  const handle = chromeOf(table);

  // 走生产路径（`chrome.apply`），不是直接 `paintTable`：坐标与 `aria-sort`
  // 同一处落下，"排序之后忘了重画"这种事要在这里也看得见。
  handle.apply(model, null);
  assert.deepEqual(bodyCoords(table), [
    [
      ['1', '0'],
      ['1', '1'],
    ],
    [
      ['2', '0'],
      ['2', '1'],
    ],
  ], '前置自检：初始是文档顺序');

  handle.apply(sortRows(model, { column: 1, direction: 'desc' }), {
    column: 1,
    direction: 'desc',
  });

  // ⚠️ 前置自检：行**真的**换了位置。不写这一条的话，万一排序没生效，
  // 下面两行断言在**没排序**的 DOM 上也照样绿 —— 那就成了一条恒真的用例。
  assert.deepEqual(bodyTexts(table), ['乙|20', '甲|1'], '前置自检：排序确实把行换位了');

  assert.deepEqual(bodyCoords(table), [
    [
      ['2', '0'],
      ['2', '1'],
    ],
    [
      ['1', '0'],
      ['1', '1'],
    ],
  ], '乙 是源码第 2 行 —— 排到第一个也还是 2');

  handle.destroy();
});

test('参差行：列号是**本行内**的下标，短行不写它没有的格', () => {
  // 用手造的树：GFM 语法保证矩形，参差只能这样造（`tableOf` 走不到）。
  // 形态照 GFM 那一套（`thead` + `tbody`），只是某一行比别的短。
  const { table, model } = handMade([
    element('thead', {}, [
      element('tr', {}, [
        element('th', {}, [text('a')]),
        element('th', {}, [text('b')]),
        element('th', {}, [text('c')]),
      ]),
    ]),
    element('tbody', {}, [
      element('tr', {}, [element('td', {}, [text('1')])]),
      element('tr', {}, [
        element('td', {}, [text('2')]),
        element('td', {}, [text('3')]),
        element('td', {}, [text('4')]),
      ]),
    ]),
  ]);
  assert.equal(model.body.length, 2, '前置自检：表体两行');
  assert.equal(model.columnCount, 3, '前置自检：最宽的那一行有三列');

  paint(table, model);

  const rows = kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr');
  assert.equal(rows.length, 2, '前置自检：DOM 里两行');

  // 短行只有一格 ⇒ 只写一格的坐标。列号**不补**到 3 —— 补了就等于说
  // "源码里这儿还有两格"，而那两格在源码里真的不存在。
  assert.deepEqual(rowCoords(required(rows[0], '第一行')), [['1', '0']]);
  assert.deepEqual(rowCoords(required(rows[1], '第二行')), [
    ['2', '0'],
    ['2', '1'],
    ['2', '2'],
  ]);
});

test('空格子也有坐标 —— 点一个空格子同样要能定位到它的源码区间', () => {
  // ⚠️ 与 `md-editor` 那边一条已知事实对得上：lezer 对空单元格**不发节点**，
  // 区间由相邻竖线推。两侧因此必须"格数一致、坐标一致" —— 阅读态少写一格，
  // 那一格的点击就永远没有落点。
  const { table, model } = tableOf(['| a |  | c |', '| --- | --- | --- |', '| 1 | 2 | 3 |'].join('\n'));
  paint(table, model);

  const rows = kids(required(kids(table, 'tbody')[0], '表体（tbody）'), 'tr');
  assert.deepEqual(rowCoords(required(rows[0], '数据行')), [
    ['1', '0'],
    ['1', '1'],
    ['1', '2'],
  ]);
});

test('松散行（没有 thead / tbody）也写坐标，且第一行就是第 0 行', () => {
  // 判据与 `readSkeleton` 一致：没有 thead 时**第一个 `tr` 当表头**
  // （`readTable` 也是这么读的）。两侧口径一分叉，症状是"松散表上点的行差一行"。
  const { table, model } = handMade([
    element('tr', {}, [element('th', {}, [text('n')])]),
    element('tr', {}, [element('td', {}, [text('3')])]),
    element('tr', {}, [element('td', {}, [text('1')])]),
  ]);
  assert.equal(model.header?.index, 0, '前置自检：手造的松散表把第一行当表头');

  paint(table, model);

  assert.deepEqual(
    kids(table, 'tr').map(rowCoords),
    [
      [['0', '0']],
      [['1', '0']],
      [['2', '0']],
    ],
  );
});

test('重画两次坐标不漂移（写第二遍是幂等的）', () => {
  // 坐标与对齐、列标签同一个节奏：**每次重画都写一遍**。这条钉的是"写第二遍
  // 要把同一个值写回去" —— 若实现里混进了"第几次写"的计数，这里会漂。
  const { table, model } = tableOf(SAMPLE);
  paint(table, model);
  const once = JSON.stringify([headerCellsOf(table).map(coord), bodyCoords(table)]);

  paint(table, model);
  assert.equal(
    JSON.stringify([headerCellsOf(table).map(coord), bodyCoords(table)]),
    once,
    '第二次重画的坐标必须与第一次逐字相同',
  );
});
