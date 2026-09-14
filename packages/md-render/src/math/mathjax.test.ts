/**
 * MathJax 适配器的测试 —— 用**真库**跑，理由与 `katex.test.ts` 一样：
 * 要防的是"上游行为变了"，替身测不出来。
 *
 * ## 这里验的几件事，替身一件都验不了
 *
 * 1. **产物里真的是一段自包含的 SVG**（`fontCache: 'local'` 的后果），
 *    不是靠页面级样式表才显示得出来的 `<use>` 引用。
 * 2. **字体变体是 eager 的** —— `\mathbb` 这类字母表不需要任何异步加载。
 *    这正是**选 v3 而不是 v4** 的判据（v4 要预加载 10 MB，见 `mathjax.ts` 文件头），
 *    所以要有一条断言钉住它，别哪天悄悄退化。
 * 3. **MathJax 不抛错，但本适配器把它判成失败** —— 这是这个文件存在的主要理由。
 * 4. **包名写错是静默的**（v3 既不抛也不警告），所以守护只能是**行为探针**。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import katex from 'katex';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

import { createKatexRenderer, KATEX_RENDERER_NAME } from './katex.ts';
import {
  createMathJaxRenderer,
  hasMathJaxError,
  mathJaxErrorMessage,
  MATHJAX_ERROR_MARKERS,
  MATHJAX_OUTPUT_MARKER,
  MATHJAX_RENDERER_NAME,
  type MathJaxAdaptor,
  type MathJaxModules,
} from './mathjax.ts';
import { createMathRegistry } from './tex.ts';

// ---------------------------------------------------------------------------
// 把真 MathJax 装成 `MathJaxModules`
// ---------------------------------------------------------------------------

/**
 * 测试里只启用四个包（够验机制即可）。`physics` 与 `colorv2` 不在
 * `AllPackages` 数组里，但配置已被它 require 进来 —— 产品清单会把它们加上。
 *
 * 真正的产品清单在 `apps/desktop/src/reading/mathjax.ts`，那边配了逐包探针门禁。
 */
const PACKAGES = ['base', 'ams', 'mhchem', 'physics'] as const;

/** 加载并拼装。`AllPackages.js` 的 import 会把**全部**配置模块 require 进来（副作用）。 */
async function loadMathJax(packages: readonly string[] = PACKAGES): Promise<MathJaxModules> {
  const [mj, tex, svg, lite, handler] = await Promise.all([
    import('mathjax-full/js/mathjax.js'),
    import('mathjax-full/js/input/tex.js'),
    import('mathjax-full/js/output/svg.js'),
    import('mathjax-full/js/adaptors/liteAdaptor.js'),
    import('mathjax-full/js/handlers/html.js'),
  ]);

  return {
    mathjax: mj.mathjax as MathJaxModules['mathjax'],
    liteAdaptor: lite.liteAdaptor as MathJaxModules['liteAdaptor'],
    createInputJax: (options) => new tex.TeX({ ...options, packages: [...options.packages] }),
    createOutputJax: (options) => new svg.SVG({ ...options }),
    registerHandler: handler.RegisterHTMLHandler,
    packages,
  };
}

/** 直接建一份引擎，用来观察**库本身**的行为（不经过适配器）。 */
async function rawEngine(packages: readonly string[] = PACKAGES) {
  const modules = await loadMathJax(packages);
  const adaptor = modules.liteAdaptor();
  modules.registerHandler(adaptor);
  const document = modules.mathjax.document('', {
    InputJax: modules.createInputJax({ packages: [...packages] }),
    OutputJax: modules.createOutputJax({ fontCache: 'local' }),
  });
  return { adaptor, document };
}

// ---------------------------------------------------------------------------
// 工厂的守卫
// ---------------------------------------------------------------------------

test('注入的东西不是 MathJax 时当场抛错', () => {
  assert.throws(() => createMathJaxRenderer({} as MathJaxModules), /mathjax\.document/);
});

test('`MathJaxModules` 的五个部件都能用（导出名变了会红）', async () => {
  // 这条挡的是"库改了导出名"这类静默失效：五个部件里错一个，装配出来的东西
  // 会在第一次渲染时才炸（或者更糟 —— 拿到 undefined 但没人检查）。
  const modules = await loadMathJax();
  assert.equal(typeof modules.mathjax.document, 'function');
  assert.equal(typeof modules.liteAdaptor, 'function');
  assert.equal(typeof modules.createInputJax, 'function');
  assert.equal(typeof modules.createOutputJax, 'function');
  assert.equal(typeof modules.registerHandler, 'function');
});

