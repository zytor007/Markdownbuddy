/**
 * 列表选中态的用例 —— 夹取与环绕。
 *
 * ## 这两个函数守着什么
 *
 * 它们是**两个清单共用**的（命令面板与查找结果列表，见 `selection.ts` 头注），
 * 而它们各自防的是一个静默故障：
 *
 * * **夹取**：清单变短之后，选中项还是上一份的位置 ⇒ 回车时 `hits[5]` 是
 *   `undefined` ⇒ "按了没反应"。
 * * **环绕**：到底了夹住不动 ⇒ 用户按三下发现没动，会以为键盘坏了。
 *
 * 两条都不报错，只在真机上表现为"手感不对"，所以只能在纯数据这一层钉住。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clampSelection, moveSelection } from './selection.ts';

test('夹取：负的归 0、越界的归最后一格、正常值原样', () => {
  assert.equal(clampSelection(0, 3), 0);
  assert.equal(clampSelection(2, 3), 2);
  assert.equal(clampSelection(5, 3), 2, '清单变短之后越界的选中项必须夹回来');
  assert.equal(clampSelection(-1, 3), 0);
});

test('⚠️ 没有可选项时交回 0 —— 不许交回 -1（`hits[-1]` 是 undefined，回车会静默无效）', () => {
  assert.equal(clampSelection(0, 0), 0);
  assert.equal(clampSelection(3, 0), 0);
  assert.equal(clampSelection(-5, 0), 0);
  assert.equal(moveSelection(0, 1, 0), 0, '空清单上按方向键不该算出 NaN');
  assert.equal(moveSelection(0, -1, 0), 0);
});

test('移动是**环绕**的（到底了再按一下回到另一头）', () => {
  assert.equal(moveSelection(0, 1, 3), 1);
  assert.equal(moveSelection(2, 1, 3), 0, '最后一格往下回到第一格');
  assert.equal(moveSelection(0, -1, 3), 2, '第一格往上回到最后一格');
  assert.equal(moveSelection(1, -1, 3), 0);
});

test('移动前先把越界的输入夹回来（选中项可能是上一份更长的清单留下的）', () => {
  // 8 是上一份 9 条清单里的位置，而现在只剩 2 条 ⇒ 先夹到 1。
  assert.equal(moveSelection(8, 1, 2), 0, '夹到 1，再环绕到 0');
  assert.equal(moveSelection(8, -1, 2), 0, '夹到 1，再退一格到 0');
  assert.equal(moveSelection(-3, 1, 4), 1, '夹到 0 之后前进一格');
});

test('只有一格时怎么按都在原地', () => {
  assert.equal(moveSelection(0, 1, 1), 0);
  assert.equal(moveSelection(0, -1, 1), 0);
  assert.equal(moveSelection(0, 7, 1), 0);
});
