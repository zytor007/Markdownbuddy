/**
 * Viewer（第九条 DOM 边界）的测试。
 *
 * 这个模块的坏法几乎全是静默的，所以用例按"哪一种坏法"分组：
 *
 * 1. **生命周期与焦点** —— 遮罩摘不干净 / 焦点不还回去：键盘用户被关在一个
 *    已经消失的遮罩里（Tab 走不出正文，而屏幕上什么都没了）。
 * 2. **焦点环** —— 全屏打开后 Tab 跑到遮罩**后面**的链接上（视觉上被盖住，
 *    焦点却在那儿）。
 * 3. **缩放 / 平移** —— 图缩放不动、拖拽漂移、拖出视野外找不回来。
 * 4. **写出去的 `transform` 与视图状态一致** —— 这是"DOM 里的值 = 状态"的唯一判据。
 *    `NaN` 写进去的话元素**整个消失**，而 `data-graph-state` 还写着 `rendered`。
 * 5. **滚轮必须 `preventDefault` 且监听是 `passive: false`** —— 忘了后者浏览器会
 *    忽略 `preventDefault`，整个页面跟着一起滚，功能上"看起来"还是对的。
 * 6. **解析失败要当场炸、且不留半个遮罩**。
 * 7. **`transform` 写在产物上、不写在舞台上** —— 舞台同时是量容器尺寸与手势原点的
 *    对象，而 `getBoundingClientRect()` 返回的是**变换之后**的矩形。写在舞台上的
 *    症状是一串看起来像别的问题的故障（"适应窗口"越点越大、平移后锚点偏），
 *    详见 `viewer.ts` 文件头。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFakeDom, fakeElement, type FakeDom, type FakeElement } from '../fake-dom.ts';
import { type GraphSvgParser } from './paint.ts';
import {
  createGraphViewer,
  GRAPH_ACTION_ACTUAL,
  GRAPH_ACTION_CLOSE,
  GRAPH_ACTION_FIT,
  GRAPH_ACTION_ZOOM_IN,
  GRAPH_ACTION_ZOOM_OUT,
  GRAPH_VIEWER_ACTION_ATTR,
  GRAPH_VIEWER_ATTR,
  GRAPH_VIEWER_BAR_ATTR,
  GRAPH_VIEWER_OPEN,
  GRAPH_VIEWER_REDUCED_MOTION_ATTR,
  GRAPH_VIEWER_STAGE_ATTR,
  GRAPH_ZOOM_STEP,
  type GraphViewer,
  type GraphViewerLabels,
  type GraphViewerOptions,
  type GraphViewerPayload,
} from './viewer.ts';
import { graphTransform, type GraphSize } from './zoom.ts';

const LABELS: GraphViewerLabels = {
  close: '关闭',
  fit: '适应窗口',
  actual: '100%',
  zoomIn: '放大',
  zoomOut: '缩小',
};

const SVG = '<svg viewBox="0 0 2000 1000"><path d="M0 0" /></svg>';

/** 舞台的布局尺寸。**比内容小**，这样"适应窗口"是缩小、而 100% 之后能拖得动。 */
const BOX: GraphSize = { width: 800, height: 600 };

const CONTENT: GraphSize = { width: 2000, height: 1000 };

const PAYLOAD: GraphViewerPayload = { svg: SVG, content: CONTENT, label: '流程图' };

/** 一个受控解析器：只认以 `<svg` 开头的字符串（与 mermaid 那条夹具同款）。 */
const parseSvg: GraphSvgParser = (svg, doc) =>
  svg.startsWith('<svg') ? doc.createElement('svg') : null;

interface Fixture {
  readonly fake: FakeDom;
  readonly root: FakeElement;
  readonly viewer: GraphViewer;
}

function mount(options: Partial<GraphViewerOptions> = {}): Fixture {
  const fake = createFakeDom();
  const root = fakeElement(fake, 'body');
  const viewer = createGraphViewer(asElement(root), { parseSvg, labels: LABELS, ...options });
  return { fake, root, viewer };
}