// ---------------------------------------------------------------------------
// 渲染的真产物
// ---------------------------------------------------------------------------

test('行内公式渲染成自包含的 SVG（不是靠页面样式表才显示的引用）', async () => {
  const render = createMathJaxRenderer(await loadMathJax());
  const html = render({ source: 'x^2', displayMode: false });

  assert.ok(html.includes(MATHJAX_OUTPUT_MARKER), '最外层应当是 mjx-container');
  assert.ok(html.includes('<svg'), 'SVG 输出里应当有真的 <svg>');
  assert.equal(hasMathJaxError(html), false, '正常公式不该带错误标记');

  // `fontCache: 'local'` 的后果：字形路径**内联在公式自己的产物里**。
  // `'global'` 的话这里会只剩 `<use xlink:href="#…">`，而它在 innerHTML 注入的
  // 场景下没有页面级的字典可查 —— 那才是真正会出事的写法。
  assert.ok(html.includes('<path'), '字形路径应当在产物里（fontCache: local）');
});

test('显示模式真的传到了渲染器（`display="true"`）', async () => {
  const render = createMathJaxRenderer(await loadMathJax());
  const inline = render({ source: 'x^2', displayMode: false });
  const display = render({ source: 'x^2', displayMode: true });

  assert.equal(inline.includes('display="true"'), false, '行内不该带 display="true"');
  assert.ok(display.includes('display="true"'), '显示模式应当带 display="true"');
});

test('字体变体是 eager 的：`\\mathbb` / `\\mathcal` / `\\mathfrak` 都不需要异步加载', async () => {
  // **这条是"选 v3 而不是 v4"的判据**。v4 的模块 API 里 `\mathbb` 会抛
  // `MathJax retry -- an asynchronous action is required`（字体数据是按需加载的），
  // 所以那边要预加载 10 MB。v3 的 SVG 字体是 eager 的（1.0 MB）。
  // 哪天这条红了，说明上游改了加载模型 —— 那时要重新评估版本选择，不是改断言。
  const render = createMathJaxRenderer(await loadMathJax());

  for (const source of ['\\mathbb{K}', '\\mathcal{L}', '\\mathfrak{g}', '\\mathsf{A}', '\\mathtt{x}']) {
    const html = render({ source, displayMode: false });
    assert.equal(hasMathJaxError(html), false, `${source} 应当有真的字形`);
    assert.ok(html.includes('<path'), `${source} 的字形应当是路径`);
  }
});

test('KaTeX 不认、MathJax 认的宏包真的能渲染（`\\ce` 来自 mhchem、`\\dv` 来自 physics）', async () => {
  // 这条是整个"降级链"的**价值证明**：如果 MathJax 也画不出来，
  // 那我们只是把一个空白换成了另一个空白。
  const render = createMathJaxRenderer(await loadMathJax());

  for (const source of ['\\ce{H2O}', '\\dv{f}{x}']) {
    const html = render({ source, displayMode: false });
    assert.equal(hasMathJaxError(html), false, `${source} 应当是合法公式`);
    assert.ok(html.includes('<svg'));
  }
});

// ---------------------------------------------------------------------------
// 核心：错误框必须被判成失败
// ---------------------------------------------------------------------------

test('未定义的命令：MathJax 自己不抛，但适配器要判成失败', async () => {
  // 先证"库本身不抛" —— 这是本适配器存在的全部理由。断言写在测试里，
  // 上游哪天改成抛错，这条会红，提醒我们把负面守卫降级成注释。
  const { adaptor, document: raw } = await rawEngine();
  const rawHtml = adaptor.outerHTML(raw.convert('\\notacommand{a}', { display: false }));
  assert.equal(
    hasMathJaxError(rawHtml),
    true,
    '前置自检：库把未知命令画成了错误框（而不是抛错）',
  );
  assert.ok(rawHtml.includes(MATHJAX_OUTPUT_MARKER), '前置自检：库仍然返回了一段合法 HTML');

  // 适配器把它判成失败，让降级链继续走到"可读源码"。
  const render = createMathJaxRenderer(await loadMathJax());
  assert.throws(() => render({ source: '\\notacommand{a}', displayMode: false }), /错误框/);
});

