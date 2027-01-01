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
import { ARIA_EXPANDED_ATTR } from '../code/chrome.ts';
import { COPY_DONE, COPY_FAILED, COPY_IDLE, COPY_RESET_MS } from '../copy.ts';
import { createFakeDom, type FakeDom, type FakeElement, type FakeNode } from '../fake-dom.ts';
import { createNode } from '../mount.ts';
import { element, text, type ElementNode } from '../node.ts';
import { renderDocument } from '../render.ts';
import { flush, manualClipboard } from '../test-clipboard.ts';
import {
  installTimerHarness as installTimerHarnessFor,
  type TimerHarness,
} from '../test-timers.ts';
import { TEST_TRANSLATE } from '../test-translate.ts';
import { type Filter } from './filter.ts';
import { ALIGN_ATTR, readTable, type TableModel } from './model.ts';
// ⚠️ `MENU_KEYS` 的**取值**在 `menu.test.ts` 里逐字钉着 —— 这一层只按字面量断言
// 渲染出来的键（渲染与"键叫什么"是两件事，各测各的）。
import { DEFAULT_COMPARE_OP } from './menu.ts';
import {
  ARIA_SORT_ATTR,
  buildTableChrome,
  COLUMN_ATTR,
  HIDDEN_ATTR,
  MENU_GROUP_ROLE,
  paintTable,
  readSkeleton,
  ROLE_ATTR,
  ROW_ATTR,
  SORT_ASCENDING,
  SORT_DESCENDING,
  SORT_NONE,
  TABLE_CHART_ATTR,
  TABLE_COPY_ATTR,
  TABLE_COPY_FORMAT_ATTR,
  TABLE_COPY_GROUP_ATTR,
  TABLE_FILTER_ATTR,
  TABLE_LABEL_ATTR,
  TABLE_MENU_ATTR,
  TABLE_MENU_COLUMN_ATTR,
  TABLE_MENU_ID_PREFIX,
  TABLE_MENU_TOGGLE_ATTR,
  TABLE_OP_ATTR,
  TABLE_SORT_ATTR,
  TABLE_SUMMARY_ATTR,
  TABLE_TOOLBAR_ATTR,
  TABLE_VALUE_ATTR,
  TABLE_VISIBLE_ATTR,
  ARIA_CONTROLS_ATTR,
  ARIA_LABEL_ATTR,
  type TableChromeHandle,
  type TableChromeHooks,
  type TableSkeleton,
} from './paint.ts';
import { serializeTable } from './serialize.ts';
import { sortRows, type SortState } from './sort.ts';
import { EMPTY_VIEW, type TableView } from './view.ts';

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
 * "全列可见"的列号映射 —— 直接调 `paintTable` 的用例用它。
 *
 * 生产路径上这个值由 `applyView()` 交回（`projectTable` 在没藏列时给的就是
 * 恒等映射），这里手写一份是**测试侧**的独立真源：从 `model.columnCount` 推出来，
 * 而不是调被测代码去拿它。
 */
const allColumns = (model: TableModel): readonly number[] =>
  Array.from({ length: model.columnCount }, (_, at) => at);

/**
 * 造一个"只排了序"的视图。
 *
 * 手写而不是复用 `withSort(EMPTY_VIEW, …)`：那是被测代码，拿它造夹具会让
 * "视图怎么拼出来"这件事在断言里**循环论证**（工作约定 9 的同一立场）。
 */
function viewOf(sort: SortState): TableView {
  return { sort, filters: [], visibility: [] };
}

/**
 * 直接调 `paintTable`（**内容**那一半：列投影 / 行序与行集合 / 对齐 / 列标签 /
 * 源码坐标）。
 *
 * 没有"视图"这一路参数 —— `aria-sort` 与交互条的判据在装具那一层手里（见下面
 * "aria-sort"那几条用例，它们走 `chrome.apply`，也就是生产路径）。
 */
const paint = (table: FakeElement, model: TableModel): void => {
  paintTable(skeletonOf(table), model, allColumns(model));
};

const chromeOf = (
  table: FakeElement,
  model: TableModel,
  hooks?: TableChromeHooks,
): TableChromeHandle => buildTableChrome(asElement(table), model, { translate: TEST_TRANSLATE, ...hooks });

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
  const block: Block = { id: 'b0', index: 0, node, range: null };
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
    readTable({ id: 'b0', index: 0, node: tree, range: null }),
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
  const handle = chromeOf(table, model, { onSort: () => undefined });

  handle.apply(model, EMPTY_VIEW);
  assert.deepEqual(
    headerCellsOf(table).map((cell) => cell.attrs[ARIA_SORT_ATTR]),
    [SORT_NONE, SORT_NONE],
  );

  handle.apply(model, viewOf({ column: 1, direction: 'asc' }));
  assert.deepEqual(
    headerCellsOf(table).map((cell) => cell.attrs[ARIA_SORT_ATTR]),
    [SORT_NONE, SORT_ASCENDING],
  );

  handle.apply(model, viewOf({ column: 0, direction: 'desc' }));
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
  chromeOf(table, model).apply(model, EMPTY_VIEW);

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
  paintTable(skeleton, sortRows(model, { column: 1, direction: 'asc' }), allColumns(model));
  assert.deepEqual(bodyTexts(table), ['甲|1', '乙|20']);

  paintTable(skeleton, sortRows(model, { column: 1, direction: 'desc' }), allColumns(model));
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

  paintTable(skeleton, sortRows(model, { column: 0, direction: 'asc' }), allColumns(model));
  assert.deepEqual(bodyTexts(table), ['1', '2', '3']);

  paintTable(skeleton, sortRows(model, { column: 0, direction: 'desc' }), allColumns(model));
  assert.deepEqual(bodyTexts(table), ['3', '2', '1']);

  // ⚠️ 最后这一跳的目标顺序 = 文档顺序 = 骨架快照。早退若拿快照比就会在这里
  // 判成"没变"而跳过，行留在 ['3','2','1'] 上 —— 不报错，只是顺序怪。
  paintTable(skeleton, model, allColumns(model));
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
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model);

  for (const cell of headerCellsOf(table)) {
    assert.deepEqual(kids(cell, 'button'), [], '不建控件才是"这台机器上没这个能力"的诚实形态');
  }
});

test('每个表头各一个按钮，属性值是列号，且表头文字一个字符都没丢', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onSort: () => undefined });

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
  const { fake, table, model } = tableOf(SAMPLE);
  const clicked: number[] = [];
  chromeOf(table, model, { onSort: (column) => clicked.push(column) });

  const headerCells = headerCellsOf(table);
  const second = required(headerCells[1], '第二格');
  fake.click(required(kids(second, 'button')[0], '第二列按钮'));
  const first = required(headerCells[0], '第一格');
  fake.click(required(kids(first, 'button')[0], '第一列按钮'));

  assert.deepEqual(clicked, [1, 0]);
});