/**
 * 替身元素 → `Element`。
 *
 * 与 `lightbox.test.ts` 同款：替身的节点是普通对象（它按规范实现了生产代码真正
 * 用到的那几个成员，不是 `HTMLElement` 的实例），而 `createGraphViewer` 的形参
 * 类型是真实 DOM 的 `Element`。这个 cast 是**唯一**的形式谎言，并且有运行时兜底：
 * 真拿到不是替身的对象，`root.ownerDocument` 立刻是 `undefined`，测试当场炸。
 */
function asElement(el: FakeElement): Element {
  return el as unknown as Element;
}

/** 遮罩。没开着时是 `null`。 */
function overlayOf(root: FakeElement): FakeElement | null {
  const found = root.children[0];
  return found === undefined || found.kind !== 'element' ? null : found;
}

/** 舞台。 */
function stageOf(root: FakeElement): FakeElement {
  const overlay = overlayOf(root);
  assert.notEqual(overlay, null, '遮罩不在 —— 先 open');
  const found = (overlay as FakeElement).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_STAGE_ATTR] === 'true',
  );
  assert.notEqual(found, undefined, `遮罩里找不到 ${GRAPH_VIEWER_STAGE_ATTR} 的舞台`);
  return found as FakeElement;
}

/** 按动作名找按钮。**找不到就红** —— 结构或属性名变了要立刻知道（CSS 也依赖它）。 */
function actionOf(root: FakeElement, action: string): FakeElement {
  const overlay = overlayOf(root);
  assert.notEqual(overlay, null, '遮罩不在 —— 先 open');
  const bar = (overlay as FakeElement).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_BAR_ATTR] === 'true',
  );
  assert.notEqual(bar, undefined, `遮罩里找不到 ${GRAPH_VIEWER_BAR_ATTR} 的控制条`);

  const found = (bar as FakeElement).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_ACTION_ATTR] === action,
  );
  assert.notEqual(found, undefined, `控制条里没有动作 "${action}" 的按钮`);
  return found as FakeElement;
}

/** 舞台里那几个子节点（应当恰好一个 `svg`）。 */
function stageChildren(root: FakeElement): readonly FakeElement[] {
  return stageOf(root).children.filter((child): child is FakeElement => child.kind === 'element');
}

/**
 * 产物那个 `<svg>` —— `transform` 的去处。
 *
 * 单独有一个取法，是因为"变换写在产物上、舞台只当容器"是这一层最重要的结构约定
 * （见 `viewer.ts` 文件头）。下面所有读 `transform` 的地方都走它；读舞台的话，
 * 那些用例会在"生产代码把变换写回舞台"时**继续通过**（两者恰好都写得出一个
 * 一模一样的字符串），而真机上 `containerSize()` / `anchorAt` 会同时坏掉。
 */
function artworkOf(root: FakeElement): FakeElement {
  const children = stageChildren(root);
  assert.equal(children.length, 1, `舞台里应当恰好一个产物，实得 ${children.length} 个`);
  return children[0] as FakeElement;
}

/**
 * 打开，并**在舞台有布局之后**重新适应窗口。
 *
 * 为什么必须多这一步：舞台是 `open()` 里现造的，而 `fake.setRect` 只能给
 * **已经存在**的元素注入矩形。所以 `open()` 里那次 `fit()` 量到的是 0×0
 * （替身对未布局元素就返回全 0，真机上也一样）。真机里 `append` 之后
 * `getBoundingClientRect()` 会强制一次布局、当场拿到真尺寸 —— 替身没有布局引擎，
 * 所以这里用"注入矩形 + 再点一次适应窗口"复现**同一件事**。
 */
function openLaidOut(fixture: Fixture, payload: GraphViewerPayload = PAYLOAD): FakeElement {
  fixture.viewer.open(payload);
  const stage = stageOf(fixture.root);
  fixture.fake.setRect(stage, { top: 0, width: BOX.width, height: BOX.height });
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_FIT));
  return stage;
}

