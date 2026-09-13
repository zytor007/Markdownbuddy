/**
 * 高亮契约的测试。
 *
 * 本文件最要紧的一组是**覆盖校验**：tokenizer 切坏了（丢字符 / 重字符 /
 * 换个顺序）时，`highlight()` 必须**降级**而不是把坏 token 交出去 ——
 * 否则用户复制到的代码是坏的，而他在界面上看到的还是对的。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type CodeToken,
  checkCoverage,
  createHighlightRegistry,
  HighlightRegistryError,
  type HighlightResult,
  plainResult,
  plainTokens,
} from './highlight.ts';
import { PLAIN_TEXT } from './language.ts';

/** 一个"正确"的小 tokenizer：把整段按 `const` 关键字切开，其余原样。 */
function keywordTokenizer(source: string): readonly CodeToken[] {
  const tokens: CodeToken[] = [];
  for (const part of source.split(/(const)/)) {
    if (part === '') {
      continue;
    }
    tokens.push({ text: part, scope: part === 'const' ? 'keyword' : null });
  }
  return tokens;
}

function registryWith(name: string, tokenizer: (source: string) => readonly CodeToken[]) {
  return createHighlightRegistry([[name, tokenizer]]);
}

// ---------------------------------------------------------------------------
// 覆盖校验：这个模块的核心不变量
// ---------------------------------------------------------------------------

test('拼回来 === 源码 时校验通过', () => {
  const tokens: readonly CodeToken[] = [
    { text: 'const', scope: 'keyword' },
    { text: ' x = 1;', scope: null },
  ];

  const check = checkCoverage('const x = 1;', tokens);

  assert.equal(check.ok, true);
  assert.equal(check.joined, 'const x = 1;');
  assert.equal(check.reason, null);
});

test('空源码 + 空 token 序列算通过（两边都是空串）', () => {
  assert.equal(checkCoverage('', []).ok, true);
});

test('丢字符被抓住，且指出首个差异的位置', () => {
  // 漏掉尾换行是 tokenizer 最经典的一类 bug。
  const tokens: readonly CodeToken[] = [{ text: 'const x = 1;', scope: null }];
  const check = checkCoverage('const x = 1;\n', tokens);

  assert.equal(check.ok, false);
  assert.match(String(check.reason), /首个差异在第 12 个字符/);
});

test('多字符 / 顺序错 / 内容被替换都被抓住', () => {
  const source = 'abcdef';
  const brokenList: ReadonlyArray<readonly [string, readonly CodeToken[]]> = [
    ['多出字符', [{ text: 'abcdefg', scope: null }]],
    ['少一段', [{ text: 'abc', scope: null }, { text: 'df', scope: null }]],
    ['顺序颠倒', [{ text: 'abdc', scope: null }, { text: 'ef', scope: null }]],
    ['内容被替换', [{ text: 'abcXef', scope: null }]],
    ['大小写被改', [{ text: 'ABCDEF', scope: null }]],
  ];

  for (const [label, tokens] of brokenList) {
    assert.equal(checkCoverage(source, tokens).ok, false, `${label} 应当不通过`);
  }
});

test('形状不对的 token 序列被抓住（不许直接崩）', () => {
  const badInputs: readonly unknown[] = [
    'not an array',
    null,
    [null],
    [{ text: 42, scope: null }],
    [{ text: undefined, scope: null }],
    [{ scope: 'keyword' }],
  ];

  for (const bad of badInputs) {
    const check = checkCoverage('abc', bad as readonly CodeToken[]);
    assert.equal(check.ok, false, `${JSON.stringify(bad)} 应当不通过`);
    assert.ok(check.reason !== null && check.reason.length > 0, '不通过时必须给出理由');
  }
});

test('CJK / emoji / 制表符这些"容易切坏"的字符也能被校验出来', () => {
  const source = '中文字符🎉\t结尾\n';
  assert.equal(checkCoverage(source, plainTokens(source)).ok, true);

  // 把 emoji 的代理对切开一半 —— 拼回来就不等于源码了。
  const half = [...source];
  const broken: readonly CodeToken[] = [
    { text: half.slice(0, half.length - 2).join(''), scope: null },
    { text: '?\n', scope: null },
  ];
  assert.equal(checkCoverage(source, broken).ok, false);
});

