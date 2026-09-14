/**
 * 列类型判定与对齐决策的测试。
 *
 * 这个文件的核心是**一条回归用例**：`columnKinds()` 必须只看表体。
 *
 * 写这一层时的第一版把 `columnTexts()`（含表头）喂给了列类型判定，结果是：
 * 表头 `数量` 是文本 → 整列判成 `text` → 数字右对齐**在真实文档里永远不生效**。
 * 而手造的、没有表头的树（测试里最常见的写法）一切正常。两边都绿，功能没上线。
 *
 * 所以下面除了断言"数字列 → right"，还同时断言"**如果**把表头算进去就会变成 left"。
 * 后半句看着多余，但它把这条用例的意图钉在了测试里：它解释了为什么不能把
 * `columnTexts` 换成 `columnBodyTexts`，也能在有人改回去时立刻变红。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { columnAlignments, columnKinds, detectColumnKind, explicitAlignments, resolveAlignment } from './columns.ts';
import { columnTexts, readTable, readTableNode, type Align } from './model.ts';

// ---------------------------------------------------------------------------
// 造树的小工具
// ---------------------------------------------------------------------------

function cell(value: string, tag: 'th' | 'td', align?: Align) {
  return element(tag, align === undefined ? {} : { 'data-align': align }, [text(value)]);
}

/** 有表头的表。 */
function headerTable(header: string[], body: string[][]) {
  return element('table', {}, [
    element('thead', {}, [element('tr', {}, header.map((value) => cell(value, 'th')))]),
    element('tbody', {}, body.map((values) => element('tr', {}, values.map((value) => cell(value, 'td'))))),
  ]);
}

/** 从真实 Markdown 读出模型。 */
function tableFrom(markdown: string) {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);
  const table = readTable(block);
  assert.ok(table !== null, '前置：这段 Markdown 应该渲染出一张表');
  return table;
}

// ---------------------------------------------------------------------------
// detectColumnKind（纯输入）
// ---------------------------------------------------------------------------

test('全是数字 → number', () => {
  assert.equal(detectColumnKind(['10', '20', '-3.5']), 'number');
  assert.equal(detectColumnKind(['¥1,024', '12%']), 'number');
});

test('有一个不是数字 → text（不是多数表决）', () => {
  // 9 个数字 + 1 个 N/A。多数表决会判成数字列，那个 `N/A` 也跟着右对齐，
  // 看起来像排版坏了；全都要是则退一步左对齐 —— 难看但一眼看得出是保守选择。
  assert.equal(detectColumnKind(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'N/A']), 'text');
  assert.equal(detectColumnKind(['10', '苹果']), 'text');
});

test('空值不参与判定：数字 + 空 → number', () => {
  assert.equal(detectColumnKind(['10', '', '  ', '20']), 'number');
});

test('全是空 → blank', () => {
  assert.equal(detectColumnKind([]), 'blank', '空数组（这一列一格都没有）');
  assert.equal(detectColumnKind(['', '   ']), 'blank');
});

test('数字列的真假边界：像数字的文本一律 text', () => {
  for (const value of ['1.2.3', '2026-09-13', 'v1.2', '1e5', '１２３']) {
    assert.equal(detectColumnKind([value]), 'text', `"${value}" 不该让这一列变成数字列`);
  }
});

// ---------------------------------------------------------------------------
// 回归：列类型只看表体，不看表头
// ---------------------------------------------------------------------------

test('表头是文本标签时，下面的数字列仍然判成 number（数字右对齐真的会生效）', () => {
  const table = tableFrom(['| 名称 | 数量 |', '| --- | --- |', '| 苹果 | 10 |', '| 香蕉 | 20 |'].join('\n'));

  // 反向断言：把表头也算进去会是什么结果 —— 这正是第一版实现的样子。
  assert.equal(detectColumnKind(columnTexts(table, 1)), 'text', '含表头 `数量` 时必然是 text（这就是当初的 bug）');

  // 正向：只看表体。
  assert.deepEqual(columnKinds(table), ['text', 'number']);
  assert.deepEqual(columnAlignments(table), ['left', 'right'], '没写显式对齐时，数字列自动右对齐');
});

test('表头本身是数字，也不能把文本列变成数字列', () => {
  // `2024` 是表头（标签），数据是 `甲`。若表头参与判定，这一列会被右对齐。
  const table = readTableNode(
    element('table', {}, [
      element('thead', {}, [element('tr', {}, [cell('2024', 'th')])]),
      element('tbody', {}, [element('tr', {}, [cell('甲', 'td')])]),
    ]),
  );
  assert.ok(table !== null);

  assert.deepEqual(columnKinds(table), ['text']);
  assert.deepEqual(columnAlignments(table), ['left']);
});

test('空表：没有数据格，判成 blank 并左对齐', () => {
  const table = tableFrom(['| 名称 | 数量 |', '| --- | --- |'].join('\n'));

  assert.deepEqual(columnKinds(table), ['blank', 'blank']);
  assert.deepEqual(columnAlignments(table), ['left', 'left']);
});

