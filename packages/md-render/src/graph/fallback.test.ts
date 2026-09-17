/**
 * 图块降级模型的测试。
 *
 * 这一层只有一条产品承诺：**失败时用户看到的是一块可读的源码，加一行小字**。
 * 所以判据也围绕它，而且必须带**反向断言**（工作约定 3 / 15）：
 *
 * * `source` 与传进来的**是同一个值** —— 只断言"有 source 字段"是不够的，
 *   "降级成空块"也能过。这条守的是红线 14 的"降级要**主动写回源码**"。
 * * `kind` 恒为 `'source'`，**没有 `'error'` 这个取值** —— §4.5 明说不许红色报错框。
 * * 文案是**可翻译的键**而不是写死的中文（T12 的 i18n 不再需要改渲染核心）。
 * * 多条失败时取**第一条** —— 取最后一条 / 取第一条能过的那条用例要能区分开。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_FAILURE_REASONS,
  GRAPH_NOTE_KEYS,
  graphFallback,
  type GraphFailure,
  type GraphFailureReason,
} from './fallback.ts';

/** 造一条失败记录。 */
function failure(reason: GraphFailureReason, detail = '细节'): GraphFailure {
  return { engine: 'mermaid', reason, detail };
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：失败原因是可枚举的非空列表，且无重复', () => {
  // 这张表若空 / 有重复，下面那些穷举用例会跑 0 次或重复跑而全绿。
  assert.ok(GRAPH_FAILURE_REASONS.length >= 5, `只有 ${GRAPH_FAILURE_REASONS.length} 个原因，夹具没造出来`);
  assert.equal(new Set(GRAPH_FAILURE_REASONS).size, GRAPH_FAILURE_REASONS.length, '失败原因有重复');
});

test('夹具自检：原因集合**逐个写死**（表与文案一起少一个也要红）', () => {
  // 穷举只能证明"表里的每个都有文案"，证明不了"表里没少东西"：
  // 有人同时删掉一个原因和它的文案键，穷举会**照样全绿**（工作约定 18：
  // 测试引用常量时，常量的值要另写死一次）。
  assert.deepEqual([...GRAPH_FAILURE_REASONS].sort(), [
    'bad-config',
    'empty-output',
    'engine-missing',
    'engine-threw',
    'error-marker',
    'not-svg',
  ]);
});

// ---------------------------------------------------------------------------
// 文案键：覆盖 + 唯一
// ---------------------------------------------------------------------------

test('每个失败原因都有文案键（穷举，漏一个就红）', () => {
  for (const reason of GRAPH_FAILURE_REASONS) {
    const key = GRAPH_NOTE_KEYS[reason];
    assert.equal(typeof key, 'string', `${reason} 没有文案键`);
    assert.ok(key.length > 0, `${reason} 的文案键是空串`);
  }
});

test('文案键两两不同（两个原因共用一个键 = 用户看到错的那句话）', () => {
  const keys = GRAPH_FAILURE_REASONS.map((reason) => GRAPH_NOTE_KEYS[reason]);
  assert.equal(new Set(keys).size, keys.length, `文案键有重复：${keys.join(' / ')}`);
});

test('文案键带命名空间前缀（应用层的语言表按前缀分组，不会与别处的键撞）', () => {
  for (const reason of GRAPH_FAILURE_REASONS) {
    assert.match(GRAPH_NOTE_KEYS[reason], /^graph\.note\./, `${reason} 的文案键缺前缀`);
  }
});

// ---------------------------------------------------------------------------
// 降级结果本身
// ---------------------------------------------------------------------------

test('降级结果是**源码块**，源码字面文本原样还在（反向断言）', () => {
  const source = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]';
  const result = graphFallback({ language: 'mermaid', source, failures: [failure('engine-threw')] });

  assert.equal(result.kind, 'source');
  assert.equal(result.source, source, '降级必须把**原文**带出来 —— 红线 14：主动写回源码');
  assert.ok(result.source.includes('A[开始]'), '源码的字面文本必须还在（不是空块、不是转义过的）');
  assert.ok(result.source.includes('B{判断}'));
});

test('没有 `error` 这个 kind（§4.5：绝不显示红色报错框）', () => {
  // 反向断言：把 kind 断言成 `'source'` 而不是"不是 undefined"。
  // 若哪天有人加了 `kind: 'error'` 分支，这条会红。
  const result = graphFallback({ language: 'mermaid', source: 'x', failures: [failure('engine-threw')] });
  assert.deepEqual(Object.keys(result).sort(), ['kind', 'language', 'note', 'source']);
  assert.equal(result.kind, 'source');
});

