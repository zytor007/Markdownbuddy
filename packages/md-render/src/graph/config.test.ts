/**
 * `parseGraphConfig` 的测试。
 *
 * 这份用例的重点**不在**"合法 JSON 能解析"（那是 `JSON.parse` 自己的事），
 * 而在两处：
 *
 * * **反向断言**：函数字面量、箭头函数、模板串、`new Date()`、注释、尾逗号、
 *   单引号键、无引号键 —— 逐个断言**被判失败**。它们证明的不是"我们支持 JSON"，
 *   而是"我们**不**支持别的"。`docs/02` §4.5 把 Vega-Lite 默认禁用的理由正是
 *   "需执行表达式"，这条边界必须有用例守着（否则有人换成 `JSON5` / `eval`
 *   时不会有一条红）。
 * * **空对象也算读不出来**：`{}` 是合法 JSON，但画出来是一张空白 —— 而 §4.5
 *   明令"绝不显示红色报错框或空白"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseGraphConfig } from './config.ts';

/** 一份真实形状的 ECharts option（`docs/02` §4.5 的口径）。 */
const REAL_OPTION = [
  '{',
  '  "xAxis": { "type": "category", "data": ["Mon", "Tue", "Wed"] },',
  '  "yAxis": { "type": "value" },',
  '  "series": [{ "type": "bar", "data": [120, 200, 150] }]',
  '}',
].join('\n');

/** 断言"这份源码被判失败了"，并把 `detail` 交回给调用方。 */
function expectFailure(source: string): string {
  const result = parseGraphConfig(source);
  assert.equal(result.ok, false, `这份源码本该被判失败：${JSON.stringify(source)}`);
  // `ok` 收窄之后才有 `detail`。用 `if` 而不是 `!`：`noUncheckedIndexedAccess`
  // 之下的类型收窄要靠它，顺带让"万一 ok 了"走到断言上而不是类型报错上。
  if (result.ok) {
    throw new Error('不可达');
  }
  return result.detail;
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：一份真实形状的 option 确实能解析出来', () => {
  const result = parseGraphConfig(REAL_OPTION);
  assert.equal(result.ok, true, '夹具本身解析不出来，下面的用例全都会因为错误的原因通过');
  if (!result.ok) {
    throw new Error('不可达');
  }
  assert.deepEqual(Object.keys(result.config).sort(), ['series', 'xAxis', 'yAxis']);
});

// ---------------------------------------------------------------------------
// 正常路径
// ---------------------------------------------------------------------------

test('前后空白不影响解析（JSON 本来就允许）', () => {
  const result = parseGraphConfig(`\n\n  { "a": 1 }  \n\n`);
  assert.equal(result.ok, true);
  if (!result.ok) {
    throw new Error('不可达');
  }
  assert.deepEqual(result.config, { a: 1 });
});

test('嵌套对象 / 数组 / 数字 / 字符串 / null / 布尔都原样带出', () => {
  const source = '{"a":{"b":[1,"x",null,true]},"c":-1.5e3}';
  const result = parseGraphConfig(source);
  assert.equal(result.ok, true);
  if (!result.ok) {
    throw new Error('不可达');
  }
  assert.deepEqual(result.config, { a: { b: [1, 'x', null, true] }, c: -1500 });
});

test('顶层只有一个键也认（判据是"非空"，不是"够丰富"）', () => {
  const result = parseGraphConfig('{"series":[]}');
  assert.equal(result.ok, true);
});

// ---------------------------------------------------------------------------
// 反向断言：这一组是"我们不支持表达式"的证据
// ---------------------------------------------------------------------------

test('函数字面量被判失败（`formatter: function(){}`）', () => {
  const detail = expectFailure('{"tooltip":{"formatter":function(a){return a}}}');
  assert.match(detail, /JSON 解析失败/);
});

test('箭头函数被判失败（`formatter: (a) => a`）', () => {
  expectFailure('{"tooltip":{"formatter":(a)=>a}}');
});

test('模板串被判失败（反引号）', () => {
  expectFailure('{"title":{"text":`hello`}}');
});

test('`new Date()` 被判失败（构造调用）', () => {
  expectFailure('{"xAxis":{"min":new Date(0)}}');
});

test('注释被判失败（JSON 没有注释，JSON5 才有）', () => {
  expectFailure('{\n  // 这一行是注释\n  "a": 1\n}');
  expectFailure('{ /* 块注释 */ "a": 1 }');
});

test('尾逗号被判失败', () => {
  expectFailure('{"a":1,}');
  expectFailure('{"a":[1,2,]}');
});

test('单引号键 / 单引号值被判失败', () => {
  expectFailure("{'a': 1}");
  expectFailure('{"a": \'x\'}');
});

test('无引号的键被判失败', () => {
  expectFailure('{a: 1}');
});

test('`undefined` / `NaN` / `Infinity` 被判失败（JSON 里没有这三个）', () => {
  expectFailure('{"a":undefined}');
  expectFailure('{"a":NaN}');
  expectFailure('{"a":Infinity}');
});

test('逗号分隔的多个顶层值被判失败', () => {
  expectFailure('{"a":1},{"b":2}');
});

// ---------------------------------------------------------------------------
// 顶层形状
// ---------------------------------------------------------------------------

test('整段空白 → 判失败，且 detail 说的是"没有内容"而不是"JSON 语法错"', () => {
  // 这一条守的是**排查方向**：`JSON.parse('')` 的消息是
  // "Unexpected end of JSON input"，它把"用户写了个空围栏"说成了"JSON 语法错"。
  for (const source of ['', ' ', '\n', '\t\n  ']) {
    const detail = expectFailure(source);
    assert.match(detail, /没有内容/);
    assert.doesNotMatch(detail, /JSON 解析失败/, '空围栏被说成了语法错，排查方向会被带偏');
  }
});

test('顶层是 null / 数组 / 标量 → 判失败', () => {
  // `null` 单独一条：`typeof null === 'object'`，漏判会让 `Object.keys(null)` 抛，
  // 而那是一个**在异步回调里**的抛 —— 没有调用方接得住。
  assert.match(expectFailure('null'), /null/);
  assert.match(expectFailure('[]'), /数组/);
  assert.match(expectFailure('[1,2,3]'), /数组/);
  assert.match(expectFailure('42'), /number/);
  assert.match(expectFailure('"text"'), /string/);
  assert.match(expectFailure('true'), /boolean/);
});

test('空对象 → 判失败（画出来是空白，§4.5 明令不许）', () => {
  assert.match(expectFailure('{}'), /空对象/);
  assert.match(expectFailure('  {  }  '), /空对象/);
});

test('detail 里带着 `JSON.parse` 的原始消息（它是排查线索）', () => {
  const detail = expectFailure('{"a":1');
  assert.match(detail, /JSON 解析失败/);
  // 不写死具体措辞（那是 V8 的自由），只断言"带出了原文"这件事：
  // 消息里必然有位置或 token 之类的字眼。
  assert.ok(detail.length > 'JSON 解析失败：'.length, 'detail 里没有原文，排查时只能猜');
});