// ---------------------------------------------------------------------------
// resolveAlignment
// ---------------------------------------------------------------------------

test('显式对齐永远最高优先，哪怕和列类型冲突', () => {
  assert.equal(resolveAlignment('left', 'number'), 'left', '用户写了 :--- ，数字列也得左对齐');
  assert.equal(resolveAlignment('center', 'text'), 'center');
  assert.equal(resolveAlignment('right', 'text'), 'right', '文本列也能被显式右对齐');
});

test('没写显式对齐时由列类型决定', () => {
  assert.equal(resolveAlignment(null, 'number'), 'right');
  assert.equal(resolveAlignment(null, 'text'), 'left');
  assert.equal(resolveAlignment(null, 'blank'), 'left', 'blank 走 text 那条路');
});

// ---------------------------------------------------------------------------
// 端到端：真实分隔行
// ---------------------------------------------------------------------------

test('三种显式对齐都压过列类型', () => {
  const table = tableFrom(
    ['| 左 | 右 | 中 |', '| :--- | ---: | :---: |', '| 10 | 20 | 30 |', '| 40 | 50 | 60 |'].join('\n'),
  );

  assert.deepEqual(columnKinds(table), ['number', 'number', 'number'], '三列的数据都是数字');
  assert.deepEqual(columnAlignments(table), ['left', 'right', 'center'], '但显式对齐说了算');
});

test('只有没写对齐的列才走自动判定', () => {
  const table = tableFrom(
    ['| 名称 | 数量 | 日期 |', '| :--- | --- | ---: |', '| 苹果 | 1,024 | 2026-09-13 |'].join('\n'),
  );

  assert.deepEqual(columnKinds(table), ['text', 'number', 'text']);
  assert.deepEqual(columnAlignments(table), ['left', 'right', 'right'], '第 2 列显式右对齐，第 3 列同样右对齐但来自显式');
});

test('保守代价：数字列里混一个 N/A 就整列左对齐', () => {
  // 这是**刻意**的结果，不是缺陷。改成"多数表决"要连着改这里的期望值，
  // 以及 `columns.ts` 顶部那张代价对照表。
  const table = tableFrom(['| 数量 |', '| --- |', '| 10 |', '| 20 |', '| N/A |'].join('\n'));

  assert.deepEqual(columnKinds(table), ['text']);
  assert.deepEqual(columnAlignments(table), ['left']);
});

// ---------------------------------------------------------------------------
// explicitAlignments
// ---------------------------------------------------------------------------

test('显式对齐取表头那一格', () => {
  const table = readTableNode(headerTable(['a', 'b'], [['1', '2']]));
  assert.ok(table !== null);

  assert.deepEqual(explicitAlignments(table), [null, null], '一个都没写');

  const aligned = readTableNode(
    element('table', {}, [
      element('thead', {}, [element('tr', {}, [cell('a', 'th', 'center'), cell('b', 'th', 'right')])]),
      element('tbody', {}, [element('tr', {}, [cell('1', 'td'), cell('2', 'td')])]),
    ]),
  );
  assert.ok(aligned !== null);
  assert.deepEqual(explicitAlignments(aligned), ['center', 'right']);
});

test('表头没写时顺着表体找第一个写了的', () => {
  // 真实渲染里整列的对齐都来自分隔行，每一格都一样 —— 但规则要有定义，
  // 否则手造的、表头缺对齐的输入行为是随机的。
  const table = readTableNode(
    element('table', {}, [
      element('thead', {}, [element('tr', {}, [cell('a', 'th'), cell('b', 'th')])]),
      element('tbody', {}, [
        element('tr', {}, [cell('1', 'td'), cell('2', 'td', 'center')]),
        element('tr', {}, [cell('3', 'td', 'right'), cell('4', 'td', 'left')]),
      ]),
    ]),
  );
  assert.ok(table !== null);

  assert.deepEqual(
    explicitAlignments(table),
    ['right', 'center'],
    '第 1 列取表体里第一个写了的（right），第 2 列取 center；表体第 2 行不再改写',
  );
});

test('显式对齐的条数 = 列数（参差表也一样）', () => {
  const table = readTableNode(
    element('table', {}, [
      element('thead', {}, [element('tr', {}, [cell('a', 'th', 'left')])]),
      element('tbody', {}, [
        element('tr', {}, [cell('1', 'td'), cell('2', 'td', 'right'), cell('3', 'td', 'center')]),
      ]),
    ]),
  );
  assert.ok(table !== null);

  assert.equal(table.columnCount, 3);
  assert.deepEqual(explicitAlignments(table), ['left', 'right', 'center']);
  assert.equal(columnAlignments(table).length, 3, '对齐数组必须和列数等长');
  assert.equal(columnKinds(table).length, 3);
});
