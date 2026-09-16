/**
 * Prism 适配器的测试。**用真的 Prism**（devDependency），不用替身。
 *
 * 为什么不用替身：这个模块的绝大部分风险恰恰在"我以为 Prism 是那样，实际不是"。
 * 用假 Prism 测出来的绿，只能证明代码与我的想象自洽。已经靠真 Prism 抓到过两件：
 *
 * * `prism-cpp.js` **没有** `c` 就会在加载期抛 `TypeError`（`extend('c', …)`）——
 *   一个手写清单漏掉 `c` 就让应用起不来；
 * * `Prism.languages` 里有 `rust` 却**没有** `rs`，有 `python` 却没有 `py` ——
 *   所以 `language.ts` 那张别名表是**承重**的，不是装饰。
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { checkCoverage, plainTokens } from './highlight.ts';
import { PLAIN_TEXT } from './language.ts';
import {
  createPrismHighlightRegistry,
  createPrismTokenizer,
  defaultPrismLanguages,
  flattenPrismTokens,
  knownCanonicalLanguages,
  mergeAdjacent,
  PRISM_COMPONENT_FOR_LANGUAGE,
  PRISM_COMPONENT_REQUIRES,
  PRISM_LANGUAGES_WITHOUT_GRAMMAR,
  resolveComponentLoadOrder,
  type PrismLike,
} from './prism.ts';

const require = createRequire(import.meta.url);

/** 按 `resolveComponentLoadOrder()` 的顺序装载真 Prism。顺序错了这里就会抛。 */
function loadRealPrism(): PrismLike {
  const prism = require('prismjs') as PrismLike;
  for (const component of resolveComponentLoadOrder()) {
    require(`prismjs/components/prism-${component}.js`);
  }
  return prism;
}

const Prism = loadRealPrism();
const registry = createPrismHighlightRegistry(Prism);
const componentsJson = require('prismjs/components.json') as {
  languages: Record<string, { require?: string | readonly string[] }>;
};

// ---------------------------------------------------------------------------
// 依赖表与装载顺序
// ---------------------------------------------------------------------------

test('装载顺序把依赖排在依赖者前面', () => {
  const order = resolveComponentLoadOrder();
  const position = new Map(order.map((name, index) => [name, index]));

  for (const [name, requires] of Object.entries(PRISM_COMPONENT_REQUIRES)) {
    for (const dependency of requires) {
      const depIndex = position.get(dependency);
      const selfIndex = position.get(name);
      assert.ok(depIndex !== undefined, `${dependency} 不在顺序里`);
      assert.ok(selfIndex !== undefined, `${name} 不在顺序里`);
      assert.ok(depIndex < selfIndex, `${dependency} 必须排在 ${name} 前面`);
    }
  }
});

test('cpp 的隐藏依赖 c 在表里，且排得比 cpp 前', () => {
  // 这条是"手写清单会漏东西"的可执行版本。漏了 c，prism-cpp.js 加载期就抛。
  assert.deepEqual(PRISM_COMPONENT_REQUIRES.cpp, ['c']);
  const order = resolveComponentLoadOrder();
  assert.ok(order.indexOf('c') < order.indexOf('cpp'));
});

test('装载顺序确定：同样的入参永远得到同样的序列', () => {
  assert.deepEqual(resolveComponentLoadOrder(), resolveComponentLoadOrder());
});

test('表里的每个组件都被排进顺序里，且不重复', () => {
  const order = resolveComponentLoadOrder();
  assert.equal(new Set(order).size, order.length, '顺序里有重复');
  assert.deepEqual([...order].sort(), Object.keys(PRISM_COMPONENT_REQUIRES).sort());
});

test('依赖缺失时当场抛错并点名（不静默跳过）', () => {
  assert.throws(
    () => resolveComponentLoadOrder({ cpp: ['c'] }),
    (error: unknown) => error instanceof Error && /依赖 c/.test(error.message) && /不在清单里/.test(error.message),
  );
});

test('依赖成环时当场抛错', () => {
  assert.throws(
    () => resolveComponentLoadOrder({ a: ['b'], b: ['a'] }),
    (error: unknown) => error instanceof Error && /成环/.test(error.message),
  );
});