test('destroy 摘掉监听：之后再点表头没人响应', () => {
  const { fake, table, model } = tableOf(SAMPLE);
  const clicked: number[] = [];
  const handle = chromeOf(table, model, { onSort: (column) => clicked.push(column) });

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
  const handle = chromeOf(table, model);

  // 走生产路径（`chrome.apply`），不是直接 `paintTable`：坐标与 `aria-sort`
  // 同一处落下，"排序之后忘了重画"这种事要在这里也看得见。
  handle.apply(model, EMPTY_VIEW);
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

  handle.apply(model, viewOf({ column: 1, direction: 'desc' }));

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

// ---------------------------------------------------------------------------
// 交互条（T10b：筛选 + 列显隐）
//
// 这一节守的是 T10b 加的那条**界面通路**：用户点/打 → 转成视图 → `applyView` →
// 画回 DOM。三段里任何一段接错都**不报错**：
//
// * 控件建错了列（"点第三列的输入框筛了第二列"）→ 筛出来的行不对；
// * 视图画不回控件（复选框不跟手）→ 屏幕上说"藏了"，表格里那一列还在；
// * 投影没落到 DOM（`display: none` 那种省事写法）→ `data-column` 与视觉位置
//   分叉，点一格定位到旁边那一列。
//
// ⚠️ 一条**已知盲区**（与文件头那条同源，写出来别当成已覆盖）：替身的
// `children` **含文本节点**，所以"用 `children` 遍历"在这套用例里也能通过。
// 本节刻意统一走 `childNodes` / `firstChild`，与生产代码同一口径。
// ---------------------------------------------------------------------------

/** 三列（名 / 量 / 备注）四行。量是数字列，另两列是文本列。 */
const THREE = [
  '| 名 | 量 | 备注 |',
  '| :--- | ---: | :--- |',
  '| 苹果 | 10 | 脆 |',
  '| 梨 | 100 | 甜 |',
  '| 桃 | 9 | 软 |',
  '| 橙 | 50 | 酸 |',
].join('\n');

/** 拼一份视图 —— 只写要改的那几个字段，其余取"什么都不做"。 */
function viewWith(partial: {
  readonly sort?: SortState | null;
  readonly filters?: readonly Filter[];
  readonly visibility?: readonly boolean[];
}): TableView {
  return {
    sort: partial.sort ?? null,
    filters: partial.filters ?? [],
    visibility: partial.visibility ?? [],
  };
}

/**
 * 子树里的全部**元素**，按文档顺序。
 *
 * 走 `childNodes`（而不是 `children`）：后者在真 DOM 上只含元素，在替身上含文本
 * 节点 —— 用它写遍历，两边拿到的不是同一件事（见文件头那条盲区）。
 */
function descendants(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (node: FakeNode): void => {
    if (node.kind !== 'element') {
      return;
    }
    out.push(node);
    for (const child of node.childNodes) {
      walk(child);
    }
  };
  for (const child of root.childNodes) {
    walk(child);
  }
  return out;
}

/** 子树里带某个属性的元素。判据是"属性存在"，`''` 也算存在（真 DOM 的 `!== null`）。 */
function owning(root: FakeElement, attr: string): FakeElement[] {
  return descendants(root).filter((el) => el.getAttribute(attr) !== null);
}

/** 只取第一个，找不到当场抛 —— 免得后面的断言在一个 `undefined` 上空转。 */
function one(root: FakeElement, attr: string): FakeElement {
  return required(owning(root, attr)[0], `子树里带 ${attr} 的元素`);
}

const toolbarOf = (table: FakeElement): FakeElement => one(table, TABLE_TOOLBAR_ATTR);
const toggleOf = (table: FakeElement): FakeElement => one(table, TABLE_MENU_TOGGLE_ATTR);
const panelOf = (table: FakeElement): FakeElement => one(table, TABLE_MENU_ATTR);
const summaryOf = (table: FakeElement): FakeElement => one(table, TABLE_SUMMARY_ATTR);

/** 菜单里第 `column` 列那一组控件（`data-table-menu-column` 的值是**源码列号**）。 */
function groupOf(table: FakeElement, column: number): FakeElement {
  const value = String(column);
  const found = descendants(table).find((el) => el.getAttribute(TABLE_MENU_COLUMN_ATTR) === value);
  return required(found, `菜单里第 ${value} 列的那一组控件`);
}

/** 菜单里每一组的"源码列号"，按文档顺序。 */
function menuColumnNumbers(table: FakeElement): string[] {
  return owning(table, TABLE_MENU_COLUMN_ATTR).map(
    (el) => el.getAttribute(TABLE_MENU_COLUMN_ATTR) ?? '',
  );
}

// ── 1. 建不建：由回调决定 ───────────────────────────────────────────────

test('两个回调都不注入 ⇒ 整条交互条一个节点都不建', () => {
  // 判据在 `buildTableMenu` 的第一行。不建的话表格照常显示 —— 这正是它需要
  // 断言的原因：屏幕上"没有工具条"与"工具条被建了但没样式"长得一样。
  const { table, model } = tableOf(SAMPLE);
  assert.equal(owning(table, TABLE_TOOLBAR_ATTR).length, 0, '前置：建之前没有交互条');

  chromeOf(table, model, {});

  assert.equal(owning(table, TABLE_TOOLBAR_ATTR).length, 0);
  assert.equal(owning(table, TABLE_MENU_TOGGLE_ATTR).length, 0);
  assert.equal(owning(table, TABLE_MENU_ATTR).length, 0);
  assert.equal(kids(table, 'caption').length, 0, '一个 caption 都不该建');
});

test('只注入列显隐 ⇒ 有复选框、没有筛选输入框', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  assert.equal(owning(table, TABLE_VISIBLE_ATTR).length, 2, '两列各一颗复选框');
  assert.equal(owning(table, TABLE_FILTER_ATTR).length, 0, '没注入 onFilter ⇒ 不出输入框');
  assert.equal(owning(table, TABLE_OP_ATTR).length, 0);
  assert.equal(owning(table, TABLE_VALUE_ATTR).length, 0);
});

test('只注入筛选 ⇒ 有输入框、没有复选框', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onFilter: () => undefined });

  assert.equal(owning(table, TABLE_VISIBLE_ATTR).length, 0, '没注入 onToggleColumn ⇒ 不出复选框');
  // SAMPLE 是 名称（文本）+ 数量（数字）⇒ 一个"包含"框、一组"比较"控件。
  assert.equal(owning(table, TABLE_FILTER_ATTR).length, 1);
  assert.equal(owning(table, TABLE_OP_ATTR).length, 1);
  assert.equal(owning(table, TABLE_VALUE_ATTR).length, 1);
});

test('交互条是表格的**第一个孩子**（`caption` 按规范该在最前）', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  const first = table.childNodes[0];
  assert.ok(first !== undefined && first.kind === 'element', '前置：表格有第一个孩子');
  assert.equal(first.tag, 'caption');
  assert.equal(first.getAttribute(TABLE_TOOLBAR_ATTR), '');
});

test('交互条内部顺序：展开按钮 → 摘要 → 面板', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  assert.deepEqual(
    toolbarOf(table)
      .childNodes.filter((node) => node.kind === 'element')
      .map((node) => (node.kind === 'element' ? node.tag : '')),
    ['button', 'span', 'div'],
  );
});

