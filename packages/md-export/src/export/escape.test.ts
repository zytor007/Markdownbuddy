/**
 * 转义表的用例。
 *
 * ## 这组用例的判据为什么是"成对"的
 *
 * 转义错了有两种表现，两种都要能抓：
 *
 * 1. **漏转** —— 字符被 Typst 当成语法，产物里字变了或者编译失败；
 * 2. **多转 / 转错** —— 比如把 `#` 转成 `\#` 之外的东西，或者"转义"时把原文吃掉。
 *
 * 只断言第 1 条会漏掉第 2 条，所以每个字符都跑**两条**：转义后带了个反斜杠，
 * 且把反斜杠去掉能**逐字还原**原文（工作约定 15）。
 *
 * ## 与探针的关系
 *
 * 表里的成员资格不是从文档抄的，是 `tools/probe-typst.py` 拿真二进制跑出来的
 * （结果落在 `typst-facts.json`，由 `facts.test.ts` 与这里对账）。
 * 这一套用例管的是**实现**：表对不对、函数有没有照着表做。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  escapeTypst,
  escapeTypstString,
  TYPST_ESCAPE_PREFIX,
  TYPST_ESCAPES,
  TYPST_HARMLESS,
  TYPST_MUST_ESCAPE,
} from './escape.ts';

/** 把转义还原回原文 —— 反向断言的载体。 */
function unescapeTypst(text: string): string {
  return text.replace(/\\(.)/g, '$1');
}

test('实测必须转义的 16 个字符，逐个都带上转义前缀', () => {
  for (const char of TYPST_MUST_ESCAPE) {
    assert.equal(
      escapeTypst(char),
      TYPST_ESCAPE_PREFIX + char,
      `${JSON.stringify(char)} 必须被转义`,
    );
  }
});

test('【反向】实测裸用无害的字符，逐个都**不**转义', () => {
  // 唯一例外是 `[`（与 `]` 成对，见下一条）—— 所以这里把它摘出去，而不是
  // 笼统地断言"整份 HARMLESS 都不转义"。写反过一次：`escapeTypst('[')` 是 `'\\['`，
  // 那种写法会当场红（留着这条注记，免得再有人照着"名单名"想当然）。
  const exempt = new Set(['[']);
  for (const char of TYPST_HARMLESS) {
    if (exempt.has(char)) {
      continue;
    }
    assert.equal(
      escapeTypst(char),
      char,
      `${JSON.stringify(char)} 实测裸用无害，加转义只会让产物变脏`,
    );
  }
});

test('`[` 是**唯一**一个"实测无害却仍然转义"的例外，且理由是与 `]` 成对', () => {
  assert.equal(escapeTypst('['), '\\[');
  assert.equal(escapeTypst(']'), '\\]');

  // 这条断言是"例外只有这一个"的守卫：往 `TYPST_ESCAPES` 里塞第二个无害字符，
  // 或者把 `[` 从无害名单里挪走，都会在这里红。
  const harmlessButEscaped = TYPST_HARMLESS.filter((char) => TYPST_ESCAPES.has(char));
  assert.deepEqual(harmlessButEscaped, ['[']);
});

test('转义集合 = 必须转义的 16 个 + `[`，一个不多一个不少', () => {
  // `[` 是唯一一个"测出来无害但仍然转义"的成员（与 `]` 成对，见 escape.ts 文件头）。
  // 这条断言的作用是：谁往表里塞第三个字符，必须在这里说明理由。
  const expected = new Set([...TYPST_MUST_ESCAPE, '[']);
  assert.deepEqual([...TYPST_ESCAPES].sort(), [...expected].sort());
  assert.equal(TYPST_ESCAPES.size, TYPST_MUST_ESCAPE.length + 1);
});

test('两份名单互不相交，合起来正好是探针跑过的 31 个候选', () => {
  const must = new Set(TYPST_MUST_ESCAPE);
  for (const char of TYPST_HARMLESS) {
    assert.equal(must.has(char), false, `${JSON.stringify(char)} 同时出现在两份名单里`);
  }
  assert.equal(TYPST_MUST_ESCAPE.length, 16);
  assert.equal(TYPST_HARMLESS.length, 15);
  assert.equal(TYPST_MUST_ESCAPE.length + TYPST_HARMLESS.length, 31);
});

test('【反向】转义之后把反斜杠去掉，原文逐字还在', () => {
  const samples = [
    '数组 a[0] 与 a[1]',
    '井号 # 与美元 $ 与波浪 ~',
    "单引号 ' 与双引号 \"",
    '星号 * 下划线 _ 反引号 `',
    '小于 < 大于 > 艾特 @',
    '反斜杠 \\ 正斜杠 / 减号 - 加号 +',
    '方括号 ] 与等号 =',
    '中文与 English 混排，标点：、。！？',
  ];
  for (const sample of samples) {
    assert.equal(unescapeTypst(escapeTypst(sample)), sample, `还原失败：${sample}`);
  }
});

test('一段把所有特殊字符塞进去的正文，每个都会被转义', () => {
  const source = '\\#]*_`$<@~-+/=\'"';
  const escaped = escapeTypst(source);
  assert.equal(escaped, '\\\\\\#\\]\\*\\_\\`\\$\\<\\@\\~\\-\\+\\/\\=\\\'\\"');
  // 反向：逐个字符数一遍 —— 转义后长度正好是原来的两倍
  assert.equal(escaped.length, source.length * 2);
  assert.equal(unescapeTypst(escaped), source);
});

test('换行与制表符原样保留（它们不是 Typst 的语法字符）', () => {
  assert.equal(escapeTypst('甲\n乙\t丙'), '甲\n乙\t丙');
});

test('逐码点走，不劈开代理对（emoji 与增补平面字符）', () => {
  const sample = '图 🎉 表 𝕏 完';
  assert.equal(escapeTypst(sample), sample);
  assert.equal(unescapeTypst(escapeTypst(sample)), sample);
});

test('空串进空串出', () => {
  assert.equal(escapeTypst(''), '');
});

test('escapeTypstString 只管字符串字面量里的两个字符', () => {
  // 字符串字面量里 `#` 没有特殊含义；把它也转掉会在产物里多出一堆可见的反斜杠。
  assert.equal(escapeTypstString('a#b'), 'a#b');
  assert.equal(escapeTypstString('a"b'), 'a\\"b');
  assert.equal(escapeTypstString('a\\b'), 'a\\\\b');
  assert.equal(escapeTypstString('a\nb'), 'a\nb');
  // 顺序：先处理反斜杠，再处理引号 —— 反了的话新加的反斜杠会被再转一次
  assert.equal(escapeTypstString('\\"'), '\\\\\\"');
});

test('两个函数不会互相污染：标记转义不碰引号以外的字符串语义', () => {
  const markup = escapeTypst('a"b');
  assert.equal(markup, 'a\\"b');
  // 标记转义后放进字符串字面量，还要再走一遍字符串转义 —— 那一步会把 `\"` 变成 `\\\"`
  assert.equal(escapeTypstString(markup), 'a\\\\\\"b');
});
