/**
 * 结果缓存的测试。
 *
 * 守四类性质，每一类都对应一种**不报错但界面错**：
 *
 * 1. **存什么取什么** —— 取回来的字符串必须与存进去的逐字节相同（缓存的作用就是
 *    "省一次渲染"，取回来的东西与渲染结果不一致等于把图换了）。
 * 2. **淘汰顺序是 LRU，不是 FIFO** —— 这一条有专门的对抗用例：`limit = 2` 时
 *    `set A` → `set B` → `get A` → `set C`，LRU 淘汰 B、FIFO 淘汰 A。
 *    两者都能"跑起来"，只有断言能分出胜负。写错的表现是**热点图被反复淘汰**，
 *    界面上只是"图渲染得慢一点"，查不到原因。
 * 3. **上限是配置错误就抛** —— `limit = 0` 会让缓存永远存不住东西。
 * 4. **`clear()` 不动命中统计** —— 统计是诊断数据，换主题时正要看它。
 *
 * 另外两条"别做多余的事"：缓存**不**对键做任何规范化（`trim` / 小写化会让两张
 * 不同的图撞成一条），**不**把空串当成未命中。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGraphResultCache, DEFAULT_GRAPH_CACHE_LIMIT } from './cache.ts';

/** 一条像样的 SVG。用真字符串而不是 `'x'`：免得"取回来的东西被截断"看不出来。 */
const SVG_A = '<svg viewBox="0 0 10 10"><path d="M0 0" /></svg>';
const SVG_B = '<svg viewBox="0 0 20 20"><path d="M1 1" /></svg>';
const SVG_C = '<svg viewBox="0 0 30 30"><path d="M2 2" /></svg>';

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：三条夹具互不相同，且都不是空串', () => {
  assert.notEqual(SVG_A, SVG_B);
  assert.notEqual(SVG_B, SVG_C);
  assert.notEqual(SVG_A, SVG_C);
  for (const svg of [SVG_A, SVG_B, SVG_C]) {
    assert.notEqual(svg, '', '夹具本身是空串的话，下面"空串不是未命中"那条就验不出东西');
  }
});

test('夹具自检：新缓存是空的、零命中零未命中', () => {
  const cache = createGraphResultCache(4);
  assert.equal(cache.size, 0);
  assert.equal(cache.hits, 0);
  assert.equal(cache.misses, 0);
});

// ---------------------------------------------------------------------------
// 存什么取什么
// ---------------------------------------------------------------------------

test('存进去再取出来，逐字节相同', () => {
  const cache = createGraphResultCache(4);
  cache.set('k', SVG_A);
  assert.equal(cache.get('k'), SVG_A);
  assert.equal(cache.size, 1);
});

test('没存过的键取回 null，并记一次未命中', () => {
  const cache = createGraphResultCache(4);
  assert.equal(cache.get('没有这个键'), null);
  assert.equal(cache.misses, 1);
  assert.equal(cache.hits, 0, '未命中不该同时算成命中');
  assert.equal(cache.size, 0, '未命中不该往缓存里塞东西');
});

test('命中记一次命中、不记未命中', () => {
  const cache = createGraphResultCache(4);
  cache.set('k', SVG_A);
  cache.get('k');
  cache.get('k');
  assert.equal(cache.hits, 2);
  assert.equal(cache.misses, 0);
});

test('空串是**合法的缓存值**，不是未命中（判据必须判 undefined，不能判 falsy）', () => {
  const cache = createGraphResultCache(4);
  cache.set('k', '');
  const before = cache.misses;

  assert.equal(cache.get('k'), '', '空串被当成了未命中 —— 判据写成了 falsy 判断');
  assert.equal(cache.misses, before, '空串命中却记了一次未命中');
  assert.equal(cache.hits, 1);
});

test('同键覆盖：条目数不变，取回的是后写的那一份', () => {
  const cache = createGraphResultCache(4);
  cache.set('k', SVG_A);
  cache.set('k', SVG_B);

  assert.equal(cache.size, 1, '覆盖写多出一条 —— 插入位置那一处没先删');
  assert.equal(cache.get('k'), SVG_B);
});