// ── 2. 控件形状 ─────────────────────────────────────────────────────────

test('菜单按**源码列号**列全部列，藏起来的也在', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onToggleColumn: () => undefined });

  assert.deepEqual(menuColumnNumbers(table), ['0', '1', '2']);

  // ⚠️ 载荷判据：藏掉第 0 列之后菜单项**一个不少**。菜单若按投影结果列，用户
  // 藏掉一列之后就再也没有入口把它放回来（界面上那列不存在，复选框也跟着没了）。
  handle.apply(model, viewWith({ visibility: [false, true, true] }));
  assert.deepEqual(menuColumnNumbers(table), ['0', '1', '2'], '藏列不减少菜单项');
});

test('数字列给"比较"（下拉 + 数值框），文本列给"包含"（一个输入框）', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onFilter: () => undefined });

  // 第 1 列（量）是数字列 ⇒ 有 op 与 value；另两列没有。
  assert.equal(owning(groupOf(table, 1), TABLE_OP_ATTR).length, 1);
  assert.equal(owning(groupOf(table, 1), TABLE_VALUE_ATTR).length, 1);
  assert.equal(owning(groupOf(table, 1), TABLE_FILTER_ATTR).length, 0);

  for (const column of [0, 2]) {
    assert.equal(owning(groupOf(table, column), TABLE_OP_ATTR).length, 0, `第 ${column} 列不该有比较控件`);
    assert.equal(owning(groupOf(table, column), TABLE_VALUE_ATTR).length, 0);
    assert.equal(owning(groupOf(table, column), TABLE_FILTER_ATTR).length, 1);
  }
});

test('比较下拉的初始值是"不小于"，选项数等于六种比较符', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onFilter: () => undefined });

  const op = one(groupOf(table, 1), TABLE_OP_ATTR);
  assert.equal((op as unknown as { value: string }).value, DEFAULT_COMPARE_OP);
  assert.equal(DEFAULT_COMPARE_OP, 'ge', '契约值另写一遍：默认是"不小于"');
  assert.equal(kids(op, 'option').length, 6);
  assert.deepEqual(
    kids(op, 'option').map((option) => option.attrs['value']),
    ['gt', 'ge', 'lt', 'le', 'eq', 'ne'],
  );
});

test('每颗复选框初值都是"勾上"（默认全列可见）', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  for (const column of [0, 1, 2]) {
    const box = one(groupOf(table, column), TABLE_VISIBLE_ATTR);
    assert.equal((box as unknown as { checked: boolean }).checked, true, `第 ${column} 列应当勾着`);
    assert.equal((box as unknown as { disabled: boolean }).disabled, false);
  }
});

test('控件的可见文字里带列名（读屏念得出"这一下改的是哪一列"）', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onToggleColumn: () => undefined, onFilter: () => undefined });

  assert.deepEqual(
    owning(groupOf(table, 0), TABLE_VISIBLE_ATTR).map((box) => textOf(box.parentNode as FakeNode)),
    ['table.menu.visibility[column=名]'],
  );
  assert.equal(
    textOf(one(groupOf(table, 2), TABLE_FILTER_ATTR).parentNode as FakeNode),
    'table.menu.filter[column=备注]',
  );
});

test('展开按钮带 `aria-expanded` 与指向面板的 `aria-controls`', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  const toggle = toggleOf(table);
  const panel = panelOf(table);

  assert.equal(textOf(toggle), 'table.menu.toggle');
  assert.equal(toggle.getAttribute(ARIA_EXPANDED_ATTR), 'false');
  assert.equal(toggle.getAttribute(ARIA_CONTROLS_ATTR), panel.getAttribute('id'));
  assert.ok(
    (panel.getAttribute('id') ?? '').startsWith(TABLE_MENU_ID_PREFIX),
    `面板 id 要以 ${TABLE_MENU_ID_PREFIX} 开头，实得「${panel.getAttribute('id') ?? ''}」`,
  );
});

test('两张表的面板 id **不同**（`aria-controls` 不许指到别人家）', () => {
  const first = tableOf(SAMPLE);
  const second = tableOf(SAMPLE);
  chromeOf(first.table, first.model, { onToggleColumn: () => undefined });
  chromeOf(second.table, second.model, { onToggleColumn: () => undefined });

  assert.notEqual(
    panelOf(first.table).getAttribute('id'),
    panelOf(second.table).getAttribute('id'),
    '面板 id 是模块级计数器发的号，两张表不许撞',
  );
});

test('面板是 `role=group` + 有名字 + 初始 `hidden`', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  const panel = panelOf(table);
  assert.equal(panel.getAttribute(ROLE_ATTR), MENU_GROUP_ROLE);
  assert.equal(MENU_GROUP_ROLE, 'group', '契约值另写一遍');
  assert.equal(panel.getAttribute(ARIA_LABEL_ATTR), 'table.menu.toggle');
  assert.equal(panel.getAttribute(HIDDEN_ATTR), '', '初始是收起的');
});

