import test from 'node:test';
import assert from 'node:assert/strict';
import { cachedResults, findResultsOf, indexInSlices } from './findIndex.ts';
import { sourceBlock } from './documentSession.ts';

test('index is immutable per render and checks cancellation before publishing results', async () => {
  const blocks = ['⭐️😀中文', '甲'.repeat(300)];
  const indexed = await indexInSlices('甲', blocks, () => true);
  assert.equal(indexed?.hits.length, 300);
  assert.equal(findResultsOf('甲', blocks), indexed);
  assert.equal(cachedResults('甲', [...blocks]), null);
  assert.equal(await indexInSlices('中', blocks, () => false), null);
  assert.equal(cachedResults('中', blocks), null);
  assert.equal(findResultsOf('中', blocks).hits[0]?.start, 3);
});

test('the nearest source block survives gaps, generated nodes and end of document', () => {
  const ranges = [{ from: 0, to: 8 }, { from: 10, to: 15 }, null, { from: 20, to: 45 }];
  assert.deepEqual([0, 8, 11, 19, 22, 45].map(offset => sourceBlock(ranges, offset)), [0, 0, 1, 1, 3, 3]);
});

test('a single huge paragraph can be cancelled and never publishes a partial index', async () => {
  let checks = 0;
  const blocks = ['a'.repeat(350_000)];
  const found = await indexInSlices('xyz', blocks, () => ++checks === 1);
  assert.equal(found, null);
  assert.equal(cachedResults('xyz', blocks), null);
});

test('sliced indexing preserves whole words, Unicode and non-overlap at a chunk boundary', async () => {
  const blocks = ['a'.repeat(16383) + '😀K中kk😀K中' + 'ab'.repeat(32000)];
  for (const query of ['😀k中', 'aba', '中', 'K']) {
    assert.deepEqual(await indexInSlices(query, blocks, () => true), findResultsOf(query, [...blocks]));
  }
});

test('mixed ASCII, surrogate pairs and repeated literals keep code point offsets', async () => {
  const blocks = ['WATER Water water', '水水水', '🪶水水', 'lake 水 Water', 'WATeR'.repeat(200)];
  for (const q of ['water', '水水', '🪶', '不存在', 'Water']) {
    assert.deepEqual(await indexInSlices(q, blocks, () => true), findResultsOf(q, [...blocks]));
  }
});

test('literal offsets count only valid surrogate pairs preceding a match, independently per block', async () => {
  const blocks = ['🪶第😀第第🪶', '第😀', '🚀🚀🚀', '第', '\ud800第\udc00第', '水水水𠮷水水水水', '第🪶'.repeat(5000)];
  for (const query of ['第', '水水', '不存在', '😀', '第第']) {
    assert.deepEqual(await indexInSlices(query, blocks, () => true), findResultsOf(query, [...blocks]));
  }
});

test('a stale high-hit search does not poison the next query', async () => {
  const blocks = Array.from({ length: 50 }, () => '甲'.repeat(1000));
  let current = true;
  const pending = indexInSlices('甲', blocks, () => current);
  current = false;
  const result = await indexInSlices('乙', blocks, () => true);
  assert.equal((await pending), null);
  assert.equal(cachedResults('甲', blocks), null);
  assert.deepEqual(result, { hits: [], truncated: false });
});

test('ASCII search in mixed paragraphs keeps original code point offsets and case semantics', async () => {
  const blocks = ['标题🪶ABCabc', '中İABc', 'Kk🪶K', '𠮷XYZ xyz', 'iİi', '中文ASCII'.repeat(2000)];
  for (const q of ['Abc', 'k', 'i', 'xyz', 'ascii', 'ABCABC', 'no-match']) {
    assert.deepEqual(await indexInSlices(q, blocks, () => true), findResultsOf(q, [...blocks]));
  }
});

test('mixed Han and Latin searches preserve code point offsets and per-character folding', async () => {
  const blocks = ['🎵甲ABC甲abc', 'İ甲ABC', '水Kk', '㐀A😀㐀a', 'ΑσοΣ中', '中A'.repeat(9000)];
  for (const q of ['甲aBc', '水K', '㐀a', 'Σ中', '中a', '中A中A', '中文NoMatch']) {
    assert.deepEqual(await indexInSlices(q, blocks, () => true), findResultsOf(q, [...blocks]));
  }
});
