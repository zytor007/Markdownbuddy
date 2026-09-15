/**
 * 灯箱的测试 —— 打开 / 关闭 / 焦点 / 清理，全部在**替身 DOM** 上跑。
 *
 * ## 这个文件的重点不是"点一下会弹东西"
 *
 * 弹出来很容易写对。难的是**关掉之后什么都不剩**：遮罩节点、文档上的 `Escape`
 * 监听、焦点留在遮罩里 —— 这三样每一样漏掉都不会报错，只会让下一次打开变得
 * 更奇怪（"按 Esc 没反应了"/"焦点不见了"）。所以下面一半的用例在验"关闭之后"。
 *
 * ## 为什么用替身而不是浏览器
 *
 * 本机起不来 headless Chrome（沙箱不给它建二级沙箱，见 `MEMORY.md` 的"验证能力
 * 的边界"）。替身实现的是 `lightbox.ts` 真正用到的那几个 DOM API，语义按规范来 ——
 * 那份替身同时喂着 `mount.ts` / `math/paint.ts` / 图片块，见 `fake-dom.ts`。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type FakeDom, type FakeElement, createFakeDom, fakeElement } from '../fake-dom.ts';
import { LIGHTBOX_ATTR, LIGHTBOX_OPEN, createLightbox, type Lightbox, type LightboxImage } from './lightbox.ts';

/** 替身元素 → 真实元素类型。形式 cast，与 `fake-dom.ts` 里那份是同一个理由。 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

interface Fixture {
  readonly fake: FakeDom;
  /** 遮罩要挂进去的那个元素。应用层传的是 `document.body` —— 这里用替身的 `body`。 */
  readonly root: FakeElement;
  readonly box: Lightbox;
}

function setup(): Fixture {
  const fake = createFakeDom();
  // 真文档一定有 `body`，替身按需给（见 `fake-dom.ts` 文件头的表）。
  const body = (fake.document as unknown as { readonly body: FakeElement }).body;
  return { fake, root: body, box: createLightbox(asElement(body)) };
}

const IMAGE: LightboxImage = { src: 'a.png', alt: '一张图' };

/**
 * 遮罩就是 `root` 的**唯一**子节点。
 *
 * 顺手把"挂进 root"这条也验了 —— 只断言"造了个 div"的话，一个忘了 `append` 的
 * 实现也能全绿，而症状是"点了图什么也没发生"。
 */
function overlayOf(root: FakeElement): FakeElement {
  assert.equal(root.children.length, 1, '前置自检：遮罩应当是 root 的唯一子节点');
  const first = root.children[0];
  assert.equal(first?.kind, 'element', 'root 的子节点应当是元素');
  if (first?.kind !== 'element') {
    throw new Error('不可达');
  }
  return first;
}

/** 遮罩里那张图。 */
function imageOf(overlay: FakeElement): FakeElement {
  const first = overlay.children[0];
  assert.equal(first?.kind, 'element', '前置自检：遮罩里应当有一张图');
  if (first?.kind !== 'element') {
    throw new Error('不可达');
  }
  return first;
}

// ---------------------------------------------------------------------------
// 打开
// ---------------------------------------------------------------------------

test('打开：遮罩挂进 root，里面是那张图，src / alt 原样设上去', () => {
  const { fake, root, box } = setup();

  box.open(IMAGE);

  assert.equal(box.isOpen(), true);
  const overlay = overlayOf(root);
  assert.equal(overlay.attrs[LIGHTBOX_ATTR], LIGHTBOX_OPEN);

  const img = imageOf(overlay);
  assert.equal(img.tag, 'img');
  assert.equal(img.attrs['src'], 'a.png');
  assert.equal(img.attrs['alt'], '一张图');
  assert.equal(
    fake.log.filter((line) => line.startsWith('setAttribute <img>')).length,
    2,
    '只该设这两个属性 —— 多设一个（比如顺手把 title 也搬过去）会在这里露出来',
  );
});

test('遮罩带模态对话框的可访问性属性（少了它们，屏幕阅读器用户不知道这是弹层）', () => {
  const { root, box } = setup();

  box.open(IMAGE);

  const overlay = overlayOf(root);
  assert.equal(overlay.attrs['role'], 'dialog');
  assert.equal(overlay.attrs['aria-modal'], 'true');
  // `tabindex="-1"` 是"可编程聚焦但不在 Tab 序列里" —— 打开时焦点要能进来，
  // 但 Tab 不该停在遮罩本身上。
  assert.equal(overlay.attrs['tabindex'], '-1');
});

test('打开时焦点进遮罩 —— 不然 Tab 会把键盘用户带到遮罩**后面**的链接上', () => {
  const { fake, root, box } = setup();

  box.open(IMAGE);

  assert.equal(fake.activeElement(), overlayOf(root));
});