test('摘要初始是空的、带 `hidden`（什么都没改的表不该顶一行字）', () => {
  const { table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  const summary = summaryOf(table);
  assert.equal(summary.getAttribute(HIDDEN_ATTR), '');
  assert.equal(textOf(summary), '');
});

// ── 3. 交互 → 回调 ──────────────────────────────────────────────────────

test('点展开按钮：面板开合，`aria-expanded` 跟着走', () => {
  const { fake, table, model } = tableOf(SAMPLE);
  chromeOf(table, model, { onToggleColumn: () => undefined });

  const toggle = toggleOf(table);
  const panel = panelOf(table);

  fake.click(toggle);
  assert.equal(panel.getAttribute(HIDDEN_ATTR), null, '展开后摘掉 hidden');
  assert.equal(toggle.getAttribute(ARIA_EXPANDED_ATTR), 'true');

  fake.click(toggle);
  assert.equal(panel.getAttribute(HIDDEN_ATTR), '', '再点一次收起');
  assert.equal(toggle.getAttribute(ARIA_EXPANDED_ATTR), 'false');
});

test('文本筛选框打字 ⇒ 交一条"包含"条件', () => {
  const { fake, table, model } = tableOf(THREE);
  const calls: (readonly [number, Filter | null])[] = [];
  chromeOf(table, model, { onFilter: (column, filter) => calls.push([column, filter]) });

  fake.input(one(groupOf(table, 2), TABLE_FILTER_ATTR), '酸');

  assert.deepEqual(calls, [[2, { kind: 'contains', column: 2, query: '酸' }]]);
});

test('清空筛选框 ⇒ 交 `null`（这一列不筛，不是一条恒真的条件）', () => {
  const { fake, table, model } = tableOf(THREE);
  const calls: (readonly [number, Filter | null])[] = [];
  chromeOf(table, model, { onFilter: (column, filter) => calls.push([column, filter]) });

  const query = one(groupOf(table, 0), TABLE_FILTER_ATTR);
  fake.input(query, '苹果');
  fake.input(query, '');

  assert.deepEqual(calls, [
    [0, { kind: 'contains', column: 0, query: '苹果' }],
    [0, null],
  ]);
});

test('数字列输数值 ⇒ 交一条"比较"条件', () => {
  const { fake, table, model } = tableOf(THREE);
  const calls: (readonly [number, Filter | null])[] = [];
  chromeOf(table, model, { onFilter: (column, filter) => calls.push([column, filter]) });

  fake.input(one(groupOf(table, 1), TABLE_VALUE_ATTR), '50');

  assert.deepEqual(calls, [[1, { kind: 'compare', column: 1, op: 'ge', value: 50 }]]);
});

test('⚠️ 改比较符之后再输数值，用的是**新**比较符（一对控件只有一份处理函数）', () => {
  // 若实现里给比较符与数值框各写一个处理函数（或把 op 写死成默认值），症状是
  // "换了比较符但筛出来的结果还是按不小于算" —— 屏幕上只是"筛得不太对"。
  const { fake, table, model } = tableOf(THREE);
  const calls: (readonly [number, Filter | null])[] = [];
  chromeOf(table, model, { onFilter: (column, filter) => calls.push([column, filter]) });

  const op = one(groupOf(table, 1), TABLE_OP_ATTR);
  const value = one(groupOf(table, 1), TABLE_VALUE_ATTR);

  fake.choose(op, 'lt');
  fake.input(value, '5');

  assert.deepEqual(calls.at(-1), [1, { kind: 'compare', column: 1, op: 'lt', value: 5 }]);
});

test('数字框里输 `abc` ⇒ 交 `null`（这一条不生效，不是"筛掉全部"）', () => {
  const { fake, table, model } = tableOf(THREE);
  const calls: (readonly [number, Filter | null])[] = [];
  chromeOf(table, model, { onFilter: (column, filter) => calls.push([column, filter]) });

  const value = one(groupOf(table, 1), TABLE_VALUE_ATTR);
  fake.input(value, '5');
  fake.input(value, 'abc');

  assert.equal(calls.at(-1)?.[0], 1);
  assert.equal(calls.at(-1)?.[1], null, '解析不出来的数字交 null');
});

test('勾选框被点 ⇒ 通知它那一列', () => {
  const { fake, table, model } = tableOf(THREE);
  const toggled: number[] = [];
  chromeOf(table, model, { onToggleColumn: (column) => toggled.push(column) });

  fake.toggle(one(groupOf(table, 2), TABLE_VISIBLE_ATTR), false);

  assert.deepEqual(toggled, [2]);
});

test('⚠️ 点哪个控件通知哪一列（不许"永远用第 0 列"）', () => {
  const { fake, table, model } = tableOf(THREE);
  const calls: string[] = [];
  chromeOf(table, model, {
    onToggleColumn: (column) => calls.push(`vis:${String(column)}`),
    onFilter: (column, filter) => calls.push(`filter:${String(column)}:${filter === null ? 'null' : filter.kind}`),
  });

  fake.toggle(one(groupOf(table, 1), TABLE_VISIBLE_ATTR), false);
  fake.input(one(groupOf(table, 2), TABLE_FILTER_ATTR), '酸');
  fake.input(one(groupOf(table, 1), TABLE_VALUE_ATTR), '50');

  assert.deepEqual(calls, ['vis:1', 'filter:2:contains', 'filter:1:compare']);
});

// ── 4. 视图 → 控件 ──────────────────────────────────────────────────────

test('⚠️ 复选框状态**写回**：视图说藏了，勾选框就跟着退掉', () => {
  // 不写回的症状：用户点了"藏起来"而视图**拒绝**（"至少留一列"），复选框却停在
  // 未被勾选的样子 —— 之后再没有任何东西能把它纠正回来（`paintMenu` 是唯一的写者）。
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onToggleColumn: () => undefined });

  handle.apply(model, viewWith({ visibility: [true, false, true] }));

  const checkedOf = (column: number): boolean =>
    (one(groupOf(table, column), TABLE_VISIBLE_ATTR) as unknown as { checked: boolean }).checked;

  assert.equal(checkedOf(0), true);
  assert.equal(checkedOf(1), false, '第 1 列被藏了 ⇒ 勾选框不许还勾着');
  assert.equal(checkedOf(2), true);
});

test('⚠️ 筛选输入框**一个字都不写**（它是草稿，不是视图的镜像）', () => {
  // 写回的症状：用户打"苹果"打到一半（视图里此刻只有一条不生效/旧的条件），
  // 一次重画就把输入框重置 —— 表现为"打第二个字符时第一个字符自己没了"。
  const { fake, table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined });

  const query = one(groupOf(table, 0), TABLE_FILTER_ATTR);
  fake.input(query, '苹');
  fake.input(one(groupOf(table, 1), TABLE_VALUE_ATTR), '1');
  const op = one(groupOf(table, 1), TABLE_OP_ATTR);
  fake.choose(op, 'lt');

  // 视图里放的是**别的**值（模拟宿主把上一次的结果交回来）。
  handle.apply(
    model,
    viewWith({
      filters: [
        { kind: 'contains', column: 0, query: '苹果' },
        { kind: 'compare', column: 1, op: 'ge', value: 99 },
      ],
    }),
  );

  assert.equal((query as unknown as { value: string }).value, '苹', '输入框必须留着用户打的原文');
  assert.equal((op as unknown as { value: string }).value, 'lt', '下拉框也只动用户没碰过的那些');
});

test('只剩一列可见时那颗复选框置灰（视图会拒绝，先说清楚）', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onToggleColumn: () => undefined });

  handle.apply(model, viewWith({ visibility: [true, false, false] }));

  const disabledOf = (column: number): boolean =>
    (one(groupOf(table, column), TABLE_VISIBLE_ATTR) as unknown as { disabled: boolean }).disabled;

  assert.equal(disabledOf(0), true, '唯一的可见列不许再被藏');
  assert.equal(disabledOf(1), false, '已经藏了的那些不必置灰');
  assert.equal(disabledOf(2), false);
});

test('摘要：什么都没改 ⇒ `hidden` + 空文字；筛了 ⇒ 摘掉 `hidden` 并写出行数', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined });

  const summary = summaryOf(table);
  handle.apply(model, EMPTY_VIEW);
  assert.equal(summary.getAttribute(HIDDEN_ATTR), '');
  assert.equal(textOf(summary), '');

  handle.apply(model, viewWith({ filters: [{ kind: 'compare', column: 1, op: 'ge', value: 50 }] }));
  assert.equal(summary.getAttribute(HIDDEN_ATTR), null, '有话说时摘掉 hidden');
  assert.equal(textOf(summary), 'table.summary.filtered[shown=2,total=4]');

  handle.apply(model, EMPTY_VIEW);
  assert.equal(summary.getAttribute(HIDDEN_ATTR), '', '退回什么都没有 ⇒ 重新藏起来');
  assert.equal(textOf(summary), '');
});