test('未闭合花括号也是失败（并带上 MathJax 记的错误原文）', async () => {
  const render = createMathJaxRenderer(await loadMathJax());

  assert.throws(
    () => render({ source: '\\frac{1}{', displayMode: false }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /错误框/);
      // `data-mjx-error` 里带着错误原文 —— 报错信息要说得出"是哪一步错的"。
      assert.ok(error.message.length > 'MathJax 把这个公式画成了错误框'.length + 4);
      return true;
    },
  );
});

test('形态守卫：产物里没有 `mjx-container` 时抛错（库换了版式）', async () => {
  // 真库不会产出这种东西，所以这条用替身 —— 替换的是**最外圈**的 adaptor，
  // 也就是序列化那一步（不是顶掉 MathJax 本身）。
  const modules = await loadMathJax();
  const broken: MathJaxModules = {
    ...modules,
    liteAdaptor: (): MathJaxAdaptor => ({ outerHTML: () => '<div>x^2</div>' }),
  };

  assert.throws(
    () => createMathJaxRenderer(broken)({ source: 'x^2', displayMode: false }),
    new RegExp(MATHJAX_OUTPUT_MARKER),
  );
});

// ---------------------------------------------------------------------------
// 判定函数本身
// ---------------------------------------------------------------------------

test('错误判定：三个标记各自都成立，且互不误报', () => {
  assert.deepEqual([...MATHJAX_ERROR_MARKERS], ['data-mjx-error', 'mjx-error', 'merror']);

  for (const marker of MATHJAX_ERROR_MARKERS) {
    assert.equal(hasMathJaxError(`<mjx-container ${marker}="x"></mjx-container>`), true, marker);
  }

  const good = '<mjx-container class="MathJax" jax="SVG"><svg></svg></mjx-container>';
  assert.equal(hasMathJaxError(good), false, '正常产物不许被判成错误');
});

test('错误原文会从 HTML 转义还原出来', () => {
  // 属性里是转义过的文本；不还原的话报错信息长这样：`\notacommand &lt;a&gt;`。
  const html =
    '<mjx-container data-mjx-error="Undefined control sequence \\notacommand &lt;a&gt;"></mjx-container>';
  assert.equal(mathJaxErrorMessage(html), 'Undefined control sequence \\notacommand <a>');
  assert.equal(mathJaxErrorMessage('<mjx-container></mjx-container>'), null, '没有该属性时是 null');
});

test('形态标记的字面量被钉住（判据本身不许悄悄变松）', () => {
  // 这条是**突变验证逼出来的**，不是先想出来的：把 `MATHJAX_OUTPUT_MARKER`
  // 改成 `'MathJax'` 时，同一批 23 条突变里只有它不红 —— 因为测试全都**引用常量**，
  // 常量与断言一起动；而 `'MathJax'` 恰好是产物里 `class="MathJax"` 的子串，
  // 判据从"最外层必须是 mjx-container"退化成"随便哪个属性里出现 MathJax 就行"，
  // 却一条断言都不破。
  //
  // 所以"正面守卫到底在找什么"要在这里**写死一次**：它是跨包的**契约**
  // （应用层拿 `mjx-container` 判定"产物是不是 MathJax 的"），不是实现细节。
  //
  // 错误标记那一组已经被 '错误判定' 用例用同样的方式钉住了，两者对称。
  assert.equal(MATHJAX_OUTPUT_MARKER, 'mjx-container');
});

// ---------------------------------------------------------------------------
// 端到端：链上第二个渲染器
// ---------------------------------------------------------------------------

test('KaTeX 失败 → MathJax 接住：`renderer` 是 mathjax，且**不算降级**（不是 degraded）', async () => {
  // 这是产品决策「KaTeX 默认 + 失败自动降级 MathJax」的活证据。
  // 也是"降级"这个词的边界：链上有东西画出来了，就不该叫 degraded。
  const registry = createMathRegistry([
    [KATEX_RENDERER_NAME, createKatexRenderer(katex)],
    [MATHJAX_RENDERER_NAME, createMathJaxRenderer(await loadMathJax())],
  ]);

  const result = registry.render('\\ce{H2O}');

  assert.equal(result.renderer, MATHJAX_RENDERER_NAME);
  assert.equal(result.degraded, false);
  assert.notEqual(result.html, null);
  assert.equal(result.failures.length, 1, 'KaTeX 那次失败要留在 failures 里');
  assert.equal(result.failures[0]?.renderer, KATEX_RENDERER_NAME);
  assert.match(result.failures[0]?.reason ?? '', /renderer-threw/);
});

