/**
 * 图块围栏判定的测试。
 *
 * 守的是**交叉判据**：```mermaid 这个围栏同时活在两张表里（`code/language.ts` 的
 * 语言表、`graph/kind.ts` 的引擎表），而两张表分叉的症状是
 * "某一种写法被认成图、另一种被认成代码"，**不报错**。
 *
 * 四组断言：
 *
 * 1. **认**：引擎名与它的别名（含 `{.x}` / `language-x` / 大小写 / 尾随词）都认得出。
 * 2. **不认**：代码语言、空、未知语言、以及**本批不做的 D2 / Vega-Lite** 一律 `null`。
 * 3. **交叉**：每个引擎名在 `code/language.ts` 里必须是**规范名**、且 `isKnownLanguage` 为真。
 *    这是"图块插件不在时能降级成代码块"的前提。
 * 4. **幂等**：引擎名喂回去还是它自己（别名表里有环 / 链会当场露出来）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalLanguages, isKnownLanguage, LANGUAGE_ALIASES, normalizeLanguage, PLAIN_TEXT } from '../code/language.ts';
import { GRAPH_ENGINES, graphEngineFor } from './kind.ts';

/** 引擎集合是数据，逐个走一遍 —— 加引擎时这几条用例自动覆盖到新成员。 */
const EVERY_ENGINE = [...GRAPH_ENGINES];

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：引擎表非空、无重复、按字典序', () => {
  // 这三条不通过的话，下面那些 for 循环会**跑 0 次而全绿**。
  assert.ok(EVERY_ENGINE.length >= 3, `引擎表只有 ${EVERY_ENGINE.length} 项，夹具没造出来`);
  assert.equal(new Set(EVERY_ENGINE).size, EVERY_ENGINE.length, '引擎表有重复');
  assert.deepEqual(
    EVERY_ENGINE,
    [...EVERY_ENGINE].sort(),
    '引擎表必须按字典序（顺序变了不该影响任何判据，排一次序它就不再是变量）',
  );
});

// ---------------------------------------------------------------------------
// 认
// ---------------------------------------------------------------------------

test('引擎名与别名都认得（大小写 / 别名 / attribute 写法 / 尾随词）', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['mermaid', 'mermaid'],
    ['Mermaid', 'mermaid'],
    ['MERMAID', 'mermaid'],
    ['mmd', 'mermaid'],
    ['  mermaid  ', 'mermaid'],
    ['{.mermaid}', 'mermaid'],
    ['{.mermaid .numberLines}', 'mermaid'],
    ['language-mermaid', 'mermaid'],
    ['mermaid extra info', 'mermaid'],
    ['chart', 'chartjs'],
    ['Chart', 'chartjs'],
    ['chartjs', 'chartjs'],
    ['echarts', 'echarts'],
    ['ECharts', 'echarts'],
    ['{.echarts}', 'echarts'],
  ];

  for (const [raw, expected] of cases) {
    assert.equal(graphEngineFor(raw), expected, `${raw} 应当认成 ${expected}`);
  }
});

// ---------------------------------------------------------------------------
// 不认
// ---------------------------------------------------------------------------

test('代码语言一律不是图块（反向断言：别把代码当图去渲染）', () => {
  // 这些全是**已知语言**，`normalizeLanguage` 认它们，但它们不是引擎。
  // 少写这一条的话，"把所有已知语言都当图块"这种实现能全绿。
  const codeLanguages = [
    'javascript',
    'js',
    'typescript',
    'ts',
    'rust',
    'rs',
    'python',
    'py',
    'sql',
    'html',
    'css',
    'json',
    'yaml',
    'bash',
    'sh',
    'markdown',
    'md',
    'latex',
    'tex',
    'typst',
    'diff',
    'graphql',
    'c',
    'c++',
    'cpp',
    'csharp',
    'go',
  ];

  for (const language of codeLanguages) {
    assert.equal(graphEngineFor(language), null, `${language} 是代码语言，不该是图块`);
  }
});

test('空 / 纯文本 / 未知语言不是图块', () => {
  for (const raw of [undefined, null, '', '   ', '\t\n', PLAIN_TEXT, 'text', 'txt', 'plain', '-', 'brainfuck', 'not-a-language']) {
    assert.equal(graphEngineFor(raw as string | undefined), null, `${String(raw)} 不该是图块`);
  }
});

