/**
 * `readViewBox` 的测试。
 *
 * 这份尺寸是"适应窗口"的输入，读错的表现是**图缩放成错误的倍率**（不报错）。
 * 所以用例的重点在两处对抗：
 *
 * * **只认根 `svg` 标签** —— 产物里嵌套 `<svg>` 很常见（图标、`foreignObject`），
 *   拿子图那个尺寸会让缩放倍率完全不对。对抗用例里根与子图的 `viewBox` **不同**，
 *   所以"读了哪个"是可区分的。
 * * **读不出来就 `null`** —— 不许拿 `width` / `height` 属性凑、不许猜默认值。
 *   凑出来的尺寸会让"降级成 100%"这条明确形态变成"缩放得莫名其妙"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readViewBox } from './view-box.ts';

/** mermaid 风格的一份产物：根标签带一堆属性，`viewBox` 混在里面。 */
const MERMAID_LIKE = [
  '<svg id="mb-graph-b0" width="100%" xmlns="http://www.w3.org/2000/svg" ',
  'class="flowchart" style="max-width: 220px;" viewBox="0 0 220 140" ',
  'role="graphics-document document">',
  '<g><path d="M0 0" /></g>',
  '</svg>',
].join('');

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：mermaid 风格产物能读出 220×140', () => {
  const size = readViewBox(MERMAID_LIKE);
  assert.notEqual(size, null, '夹具本身读不出来，下面的用例全都会因为错误的原因通过');
  assert.deepEqual(size, { width: 220, height: 140 });
});

test('夹具自检：嵌套用例里根与子图的 viewBox 确实不同', () => {
  const nested = '<svg viewBox="0 0 10 20"><svg viewBox="0 0 90 99" /></svg>';
  assert.deepEqual(readViewBox(nested), { width: 10, height: 20 }, '读了子图那个 —— 缩放倍率会完全不对');
});

// ---------------------------------------------------------------------------
// 正常路径
// ---------------------------------------------------------------------------

test('逗号分隔、逗号与空白混用都认（规范允许）', () => {
  assert.deepEqual(readViewBox('<svg viewBox="0 0 10 20">'), { width: 10, height: 20 });
  assert.deepEqual(readViewBox('<svg viewBox="0,0,10,20">'), { width: 10, height: 20 });
  assert.deepEqual(readViewBox('<svg viewBox="0 0 10,20">'), { width: 10, height: 20 });
  assert.deepEqual(readViewBox('<svg viewBox="  0   0   10   20  ">'), { width: 10, height: 20 });
});

test('前两个数是原点，尺寸取第 3、4 个', () => {
  // 原点是负数很常见（引擎把内容居中到 0,0）。拿错位置的话尺寸会是负数 / 乱数。
  assert.deepEqual(readViewBox('<svg viewBox="-10 -20 100 200">'), { width: 100, height: 200 });
});

test('单引号属性也认', () => {
  assert.deepEqual(readViewBox("<svg viewBox='0 0 7 8'>"), { width: 7, height: 8 });
});

test('`viewbox` 全小写也认（经 HTML 解析器过一遍会变小写）', () => {
  assert.deepEqual(readViewBox('<svg viewbox="0 0 5 6">'), { width: 5, height: 6 });
  assert.deepEqual(readViewBox('<svg VIEWBOX="0 0 5 6">'), { width: 5, height: 6 });
});

test('小数尺寸认', () => {
  assert.deepEqual(readViewBox('<svg viewBox="0 0 12.5 3.25">'), { width: 12.5, height: 3.25 });
});

// ---------------------------------------------------------------------------
// 只认根标签
// ---------------------------------------------------------------------------

test('根标签没有 viewBox 时交回 null，**不**去拿子图那个', () => {
  const svg = '<svg class="x"><g viewBox="0 0 90 99" /></svg>';
  assert.equal(readViewBox(svg), null, '读了子图的 viewBox —— 缩放倍率会按子图算');
});

test('根标签的 viewBox 在子标签之前，取的是根那一个', () => {
  const svg = '<svg viewBox="0 0 10 20"><svg viewBox="0 0 90 99" /></svg>';
  assert.deepEqual(readViewBox(svg), { width: 10, height: 20 });
});

test('属性值里的 `>` 不会让标签匹配越界（`[^>]*` 不跨标签）', () => {
  // 根标签本身没有 viewBox；后面的子标签有。若标签正则贪到第二个标签，
  // 就会读出子图那个尺寸。
  const svg = '<svg class="a"><path viewBox="0 0 90 99" /></svg>';
  assert.equal(readViewBox(svg), null);
});

// ---------------------------------------------------------------------------
// 读不出来就 null（不许猜）
// ---------------------------------------------------------------------------

test('没有 svg 标签 → null', () => {
  assert.equal(readViewBox(''), null);
  assert.equal(readViewBox('<div>不是图</div>'), null);
});

test('只有 width / height 属性、没有 viewBox → null（不拿属性凑）', () => {
  assert.equal(readViewBox('<svg width="100" height="50"></svg>'), null);
});

test('viewBox 是空串 / 数不够 → null', () => {
  assert.equal(readViewBox('<svg viewBox="">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0 10">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0">'), null);
});

test('尺寸是 0 / 负数 / 非数 → null（0 会让"适应窗口"算出无意义的比例）', () => {
  assert.equal(readViewBox('<svg viewBox="0 0 0 20">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0 10 0">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0 -10 20">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0 abc 20">'), null);
  assert.equal(readViewBox('<svg viewBox="0 0 10 def">'), null);
});

test('属性值没加引号 → null（不是合法属性写法，不猜）', () => {
  assert.equal(readViewBox('<svg viewBox=0 0 10 20>'), null);
});