test('两个渲染器都画不出来时，**最终**仍然是"可读源码"而不是红框', async () => {
  // 接 MathJax 之前的那条验收（"解析失败时降级为可读源码而不是空白"）**没有被推翻**：
  // 它只是从"KaTeX 失败就算失败"变成了"链上全失败才算失败"。
  // 没有适配器里那条错误框判据的话，这条会红 —— 用户会看到红框而不是源码。
  const registry = createMathRegistry([
    [KATEX_RENDERER_NAME, createKatexRenderer(katex)],
    [MATHJAX_RENDERER_NAME, createMathJaxRenderer(await loadMathJax())],
  ]);

  const result = registry.render('\\notacommand{a}');

  assert.equal(result.html, null, '全链失败 ⇒ 请显示源码');
  assert.equal(result.degraded, true);
  assert.equal(result.renderer, null);
  assert.equal(result.source, '\\notacommand{a}', '降级时 source 永远是输入源码');
  assert.equal(result.failures.length, 2, '两个渲染器各留一条原因');
  assert.deepEqual(
    result.failures.map((failure) => failure.renderer),
    [KATEX_RENDERER_NAME, MATHJAX_RENDERER_NAME],
    '原因按尝试顺序',
  );
});

// ---------------------------------------------------------------------------
// 包名写错是静默的 —— 判据只能是行为探针
// ---------------------------------------------------------------------------

test('v3 对没注册过的包名**既不抛也不警告**（所以守护必须是行为探针）', async () => {
  // 这条钉的是一个**事实**，不是一个期望：它解释了为什么应用层的门禁写成
  // "逐包一个代表宏，断言真的画出来"，而不是"盯 console.warn"。
  // 哪天 v3 改成抛错/警告，这条会红 —— 那说明可以用更便宜的判据了，是好事。
  const warned: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warned.push(args.map((arg) => String(arg)).join(' '));
  };
  let threw: unknown = null;

  try {
    // `AllPackages.js` 的 import 已经注册了全部配置，所以这里随便写一个名字。
    await rawEngine(['base', 'definitely-not-a-package']);
  } catch (error) {
    threw = error;
  } finally {
    console.warn = original;
  }

  assert.equal(threw, null, 'v3 不会因为包名不认识而抛错');
  assert.deepEqual(warned, [], 'v3 也不会警告 —— 静默忽略');
});

test('门禁本身有牙：**少启用一个包**时，那个包的代表宏必须是错误框', async () => {
  // 上一条说"写错包名静默"，这条证明"那静默不会骗过探针"：
  // 只要探针真的按行为判（不是看有没有报错），少一个包就会被抓住。
  const render = createMathJaxRenderer(await loadMathJax(['base', 'ams']));

  assert.throws(
    () => render({ source: '\\ce{H2O}', displayMode: false }),
    /错误框/,
    '没启用 mhchem 时 `\\ce` 应当被判成失败，而不是"渲染成功"',
  );
});

test('启用的包全都在 v3 的清单里（清单是库给的，不是手抄的）', () => {
  // `AllPackages` 是库自己的列表；`physics` / `colorv2` 有配置但不在数组里，
  // 所以产品清单是"AllPackages − 排除项 + 这两个"。这条把 `physics`/`colorv2`
  // 不在数组里这个事实钉住 —— 免得下一个人以为读库代码就能读全。
  assert.equal(AllPackages.includes('physics'), false);
  assert.equal(AllPackages.includes('colorv2'), false);
  assert.ok(AllPackages.includes('base') && AllPackages.includes('mhchem'));
  // 这几个是我们**故意**排除的（见应用层的理由表），库里默认是启用的。
  for (const excluded of ['noundefined', 'noerrors', 'html', 'verb']) {
    assert.ok(AllPackages.includes(excluded), `${excluded} 本该在默认清单里，排除是有意的`);
  }
  // ⚠️ 而 `setoptions` 在 v3 的清单里**没有**（30 项里查不到）—— 所以应用层那条
  // "排除 setoptions" 目前是**空操作**：它不生效靠的是"没被列进 packages"，
  // 不是"被减掉了"。这条断言就是把这件事记在库里：哪天上游把它并进默认清单，
  // 这里会红 —— 那时那条排除才真的开始承重，要给它配探针。
  assert.equal(AllPackages.includes('setoptions'), false);
});
