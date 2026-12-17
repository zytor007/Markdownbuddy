/** Click delegation preserves the row, column and original block through DOM changes. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createFakeDom,
  fakeElement,
  type FakeDom,
  type FakeElement,
} from '@markdownbuddy/md-render/fake-dom';

import { attachTableCellClicks, cellSelectionAt } from './click.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 正文容器 + 一个装着 `<table>` 的 `tbody > tr`。 */
interface Doc {
  readonly fake: FakeDom;
  /** 滚动容器 —— 事件委托挂在这里。 */
  readonly scroll: FakeElement;
  /** 正文容器 —— 往上走的上界。 */
  readonly article: FakeElement;
  readonly tables: FakeElement[];
  /** 造一张 `<table>` 并挂到 `article` 底下。 */
  table(parent?: FakeElement): FakeElement;
  /** 造一格并挂到 `row` 底下。 */
  cell(row: FakeElement, row2: string | null, column: string | null): FakeElement;
  /** 造一行。 */
  row(table: FakeElement): FakeElement;
}

function makeDoc(): Doc {
  const fake = createFakeDom();
  const scroll = fakeElement(fake, 'div');
  const article = fakeElement(fake, 'article');
  scroll.append(article);

  const tables: FakeElement[] = [];
  const table = (parent: FakeElement = article): FakeElement => {
    const element = fakeElement(fake, 'table');
    const body = fakeElement(fake, 'tbody');
    element.append(body);
    parent.append(element);
    if (parent === article) tables.push(element);
    return element;
  };

  const row = (table: FakeElement): FakeElement => {
    const element = fakeElement(fake, 'tr');
    // `table > tbody`（`table()` 造好的那一层）。
    const body = table.children[0];
    assert.ok(body !== undefined && body.kind === 'element', '前置：table 底下有 tbody');
    body.append(element);
    return element;
  };

  const cell = (row: FakeElement, row2: string | null, column: string | null): FakeElement => {
    const element = fakeElement(fake, 'td');
    if (row2 !== null) {
      element.setAttribute('data-row', row2);
    }
    if (column !== null) {
      element.setAttribute('data-column', column);
    }
    row.append(element);
    return element;
  };

  return { fake, scroll, article, tables, table, row, cell };
}

/** 生产代码只要求 `Element`，而替身是普通对象。 */
function asElement(element: FakeElement): Element {
  return element as unknown as Element;
}

/** 一次点击的结论 —— 走生产那条入口。 */
function selectionOf(doc: Doc, target: FakeElement, tableStarts: readonly number[]): unknown {
  return cellSelectionAt(asElement(target), asElement(doc.article), (table) => {
    const from = tableStarts[doc.tables.indexOf(table as unknown as FakeElement)];
    return from === undefined ? null : { from, to: from + 9 };
  });
}

// ---------------------------------------------------------------------------
// 基本
// ---------------------------------------------------------------------------

test('表格菜单与普通正文的点击不会越过 article 访问 Document', () => {
  const doc = makeDoc();
  const button = fakeElement(doc.fake, 'button');
  doc.table().append(button);
  Object.defineProperty(doc.scroll, 'parentNode', { value: { nodeType: 9 } });
  assert.equal(selectionOf(doc, button, [10]), null);
  assert.equal(selectionOf(doc, doc.scroll, [10]), null);
});

test('点一格 ⇒ 拿得到结论，行列与偏移都来自该来的地方', () => {
  const doc = makeDoc();
  const table = doc.table();
  const row = doc.row(table);
  doc.cell(row, '1', '2');

  assert.deepEqual(selectionOf(doc, doc.cell(row, '3', '4'), [10, 40]), {
    table: { from: 10, to: 19 },
    ref: { row: 3, column: 4 },
  });
});

test('⚠️ 首表退出视口后，第二张顶层表仍取自己的源码区间', () => {
  const doc = makeDoc();
  const first = doc.row(doc.table());
  const second = doc.row(doc.table());
  doc.cell(first, '0', '0');
  const target = doc.cell(second, '0', '0');

  doc.tables[0]?.remove();
  const starts = [10, 40];
  assert.deepEqual(selectionOf(doc, target, starts), { table: { from: 40, to: 49 }, ref: { row: 0, column: 0 } });
  // 反向：两个偏移必须不同 —— 夹具要是写成 `[10, 10]`，上面那条断言分不出
  // "取对了"与"永远取第 0 项"。
  assert.notEqual(starts[0], starts[1]);
});