test('依赖表与上游 components.json 逐条一致（防漂移门禁）', () => {
  // 这张表是**照抄**上游的。上游升级改了依赖关系而这里没跟上，
  // 症状是加载顺序错 → 加载期抛错或高亮静默失效。所以逐条核对。
  for (const [name, requires] of Object.entries(PRISM_COMPONENT_REQUIRES)) {
    const upstream = componentsJson.languages[name];
    assert.ok(upstream !== undefined, `components.json 里没有 ${name}`);
    const raw = upstream.require;
    const expected = raw === undefined ? [] : Array.isArray(raw) ? [...raw] : [raw];
    assert.deepEqual(
      [...requires].sort(),
      expected.sort(),
      `${name} 的依赖与上游不一致（上游：${JSON.stringify(expected)}）`,
    );
  }
});

// ---------------------------------------------------------------------------
// 语言覆盖：每个规范名要么有语法，要么被显式登记为"没有"
// ---------------------------------------------------------------------------

test('别名表里的每个规范语言都有 Prism 语法，或在"没有语法"名单里', () => {
  // 这条守的是"标签显示了但永远不高亮"—— 最容易被忽略的一种静默失效。
  // 实测就抓到 `typst`：prismjs 1.29 的 298 个语言里没有它。
  const withoutGrammar = new Set(PRISM_LANGUAGES_WITHOUT_GRAMMAR);
  const missing: string[] = [];

  for (const language of knownCanonicalLanguages()) {
    if (language === PLAIN_TEXT || withoutGrammar.has(language)) {
      continue;
    }
    const key = PRISM_COMPONENT_FOR_LANGUAGE[language] ?? language;
    if (Prism.languages[key] === undefined) {
      missing.push(language);
    }
  }

  assert.deepEqual(missing, [], `这些语言没有语法也没登记：${missing.join('、')}`);
});

test('typst 被显式登记为"没有语法"，且因此不会被注册', () => {
  assert.ok(PRISM_LANGUAGES_WITHOUT_GRAMMAR.includes('typst'));
  assert.equal(registry.has('typst'), false, 'typst 不该被注册');
  // 但语言 id 仍然认它（标签显示不受影响）。
  assert.deepEqual(registry.highlight('x', 'typst').language, 'typst');
  assert.equal(registry.highlight('x', 'typst').degraded, true);
});

test('"没有语法"名单里的每一个，Prism 里**真的**没有语法（反向断言）', () => {
  // 上面那条（每个规范名要么有语法、要么被登记）只回答"没语法的都登记了吗"，
  // **不回答"登记的都真没语法吗"**。把**有语法**的语言登记进这张表，会让它从
  // 默认装载清单里静默消失 —— 症状与"漏登记"正好相反，但一样看不出来：
  // 标签显示了、高亮永远不发生。
  //
  // T8 加 `chartjs` / `echarts` 时实测到这条洞（突变 M1506：把有 `prism-mermaid.js`
  // 的 `mermaid` 也登记进去，整套测试**全绿**）。`mermaid` 在这里尤其要紧 ——
  // 图块插件缺席时 ```mermaid 要降级成一个**带高亮**的代码块（见 `graph/kind.ts` 头注）。
  for (const language of PRISM_LANGUAGES_WITHOUT_GRAMMAR) {
    const key = PRISM_COMPONENT_FOR_LANGUAGE[language] ?? language;
    assert.equal(
      Prism.languages[key],
      undefined,
      `${language} 在 Prism 里**有**语法，不该被登记成"没有语法"（它会被从装载清单里漏掉）`,
    );
  }

  assert.ok(
    defaultPrismLanguages().includes('mermaid'),
    'mermaid 有 prism-mermaid.js，必须留在默认装载清单里（图块插件缺席时它是带高亮的代码块）',
  );
});

