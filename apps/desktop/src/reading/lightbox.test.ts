/**
 * 图片接线的测试 —— 应用层往渲染器里注入了什么，以及它真的生效了。
 *
 * ## 为什么这一层也要测
 *
 * `md-render` 那边已经证明过"图片块能变成 figure、能弹灯箱"
 * （`image/figure.test.ts` 用替身 DOM 跑的是同一条路径）。但**接线**是另一条路径：
 * 插件表里有没有把工厂接上、换文档时有没有收掉上一份的灯箱 ——
 * 任何一处漏掉，包内测试都全绿，而症状是"点图没反应"或"换了文档遮罩还在"。
 *
 * 这与 `math.test.ts` 是同一个立场：**接线本身要有一条端到端的证据**。
 *
 * ## 这些用例走的是**生产入口**
 *
 * T6b 之后应用层的入口是 `mountVirtualDocument`（`DocumentBody.tsx` 只调它）。
 * 本文件原来走 `blocks.ts` 的 `mountDocument` —— 虚拟化接上之后那个入口**没有
 * 生产调用者**了，于是这里的断言会变成"守一条没人走的路"。所以换成了
 * `mountVirtualDocument`，并把窗口撑到覆盖全文（短文用例里虚拟化不发生，见下）。
 *
 * 句柄级的行为（`destroy` 之后点击不再开灯箱）**不在这里复述** ——
 * `image/figure.test.ts` 已经用带牙的判据验过（断言 `removeEventListener <img> click`
 * 出现在流水里），这里只验"接线"。
 *
 * ## 替身 DOM 用 `md-render` 导出的那份
 *
 * 不在应用层再写一个 —— 两份替身一旦分叉，"两处验的是同一个契约"就没人保证了。
 * `md-render` 把它作为子路径显式导出（`@markdownbuddy/md-render/fake-dom`），
 * 它在运行时链路上没有任何位置。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  LIGHTBOX_ATTR,
  LIGHTBOX_OPEN,
  MESSAGE_KEYS,
  renderDocument,
  type RenderNode,
} from '@markdownbuddy/md-render';
import { type FakeElement, createFakeDom, fakeElement } from '@markdownbuddy/md-render/fake-dom';

import { translate } from '../locales/i18n.ts';

import {
  mountVirtualDocument,
  SPACER_ATTR,
  SPACER_BOTTOM,
  SPACER_TOP,
  type VirtualDocument,
} from './virtual.ts';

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

/** 元素上的 `data-spacer` 取值；不是元素就给 `undefined`。 */
function spacerRole(node: FakeElement['children'][number] | undefined): string | undefined {
  return node?.kind === 'element' ? node.attrs[SPACER_ATTR] : undefined;
}

interface Mounted {
  readonly fake: ReturnType<typeof createFakeDom>;
  readonly host: FakeElement;
  readonly controller: VirtualDocument;
  /** 窗口内的块，按块号升序 —— **已经剥掉两端的占位**。 */
  readonly blocks: readonly FakeElement[];
}

/**
 * 视口高给一个荒谬的大数：这些用例验的是**接线**，不是窗口怎么算。
 *
 * 短文（一两个块）默认 `buffer=60` 就会整个进窗口，所以这里不调小选项也不会有
 * "虚拟化没发生"的问题 —— 撑到 `1e9` 只是把这件事**写成显式前提**，不让它依赖
 * 那个默认值将来会不会改。
 */
const WHOLE_DOCUMENT = 1e9;

/** 挂一篇渲染树并撑满窗口。返回的 `blocks` 已剥掉两端占位。 */
function mountNodes(nodes: readonly RenderNode[]): Mounted {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document);
  const result = controller.sync(0, WHOLE_DOCUMENT);

  // ── 夹具自检（工作约定：前置没造出来 ⇒ 断言恒真 ⇒ 假绿）───────────────
  assert.deepEqual(
    [result.window.start, result.window.end],
    [0, controller.count],
    '前置自检：夹具要的是整篇都在窗口里',
  );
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

  return { fake, host, controller, blocks: blocks as FakeElement[] };
}

