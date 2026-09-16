/**
 * 图块缓存键的测试。
 *
 * 守两条性质，缺一条缓存就是"不报错但界面错"：
 *
 * 1. **同一个四元组 → 同一个键**（不满足 = 缓存永不命中，等于没做缓存；
 *    或者更糟：命中错的东西）。
 * 2. **任何一个维度变了 → 键必变**（不满足 = 换主题后还是旧配色 / 不同宽度复用
 *    同一张图 / 升级引擎后用户看到的还是旧图 —— 三条全是静默故障）。
 *
 * 第 2 条按**维度逐个**验，并且每个用例里都先自检"我确实把那一维改掉了"
 * （工作约定 4：夹具要先自检，前置没造出来 ⇒ 断言恒真 ⇒ 假绿）。
 *
 * 另外两条是这套设计自己的性质：
 *
 * 3. **单射**：拼接而不是哈希，所以"两块不同的图撞同一个键"在结构上不可能。
 *    对抗用例是"源码里含分隔符"与"两个同长度但内容不同的源码"。
 * 4. **非有限宽高 → 抛**（不是夹取）：夹取会让所有坏值共用一个键 = 图互相串台。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_CACHE_KEY_SEPARATOR,
  GraphCacheKeyError,
  graphCacheKey,
  type GraphCacheKeyInput,
} from './cache-key.ts';

/** 基准输入。每个用例改它的一维。 */
function base(overrides: Partial<GraphCacheKeyInput> = {}): GraphCacheKeyInput {
  return {
    engine: 'mermaid',
    engineVersion: '11.4.1',
    source: 'graph TD\n  A --> B',
    theme: 'light',
    width: 800,
    height: 600,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：基准输入能算出一个非空字符串键', () => {
  const key = graphCacheKey(base());
  assert.equal(typeof key, 'string');
  assert.ok(key.length > 0, '键不能是空串');
  assert.equal(key.split(GRAPH_CACHE_KEY_SEPARATOR).length, 7, '键应当是 7 个字段拼起来的');
});

test('夹具自检：分隔符是不可打印的 NUL', () => {
  // 换成 `|` / `\x1f` 这类"不太可能出现"的可见字符，源码里就真有可能出现它 ——
  // 而"不太可能"不是判据要的东西（见 `cache-key.ts` 文件头）。
  assert.equal(GRAPH_CACHE_KEY_SEPARATOR, '\u0000');
});

// ---------------------------------------------------------------------------
// 同一个四元组 → 同一个键
// ---------------------------------------------------------------------------

test('同一个四元组反复算，键完全相同', () => {
  const input = base();
  assert.equal(graphCacheKey(input), graphCacheKey({ ...input }), '同样的输入给了不同的键');
});

test('键与对象的字面写法无关（只看值，不看字段顺序）', () => {
  const a: GraphCacheKeyInput = {
    engine: 'mermaid',
    engineVersion: 'v',
    source: 's',
    theme: 'dark',
    width: 100,
    height: 50,
  };
  // 同样的值，换一个字段声明顺序。
  const b = { height: 50, width: 100, theme: 'dark', source: 's', engineVersion: 'v', engine: 'mermaid' } as GraphCacheKeyInput;
  assert.equal(graphCacheKey(a), graphCacheKey(b));
});

// ---------------------------------------------------------------------------
// 任何一个维度变了 → 键必变
// ---------------------------------------------------------------------------

