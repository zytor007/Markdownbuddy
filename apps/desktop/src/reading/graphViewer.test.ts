/**
 * Viewer 的**应用层接线**测试 —— 回答"遮罩挂到哪个元素里""文案是什么""关不关得掉"。
 *
 * ## 为什么这一层也要测
 *
 * `md-render` 那边已经用替身 DOM 把 Viewer 的**行为**验过一遍
 * （`graph/viewer.test.ts`：焦点环、缩放、平移、`passive: false`）。但接线是另一条
 * 路径，而这条路径上的每一处漏掉都是**静默**的：
 *
 * | 漏了哪一处 | 界面上长什么样 |
 * |---|---|
 * | `appGraphViewer` 不用 `WeakMap` | 一个文档里弹出两层遮罩，Esc 只关掉上面那层 |
 * | 遮罩挂到正文容器而不是 `body` | `position: fixed` 被祖先的 `transform` 限制住，盖不满窗口 |
 * | `closeGraphViewer` 没人调 | 换文档之后旧遮罩留在屏幕上挡着新文档，只能按 Esc |
 * | `prefersReducedMotion` 没注入 | 用户开了"减少动态效果"，遮罩照样播过渡 |
 * | `parseSvg` 没共用 | 同一份产物正文画得出来、Viewer 里画不出来 |
 *
 * 每一条都不报错，所以每一条都得有一条断言。
 *
 * ## 这些用例走的是**应用层入口**
 *
 * `appGraphViewer` / `closeGraphViewer` / `openGraphViewer` 三个都是导出的生产函数，
 * 没有测试专用接缝 —— 唯一的注入点是 `globalThis` 上的 `DOMParser` 与 `document`
 * （`openGraphViewer` 刻意不带 `doc` 参数，理由见 `graphViewer.ts` 的注）。
 *
 * 替身 DOM 用 `md-render` 导出的那一份（`@markdownbuddy/md-render/fake-dom`），
 * 不在应用层再写一个 —— 两份替身一旦分叉，"两处验的是同一个契约"就没人保证了。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_ACTION_ACTUAL,
  GRAPH_ACTION_CLOSE,
  GRAPH_ACTION_FIT,
  GRAPH_ACTION_FULLSCREEN,
  GRAPH_ACTION_ZOOM_IN,
  GRAPH_ACTION_ZOOM_OUT,
  GRAPH_VIEWER_ACTION_ATTR,
  GRAPH_VIEWER_ATTR,
  GRAPH_VIEWER_BAR_ATTR,
  GRAPH_VIEWER_OPEN,
  GRAPH_VIEWER_REDUCED_MOTION_ATTR,
  GRAPH_VIEWER_STAGE_ATTR,
  graphExportAction,
} from '@markdownbuddy/md-render';
import {
  createFakeDom,
  fakeElement,
  type FakeDom,
  type FakeElement,
} from '@markdownbuddy/md-render/fake-dom';

import { CLIPBOARD } from './clipboard.ts';
import { GRAPH } from './graph.ts';
import { appGraphViewer, closeGraphViewer, openGraphViewer } from './graphViewer.ts';
import {
  parsedSvgDocument,
  stubDomParser,
  stubGlobal,
  stubMatchMedia,
  type GlobalStub,
} from './test-globals.ts';

/** 一份产物。内容形状无所谓 —— 桩解析器只认"有没有人来解析"。 */
const SVG = '<svg viewBox="0 0 100 50"><path d="M0 0" /></svg>';
const CONTENT = { width: 100, height: 50 };

/** 桩解析器交回的那个 `<svg>` 上的标记 —— 用来证明舞台里那张图**走了** `parseSvg`。 */
const PARSED_ATTR = 'data-parsed-by-stub';

/** 替身文档的 `body` —— 遮罩挂在这儿（而不是正文容器里）。 */
function bodyOf(doc: Document): FakeElement {
  return (doc as unknown as { readonly body: FakeElement }).body;
}

/** 遮罩。没开着时是 `null`。 */
function overlayOf(body: FakeElement): FakeElement | null {
  const found = body.children[0];
  return found === undefined || found.kind !== 'element' ? null : found;
}

/** 遮罩里的舞台。 */
function stageOf(body: FakeElement): FakeElement {
  const overlay = overlayOf(body);
  assert.notEqual(overlay, null, '遮罩不在 —— 先 open');
  const found = (overlay as FakeElement).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_STAGE_ATTR] === 'true',
  );
  assert.notEqual(found, undefined, `遮罩里找不到 ${GRAPH_VIEWER_STAGE_ATTR} 的舞台`);
  return found as FakeElement;
}

/** 舞台里那个 `svg`。 */
function stageSvg(body: FakeElement): FakeElement {
  const found = stageOf(body).children.find((child) => child.kind === 'element');
  assert.notEqual(found, undefined, '舞台是空的 —— 那张图没挂上去');
  return found as FakeElement;
}