/** 断言"产物上的 `transform` 恰好是当前视图序列化出来的那一个"。 */
function assertTransformMatchesView(fixture: Fixture): void {
  const art = artworkOf(fixture.root);
  assert.equal(
    art.style.transform,
    graphTransform(fixture.viewer.view()),
    'DOM 里的 transform 与视图状态不一致 —— 两者必须只有一个写入口',
  );
  assert.ok(!/NaN|Infinity/.test(art.style.transform), `transform 里混进了坏值：${art.style.transform}`);
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：受控解析器对合法字符串给节点、对别的给 null', () => {
  const fake = createFakeDom();
  assert.notEqual(parseSvg(SVG, fake.document), null);
  assert.equal(parseSvg('不是 SVG', fake.document), null);
});

test('夹具自检：舞台比内容小（否则"适应窗口"是放大、100% 之后也拖不动）', () => {
  assert.ok(BOX.width < CONTENT.width && BOX.height < CONTENT.height);
});

test('夹具自检：初始没开着、root 里什么都没有', () => {
  const { fake, root, viewer } = mount();
  assert.equal(viewer.isOpen(), false);
  assert.equal(overlayOf(root), null);
  assert.deepEqual(fake.log, [], '还没 open 就碰了 DOM');
});

// ---------------------------------------------------------------------------
// 生命周期与焦点
// ---------------------------------------------------------------------------

test('打开后遮罩挂进 root，且带上模态对话框该有的属性', () => {
  const { root, viewer } = mount();
  viewer.open(PAYLOAD);

  assert.equal(viewer.isOpen(), true);
  const overlay = overlayOf(root);
  assert.notEqual(overlay, null);
  assert.equal((overlay as FakeElement).attrs[GRAPH_VIEWER_ATTR], GRAPH_VIEWER_OPEN);
  assert.equal((overlay as FakeElement).attrs['role'], 'dialog');
  assert.equal((overlay as FakeElement).attrs['aria-modal'], 'true');
  assert.equal(
    (overlay as FakeElement).attrs['tabindex'],
    '-1',
    '遮罩自己不可聚焦的话，Tab 会把焦点带到遮罩后面的链接上',
  );
});

test('打开时焦点进遮罩，关闭时**还给**打开它的那个元素', () => {
  const { fake, root, viewer } = mount();
  const opener = fakeElement(fake, 'button');
  opener.focus();
  assert.equal(fake.activeElement(), opener, '前置没造出来：焦点没在 opener 上');

  viewer.open(PAYLOAD);
  assert.equal(fake.activeElement(), overlayOf(root), '打开后焦点没进遮罩');

  viewer.close();
  assert.equal(fake.activeElement(), opener, '关闭后焦点没还回去 —— 键盘用户被关在消失的遮罩里');
});

test('关闭后遮罩**整个**从文档里摘掉（不是留在那儿改状态）', () => {
  const { root, viewer } = mount();
  viewer.open(PAYLOAD);
  viewer.close();

  assert.equal(viewer.isOpen(), false);
  assert.deepEqual(root.children, [], '遮罩还留在 root 里 —— 它必须整条摘掉');
});

test('close 幂等：没开着时调用什么都不做', () => {
  const { fake, root, viewer } = mount();
  const before = fake.log.length;
  viewer.close();
  viewer.close();
  assert.equal(fake.log.length, before, '没开着的时候 close 碰了 DOM');
  assert.deepEqual(root.children, []);
});

test('已经开着时再 open 只换图，**不**重造遮罩', () => {
  const { root, viewer } = mount();
  viewer.open(PAYLOAD);
  const first = overlayOf(root);

  viewer.open({ ...PAYLOAD, svg: '<svg viewBox="0 0 10 10"><path d="M1 1" /></svg>', content: { width: 10, height: 10 } });

  assert.equal(overlayOf(root), first, '遮罩被重造了 —— 焦点与监听会被掀一遍（"连点两张图之后 Esc 不管用"）');
  assert.equal(stageChildren(root).length, 1, '舞台上应当只有一张图（追加会叠成两层）');
  assert.deepEqual(viewer.view(), { scale: 1, x: 0, y: 0 }, '换图之后没重新适应窗口');
});

