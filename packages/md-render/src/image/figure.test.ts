/**
 * 图片块（DOM 侧的 `<figure>` + 图注 + 灯箱）的测试。
 *
 * ## 这个文件里最重要的两条不是"图注显示出来了"
 *
 * 1. **figure 只在 DOM 侧。** 渲染树与 `renderHtml` 的产物里都必须还是
 *    `<p><img></p>` —— 这是"原始 Markdown 是唯一真源、规范门禁不许绕"的落点。
 *    把 figure 挪进 `render.ts` 会当场打破 CommonMark / GFM 两道门禁，而
 *    40 条 spec 用例的红点会被误读成"渲染器坏了"。所以这里反向钉一条。
 * 2. **两条落地通道各验一次。** 树 / HTML 侧不许有 figure，DOM 侧必须有 ——
 *    两份断言合起来才说明"这个差异只存在于 DOM 侧"。
 *
 * 其余用例按"判据 / 形态 / 接线 / 生命周期"分组，每组的失败症状写在注释里。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Block, splitBlocks } from '../block.ts';
import { DEFAULT_BLOCK_METRICS, makeBuiltinPlugins } from '../blocks.ts';
import { type FakeDom, type FakeElement, createFakeDom, fakeElement } from '../fake-dom.ts';
import { renderHtml } from '../html.ts';
import { createNode, renderInto } from '../mount.ts';
import { element, text, type ElementNode, type RenderNode } from '../node.ts';
import { createRegistry, type BlockHandle } from '../registry.ts';
import { renderDocument } from '../render.ts';
import {
  createImageMounter,
  figureLightboxImage,
  figureNode,
  IMAGE_ZOOM_ATTR,
  IMAGE_ZOOM_OPEN,
  imageFigure,
  type ImageLightbox,
} from './figure.ts';
import { createLightbox } from './lightbox.ts';

/**
 * 替身元素 → 真实元素类型。形式 cast，与 `fake-dom.ts` 里那份是同一个理由。
 *
 * 收窄到 `HTMLElement`（不是 `Element`）：`registry.mount()` 的入参就是它。
 */
function asElement(el: FakeElement): HTMLElement {
  return el as unknown as HTMLElement;
}

/** 替身文档的 `body` —— 遮罩挂在这儿（真机上是同一个位置）。 */
function fakeBody(doc: Document): FakeElement {
  return (doc as unknown as { readonly body: FakeElement }).body;
}

/**
 * 放大按钮的文案。
 *
 * ⚠️ 断言里**另写死一次**那句 `'放大查看'`（工作约定 18）：只引用这个常量的话，
 * 把它的值改成别的串，全套用例照样绿 —— 而"按钮叫什么"正是这一批要钉的东西。
 */
const ZOOM_LABEL = '放大查看';

/** 应用层那份注入项的最小等价物：遮罩挂到 `doc.body`，按钮文案见上。 */
const LIGHTBOX: ImageLightbox = {
  make: (doc) => createLightbox(asElement(fakeBody(doc))),
  zoomLabel: ZOOM_LABEL,
};

// ---------------------------------------------------------------------------
// 判定（纯数据）
// ---------------------------------------------------------------------------

function img(attrs: Record<string, string> = { src: 'a.png' }): ElementNode {
  return element('img', attrs, []);
}

/**
 * 造一个"段落里只有一张图"的节点。
 *
 * 子节点收 `RenderNode`（不是 `ElementNode`）：判据要处理的恰恰是"段落里还夹着
 * 文本"这种形态，只收元素的话那些反例根本写不出来。
 */
function paragraph(children: readonly RenderNode[]): ElementNode {
  return element('p', {}, children);
}

test('imageFigure：段落里恰好一张裸图才算图片块', () => {
  const figure = imageFigure(paragraph([img()]));

  assert.ok(figure !== null);
  assert.equal(figure.img.tag, 'img');
  assert.equal(figure.link, null, '裸图没有被链接包着');
  assert.equal(figure.caption, null, '没有 title 就没有图注');
});