test('本批不做的引擎不是图块（D2 / Vega-Lite / PlantUML 会走代码块那条路）', () => {
  // 范围决定：D2（WASM 体积 + 许可证待核）与 Vega-Lite（默认禁用，要执行表达式）
  // 本批不做。它们**不在这张表里**，于是围栏落到 `code` 插件上渲染成代码块 ——
  // 这是诚实的降级，不是缺口。要加引擎时：这里加名字 + `blocks.ts` 加适配器。
  for (const raw of ['d2', 'd2lang', 'vega-lite', 'vegalite', 'vega', 'plantuml', 'puml']) {
    assert.equal(graphEngineFor(raw), null, `${raw} 本批不做，应当是代码块`);
  }
});

test('已知边界：`chart.js`（带点）不是别名，按代码块处理', () => {
  // 别名表只收**有共识的缩写**，不做猜（`language.ts` 头注）。`chart.js` 带一个点，
  // 归一到 `chart.js`，不在表里 —— 于是它渲染成一个代码块。
  // 这条写成断言而不是留在注释里：边界写下来才算边界。
  assert.equal(graphEngineFor('chart.js'), null);
});

// ---------------------------------------------------------------------------
// 交叉判据：与 code/language.ts 不许分叉
// ---------------------------------------------------------------------------

test('每个引擎名在语言表里都必须是**规范名**（自身映射到自己）', () => {
  // 若有人把 `mermaid` 改成指向别的语言（比如 `text`），`graphEngineFor` 会静默
  // 返回 null —— 症状是"```mermaid 忽然变成代码块了"，而没有任何报错。
  for (const engine of EVERY_ENGINE) {
    assert.equal(
      LANGUAGE_ALIASES[engine],
      engine,
      `引擎 ${engine} 在 LANGUAGE_ALIASES 里必须自身映射到自己（否则归一化会把它映射走）`,
    );
  }
});

test('每个引擎名都是已知语言（图块插件不在时能降级成代码块）', () => {
  for (const engine of EVERY_ENGINE) {
    assert.ok(isKnownLanguage(engine), `${engine} 必须是已知语言，否则围栏会落进兜底块变成裸文本`);
    assert.ok(
      canonicalLanguages().includes(engine),
      `${engine} 必须出现在 canonicalLanguages() 里`,
    );
  }
});

test('别名写法也是已知语言（`mmd` / `chart` 同样能降级成代码块）', () => {
  for (const raw of ['mmd', 'chart', 'chartjs', 'echarts', 'mermaid']) {
    assert.ok(isKnownLanguage(raw), `${raw} 必须是已知语言`);
  }
});

// ---------------------------------------------------------------------------
// 幂等与两个入口一致
// ---------------------------------------------------------------------------

test('幂等：引擎名喂回去还是它自己', () => {
  // 别名表里出现环或链，这条会红。
  for (const raw of ['mermaid', 'mmd', 'Mermaid', '{.mermaid}', 'chart', 'chartjs', 'echarts', 'ECharts']) {
    const first = graphEngineFor(raw);
    assert.notEqual(first, null, `${raw} 应当认得（前置没造出来，下面的断言会恒真）`);
    assert.equal(graphEngineFor(first), first, `${raw} 的归一化不幂等`);
  }
});

test('穷举语言表：被认成图块的**规范名**恰好是引擎集合', () => {
  // 穷举而不是手列（工作约定 19）：手列的清单会漏，而"漏了哪个"没人复算得出来。
  // `canonicalLanguages()` 与 `GRAPH_ENGINES` 都是排过序的，可以直接比。
  const recognized = canonicalLanguages().filter((language) => graphEngineFor(language) !== null);
  assert.deepEqual(recognized, EVERY_ENGINE, '被认成图块的规范名与引擎集合不一致（多一个 / 少一个都会红）');
});

test('穷举语言表的每个 key：是不是图块，与它归一化到哪儿完全一致', () => {
  // 这条钉的是**结构**：`graphEngineFor` 只调 `normalizeLanguage`，不自己写一遍
  // 小写化 / 别名 / 取词。若哪天有人把它重写成"自带一张小表"，这条会在
  // 别名（`mmd` / `chart`）上当场红。
  for (const key of Object.keys(LANGUAGE_ALIASES)) {
    const canonical = normalizeLanguage(key);
    assert.equal(
      graphEngineFor(key) !== null,
      graphEngineFor(canonical) !== null,
      `${key}（归一化 → ${canonical}）在两种写法下给了不同答案`,
    );
  }
});