/** 遮罩里的控制条。 */
function barOf(body: FakeElement): FakeElement {
  const overlay = overlayOf(body);
  assert.notEqual(overlay, null, '遮罩不在 —— 先 open');
  const bar = (overlay as FakeElement).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_BAR_ATTR] === 'true',
  );
  assert.notEqual(bar, undefined, `遮罩里找不到 ${GRAPH_VIEWER_BAR_ATTR} 的控制条`);
  return bar as FakeElement;
}

/** 按动作名找控制条上的按钮。 */
function actionOf(body: FakeElement, action: string): FakeElement {
  const found = barOf(body).children.find(
    (child) => child.kind === 'element' && child.attrs[GRAPH_VIEWER_ACTION_ATTR] === action,
  );
  assert.notEqual(found, undefined, `控制条里没有动作 "${action}" 的按钮`);
  return found as FakeElement;
}

/**
 * 给 `DOMParser` 打桩，让它交回一个**这个替身文档造出来的** `<svg>`。
 *
 * 必须是同一个文档造的：应用侧那份 `parseSvg` 会 `doc.importNode(root, true)`，
 * 而替身的 `importNode` 是"原样交回"（只有一个文档身份）—— 用一个别处造的节点，
 * "舞台里挂着那张图"这条断言就变成了"挂着某个恰好也像图的东西"。
 *
 * ⚠️ 它改的是**全局**，所以同一时刻只能有一个 —— 两个文档一起验的用例必须
 * 按"装 → 开 → 还原"逐段来，不能先把两个桩都装上（后装的那个会覆盖先装的，
 * 于是 A 的舞台上挂着 B 文档造出来的节点）。
 */
function stubAppParser(fake: FakeDom): GlobalStub {
  return stubDomParser(() => {
    const svg = fakeElement(fake, 'svg');
    svg.setAttribute(PARSED_ATTR, 'stub');
    return parsedSvgDocument(svg);
  });
}

/** 装桩 → 打开一块图 → 还原桩。 */
function openWith(fake: FakeDom, label: string): void {
  const parser = stubAppParser(fake);
  try {
    appGraphViewer(fake.document).open({ svg: SVG, content: CONTENT, label });
  } finally {
    parser.restore();
  }
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：新文档上造出来的 Viewer 没开着，且一个 DOM 动作都没发生', () => {
  const fake = createFakeDom();

  const viewer = appGraphViewer(fake.document);

  assert.equal(viewer.isOpen(), false);
  assert.deepEqual(fake.log, [], '还没 open 就碰了 DOM —— 说明工厂被提前求值了');
});

test('夹具自检：桩解析器交回的节点带着标记，且 `importNode` 是**深拷贝**', () => {
  const fake = createFakeDom();

  openWith(fake, '流程图');

  assert.equal(stageSvg(bodyOf(fake.document)).attrs[PARSED_ATTR], 'stub');
  // 浅拷贝的话 SVG 子树是空的 —— 图上什么都没有，而结构上"有一张图"。
  assert.ok(
    fake.log.includes('importNode <svg> deep=true'),
    `没看到深拷贝的 importNode。日志：${JSON.stringify(fake.log.filter((line) => line.includes('importNode')))}`,
  );
});

// ---------------------------------------------------------------------------
// 一个文档一个 Viewer（`WeakMap` 而不是模块级单例）
// ---------------------------------------------------------------------------

test('同一个文档问两次拿到的是**同一个** Viewer', () => {
  // 各造一个的话，两块图各带一个自己的遮罩：用户看到两层叠着的半透明黑，
  // 按一次 Esc 只关掉上面那层 —— 而"还剩一层"这件事没有任何报错。
  const fake = createFakeDom();

  assert.equal(appGraphViewer(fake.document), appGraphViewer(fake.document));
});

test('两个文档各有各的 Viewer（将来多窗口 / 一次测试里跑两份）', () => {
  const a = createFakeDom();
  const b = createFakeDom();

  assert.notEqual(appGraphViewer(a.document), appGraphViewer(b.document));
});

// ---------------------------------------------------------------------------
// 遮罩挂在哪儿、文案是什么
// ---------------------------------------------------------------------------

