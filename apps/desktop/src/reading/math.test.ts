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
  KATEX_RENDERER_NAME,
  MATH_STATE_ATTR,
  mathElement,
  renderDocument,
  renderInto,
  splitBlocks,
  text,
  type RenderNode,
} from '@markdownbuddy/md-render';
import { createFakeDom, fakeElement, type FakeElement } from '@markdownbuddy/md-render/fake-dom';

import { BLOCKS, mountBlocks, mountDocument } from './blocks.ts';
import { MATH, MOUNT_OPTIONS } from './math.ts';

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

test('注册表里装的是 KaTeX，且只装了一个渲染器', () => {
  // 多注册一个（比如误加了第二个 KaTeX 配置）会让"用的是哪一份配置"取决于注册
  // 顺序 —— 而症状只是"某些公式的样子和别人不一样"。
  assert.deepEqual([...MATH.names()], [KATEX_RENDERER_NAME]);
  assert.equal(MATH.has(KATEX_RENDERER_NAME), true);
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
  assert.deepEqual(block.children, [{ kind: 'text', text: 'f(x) = x^2' }]);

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
