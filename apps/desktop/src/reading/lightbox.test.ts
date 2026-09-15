/**
 * 图片接线的测试 —— 应用层往渲染器里注入了什么，以及它真的生效了。
 *
 * ## 为什么这一层也要测
 *
 * `md-render` 那边已经证明过"图片块能变成 figure、能弹灯箱"
 * （`image/figure.test.ts` 用替身 DOM 跑的是同一条路径）。但**接线**是另一条路径：
 * 插件表里有没有把工厂接上、`mountDocument` 有没有收掉上一份文档的灯箱 ——
 * 任何一处漏掉，包内测试都全绿，而症状是"点图没反应"或"换了文档遮罩还在"。
 *
 * 这与 `math.test.ts` 是同一个立场：**接线本身要有一条端到端的证据**。
 *
 * ## 替身 DOM 用 `md-render` 导出的那份
 *
 * 不在应用层再写一个 —— 两份替身一旦分叉，"两处验的是同一个契约"就没人保证了。
 * `md-render` 把它作为子路径显式导出（`@markdownbuddy/md-render/fake-dom`），
 * 它在运行时链路上没有任何位置。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LIGHTBOX_ATTR, LIGHTBOX_OPEN, renderDocument } from '@markdownbuddy/md-render';
import { type FakeElement, createFakeDom, fakeElement } from '@markdownbuddy/md-render/fake-dom';

import { mountDocument } from './blocks.ts';

/** 替身元素 → 真实元素类型。形式 cast，与 `fake-dom.ts` 里那份是同一个理由。 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

/** 替身文档的 `body` —— 灯箱的遮罩挂在这儿。 */
function bodyOf(doc: Document): FakeElement {
  return (doc as unknown as { readonly body: FakeElement }).body;
}

/** 取第 `index` 个子元素，并断言它确实是元素（防断言空转）。 */
function childElement(el: FakeElement, index: number): FakeElement {
  const child = el.children[index];
  assert.equal(child?.kind, 'element', `前置自检：第 ${index} 个子节点应当是元素`);
  if (child?.kind !== 'element') {
    throw new Error('不可达');
  }
  return child;
}

/** figure 里那张图的元素。 */
function imageInFigure(figure: FakeElement): FakeElement {
  assert.equal(figure.tag, 'figure', '前置自检：这一块应当是 figure');
  return childElement(figure, 0);
}

/** 挂一份文档，交回容器与替身会话。 */
function mount(markdown: string): {
  readonly fake: ReturnType<typeof createFakeDom>;
  readonly host: FakeElement;
} {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(markdown, {});

  mountDocument(asElement(host), nodes, fake.document);

  return { fake, host };
}

// ---------------------------------------------------------------------------
// 接线本身
// ---------------------------------------------------------------------------

test('图片块在应用层的入口里变成 `<figure>` —— 插件表把 image 接上了', () => {
  const { host } = mount('![图](a.png "图 1")\n');

  const figure = childElement(host, 0);
  assert.equal(figure.tag, 'figure', '还是 <p> 的话说明插件表里没有 image 这一条');
  assert.equal(childElement(figure, 1).tag, 'figcaption');
});

test('点图弹出灯箱，遮罩挂在 `document.body` 上 —— 灯箱工厂真的注进去了', () => {
  // 这一条是"注入了灯箱"的唯一证据：没有它，figure 照旧、点击静默无事。
  const { fake, host } = mount('![图](a.png)\n');
  const body = bodyOf(fake.document);

  assert.deepEqual(body.children, [], '前置自检：还没点的时候不该有遮罩');
  fake.click(imageInFigure(childElement(host, 0)));

  assert.equal(body.children.length, 1, '遮罩应当挂在 body 上（不是正文容器里）');
  const overlay = childElement(body, 0);
  assert.equal(overlay.attrs[LIGHTBOX_ATTR], LIGHTBOX_OPEN);
  assert.equal(childElement(overlay, 0).attrs['src'], 'a.png');
});

test('Esc 能关掉（端到端：应用层挂的灯箱也接了文档级监听）', () => {
  const { fake, host } = mount('![图](a.png)\n');
  const body = bodyOf(fake.document);

  fake.click(imageInFigure(childElement(host, 0)));
  assert.equal(body.children.length, 1, '前置自检：灯箱应当已经开了');

  fake.keydown('Escape');

  assert.deepEqual(body.children, []);
});

// ---------------------------------------------------------------------------
// 换文档：这条是 `mountDocument` 里那句 `closeLightbox` 的回归测试
// ---------------------------------------------------------------------------

test('换一份文档时上一份开着的灯箱被收掉 —— 组件不会卸载，遮罩会留在屏幕上', () => {
  // 换文档（`nodes` 变了）**不会**卸载 `DocumentBody`，所以没有任何组件级清理
  // 会跑到。少了 `mountDocument` 里那句 `closeLightbox(doc)`，症状是：
  // 新文档已经显示出来了，但旧文档那张图还盖在整个窗口上，只有按 Esc 才消失。
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const body = bodyOf(fake.document);

  mountDocument(asElement(host), renderDocument('![甲](a.png)\n', {}).nodes, fake.document);
  fake.click(imageInFigure(childElement(host, 0)));
  assert.equal(body.children.length, 1, '前置自检：第一份文档的灯箱应当开着');

  mountDocument(asElement(host), renderDocument('# 第二份文档\n', {}).nodes, fake.document);

  assert.deepEqual(body.children, [], '换文档必须把上一份的遮罩收掉');
  assert.equal(childElement(host, 0).tag, 'h1', '前置自检：新文档真的挂上去了');
});

test('没有开过灯箱时换文档是安全的（`closeLightbox` 幂等，不碰 DOM）', () => {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const body = bodyOf(fake.document);

  const first = renderDocument('只有正文。\n', {}).nodes;
  mountDocument(asElement(host), first, fake.document);
  const logAfterFirst = fake.log.length;

  assert.doesNotThrow(() => mountDocument(asElement(host), first, fake.document));
  // 第二遍确实碰了元素（重新建树），但不该多出"造 body / 摘遮罩"这类动作。
  assert.ok(fake.log.length > logAfterFirst, '前置自检：第二遍应当重新建了树');
  assert.deepEqual(body.children, []);
});

test('灯箱是**按文档**记的：两个文档各有各的遮罩，互不干扰', () => {
  // 用 `WeakMap` 而不是模块级单例的理由就在这条：两个文档（将来多窗口 /
  // 一次测试里跑两份）不该共用同一个遮罩。
  const a = createFakeDom();
  const b = createFakeDom();
  const hostA = fakeElement(a, 'article');
  const hostB = fakeElement(b, 'article');

  mountDocument(asElement(hostA), renderDocument('![甲](a.png)\n', {}).nodes, a.document);
  mountDocument(asElement(hostB), renderDocument('![乙](b.png)\n', {}).nodes, b.document);

  a.click(imageInFigure(childElement(hostA, 0)));
  b.click(imageInFigure(childElement(hostB, 0)));

  assert.equal(bodyOf(a.document).children.length, 1);
  assert.equal(bodyOf(b.document).children.length, 1);
  assert.equal(childElement(childElement(bodyOf(a.document), 0), 0).attrs['src'], 'a.png');
  assert.equal(childElement(childElement(bodyOf(b.document), 0), 0).attrs['src'], 'b.png');
});