test('imageFigure：`[![…](…)](…)` 这种"链接着的图"也算图片块，但记下那个链接', () => {
  const figure = imageFigure(paragraph([element('a', { href: 'https://example.com' }, [img()])]));

  assert.ok(figure !== null);
  assert.equal(figure.link?.tag, 'a');
  assert.equal(figure.img.tag, 'img');
});

test('imageFigure：段落里**还有文字**就不是图片块（那是"段里有张图"）', () => {
  // 给它套 figure 会把那段文字一起卷进图注区域，而它根本不是图注。
  assert.equal(imageFigure(paragraph([text('看这张 '), img()])), null);
  assert.equal(imageFigure(paragraph([img(), text('说明')])), null);
});

test('imageFigure：两张图 / 没有图 / 不是段落 —— 都不算', () => {
  assert.equal(imageFigure(paragraph([img(), img()])), null, '两张图：不知道图注该配谁');
  assert.equal(imageFigure(paragraph([text('只有文字')])), null);
  assert.equal(imageFigure(paragraph([])), null);
  assert.equal(imageFigure(element('div', {}, [img()])), null, '不是 <p> 就不是图片块');
  assert.equal(imageFigure(element('p', {}, [element('a', {}, [text('链接')])])), null);
  assert.equal(
    imageFigure(paragraph([element('a', {}, [element('span', {}, [img()])])])),
    null,
    '`a` 里包的必须是 img 本身，多一层就不认（判据要窄，不然什么都能混进来）',
  );
});

test('imageFigure：纯空白文本不算"段落里还有文字"', () => {
  // Markdown 源码里换行会变成文本节点。把空白当成"有文字"的话，
  // 段尾带换行的 `![a](x.png)` 会掉出图片块。
  assert.notEqual(imageFigure(paragraph([text('\n  '), img(), text(' \n')])), null);
});

test('图注只认 `title`，空白按"没写"处理，有值就 trim', () => {
  assert.equal(imageFigure(paragraph([img({ src: 'a.png' })]))?.caption, null);
  assert.equal(imageFigure(paragraph([img({ src: 'a.png', title: '' })]))?.caption, null);
  assert.equal(
    imageFigure(paragraph([img({ src: 'a.png', title: '   ' })]))?.caption,
    null,
    '只有空白的 title 等于没写',
  );
  assert.equal(imageFigure(paragraph([img({ src: 'a.png', title: '  图 1  ' })]))?.caption, '图 1');
});

test('图注**不拿 `alt` 兜底**（装饰性图片不该突然多一行字）', () => {
  // Pandoc 的 `implicit_figures` 拿 alt 当图注，那是"alt 就是简短说明"年代的假设。
  // 今天 `![GitHub Actions 构建状态徽章](badge.svg)` 让 alt 变成正文图注，
  // 是作者从来没有要求过的显示。
  const figure = imageFigure(paragraph([img({ src: 'badge.svg', alt: '构建状态徽章' })]));

  assert.equal(figure?.caption, null);
});

// ---------------------------------------------------------------------------
// 形态（`figureNode`）
// ---------------------------------------------------------------------------

/** figure 的子节点标签序列，用来把形态写成一行可读的断言。 */
function childTags(node: ElementNode): string[] {
  return node.children.map((child) => (child.kind === 'element' ? child.tag : 'text'));
}

test('figureNode：没有图注时就是一个包着图的 figure', () => {
  const figure = figureNode({ img: img(), link: null, caption: null });

  assert.equal(figure.tag, 'figure');
  assert.deepEqual(childTags(figure), ['img']);
});