test('摘要把"藏了几列"与"排的那列被藏了"一起说清', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined });

  handle.apply(
    model,
    viewWith({ sort: { column: 2, direction: 'asc' }, visibility: [true, true, false] }),
  );

  assert.equal(
    textOf(summaryOf(table)),
    'table.summary.hiddenColumns[count=1] · table.summary.sortedHidden[label=备注]',
  );
});

test('多次重画**不重建**面板（控件的对象身份不变）', () => {
  // 重建的症状：输入框失焦、草稿被清掉 —— 而屏幕上"工具条还在"，看不出重建过。
  const { fake, table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined, onToggleColumn: () => undefined });

  const query = one(groupOf(table, 0), TABLE_FILTER_ATTR);
  const box = one(groupOf(table, 0), TABLE_VISIBLE_ATTR);
  const toggle = toggleOf(table);

  fake.click(toggle);
  handle.apply(model, viewWith({ visibility: [false, true, true] }));
  handle.apply(model, EMPTY_VIEW);

  assert.equal(one(groupOf(table, 0), TABLE_FILTER_ATTR), query, '输入框还是原来那个节点');
  assert.equal(one(groupOf(table, 0), TABLE_VISIBLE_ATTR), box, '复选框还是原来那个节点');
  assert.equal(toggleOf(table), toggle, '展开按钮还是原来那个节点');
});

// ── 5. 视图 → DOM（列投影 / 行集合 / 坐标） ──────────────────────────────

test('⚠️ 藏一列 ⇒ 那一列从 DOM 里**移出去**，剩下的格子写**源码列号**', () => {
  // 用 `display: none` 省事的话，`data-column`（源码列号）与视觉位置分叉 ——
  // 症状是"隐藏一列之后点一格定位到旁边那一列"，而屏幕上什么都看不出来。
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onToggleColumn: () => undefined });

  // 坐标是 `apply` 画的（与对齐、列标签同一个节奏）—— 先画一次再比。
  handle.apply(model, EMPTY_VIEW);
  assert.deepEqual(headerCellsOf(table).map(coord), [
    ['0', '0'],
    ['0', '1'],
    ['0', '2'],
  ]);

  handle.apply(model, viewWith({ visibility: [false, true, true] }));

  // DOM 里第 0 个格子的源码列号是 **1**（不是 0）—— 投影必须带上映射。
  assert.deepEqual(headerCellsOf(table).map(coord), [
    ['0', '1'],
    ['0', '2'],
  ]);
  assert.deepEqual(
    bodyCoords(table).slice(0, 1),
    [[['1', '1'], ['1', '2']]],
    '表体每一行也只剩两格，且列号是源码列号',
  );
});

test('⚠️ 藏起来再放回来 ⇒ 格子还是**原来那个元素**（监听与属性都没丢）', () => {
  // `replaceChildren` 只是把格子搬出/搬回，不重建。重建的话那颗排序按钮是新造的，
  // 而"按钮还在、点了没反应"看起来只像点击没生效。
  const { fake, table, model } = tableOf(SAMPLE);
  const sorts: number[] = [];
  const handle = chromeOf(table, model, { onSort: (column) => sorts.push(column) });

  const before = headerCellsOf(table)[0];
  const button = one(table, TABLE_SORT_ATTR);
  assert.equal(button.getAttribute(TABLE_SORT_ATTR), '0', '前置：第一个按钮是第 0 列的');

  handle.apply(model, viewWith({ visibility: [false, true] }));
  assert.equal(headerCellsOf(table).length, 1, '藏掉第 0 列之后表头只剩一格');

  handle.apply(model, EMPTY_VIEW);
  assert.equal(headerCellsOf(table)[0], before, '放回来的必须是原来那个元素');

  fake.click(button);
  assert.deepEqual(sorts, [0], '监听还在（点一下仍然通知第 0 列）');
});

test('列没变时**一个格子都不搬**（`replaceChildren` 只在真的变了时才调）', () => {
  // 与 `paintRows` 的"顺序没变时一个节点都不搬"同一条纪律：1000 行的表每次重画
  // 都无脑 `replaceChildren` 一遍 = 1000 次节点搬运，每一次都让布局失效 ——
  // 而"只排了个序""筛出全部行"这类视图本来一个格子都不用动。
  //
  // 这一条看的是**调用流水**（替身的 `log`）：真 DOM 里要验它得数 MutationObserver
  // 的记录，而"搬了但结果是同一棵树"在屏幕上完全看不出来。
  const { fake, table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onToggleColumn: () => undefined });

  handle.apply(model, EMPTY_VIEW);
  fake.log.length = 0;

  handle.apply(model, EMPTY_VIEW);
  handle.apply(model, viewWith({ sort: { column: 1, direction: 'asc' } }));

  // 只筛 `tr`：摘要那一行每次都重写（`setText`），与"格子搬没搬"是两件事。
  assert.deepEqual(
    fake.log.filter((line) => line === 'replaceChildren → <tr>'),
    [],
    '列没变 ⇒ 一行格子都不许搬',
  );
});

test('⚠️ 筛掉的行从 DOM 里**消失**（不是留着靠样式藏）', () => {  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined });

  assert.deepEqual(bodyTexts(table), ['苹果|10|脆', '梨|100|甜', '桃|9|软', '橙|50|酸']);

  handle.apply(model, viewWith({ filters: [{ kind: 'compare', column: 1, op: 'ge', value: 50 }] }));
  assert.deepEqual(bodyTexts(table), ['梨|100|甜', '橙|50|酸']);

  // 取消筛选 ⇒ 四行都回来，而且回到文档顺序（不是"留在上次的顺序上"）。
  handle.apply(model, EMPTY_VIEW);
  assert.deepEqual(bodyTexts(table), ['苹果|10|脆', '梨|100|甜', '桃|9|软', '橙|50|酸']);
});

test('筛掉的行仍在骨架里 —— `data-row` 仍是**源码行号**', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onFilter: () => undefined });

  // 只留"橙"（源码第 4 行）那一行。
  handle.apply(model, viewWith({ filters: [{ kind: 'contains', column: 0, query: '橙' }] }));

  assert.deepEqual(bodyTexts(table), ['橙|50|酸']);
  assert.deepEqual(
    bodyCoords(table),
    [[['4', '0'], ['4', '1'], ['4', '2']]],
    '留下的那一行的行号还是 4（源码行号），不是 1（筛后的位置）',
  );
});

test('排的那一列被藏了 ⇒ 这张表上一个 `aria-sort` 都没有', () => {
  const { table, model } = tableOf(THREE);
  const handle = chromeOf(table, model, { onSort: () => undefined, onToggleColumn: () => undefined });

  handle.apply(model, viewWith({ sort: { column: 2, direction: 'asc' }, visibility: [true, true, false] }));

  // 那一格不在 DOM 里 ⇒ 如实一个都不写。`aria-sort` 与"被藏列"的关系只有
  // `paintSortState` 走**可见列**这一条判据能保证。
  assert.deepEqual(headerCellsOf(table).map((cell) => cell.getAttribute(ARIA_SORT_ATTR)), ['none', 'none']);
});

