/**
 * 语言身份证的判据：**认哪一门、认不出来怎么办**。
 *
 * ## 这里钉的三件事
 *
 * 1. **检测的口径**（T12d2 开工前与用户确认的第 4 条）：`navigator.language` **前缀匹配**，
 *    `zh*` 一律当简体 —— 于是 `zh-TW` / `zh-HK` 的繁体用户看到的是**简体**而不是英文。
 *    这是产品判断，所以它必须有一条能红的判据，不能只活在注释里。
 * 2. **"认不出来"与"没说"是两件事**：`normalizeLanguage` 对任何不是登记语言的值交回 `null`
 *    （于是 `bootstrap` 能区分"会话里写着 en-US"与"会话里没有这一项"）；而
 *    `detectLanguage` 在"谁都没说"时交回 `DEFAULT_LANGUAGE`（总得有一门）。
 *    两者混用的症状是**用户的英文界面悄悄变回中文**。
 * 3. **语言名不进语言表**：`简体中文` / `English` 在两份表里是**同一个串**（按惯例，
 *    语言名写它自己的语言）。进了表就会出现"用英文界面时中文那一项叫 Chinese"——
 *    而用户正是靠这几个字找到自己的语言。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_ENDONYMS,
  LOCALES,
  detectLanguage,
  normalizeLanguage,
  setLanguage,
  t,
} from './i18n.ts';

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：登记了语言、默认那门在里面、每门都有表与查表器', () => {
  assert.ok(LANGUAGES.length >= 2, `只登记了 ${String(LANGUAGES.length)} 门语言`);
  assert.equal(LANGUAGES.includes(DEFAULT_LANGUAGE), true, '默认那门不在登记表里');
  // 默认 = 登记表里的第一门（产品的母语优先，`docs/02`）。顺序是有意义的。
  assert.equal(LANGUAGES[0], DEFAULT_LANGUAGE, '默认语言应当是登记表里的第一门');

  for (const language of LANGUAGES) {
    const entry = LOCALES[language];
    assert.ok(entry !== undefined, `${language} 没有 LOCALES 条目`);
    assert.ok(typeof entry.translate === 'function', `${language} 没有查表器`);
    assert.ok(Object.keys(entry.table).length > 100, `${language} 的表太小了`);
  }
});

// ---------------------------------------------------------------------------
// 检测：前缀匹配
// ---------------------------------------------------------------------------

test('⚠️ `zh*` 一律当简体 —— 繁体用户看到简体，而不是英文（用户确认的第 4 条）', () => {
  for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-Hans', 'zh-Hant', 'zh-MO', 'zh-SG']) {
    assert.equal(detectLanguage(tag), 'zh-CN', `${tag} 应当落到 zh-CN`);
  }
});

test('大小写不敏感（`navigator.language` 各家写法不一）', () => {
  for (const tag of ['ZH', 'ZH-cn', 'Zh-TW', 'zh-hant-hk']) {
    assert.equal(detectLanguage(tag), 'zh-CN', `${tag} 应当落到 zh-CN`);
  }
  for (const tag of ['EN-us', 'En-GB']) {
    assert.equal(detectLanguage(tag), 'en-US', `${tag} 应当落到 en-US`);
  }
});

test('其余语言一律落英文（不是"落回中文"）', () => {
  for (const tag of ['en', 'en-US', 'en-GB', 'fr-FR', 'de', 'ja-JP', 'ko', 'ru-RU', 'ar']) {
    assert.equal(detectLanguage(tag), 'en-US', `${tag} 应当落到 en-US`);
  }
});

test('⚠️ 谁都没说时交回 `DEFAULT_LANGUAGE`，不是 `null`（总得有一门）', () => {
  for (const tag of [undefined, null, '']) {
    assert.equal(detectLanguage(tag), DEFAULT_LANGUAGE, `${String(tag)} 应当落到默认语言`);
  }
  assert.equal(DEFAULT_LANGUAGE, 'zh-CN', '默认语言另写死一次（工作约定 18）');
});

test('⚠️ 检测只看**前缀**，不看后面那截 —— `zh-` 打头的怪串也算中文', () => {
  // 前缀匹配的边界：这不是"猜得准"，是"宁可选中文也不要把中文用户丢给英文"。
  assert.equal(detectLanguage('zh-'), 'zh-CN');
  assert.equal(detectLanguage('zhx'), 'zh-CN', '`zhx` 也以 zh 开头 —— 这是刻意的粗口径');
  // 反面：不是 zh 开头的一律英文，哪怕里面含 zh。
  assert.equal(detectLanguage('en-zh'), 'en-US');
});

// ---------------------------------------------------------------------------
// 收窄：认不出来交回 null
// ---------------------------------------------------------------------------

test('⚠️ `normalizeLanguage` 只认**登记过的那几个精确取值**', () => {
  assert.equal(normalizeLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeLanguage('en-US'), 'en-US');
});

test('⚠️ `normalizeLanguage` 对别的输入交回 `null`（"认不出来" ≠ "没说"的前半截）', () => {
  const strangers = [
    'zh',          // 短名没登记 —— 检测才做前缀匹配，收窄不做
    'zh-TW',       // 繁体没登记（它由检测落到 zh-CN，但不是"会话里写着的合法值"）
    'zh-Hans',
    'EN-US',       // 大小写不符：会话文件是人手能改的，这里严格
    'en',
    'fr-FR',
    '',
    '  ',
    null,
    undefined,
    42,
    true,
    {},
    [],
    ['zh-CN'],     // 数组不算
    { language: 'zh-CN' },
  ];
  for (const value of strangers) {
    assert.equal(
      normalizeLanguage(value),
      null,
      `${JSON.stringify(value)} 不该被认成一门语言`,
    );
  }
});

test('⚠️ 检测与收窄是**两个函数、两条口径**：同一份输入可以得出不同的结论', () => {
  // `zh-TW`：检测把它当简体（前缀匹配），收窄却认不出它（没登记）。
  assert.equal(detectLanguage('zh-TW'), 'zh-CN');
  assert.equal(normalizeLanguage('zh-TW'), null);
  // 这正是 `bootstrap` 里那条链的用法：会话里的值先过收窄，收窄不认再走检测。
});

// ---------------------------------------------------------------------------
// 语言名：刻意不进语言表
// ---------------------------------------------------------------------------

test('⚠️ 语言名写它自己的语言，且在两种界面语言下**是同一个串**', () => {
  const zh = LANGUAGE_ENDONYMS['zh-CN'];
  const en = LANGUAGE_ENDONYMS['en-US'];
  assert.equal(typeof zh, 'string');
  assert.ok(zh.trim().length > 0, '中文那一格是空的 —— 用户找不到自己的语言');
  assert.ok(en.trim().length > 0, '英文那一格是空的');
  assert.notEqual(zh, en, '两门语言的名字不该一样');

  // 它与当前语言无关：切语言不该动它。
  setLanguage('zh-CN');
  const before = { ...LANGUAGE_ENDONYMS };
  setLanguage('en-US');
  assert.deepEqual({ ...LANGUAGE_ENDONYMS }, before, '语言名跟着界面语言变了');
  setLanguage('zh-CN');
});

test('⚠️ 语言名**不在**语言表里（进了表就会出现"英文界面里中文叫 Chinese"）', () => {
  const zhTable = LOCALES['zh-CN'].table;
  const enTable = LOCALES['en-US'].table;
  for (const name of Object.values(LANGUAGE_ENDONYMS)) {
    assert.equal(
      Object.values(zhTable).includes(name),
      false,
      `「${name}」出现在中文表里 —— 语言名不该被翻译`,
    );
    assert.equal(
      Object.values(enTable).includes(name),
      false,
      `「${name}」出现在英文表里 —— 语言名不该被翻译`,
    );
  }
});

// ---------------------------------------------------------------------------
// 切换：真的切过去了
// ---------------------------------------------------------------------------

test('⚠️ `setLanguage` 真的换表（否则上面所有"不受语言影响"的判据全部恒真）', () => {
  setLanguage('zh-CN');
  const zh = t('copy.idle');
  setLanguage('en-US');
  const en = t('copy.idle');
  assert.notEqual(zh, en, '两门语言给出的文案一样 —— 切换没生效');
  assert.equal(zh, '复制', '中文那一条另写死一次（工作约定 18）');
  assert.equal(en, 'Copy', '英文那一条另写死一次');
  setLanguage(DEFAULT_LANGUAGE);
});

test('切到当前那一门是空操作（幂等）', () => {
  setLanguage('zh-CN');
  const before = t('copy.idle');
  setLanguage('zh-CN');
  assert.equal(t('copy.idle'), before);
});