test('Esc 关闭', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  fake.keydown('Escape');
  assert.equal(viewer.isOpen(), false);
  assert.equal(overlayOf(root), null);
});

test('非 Esc 的键不关闭', () => {
  const { fake, viewer } = mount();
  viewer.open(PAYLOAD);
  fake.keydown('a');
  assert.equal(viewer.isOpen(), true);
});

test('点遮罩本身**不**关闭（遮罩上的按下是拖拽平移的开始）', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  const overlay = overlayOf(root);
  assert.notEqual(overlay, null);
  fake.click(overlay as FakeElement);
  assert.equal(viewer.isOpen(), true, '点背景就关 —— "拖了一下又松开，Viewer 就没了"');
});

test('关掉之后 Esc 不再有任何作用（文档级监听摘干净了）', () => {
  const { fake, viewer } = mount();
  viewer.open(PAYLOAD);
  viewer.close();
  const before = fake.log.length;
  fake.keydown('Escape');
  assert.equal(fake.log.length, before + 1, '只剩 keydown 那条日志；多出来的说明监听没摘干净');
  assert.equal(viewer.isOpen(), false);
});

// ---------------------------------------------------------------------------
// 焦点环
// ---------------------------------------------------------------------------

test('焦点在最后一个按钮上按 Tab → 回到第一个', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  const last = actionOf(root, GRAPH_ACTION_CLOSE);
  last.focus();

  const event = fake.keydown('Tab');

  assert.equal(event.defaultPrevented, true, '没接管的话焦点会跑到遮罩后面去');
  assert.equal(fake.activeElement(), actionOf(root, GRAPH_ACTION_ZOOM_OUT), 'Tab 没有绕回第一个');
});

test('焦点在第一个按钮上按 Shift+Tab → 到最后一个', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  const first = actionOf(root, GRAPH_ACTION_ZOOM_OUT);
  first.focus();

  const shifted = dispatchShiftTab(fake);

  assert.equal(shifted.defaultPrevented, true, '没接管的话焦点会跑出遮罩');
  assert.equal(fake.activeElement(), actionOf(root, GRAPH_ACTION_CLOSE), 'Shift+Tab 没有绕到最后一个');
});

test('焦点在中间的按钮上按 Tab → 不抢浏览器的活', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  const middle = actionOf(root, GRAPH_ACTION_FIT);
  middle.focus();

  const event = fake.keydown('Tab');

  assert.equal(event.defaultPrevented, false, '中间位置不该接管 —— 接管了用户就走不了正常顺序');
  assert.equal(fake.activeElement(), middle, '中间位置不该挪焦点');
});

test('焦点落在遮罩本身（tabindex=-1）时按 Tab → 拉进环里', () => {
  const { fake, root, viewer } = mount();
  viewer.open(PAYLOAD);
  const overlay = overlayOf(root);
  assert.notEqual(overlay, null);
  (overlay as FakeElement).focus();

  const event = fake.keydown('Tab');

  assert.equal(event.defaultPrevented, true);
  assert.equal(fake.activeElement(), actionOf(root, GRAPH_ACTION_ZOOM_OUT));
});

// ---------------------------------------------------------------------------
// 缩放 / 平移
// ---------------------------------------------------------------------------

test('打开即"适应窗口"：撑满（这里容器比内容小，所以是缩小）', () => {
  const fixture = mount();
  openLaidOut(fixture);

  // min(800/2000, 600/1000) = 0.4；高度上内容缩放后 400 < 600，所以垂直居中。
  assert.deepEqual(fixture.viewer.view(), { scale: 0.4, x: 0, y: 100 });
  assertTransformMatchesView(fixture);
});