test('figureNode：有图注时 figcaption 在**最后**（规范要求首或尾）', () => {
  const figure = figureNode({ img: img(), link: null, caption: '图 1 · 渲染管线' });

  assert.deepEqual(childTags(figure), ['img', 'figcaption']);
  const caption = figure.children[1];
  assert.ok(caption !== undefined && caption.kind === 'element');
  assert.deepEqual(caption.children, [{ kind: 'text', text: '图 1 · 渲染管线' }]);
});

test('figureNode：链接图整块搬进 figure —— 搬的是同一个节点，不是复制一份', () => {
  const link = element('a', { href: 'https://example.com' }, [img()]);
  const figure = figureNode({ img: img(), link, caption: null });

  assert.equal(figure.children[0], link);
});

// ── T12c：放大按钮（键盘用户打开灯箱的唯一入口） ─────────────────────────

test('figureNode：给了 zoom 就在图与图注之间建一颗**真 button**', () => {
  // ⚠️ 这一组钉的是"键盘到得了"这条**结构性**前提：按钮必须是真 `<button>`
  // （Tab / Enter / Space / 焦点环由浏览器给），而不是带 `role` 的 span/div。
  const figure = figureNode({ img: img(), link: null, caption: '图注' }, { label: ZOOM_LABEL });

  assert.deepEqual(childTags(figure), ['img', 'button', 'figcaption']);

  const button = figure.children[1];
  assert.ok(button !== undefined && button.kind === 'element');
  assert.equal(button.attrs['type'], 'button', '默认 type=submit，落进 form 里会提交并刷新页面');
  assert.equal(button.attrs[IMAGE_ZOOM_ATTR], IMAGE_ZOOM_OPEN);
  // ⚠️ 文案**另写死一次**（工作约定 18）：只比 `ZOOM_LABEL` 的话，
  // 把常量改成别的串照样全绿，而"按钮叫什么"正是这批要钉的东西。
  assert.equal(button.attrs['aria-label'], '放大查看', '无障碍名要写字面上，不能只靠可见文字');
  assert.deepEqual(button.children, [{ kind: 'text', text: '放大查看' }]);
});

test('figureNode：不给 zoom 时一颗按钮都不建（红线 14 的反向断言）', () => {
  const figure = figureNode({ img: img(), link: null, caption: '图注' });

  assert.deepEqual(childTags(figure), ['img', 'figcaption']);
});

test('figureNode：图注永远在**最后** —— 按钮只能夹在中间', () => {
  // HTML 规范要求 `figcaption` 是 `figure` 的首个子节点或末个子节点。
  // 把按钮 append 到末尾的那种写法会让图注变成中间那个 —— 规范上不合法，
  // 而浏览器多半照样渲染（没有报错，只有读屏与语义悄悄变了）。
  const figure = figureNode({ img: img(), link: null, caption: '图注' }, { label: ZOOM_LABEL });
  const tags = childTags(figure);

  assert.equal(tags[tags.length - 1], 'figcaption');
  assert.equal(tags[0], 'img', 'img 必须在第一位 —— builtImage() 靠这条不变量取灯箱触发器');
});

// ---------------------------------------------------------------------------
// 灯箱该不该接管（`figureLightboxImage`）
// ---------------------------------------------------------------------------

test('figureLightboxImage：裸图给触发器', () => {
  const figure = imageFigure(paragraph([img({ src: 'a.png' })]));
  assert.ok(figure !== null);

  assert.equal(figureLightboxImage(figure), figure.img);
});

test('figureLightboxImage：**链接着的图不给触发器**（点击该去链接）', () => {
  const figure = imageFigure(paragraph([element('a', { href: 'https://x' }, [img()])]));
  assert.ok(figure !== null);

  assert.equal(figureLightboxImage(figure), null);
});

test('figureLightboxImage：没有可显示的 `src` 不给触发器', () => {
  // 点了只会弹一个破图框，比"点了没反应"更糟 —— 用户会以为图坏了。
  for (const attrs of [{ src: '' }, { src: '   ' }, {}]) {
    const figure = imageFigure(paragraph([element('img', attrs, [])]));
    assert.ok(figure !== null);
    assert.equal(figureLightboxImage(figure), null, `src=${JSON.stringify(attrs)} 不该给触发器`);
  }
});