// ── 6. destroy ─────────────────────────────────────────────────────────

test('`destroy` 之后交互条的监听**真的**摘掉了', () => {
  // `doesNotThrow(() => x.destroy())` 那种写法证明不了任何事（空实现也过）。
  // 这里钉的是行为：摘掉之后点按钮、勾复选框都不再有回调。
  const { fake, table, model } = tableOf(THREE);
  const toggled: number[] = [];
  const handle = chromeOf(table, model, { onToggleColumn: (column) => toggled.push(column) });

  const toggle = toggleOf(table);
  const panel = panelOf(table);
  fake.click(toggle);
  assert.equal(panel.getAttribute(HIDDEN_ATTR), null, '前置：destroy 之前是能展开的');
  fake.toggle(one(groupOf(table, 0), TABLE_VISIBLE_ATTR), false);
  assert.deepEqual(toggled, [0], '前置：destroy 之前会通知');

  handle.destroy();

  fake.click(toggle);
  assert.equal(panel.getAttribute(HIDDEN_ATTR), null, 'destroy 之后按钮不再开合面板');
  fake.toggle(one(groupOf(table, 0), TABLE_VISIBLE_ATTR), false);
  assert.deepEqual(toggled, [0], 'destroy 之后复选框不再通知');
});

// ── 7. 复制那一组 ───────────────────────────────────────────────────────

/**
 * `THREE` 那张表在三种格式下的期望文本，**逐字手写**（工作约定 18：断言引用的
 * 常量，值要另写死一次）。
 *
 * 为什么值得手写一份：这一批真正要钉的是"复制出去的是 `table/serialize.ts` 的
 * 产物、中间没人再做后处理"。若断言写成 `serializeTable(model, 'tsv')`，那么
 * 将来有人在 `paint.ts` 里给复制的文本裁一裁（"顺便只复制可见列"），断言会
 * 跟着一起绿 —— 而那正是这一批明确**不**要的行为。
 *
 * ⚠️ 下面有一条"前置自检"用例把它们与序列化层对一遍，免得手写的三份悄悄过时。
 */
const THREE_TSV = '名\t量\t备注\n苹果\t10\t脆\n梨\t100\t甜\n桃\t9\t软\n橙\t50\t酸\n';
const THREE_CSV = '名,量,备注\r\n苹果,10,脆\r\n梨,100,甜\r\n桃,9,软\r\n橙,50,酸\r\n';
const THREE_MD =
  '| 名 | 量 | 备注 |\n| --- | ---: | --- |\n| 苹果 | 10 | 脆 |\n| 梨 | 100 | 甜 |\n' +
  '| 桃 | 9 | 软 |\n| 橙 | 50 | 酸 |\n';

/** 复制按钮那一组（面板里最后一段）。 */
const copyGroupOf = (table: FakeElement): FakeElement => one(table, TABLE_COPY_GROUP_ATTR);

/**
 * 只接管**复制反馈**那一只定时器（时长取 `copy.ts` 的真源）。
 *
 * 替身在 `../test-timers.ts` —— 代码块的头部条那边用的是同一只，两处各写一份
 * 必然分叉（而分叉之后"取消掉了没有"这类断言会在其中一处变成恒真）。
 */
function installTimerHarness(): TimerHarness {
  return installTimerHarnessFor(COPY_RESET_MS);
}

/** 复制成 `format` 这个格式的那颗按钮。 */
function copyButtonOf(table: FakeElement, format: string): FakeElement {
  const found = owning(table, TABLE_COPY_ATTR).find(
    (el) => el.getAttribute(TABLE_COPY_FORMAT_ATTR) === format,
  );
  return required(found, `格式 ${format} 的复制按钮`);
}

/** 这颗按钮此刻的状态（`data-table-copy` 的值）。 */
const copyStateOf = (button: FakeElement): string | null => button.getAttribute(TABLE_COPY_ATTR);

test('前置自检：手写的三份期望文本与序列化层一致', () => {
  // 它不是"实现用例"（那张表由 `serialize.test.ts` 守），而是防止上面三行
  // 手写的常量悄悄过时 —— 过时之后，"复制的是序列化层的产物"那几条会**假绿**
  // 或者莫名其妙地红，两种都不好查。
  const { model } = tableOf(THREE);
  assert.equal(serializeTable(model, 'tsv'), THREE_TSV);
  assert.equal(serializeTable(model, 'csv'), THREE_CSV);
  assert.equal(serializeTable(model, 'markdown'), THREE_MD);
});

test('没注入剪贴板 ⇒ 整组一个节点都不建，但交互条照旧在', () => {
  // 与代码块那条同一条立场（"缺了它这块仍然完整"）。整组不建**包括**不留一个
  // 空的那一组：留一个空的只是让 CSS 里多一条 `:empty` 分支。
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onFilter: () => undefined });

  assert.equal(owning(table, TABLE_COPY_ATTR).length, 0, '没剪贴板就不出复制按钮');
  assert.equal(owning(table, TABLE_COPY_GROUP_ATTR).length, 0, '也不该留一个空的那一组');
  // 反向：交互条本身在，所以"没有复制按钮"不是因为整条都没建（否则这条会假绿）。
  assert.equal(owning(table, TABLE_TOOLBAR_ATTR).length, 1);
});

test('只注入剪贴板 ⇒ 有复制那一组、没有筛选框与复选框', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { clipboard: manualClipboard() });

  assert.equal(owning(table, TABLE_COPY_ATTR).length, 3, '三种格式各一颗');
  assert.equal(owning(table, TABLE_FILTER_ATTR).length, 0);
  assert.equal(owning(table, TABLE_OP_ATTR).length, 0);
  assert.equal(owning(table, TABLE_VALUE_ATTR).length, 0);
  assert.equal(owning(table, TABLE_VISIBLE_ATTR).length, 0);
  assert.equal(menuColumnNumbers(table).length, 0, '一个列组都不该建');
});

test('三颗按钮：格式逐位是 tsv / csv / markdown，文案逐字、状态初值、真 button', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { clipboard: manualClipboard() });

  const buttons = owning(table, TABLE_COPY_ATTR);
  assert.deepEqual(
    buttons.map((el) => el.getAttribute(TABLE_COPY_FORMAT_ATTR)),
    ['tsv', 'csv', 'markdown'],
    '格式的顺序**跟 `EXPORT_FORMATS`**（那是格式表的真源，不另排一遍）',
  );
  // 文案逐字写死：从 `COPY_FORMAT_LABELS` 读回来的话，"改文案"会跟着一起绿。
  assert.deepEqual(buttons.map(textOf), [
    'table.copy.tsv',
    'table.copy.csv',
    'table.copy.markdown',
  ]);

  for (const button of buttons) {
    assert.equal(button.tag, 'button', '必须是真的 button（Tab / Enter / 焦点环由浏览器给）');
    assert.equal(button.getAttribute('type'), 'button', '别在表单里当提交按钮');
    assert.equal(copyStateOf(button), COPY_IDLE, '初始是空闲态');
  }
});

