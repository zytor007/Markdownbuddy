/**
 * 公式接线的测试 —— 应用层往渲染器里注入了什么，以及它真的生效了。
 *
 * ## 为什么这一层也要测
 *
 * `md-render` 那边已经证明过"公式能渲染"（`math/paint.test.ts` 用的是真 KaTeX）。
 * 但**接线**是另一条路径，任何一处漏掉，症状都是"公式显示成源码"，而包内测试全绿：
 *
 * - 注册表建没建、建的时候装的是谁；
 * - `MOUNT_OPTIONS` 有没有真的传到建树上（漏传 = 行内公式全变源码）；
 * - 块级公式有没有人去调 `registry.mount()`（漏了 = 块级公式全变源码）。
 *
 * ## 这些用例走的是**生产入口**
 *
 * T6b 之后应用层的入口是 `mountVirtualDocument`（`DocumentBody.tsx` 只调它）。
 * 本文件原来走 `blocks.ts` 的 `mountDocument` —— 虚拟化接上之后那个入口**没有
 * 生产调用者**了，于是这里的断言会变成"守一条没人走的路"：真正的入口上同一处漏了，
 * 这些用例照旧全绿。所以入口换成了 `mountVirtualDocument`。
 * （虚拟化本身怎么挂 / 怎么拆由 `virtual.test.ts` 验，这里只借它的入口。）
 *
 * 只有"块级公式是两段式"一条例外：那一条要**看中间状态**，而虚拟化把建树与挂载
 * 紧挨在一起（`attachBlocks` 里 `createNode` 与 `BLOCKS.mount` 两步相邻），中间态在
 * 外层观察不到 —— 所以它直接调那两个原语。
 *
 * ## 入口换掉时删了两条用例，写在这里而不是悄悄去掉
 *
 * - 「块与元素对不上时当场抛错」——它验的是 `mountBlocks` 自己那句数量断言。
 *   虚拟化的路径上**不存在这个前提**：元素是按窗口现建现插的，"第 i 个块配第 i 个
 *   元素"由插入顺序保证，判据在 `virtual.test.ts` 的「DOM 顺序始终是连续升序」与
 *   「首次 sync：只挂窗口那几块，且顺序与下标一致」里。留着它只能测一个没有生产
 *   调用者的函数。
 * - 「挂载交回的手柄可以 destroy」——**它本来就没有牙**：样例用的是公式块，而公式块
 *   的 `destroy()` 是**有意为空**的实现（KaTeX 产物是静态 DOM，没有实例 / 监听 /
 *   定时器可清，见 `md-render/src/blocks.ts` 里 math 插件那段注）。真正有清理动作的
 *   是图片块的句柄，那条带牙的用例在 `image/figure.test.ts`（断言
 *   `removeEventListener <img> click` 进了流水）。虚拟化路径上的卸载则由
 *   `virtual.test.ts` 的 `destroy` 用例覆盖 —— 本文件不复述。
 *
 * ## 渲染器用真 KaTeX，DOM 用 md-render 导出的那份替身
 *
 * 真库的理由和包内一样：要防的是"上游行为变了"，替身测不出来。
 *
 * 替身刻意**不**在应用层再写一个 —— 两份替身一旦分叉，"两处验的是同一个契约"
 * 就没人保证了。所以 `md-render` 把 `fake-dom.ts` 作为子路径显式导出
 * （`@markdownbuddy/md-render/fake-dom`），它在运行时链路上没有任何位置。
 */

import { ensureMath } from '../reading/math.ts';
await ensureMath();

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createNode,
  element,
  hasMathJaxError,
  KATEX_RENDERER_NAME,
  MATH_STATE_ATTR,
  mathElement,
  MATHJAX_RENDERER_NAME,
  renderDocument,
  splitBlocks,
  text,
  type RenderNode,
} from '@markdownbuddy/md-render';
import {
  createFakeDom,
  fakeElement,
  toRenderTree,
  type FakeElement,
  type FakeNode,
} from '@markdownbuddy/md-render/fake-dom';

