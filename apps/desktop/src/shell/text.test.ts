/**
 * 码点 ↔ UTF-16 码元的换算用例。
 *
 * ## 为什么这两条值得单独一个文件
 *
 * `codePointLength` 与 `codeUnitOffset` 是**唯一**一处回答"第几个字"与
 * "第几个码元"之间怎么换的地方（`text.ts` 头注）。它们错了的症状是：
 *
 * * **纯 BMP 文本上完全看不出来** —— 两种口径恒等，所以绝大多数文档上一切正常；
 * * 正文里一旦出现一个 emoji 或一个增补平面汉字，**同一个文本节点内**从那一刻
 *   起所有高亮都偏一格，而命中数、计数、列表摘录**全是对的**。
 *
 * 也就是说：这一层没有"用起来觉得不对"的中间态，只有"全对"与"从某个字符开始
 * 全偏"。所以判据必须钉在**具体下标**上，不能只验"换算前后大致相等"。
 *
 * ## 两条不变量，各自是一条用例
 *
 * 1. 纯 BMP：换算前后恒等（这条保证它不是"总是偏移"的那种错）；
 * 2. 往返闭合：`codeUnitOffset(text, codePointLength(text)) === text.length`
 *    —— 对**任何**文字都成立，而它一句话就把"数长度"与"换下标"两个方向绑在一起。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codePointLength, codeUnitOffset } from './text.ts';

// ---------------------------------------------------------------------------
// codePointLength
// ---------------------------------------------------------------------------

test('纯 BMP 文本：码点数就是 `.length`', () => {
  assert.equal(codePointLength('abc'), 3);
  assert.equal(codePointLength('中文三个字'), 5);
});

test('空串是 0', () => {
  assert.equal(codePointLength(''), 0);
});

test('⚠️ 一个 emoji 算**一个**字（`.length` 是 2）', () => {
  // 这就是那条口径的机器判据：两种数法给出不同的数。
  assert.equal('🐛'.length, 2, 'UTF-16 码元');
  assert.equal(codePointLength('🐛'), 1, '码点');
  assert.equal(codePointLength('a🐛b'), 3);
});

test('增补平面汉字也算一个字（不只是 emoji）', () => {
  // `𠮷` 是 U+20BB7，在 BMP 之外 —— "只有 emoji 会踩"是个错觉。
  assert.equal('𠮷'.length, 2);
  assert.equal(codePointLength('𠮷'), 1);
});

// ---------------------------------------------------------------------------
// codeUnitOffset
// ---------------------------------------------------------------------------

test('纯 BMP：换算前后**恒等**', () => {
  const text = 'const a = 1;';

  for (let offset = 0; offset <= text.length; offset += 1) {
    assert.equal(codeUnitOffset(text, offset), offset, `第 ${String(offset)} 个字`);
  }
});

test('⚠️ emoji 之后的每一个下标都要加上它的第二个码元', () => {
  // `a🐛b`：码元 `a`(1) + 🐛(2) + `b`(1) = 4，码点 3 个。
  const text = 'a🐛b';

  assert.equal(codeUnitOffset(text, 0), 0, '开头');
  assert.equal(codeUnitOffset(text, 1), 1, '🐛 之前');
  assert.equal(codeUnitOffset(text, 2), 3, '🐛 之后 —— 忘了换算的话这里给 2');
  assert.equal(codeUnitOffset(text, 3), 4, '末尾');
});

test('⚠️ emoji 在**开头**时，后面所有下标都偏一格', () => {
  // 这一条与上一条不是重复：那一条的 emoji 在中间，所以"偏了"只影响它后面的
  // 那一个下标；这一条里 emoji 在最前面，于是**每一个**非零下标都受影响 ——
  // 而症状（"从某个位置开始，高亮整体偏一格"）正是要防的那个。
  const text = '🐛ab';

  assert.equal(codeUnitOffset(text, 1), 2, '忘了换算的话这里给 1');
  assert.equal(codeUnitOffset(text, 2), 3);
  assert.equal(codeUnitOffset(text, 3), 4);
});

test('连续两个 emoji：每个都贡献两个码元', () => {
  assert.equal(codeUnitOffset('🐛🐛x', 1), 2);
  assert.equal(codeUnitOffset('🐛🐛x', 2), 4);
  assert.equal(codeUnitOffset('🐛🐛x', 3), 5);
});

test('⚠️ 越界一律**夹取**到末尾，不抛', () => {
  // 与真 DOM 的 `Range.setStart` 对齐：它对超出的 offset 也是夹取。
  // 抛出来的话，一次"区间比节点长"的竞态会变成用户眼里的"渲染器崩了"。
  assert.equal(codeUnitOffset('ab', 99), 2);
  assert.equal(codeUnitOffset('a🐛', 99), 3, '夹取的是**码元**长度');
});

test('0 / 负数 / NaN 一律给 0（负数当 0）', () => {
  assert.equal(codeUnitOffset('a🐛b', 0), 0);
  assert.equal(codeUnitOffset('a🐛b', -3), 0);
  assert.equal(codeUnitOffset('a🐛b', Number.NaN), 0);
});

test('空串只有 0 这一个答案', () => {
  assert.equal(codeUnitOffset('', 0), 0);
  assert.equal(codeUnitOffset('', 5), 0);
});

test('⚠️ 往返闭合：`codeUnitOffset(t, codePointLength(t)) === t.length`', () => {
  // 这一条把"数长度"与"换下标"两个方向绑在一起 —— 任何一个方向数错都会红。
  const samples = ['', 'abc', 'a🐛b', '🐛🐛', '中文🐛混排', '𠮷字', '\n\t', 'e\u0301'];

  for (const text of samples) {
    assert.equal(
      codeUnitOffset(text, codePointLength(text)),
      text.length,
      `「${text}」：换算到末尾必须正好等于码元长度`,
    );
  }
});
