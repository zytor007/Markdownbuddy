/**
 * 公式接线的测试 —— 应用层往渲染器里注入了什么，以及它真的生效了。
 *
 * ## 为什么这一层也要测
 *
 * `md-render` 那边已经证明过"公式能渲染"（`math/paint.test.ts` 用的是真 KaTeX）。
 * 但**接线**是另一条路径，任何一处漏掉，症状都是"公式显示成源码"，而包内测试全绿：
 *
 * - 注册表建没建、建的时候装的是谁；
 * - `MOUNT_OPTIONS` 有没有真的传到 `renderInto`（漏传 = 行内公式全变源码）；
 * - 块级公式有没有人去调 `registry.mount()`（漏了 = 块级公式全变源码）。
 *
 * ## 渲染器用真 KaTeX，DOM 用 md-render 导出的那份替身
 *
 * 真库的理由和包内一样：要防的是"上游行为变了"，替身测不出来。
 *
 * 替身刻意**不**在应用层再写一个 —— 两份替身一旦分叉，"两处验的是同一个契约"
 * 就没人保证了。所以 `md-render` 把 `fake-dom.ts` 作为子路径显式导出
 * （`@markdownbuddy/md-render/fake-dom`），它在运行时链路上没有任何位置。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  element,
  hasMathJaxError,
  KATEX_RENDERER_NAME,
  MATH_STATE_ATTR,
  mathElement,
  MATHJAX_RENDERER_NAME,
  renderDocument,
  renderInto,
  splitBlocks,
  text,
  type RenderNode,
} from '@markdownbuddy/md-render';
import { createFakeDom, fakeElement, toRenderTree, type FakeElement } from '@markdownbuddy/md-render/fake-dom';

import { BLOCKS, mountBlocks, mountDocument } from './blocks.ts';
import { MATH, MOUNT_OPTIONS } from './math.ts';
import {
  MATHJAX_EXCLUDED_PACKAGES,
  MATHJAX_PACKAGES,
  MATHJAX_RENDERER,
} from './mathjax.ts';

/** 替身元素 → 真实元素类型。替身见 `md-render/src/fake-dom.ts`（形式 cast）。 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

interface Rendered {
  readonly container: FakeElement;
  readonly handles: readonly { destroy(): void }[];
}

/**
 * 走一遍应用层的入口：`mountDocument`（建树 + 挂重块）。
 *
 * 有几条用例要**只看中间状态**（比如"建树阶段不该画块级公式"），所以下面还留了
 * 直接调 `renderInto` / `mountBlocks` 的写法。两者都保留是有意的：
 * 分开调证明每一步的行为，合起来证明入口把它们串对了。
 */
function renderAndMount(markdown: string): Rendered {
  const fake = createFakeDom();
  const container = fakeElement(fake, 'article');
  const { nodes } = renderDocument(markdown, {});

  return { container, handles: mountDocument(asElement(container), nodes, fake.document) };
}

/** 取第 0 块的第 `index` 个子节点，并断言它确实是元素（防断言空转）。 */
function childOf(container: FakeElement, index: number): FakeElement {
  const child = container.children[index];
  assert.equal(child?.kind, 'element', `第 ${index} 个子节点应当是元素`);
  if (child?.kind !== 'element') {
    throw new Error('不可达');
  }
  return child;
}

// ---------------------------------------------------------------------------
// 接线本身
// ---------------------------------------------------------------------------

test('注册表里装了两个渲染器，**顺序**是 KaTeX 在前、MathJax 在后', () => {
  // 顺序即优先级：KaTeX 快、产物小、MathJax 只补它不认的写法。
  // 反过来接的话每个公式都会先走 MathJax（SVG 产物大十几倍），而症状只是
  // "文档变慢、公式变重"—— 没人会联想到是注册顺序。
  assert.deepEqual([...MATH.names()], [KATEX_RENDERER_NAME, MATHJAX_RENDERER_NAME]);
  assert.equal(MATH.has(KATEX_RENDERER_NAME), true);
  assert.equal(MATH.has(MATHJAX_RENDERER_NAME), true);
});