/** 挂一份 Markdown：渲染器 → 生产入口。 */
function mount(markdown: string): Mounted {
  return mountNodes(renderDocument(markdown, {}).nodes);
}

/**
 * 第 0 块。写成函数而不是 `blocks[0]!`：那个 `!` 会把"样例没产出块"这件事
 * 藏起来，之后的表现是 `undefined.tag` 这种与本案无关的报错。
 */
function firstBlock(blocks: readonly FakeElement[]): FakeElement {
  const first = blocks[0];
  assert.ok(first !== undefined, '前置自检：样例应当产出一个块');
  return first;
}

// ---------------------------------------------------------------------------
// 接线本身
// ---------------------------------------------------------------------------

test('图片块在应用层的入口里变成 `<figure>` —— 插件表把 image 接上了', () => {
  const { blocks } = mount('![图](a.png "图 1")\n');

  const figure = blocks[0];
  assert.ok(figure !== undefined, '前置自检：样例应当产出一个块');
  assert.equal(figure.tag, 'figure', '还是 <p> 的话说明插件表里没有 image 这一条');
  // ⚠️ 下标 1 是 T12c 加的**放大按钮**（`figureNode` 的子节点顺序是
  // `[img, button, figcaption]`）—— 图注因此从 1 挪到 2。
  assert.equal(childElement(figure, 1).tag, 'button');
  assert.equal(childElement(figure, 2).tag, 'figcaption');
});

test('应用层给放大按钮的文案真的到达 DOM —— 键盘入口不是"建了但没名字"', () => {
  // ⚠️ 这一条是 T12c 的接线证据：`LIGHTBOX` 里那个 `zoomLabel` 要一路走到
  // 按钮的可见文字与 `aria-label` 上。少了它，按钮照建、只是**无名**
  // （屏幕上空白、读屏念"按钮"），而没有任何报错。
  const { blocks } = mount('![图](a.png)\n');
  const button = childElement(firstBlock(blocks), 1);

  assert.equal(button.tag, 'button');
  // ⚠️ 读**文本子节点**而不是 `textContent`：替身的 `textContent` 只在显式赋值时才有
  // 值，而 `createNode` 走的是 `append(text)` 那条路（真 DOM 里两者等价，替身里不等价）。
  const label = button.children[0];
  // T12d2：文案走语言表了（而且**随当前语言变**），所以判据拿**同一条消息**去对账：
  // 字面值由 `locales.test.ts` 钉住，这里钉的是"按钮上真的有这个字、且两处同源"。
  const zoomLabel = translate({ key: MESSAGE_KEYS.viewerOpen, params: {} });
  assert.equal(
    label?.kind === 'text' ? label.text : null,
    zoomLabel,
    '按钮上要有可见文字',
  );
  // 与可见文字**同一个串** —— 两处各算一次的话，它们迟早会分叉。
  assert.equal(
    button.attrs['aria-label'],
    zoomLabel,
    '无障碍名与可见文字同一个串',
  );
});

test('点图弹出灯箱，遮罩挂在 `document.body` 上 —— 灯箱工厂真的注进去了', () => {
  // 这一条是"注入了灯箱"的唯一证据：没有它，figure 照旧、点击静默无事。
  const { fake, blocks } = mount('![图](a.png)\n');
  const body = bodyOf(fake.document);

  assert.deepEqual(body.children, [], '前置自检：还没点的时候不该有遮罩');
  fake.click(imageInFigure(firstBlock(blocks)));

  assert.equal(body.children.length, 1, '遮罩应当挂在 body 上（不是正文容器里）');
  const overlay = childElement(body, 0);
  assert.equal(overlay.attrs[LIGHTBOX_ATTR], LIGHTBOX_OPEN);
  assert.equal(childElement(overlay, 0).attrs['src'], 'a.png');
});

test('Esc 能关掉（端到端：应用层挂的灯箱也接了文档级监听）', () => {
  const { fake, blocks } = mount('![图](a.png)\n');
  const body = bodyOf(fake.document);

  fake.click(imageInFigure(firstBlock(blocks)));
  assert.equal(body.children.length, 1, '前置自检：灯箱应当已经开了');

  fake.keydown('Escape');

  assert.deepEqual(body.children, []);
});