test('⚠️ 嵌套在引用块里的表**不算**顶层表：点它交回 `null`（收进来会让后面每张表错位一位）', () => {
  const doc = makeDoc();
  const quote = fakeElement(doc.fake, 'blockquote');
  doc.article.append(quote);
  const nested = doc.row(doc.table(quote));
  const nestedCell = doc.cell(nested, '0', '0');

  assert.equal(selectionOf(doc, nestedCell, [10, 40]), null);

  // 反向：引用块**后面**那张顶层表仍然是第 0 张（嵌套表没有被算进下标）。
  const after = doc.row(doc.table());
  assert.deepEqual(selectionOf(doc, doc.cell(after, '0', '0'), [10, 40]), {
    table: { from: 10, to: 19 },
    ref: { row: 0, column: 0 },
  });
});

test('⚠️ 嵌套表：内层那一格**不许**借外层那张表冒充顶层表（取最外那张会让它过审）', () => {
  const doc = makeDoc();
  // 外层那一格**也**带坐标 —— 这一条的全部意义就在这儿。
  const outerCell = doc.cell(doc.row(doc.table()), '9', '9');
  const innerTable = doc.table(outerCell);
  const innerCell = doc.cell(doc.row(innerTable), '3', '3');

  // 往上走的链上有**两个**带坐标的格、**两张**表。判据是"取**最内**那一对"：
  // 取最外的会把内层格 `(3, 3)` 配上外层表的起点，得到一个**看着合理**的结论 ——
  // 光标于是跳到外层表里另一格上，**不报错**。
  // ⚠️ 本批的突变验证就是这么发现它的：去掉 `table === null &&` 之后，
  // 探针的"嵌套表"情形从 `null` 变成 `10/3,3`，而当时**没有任何用例会红**。
  assert.equal(selectionOf(doc, innerCell, [10, 40]), null);

  // 反向：外层那一格自己照旧有结论（上面那条不能靠"嵌套结构永远没结论"蒙过去）。
  assert.deepEqual(selectionOf(doc, outerCell, [10, 40]), {
    table: { from: 10, to: 19 },
    ref: { row: 9, column: 9 },
  });
});

test('⚠️ 读的是**属性**，不是 DOM 里的第几行 —— 排序打乱行序之后仍然点得准', () => {
  const doc = makeDoc();
  const table = doc.table();
  // 先挂"第 5 行"，再挂"第 1 行"：DOM 顺序与 `data-row` 顺序**相反**。
  const late = doc.cell(doc.row(table), '5', '0');
  const early = doc.cell(doc.row(table), '1', '0');

  assert.deepEqual(selectionOf(doc, late, [10]), { table: { from: 10, to: 19 }, ref: { row: 5, column: 0 } });
  assert.deepEqual(selectionOf(doc, early, [10]), { table: { from: 10, to: 19 }, ref: { row: 1, column: 0 } });
});

test('⚠️ 点一格**里面的链接**：整格放弃（正文里那条链接处理器也在听同一个 click）', () => {
  const doc = makeDoc();
  const row = doc.row(doc.table());
  const cell = doc.cell(row, '0', '0');
  const anchor = fakeElement(doc.fake, 'a');
  cell.append(anchor);

  assert.equal(selectionOf(doc, anchor, [10]), null);
  // 反向：同一格**自己**点下去仍然有结论（上面那条不能靠"这格永远没结论"蒙过去）。
  assert.notEqual(selectionOf(doc, cell, [10]), null);
});

test('点格子外面（段落 / 正文容器）⇒ `null`', () => {
  const doc = makeDoc();
  const paragraph = fakeElement(doc.fake, 'p');
  doc.article.append(paragraph);

  assert.equal(selectionOf(doc, paragraph, [10]), null);
  assert.equal(selectionOf(doc, doc.article, [10]), null);
});

test('⚠️ **正文容器之外**的表不算数 —— 哪怕结构与属性都齐全', () => {
  const doc = makeDoc();
  // 一张"长得完全正常"的表，唯一的问题是它挂在滚动容器底下、不在正文容器里。
  const strayTable = doc.table(doc.scroll);
  const strayCell = doc.cell(doc.row(strayTable), '0', '0');

  // 判据是 `table.parentNode === article`：容器外那张表过不了这一关。
  // 少了它，`tableStarts` 的下标就会把"别处的表"算进来。
  assert.equal(selectionOf(doc, strayCell, [10]), null);

  // 反向：正文容器里那张结构完全一样的表照旧有结论。
  const inside = doc.cell(doc.row(doc.table()), '0', '0');
  assert.notEqual(selectionOf(doc, inside, [10]), null);
});

test('⚠️ 带坐标的格**不在** `<table>` 里 ⇒ `null`（形状异常，不猜一张表出来）', () => {
  const doc = makeDoc();
  const stray = fakeElement(doc.fake, 'td');
  stray.setAttribute('data-row', '0');
  stray.setAttribute('data-column', '0');
  doc.article.append(stray);

  assert.equal(selectionOf(doc, stray, [10]), null);
});