test('html 的组件名是 markup，但查表用 html 也能命中', () => {
  // 实测 Prism.languages.html === Prism.languages.markup。
  assert.equal(PRISM_COMPONENT_FOR_LANGUAGE.html, 'markup');
  assert.equal(registry.has('html'), true);
  assert.equal(registry.highlight('<a href="x">y</a>', 'html').degraded, false);
});

test('纯文本不被注册（降级必须可观测）', () => {
  assert.equal(registry.has(PLAIN_TEXT), false);
  assert.equal(registry.languages().includes(PLAIN_TEXT), false);
});

test('默认语言清单 = 别名表规范名 - 纯文本 - 没有语法的', () => {
  const languages = defaultPrismLanguages();
  assert.equal(languages.includes(PLAIN_TEXT), false);
  assert.equal(languages.includes('typst'), false);
  assert.ok(languages.includes('rust') && languages.includes('python') && languages.includes('c'));
  // 注册结果与默认清单对得上（不多不少）。
  assert.deepEqual([...registry.languages()].sort(), [...languages].sort());
});

test('别名能查到 Prism 里没有的注册名（rs / py 这些 Prism 自己不管）', () => {
  // 实测：Prism 注册了 rust 与 python，但**没有** rs / py。
  assert.equal(Prism.languages.rs, undefined, '前提：Prism 确实没有 rs');
  assert.equal(registry.has('rs'), true, 'rs 必须能查到（靠 language.ts 的别名表）');
  assert.equal(registry.highlight('let x = 1;', 'rs').degraded, false);
  assert.equal(registry.has('py'), true);
});

test('缺失语法的语言会当场抛错，而不是静默跳过', () => {
  assert.throws(
    () => createPrismHighlightRegistry(Prism, { languages: ['rust', 'brainfuck-not-real'] }),
    (error: unknown) => error instanceof Error && /brainfuck-not-real/.test(error.message),
  );
});

// ---------------------------------------------------------------------------
// 展平：覆盖一定要成立
// ---------------------------------------------------------------------------