// ---------------------------------------------------------------------------
// 降级：未知语言不抛
// ---------------------------------------------------------------------------

test('未知语言降级为纯文本，但语言标签保留原文', () => {
  const registry = createHighlightRegistry();
  const result = registry.highlight('let x = 1;', 'brainfuck');

  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'no-tokenizer');
  assert.equal(result.language, 'brainfuck', '标签不许被改写成 plaintext');
  assert.deepEqual(result.tokens, plainTokens('let x = 1;'));
});

test('显式写 text / 空语言时，降级理由是 plain-text（与"没有 tokenizer"区分开）', () => {
  const registry = createHighlightRegistry();

  assert.equal(registry.highlight('abc', 'text').degradedReason, 'plain-text');
  assert.equal(registry.highlight('abc', '').degradedReason, 'plain-text');
  assert.equal(registry.highlight('abc', 'zzz').degradedReason, 'no-tokenizer');
});

test('没有任何输入能让 highlight 抛错', () => {
  const registry = registryWith('rust', keywordTokenizer);
  const weird = ['', '{', '{.', 'language-', '-', '\u0000', 'x'.repeat(5000), PLAIN_TEXT];

  for (const language of weird) {
    assert.doesNotThrow(() => registry.highlight('const x = 1;', language), `语言「${language}」抛错了`);
  }
});

// ---------------------------------------------------------------------------
// 正常路径
// ---------------------------------------------------------------------------

test('有 tokenizer 时正常高亮，scope 被保留', () => {
  const registry = registryWith('rust', keywordTokenizer);
  const result = registry.highlight('const x = 1;', 'rust');

  assert.equal(result.degraded, false);
  assert.equal(result.degradedReason, null);
  assert.equal(result.language, 'rust');
  assert.deepEqual(result.tokens, [
    { text: 'const', scope: 'keyword' },
    { text: ' x = 1;', scope: null },
  ]);
});

test('别名也能查到 tokenizer（用 rs 查 rust 登记的那条）', () => {
  const registry = registryWith('rust', keywordTokenizer);
  const result = registry.highlight('const x = 1;', 'rs');

  assert.equal(result.degraded, false);
  assert.equal(result.language, 'rust', '结果里的 language 是规范名');
});

test('正常高亮的结果也满足覆盖校验（出口自己校验的就是它）', () => {
  const registry = registryWith('rust', keywordTokenizer);
  const source = 'const a = 1;\nconst b = 2;\n';
  const result = registry.highlight(source, 'rust');

  assert.equal(checkCoverage(source, result.tokens).ok, true);
});

// ---------------------------------------------------------------------------
// 坏 tokenizer：必须降级，不许交出坏 token
// ---------------------------------------------------------------------------

test('tokenizer 抛错时降级，且不把异常冒出去', () => {
  const registry = registryWith('boom', () => {
    throw new Error('语法没写完');
  });

  let result: HighlightResult | undefined;
  assert.doesNotThrow(() => {
    result = registry.highlight('code', 'boom');
  });

  assert.equal(result?.degraded, true);
  assert.match(String(result?.degradedReason), /tokenizer-threw/);
  assert.match(String(result?.degradedReason), /语法没写完/);
  assert.deepEqual(result?.tokens, plainTokens('code'));
});

test('tokenizer 切坏（丢字符）时**必须降级**，不许把坏 token 交出去', () => {
  // 本文件最要紧的一条。若这里返回 produced，用户复制的代码就是坏的。
  const registry = registryWith('sloppy', () => [{ text: '坏掉的', scope: null }]);
  const result = registry.highlight('原本的代码', 'sloppy');

  assert.equal(result.degraded, true);
  assert.match(String(result.degradedReason), /coverage-failed/);
  assert.deepEqual(result.tokens, plainTokens('原本的代码'), '降级后必须给出完整原文');
});

test('tokenizer 丢掉尾换行也会被降级拦住', () => {
  const registry = registryWith('noTrailingNewline', (source) => [
    { text: source.replace(/\n$/, ''), scope: null },
  ]);

  assert.equal(registry.highlight('a\nb\n', 'noTrailingNewline').degraded, true);
});