// ---------------------------------------------------------------------------
// 架构红线：figure 只在 DOM 侧
// ---------------------------------------------------------------------------

test('渲染树与 HTML 里都**没有** figure —— 它只是 DOM 侧的形态', () => {
  // 这条与下面"DOM 侧必须是 figure"成对。少了这一条，谁把 figure 挪进
  // `render.ts`，红的是 40 条 spec 用例，看起来像"渲染器整体坏了"。
  const markdown = '![图](a.png "说明")\n';
  const { nodes } = renderDocument(markdown);

  const first = nodes[0];
  assert.equal(first?.kind === 'element' ? first.tag : null, 'p', '树里必须还是 <p>');
  assert.match(renderHtml(markdown), /<p><img/, 'HTML 产物必须还是 <p><img>');
  assert.doesNotMatch(renderHtml(markdown), /fig(ure|caption)/i, 'HTML 产物里不许有 figure');
});

// ---------------------------------------------------------------------------
// 接线（mounter）
// ---------------------------------------------------------------------------

interface Mounted {
  readonly fake: FakeDom;
  readonly host: FakeElement;
  readonly body: FakeElement;
  readonly handle: BlockHandle;
  /** 换标签**之前**那个 `<p>` 元素。 */
  readonly before: FakeElement;
}

/**
 * 走一遍真实路径：`renderInto` 建树 → `registry.mount()` 挂载。
 *
 * 这两步与产品里那两步同序（虚拟化的 `attachBlocks` 也是"先 `createNode` 插进正文、
 * 再 `registry.mount`"），所以这里验的是**产品里真会发生的那条路径**，不是"直接调
 * mounter"。差别只剩"谁来选这个块"：产品里是滑动窗口，这里是整篇。
 */