test('缓存**不**对键做任何规范化：只差一个空格的两个键是两条', () => {
  const cache = createGraphResultCache(4);
  cache.set('k', SVG_A);
  cache.set('k ', SVG_B);

  assert.equal(cache.size, 2, '键被规范化了（trim / 小写化）—— 那会让两张不同的图撞成一条');
  assert.equal(cache.get('k'), SVG_A);
  assert.equal(cache.get('k '), SVG_B);
});

// ---------------------------------------------------------------------------
// 淘汰：LRU，不是 FIFO
// ---------------------------------------------------------------------------

test('超过上限时淘汰**最久没用过**的那条（LRU）', () => {
  const cache = createGraphResultCache(2);
  cache.set('a', SVG_A);
  cache.set('b', SVG_B);
  // 让 a 变成"最近用过"。FIFO 会忽略这一步、照样先淘汰 a。
  assert.equal(cache.get('a'), SVG_A);

  cache.set('c', SVG_C);

  assert.equal(cache.size, 2);
  assert.equal(cache.get('b'), null, '被淘汰的应当是 b（最久没用过）；淘汰了 a 说明这是 FIFO');
  assert.equal(cache.get('a'), SVG_A, '热点条目 a 被淘汰了 —— 命中时没把它挪到末尾');
  assert.equal(cache.get('c'), SVG_C);
});

test('覆盖写入会刷新"最近用过"的位置', () => {
  const cache = createGraphResultCache(2);
  cache.set('a', SVG_A);
  cache.set('b', SVG_B);
  // 重写 a：它应当是最近用过的那个。`Map.set` 对已存在的键**不改变插入位置**，
  // 所以这里没先删的话，a 仍然停在最前面、下一个就被淘汰。
  cache.set('a', SVG_C);

  cache.set('c', SVG_C);

  assert.equal(cache.get('a'), SVG_C, '重写过的条目被淘汰了 —— 覆盖写入没刷新 LRU 位置');
  assert.equal(cache.get('b'), null);
});

test('上限就是能存的条数：默认上限下第 N+1 条进来时恰好淘汰一条', () => {
  const cache = createGraphResultCache();
  for (let index = 0; index < DEFAULT_GRAPH_CACHE_LIMIT; index += 1) {
    cache.set(`k${String(index)}`, SVG_A);
  }
  assert.equal(cache.size, DEFAULT_GRAPH_CACHE_LIMIT, '还没到上限就开始淘汰了');

  cache.set('最后一条', SVG_B);
  assert.equal(cache.size, DEFAULT_GRAPH_CACHE_LIMIT);
  assert.equal(cache.get('k0'), null, '最久没用过的 k0 应当被淘汰');
  assert.equal(cache.get('最后一条'), SVG_B);
});

// ---------------------------------------------------------------------------
// 配置错误：上限
// ---------------------------------------------------------------------------

test('上限非正 / 非整数一律抛（0 会让缓存永远存不住东西）', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createGraphResultCache(bad), RangeError, `limit=${String(bad)} 应当抛`);
  }
});

test('上限 1 是合法的（最窄但可用）', () => {
  const cache = createGraphResultCache(1);
  cache.set('a', SVG_A);
  cache.set('b', SVG_B);
  assert.equal(cache.size, 1);
  assert.equal(cache.get('a'), null);
});

// ---------------------------------------------------------------------------
// clear
// ---------------------------------------------------------------------------

test('clear 清空条目但**保留**命中统计', () => {
  const cache = createGraphResultCache(4);
  cache.set('a', SVG_A);
  cache.get('a');
  cache.get('没有');

  cache.clear();

  assert.equal(cache.size, 0, 'clear 之后还有条目');
  assert.equal(cache.get('a'), null, 'clear 之后旧条目还能命中');
  assert.equal(cache.hits, 1, 'clear 把命中次数一起抹了 —— 换主题时正要看这个数');
  assert.equal(cache.misses, 2, 'clear 把未命中次数一起抹了');
});

test('clear 之后缓存照常可用', () => {
  const cache = createGraphResultCache(2);
  cache.set('a', SVG_A);
  cache.clear();
  cache.set('b', SVG_B);

  assert.equal(cache.size, 1);
  assert.equal(cache.get('b'), SVG_B);
});