test('tokenizer 返回非数组 / 元素形状不对时降级', () => {
  const badTokenizers: ReadonlyArray<readonly [string, () => unknown]> = [
    ['返回字符串', () => 'nope'],
    ['返回 undefined', () => undefined],
    ['元素是 null', () => [null]],
    ['元素缺 text', () => [{ scope: 'keyword' }]],
    ['元素 text 不是字符串', () => [{ text: 1, scope: null }]],
  ];

  for (const [label, tokenizer] of badTokenizers) {
    const registry = registryWith('bad', tokenizer as () => readonly CodeToken[]);
    const result = registry.highlight('abc', 'bad');

    assert.equal(result.degraded, true, `${label} 应当降级`);
    assert.deepEqual(result.tokens, plainTokens('abc'), `${label} 降级后必须是纯文本`);
  }
});

test('tokenizer 返回空数组但源码非空 → 覆盖校验必须拦住', () => {
  const registry = registryWith('empty', () => []);
  const result = registry.highlight('有内容', 'empty');

  assert.equal(result.degraded, true);
  assert.deepEqual(result.tokens, plainTokens('有内容'));
});

// ---------------------------------------------------------------------------
// 注册表配置
// ---------------------------------------------------------------------------

test('重复登记同一语言当场抛错（静默覆盖查不出来）', () => {
  const registry = registryWith('rust', keywordTokenizer);

  assert.throws(
    () => registry.register('rust', keywordTokenizer),
    (error: unknown) => error instanceof HighlightRegistryError && /已经登记过/.test(error.message),
  );
});

test('别名指向同一语言时也会撞车（键被归一过）', () => {
  const registry = registryWith('rust', keywordTokenizer);

  assert.throws(
    () => registry.register('rs', keywordTokenizer),
    (error: unknown) => error instanceof HighlightRegistryError && /已经登记过/.test(error.message),
  );
});

test('不许给纯文本登记 tokenizer（那会让降级不可观测）', () => {
  const registry = createHighlightRegistry();

  assert.throws(
    () => registry.register('text', keywordTokenizer),
    (error: unknown) => error instanceof HighlightRegistryError && /降级目的地/.test(error.message),
  );
  assert.throws(() => registry.register('', keywordTokenizer), HighlightRegistryError);
});

test('登记非函数当场抛错', () => {
  const registry = createHighlightRegistry();

  assert.throws(
    () => registry.register('rust', 'not a function' as unknown as (source: string) => readonly CodeToken[]),
    (error: unknown) => error instanceof HighlightRegistryError && /不是函数/.test(error.message),
  );
});

test('languages() 给出规范名、排序、且不含纯文本', () => {
  const registry = createHighlightRegistry([
    ['rs', keywordTokenizer],
    ['js', keywordTokenizer],
    ['c++', keywordTokenizer],
  ]);

  assert.deepEqual(registry.languages(), ['cpp', 'javascript', 'rust']);
  assert.equal(registry.languages().includes(PLAIN_TEXT), false);
});

test('has() 用别名也查得到', () => {
  const registry = registryWith('javascript', keywordTokenizer);

  assert.equal(registry.has('javascript'), true);
  assert.equal(registry.has('js'), true);
  assert.equal(registry.has('mjs'), true);
  assert.equal(registry.has('rust'), false);
});

test('构造时可以一次性传一批（走同一条 register 校验）', () => {
  assert.throws(
    () =>
      createHighlightRegistry([
        ['rust', keywordTokenizer],
        ['rs', keywordTokenizer],
      ]),
    HighlightRegistryError,
  );
});

// ---------------------------------------------------------------------------
// plainResult / plainTokens 自身
// ---------------------------------------------------------------------------

test('plainResult 的语言也会被归一化', () => {
  assert.equal(plainResult('rs', 'x').language, 'rust');
  assert.equal(plainResult('', 'x').language, PLAIN_TEXT);
});

test('plainTokens 一定满足覆盖校验（它是永远安全的兜底）', () => {
  for (const source of ['', 'a', 'a\n', '中🎉\n', 'line1\nline2\n']) {
    assert.equal(checkCoverage(source, plainTokens(source)).ok, true, `「${source}」`);
  }
});