test('遮罩挂在 `document.body` 上，不是正文容器里', () => {
  // 正文容器有 `overflow: hidden` 与 `transform` 之类的祖先，`position: fixed`
  // 在那种祖先下会被限制成"相对最近的变换祖先" —— 遮罩就盖不满窗口。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);
  assert.deepEqual(body.children, [], '前置自检：还没打开时 body 上不该有东西');

  openWith(fake, '流程图');

  assert.equal(body.children.length, 1, '遮罩应当挂在 body 上');
  assert.equal((overlayOf(body) as FakeElement).attrs[GRAPH_VIEWER_ATTR], GRAPH_VIEWER_OPEN);
  // 反向断言：默认（没注入 `prefersReducedMotion` 的真值）**不带**那个标记 ——
  // 恒有的装饰性属性会让"用户要求减少动态效果"这条判据形同虚设。
  assert.equal(
    (overlayOf(body) as FakeElement).attrs[GRAPH_VIEWER_REDUCED_MOTION_ATTR],
    undefined,
  );
});

test('控制条上五个**核心**动作都在，文案是应用层给的那一套中文', () => {
  // `md-render` 不产出用户可见的文字（T12 加语言表时不必改它）—— 所以文案必须
  // 由这里注进去。注错的症状是按钮上一个字都没有（或写着别的动作的名字）。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);

  openWith(fake, '流程图');

  assert.equal(actionOf(body, GRAPH_ACTION_CLOSE).attrs['aria-label'], '关闭');
  assert.equal(actionOf(body, GRAPH_ACTION_FIT).attrs['aria-label'], '适应窗口');
  assert.equal(actionOf(body, GRAPH_ACTION_ACTUAL).attrs['aria-label'], '原始大小');
  assert.equal(actionOf(body, GRAPH_ACTION_ZOOM_IN).attrs['aria-label'], '放大');
  assert.equal(actionOf(body, GRAPH_ACTION_ZOOM_OUT).attrs['aria-label'], '缩小');
});

test('【T8d】工具条上还多出**注入**的那几项（应用层真的把宿主能力接下去了）', () => {
  // 这一条守的是接线本身：`appGraphViewer` 忘了传 `actions` 的话，Viewer 打开后
  // 只是**少了几个按钮** —— 没有报错、没有控制台日志，用户只会觉得"这版还没做"。
  //
  // 三项里有几项由 `CLIPBOARD` 决定（`graphExport.ts` 的 `graphViewerActions`），
  // 而它是模块级常量（import 那一刻读 `globalThis.navigator`）—— 裸 Node 的
  // `navigator` 没有 `clipboard`，所以这里是**八**个按钮。前置自检先钉住这个前提。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);
  assert.equal(CLIPBOARD, undefined, '前置自检：这个进程里居然有剪贴板 —— 按钮数要改');

  openWith(fake, '流程图');

  assert.equal(actionOf(body, GRAPH_ACTION_FULLSCREEN).attrs['aria-label'], '全屏');
  assert.equal(actionOf(body, graphExportAction('svg')).attrs['aria-label'], '导出 SVG');
  assert.equal(actionOf(body, graphExportAction('png')).attrs['aria-label'], '导出 PNG 2x');
  assert.equal(barOf(body).children.length, 8, '按钮数不对 —— 多了或少了');
});

test('舞台的无障碍名称是**内容名**，与"放大查看"（按钮文案）是两句话', () => {
  // 合成一句会让屏幕阅读器读出"放大查看 图形"这种半截话 ——
  // 一个说的是"这个按钮做什么"，一个说的是"这块内容是什么"。
  //
  // 按钮文案在 `graph.ts` 的 `GRAPH.openViewer.label` 上，内容名在
  // `graphViewer.ts` 的 `CONTENT_LABEL` 上 —— 两者相等就是这里要红的信号。
  // ⚠️ 注意 `appGraphViewer` 那一层**不**碰 `label`：它按调用方给的来
  // （`openWith` 里那个 `'流程图'` 就是证据）。只有 `openGraphViewer`
  // 会补上内容名，所以这条走那个入口。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);
  const parser = stubAppParser(fake);
  const doc = stubGlobal('document', fake.document);
  try {
    openGraphViewer({ svg: SVG, content: CONTENT });

    assert.equal(GRAPH.openViewer?.label, '放大查看', '前置自检：按钮文案变了，这条断言要跟着改');
    assert.equal(stageSvg(body).attrs['aria-label'], '图形');
    assert.notEqual(stageSvg(body).attrs['aria-label'], GRAPH.openViewer?.label);
  } finally {
    doc.restore();
    parser.restore();
  }
});

// ---------------------------------------------------------------------------
// 减少动态效果（`md-render` 一条全局都不读，这一层必须回答）
// ---------------------------------------------------------------------------

test('要求"减少动态效果"时遮罩带标记属性，且问的是那一条媒体查询', () => {
  const fake = createFakeDom();
  const body = bodyOf(fake.document);
  const media = stubMatchMedia(true);
  const parser = stubAppParser(fake);
  try {
    appGraphViewer(fake.document).open({ svg: SVG, content: CONTENT, label: '流程图' });

    assert.equal((overlayOf(body) as FakeElement).attrs[GRAPH_VIEWER_REDUCED_MOTION_ATTR], 'true');
    assert.deepEqual(
      media.queries,
      ['(prefers-reduced-motion: reduce)'],
      '查询串写错了 —— 而写错的表现与"不要求"完全一样（都播过渡动画）',
    );
  } finally {
    parser.restore();
    media.restore();
  }
});