test('改**源码** → 键必变（否则改一行图不变）', () => {
  const before = base();
  const after = base({ source: 'graph TD\n  A --> C' });
  assert.notEqual(before.source, after.source, '夹具自检：源码没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('改**主题** → 键必变（否则换主题后还是旧配色）', () => {
  const before = base({ theme: 'light' });
  const after = base({ theme: 'dark' });
  assert.notEqual(before.theme, after.theme, '夹具自检：主题没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('改**宽度** → 键必变（否则不同宽度复用同一张图、排版错位）', () => {
  const before = base({ width: 800 });
  const after = base({ width: 864 });
  assert.notEqual(before.width, after.width, '夹具自检：宽度没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('改**高度** → 键必变', () => {
  const before = base({ height: 600 });
  const after = base({ height: 700 });
  assert.notEqual(before.height, after.height, '夹具自检：高度没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('改**引擎** → 键必变（否则换引擎后拿到另一个引擎的图）', () => {
  const before = base({ engine: 'mermaid' });
  const after = base({ engine: 'echarts' });
  assert.notEqual(before.engine, after.engine, '夹具自检：引擎没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('改**引擎版本** → 键必变（否则升级引擎后用户看到的还是旧图）', () => {
  const before = base({ engineVersion: '11.4.1' });
  const after = base({ engineVersion: '11.5.0' });
  assert.notEqual(before.engineVersion, after.engineVersion, '夹具自检：版本没改掉');
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

test('四个维度同时改 → 键当然变（且不是"只有一维在起作用"的巧合）', () => {
  const before = base();
  const after = base({ source: 'x', theme: 'dark', width: 1, height: 2, engine: 'chartjs', engineVersion: 'v2' });
  assert.notEqual(graphCacheKey(before), graphCacheKey(after));
});

// ---------------------------------------------------------------------------
// 单射（拼接而不是哈希的全部意义）
// ---------------------------------------------------------------------------

test('两个**长度相同**但内容不同的源码 → 键不同', () => {
  // 长度相同这条很关键：长度前缀只用来消歧字段边界，**不是**内容的一部分判据。
  // 若实现是"用长度当键"，这条会红。
  const a = base({ source: 'graph TD\nA-->B' });
  const b = base({ source: 'graph TD\nA-->C' });
  assert.equal(a.source.length, b.source.length, '夹具自检：两条源码长度应当相同');
  assert.notEqual(graphCacheKey(a), graphCacheKey(b));
});

test('源码里**含分隔符**也不会撞键（对抗用例）', () => {
  // 这是"用 `\u0000` 分隔 + 源码前先放长度"这套设计唯一要防的东西。
  // 构造：两条源码长度相同、分隔符位置不同 —— 若长度前缀没了，字段边界就会歧义。
  const a = base({ source: `a${GRAPH_CACHE_KEY_SEPARATOR}b` });
  const b = base({ source: `ab${GRAPH_CACHE_KEY_SEPARATOR}` });
  assert.equal(a.source.length, b.source.length, '夹具自检：两条源码长度应当相同');
  assert.notEqual(graphCacheKey(a), graphCacheKey(b));

  // 再构造一条更刁的：源码整体就是"另一条源码 + 分隔符 + 另一组字段值"。
  // 长度前缀让字段 6（长度）与字段 7（源码）的边界永远无歧义。
  const evil = base({ source: `x${GRAPH_CACHE_KEY_SEPARATOR}1${GRAPH_CACHE_KEY_SEPARATOR}dark` });
  const innocent = base({ source: 'x', theme: 'dark' });
  assert.notEqual(graphCacheKey(evil), graphCacheKey(innocent));
});

test('空源码是合法的（围栏里什么都没有）', () => {
  const key = graphCacheKey(base({ source: '' }));
  assert.ok(key.length > 0);
  assert.notEqual(key, graphCacheKey(base({ source: ' ' })), '空串与一个空格不该同键');
});

test('空版本号是合法的（测试替身），且不与别的版本撞', () => {
  const empty = graphCacheKey(base({ engineVersion: '' }));
  assert.ok(empty.length > 0);
  assert.notEqual(empty, graphCacheKey(base({ engineVersion: '0' })));
});

// ---------------------------------------------------------------------------
// 非有限宽高：抛，不是夹取
// ---------------------------------------------------------------------------

test('非有限宽高一律抛（夹取会让不同宽度的图共用一个键）', () => {
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => graphCacheKey(base({ width: bad })), GraphCacheKeyError, `width=${bad} 应当抛`);
    assert.throws(() => graphCacheKey(base({ height: bad })), GraphCacheKeyError, `height=${bad} 应当抛`);
  }
});

test('负数宽高抛（量出来负数是调用方的 bug，不是"当 0 处理"）', () => {
  assert.throws(() => graphCacheKey(base({ width: -1 })), GraphCacheKeyError);
  assert.throws(() => graphCacheKey(base({ height: -0.5 })), GraphCacheKeyError);
});

test('零宽高是合法的（容器还没布局完）', () => {
  const key = graphCacheKey(base({ width: 0, height: 0 }));
  assert.ok(key.length > 0);
});

test('抛出的错误点名了是哪一个字段（排查时不用猜）', () => {
  assert.throws(() => graphCacheKey(base({ width: Number.NaN })), /width/);
  assert.throws(() => graphCacheKey(base({ height: Number.NaN })), /height/);
});

// ---------------------------------------------------------------------------
// 取整：杀掉亚像素抖动，不做分桶
// ---------------------------------------------------------------------------

test('亚像素抖动不产生新键（getBoundingClientRect 给的是小数）', () => {
  // 同一套布局反复量出来可能差最后几位；不取整的话缓存**永远不命中**，
  // 而"为什么没命中"没人查得出来。
  assert.equal(graphCacheKey(base({ width: 800.4 })), graphCacheKey(base({ width: 800.2 })));
  assert.equal(graphCacheKey(base({ height: 600.4999999 })), graphCacheKey(base({ height: 600.4 })));
});

test('整像素之差**会**产生新键（没被取整偷偷变成分桶）', () => {
  // 反向断言：上一条若把宽度直接丢掉（或夹成常数）也能过。
  assert.notEqual(graphCacheKey(base({ width: 800.4 })), graphCacheKey(base({ width: 801.4 })));
  assert.notEqual(graphCacheKey(base({ height: 600.4 })), graphCacheKey(base({ height: 601.4 })));
});

test('取整是四舍五入到最近整像素（不是截断）', () => {
  assert.equal(graphCacheKey(base({ width: 800.6 })), graphCacheKey(base({ width: 801 })));
  assert.equal(graphCacheKey(base({ width: 800.4 })), graphCacheKey(base({ width: 800 })));
});