function mountImage(markdown: string, options: { lightbox?: boolean } = {}): Mounted {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(markdown);
  renderInto(asElement(host), nodes, fake.document);

  const block = splitBlocks(nodes)[0];
  assert.ok(block !== undefined, '前置自检：样例应当产出一个块');
  const before = childElement(host, 0);

  const registry = createRegistry(
    makeBuiltinPlugins(
      DEFAULT_BLOCK_METRICS,
      options.lightbox === false ? {} : { lightbox: LIGHTBOX },
    ),
  );
  assert.equal(
    registry.resolve(block).name,
    'image',
    `前置自检：「${markdown.split('\n')[0]}」应当被 image 插件认领`,
  );

  return {
    fake,
    host,
    body: fakeBody(fake.document),
    handle: registry.mount(block, asElement(before)),
    before,
  };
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

/** figure 里那张图的元素：裸图是第一个子节点，链接图在第一个子节点的里面。 */
function imageIn(figure: FakeElement): FakeElement {
  const first = childElement(figure, 0);
  return first.tag === 'img' ? first : childElement(first, 0);
}

/** 打开着的遮罩（在 `body` 下）。 */
function overlayIn(body: FakeElement): FakeElement {
  assert.equal(body.children.length, 1, '前置自检：遮罩应当是 body 的唯一子节点');
  return childElement(body, 0);
}

/**
 * 图注文字（`figcaption` 的文本）。
 *
 * ⚠️ 按**标签**找而不是按下标：T12c 之后 figure 的子节点是
 * `[img, button, figcaption]`，写死下标的那种做法会在"多一颗按钮"时
 * 静默看错地方（取到按钮的文字，而断言照样过或报一句误导人的话）。
 */
function captionText(figure: FakeElement): string | null {
  for (const child of figure.children) {
    if (child.kind === 'element' && child.tag === 'figcaption') {
      const label = child.children[0];
      return label?.kind === 'text' ? label.text : null;
    }
  }
  throw new Error('前置自检：figure 里应当有一个 figcaption');
}

/** figure 里那颗放大按钮（没有就是 `null`）。 */
function zoomIn(figure: FakeElement): FakeElement | null {
  // ⚠️ 用 `for...of` 而不是 `children.find(谓词)`：`FakeNode` 是个联合类型
  // （元素 / 文本 / 碎片），而 `Array.prototype.find` 的谓词**不是**类型守卫
  // ⇒ 交回来的还是那个联合，`child.attrs` 当场编译不过（tsc 抓出来的）。
  for (const child of figure.children) {
    if (child.kind === 'element' && child.attrs[IMAGE_ZOOM_ATTR] === IMAGE_ZOOM_OPEN) {
      return child;
    }
  }
  return null;
}

test('挂载：`<p>` 在**原来的位置上**被换成 `<figure>`，图注来自 title', () => {
  const { host, before } = mountImage('![图](a.png "图 1 · 渲染管线")\n');

  const figure = childElement(host, 0);
  assert.equal(figure.tag, 'figure', '这一块在 DOM 侧必须变成 figure');
  assert.equal(before.parentNode, null, '旧的 <p> 必须被摘下来（否则一棵树里有两份内容）');
  assert.equal(figure.children.length, 3, '图 + 放大按钮 + 图注');
  assert.equal(captionText(figure), '图 1 · 渲染管线');

  const image = imageIn(figure);
  assert.equal(image.attrs['src'], 'a.png');
  assert.equal(image.attrs['alt'], '图', 'alt 该留在 img 上，不该被搬进图注');
});

test('挂载：没有 title 就只有 figure、没有 figcaption', () => {
  const { host, before } = mountImage('![图](a.png)\n');

  assert.equal(before.parentNode, null);
  assert.equal(childElement(host, 0).children.length, 2, '图 + 放大按钮（没有 title 就没有图注）');
  assert.equal(
    childElement(host, 0).children.some((child) => child.kind === 'element' && child.tag === 'figcaption'),
    false,
  );
});

test('挂载：点图打开灯箱 —— 遮罩进 `doc.body`，显示的是这张图', () => {
  const { fake, host, body } = mountImage('![图](a.png "图注")\n');
  assert.deepEqual(body.children, [], '前置自检：还没点的时候不该有遮罩');

  fake.click(imageIn(childElement(host, 0)));

  const shown = childElement(overlayIn(body), 0);
  assert.equal(shown.tag, 'img');
  assert.equal(shown.attrs['src'], 'a.png');
  assert.equal(shown.attrs['alt'], '图', '灯箱里那张图的 alt 来自原图，不是图注');
});

test('挂载：Esc 关灯箱（端到端 —— 监听真的挂到了文档上）', () => {
  const { fake, host, body } = mountImage('![图](a.png)\n');
  fake.click(imageIn(childElement(host, 0)));
  assert.equal(body.children.length, 1, '前置自检：灯箱应当已经开了');

  fake.keydown('Escape');

  assert.deepEqual(body.children, []);
});

test('挂载：**链接着的图**点击不开灯箱（点击该去链接）', () => {
  const { fake, host, body } = mountImage('[![图](a.png)](https://example.com)\n');

  const figure = childElement(host, 0);
  assert.equal(figure.tag, 'figure', '图注照旧：它还是独立成块的一张图');

  fake.click(imageIn(figure));

  assert.deepEqual(body.children, [], '链接图不该弹灯箱 —— 两个"点击的归宿"不能装在一个元素上');
});

test('挂载：点**图注**不开灯箱（触发器只装在图上，不装在 figure 上）', () => {
  // 把监听挂在 `figure` 上是最容易写出来的版本（拿到的就是那个元素），
  // 而它的症状很具体：点图注也弹灯箱 —— 而用户点图注往往是想选中那行字。
  const { fake, host, body } = mountImage('![图](a.png "图注")\n');

  const figure = childElement(host, 0);
  // ⚠️ 下标 2：T12c 之后 figcaption 前面多了一颗放大按钮（`[img, button, figcaption]`）。
  // 写成 1 的话这条用例会去点那颗**按钮**，于是"点图注不开灯箱"变成"点按钮也不开灯箱"
  // —— 一条看起来还在守规矩、其实守错地方的红线。
  const caption = childElement(figure, 2);
  assert.equal(caption.tag, 'figcaption', '前置自检：第三个子节点应当是图注');
  fake.click(caption);

  assert.deepEqual(body.children, [], '点图注不该弹灯箱');
});

test('挂载：没有 `src` 的图点击不开灯箱', () => {
  const { fake, host, body } = mountImage('![]()\n');

  fake.click(imageIn(childElement(host, 0)));

  assert.deepEqual(body.children, []);
});

// ── T12c：键盘入口（放大按钮）端到端 ────────────────────────────────────

test('挂载：**点放大按钮**打开灯箱 —— 键盘用户的入口真的接着', () => {
  // 这条与上面"点图打开灯箱"是**两条**入口，各验一次。少了它，`wireLightbox`
  // 只接图片那一条时全套依旧绿，而症状正是本批要修的那条缺口：键盘用户
  // Tab 得到一个按不动的按钮。
  const { fake, host, body } = mountImage('![图](a.png "图注")\n');
  const button = zoomIn(childElement(host, 0));
  assert.ok(button !== null, '前置自检：注入了灯箱就该有放大按钮');
  assert.deepEqual(body.children, [], '前置自检：还没按的时候不该有遮罩');

  fake.click(button);

  const shown = childElement(overlayIn(body), 0);
  assert.equal(shown.tag, 'img');
  assert.equal(shown.attrs['src'], 'a.png', '按钮开的灯箱显示的也是这张图');
  assert.equal(shown.attrs['alt'], '图');
});

test('挂载：链接着的图**不建**放大按钮（它的点击归宿是那个链接）', () => {
  const { host } = mountImage('[![图](a.png)](https://example.com)\n');

  assert.equal(zoomIn(childElement(host, 0)), null);
});

test('挂载：没有 `src` 的图**不建**放大按钮（按了只会弹破图框）', () => {
  const { host } = mountImage('![]()\n');

  assert.equal(zoomIn(childElement(host, 0)), null);
});

test('destroy 之后按按钮不再开灯箱（按钮上的监听也要摘）', () => {
  const { fake, host, body, handle } = mountImage('![图](a.png)\n');
  const button = zoomIn(childElement(host, 0));
  assert.ok(button !== null, '前置自检：应当有放大按钮');

  handle.destroy();
  fake.click(button);

  assert.deepEqual(body.children, []);
  assert.ok(
    fake.log.includes('removeEventListener <button> click'),
    'destroy 必须把按钮上那条监听也摘掉 —— 只摘 img 那条的实现，在这条用例下会红',
  );
});

test('update 之后按钮是**新**建的那颗、且已经接上（旧监听不许跟着活下来）', () => {
  const { fake, host, body, handle } = mountImage('![甲](a.png "旧图注")\n');
  const oldButton = zoomIn(childElement(host, 0));
  assert.ok(oldButton !== null, '前置自检：应当有放大按钮');

  const update = handle.update;
  assert.ok(update !== undefined, '图片块必须实现 update');
  update(imageParagraph('b.png', '新图注'));

  const newButton = zoomIn(childElement(host, 0));
  assert.ok(newButton !== null, '更新之后照样要有按钮（它走同一条 figureNode 路径）');
  assert.notEqual(newButton, oldButton, '前置自检：按钮应当确实换了一颗');

  // 旧按钮上的监听必须已经摘掉：它游离了，但虚拟化会复用元素。
  fake.click(oldButton);
  assert.deepEqual(body.children, [], '旧按钮上的监听必须已经被摘掉');

  // 新按钮必须真的能开灯箱，而且显示的是**新**地址。
  fake.click(newButton);
  assert.equal(childElement(overlayIn(body), 0).attrs['src'], 'b.png');
});

test('挂载：没注入灯箱时点击什么都不发生（而且不炸）', () => {
  const { fake, host, body } = mountImage('![图](a.png "图注")\n', { lightbox: false });

  const figure = childElement(host, 0);
  assert.equal(figure.tag, 'figure', '图注与灯箱是两件事：没有灯箱也要有 figure');
  // 反向断言（红线 14：链路没接就**不给入口**）：没注入灯箱时连按钮都不该建。
  // 少这一条的话，键盘用户会 Tab 到一颗按不动的按钮 —— 比没有按钮更糟。
  assert.equal(zoomIn(figure), null, '没接灯箱就不该有放大按钮');
  assert.equal(figure.children.length, 2, '没接灯箱时是图 + 图注，没有第三样');
  assert.doesNotThrow(() => fake.click(imageIn(figure)));
  assert.deepEqual(body.children, []);
  assert.deepEqual(
    fake.log.filter((line) => line.startsWith('addEventListener <img>')),
    [],
    '没注入灯箱就不该给图挂监听 —— 挂一个什么都不做的监听是把"没接"伪装成"接了"',
  );
  assert.deepEqual(
    fake.log.filter((line) => line.startsWith('addEventListener <button>')),
    [],
    '没建按钮，自然也不该有按钮上的监听',
  );
});

test('两块图片共用**同一个**灯箱（各带一个的话，Esc 只关掉上面那层）', () => {
  // 这条钉的是"按文档记忆"：工厂只该被调用一次。忘了记忆的实现会让第二块图片
  // 拿到第二个遮罩，而症状只是"两层黑叠在一起、Esc 关不掉"。
  const calls: Document[] = [];
  const factory: ImageLightbox['make'] = (doc) => {
    calls.push(doc);
    return createLightbox(asElement(fakeBody(doc)));
  };

  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument('![甲](a.png)\n\n![乙](b.png)\n');
  renderInto(asElement(host), nodes, fake.document);

  const blocks = splitBlocks(nodes);
  assert.equal(blocks.length, 2, '前置自检：样例应当产出两个块');
  const registry = createRegistry(
    makeBuiltinPlugins(DEFAULT_BLOCK_METRICS, {
      lightbox: { make: factory, zoomLabel: ZOOM_LABEL },
    }),
  );

  for (const [index, block] of blocks.entries()) {
    registry.mount(block, asElement(childElement(host, index)));
  }

  assert.equal(calls.length, 1, '工厂只该被调用一次 —— 一个文档一个灯箱');
  assert.equal(childElement(host, 0).tag, 'figure');
  assert.equal(childElement(host, 1).tag, 'figure');

  // 点第二张图，body 下照样只有一个遮罩（说明两块用的确实是同一个灯箱）。
  fake.click(imageIn(childElement(host, 1)));
  assert.equal(fakeBody(fake.document).children.length, 1);
});

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

test('destroy 之后点击不再开灯箱（契约：虚拟化频繁 destroy 也不留监听）', () => {
  const { fake, host, body, handle } = mountImage('![图](a.png)\n');

  handle.destroy();
  fake.click(imageIn(childElement(host, 0)));

  assert.deepEqual(body.children, []);
  assert.ok(fake.log.includes('removeEventListener <img> click'), 'destroy 必须摘掉 img 上的点击监听');
});

test('update 换掉图与图注', () => {
  const { fake, host, body, handle } = mountImage('![甲](a.png "旧图注")\n');

  const update = handle.update;
  assert.ok(update !== undefined, '图片块必须实现 update（窄失效靠它，否则整块重建）');

  update(imageParagraph('b.png', '新图注'));

  const figure = childElement(host, 0);
  assert.equal(figure.tag, 'figure');
  assert.equal(captionText(figure), '新图注');
  assert.equal(imageIn(figure).attrs['src'], 'b.png');

  // 新图能开灯箱，而且显示的是**新**地址（旧监听没跟着活下来）。
  fake.click(imageIn(figure));
  assert.equal(childElement(overlayIn(body), 0).attrs['src'], 'b.png');
});

test('update 之后**旧**那张图上的监听已经摘掉（不是留在游离节点上）', () => {
  // 洞：`update` 里换完节点不给旧的摘监听，现有用例全绿 —— 因为没人再去点那张
  // 已经被换掉的图。而虚拟化会**复用**元素，那一刻"元素还在、监听也还在"
  // 就是真的泄漏（点一下弹出一张早就不是当前的图）。
  const { fake, host, body, handle } = mountImage('![甲](a.png)\n');

  const oldImage = imageIn(childElement(host, 0));
  const update = handle.update;
  assert.ok(update !== undefined);
  update(imageParagraph('b.png'));
  assert.notEqual(oldImage, imageIn(childElement(host, 0)), '前置自检：图应该确实换了');

  fake.click(oldImage);

  assert.deepEqual(body.children, [], '旧图上的监听必须已经被摘掉');
});

test('update **连着调两次**不许炸（第二次的锚点是第一次换上去的那个节点）', () => {
  // 洞：把"当前那个 figure"写成 `const` 之后，第一次 update 就把锚点变成游离节点，
  // 第二次会走进"元素已经被摘掉"那条报错 —— 而只调一次的用例全绿。
  const { host, handle } = mountImage('![甲](a.png)\n');

  const update = handle.update;
  assert.ok(update !== undefined);

  update(imageParagraph('b.png'));
  assert.doesNotThrow(() => update(imageParagraph('c.png')));

  assert.equal(imageIn(childElement(host, 0)).attrs['src'], 'c.png');
});

test('update 收到读不出图片的节点时当场抛错（判据分叉不许变成"图注没生效"）', () => {
  const { handle } = mountImage('![甲](a.png)\n');

  const update = handle.update;
  assert.ok(update !== undefined);
  assert.throws(() => update({ kind: 'element', tag: 'p', attrs: {}, children: [text('没有图')] }));
});

test('mounter 收到读不出图片的节点时当场抛错（`match` 与 mounter 的判据必须一致）', () => {
  // 注意判据读的是 **`context.block.node`**（渲染节点），不是传进来的那个元素。
  // 所以这个形状只能靠"块说自己是图片块、节点却不是"造出来 —— 也就是两处判据
  // 分叉的那个形状。
  const fake = createFakeDom();
  const mounter = createImageMounter(LIGHTBOX);
  const notAnImage: Block = { id: 'b0', index: 0, node: element('p', {}, [text('没有图')]), range: null };

  assert.throws(
    () => mounter(asElement(fakeElement(fake, 'p')), { block: notAnImage }),
    /读不出图片/,
  );
});

test('mounter 拿到没有父节点的元素时当场抛错（换标签要求它已经挂在文档里）', () => {
  const fake = createFakeDom();
  const mounter = createImageMounter(LIGHTBOX);
  const orphan = createNode(imageParagraph('a.png'), fake.document);

  assert.throws(
    () => mounter(orphan as unknown as HTMLElement, { block: imageBlock() }),
    /没有父节点/,
  );
});

/** 一个段落 + 一张图（`update` 的入参形态）。 */
function imageParagraph(src: string, title?: string): RenderNode {
  const attrs: Record<string, string> = { src };
  if (title !== undefined) {
    attrs['title'] = title;
  }
  return element('p', {}, [element('img', attrs, [])]);
}

/** 一个**真的**是图片块的 `Block`（`match` 与 mounter 的判据都能认下来）。 */
function imageBlock(): Block {
  return { id: 'b0', index: 0, node: imageParagraph('a.png'), range: null };
}