test('已经开着时再打开只**换图**，不重造遮罩（重造会把焦点和监听掀一遍）', () => {
  const { root, box } = setup();

  box.open(IMAGE);
  const overlay = overlayOf(root);

  box.open({ src: 'b.png', alt: '另一张' });

  assert.equal(overlayOf(root), overlay, '遮罩必须是同一个节点');
  assert.equal(imageOf(overlay).attrs['src'], 'b.png');
  assert.equal(imageOf(overlay).attrs['alt'], '另一张');
  assert.equal(box.isOpen(), true);
});

// ---------------------------------------------------------------------------
// 关闭
// ---------------------------------------------------------------------------

test('点遮罩背景关闭', () => {
  const { fake, root, box } = setup();
  box.open(IMAGE);

  fake.click(overlayOf(root));

  assert.equal(box.isOpen(), false);
  assert.deepEqual(root.children, [], '遮罩必须从 root 上摘掉');
});

test('点**图**不关闭 —— 判据是"点的是背景"，不是"点了遮罩里任何东西"', () => {
  const { fake, root, box } = setup();
  box.open(IMAGE);

  fake.click(imageOf(overlayOf(root)));

  assert.equal(box.isOpen(), true, '点在图上不该关：那个动作要留给后面的缩放 / 拖拽');
});

test('Esc 关闭', () => {
  const { fake, root, box } = setup();
  box.open(IMAGE);

  fake.keydown('Escape');

  assert.equal(box.isOpen(), false);
  assert.deepEqual(root.children, []);
});

test('其它键不关闭', () => {
  const { fake, root, box } = setup();
  box.open(IMAGE);

  fake.keydown('a');
  fake.keydown('Enter');

  assert.equal(box.isOpen(), true);
  assert.equal(root.children.length, 1);
});

test('关闭后**监听和节点都摘干净**，而且不靠"再按 Esc 也不炸"来证明', () => {
  // "再按 Esc 不炸"是假绿：监听还挂着、但 `close()` 幂等，一样不会炸。
  // 真判据是文档上那条监听确实被摘了 —— 漏掉它就是一条常驻监听（每个文档一条）。
  const { fake, root, box } = setup();
  box.open(IMAGE);
  assert.ok(
    fake.log.includes('addEventListener <document> keydown'),
    '前置自检：打开时应当把 Esc 监听挂到文档上',
  );

  box.close();

  assert.equal(box.isOpen(), false);
  assert.deepEqual(root.children, [], '遮罩必须从 root 上摘掉');
  assert.ok(
    fake.log.includes('removeEventListener <document> keydown'),
    '关闭时必须摘掉文档上的 Esc 监听 —— 否则它跟着文档活一辈子',
  );
  // 关着的时候再按键：什么都不做，也不报错。
  assert.doesNotThrow(() => fake.keydown('Escape'));
});

test('关着的时候 close() 是空操作（幂等）—— 调用方不必先问 isOpen', () => {
  const { fake, box } = setup();

  assert.doesNotThrow(() => box.close());
  assert.doesNotThrow(() => box.close());
  assert.deepEqual(fake.log, [], '没开过灯箱就不该碰任何 DOM');
  assert.equal(box.isOpen(), false);
});

test('焦点还给打开它的那个元素', () => {
  const { fake, root, box } = setup();
  // 打开之前焦点在别处（真实场景里是点过 / Tab 到过的某个元素）。
  const anchor = fakeElement(fake, 'a');
  anchor.focus();

  box.open(IMAGE);
  assert.equal(fake.activeElement(), overlayOf(root), '前置自检：焦点应当已进遮罩');

  box.close();

  assert.equal(fake.activeElement(), anchor, '关闭后焦点必须回到原处，而不是掉到 body');
});

test('打开之前没有焦点时，关闭不抛（`activeElement` 是 null）', () => {
  const { box } = setup();
  assert.equal(box.isOpen(), false);

  box.open(IMAGE);
  assert.doesNotThrow(() => box.close());
});

// ---------------------------------------------------------------------------
// 两侧各一条：打开 / 关闭的 API 结果被钉住
// ---------------------------------------------------------------------------

test('`open` 之后 `isOpen` 为真、`close` 之后为假 —— 中间没有第三种状态', () => {
  const { box } = setup();

  assert.equal(box.isOpen(), false);
  box.open(IMAGE);
  assert.equal(box.isOpen(), true);
  box.close();
  assert.equal(box.isOpen(), false);
});

test('`src` 是空串也照常打开 —— 挡它的是调用方（图片块的判据），不是灯箱', () => {
  // 判据分层：`figureLightboxImage()` 负责"这张图能不能点开放大"，
  // 灯箱只负责"开一个遮罩显示我拿到的地址"。混在一起会变成两处判据。
  const { root, box } = setup();

  box.open({ src: '', alt: '' });

  assert.equal(box.isOpen(), true);
  assert.equal(imageOf(overlayOf(root)).attrs['src'], '');
});