test('复制那一组在**面板里面**（收起时跟着一起藏起来）', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { clipboard: manualClipboard() });

  const panel = panelOf(table);
  assert.equal(copyGroupOf(table).parentNode, panel, '那一组的父节点是面板');
  // 反向：面板本身带 `hidden`（收起），所以它不会在收起状态下露出来。
  assert.equal(panel.getAttribute(HIDDEN_ATTR), '');
});

test('点哪颗复制哪份：三颗按钮各交**自己那个格式**的文本', async () => {
  const { fake, table, model } = tableOf(THREE);
  const clipboard = manualClipboard();
  chromeOf(table, model, { clipboard });

  const expected: readonly (readonly [string, string])[] = [
    ['tsv', THREE_TSV],
    ['csv', THREE_CSV],
    ['markdown', THREE_MD],
  ];

  for (const [format, text] of expected) {
    const before = clipboard.written.length;
    fake.click(copyButtonOf(table, format));
    // 前置自检：这一下**真的**写了一次 —— 不写的话下面两句都会在"什么都没发生"
    // 上空转（`undefined === undefined` 那种假绿）。
    assert.equal(clipboard.written.length, before + 1, `点 ${format} 应当写一次剪贴板`);
    assert.equal(clipboard.written[before], text, `${format} 交给剪贴板的文本`);
    clipboard.settle(true);
    await flush();
  }

  assert.deepEqual(
    clipboard.written,
    [THREE_TSV, THREE_CSV, THREE_MD],
    '三次写出去的顺序与点击顺序一致（没串位）',
  );
});

test('⚠️ 排序 / 筛选 / 藏列之后复制，内容**一个字都不变** —— 复制的是文件里那张表', async () => {
  // 本批最要紧的一条：复制是"把内容带走"，不是"把屏幕截下来"。
  // 混起来是最坏的一种 —— 同一颗按钮在几次操作之后给出**不同的东西**，
  // 而按钮上写不出这件事。
  const { fake, table, model } = tableOf(THREE);
  const clipboard = manualClipboard();
  const handle = chromeOf(table, model, {
    onFilter: () => undefined,
    onToggleColumn: () => undefined,
    clipboard,
  });

  handle.apply(
    model,
    viewWith({
      sort: { column: 1, direction: 'desc' },
      filters: [{ kind: 'contains', column: 2, query: '酸' }],
      visibility: [false, true, true],
    }),
  );

  // 前置自检：视图**真的**生效了。不造出这个前置的话，"内容没变"这条在
  // "视图根本没生效"时也会过 —— 而那种情况恰恰是另一个 bug 在兜着它。
  assert.equal(bodyTexts(table).length, 1, '前置：筛完只剩一行');
  assert.equal(headerCellsOf(table).length, 2, '前置：藏完只剩两列');

  fake.click(copyButtonOf(table, 'markdown'));
  clipboard.settle(true);
  await flush();

  assert.deepEqual(
    clipboard.written,
    [THREE_MD],
    '复制的是**文件里**那张表（四行三列），不是屏幕上这张（一行两列）',
  );
});

test('写成功 ⇒ `已复制`；写失败 ⇒ `复制失败`（都写在**这一颗**按钮上）', async () => {
  const { fake, table, model } = tableOf(THREE);
  const clipboard = manualClipboard();
  chromeOf(table, model, { clipboard });

  const csv = copyButtonOf(table, 'csv');
  fake.click(csv);
  clipboard.settle(true);
  await flush();
  assert.equal(copyStateOf(csv), COPY_DONE);
  assert.equal(textOf(csv), 'copy.done');

  // 失败那一路：`navigator.clipboard` 在 webview 里真的会 reject（权限 / 非安全
  // 上下文）。吞掉它的话用户按了没反应，只会以为自己没点中。
  const tsv = copyButtonOf(table, 'tsv');
  fake.click(tsv);
  clipboard.settle(false);
  await flush();
  assert.equal(copyStateOf(tsv), COPY_FAILED);
  assert.equal(textOf(tsv), 'copy.failed');

  // 反向：失败那一下不许把**别人**也改成失败（三颗共用一只剪贴板）。
  assert.equal(copyStateOf(csv), COPY_DONE, '上一颗的状态不受影响');
  assert.equal(textOf(csv), 'copy.done');
});

test('反馈会自己复位，而且只排了**一只**定时器', async () => {
  const timers = installTimerHarness();
  try {
    const { fake, table, model } = tableOf(THREE);
    const clipboard = manualClipboard();
    chromeOf(table, model, { clipboard });
    const tsv = copyButtonOf(table, 'tsv');

    assert.equal(timers.pending.size, 0, '前置：建的时候不排定时器');
    fake.click(tsv);
    clipboard.settle(true);
    await flush();
    assert.equal(copyStateOf(tsv), COPY_DONE);
    assert.equal(timers.pending.size, 1, '成功反馈排了一次复位');

    timers.fire();
    assert.equal(copyStateOf(tsv), COPY_IDLE);
    assert.equal(textOf(tsv), 'table.copy.tsv', '复位后仍标明复制格式');
  } finally {
    timers.restore();
  }
});

test('⚠️ 同一颗按钮连点两次：只留**一只**定时器（旧那只被取消）', async () => {
  const timers = installTimerHarness();
  try {
    const { fake, table, model } = tableOf(THREE);
    const clipboard = manualClipboard();
    chromeOf(table, model, { clipboard });
    const tsv = copyButtonOf(table, 'tsv');

    fake.click(tsv);
    clipboard.settle(true);
    await flush();
    fake.click(tsv);
    clipboard.settle(true);
    await flush();

    // 不取消旧那只的话这里是 2，而"2"的症状是：第一次点击的反馈会在第二次
    // 点击之后**提前**复位（两只定时器各跑一遍）。
    assert.equal(timers.pending.size, 1);
  } finally {
    timers.restore();
  }
});

test('⚠️ 三颗按钮的定时器**各一份**：点第二颗不许清掉第一颗的', async () => {
  const timers = installTimerHarness();
  try {
    const { fake, table, model } = tableOf(THREE);
    const clipboard = manualClipboard();
    chromeOf(table, model, { clipboard });
    const tsv = copyButtonOf(table, 'tsv');
    const csv = copyButtonOf(table, 'csv');

    fake.click(tsv);
    clipboard.settle(true);
    await flush();
    fake.click(csv);
    clipboard.settle(true);
    await flush();
    assert.equal(timers.pending.size, 2, '两颗各排了一只');

    // 只让**最早那只**到点：第二颗必须还在反馈里。
    required([...timers.pending.values()][0], '第一只待复位的定时器').run();
    assert.equal(copyStateOf(tsv), COPY_IDLE, '第一颗复位了');
    assert.equal(copyStateOf(csv), COPY_DONE, '第二颗**不受影响**');

    fake.click(tsv);
    clipboard.settle(true);
    await flush();
    // 共用一只定时器（挂在 `buildTableMenu` 外面）的话，第二颗那一次会把第一颗
    // 的反馈一起接管 —— 症状是"点了 A 再点 B，A 亮的字自己变回去了"。
    assert.equal(copyStateOf(csv), COPY_DONE);
  } finally {
    timers.restore();
  }
});

