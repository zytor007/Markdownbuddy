import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cellCoordFrom,
  cellRefFrom,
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
