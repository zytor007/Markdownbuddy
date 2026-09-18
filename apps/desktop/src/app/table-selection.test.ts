/**
 * 坐标通道 ② 的纯数据层测试（T9c 第六批）。
 *
 * ## 每条用例都对应一种**不报错**的错法
 *
 * 这一层只有三个小函数，但它们错了全都静默：
 *
 * | 错了 | 症状 |
 * |---|---|
 * | 坐标解析太宽松 | 点一格、切到编辑态，光标停在**另一格**上 |
 * | 下标 → 偏移取错一项 | 光标跳到**另一张表**上 |
 * | 三条件漏掉一条 | 点了没反应（最轻，但也最容易被当成"功能没做"） |
 *
 * ## ⚠️ 夹具值刻意两两不同
 *
 * `tableStarts` 用 `[10, 40]` 而不是 `[0, 1]`，行列用 `'2'` / `'3'` 而不是同一个数
 * —— 否则"取的是哪一项"在断言里长得一模一样（"取对了"与"取错了但碰巧相等"
 * 分不开），突变验证会把它们记成等价。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cellCoordFrom,
  cellRefFrom,
  cellSelectionFrom,
  tableStartOf,
} from './table-selection.ts';

// ---------------------------------------------------------------------------
// cellCoordFrom
// ---------------------------------------------------------------------------

test('十进制非负整数按原样解析（前导零也认，`String(row + 1)` 之外的手写值不该被拒）', () => {
  assert.equal(cellCoordFrom('0'), 0);
  assert.equal(cellCoordFrom('12'), 12);
  assert.equal(cellCoordFrom('007'), 7, '前导零是合法写法，拒绝它会让手写的文档点不动');
});

test('⚠️ 空串 / 纯空白一律 `null` —— `Number("")` 是 0，那会变成"点中了表头第一格"', () => {
  // ⚠️ 这一条是本文件最要紧的一条：`0` 是一个**合法坐标**（表头第 0 行第 0 格），
  // 所以"解析失败"绝不能落成 0。
  assert.equal(cellCoordFrom(''), null);
  assert.equal(cellCoordFrom(' '), null);
  assert.equal(cellCoordFrom('\t'), null);
  // 反向：`'0'` 必须**仍然**是 0（上面那条不能靠"拒绝所有假值"蒙过去）。
  assert.equal(cellCoordFrom('0'), 0);
});

test('⚠️ 半个数 / 夹带字母一律 `null` —— `parseInt("1.5")` 是 1、`parseInt("2abc")` 是 2', () => {
  assert.equal(cellCoordFrom('1.5'), null);
  assert.equal(cellCoordFrom('2abc'), null);
  assert.equal(cellCoordFrom('abc'), null);
  assert.equal(cellCoordFrom('1 2'), null);
});

test('负号 / 正号 / 科学计数 / 十六进制一律 `null`（坐标只有一个写法）', () => {
  assert.equal(cellCoordFrom('-1'), null);
  assert.equal(cellCoordFrom('+1'), null);
  assert.equal(cellCoordFrom('1e3'), null);
  assert.equal(cellCoordFrom('0x10'), null);
});

test('`null`（属性根本不存在）交回 `null`', () => {
  assert.equal(cellCoordFrom(null), null);
});

// ---------------------------------------------------------------------------
// cellRefFrom
// ---------------------------------------------------------------------------

test('两个坐标都在 ⇒ 一格，且**不许把行与列接反**', () => {
  assert.deepEqual(cellRefFrom('2', '3'), { row: 2, column: 3 });
  // 反向：接反了上面那条会失败，但夹具要是用同一个数就看不出来 —— 所以这条
  // 用两个不同的数再断言一次字段名。
  assert.deepEqual(cellRefFrom('0', '5'), { row: 0, column: 5 });
});

test('任一个认不出来就**整格放弃**（不许拿 0 顶替缺的那一个）', () => {
  assert.equal(cellRefFrom(null, '3'), null);
  assert.equal(cellRefFrom('2', null), null);
  assert.equal(cellRefFrom('2', ''), null);
  assert.equal(cellRefFrom('', ''), null);
});

// ---------------------------------------------------------------------------
// tableStartOf
// ---------------------------------------------------------------------------

test('第 i 张顶层表的起点按原样取（两张表取出来的值必须不同）', () => {
  const starts = [10, 40];
  assert.equal(tableStartOf(0, starts), 10);
  assert.equal(tableStartOf(1, starts), 40);
  assert.notEqual(tableStartOf(0, starts), tableStartOf(1, starts), '取错一项在断言里必须看得出来');
});

test('⚠️ 越界交回 `null`（不是 `undefined`、也不是 0）', () => {
  const starts = [10, 40];
  assert.equal(tableStartOf(2, starts), null);
  assert.equal(tableStartOf(-1, starts), null, '负数下标同样是"没有这一张"');
  assert.equal(tableStartOf(0, []), null, '一张表都没有');
  // 反向：`0` 是**合法偏移**（表在文首），所以"没有"不能落成 0。
  assert.equal(tableStartOf(0, [0]), 0);
});

// ---------------------------------------------------------------------------
// cellSelectionFrom
// ---------------------------------------------------------------------------

test('三个条件都成立 ⇒ 一次点击的结论', () => {
  assert.deepEqual(cellSelectionFrom(1, '2', '3', [10, 40]), {
    tableStart: 40,
    ref: { row: 2, column: 3 },
  });
});

test('⚠️ 三个条件缺一不可，每一种都单独验一遍', () => {
  const starts = [10, 40];
  // 1. 不在顶层表里（`click.ts` 数不出下标）。
  assert.equal(cellSelectionFrom(null, '2', '3', starts), null);
  // 2. 坐标认不出来。
  assert.equal(cellSelectionFrom(1, '', '3', starts), null);
  assert.equal(cellSelectionFrom(1, '2', null, starts), null);
  // 3. `tableStarts` 里没有这一张。
  assert.equal(cellSelectionFrom(2, '2', '3', starts), null);
  // 反向：三样都齐了必须**真的**有结论（上面四条不能靠"永远返回 null"蒙过去）。
  assert.notEqual(cellSelectionFrom(0, '0', '0', starts), null, '表头第一格是最常见的点击，必须能出结论');
});