import { BLOCKS } from './blocks.ts';
import { MATH, MOUNT_OPTIONS } from './math.ts';
import {
  MATHJAX_EXCLUDED_PACKAGES,
  MATHJAX_PACKAGES,
  MATHJAX_RENDERER,
} from './mathjax.ts';
import {
  mountVirtualDocument,
  SPACER_ATTR,
  SPACER_BOTTOM,
  SPACER_TOP,
  type SyncResult,
  type VirtualDocument,
} from './virtual.ts';

/** 替身元素 → 真实元素类型。替身见 `md-render/src/fake-dom.ts`（形式 cast）。 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

/**
 * 视口高给一个荒谬的大数：夹具要的是"整篇都在窗口里"，不是"模拟一屏"。
 *
 * 这些用例验的是**接线**（选项传没传到、`mounter` 有没有人调），不是窗口怎么算 ——
 * 窗口的判据在 `md-render/src/virtual/viewport.test.ts` 与 `virtual.test.ts` 里。
 */
const WHOLE_DOCUMENT = 1e9;

interface Mounted {
  readonly fake: ReturnType<typeof createFakeDom>;
  readonly host: FakeElement;
  readonly controller: VirtualDocument;
  readonly result: SyncResult;
  /** 窗口内的块，按块号升序 —— **已经剥掉两端的占位**。 */
  readonly blocks: readonly FakeElement[];
}

/** 元素上的 `data-spacer` 取值；不是元素就给 `undefined`。 */
function spacerRole(node: FakeNode | undefined): string | undefined {
  return node?.kind === 'element' ? node.attrs[SPACER_ATTR] : undefined;
}

/**
 * 走生产入口挂一篇渲染树：`mountVirtualDocument` + 一次覆盖全文的 `sync`。
 *
 * 返回的 `blocks` 是**剥掉占位之后**的块，所以用例里写 `blocks[0]` 就是第 0 块 ——
 * 不必到处 `children[index + 1]`，也就不会有人少加那个 `1`（少加了会取到上占位，
 * 而断言只会说"tag 对不上"，看不出是错位）。
 */
function mountNodes(nodes: readonly RenderNode[]): Mounted {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document);
  const result = controller.sync(0, WHOLE_DOCUMENT);

  // ── 夹具自检（工作约定：前置没造出来 ⇒ 断言恒真 ⇒ 假绿）───────────────
  // 窗口必须覆盖全文。否则 `blocks[i]` 取到的不是第 i 块（甚至取不到），
  // 而用例看上去照旧"通过"。
  assert.deepEqual(
    [result.window.start, result.window.end],
    [0, controller.count],
    '前置自检：夹具要的是整篇都在窗口里',
  );
  // 正文的结构是 `[上占位, 各块…, 下占位]`。数量对上就同时证明了两件事：
  // 占位只有两个、以及整篇的块都真的插进了 DOM。
  const children = host.children;
  assert.equal(children.length, controller.count + 2, '前置自检：正文应当是"两端占位 + 全文各块"');
  assert.equal(spacerRole(children[0]), SPACER_TOP, '前置自检：第一个子节点应当是上占位');
  assert.equal(
    spacerRole(children[children.length - 1]),
    SPACER_BOTTOM,
    '前置自检：最后一个子节点应当是下占位',
  );

  const blocks = children.slice(1, -1);
  for (const [index, block] of blocks.entries()) {
    assert.equal(block.kind, 'element', `前置自检：第 ${index} 块应当是元素`);
  }

  return { fake, host, controller, result, blocks: blocks as FakeElement[] };
}

/** 挂一份 Markdown：渲染器 → 生产入口。 */
function mount(markdown: string): Mounted {
  return mountNodes(renderDocument(markdown, {}).nodes);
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
    '没有 mounter 的话挂载阶段会静默跳过它（判据就是 `mount !== undefined`）',
  );
});

// ---------------------------------------------------------------------------
// 行内公式：建树时同步渲染
// ---------------------------------------------------------------------------