test('"100%" 与"适应窗口"是两件事：前者 scale 恒为 1', () => {
  const fixture = mount();
  openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  assert.deepEqual(fixture.viewer.view(), { scale: 1, x: 0, y: 0 });
  assertTransformMatchesView(fixture);
});

test('放大 / 缩小按钮按固定倍率走', () => {
  const fixture = mount();
  openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_IN));
  assert.ok(
    Math.abs(fixture.viewer.view().scale - GRAPH_ZOOM_STEP) < 1e-9,
    `放大一档后 scale=${String(fixture.viewer.view().scale)}`,
  );

  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_OUT));
  assert.ok(
    Math.abs(fixture.viewer.view().scale - 1) < 1e-9,
    `缩回来之后 scale=${String(fixture.viewer.view().scale)}`,
  );
  assertTransformMatchesView(fixture);
});

test('缩放被夹在上下限内（连点十几次不会跑出 `[MIN, MAX]`）', () => {
  const fixture = mount();
  openLaidOut(fixture);
  for (let index = 0; index < 40; index += 1) {
    fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_IN));
  }
  const high = fixture.viewer.view().scale;
  assert.ok(high <= 8, `放大到 ${String(high)} —— 超过上限了`);

  for (let index = 0; index < 80; index += 1) {
    fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_OUT));
  }
  const low = fixture.viewer.view().scale;
  assert.ok(low >= 0.1, `缩小到 ${String(low)} —— 低于下限了`);
  assert.ok(Number.isFinite(low));
  assertTransformMatchesView(fixture);
});

test('滚轮向上放大、向下缩小', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.wheel(stage, -100, { x: 400, y: 300 });
  assert.ok(fixture.viewer.view().scale > 1, '滚轮向上应当放大');

  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));
  fixture.fake.wheel(stage, 100, { x: 400, y: 300 });
  assert.ok(fixture.viewer.view().scale < 1, '滚轮向下应当缩小');
});

test('滚轮调用了 `preventDefault`（否则整个页面跟着一起滚）', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  const event = fixture.fake.wheel(stage, -100, { x: 400, y: 300 });
  assert.equal(event.defaultPrevented, true);
});

test('滚轮监听注册时带了 `passive: false`（不带的话 `preventDefault` 会被忽略）', () => {
  const { fake, viewer } = mount();
  viewer.open(PAYLOAD);

  assert.ok(
    fake.log.includes('addEventListener <div> wheel passive=false'),
    `滚轮监听没写 passive:false。日志：${JSON.stringify(fake.log.filter((line) => line.includes('wheel')))}`,
  );
});

test('`deltaY === 0` 不动（横向滚轮不该把图缩一档）', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));
  const before = fixture.viewer.view();

  fixture.fake.wheel(stage, 0, { x: 400, y: 300 });

  assert.deepEqual(fixture.viewer.view(), before, 'deltaY=0 也缩放 —— 横向滑一下图就缩一档');
});

test('缩放围绕光标：锚点下面那个内容点留在原地', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  const anchor = { x: 200, y: 150 };
  const before = fixture.viewer.view();
  const contentPoint = {
    x: (anchor.x - before.x) / before.scale,
    y: (anchor.y - before.y) / before.scale,
  };

  fixture.fake.wheel(stage, -100, anchor);
  const after = fixture.viewer.view();

  assert.ok(after.scale > before.scale, '前置没造出来：这一下没放大');
  assert.ok(
    Math.abs((anchor.x - after.x) / after.scale - contentPoint.x) < 1e-9 &&
      Math.abs((anchor.y - after.y) / after.scale - contentPoint.y) < 1e-9,
    '锚点跑了 —— 放大三次之后用户就找不到刚才看的地方了',
  );
});

test('拖拽平移：位移按**总位移**算', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.pointer('pointerdown', stage, { x: 400, y: 300 });
  fixture.fake.pointer('pointermove', stage, { x: 300, y: 200 });
  assert.deepEqual(fixture.viewer.view(), { scale: 1, x: -100, y: -100 });
  assertTransformMatchesView(fixture);
});