test('⚠️ 拆掉之后回到的复制结果不许再写 —— 那颗元素已经不是我们的了', async () => {
  const { fake, table, model } = tableOf(THREE);
  const clipboard = manualClipboard();
  const handle = chromeOf(table, model, { clipboard });
  const tsv = copyButtonOf(table, 'tsv');

  fake.click(tsv);
  // 前置自检：还没收尾，状态仍是初始那个 —— 否则下面那条会在"已经写过"的前提下通过。
  assert.equal(copyStateOf(tsv), COPY_IDLE, '前置：点完还没收尾');
  handle.destroy();
  clipboard.settle(true);
  await flush();

  assert.equal(copyStateOf(tsv), COPY_IDLE, '拆掉之后回来的复制结果不许碰元素');
  assert.equal(textOf(tsv), 'table.copy.tsv', '文案也不许被换掉');
});

test('⚠️ `destroy` 还要清掉**已经排上**的复位定时器（另一半守卫）', async () => {
  const timers = installTimerHarness();
  try {
    const { fake, table, model } = tableOf(THREE);
    const clipboard = manualClipboard();
    const handle = chromeOf(table, model, { clipboard });
    const tsv = copyButtonOf(table, 'tsv');

    fake.click(tsv);
    clipboard.settle(true);
    await flush();
    assert.equal(timers.pending.size, 1, '前置：复位已经排上了');

    handle.destroy();
    // 与上一条是**两个不同的**守卫，各自有自己的判别输入：上一条钉 `cancelled`
    // （在途的 promise 回来时拦一下），这一条钉 `clearTimeout`（已排上的那只
    // 不许再跑）。少了任一半，另一边都能把其中一条用例糊过去 —— 所以两条都得在。
    assert.equal(timers.pending.size, 0, 'destroy 应当把排上的复位定时器取消');
  } finally {
    timers.restore();
  }
});

test('⚠️ 复制用的是**最近一次 `apply` 带来的**那份模型（不是建表时那份）', async () => {
  // 钉的是 `MenuHandle.source` 那一格。今天生产上两者恒是同一个对象（mounter
  // 每次重画传的就是建表那份），但 `buildTableChrome` 自己的立场是"`apply` 那份
  // 才是权威的" —— 复制照着建表那份走，就等于在文件里留下一条"另一种取法"，
  // 而那种错法只会在将来有人真的换模型时才显形。
  const { fake, table, model } = tableOf(THREE);
  const clipboard = manualClipboard();
  const handle = chromeOf(table, model, { clipboard });

  // 同一张表、只改一格的文本：形状不变，所以可以直接 apply 到这份 DOM 上。
  const changed = tableOf(THREE.replace('| 苹果 | 10 | 脆 |', '| 苹果 | 10 | 面 |')).model;
  handle.apply(changed, EMPTY_VIEW);

  fake.click(copyButtonOf(table, 'tsv'));
  clipboard.settle(true);
  await flush();

  assert.equal(
    clipboard.written[0],
    THREE_TSV.replace('脆', '面'),
    '复制的是**新**那份模型（还是旧的话这里会是「脆」）',
  );
});


test('⚠️ 表头没字时列标签走**兜底那条键**（两层消息嵌套）', () => {
  // 表头空格 / 只有空白时，`columnHeaderText` 交 `null`，界面必须用
  // `table.menu.columnFallback` 兜底 —— 没有名字的复选框与输入框，
  // 读屏只能念"复选框"三个字，用户不知道自己在改哪一列。
  //
  // ⚠️ 这条断言看到的是**两层嵌套**：内层（兜底名）先翻好，再作为 `{ column }`
  // 参数进外层（`显示 {column}`）。少了内层那一翻，参数就会是 `undefined`
  // 或空串 —— 界面上是"显示 "，一个没有宾语的句子。
  const { table, model } = tableOf('|  | 量 |\n| --- | --- |\n| 甲 | 1 |\n');
  chromeOf(table, model, { onToggleColumn: () => undefined });

  assert.deepEqual(
    owning(groupOf(table, 0), TABLE_VISIBLE_ATTR).map((box) => textOf(box.parentNode as FakeNode)),
    ['table.menu.visibility[column=table.menu.columnFallback[index=1]]'],
  );
  // 有表头的那一列照旧用表头文字（兜底不该把真名字挤掉）。
  assert.deepEqual(
    owning(groupOf(table, 1), TABLE_VISIBLE_ATTR).map((box) => textOf(box.parentNode as FakeNode)),
    ['table.menu.visibility[column=量]'],
  );
});

// ── 生成图表那颗按钮（T10d）─────────────────────────────────────────────
//
// 与复制按钮同一条立场：**没注入 onChart 就不建**（裸 Node 单测 / 没有落盘通路
// 的环境不该多一颗点了没用的按钮）。注入了才建，点了把点击交出去（算 option /
// 插源码 / 保存都在调用方，这一层不管）。

test('没注入 onChart ⇒ 不建生成图表按钮', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onToggleColumn: () => undefined });
  assert.equal(owning(table, TABLE_CHART_ATTR).length, 0);
});

test('注入 onChart ⇒ 建一颗生成图表按钮，点了通知调用方', () => {
  const { fake, table, model } = tableOf(THREE);
  let clicks = 0;
  chromeOf(table, model, { onToggleColumn: () => undefined, onChart: () => { clicks += 1; } });
  const buttons = owning(table, TABLE_CHART_ATTR);
  assert.equal(buttons.length, 1);
  fake.click(required(buttons[0], '图表按钮'));
  assert.equal(clicks, 1);
});

test('只注入 onChart（无筛选/显隐/剪贴板）也建交互条与图表按钮', () => {
  const { table, model } = tableOf(THREE);
  chromeOf(table, model, { onChart: () => undefined });
  assert.equal(owning(table, TABLE_CHART_ATTR).length, 1);
});

test('reading widths protect labels from outliers and stay with their source columns', () => {
  const { table, model } = tableOf([
    '| ID | 地点 | 优先级 | 说明 |',
    '|---|---|---|---|',
    ...['低', '高', '中', '附注'.repeat(40)].map((level, i) =>
      `| ${i} | 沿河步道 | ${level} | ${'正文。'.repeat(30)} |`),
  ].join('\n'));
  const chrome = chromeOf(table, model, { onSort() {}, onToggleColumn() {} });
  const sizes = () => headerCellsOf(table).map(cell => cell.attrs['data-column-size']);
  chrome.apply(model, EMPTY_VIEW);
  const original = ['small', 'label', 'small', 'text'];
  assert.deepEqual(sizes(), original);
  chrome.apply(model, { ...EMPTY_VIEW, visibility: [false, true, true, true] });
  assert.deepEqual(sizes(), original.slice(1));
  chrome.apply(model, viewOf({ column: 0, direction: 'desc' }));
  assert.deepEqual(sizes(), original);
  chrome.destroy();
});
