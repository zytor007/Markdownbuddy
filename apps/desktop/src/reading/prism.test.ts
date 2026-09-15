/**
 * Prism 装载的测试 —— 主要是**一条防漂移门禁**。
 *
 * ## 要防的是什么
 *
 * `prism.ts` 里那 28 行副作用 import 是**物理清单**（ESM 按书写顺序求值），而
 * "哪个组件依赖哪个、正确的顺序是什么"的真源在 md-render 的
 * `PRISM_COMPONENT_REQUIRES` / `resolveComponentLoadOrder()`。两者一旦分叉：
 *
 * * **顺序错了**（把 `cpp` 提到 `c` 前面）—— 应用**启动期**就崩
 *   （`prism-cpp.js` 里是 `Prism.languages.extend('c', …)`）。这个还算好的，
 *   因为它至少会炸；
 * * **漏了一个**（上游给某语言加了新依赖）—— 没有任何报错，只是那个语言
 *   **永远不高亮**。这是本项目最不想要的那一类失效。
 *
 * 所以门禁的做法是：**读 `prism.ts` 的源码文本**，把那 28 行按顺序抽出来，
 * 与 `resolveComponentLoadOrder()` 逐项比对。
 *
 * 为什么读文本而不是读一个导出的数组：导出的数组会变成**第二份清单** ——
 * 有人改了 import 顺序却忘了改数组时，两者分叉而门禁照绿。这里要比的就是
 * "真正被执行的那一份"。
 *
 * ## 其余几条验的是"真的能用"
 *
 * 顺序对 ≠ 装载成功（路径写错、打包器摇掉副作用都是可能的）。所以另外几条把
 * `PRISM` 当注册表**真用一遍**：别名表里每个语言都要 `has()`、都要能跑出
 * 非降级结果；`typst` 这个"没有语法"的语言要显式降级而不是静默消失。
 *
 * ⚠️ 这一层的**执行环境**仍然只是 Node：`import.meta.glob` / Vite 的
 * 预打包行为、Worker 里的 `self.Prism` 那一段都不在这条链路上。
 * 那些要真浏览器（本机起不来 headless Chrome，见 `docs/04` 的外部受阻项）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkCoverage,
  defaultPrismLanguages,
  type PrismLike,
  PRISM_LANGUAGES_WITHOUT_GRAMMAR,
  resolveComponentLoadOrder,
} from '@markdownbuddy/md-render';

import { PRISM, requirePrism } from './prism.ts';

/**
 * ⚠️ 路径必须过 `fileURLToPath`，不能读 `.pathname` ——
 * 这个仓库的目录名里有中文（`20260911——MarkdownBuddy`），
 * `.pathname` 会把它们百分号编码，于是读到的是一个不存在的文件。
 */
const SOURCE_PATH = fileURLToPath(new URL('./prism.ts', import.meta.url));

/** 按**书写顺序**抽出 `import 'prismjs/components/prism-x.js'` 里的 `x`。 */
function importedComponents(): readonly string[] {
  const source = readFileSync(SOURCE_PATH, 'utf8');
  const names: string[] = [];

  for (const line of source.split('\n')) {
    const match = /^import 'prismjs\/components\/prism-([^']+)\.js';$/.exec(line.trim());
    if (match !== null) {
      names.push(match[1] as string);
    }
  }

  // 自检：正则没匹配到东西的话，下面那条 `deepEqual([], 28 项)` 会红 ——
  // 但红得看不出是"抽取坏了"还是"清单真的空了"，所以先在这里说清楚。
  assert.ok(
    source.includes('createPrismHighlightRegistry'),
    '前置自检：读到的应当就是 prism.ts（路径没读错）',
  );
  assert.ok(names.length > 10, `前置自检：抽取应当命中那批组件 import，实得 ${names.length} 条`);

  return names;
}

test('装载清单与 md-render 算出来的顺序**逐项相等** —— 顺序错了应用起不来，漏了则静默不高亮', () => {
  assert.deepEqual(importedComponents(), resolveComponentLoadOrder());
});