test('行内公式：入口把 `MOUNT_OPTIONS` 传到了建树上，所以它被真的渲染出来了', () => {
  const { blocks } = mount('当 $x^2$ 时。\n');

  const para = blocks[0];
  assert.ok(para !== undefined, '前置自检：样例应当产出一个块');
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

test('块级公式是**两段式**：建树之后仍是源码，`registry.mount()` 之后才是产物', () => {
  // 这条是这一步存在的理由。前半段证明"建树确实不管块级"（否则它会被画两次），
  // 后半段证明"真的有人去调 registry.mount()" —— 少了后半段，块级公式全是源码
  // 而且不报错，这是当初修掉的那个缺口。
  //
  // 为什么直接调两个原语而不是走入口：虚拟化的挂载路径上这两步是**相邻**的
  // （`attachBlocks` 里 `createNode` 之后立刻 `BLOCKS.mount`），中间状态在外层
  // 观察不到 —— 走入口就只能看到最终产物，"建树阶段画没画"就没人钉了。
  const fake = createFakeDom();
  const nodes: readonly RenderNode[] = [mathElement('f(x) = x^2', true)];
  const block = splitBlocks(nodes)[0];
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');

  const host = fakeElement(fake, 'article');
  const element = createNode(block.node, fake.document, MOUNT_OPTIONS) as unknown as FakeElement;
  assert.equal(element.attrs['data-block'], 'math', '前置自检：第 0 块应当是公式块');
  // 先插进正文再挂 —— 与 `attachBlocks` 同序。
  host.append(element);

  assert.equal(
    element.attrs[MATH_STATE_ATTR],
    undefined,
    '建树阶段不该画块级公式 —— 画了的话它会被画两次，延迟挂载也就白做了',
  );
  // ⚠️ 比"内容"而不是比"替身节点"：替身的元素/文本节点带着 `parentNode` /
  // `listeners` / `innerHTML` 这些记录字段，直接 `deepEqual(element.children, …)`
  // 会把断言的成败绑在替身的内部形状上 —— 替身加一个字段，这条与公式无关的
  // 用例就红了（当初加 `tagName` 时它正是这么红的）。走 `toRenderTree` 之后，
  // 比的是"这棵树渲染出来是什么样"。
  assert.deepEqual(toRenderTree(element.children), [{ kind: 'text', text: 'f(x) = x^2' }]);

  BLOCKS.mount(block, element as unknown as HTMLElement);

  assert.equal(element.attrs[MATH_STATE_ATTR], 'rendered', '挂载阶段必须把它画出来');
  assert.match(element.innerHTML ?? '', /katex-display/, '显示模式要多一层 katex-display');
});

// ---------------------------------------------------------------------------
// 降级
// ---------------------------------------------------------------------------

test('渲染不了的公式降级成源码，并带上 degraded 标记（两种形态都验）', () => {
  const { blocks } = mount('行内 $\\notacommand{a}$ 与\n\n$$\\notacommand{b}$$\n');

  // 行内：建树阶段就被打成降级。
  const inline = blocks[0]?.children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(inline.textContent, '\\notacommand{a}');

  // 块级：挂载阶段被打成降级。
  const block = blocks[1];
  assert.ok(block !== undefined, '前置自检：样例应当产出两个块');
  assert.equal(block.attrs['data-block'], 'math', '前置自检：第 1 块应当是公式块');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(block.textContent, '\\notacommand{b}');
});

// ---------------------------------------------------------------------------
// 挂载的护栏
// ---------------------------------------------------------------------------

test('整篇都是普通块（一个 mounter 都没有）时照样挂得上去，且不抛', () => {
  // 普通段落没有 mounter。挂载阶段必须**跳过**它，而不是拿 `isHeavy` 当判据去调
  // `mount()`（那会抛"还没有 mounter"，看起来像 bug）。
  const { blocks, result } = mount('# 标题\n\n正文。\n');

  assert.deepEqual(result.removed, [], '首次挂载不该拆任何块');
  assert.deepEqual(
    blocks.map((block) => block.tag),
    ['h1', 'p'],
    '没有 mounter 只影响"要不要 mount"，不影响"要不要挂进 DOM"',
  );
  for (const block of blocks) {
    assert.equal(block.attrs[MATH_STATE_ATTR], undefined, '普通块不该被公式渲染器碰过');
  }
});

test('只挂"有 mounter 的块"：是 heavy 但还没有生产者的块要跳过', () => {
  // `chart` 是 §4.2 定下的 `isHeavy`，但它的渲染在 M2（契约先落、生产者后到）。
  // 拿 `isHeavy` 当判据的话，这里会去调它的 `mount()`，抛出来的却是
  // "还没有 mounter" —— 一个**配置错误**的报错，出现在一份合法文档上。
  // 所以真正的判据是"这个插件有没有 mounter"；这条用例的牙就是 `sync` 不许抛。
  const nodes: readonly RenderNode[] = [
    element('div', { 'data-block': 'chart' }, [text('图')]),
    mathElement('x^2', true),
  ];

  const { blocks } = mountNodes(nodes);

  const chart = blocks[0];
  assert.ok(chart !== undefined, '前置自检：样例应当产出两个块');
  assert.equal(chart.attrs['data-block'], 'chart', '前置自检：第 0 块应当是图表块');
  assert.equal(blocks.length, 2, '前置自检：图表块也要挂进 DOM（跳过的是 mount，不是挂载）');

  assert.equal(chart.attrs[MATH_STATE_ATTR], undefined, '图表块不该被碰 —— 它没有 mounter');
  assert.equal(blocks[1]?.attrs[MATH_STATE_ATTR], 'rendered', '公式块应当照常挂上');
});

test('入口把两层都串上了：一篇文档里两种公式同时成为真实产物', () => {
  // 其余用例各自只盯一层。这条盯的是**入口把两层都串上了** ——
  // 组件那边只调这一个入口，它漏了哪一层，产品里就少哪一层。
  const { blocks } = mount('行内 $x^2$ 与\n\n$$y^2$$\n');

  const inline = blocks[0]?.children[1];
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

  const block = blocks[1];
  assert.ok(block !== undefined, '前置自检：样例应当产出两个块');
  assert.equal(block.attrs['data-block'], 'math');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(block.innerHTML ?? '', /katex-display/);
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
  const { blocks } = mount('化学式 $\\ce{H2O}$ 与\n\n$$\\dv{f}{x}$$\n');

  const inline = blocks[0]?.children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'rendered', 'KaTeX 失败后应当由 MathJax 画出来');
  assert.match(inline.innerHTML ?? '', /mjx-container/, '产物应当是 MathJax 的');

  const block = blocks[1];
  assert.ok(block !== undefined, '前置自检：样例应当产出两个块');
  assert.equal(block.attrs['data-block'], 'math');
  assert.equal(block.attrs[MATH_STATE_ATTR], 'rendered');
  assert.match(block.innerHTML ?? '', /mjx-container/);
});

test('两个渲染器都画不出来时，元素里仍然是**可读源码**（这条验收没被推翻）', () => {
  // 接 MathJax 之前的行为是"KaTeX 失败就降级成源码"。接上之后失败的定义变成
  // "链上全失败" —— 而这一次**必须**仍然落在源码上，不是 MathJax 的红框。
  // 少了适配器里那条错误框判据，这条会红。
  const { blocks } = mount('坏公式 $\\notacommand{a}$。\n');

  const inline = blocks[0]?.children[1];
  if (inline?.kind !== 'element') {
    throw new Error('前置自检失败：第 0 块的第 2 个子节点应当是行内公式');
  }
  assert.equal(inline.attrs[MATH_STATE_ATTR], 'degraded');
  assert.equal(inline.textContent, '\\notacommand{a}', '降级时元素内容必须是源码本身');
  assert.equal(inline.innerHTML, null, '降级路径不许写入 HTML');
});