// ---------------------------------------------------------------------------
// 换文档：这条是入口里那句 `closeLightbox` 的回归测试
// ---------------------------------------------------------------------------

test('换一份文档时上一份开着的灯箱被收掉 —— 组件不会卸载，遮罩会留在屏幕上', () => {
  // 换文档（`nodes` 变了）**不会**卸载 `DocumentBody`，所以没有任何"开着的灯箱"
  // 会被组件级清理顺手带走。少了入口里那句 `closeLightbox(doc)`，症状是：
  // 新文档已经显示出来了，但旧文档那张图还盖在整个窗口上，只有按 Esc 才消失。
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const body = bodyOf(fake.document);

  const first = mountVirtualDocument(
    asElement(host),
    renderDocument('![甲](a.png)\n', {}).nodes,
    fake.document,
  );
  first.sync(0, WHOLE_DOCUMENT);
  const figure = host.children[1];
  assert.ok(figure?.kind === 'element', '前置自检：第一份文档的图片块应当挂上了');
  fake.click(imageInFigure(figure));
  assert.equal(body.children.length, 1, '前置自检：第一份文档的灯箱应当开着');

  // 先按真实顺序把第一份卸载掉（`DocumentBody` 的 effect 清理会走到这里）。
  // 这一步同时把"是谁收的遮罩"钉住：`destroy()` **不碰**灯箱 —— 遮罩还在，
  // 所以下面那次消失只可能来自新入口里的 `closeLightbox`。
  first.destroy();
  assert.equal(body.children.length, 1, '前置自检：destroy 不该顺手关灯箱（那是文档级状态）');

  const second = mountVirtualDocument(
    asElement(host),
    renderDocument('# 第二份文档\n', {}).nodes,
    fake.document,
  );
  // 入口只建两个占位；正文要靠 `sync` 驱动一次才挂上（`DocumentBody` 里是滚动与
  // 首次驱动两条路都调它）。少了这一句，下面会看到 `children[1]` 还是个占位。
  second.sync(0, WHOLE_DOCUMENT);

  assert.deepEqual(body.children, [], '换文档必须把上一份的遮罩收掉');
  assert.equal(
    host.children[1]?.kind === 'element' ? host.children[1].tag : undefined,
    'h1',
    '前置自检：新文档真的挂上去了',
  );
});

test('没有开过灯箱时换文档是安全的（`closeLightbox` 幂等，不碰 DOM）', () => {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const body = bodyOf(fake.document);

  const first = mountVirtualDocument(
    asElement(host),
    renderDocument('只有正文。\n', {}).nodes,
    fake.document,
  );
  first.sync(0, WHOLE_DOCUMENT);
  first.destroy();
  const logAfterFirst = fake.log.length;

  assert.doesNotThrow(() =>
    mountVirtualDocument(
      asElement(host),
      renderDocument('只有正文。\n', {}).nodes,
      fake.document,
    ),
  );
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

  const mountedA = mountVirtualDocument(
    asElement(hostA),
    renderDocument('![甲](a.png)\n', {}).nodes,
    a.document,
  );
  mountedA.sync(0, WHOLE_DOCUMENT);
  const mountedB = mountVirtualDocument(
    asElement(hostB),
    renderDocument('![乙](b.png)\n', {}).nodes,
    b.document,
  );
  mountedB.sync(0, WHOLE_DOCUMENT);

  const figureA = hostA.children[1];
  const figureB = hostB.children[1];
  assert.ok(figureA?.kind === 'element', '前置自检：A 的图片块应当挂上了');
  assert.ok(figureB?.kind === 'element', '前置自检：B 的图片块应当挂上了');

  a.click(imageInFigure(figureA));
  b.click(imageInFigure(figureB));

  assert.equal(bodyOf(a.document).children.length, 1);
  assert.equal(bodyOf(b.document).children.length, 1);
  assert.equal(childElement(childElement(bodyOf(a.document), 0), 0).attrs['src'], 'a.png');
  assert.equal(childElement(childElement(bodyOf(b.document), 0), 0).attrs['src'], 'b.png');
});
