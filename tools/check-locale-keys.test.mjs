/**
 * 语言表门禁的测试 —— 守的是"**门禁本身有牙**"。
 *
 * 一条门禁最坏的失效形态不是"漏报一条"，而是**它根本没在比**：路径写错、集合取空、
 * 或者两张表都被同一个错误构造喂饱，于是它在 CI 上的绿与"真的一模一样"长得没有区别。
 * 所以下面每一条都在造一个**必须红**的输入，并要求它红在正确的那一项上。
 *
 * ⚠️ 这里**不**验"两张真表是否对齐"——那是门禁自己跑一遍的事（`pnpm test:tools` 会跑）。
 * 这里验的是"喂给它不齐的两张表，它会不会红、红在哪"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  compareTables,
  expectedKeys,
  placeholdersOf,
} from './check-locale-keys.mjs';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 造一张表（键 → 模板）。 */
const table = (entries) => Object.fromEntries(entries);

/** 造一组"语言 → 表"。 */
const tables = (...pairs) => pairs.map(([id, entries]) => ({ id, table: table(entries) }));

const EXPECTED = new Set(['a.one', 'a.two', 'a.three']);

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：真源那一侧非空、无重复，且下面用的键确实都在里面', () => {
  const { keys, duplicates } = expectedKeys();
  assert.ok(keys.size > 100, `登记的键只有 ${String(keys.size)} 条 —— 真源没读进来？`);
  assert.deepEqual(duplicates, [], '登记表里有重复的键值，集合会少成员');
  // 名字另写死一次（工作约定 18）：只比 `keys.size` 的话，真源被掏空也能绿。
  assert.ok(keys.has('copy.idle'), '`copy.idle` 不在登记表里 —— 真源换了？');
  assert.ok(keys.has('graph.note.engineThrew'), '图块那张表没并进来');
});

test('夹具自检：造出来的键集合是给下面用的那三个', () => {
  assert.equal(EXPECTED.size, 3);
  for (const key of EXPECTED) {
    assert.ok(typeof key === 'string' && key.includes('.'), key);
  }
});

// ---------------------------------------------------------------------------
// 占位符抽取
// ---------------------------------------------------------------------------

test('占位符名字：抽得出、去重、排序', () => {
  assert.deepEqual(placeholdersOf('{a} 与 {b} 与 {a}'), ['a', 'b']);
  assert.deepEqual(placeholdersOf('没有占位符'), []);
  // 排序是有意的：`compareTables` 靠拼串比集合，不排序的话 `{a}{b}` 与 `{b}{a}`
  // 会被判成不同（那是对的），但同一集合的两种书写顺序会被判成不同（那是错的）。
  assert.deepEqual(placeholdersOf('{b} {a}'), ['a', 'b']);
});

test('⚠️ 只认 `[a-zA-Z0-9_]` —— 别的写法不算占位符（与 `message.ts` 同一个正则）', () => {
  // 这几条是**故意不认**的：认了就等于把"翻译"变成"写一个小模板引擎"。
  assert.deepEqual(placeholdersOf('{a-b}'), []);
  assert.deepEqual(placeholdersOf('{a.b}'), []);
  assert.deepEqual(placeholdersOf('{ a }'), []);
  assert.deepEqual(placeholdersOf('{{a}}'), ['a']);
  assert.deepEqual(placeholdersOf('{a'), []);
});

// ---------------------------------------------------------------------------
// 键集合：双向
// ---------------------------------------------------------------------------

test('两张表齐 ⇒ 零问题', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '一'], ['a.two', '二'], ['a.three', '三']]],
      ['en-US', [['a.one', 'one'], ['a.two', 'two'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.deepEqual(problems, []);
});

test('⚠️ 缺一条键 ⇒ 红，而且红在"缺"那一项上', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '一'], ['a.two', '二'], ['a.three', '三']]],
      ['en-US', [['a.one', 'one'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.equal(problems.length, 1, `应当恰好一条问题，实得 ${JSON.stringify(problems)}`);
  assert.equal(problems[0].kind, 'missing');
  assert.equal(problems[0].id, 'en-US');
  assert.equal(problems[0].key, 'a.two');
});

test('⚠️ 多一条键 ⇒ 红（多出来的键没人会查，它让"覆盖了多少"失真）', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '一'], ['a.two', '二'], ['a.three', '三'], ['a.ghost', '鬼']]],
      ['en-US', [['a.one', 'one'], ['a.two', 'two'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].kind, 'extra');
  assert.equal(problems[0].id, 'zh-CN');
  assert.equal(problems[0].key, 'a.ghost');
});

test('两边各缺不同的一条 ⇒ 两条都报出来（不短路）', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '一'], ['a.two', '二']]],
      ['en-US', [['a.one', 'one'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.deepEqual(
    problems.map((p) => `${p.kind}:${p.id}:${p.key}`).sort(),
    ['missing:en-US:a.two', 'missing:zh-CN:a.three'],
  );
});

// ---------------------------------------------------------------------------
// 占位符：逐条比
// ---------------------------------------------------------------------------

test('⚠️ 占位符名字两边写岔 ⇒ 红（屏幕上会直接露出 `{count}`）', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '还有 {count} 行'], ['a.two', '二'], ['a.three', '三']]],
      ['en-US', [['a.one', 'still {n} lines'], ['a.two', 'two'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].kind, 'placeholder');
  assert.equal(problems[0].key, 'a.one');
  assert.match(problems[0].message, /count/);
  assert.match(problems[0].message, /n/);
});

test('⚠️ 一边有占位符、另一边写成死字 ⇒ 也算岔', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '还有 {count} 行'], ['a.two', '二'], ['a.three', '三']]],
      ['en-US', [['a.one', 'some lines left'], ['a.two', 'two'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].kind, 'placeholder');
});

test('同一集合、书写顺序不同 ⇒ **不**算问题（集合比的是集合）', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '{b} 在 {a} 之前'], ['a.two', '二'], ['a.three', '三']]],
      ['en-US', [['a.one', '{a} after {b}'], ['a.two', 'two'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  assert.deepEqual(problems, []);
});

// ---------------------------------------------------------------------------
// 门禁自身的两个"恒真"口子
// ---------------------------------------------------------------------------

test('⚠️ 只有一张表 ⇒ 直接报夹具问题（一张表时"两边一样"恒真）', () => {
  const problems = compareTables(
    tables(['zh-CN', [['a.one', '一'], ['a.two', '二'], ['a.three', '三']]]),
    EXPECTED,
  );
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.equal(problems[0].kind, 'fixture');
});

test('⚠️ 真源为空 ⇒ 夹具问题（空集合下"缺与多"都查不出来）', () => {
  const problems = compareTables(
    tables(['zh-CN', []], ['en-US', []]),
    new Set(),
  );
  // 两张空表对空真源：一条 missing/extra 都不会有 —— 这正是"门禁恒真"的形状，
  // 所以 `main()` 里那条"键是空的"必须先拦住它。这里钉的是 `compareTables` 的边界行为。
  assert.deepEqual(problems, []);
});

test('夹具自检：`compareTables` 不吞掉任何一条问题（条数 = 缺 + 多 + 占位符）', () => {
  const problems = compareTables(
    tables(
      ['zh-CN', [['a.one', '一'], ['a.two', '二'], ['a.ghost', '鬼']]],
      ['en-US', [['a.one', 'one {x}'], ['a.three', 'three']]],
    ),
    EXPECTED,
  );
  const kinds = problems.map((p) => p.kind).sort();
  assert.deepEqual(kinds, ['extra', 'missing', 'missing', 'placeholder'], JSON.stringify(problems));
});