test('MOUNT_OPTIONS 的形状被钉住 —— 接线被改宽 / 改窄都得先改这条', () => {
  assert.deepEqual(Object.keys(MOUNT_OPTIONS).sort(), ['math']);
  assert.equal(
    MOUNT_OPTIONS.math,
    MATH,
    '必须是同一个单例：每次渲染新建一个注册表等于反复重建同一张 Map',
  );
});

test('块注册表认得出公式块，且它真的有 mounter', () => {
  const { nodes } = renderDocument('$$\nx^2\n$$\n', {});
  const block = splitBlocks(nodes)[0];
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');

  assert.equal(BLOCKS.resolve(block).name, 'math');
  assert.equal(BLOCKS.isHeavy(block), true, '公式块是重组件 —— 这是它走延迟挂载的前提');
  assert.notEqual(
    BLOCKS.resolve(block).mount,
    undefined,
    '没有 mounter 的话 `mountBlocks` 会静默跳过它（判据就是 `mount !== undefined`）',
  );
});

// ---------------------------------------------------------------------------
// 行内公式：建树时同步渲染
// ---------------------------------------------------------------------------

test('行内公式：`renderInto` 传了 options，所以它被真的渲染出来了', () => {
  const { container } = renderAndMount('当 $x^2$ 时。\n');

  const para = childOf(container, 0);
  assert.equal(para.tag, 'p');
  const formula = para.children[1];
  assert.equal(
    formula?.kind === 'element' ? formula.attrs['data-math'] : undefined,
    'inline',
    '前置自检：样例里的第二个子节点应当是行内公式',
  );
  if (formula?.kind !== 'element') {
    throw new Error('不可达');
  }

  assert.equal(formula.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(formula.innerHTML ?? '', /class="katex"/);
});

// ---------------------------------------------------------------------------
// 块级公式：两段式（建树不管，挂载才画）
// ---------------------------------------------------------------------------

test('块级公式是**两段式**：renderInto 之后仍是源码，mountBlocks 之后才是产物', () => {
  // 这条是这一步存在的理由。前半段证明"建树确实不管块级"（否则它会被画两次），
  // 后半段证明"真的有人去调 registry.mount()" —— 少了后半段，块级公式全是源码
  // 而且不报错，这是本轮修掉的那个缺口。
  const fake = createFakeDom();
  const container = fakeElement(fake, 'article');
  const { nodes } = renderDocument('$$\nf(x) = x^2\n$$\n', {});

  renderInto(asElement(container), nodes, fake.document, MOUNT_OPTIONS);

  const block = childOf(container, 0);
  assert.equal(block.attrs['data-block'], 'math', '前置自检：第 0 块应当是公式块');
  assert.equal(
    block.attrs[MATH_STATE_ATTR],
    undefined,
    '建树阶段不该画块级公式 —— 画了的话它会被画两次，延迟挂载也就白做了',
  );
  // ⚠️ 比"内容"而不是比"替身节点"：替身的元素/文本节点带着 `parentNode` /
  // `listeners` / `innerHTML` 这些记录字段，直接 `deepEqual(block.children, …)`
  // 会把断言的成败绑在替身的内部形状上 —— 替身加一个字段，这条与公式无关的
  // 用例就红了（本轮加 `tagName` 时它正是这么红的）。走 `toRenderTree` 之后，
  // 比的是"这棵树渲染出来是什么样"。
  assert.deepEqual(toRenderTree(block.children), [{ kind: 'text', text: 'f(x) = x^2' }]);

  mountBlocks(asElement(container), nodes);

  assert.equal(block.attrs[MATH_STATE_ATTR], 'rendered', '挂载阶段必须把它画出来');
  assert.match(block.innerHTML ?? '', /katex-display/, '显示模式要多一层 katex-display');
});

// ---------------------------------------------------------------------------
// 降级
// ---------------------------------------------------------------------------

test('渲染不了的公式降级成源码，并带上 degraded 标记（两种形态都验）', () => {
  const { container } = renderAndMount('行内 $\\notacommand{a}$ 与\n\n$$\\notacommand{b}$$\n');

  // 行内：`renderInto` 阶段就被打成降级。
  const inline = childOf(container, 0).children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(inline.textContent, '\\notacommand{a}');

  // 块级：`mountBlocks` 阶段打成降级。
  const block = childOf(container, 1);
  assert.equal(block.attrs['data-block'], 'math', '前置自检：第 1 块应当是公式块');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(block.textContent, '\\notacommand{b}');
});

// ---------------------------------------------------------------------------
// 挂载的护栏
// ---------------------------------------------------------------------------

test('块与元素对不上时当场抛错 —— 错位挂载会把内容画到别的块上', () => {
  const fake = createFakeDom();
  const empty = fakeElement(fake, 'article');
  const { nodes } = renderDocument('$$\nx^2\n$$\n', {});

  assert.throws(() => mountBlocks(asElement(empty), nodes), /对不上/);
});

test('挂载交回的手柄可以 destroy，且 destroy 不抛', () => {
  const { handles } = renderAndMount('$$\nx^2\n$$\n');

  assert.equal(handles.length, 1, '样例里应当只有一个可挂载的块');
  for (const handle of handles) {
    assert.doesNotThrow(() => handle.destroy());
  }
});

test('没有可挂载的块时不抛错，也不交回手柄', () => {
  // 普通段落没有 mounter —— `mountBlocks` 必须跳过它，而不是拿 `isHeavy` 当判据
  // 去调 `mount()`（那会抛"还没有 mounter"，看起来像 bug）。
  const { handles } = renderAndMount('# 标题\n\n正文。\n');

  assert.deepEqual(handles, []);
});

test('只挂"有 mounter 的块"：是 heavy 但还没有生产者的块要跳过', () => {
  // `chart` 是 §4.2 定下的 `isHeavy`，但它的渲染在 M2（契约先落、生产者后到）。
  // 拿 `isHeavy` 当判据的话，这里会去调它的 `mount()`，抛出来的却是
  // "还没有 mounter" —— 一个**配置错误**的报错，出现在一份合法文档上。
  const fake = createFakeDom();
  const container = fakeElement(fake, 'article');
  const nodes: readonly RenderNode[] = [
    element('div', { 'data-block': 'chart' }, [text('图')]),
    mathElement('x^2', true),
  ];

  renderInto(asElement(container), nodes, fake.document, MOUNT_OPTIONS);
  const handles = mountBlocks(asElement(container), nodes);

  assert.equal(handles.length, 1, '只该挂上公式那一块');
  assert.equal(
    childOf(container, 0).attrs[MATH_STATE_ATTR],
    undefined,
    '图表块不该被碰 —— 它没有 mounter',
  );
  assert.equal(childOf(container, 1).attrs[MATH_STATE_ATTR], 'rendered');
});

test('`mountDocument` 是应用层的入口：一篇文档里两种公式同时成为真实产物', () => {
  // 其余用例各自只盯一层。这条盯的是**入口把两层都串上了** ——
  // 组件那边只调这一个函数，它漏了哪一层，产品里就少哪一层。
  const { container, handles } = renderAndMount('行内 $x^2$ 与\n\n$$y^2$$\n');

  const inline = childOf(container, 0).children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(inline.innerHTML ?? '', /class="katex"/);
  assert.doesNotMatch(
    inline.innerHTML ?? '',
    /katex-display/,
    '行内公式不该被渲染成显示模式（`displayMode` 传错的症状就是这个）',
  );

  const block = childOf(container, 1);
  assert.equal(block.attrs['data-block'], 'math');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(block.innerHTML ?? '', /katex-display/);

  assert.equal(handles.length, 1, '只有块级那一块需要保管手柄');
});

// ---------------------------------------------------------------------------
// MathJax 侧：包清单的正确性
// ---------------------------------------------------------------------------
//
// ⚠️ 这一段的判据是**行为**，不是"盯控制台"。理由是实测出来的：
// v3 给一个没注册过的包名**既不抛也不警告**（静默忽略），所以没有任何
// 便宜的判据能替代"把那个包的代表宏画一遍"。
//
// 探针表与 `MATHJAX_PACKAGES` **必须一一对应**（下面第一条断言钉住）：
// 往清单里加一个包而不给它配探针，测试就红 —— 反过来，探针画不出来也红。
// 两个方向都堵住了，"漏一个包"才不可能悄悄溜过去。

/** 每个启用的包一个代表宏。**必须与 `MATHJAX_PACKAGES` 同集合**。 */
const PACKAGE_PROBES: Readonly<Record<string, string>> = {
  ams: '\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}',
  amscd: '\\begin{CD} A @>f>> B \\end{CD}',
  base: 'x^2',
  bbox: '\\bbox[red]{x}',
  boldsymbol: '\\boldsymbol{\\alpha}',
  braket: '\\braket{a|b}',
  bussproofs: '\\begin{prooftree}\\AxiomC{$A$}\\end{prooftree}',
  cancel: '\\cancel{x}',
  cases: '\\begin{numcases}{f(x)=} 1 & x>0 \\end{numcases}',
  centernot: '\\centernot{=}',
  color: '\\textcolor{red}{x}',
  colorv2: '\\color{red}x',
  empheq: '\\begin{empheq}{align}a&=b\\end{empheq}',
  enclose: '\\enclose{circle}{x}',
  extpfeil: '\\xlongequal{a}',
  gensymb: '\\degree',
  mathtools: '\\coloneqq',
  mhchem: '\\ce{H2O}',
  newcommand: '\\newcommand{\\RK}{\\mathbb{K}}\\RK',
  physics: '\\dv{f}{x}',
  textcomp: '\\textdegree',
  textmacros: '\\text{abc}',
  unicode: '\\unicode{x221E}',
  upgreek: '\\upalpha',
};

test('包清单与探针表一一对应（加包必须同时加探针）', () => {
  assert.deepEqual(
    Object.keys(PACKAGE_PROBES).sort(),
    [...MATHJAX_PACKAGES].sort(),
    '探针表与包清单必须同集合：少一个探针就等于那个包没人验',
  );
  assert.equal(new Set(MATHJAX_PACKAGES).size, MATHJAX_PACKAGES.length, '包名不许重复');
});

test('每个启用的包都真的画得出来（不是错误框、不是空白）', () => {
  // 这是"包清单写错了"唯一的判据 —— 见上面那段注释。
  const broken: string[] = [];

  for (const [name, source] of Object.entries(PACKAGE_PROBES)) {
    let html: string;
    try {
      html = MATHJAX_RENDERER({ source, displayMode: false });
    } catch (error) {
      broken.push(`${name}: 抛错 —— ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (hasMathJaxError(html)) {
      broken.push(`${name}: 产物是错误框（${source}）`);
    }
  }

  assert.deepEqual(broken, [], `有包没真的生效：\n${broken.join('\n')}`);
});

test('被排除的包必须表现出"被排除的样子"，而不是悄悄还在', () => {
  // 排除项的价值全在**行为**上。断言"名字不在数组里"是假绿 ——
  // 真正要钉的是"那个宏确实不再生效"。
  //
  // ⚠️ 判据要打在**对的渲染器**上。有些宏 KaTeX 本来就支持（`\verb`）或者
  // 它能安全处理（`\href` 在 `trust: false` 下会渲染内容但不产出链接），
  // 于是它们**永远走不到 MathJax** —— 那时候对整个注册表断言"应当降级"
  // 是在测 KaTeX，不是测排除项。所以下面分两种判据：
  //   · MathJax 独有的行为 ⇒ 直接调 `MATHJAX_RENDERER` 断言它拒绝；
  //   · 会影响最终产物的 ⇒ 对注册表断言那条**性质**（不是断言某个渲染器赢了）。
  assert.equal(MATHJAX_EXCLUDED_PACKAGES.has('noundefined'), true);
  for (const name of MATHJAX_EXCLUDED_PACKAGES) {
    assert.equal(
      MATHJAX_PACKAGES.includes(name),
      false,
      `${name} 既被排除又被启用 —— 两者必须互斥`,
    );
  }

  /** MathJax 必须拒绝这段源码（抛错 = 判失败 = 让降级链继续）。 */
  const mustRefuse = (source: string, why: string): void => {
    assert.throws(
      () => MATHJAX_RENDERER({ source, displayMode: false }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /错误框/, `${why}：应当被判成错误框`);
        return true;
      },
      why,
    );
  };

  // `noundefined` 若生效：`\notacommand` 会渲染成**红字**（不报错、也不进 failures）。
  // 排除后：MathJax 拒绝它，整条链降级成可读源码。
  mustRefuse('\\notacommand{a}', 'noundefined 必须被排除');
  const degraded = MATH.render('\\notacommand{a}');
  assert.equal(degraded.degraded, true, '未知命令必须降级成源码，而不是红字');
  assert.equal(degraded.renderer, null);

  // `noerrors` 若生效：未闭合的花括号会被"容忍"、继续排版。排除后是显式失败。
  assert.equal(MATH.render('\\frac{1}{').degraded, true, '未闭合的公式必须失败');

  // `html` 若生效：`\href`/`\class`/`\cssId`/`\style` 会让**文档**决定注入进
  // `innerHTML` 的 URL 与属性。排除后 MathJax 拒绝它。
  mustRefuse('\\href{javascript:alert(1)}{x}', 'html 必须被排除');
  mustRefuse('\\class{evil}{x}', 'html 必须被排除（连 class 注入也不行）');

  // 而最终产物里**不许出现任何链接** —— 这条把两条线一起钉住：
  // KaTeX 那边靠 `trust: false`（渲染内容但不产出链接），MathJax 那边靠排除 `html`。
  const href = MATH.render('\\href{javascript:alert(1)}{x}');
  const hrefHtml = href.html ?? '';
  assert.notEqual(hrefHtml, '', '前置自检：应该有东西渲染出来（KaTeX 会渲染内容但去掉链接）');
  assert.doesNotMatch(hrefHtml, /<a[\s>]/i, '产物里不许有锚点元素');
  assert.doesNotMatch(hrefHtml, /href\s*=/i, '产物里不许出现任何 href 属性');

  // `verb`（要动态加载等宽字体）与 `require`（让文档在运行时加载宏包）都要被拒。
  mustRefuse('\\verb|x|', 'verb 必须被排除');
  mustRefuse('\\require{bbox}x', 'require 不该能加载包');
  // `require` 没被注册，所以两个渲染器都画不出来 ⇒ 落到源码。
  assert.equal(MATH.render('\\require{bbox}x').degraded, true, '\\require 必须失败');
});

// ---------------------------------------------------------------------------
// MathJax 侧：端到端
// ---------------------------------------------------------------------------

test('KaTeX 不认的公式走 MathJax：行内与块级都变成真产物', () => {
  // 这是"降级链"在产品路径上的证据：`\ce` / `\dv` 是 KaTeX 明确不支持的写法，
  // 它们必须显示成公式（MathJax 画的），而不是源码。
  const { container } = renderAndMount('化学式 $\\ce{H2O}$ 与\n\n$$\\dv{f}{x}$$\n');

  const inline = childOf(container, 0).children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'rendered', 'KaTeX 失败后应当由 MathJax 画出来');
  assert.match(inline.innerHTML ?? '', /mjx-container/, '产物应当是 MathJax 的');

  const block = childOf(container, 1);
  assert.equal(block.attrs['data-block'], 'math');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(block.innerHTML ?? '', /mjx-container/);
});

test('两个渲染器都画不出来时，元素里仍然是**可读源码**（这条验收没被推翻）', () => {
  // 接 MathJax 之前的行为是"KaTeX 失败就降级成源码"。接上之后失败的定义变成
  // "链上全失败" —— 而这一次**必须**仍然落在源码上，不是 MathJax 的红框。
  // 少了适配器里那条错误框判据，这条会红。
  const { container } = renderAndMount('坏公式 $\\notacommand{a}$。\n');

  const inline = childOf(container, 0).children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(inline.textContent, '\\notacommand{a}', '降级时元素内容必须是源码本身');
  assert.equal(inline.innerHTML, null, '降级路径不许写入 HTML');
});