test('拖出去再拖回原点 → 视图回到原处（不是"累加出来的另一个位置"）', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.pointer('pointerdown', stage, { x: 400, y: 300 });
  fixture.fake.pointer('pointermove', stage, { x: 100, y: 50 });
  fixture.fake.pointer('pointermove', stage, { x: 700, y: 550 });
  fixture.fake.pointer('pointermove', stage, { x: 400, y: 300 });

  assert.deepEqual(fixture.viewer.view(), { scale: 1, x: 0, y: 0 });
});

test('`pointerup` 之后指针再动也不平移（文档级监听摘干净了）', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.pointer('pointerdown', stage, { x: 400, y: 300 });
  fixture.fake.pointer('pointermove', stage, { x: 300, y: 200 });
  const dragged = fixture.viewer.view();

  fixture.fake.pointer('pointerup', stage, { x: 300, y: 200 });
  fixture.fake.pointer('pointermove', stage, { x: 100, y: 100 });

  assert.deepEqual(fixture.viewer.view(), dragged, '松手之后还在平移 —— 监听没摘');
});

test('没有按下就移动 → 不平移', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));
  const before = fixture.viewer.view();

  fixture.fake.pointer('pointermove', stage, { x: 100, y: 100 });

  assert.deepEqual(fixture.viewer.view(), before);
});

test('平移被夹取：拖不出视野外（内容比容器大时贴边为止）', () => {
  const fixture = mount();
  const stage = openLaidOut(fixture);
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ACTUAL));

  fixture.fake.pointer('pointerdown', stage, { x: 400, y: 300 });
  // 往右下拖一万像素：内容 2000×1000、容器 800×600 ⇒ 最多能拖到 (-1200, -400)。
  fixture.fake.pointer('pointermove', stage, { x: 10400, y: 10300 });

  assert.deepEqual(fixture.viewer.view(), { scale: 1, x: 0, y: 0 }, '拖过头应当贴回上/左边');
  assertTransformMatchesView(fixture);

  fixture.fake.pointer('pointermove', stage, { x: -9600, y: -9700 });
  assert.deepEqual(fixture.viewer.view(), { scale: 1, x: -1200, y: -400 }, '拖过头应当贴在下/右边');
});

test('`transform` 里永远不出现 `NaN`（内容尺寸坏掉也一样）', () => {
  const fixture = mount();
  openLaidOut(fixture, {
    ...PAYLOAD,
    content: { width: Number.NaN, height: Number.POSITIVE_INFINITY },
  });
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_IN));

  const art = artworkOf(fixture.root);
  assert.ok(!/NaN|Infinity/.test(art.style.transform), `transform=${art.style.transform}`);
  assertTransformMatchesView(fixture);
});

test('舞台不在视口原点时，锚点按**舞台自己的**原点算', () => {
  // 遮罩是 `position: fixed; inset: 0`，但舞台在控制条**下面** —— 真机上它的
  // `left` / `top` 都不是 0。`anchorAt` 要减掉的正是这个偏移：不减的话，
  // "围绕光标缩放"整体偏一个 `(left, top)`，而图看起来仍然在缩、倍率也仍然对。
  //
  // 内容取 4000×3000（比容器大得多）：这样放大一档之后两个方向都还在
  // "内容比容器大"的分支里，夹取不会把偏移改成居中 —— 否则这条断言验的
  // 会是夹取，而不是锚点。
  const fixture = mount();
  fixture.viewer.open({ ...PAYLOAD, content: { width: 4000, height: 3000 } });
  const stage = stageOf(fixture.root);
  fixture.fake.setRect(stage, { left: 120, top: 40, width: BOX.width, height: BOX.height });
  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_FIT));

  const anchor = { x: 400, y: 300 }; // 舞台**内**坐标
  const before = fixture.viewer.view();
  const contentX = (anchor.x - before.x) / before.scale;
  const contentY = (anchor.y - before.y) / before.scale;

  fixture.fake.wheel(stage, -100, { x: 120 + anchor.x, y: 40 + anchor.y });

  const after = fixture.viewer.view();
  assert.notEqual(after.scale, before.scale, '前置自检：滚轮应当改变倍率');
  assert.ok(
    Math.abs(after.x + after.scale * contentX - anchor.x) < 1e-9,
    `光标下的内容点没留在原地（x）：${after.x + after.scale * contentX} ≠ ${anchor.x}`,
  );
  assert.ok(
    Math.abs(after.y + after.scale * contentY - anchor.y) < 1e-9,
    `光标下的内容点没留在原地（y）：${after.y + after.scale * contentY} ≠ ${anchor.y}`,
  );
});

