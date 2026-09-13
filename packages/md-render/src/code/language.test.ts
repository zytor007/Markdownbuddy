/**
 * 语言标识归一化的测试。
 *
 * 守三件事：
 * 1. **未知语言不许被改写成 `plaintext`** —— 那是"内容悄悄变了"。
 * 2. **幂等** —— 别名的环 / 链会让"缓存住的 id"与"现算的 id"分叉。
 * 3. **别名表自洽** —— 每个值都必须是规范名，且规范名自己归一后还是自己。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  canonicalLanguages,
  isKnownLanguage,
  LANGUAGE_ALIASES,
  normalizeLanguage,
  PLAIN_TEXT,
} from './language.ts';

// ---------------------------------------------------------------------------
// 无语言 / 纯文本
// ---------------------------------------------------------------------------

test('无语言的各种写法都归到 PLAIN_TEXT', () => {
  for (const raw of [undefined, null, '', '   ', '\t\n', 'text', 'TEXT', 'txt', 'plain', 'plaintext', 'none', '-']) {
    assert.equal(normalizeLanguage(raw as string | undefined), PLAIN_TEXT, `${String(raw)} 应当归到纯文本`);
  }
});

test('PLAIN_TEXT 本身就是规范名（归一它得到它自己）', () => {
  assert.equal(normalizeLanguage(PLAIN_TEXT), PLAIN_TEXT);
  assert.ok(isKnownLanguage(PLAIN_TEXT));
});

// ---------------------------------------------------------------------------
// 别名
// ---------------------------------------------------------------------------

test('有共识的缩写映射到规范名', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['rs', 'rust'],
    ['js', 'javascript'],
    ['mjs', 'javascript'],
    ['cjs', 'javascript'],
    ['ts', 'typescript'],
    ['py', 'python'],
    ['python3', 'python'],
    ['sh', 'bash'],
    ['zsh', 'bash'],
    ['shell', 'bash'],
    ['yml', 'yaml'],
    ['md', 'markdown'],
    ['c++', 'cpp'],
    ['cc', 'cpp'],
    ['c#', 'csharp'],
    ['cs', 'csharp'],
    ['htm', 'html'],
    ['gql', 'graphql'],
    ['patch', 'diff'],
    ['mmd', 'mermaid'],
  ];

  for (const [raw, expected] of cases) {
    assert.equal(normalizeLanguage(raw), expected, `${raw} 应当映射到 ${expected}`);
  }
});

test('大小写不敏感', () => {
  for (const raw of ['Rust', 'RUST', 'RuSt', 'TypeScript', 'C++', 'JSON']) {
    assert.equal(normalizeLanguage(raw), normalizeLanguage(raw.toLowerCase()));
  }
});

test('info string 后面的额外词不影响语言判定', () => {
  // markdown-it 的 info 可以是 ```js {1,3-5}，语言取第一个词。
  assert.equal(normalizeLanguage('js {1,3-5}'), 'javascript');
  assert.equal(normalizeLanguage('rust no_run'), 'rust');
  assert.equal(normalizeLanguage('  ts   extra   words  '), 'typescript');
});

test('Pandoc / kramdown 的 {.lang} 写法', () => {
  assert.equal(normalizeLanguage('{.rust}'), 'rust');
  assert.equal(normalizeLanguage('{.rust .numberLines}'), 'rust');
  assert.equal(normalizeLanguage('{.c++ .foo}'), 'cpp');
  // 花括号里没有 class → 纯文本，而不是把 `{}` 当语言名。
  assert.equal(normalizeLanguage('{}'), PLAIN_TEXT);
  assert.equal(normalizeLanguage('{.}'), PLAIN_TEXT);
  assert.equal(normalizeLanguage('{'), PLAIN_TEXT);
});

test('直接喂 class 属性的 language- 前缀也认', () => {
  assert.equal(normalizeLanguage('language-rust'), 'rust');
  assert.equal(normalizeLanguage('language-Rust'), 'rust');
  assert.equal(normalizeLanguage('language-'), PLAIN_TEXT);
  assert.equal(normalizeLanguage('language-  '), PLAIN_TEXT);
});

// ---------------------------------------------------------------------------
// 未知语言：保留原文，不许被改写
// ---------------------------------------------------------------------------

test('未知语言原样保留，且不等于 PLAIN_TEXT', () => {
  // 这条是头注那句话的可执行版本：标签要留给 UI 显示。
  for (const raw of ['brainfuck', 'myLang', 'FooBar-2024', 'zzz']) {
    const normalized = normalizeLanguage(raw);
    assert.notEqual(normalized, PLAIN_TEXT, `${raw} 不许被改写成纯文本`);
    assert.equal(normalized, raw.toLowerCase());
    assert.equal(isKnownLanguage(normalized), false, `${raw} 不该被当作已知语言`);
  }
});

test('未知语言也走大小写归一（缓存键要稳定）', () => {
  assert.equal(normalizeLanguage('BrainFuck'), normalizeLanguage('brainfuck'));
});

// ---------------------------------------------------------------------------
// 幂等 —— 别名表的环 / 链会被这一组抓出来
// ---------------------------------------------------------------------------

test('归一化是幂等的（对别名表的每一个键）', () => {
  // 遍历整张表而不是手抄几个键：将来加了新别名，这条自动覆盖。
  // 若出现 `rs → sh` 而 `sh → bash` 这类链，第一次得 `sh`、第二次得 `bash`，
  // 这里会红 —— 而症状在线上是"缓存的 id 与现算的 id 不一致"，极难查。
  const inputs = [...Object.keys(LANGUAGE_ALIASES), ...canonicalLanguages(), PLAIN_TEXT];
  for (const input of inputs) {
    const once = normalizeLanguage(input);
    const twice = normalizeLanguage(once);
    assert.equal(twice, once, `normalizeLanguage 对 "${input}" 不幂等：${once} → ${twice}`);
  }
});

test('别名表的每个值都是规范名（没有指向中间态的链）', () => {
  for (const [key, value] of Object.entries(LANGUAGE_ALIASES)) {
    const normalized = normalizeLanguage(value);
    assert.equal(normalized, value, `别名 ${key} → ${value}，但 ${value} 归一后变成 ${normalized}`);
  }
});

test('每个规范名自己归一后还是自己', () => {
  for (const language of canonicalLanguages()) {
    assert.equal(normalizeLanguage(language), language);
  }
});

test('canonicalLanguages 不含重复，且按字典序', () => {
  const languages = canonicalLanguages();
  assert.equal(new Set(languages).size, languages.length, '规范名有重复');
  assert.deepEqual(languages, [...languages].sort());
  assert.ok(languages.includes(PLAIN_TEXT));
});

test('isKnownLanguage 认别名也认规范名', () => {
  assert.equal(isKnownLanguage('rs'), true, '别名也算认得');
  assert.equal(isKnownLanguage('rust'), true);
  assert.equal(isKnownLanguage('RUST'), true);
  assert.equal(isKnownLanguage('brainfuck'), false);
});
