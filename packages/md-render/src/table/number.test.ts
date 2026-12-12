/**
 * 单元格数值判定的测试。
 *
 * 这一层的两条判据都要**双向**钉：
 *
 * 1. **该认的认** —— 否则"数字列右对齐"会退化成"所有列都左对齐"，
 *    界面上看不出任何异常，只是永远不对。
 * 2. **不该认的不认** —— `1.2.3` / `2026-09-13` / `v1.2` 一旦被右对齐，
 *    整列会歪，而且**看起来像排版 bug 而不像数据判错**。
 *
 * 所以下面每一类反例都单独一条用例，而不是塞进一个 for 循环里 —— 循环里的
 * 一条挂了只看得出"有一类错了"，看不出"改成认 `1.2.3` 会不会被发现"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyCell, isNumericCell, numericValue } from './number.ts';

test('integer counts keep their original text and grouped or signed forms keep their grammar', () => {
  for (const raw of [' 0007 ', '7', '007', '+7', '7%', '¥7', '0,007']) {
    assert.deepEqual(classifyCell(raw), { kind: 'number', text: raw, value: 7 });
  }
  for (const raw of ['7x', '0x7', '7e0', '7,00', '７', '9'.repeat(400)]) {
    assert.deepEqual(classifyCell(raw), { kind: 'text', text: raw });
  }
  assert.equal(numericValue('999999999999999'), 999999999999999);
  assert.equal(numericValue('1000000000000000'), 1000000000000000);
});

/** 断言一个输入被判成数字，且排序值是 `value`。 */
function assertNumber(raw: string, value: number): void {
  const classified = classifyCell(raw);
  assert.equal(classified.kind, 'number', `"${raw}" 应该被判成数字`);
  assert.equal(classified.kind === 'number' ? classified.value : null, value, `"${raw}" 的排序值`);
  assert.equal(classified.text, raw, 'text 必须是原样（含前后空白），显示与排序都靠它');
}

/** 断言一个输入被判成文本。 */
function assertText(raw: string): void {
  const classified = classifyCell(raw);
  assert.equal(classified.kind, 'text', `"${raw}" 应该被判成文本，实际 ${classified.kind}`);
  assert.equal(classified.text, raw, 'text 必须是原样');
}

// ---------------------------------------------------------------------------
// 该认的
// ---------------------------------------------------------------------------

test('整数：正负号与无符号', () => {
  assertNumber('42', 42);
  assertNumber('0', 0);
  assertNumber('-7', -7);
  assertNumber('+3', 3);
});

test('千分位必须成组', () => {
  assertNumber('1,024', 1024);
  assertNumber('12,345,678', 12345678);
  assertNumber('-1,000', -1000);
});

test('小数：小数点后必须有数字', () => {
  assertNumber('3.14', 3.14);
  assertNumber('-0.5', -0.5);
  assertNumber('0.0', 0);
});

test('百分号：排序值取显示的那个数，不折算成小数', () => {
  // `12%` 排 12 而不是 0.12 —— 同一列里混着 `12%` 和 `13` 时，
  // 折算会让前者掉到最前面，用户会以为排序坏了。
  assertNumber('12%', 12);
  assertNumber('-3.5%', -3.5);
});

test('货币符号：可前可后，取自显式表', () => {
  assertNumber('¥1,024', 1024);
  assertNumber('￥1,024', 1024);
  assertNumber('$1.5', 1.5);
  assertNumber('€99', 99);
  assertNumber('£0.5', 0.5);
  assertNumber('100€', 100);
  assertNumber('3.5₩', 3.5);
});

test('货币符号 + 千分位 + 小数可以叠', () => {
  assertNumber('¥12,345.67', 12345.67);
});

// ---------------------------------------------------------------------------
// 不该认的 —— 每一条都是"认错了会歪一列"的
// ---------------------------------------------------------------------------