test('语言标签**原样**（用户写 `mmd` 就显示 `mmd`，与代码块同一条口径）', () => {
  for (const language of ['mmd', 'Mermaid', '{.mermaid}', 'chart']) {
    const result = graphFallback({ language, source: 'x', failures: [failure('engine-threw')] });
    assert.equal(result.language, language, '降级不许把语言改写成归一化后的名字');
  }
});

test('空源码照常降级，不返回 null / 不抛（围栏里什么都没有也要有块）', () => {
  const result = graphFallback({ language: 'mermaid', source: '', failures: [failure('empty-output')] });
  assert.equal(result.kind, 'source');
  assert.equal(result.source, '');
});

test('源码的空白**原样保留**（降级不许顺手 trim / 规范行尾）', () => {
  // "看起来对但错了"的典型：`source.trim()` 能过上面所有用例，而它会**改内容**。
  // 用户围栏里的首尾空行是文档的一部分，降级块里必须一模一样。
  const source = '\n\n  graph TD\n    A --> B\n\n';
  const result = graphFallback({ language: 'mermaid', source, failures: [failure('engine-threw')] });
  assert.equal(result.source, source, '首尾空白被改掉了');
  assert.equal(result.source.length, source.length);
  assert.ok(result.source.startsWith('\n\n'), '前导空行丢了');
  assert.ok(result.source.endsWith('\n\n'), '尾随空行丢了');
});

// ---------------------------------------------------------------------------
// 文案键的选择：按原因
// ---------------------------------------------------------------------------

test('每个原因都映射到它自己的文案键', () => {
  for (const reason of GRAPH_FAILURE_REASONS) {
    const result = graphFallback({ language: 'mermaid', source: 'x', failures: [failure(reason)] });
    assert.equal(result.note.key, GRAPH_NOTE_KEYS[reason], `${reason} 选了别的文案键`);
  }
});

test('一条失败记录都没有 → `engine-missing`（不是"其它"那个口袋）', () => {
  const result = graphFallback({ language: 'mermaid', source: 'x', failures: [] });
  assert.equal(result.note.key, GRAPH_NOTE_KEYS['engine-missing']);
  assert.equal(result.note.params.engine, '', '没有引擎时参数是空串，不是 "undefined"');
});

// ---------------------------------------------------------------------------
// 取第一条（顺序敏感）
// ---------------------------------------------------------------------------

test('多条失败时取**第一条**（顺序反过来，文案跟着变）', () => {
  const thrown = failure('engine-threw', '第一个');
  const notSvg = failure('not-svg', '第二个');

  const first = graphFallback({ language: 'mermaid', source: 'x', failures: [thrown, notSvg] });
  const reversed = graphFallback({ language: 'mermaid', source: 'x', failures: [notSvg, thrown] });

  assert.equal(first.note.key, GRAPH_NOTE_KEYS['engine-threw']);
  assert.equal(reversed.note.key, GRAPH_NOTE_KEYS['not-svg']);
  // 夹具自检：两个键真的不同，否则上面两条断言恒真。
  assert.notEqual(first.note.key, reversed.note.key, '夹具自检：两个原因的文案键应当不同');
});

test('参数来自**那一条**失败记录（不是随便挑一条的）', () => {
  const result = graphFallback({
    language: 'mermaid',
    source: 'x',
    failures: [
      { engine: 'echarts', reason: 'engine-threw', detail: '第一条的细节' },
      { engine: 'mermaid', reason: 'not-svg', detail: '第二条的细节' },
    ],
  });
  assert.equal(result.note.params.engine, 'echarts');
  assert.equal(result.note.params.detail, '第一条的细节');
});

test('引擎是 null 时参数是空串（不许出现字面 "null"）', () => {
  const result = graphFallback({
    language: 'mermaid',
    source: 'x',
    failures: [{ engine: null, reason: 'engine-threw', detail: 'd' }],
  });
  assert.equal(result.note.params.engine, '');
  assert.ok(!JSON.stringify(result.note.params).includes('null'), '参数里不许出现字面 "null"');
});

test('文案里没有写死的中文（i18n 债不在这里）', () => {
  // 这条守的是"新代码不再造 T12 的债"：note 是 { key, params }，键是 ASCII 的
  // 命名空间串。若有人把 key 直接写成一句中文，这条会红。
  const result = graphFallback({ language: 'mermaid', source: 'x', failures: [failure('engine-threw')] });
  assert.match(result.note.key, /^[\x20-\x7e]+$/, `文案键必须全是可打印 ASCII，实得 ${result.note.key}`);
  assert.doesNotMatch(result.note.key, /[\u4e00-\u9fff]/, '文案键里不许有中文');
});