// ---------------------------------------------------------------------------
// 变换写在产物上（舞台只当容器）
// ---------------------------------------------------------------------------

test('`transform` 写在**产物**上，舞台一个字符都不写', () => {
  // 这一条守的是一类"看起来像别的问题"的故障（见 viewer.ts 文件头）：
  // 舞台是量容器尺寸与手势原点的对象，而 `getBoundingClientRect()` 返回的是
  // **变换之后**的矩形。写在舞台上的话，`scale(2)` 之后"容器"也变成 2 倍 ——
  // 每点一次"适应窗口"就再放大一档（正反馈），平移过之后锚点也会偏。
  const fixture = mount();
  const stage = openLaidOut(fixture);

  assert.equal(
    stage.style.transform,
    '',
    '舞台被变换了 —— 它同时是量容器尺寸的对象，两者必须分开',
  );
  assert.notEqual(artworkOf(fixture.root).style.transform, '', '产物上应当有 transform');
});

test('产物的显示尺寸被钉成 viewBox 尺寸（否则"100%"不是 100%）', () => {
  // `zoom.ts` 里"内容盒尺寸"就是 `readViewBox` 读出来的那个值，而引擎的产物
  // 自带 `width="100%"`。不钉的话浏览器让产物铺满舞台，`fitGraphView` 算出的
  // 比例又叠在"已经铺满"的渲染尺寸上 —— 两个按钮都偏，而倍率读数是对的。
  const fixture = mount();
  openLaidOut(fixture);

  const art = artworkOf(fixture.root);
  assert.equal(art.attrs['width'], String(PAYLOAD.content.width));
  assert.equal(art.attrs['height'], String(PAYLOAD.content.height));
});

test('尺寸读不出来时不钉（钉成 0 会让图整个消失）', () => {
  // 反向断言：没 viewBox 的产物 `content` 是 0×0，那时**什么都不设** ——
  // 让产物按自己的尺寸渲染，`fitGraphView` 也会退回"100% 居中"。
  const fixture = mount();
  openLaidOut(fixture, { ...PAYLOAD, content: { width: 0, height: 0 } });

  const art = artworkOf(fixture.root);
  assert.equal(art.attrs['width'], undefined, '0 宽度会让产物不可见');
  assert.equal(art.attrs['height'], undefined);
});

test('换图之后 `transform` 写到**新的**产物上（旧的那个已经游离）', () => {
  // 漏了这一句的症状特别难查：屏幕上那张图一动不动，而读出来的 `transform`
  // 每一次都是对的（它写在那个已经被 `replaceChildren` 摘掉的旧节点上）。
  const fixture = mount();
  openLaidOut(fixture);
  const before = artworkOf(fixture.root);
  const staleTransform = before.style.transform;
  assert.notEqual(staleTransform, '', '前置自检：换图前旧产物上应当已经有 transform');

  fixture.viewer.open({ ...PAYLOAD, label: '第二张' });
  const after = artworkOf(fixture.root);
  assert.notEqual(after, before, '前置自检：换图应当换掉产物节点');

  fixture.fake.click(actionOf(fixture.root, GRAPH_ACTION_ZOOM_IN));
  assert.notEqual(after.style.transform, '', '新产物上应当有 transform');
  assert.equal(before.style.transform, staleTransform, '旧产物不该再被写 —— 它已经不在文档里了');
});