test('两段小数不认（版本号常见）', () => {
  assertText('1.2.3');
  assertText('1.2.3.4');
});

test('日期不认', () => {
  assertText('2026-09-13');
  assertText('2026/09/13');
  assertText('09-13');
});

test('带字母的数字不认', () => {
  assertText('v1.2');
  assertText('R2');
  assertText('1st');
  assertText('1.2kg');
});

test('科学计数法不认（数字里混 e 容易和编号混淆）', () => {
  assertText('1e5');
  assertText('1E5');
  assertText('1e-5');
});

test('全角数字不认', () => {
  assertText('１２３');
  assertText('０');
});

test('十六进制不认', () => {
  assertText('0x1F');
  assertText('0b101');
});

test('小数点/千分位写坏的不认', () => {
  assertText('1.'); // 小数点后没数字
  assertText('.5'); // 小数点前没数字
  assertText('10,24'); // 千分位不成组
  assertText('1,0245'); // 成组后再多一位
  assertText(',1024'); // 逗号打头
  assertText('1,,024'); // 连续逗号
  assertText('12 34'); // 中间有空格
});

test('货币符号单独出现、或两侧都有，都不认', () => {
  assertText('¥');
  assertText('¥€');
  assertText('¥1€'); // 两侧同时有符号
  assertText('1¥2'); // 符号夹在中间
});

test('文字与占位符不认', () => {
  assertText('N/A');
  assertText('-'); // 破折号不是负号
  assertText('—');
  assertText('abc');
  assertText('苹果');
});

test('空白是 blank，不是 text 也不是 number', () => {
  for (const raw of ['', ' ', '   ', '\t']) {
    const classified = classifyCell(raw);
    assert.equal(classified.kind, 'blank', `"${raw}" 应该是 blank`);
    assert.equal(classified.text, raw, 'blank 也要保留原文');
  }
});

// ---------------------------------------------------------------------------
// 溢出守一道
// ---------------------------------------------------------------------------

test('位数多到超出 double 范围时判成文本，不给排序塞 Infinity', () => {
  // 正则会接受这一串纯数字，但 `Number()` 会溢出成 Infinity。
  // Infinity 一旦进了比较，顺序就变成依赖实现的怪结果 —— 所以守一道。
  const huge = '9'.repeat(400);
  assert.equal(Number(huge), Infinity, '前置：这一串确实会溢出（否则本用例是空转的）');
  assertText(huge);
});

test('恰好不溢出的长数字仍然认', () => {
  // 反向断言：别把"长数字"一刀切成文本。308 位以内仍然是有限值。
  const long = '9'.repeat(300);
  const value = numericValue(long);
  assert.ok(value !== null && Number.isFinite(value), '300 位数字应该在 double 范围内');
});

// ---------------------------------------------------------------------------
// 两个便利函数与判定结果必须一致
// ---------------------------------------------------------------------------

test('numericValue / isNumericCell 与 classifyCell 口径一致', () => {
  const samples = ['1,024', '¥1.5', '12%', '', '  ', 'N/A', '1.2.3', '42', '-0.5'];

  for (const raw of samples) {
    const classified = classifyCell(raw);
    assert.equal(
      isNumericCell(raw),
      classified.kind === 'number',
      `isNumericCell("${raw}") 必须等于 classifyCell 的判定`,
    );
    assert.equal(
      numericValue(raw),
      classified.kind === 'number' ? classified.value : null,
      `numericValue("${raw}") 必须来自同一次解析`,
    );
  }
});

test('text 里保留前后空白，判定时按 trim 后的值判', () => {
  // 表格单元格里前后空白真实存在（`|  42  |`），显示要保留、判定要去掉。
  assertNumber('  42  ', 42);
  assertNumber(' 1,024 ', 1024);

  const blank = classifyCell('   ');
  assert.equal(blank.kind, 'blank');
  assert.equal(blank.text, '   ', '显示用的原文不能被 trim 掉');
});