test('核心在组件之前 —— 组件脚本引用的是核心挂在全局上的那个 Prism', () => {
  const source = readFileSync(SOURCE_PATH, 'utf8');
  const core = source.indexOf("import 'prismjs';");
  const firstComponent = source.indexOf("import 'prismjs/components/");

  assert.ok(core >= 0, '前置自检：核心那行 import 应当在');
  assert.ok(firstComponent >= 0, '前置自检：组件那行 import 应当在');
  // 顺序反了的话，`Prism` 还是 `undefined`，第一个组件脚本就会在求值期抛。
  assert.ok(core < firstComponent, '核心必须在组件之前');
});

test('别名表里每个语言都真的装上了（`has()` 与真跑一遍都要过）', () => {
  const languages = defaultPrismLanguages();
  assert.ok(languages.length >= 20, `前置自检：语言清单不该这么短，实得 ${languages.length}`);

  for (const language of languages) {
    assert.equal(PRISM.has(language), true, `语言 ${language} 没有登记 tokenizer`);
    // 真跑一遍：tokenizer 抛错 / 覆盖校验不过都会让 `degraded` 为真。
    // 空源码是刻意的 —— 这里要验的是"语法装上了且能跑"，不是"高亮好不好看"
    // （那由 md-render 的 `prism.test.ts` 用 20 组真实输入守着）。
    const result = PRISM.highlight('', language);
    assert.equal(result.degraded, false, `语言 ${language} 跑出来是降级的：${String(result.degradedReason)}`);
    assert.equal(result.language, language);
  }
});

test('html 走的是 markup 组件（唯一一处"组件名 ≠ 语言键"）', () => {
  const result = PRISM.highlight('<a href="#">x</a>', 'html');

  assert.equal(result.degraded, false, 'html 的语法是 `markup` 组件提供的，装载清单里漏了它就这样');
  assert.equal(result.tokens.map((token) => token.text).join(''), '<a href="#">x</a>');
});

test('没有语法的语言**显式降级**，而不是静默消失', () => {
  // `typst` 在 prismjs 1.29 的 298 个语言里没有。它被显式登记在
  // `PRISM_LANGUAGES_WITHOUT_GRAMMAR` 里 —— 于是"标签显示了但永远不高亮"
  // 是一个**已知**状态，而不是一个没人发现的状态。
  assert.ok(PRISM_LANGUAGES_WITHOUT_GRAMMAR.includes('typst'));
  assert.equal(PRISM.has('typst'), false);

  const result = PRISM.highlight('= 标题', 'typst');
  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'no-tokenizer');
  // 降级改的是 token，不改用户写的那个语言名 —— 界面上仍然显示 `typst`。
  assert.equal(result.language, 'typst');
  assert.deepEqual(checkCoverage('= 标题', result.tokens), {
    ok: true,
    joined: '= 标题',
    reason: null,
  });
});

test('装载守卫：没挂上 / 挂了但没有 languages，都要当场带话说出来', () => {
  // 这条门禁守的是文件头那句"装载失败要在**启动时**炸"。它原来是模块顶层的
  // 一个 `if`，所以**一条用例都问不到它**（模块只求值一次，没法卸载重来）。
  assert.throws(
    () => requirePrism(undefined),
    /Prism 没装载成功/,
    '核心没被求值时必须抛，而且话要说清楚 —— 否则症状是"所有代码块都没有颜色"',
  );

  // 只判"在不在"是不够的：`Prism` 存在但 `languages` 缺失（组件脚本没生效）时，
  // 少判这一条就会让下游抛一个与"装载失败"毫无字面关联的错误，排查方向直接跑偏。
  assert.throws(
    () => requirePrism({ languages: undefined } as unknown as PrismLike),
    /Prism 没装载成功/,
  );

  // 正常时**原样返回同一个对象**（不复制）：下游拿到的必须是组件挂上去的那一份，
  // 否则"注册表读到的 Prism"与"组件写入的 Prism"会变成两个对象。
  const good: PrismLike = { languages: {}, tokenize: () => [] };
  assert.equal(requirePrism(good), good);

  // 真装载路径与上面这条是同一条：`PRISM` 是从这个函数里出来的。
  assert.ok(PRISM.has('javascript'), '前置自检：真 PRISM 应当已经装好了');
});