// ---------------------------------------------------------------------------
// 认不出来就放弃
// ---------------------------------------------------------------------------

test('⚠️ 坐标属性认不出来 ⇒ `null`（**不**退成 0，那会变成"点中了表头第一格"）', () => {
  const doc = makeDoc();
  const row = doc.row(doc.table());

  // 空串：`Number('')` 是 0 的那个陷阱。
  assert.equal(selectionOf(doc, doc.cell(row, '', '0'), [10]), null);
  // 缺一个属性。
  assert.equal(selectionOf(doc, doc.cell(row, '0', null), [10]), null);
  // 半个数。
  assert.equal(selectionOf(doc, doc.cell(row, '1.5', '0'), [10]), null);
  // 反向：`'0'` 必须仍然有结论。
  assert.notEqual(selectionOf(doc, doc.cell(row, '0', '0'), [10]), null);
});

test('读不到这张表的源码区间时交回 null', () => {
  const doc = makeDoc();
  const first = doc.row(doc.table());
  const second = doc.row(doc.table());
  doc.cell(first, '0', '0');
  const target = doc.cell(second, '0', '0');

  assert.equal(selectionOf(doc, target, []), null, '一张表都没记账');
  assert.equal(selectionOf(doc, target, [10]), null, '只记了一张，而点的是第二张');
  assert.notEqual(selectionOf(doc, target, [10, 40]), null);
});

// ---------------------------------------------------------------------------
// 挂监听
// ---------------------------------------------------------------------------

test('挂上之后点一格会回调一次；卸载之后不再回调', () => {
  const doc = makeDoc();
  const row = doc.row(doc.table());
  const cell = doc.cell(row, '1', '2');

  const seen: unknown[] = [];
  const detach = attachTableCellClicks({
    root: asElement(doc.scroll),
    article: asElement(doc.article),
    rangeOf: () => ({ from: 10, to: 19 }),
    onSelect: (selection) => seen.push(selection),
  });

  // 委托在 `scroll` 上，点在**格**上（靠冒泡走到 scroll）—— 这一条同时验了
  // "冒泡那条路通"与"委托的位置对"。
  doc.fake.click(cell);
  assert.deepEqual(seen, [{ table: { from: 10, to: 19 }, ref: { row: 1, column: 2 } }]);
  assert.equal(cell.getAttribute('data-cell-selected'), 'true', '当前单元格有清晰的点击反馈');

  const anotherCell = doc.cell(row, '1', '1');
  doc.fake.click(anotherCell);
  assert.equal(cell.getAttribute('data-cell-selected'), null, '新选区会清除旧高亮');
  assert.equal(anotherCell.getAttribute('data-cell-selected'), 'true');

  // 点非格子不该产生回调。
  const paragraph = fakeElement(doc.fake, 'p');
  doc.article.append(paragraph);
  doc.fake.click(paragraph);
  assert.equal(seen.length, 2, '点段落不该回调');

  // 反向：卸载之后同一个点击不再回调（漏卸载的症状是"切档之后点一下报一次旧状态"）。
  detach();
  doc.fake.click(cell);
  assert.equal(seen.length, 2);
});

test('换文档之后在点击时读取当前源码区间', () => {
  const doc = makeDoc();
  const row = doc.row(doc.table());
  const cell = doc.cell(row, '0', '0');

  let range = { from: 10, to: 19 };
  const seen: unknown[] = [];
  attachTableCellClicks({
    root: asElement(doc.scroll),
    article: asElement(doc.article),
    rangeOf: () => range,
    onSelect: (selection) => seen.push(selection),
  });

  doc.fake.click(cell);
  range = { from: 777, to: 786 };
  doc.fake.click(cell);

  assert.deepEqual(
    seen,
    [
      { table: { from: 10, to: 19 }, ref: { row: 0, column: 0 } },
      { table: { from: 777, to: 786 }, ref: { row: 0, column: 0 } },
    ],
    '闭包捕获旧数组的症状是"换文档之后点到上一份文档的偏移上"',
  );
});

test('点表格排序按钮时不会把表头单元格误当成编辑目标', () => {
  const doc = makeDoc();
  const table = doc.table();
  const header = doc.row(table);
  const cell = doc.cell(header, '0', '2');
  const sortButton = fakeElement(doc.fake, 'button');
  cell.append(sortButton);
  const seen: unknown[] = [];

  attachTableCellClicks({
    root: asElement(doc.scroll),
    article: asElement(doc.article),
    rangeOf: () => ({ from: 10, to: 19 }),
    onSelect: (selection) => seen.push(selection),
  });

  doc.fake.click(sortButton);
  assert.deepEqual(seen, []);
  assert.equal(cell.getAttribute('data-cell-selected'), null);
});