// ---------------------------------------------------------------------------
// 关得掉（换文档时那句 `closeGraphViewer` 的回归测试）
// ---------------------------------------------------------------------------

test('`closeGraphViewer` 收得掉开着的遮罩', () => {
  // 换文档**不会**卸载 `DocumentBody`（`nodes` 变了而已），而遮罩挂在
  // `document.body` 上 —— 不收掉它就会留在屏幕上挡着新文档，唯一的出路是按 Esc。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);

  openWith(fake, '流程图');
  assert.equal(body.children.length, 1, '前置自检：遮罩应当已经开着');

  closeGraphViewer(fake.document);

  assert.deepEqual(body.children, [], '遮罩还挂在 body 上 —— 它会挡着下一份文档');
  assert.equal(appGraphViewer(fake.document).isOpen(), false);
});

test('没开过的时候调 `closeGraphViewer` 什么都不做（幂等）', () => {
  const fake = createFakeDom();
  // 先造一次实例（`WeakMap` 里有了这一项）再关 —— 这一条同时覆盖
  // "从没建过"与"建了但没开"两种状态。
  appGraphViewer(fake.document);
  const before = fake.log.length;

  closeGraphViewer(fake.document);
  closeGraphViewer(fake.document);

  assert.equal(fake.log.length, before, '没开着的时候 close 碰了 DOM');
  assert.deepEqual(bodyOf(fake.document).children, []);
});

test('收一个文档的 Viewer **不**影响另一个文档', () => {
  const a = createFakeDom();
  const b = createFakeDom();

  openWith(a, '甲');
  openWith(b, '乙');
  assert.equal(bodyOf(a.document).children.length, 1, '前置自检：A 的遮罩应当开着');
  assert.equal(bodyOf(b.document).children.length, 1, '前置自检：B 的遮罩应当开着');

  closeGraphViewer(a.document);

  assert.deepEqual(bodyOf(a.document).children, []);
  assert.equal(bodyOf(b.document).children.length, 1, '关 A 把 B 也关了');
  assert.equal(appGraphViewer(b.document).isOpen(), true);
});

// ---------------------------------------------------------------------------
// `openGraphViewer`：正文那个"放大查看"按钮走的入口
// ---------------------------------------------------------------------------

test('`openGraphViewer` 用**应用唯一**的那个文档', () => {
  // 它刻意不带 `doc` 参数（`GraphViewerEntry.open` 只收到产物与尺寸），
  // 所以这里唯一能验的就是"它真的去读了全局 `document`"——
  // 读错的话遮罩会挂到别的文档上，而这个应用只有一个文档。
  const fake = createFakeDom();
  const parser = stubAppParser(fake);
  const doc = stubGlobal('document', fake.document);
  try {
    openGraphViewer({ svg: SVG, content: CONTENT });

    assert.equal(bodyOf(fake.document).children.length, 1, '遮罩没挂到这个文档上');
    assert.equal(appGraphViewer(fake.document).isOpen(), true, '开的不是应用唯一那个实例');
  } finally {
    doc.restore();
    parser.restore();
  }
});

test('`openGraphViewer` 补上内容名，且走的是应用那一份 `parseSvg`', () => {
  // 两件事合成一条，因为它们验的是同一段代码（那个两行的包装函数）：
  // 内容名（`GraphViewerRequest` 里没有 `label`，必须由应用层补）与
  // 解析器（`svg.ts` 那一份，与正文共用）。分叉的表现是"同一份产物在正文里
  // 画得出来、在 Viewer 里画不出来" —— 那种现象只会让人怀疑产物本身。
  const fake = createFakeDom();
  const body = bodyOf(fake.document);
  const parser = stubAppParser(fake);
  const doc = stubGlobal('document', fake.document);
  try {
    openGraphViewer({ svg: SVG, content: CONTENT });

    assert.equal(stageSvg(body).attrs['aria-label'], '图形', '内容名没补上');
    // `PARSED_ATTR` 是桩解析器留下的标记 —— 只有走了 `svg.ts` 才会出现。
    assert.equal(
      stageSvg(body).attrs[PARSED_ATTR],
      'stub',
      '舞台里那张图不是 parseSvg 交出来的 —— Viewer 自己又写了一份解析',
    );
    assert.ok(
      fake.log.includes('importNode <svg> deep=true'),
      '没走 importNode（直接 append 别的文档的节点在真机上会抛 WrongDocumentError）',
    );
  } finally {
    doc.restore();
    parser.restore();
  }
});