// ---------------------------------------------------------------------------
// 减少动态效果
// ---------------------------------------------------------------------------

test('要求"减少动态效果"时遮罩带标记属性（CSS 据此关掉过渡）', () => {
  const { root, viewer } = mount({ prefersReducedMotion: () => true });
  viewer.open(PAYLOAD);

  const overlay = overlayOf(root);
  assert.notEqual(overlay, null);
  assert.equal((overlay as FakeElement).attrs[GRAPH_VIEWER_REDUCED_MOTION_ATTR], 'true');
});

test('默认（不注入）**不带**那个属性（反向断言：它不是恒有的装饰）', () => {
  const { root, viewer } = mount();
  viewer.open(PAYLOAD);

  const overlay = overlayOf(root);
  assert.notEqual(overlay, null);
  assert.equal((overlay as FakeElement).attrs[GRAPH_VIEWER_REDUCED_MOTION_ATTR], undefined);
});

// ---------------------------------------------------------------------------
// 解析失败
// ---------------------------------------------------------------------------

test('解析不出元素时**当场抛**，且不留半个遮罩', () => {
  const fake = createFakeDom();
  const root = fakeElement(fake, 'body');
  const viewer = createGraphViewer(asElement(root), {
    parseSvg: () => null,
    labels: LABELS,
  });

  assert.throws(() => {
    viewer.open(PAYLOAD);
  }, /解析不出元素/);

  assert.equal(viewer.isOpen(), false, '抛了却把状态设成"开着"');
  assert.deepEqual(root.children, [], '抛之前把遮罩挂上去了 —— 屏幕上会留一块空舞台');
});

test('抛完之后还能正常打开（坏的那一次没留下残留状态）', () => {
  const fake = createFakeDom();
  const root = fakeElement(fake, 'body');
  let broken = true;
  const viewer = createGraphViewer(asElement(root), {
    parseSvg: (svg, doc) => (broken ? null : parseSvg(svg, doc)),
    labels: LABELS,
  });

  assert.throws(() => {
    viewer.open(PAYLOAD);
  });
  broken = false;
  viewer.open(PAYLOAD);

  assert.equal(viewer.isOpen(), true);
  assert.equal(stageChildren(root).length, 1);
});

// ---------------------------------------------------------------------------
// 一个容易被漏掉的结构约定
// ---------------------------------------------------------------------------

test('舞台里那个 `svg` 带 `role="img"` 与 `aria-label`（屏幕阅读器读一个对象而不是几十个 path）', () => {
  const { root, viewer } = mount();
  viewer.open(PAYLOAD);

  const svg = stageChildren(root)[0];
  assert.notEqual(svg, undefined);
  assert.equal((svg as FakeElement).attrs['role'], 'img');
  assert.equal((svg as FakeElement).attrs['aria-label'], '流程图');
});

/**
 * 造一个带 `shiftKey` 的 Tab 事件。
 *
 * `FakeEvent` 刻意只实现用到的那几个成员，`shiftKey` 不在其中 —— 而焦点环的
 * 反向分支（Shift+Tab）必须验得到。`dispatchEvent` 收的是 `FakeEvent`，
 * 所以这里补一个字段上去：替身的事件对象是普通对象，补字段是安全的，
 * 而且**只有这一处**需要它。
 */
function dispatchShiftTab(fake: FakeDom): { readonly defaultPrevented: boolean } {
  const element = fake.activeElement();
  assert.notEqual(element, null, '要按 Shift+Tab 得先有个聚焦元素');
  const event = {
    type: 'keydown',
    target: element,
    key: 'Tab',
    shiftKey: true,
    deltaY: 0,
    clientX: 0,
    clientY: 0,
    pointerId: 0,
    defaultPrevented: false,
    stopped: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      event.stopped = true;
    },
  };
  (element as FakeElement).dispatchEvent(event);
  return event;
}