const COVERAGE_CASES: ReadonlyArray<readonly [string, string, string]> = [
  ['rust 基本', 'rust', 'const A: u32 = 1; // 注释\nlet s = "中🎉\\n";\n'],
  ['cpp', 'cpp', '#include <vector>\nint main() { std::vector<int> v; return 0; }\n'],
  ['c', 'c', '#include <stdio.h>\nint main(void) { printf("hi"); return 0; }\n'],
  ['javascript', 'javascript', 'function f(a) { return `x${a}`; } // c\n'],
  ['typescript', 'typescript', 'const x: number = 1; interface A { b: string }\n'],
  ['tsx', 'tsx', 'const C = () => <div className="a">{1}</div>;\n'],
  ['python f-string（嵌套 token）', 'python', 'def f(x: int) -> str:\n    return f"{x!r:>{3}}"\n'],
  ['json', 'json', '{"a": 1, "b": [true, null, "s"]}\n'],
  ['yaml', 'yaml', 'a: 1\nb:\n  - x\n  - "y"\n'],
  ['bash', 'bash', 'set -euo pipefail\nfor i in 1 2; do echo "$i"; done\n'],
  ['css（含 !important）', 'css', 'a { color: red !important; }\n'],
  ['diff', 'diff', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n'],
  ['markdown', 'markdown', '# H\n\n**bold**`code`[l](x)\n'],
  ['sql', 'sql', "SELECT a FROM t WHERE b = 'x';\n"],
  ['shell-session', 'bash', '$ ls -la\n总计 0\n'],
  ['空源码', 'rust', ''],
  ['只有换行', 'rust', '\n'],
  ['CRLF', 'rust', 'a\r\nb\r\n'],
  ['制表符与 emoji', 'python', 'x\t=\t"🎉👨‍👩‍👧"\n'],
  ['无结尾换行', 'rust', 'let x = 1;'],
];

test('展平后逐字符覆盖源码（一批真实语言与边界输入）', () => {
  for (const [label, language, source] of COVERAGE_CASES) {
    const tokenizer = createPrismTokenizer(Prism, language);
    const tokens = tokenizer(source);
    const check = checkCoverage(source, tokens);

    assert.equal(check.ok, true, `「${label}」覆盖失败：${String(check.reason)}`);
  }
});

test('走完整注册表（含出口的覆盖校验）也全都不降级', () => {
  for (const [label, language, source] of COVERAGE_CASES) {
    const result = registry.highlight(source, language);
    assert.equal(result.degraded, false, `「${label}」不该降级：${String(result.degradedReason)}`);
    assert.equal(
      result.tokens.map((token) => token.text).join(''),
      source,
      `「${label}」拼回来不等于源码`,
    );
  }
});

test('展平结果的相邻片段作用域一定不同 —— 这就是"合并生效"的形态', () => {
  // 突变验证抓出来的洞：原来只直接测了 `mergeAdjacent()`，而 `flattenPrismTokens()`
  // 里**调用**合并的那一行没人管 —— 把那一行删掉（`return flat`）测试全绿。
  //
  // 合并后的输出有一个充要形态：**任意两个相邻片段的作用域一定不同**
  // （相同就被合并了，`null` 与 `null` 也算相同）。断言形态而不是断言"调用了某个函数"，
  // 所以实现怎么重构都行，只要结果对。
  for (const [label, language, source] of COVERAGE_CASES) {
    const tokens = createPrismTokenizer(Prism, language)(source);
    for (let index = 1; index < tokens.length; index += 1) {
      assert.notEqual(
        tokens[index]?.scope,
        tokens[index - 1]?.scope,
        `「${label}」第 ${String(index)} 与 ${String(index - 1)} 个片段作用域相同（没合并）：${JSON.stringify(tokens)}`,
      );
    }
  }
});

test('展平会真的产出带作用域的片段（不是"全都无作用域"式的假高亮）', () => {
  // 如果展平实现退化成"返回一条纯文本"，覆盖校验照样通过 —— 所以必须另有断言
  // 证明它**真的切了**。
  const tokens = createPrismTokenizer(Prism, 'rust')('const x: u32 = 1; // 注释\n');

  const scopes = new Set(tokens.map((token) => token.scope));
  assert.ok(tokens.length > 3, `片段太少，像是没切：${JSON.stringify(tokens)}`);
  assert.ok(scopes.has('keyword'), '应当认出 keyword');
  assert.ok(scopes.has('comment'), '应当认出 comment');
  assert.ok(scopes.has('number'), '应当认出 number');
  assert.ok(scopes.size >= 3);
});

test('嵌套 token：python f-string 里的字面文本会继承外层作用域', () => {
  const tokens = createPrismTokenizer(Prism, 'python')('f"{x}"\n');
  const scopes = tokens.map((token) => token.scope);

  // 如果只在顶层取类型，`string-interpolation` 那一层的字面量会变成 null。
  assert.ok(
    scopes.includes('string') || scopes.includes('string-interpolation'),
    `没认出 f-string 的外层作用域：${JSON.stringify(tokens)}`,
  );
  assert.ok(scopes.includes('interpolation'), `没认出嵌套的 interpolation：${JSON.stringify(tokens)}`);
});

test('数字字面量的 content 是字符串（Prism 的实际行为），仍然只当文本用', () => {
  const tokens = createPrismTokenizer(Prism, 'json')('{"a": 1}\n');
  assert.equal(tokens.map((token) => token.text).join(''), '{"a": 1}\n');
  assert.equal(typeof tokens.find((token) => token.text === '1')?.text, 'string');
});

// ---------------------------------------------------------------------------
// 自定义 / 畸形输入
// ---------------------------------------------------------------------------

test('含空格的复合类型被原样保留（不许在数据层假设它没有空格）', () => {
  const fake: PrismLike = {
    languages: { weird: {} },
    tokenize: () => [{ type: 'foo bar', content: 'x' }, 'y'],
  };

  const tokens = flattenPrismTokens(fake.tokenize('xy', {}));

  assert.deepEqual(tokens, [
    { text: 'x', scope: 'foo bar' },
    { text: 'y', scope: null },
  ]);
});

test('content 是数字时按文本处理，不丢内容', () => {
  const fake: PrismLike = {
    languages: { weird: {} },
    tokenize: () => [{ type: 'number', content: 42 }, 'x'],
  };

  assert.equal(flattenPrismTokens(fake.tokenize('42x', {})).map((t) => t.text).join(''), '42x');
});

test('content 是单个嵌套 Token 时也能展开', () => {
  const fake: PrismLike = {
    languages: { weird: {} },
    tokenize: () => [{ type: 'outer', content: { type: 'inner', content: 'z' } }],
  };

  assert.deepEqual(flattenPrismTokens(fake.tokenize('z', {})), [{ text: 'z', scope: 'inner' }]);
});

test('非字符串非 Token 的畸形条目被当文本，而不是让整块崩掉', () => {
  const fake: PrismLike = {
    languages: { weird: {} },
    tokenize: () => [null, undefined, true, 'x'] as unknown as readonly string[],
  };

  const tokens = flattenPrismTokens(fake.tokenize('x', {}));
  assert.equal(tokens.map((token) => token.text).join(''), 'nullundefinedtruex');
});

test('空片段被丢掉（少一个 DOM 节点），但覆盖不受影响', () => {
  const fake: PrismLike = {
    languages: { weird: {} },
    tokenize: () => ['', { type: 'a', content: '' }, 'x'],
  };

  const tokens = flattenPrismTokens(fake.tokenize('x', {}));
  assert.deepEqual(tokens, [{ text: 'x', scope: null }]);
});

test('tokenize 返回空数组时得到空结果（不抛）', () => {
  const fake: PrismLike = { languages: { weird: {} }, tokenize: () => [] };
  assert.deepEqual(flattenPrismTokens(fake.tokenize('', {})), []);
});

// ---------------------------------------------------------------------------
// mergeAdjacent
// ---------------------------------------------------------------------------

test('相邻且同作用域的片段被合并，文本一字不动', () => {
  const merged = mergeAdjacent([
    { text: 'a', scope: 'x' },
    { text: 'b', scope: 'x' },
    { text: 'c', scope: null },
    { text: 'd', scope: null },
    { text: 'e', scope: 'x' },
  ]);

  assert.deepEqual(merged, [
    { text: 'ab', scope: 'x' },
    { text: 'cd', scope: null },
    { text: 'e', scope: 'x' },
  ]);
});

test('合并不改变拼回来的文本', () => {
  const source = 'const a = 1; // x\nlet b = "s";\n';
  const raw = createPrismTokenizer(Prism, 'rust')(source);
  const merged = mergeAdjacent(raw);

  assert.equal(merged.map((token) => token.text).join(''), source);
  assert.ok(merged.length <= raw.length, '合并不该让片段变多');
});

test('合并空数组与单个片段不出错', () => {
  assert.deepEqual(mergeAdjacent([]), []);
  assert.deepEqual(mergeAdjacent([{ text: 'a', scope: null }]), [{ text: 'a', scope: null }]);
});

// ---------------------------------------------------------------------------
// 与 highlight 契约的配合
// ---------------------------------------------------------------------------

test('真的 Prism 展平结果绝不会因为覆盖失败而降级（覆盖是被证实成立的）', () => {
  for (const [, language, source] of COVERAGE_CASES) {
    const result = registry.highlight(source, language);
    assert.equal(result.degraded, false);
    assert.equal(checkCoverage(source, result.tokens).ok, true);
  }
});

test('Prism 侧给不出语法时，注册表把异常接住并降级（不冒泡）', () => {
  // createPrismTokenizer 对缺失语法是抛错的；这里用一个"有语言但 tokenize 抛错"
  // 的假 Prism，模拟 Prism 内部炸掉的那种情况。
  const broken: PrismLike = {
    languages: { rust: {} },
    tokenize() {
      throw new Error('Prism 内部炸了');
    },
  };
  const brokenRegistry = createPrismHighlightRegistry(broken, { languages: ['rust'] });

  const result = brokenRegistry.highlight('x', 'rust');
  assert.equal(result.degraded, true);
  assert.match(String(result.degradedReason), /tokenizer-threw/);
  assert.deepEqual(result.tokens, plainTokens('x'));
});
