/**
 * 视口挂载接线的测试 —— **应用层把纯数据层的结论如实执行了**没有。
 *
 * ## 这一层验什么、不验什么
 *
 * 判据本身（该挂哪几块、补偿多少、锚点摆哪）全部在 `md-render` 的 `virtual/` 里，
 * 那边有 100+ 条断言在裸 Node 里跑。这里**不复述**那些判据，只验三件事：
 *
 * 1. **纯数据的结论真的落到 DOM 上了**（挂的是窗口那几块、占位高写对了）；
 * 2. **改动是最小的**（保留的块**不重建**、集合关系与窗口的差集完全一致）；
 * 3. **回填与补偿走的是同一个入口**（`applyMeasurement` 算出来的位置被如实返回）；
 * 4. **窗口外的锚点也算得出位置**（`anchorTop`）—— 这一条是给两条老路补的：
 *    `getElementById` 找不到没挂的标题、量 DOM 量不到没挂的标题，而两者失效时
 *    都**不报错**，只是"点目录没反应""当前章节跳错"。
 * 5. **块号 → 节点**（`blockElement`）拿得到**那一块自己**，而且只拿得到挂着的那些
 *    —— 逐字高亮要往真实 DOM 上挂 `Range`，块号是虚拟化的内部坐标。与第 4 条相反：
 *    **位置**永远算得出，**节点**不一定拿得到，拿不到就是 `null`（常态，不是异常）。
 * 6. **块自己报的两条通知各走各的**（`onHeightChange` / `onContentChange`）——
 *    两条都会"请调用方驱动一帧"，但只有前者作废实测高度。混成一条的症状是
 *    "某块代码高亮画完的瞬间，视口自己挪了一下"（作废 → 回落估算 → 补偿重算
 *    → 写 `scrollTop`），而那与"高度真的变了"完全不是一回事。
 *
 * ## 观测手段刻意独立于生产代码
 *
 * "哪块挂在哪个位置"不去查控制器内部（那等于拿实现验实现），而是**读元素上的文字**
 * —— 文档是 `第 N 段。`，所以从 DOM 里认得出它是第几块。顺序错、块串位这类静默
 * 故障因此可断言，而且验的是"用户看到的顺序"。
 *
 * ## 矩形要手工注入，而且默认全 0
 *
 * 替身没有布局引擎。默认 `getBoundingClientRect()` 全 0 ⇒ **不发生回填** ⇒
 * 挂载与窗口逻辑可以单独验（不让测量掺进来）。要验测量时再按需要注入矩形 ——
 * 注意 `top` 必须按真实布局给（相邻块要接得上），因为**块占的高度是相邻两块
 * `top` 之差**，不是元素自己的 `height`（后者不含外边距）。
 */

import { ensureMath } from '../reading/math.ts';
await ensureMath();

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  anchorScrollTop,
  ARIA_SORT_ATTR,
  CODE_FOLD_ATTR,
  CODE_TOGGLE_ATTR,
  element,
  FOLD_COLLAPSED,
  FOLD_EXPANDED,
  FOLD_THRESHOLD,
  MATH_STATE_ATTR,
  MATH_STATE_RENDERED,
  readAnchor,
  renderDocument,
  SORT_ASCENDING,
  spacerHeights,
  TABLE_CHART_ATTR,
  TABLE_MENU_TOGGLE_ATTR,
  TABLE_SORT_ATTR,
  text,
  type BlockRange,
  type RenderNode,
  type ViewportWindow,
} from '@markdownbuddy/md-render';
import {
  createFakeDom,
  fakeElement,
  type FakeDom,
  type FakeElement,
  type FakeNode,
} from '@markdownbuddy/md-render/fake-dom';

import { BLOCKS } from './blocks.ts';
import { type ProximityWatcher } from './proximity.ts';
import {
  mountVirtualDocument,
  SKELETON_ATTR,
  SPACER_ATTR,
  SPACER_BOTTOM,
  SPACER_TOP,
  type VirtualDocument,
} from './virtual.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 替身元素 → 真实元素类型（形式 cast，见 `math.test.ts` 同款）。 */
function asElement(element: FakeElement): Element {
  return element as unknown as Element;
}

interface Harness {
  readonly fake: FakeDom;
  readonly host: FakeElement;
  readonly controller: VirtualDocument;
}

/**
 * 挂一篇文档。
 *
 * `buffer` / `maxLive` 调小是为了让窗口**真的**只覆盖一小段 —— 用默认值
 * （60 / 320）时几十块的样例会整个进窗口，虚拟化根本没发生，而所有断言照样绿。
 */
function mount(markdown: string, options = { buffer: 1, maxLive: 8 }): Harness {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes, blockRanges } = renderDocument(markdown, {});
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, options, { blockRanges });
  return { fake, host, controller };
}

/** `count` 个段落，内容各不同 —— 从文字就能认出是第几块。 */
function paragraphs(count: number): string {
  return Array.from({ length: count }, (_, index) => `第 ${index} 段。`).join('\n\n');
}

/** 窗口覆盖的下标。 */
function rangeOf(window: ViewportWindow): number[] {
  const out: number[] = [];
  for (let index = window.start; index < window.end; index += 1) {
    out.push(index);
  }
  return out;
}

/** 集合差 `a \ b`（保持升序）。 */
function without(a: readonly number[], b: readonly number[]): number[] {
  const excluded = new Set(b);
  return a.filter((value) => !excluded.has(value));
}

function spacerOf(host: FakeElement, which: string): FakeElement {
  const found = host.children.find(
    (child) => child.kind === 'element' && child.attrs[SPACER_ATTR] === which,
  );
  assert.ok(found?.kind === 'element', `前置自检：找不到 ${which} 占位块`);
  return found;
}

/** 当前挂着的块元素（去掉两个 spacer），按 DOM 顺序。 */
function liveBlocks(host: FakeElement): FakeElement[] {
  return host.children.filter(
    (child): child is FakeElement =>
      child.kind === 'element' && child.attrs[SPACER_ATTR] === undefined,
  );
}

/** 子树里的"生成图表"按钮（T10d）；没建出来则 `null`。走 `childNodes`（含文本）。 */
function chartButtonIn(root: FakeElement): FakeElement | null {
  const walk = (node: FakeNode): FakeElement | null => {
    if (node.kind !== 'element') {
      return null;
    }
    if (node.attrs[TABLE_CHART_ATTR] !== undefined) {
      return node;
    }
    for (const child of node.childNodes) {
      const found = walk(child);
      if (found !== null) {
        return found;
      }
    }
    return null;
  };
  return walk(root);
}

/** 从元素的文字里认出它是第几块 —— 独立于生产代码的观测。 */
function blockIndexOf(element: FakeElement): number {
  const text = element.children[0];
  assert.ok(
    text?.kind === 'text',
    `前置自检：块元素的第一子节点应当是文本，实得 ${text?.kind ?? '空'}`,
  );
  const matched = /^第 (\d+) 段。$/.exec(text.text);
  assert.ok(matched !== null, `前置自检：认不出块，文字是 ${JSON.stringify(text.text)}`);
  return Number(matched[1]);
}

/** DOM 里挂着的块下标，按顺序。 */
function mountedIndexes(host: FakeElement): number[] {
  return liveBlocks(host).map(blockIndexOf);
}

/** 读 spacer 的高度（px）。 */
function spacerPx(host: FakeElement, which: string): number {
  const raw = spacerOf(host, which).style.height;
  const value = Number.parseFloat(raw);
  assert.ok(Number.isFinite(value), `占位高不是数字：${JSON.stringify(raw)}`);
  return value;
}

/** log 里有多少条"摘掉节点"的记录。 */
function removeCount(fake: FakeDom): number {
  return fake.log.filter((line) => line.startsWith('remove ')).length;
}

/** log 里有多少条插入记录。 */
function insertCount(fake: FakeDom): number {
  return fake.log.filter((line) => line.startsWith('insertBefore ')).length;
}

/** log 里有多少条写 `style.height` 的记录。 */
function styleWrites(fake: FakeDom): number {
  return fake.log.filter((line) => line.startsWith('style.height ←')).length;
}

// ---------------------------------------------------------------------------
// 首次挂载
// ---------------------------------------------------------------------------

test('首次 sync：只挂窗口那几块，且顺序与下标一致', () => {
  const { host, controller } = mount(paragraphs(50));
  const result = controller.sync(0, 300);
  const expected = rangeOf(result.window);

  // 前置自检：这个样例必须**真的**触发虚拟化（窗口远小于文档）。
  assert.ok(expected.length < 50, `前置自检：窗口覆盖了 ${expected.length} / 50 块，虚拟化没发生`);

  assert.deepEqual(mountedIndexes(host), expected, '挂着的必须是窗口那一段，且顺序正确');
  assert.equal(host.children.length, expected.length + 2, '子节点 = 块 + 两个占位');
});

test('首次 sync：`added` 就是整个窗口，`removed` 为空', () => {
  const { controller } = mount(paragraphs(50));
  const result = controller.sync(0, 300);

  assert.deepEqual(result.added, rangeOf(result.window));
  assert.deepEqual(result.removed, []);
});

test('占位高是纯数据层算出来的那三个数（如实执行）', () => {
  const { host, controller } = mount(paragraphs(50));
  controller.sync(0, 300);
  // 再滚一段，让上下占位都不为 0（首屏的上占位恒为 0，验不出"写对了"）。
  const result = controller.sync(1200, 300);

  const expected = spacerHeights(controller.model, result.window.start, result.window.end);
  // 前置自检：这一格两个占位都该大于 0 —— 否则"写对了"可能只是"都写了 0"。
  assert.ok(expected.top > 0 && expected.bottom > 0, `前置自检：占位应当都大于 0，实得 ${JSON.stringify(expected)}`);

  assert.equal(spacerPx(host, SPACER_TOP), expected.top);
  assert.equal(spacerPx(host, SPACER_BOTTOM), expected.bottom);
});

test('文档第一屏：上占位是 0，下占位吃满', () => {
  const { host, controller } = mount(paragraphs(50));
  const result = controller.sync(0, 300);

  assert.equal(result.window.start, 0, '前置自检：滚到顶时窗口应当从第 0 块开始');
  assert.equal(spacerPx(host, SPACER_TOP), 0);
  assert.ok(spacerPx(host, SPACER_BOTTOM) > 0);
  assert.equal(spacerOf(host, SPACER_TOP).attrs['data-start'], '');
  controller.sync(1200, 300);
  assert.equal(spacerOf(host, SPACER_TOP).attrs['data-start'], undefined);
  controller.sync(0, 300);
  assert.equal(spacerOf(host, SPACER_TOP).attrs['data-start'], '');
});

test('空文档：什么都不挂，两个占位都是 0', () => {
  const { host, controller } = mount('');
  const result = controller.sync(0, 300);

  assert.equal(controller.count, 0);
  assert.deepEqual(mountedIndexes(host), []);
  assert.equal(spacerPx(host, SPACER_TOP), 0);
  assert.equal(spacerPx(host, SPACER_BOTTOM), 0);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
});

// ---------------------------------------------------------------------------
// 最小性：滚动只动两端，保留的块**不许重建**
// ---------------------------------------------------------------------------

test('滚动之后：拆的恰好是旧窗口减新窗口，挂的恰好是新窗口减旧窗口', () => {
  // 两个方向都滚一遍。这条同时验了"挂的内容对"与"改动最小" ——
  // 全拆全挂的实现会让 `removed` 多出一堆本该保留的块。
  const { controller } = mount(paragraphs(60));
  const first = controller.sync(0, 300);
  let previous = first;

  for (const scrollTop of [400, 1500, 700, 30]) {
    const next = controller.sync(scrollTop, 300);
    const oldRange = rangeOf(previous.window);
    const newRange = rangeOf(next.window);

    assert.deepEqual(
      next.removed,
      without(oldRange, newRange),
      `scrollTop=${scrollTop} 时拆掉的集合不对`,
    );
    assert.deepEqual(
      next.added,
      without(newRange, oldRange),
      `scrollTop=${scrollTop} 时新挂的集合不对`,
    );
    previous = next;
  }
});

test('滚动之后：保留块是**同一个元素对象** —— 不许拆了重建', () => {
  // 这条是整个模块最值钱的判据。全拆全挂的实现能通过上面那条集合断言
  // （拆挂的集合一模一样），但它把 DOM 状态全丢了：图片重新解码、灯箱监听重接、
  // 横向滚动归零、焦点丢失 —— 而且每帧重建整窗口的元素，虚拟化白做。
  const { host, controller } = mount(paragraphs(60));
  const first = controller.sync(0, 300);

  const kept = new Map<number, FakeElement>();
  for (const element of liveBlocks(host)) {
    kept.set(blockIndexOf(element), element);
  }

  // 只滚一小段：窗口两端各多挂 `buffer` 块，滚得太远重叠区会缩到一两块 ——
  // 那样这条断言就是在"几乎没有重叠"上验，抓不到"整窗口重建"。
  controller.sync(100, 300);

  const after = new Map<number, FakeElement>();
  for (const element of liveBlocks(host)) {
    after.set(blockIndexOf(element), element);
  }

  let overlap = 0;
  for (const [index, element] of kept) {
    if (!after.has(index)) {
      continue;
    }
    overlap += 1;
    assert.equal(
      after.get(index),
      element,
      `块 ${index} 被拆了重建 —— 它的 DOM 状态（解码 / 监听 / 滚动位置）全丢了`,
    );
  }
  // 前置自检：重叠区必须非空，否则这条断言空转。
  assert.ok(overlap > 1, `前置自检：应当有多块留在窗口里，实得 ${overlap}`);
  assert.ok(
    overlap < rangeOf(first.window).length,
    '前置自检：窗口应当真的移动过（否则"保留"是必然的）',
  );
});

test('DOM 顺序始终是连续升序（内容不许错位）', () => {
  const { host, controller } = mount(paragraphs(60));
  controller.sync(0, 300);

  for (const scrollTop of [200, 500, 900, 1400, 1800]) {
    controller.sync(scrollTop, 300);
    const mounted = mountedIndexes(host);
    assert.ok(mounted.length > 0, `scrollTop=${scrollTop} 时窗口不该为空`);
    for (let i = 1; i < mounted.length; i += 1) {
      assert.equal(
        mounted[i],
        mounted[i - 1]! + 1,
        `scrollTop=${scrollTop} 时 DOM 顺序断了：${mounted.join(',')}`,
      );
    }
  }
});

test('同一位置连调两次：第二次一个 DOM 动作都不做', () => {
  const { fake, host, controller } = mount(paragraphs(60));
  controller.sync(400, 300);

  const before = removeCount(fake) + insertCount(fake);
  const second = controller.sync(400, 300);

  assert.deepEqual(second.added, []);
  assert.deepEqual(second.removed, []);
  assert.equal(removeCount(fake) + insertCount(fake), before, '第二次不该碰任何元素');
  assert.equal(second.scrolledTo, null);
  assert.deepEqual(mountedIndexes(host), mountedIndexes(host));
});

// ---------------------------------------------------------------------------
// 测量与补偿
// ---------------------------------------------------------------------------

test('矩形量不到（全 0）时不回填，也不要求写滚动位置', () => {
  // 替身默认给全 0 矩形，正对应真机上"元素还没布局"那一瞬间。
  const { controller } = mount(paragraphs(20));
  const result = controller.sync(0, 3000);

  assert.equal(controller.model.measuredCount(), 0, '量到 0 就不该回填（0 会把整块算没）');
  assert.equal(result.scrolledTo, null, '没有补偿时不许让调用方去写 scrollTop');
});

test('回填取的是**相邻两块 top 之差**，不是元素自己的高', () => {
  // `getBoundingClientRect().height` 是 border-box，不含外边距。段距（21px）、
  // 标题的上下留白都在外边距里 —— 拿 height 当块高会让每块都少一截，
  // 500 块的文档能少几千像素，滚动条长度直接失真。
  const { fake, host, controller } = mount(paragraphs(3), { buffer: 0, maxLive: 32 });
  controller.sync(0, 5000);
  const blocks = liveBlocks(host);
  assert.equal(blocks.length, 3, '前置自检：视口够高，三块都该在窗口里');

  // 手工"布局"：块间距 100，而每块自己的盒子只有 40。
  blocks.forEach((element, index) => {
    fake.setRect(element, { top: index * 100, height: 40 });
  });

  controller.sync(0, 5000);

  assert.equal(controller.model.measuredCount(), 3);
  assert.equal(controller.model.height(0), 100, '第 0 块占 100（含与下一块之间的空隙）');
  assert.equal(controller.model.height(1), 100);
  assert.equal(controller.model.height(2), 40, '窗口最后一块没有下一块可比，退回自身高度');
});

test('量到 0 / 负数不回填，保住估算值', () => {
  // 元素还没布局（刚插入、`display: none`）时矩形是全 0。把 0 回填进去，模型会
  // 认为这一块不占地方，补偿量随之变成一个巨大的负数 —— 内容直接跳走。
  const { fake, host, controller } = mount(paragraphs(3), { buffer: 0, maxLive: 32 });
  controller.sync(0, 5000);

  const blocks = liveBlocks(host);
  fake.setRect(blocks[0]!, { top: 0, height: 0 });
  fake.setRect(blocks[1]!, { top: 0, height: 0 });
  fake.setRect(blocks[2]!, { top: 0, height: 0 });
  controller.sync(0, 5000);

  assert.equal(controller.model.measuredCount(), 0, '量到 0 一律不回填');
  assert.equal(
    controller.model.height(0),
    controller.model.estimate(0),
    '没回填就该还是估算值',
  );
});

test('补偿：块在锚点上方变高 → 返回要写回的滚动位置', () => {
  // 0 号块整块在滚动锚点（500）上方，它变高 ⇒ 下面的一切被推下去 ⇒ 滚动位置必须
  // 补回来，否则用户正在读的那一段会突然往下滑走。
  // 文档要够长、缓冲要够大：锚点必须落在**窗口中部**，窗口里才有"整块位于锚点上方"
  // 的块 —— 只有那种块才该补偿（锚点所在的那一块长高时顶边不动，补了反而是凭空跳动）。
  const { fake, host, controller } = mount(paragraphs(40), { buffer: 5, maxLive: 32 });
  controller.sync(500, 300);

  const blocks = liveBlocks(host);
  assert.ok(blocks.length >= 2, '前置自检：至少要挂两块');
  assert.equal(blocks[0]!.kind, 'element', '前置自检');

  // 0 号块"变高了"：它自己的盒子变高，下一块被顶下去。
  const oldHeight = controller.model.estimate(0);
  fake.setRect(blocks[0]!, { top: 0, height: oldHeight + 150 });
  fake.setRect(blocks[1]!, { top: oldHeight + 150, height: 40 });

  // 视口高度与第一次**保持一致**：换一个视口会让窗口重新划分（`maxLive` 还会削上方），
  // 于是注入的那个块可能落到窗口之外，而"窗口外的块不被测量"是另一条正确行为 ——
  // 这条用例会以"没补偿"的面目失败，看起来像补偿坏了。
  const result = controller.sync(500, 300);

  assert.ok(
    result.scrolledTo !== null,
    '第 0 块整块在锚点上方变高，就该补偿 —— 返回 null 意味着用户正在读的那段会往下滑',
  );
  assert.ok(
    result.scrolledTo > 500,
    `补偿之后位置应当变大，实得 ${String(result.scrolledTo)}`,
  );
});

test('块级公式：虚拟化的挂载路径上真的有人调了 `registry.mount()`', () => {
  // 漏了这一步的症状是"行内公式都渲染了、块级公式全还是 `$$…$$` 源码"，不报错。
  // 虚拟化改的正是挂载路径，所以这条必须跟着走一遍。
  const { host, controller } = mount('$$\nf(x) = x^2\n$$\n');
  controller.sync(0, 3000);

  const blocks = liveBlocks(host);
  assert.equal(blocks.length, 1, '前置自检：样例应当只有一个块');
  assert.equal(blocks[0]!.attrs['data-block'], 'math', '前置自检：它应当是公式块');
  assert.match(
    blocks[0]!.innerHTML ?? '',
    /katex|mjx-container/,
    '块级公式必须被渲染成产物（仍是源码 = 没人调 mount）',
  );
});

// ---------------------------------------------------------------------------
// 表格"生成图表"的接线（T10d）：区间与落盘通路真的穿过了虚拟化
// ---------------------------------------------------------------------------

const CHART_TABLE = ['| 名 | 数 |', '| --- | --- |', '| 甲 | 1 |', '| 乙 | 20 |'].join('\n');

test('⚠️ 阅读态全链路：blockRanges + onInsertChart 穿过虚拟化 → 按钮点击交回围栏与区间', () => {
  // 走 DocumentBody 那条真路（`mountVirtualDocument` 的第 5 参），而不是直接调
  // `registry.mount`。`virtual.ts` 忘了把 `blockRanges` 穿进 `splitBlocks`、或忘了把
  // `onInsertChart` 放进 mount extras，`blocks.test.ts` 都看不见（它绕过虚拟化）。
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes, blockRanges } = renderDocument(CHART_TABLE, {});
  const seen: { readonly fence: string; readonly range: BlockRange }[] = [];
  const controller = mountVirtualDocument(
    asElement(host),
    nodes,
    fake.document,
    { buffer: 1, maxLive: 8 },
    {
      blockRanges,
      onInsertChart: (fence, range) => {
        seen.push({ fence, range });
      },
    },
  );
  controller.sync(0, 3000);

  const blocks = liveBlocks(host);
  assert.equal(blocks.length, 1, '前置自检：样例只有一张表');
  const button = chartButtonIn(blocks[0]!);
  assert.ok(button !== null, '穿了区间与通路，阅读态就该建出那颗按钮');
  assert.equal(seen.length, 0, '前置自检：挂载本身不落盘');

  fake.click(button);
  assert.equal(seen.length, 1, '点一下落一次盘');
  const first = seen[0];
  assert.ok(first !== undefined);
  assert.deepEqual(first.range, blockRanges[0], '交回的区间就是 renderDocument 给那一块的');
  assert.ok(first.fence.startsWith('```echarts\n'), '交回的是 echarts 围栏');
});

test('阅读态没穿 blockRanges → 即便给了通路也不建按钮（range=null 的合法降级）', () => {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(CHART_TABLE, {});
  let called = 0;
  const controller = mountVirtualDocument(
    asElement(host),
    nodes,
    fake.document,
    { buffer: 1, maxLive: 8 },
    {
      onInsertChart: () => {
        called += 1;
      },
    },
  );
  controller.sync(0, 3000);

  const blocks = liveBlocks(host);
  assert.equal(blocks.length, 1, '前置自检：样例只有一张表');
  assert.equal(chartButtonIn(blocks[0]!), null, '没有区间 ⇒ 拿不到插入点 ⇒ 不建死按钮');
  assert.equal(called, 0);
});

test('非有限的滚动位置 / 视口高不抛，且占位高始终有限非负', () => {
  const { host, controller } = mount(paragraphs(30));

  for (const [scrollTop, height] of [
    [Number.NaN, 300],
    [0, Number.NaN],
    [Number.POSITIVE_INFINITY, 300],
    [-50, -10],
  ] as const) {
    controller.sync(scrollTop, height);
    for (const which of [SPACER_TOP, SPACER_BOTTOM]) {
      const value = spacerPx(host, which);
      assert.ok(
        Number.isFinite(value) && value >= 0,
        `scrollTop=${scrollTop} height=${height} 时 ${which} 占位是 ${value}`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 回填之后重算窗口
// ---------------------------------------------------------------------------

test('回填让视口对应的块变少时，窗口跟着收窄并补拆', () => {
  // 估算与实测差好几倍是常态（一行 CJK 与一行拉丁字母差两倍宽）。回填之后
  // "视口落在哪几块"会变，所以模型更新完必须**重算一次窗口** —— 少了这一步，
  // 屏幕上会留着已经不在视口里的块，而视口真正该显示的那块没挂上：
  // 症状是一块**空白**。
  const { fake, host, controller } = mount(paragraphs(3), { buffer: 0, maxLive: 32 });
  const first = controller.sync(0, 100);

  // 前置自检：估算之下视口覆盖了不止一块（否则"收窄"无从谈起）。
  assert.ok(
    first.window.end - first.window.start > 1,
    `前置自检：估算下窗口应当不止一块，实得 ${JSON.stringify(first.window)}`,
  );

  const blocks = liveBlocks(host);
  // 每块实测 500px（盒子 480 + 20 空隙）—— 视口只有 100px 高，一块就盖满了。
  blocks.forEach((element, index) => {
    fake.setRect(element, { top: index * 500, height: 480 });
  });

  const settled = controller.sync(0, 100);

  assert.ok(
    settled.window.end - settled.window.start < first.window.end - first.window.start,
    `回填之后窗口应当收窄：${JSON.stringify(first.window)} → ${JSON.stringify(settled.window)}`,
  );
  assert.ok(settled.removed.length > 0, '收窄意味着要把用不上的块补拆掉');
  assert.deepEqual(
    mountedIndexes(host),
    rangeOf(settled.window),
    '屏幕上挂着的必须正好是新窗口',
  );
});

// ---------------------------------------------------------------------------
// 重排
// ---------------------------------------------------------------------------

test('reflow：整篇重排之后滚动位置按锚点摆回去（不跳）', () => {
  const { controller } = mount(paragraphs(40));
  controller.sync(1200, 300);

  // 新估算值是原来的一倍多：锚点块与块内偏移不变 ⇒ 摆回去的位置应当明显变大。
  const estimates = Array.from({ length: 40 }, () => 200);
  const result = controller.reflow(1200, 300, estimates);

  assert.ok(
    result.scrolledTo !== null && result.scrolledTo > 1200,
    `重排后应当把锚点摆回去（要写回位置），实得 ${String(result.scrolledTo)}`,
  );
  assert.equal(
    controller.model.measuredCount(),
    0,
    'reflow 之后实测值应当全部作废（换了一组估算，旧的没有意义）',
  );
});

test('refit：按新尺寸重新测量，保留仍在视口内的交互节点', () => {
  const { fake, host, controller } = mount(paragraphs(3), { buffer: 0, maxLive: 32 });
  controller.sync(0, 5000);

  const blocks = liveBlocks(host);
  assert.equal(blocks.length, 3, '前置自检：视口够高，三块都该在窗口里');
  blocks.forEach((element, index) => {
    fake.setRect(element, { top: index * 100, height: 80 });
  });
  controller.sync(0, 5000);
  assert.equal(controller.model.measuredCount(), 3, '前置自检：先要真的量到几块');

  blocks.forEach((element, index) => {
    fake.setRect(element, { top: index * 140, height: 120 });
  });
  const result = controller.refit(0, 5000);
  assert.equal(controller.model.measuredCount(), 3);
  assert.equal(controller.model.height(0), 140, '更新行宽后不能沿用旧的 100px 实测高度');
  assert.equal(controller.model.height(2), 120);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  liveBlocks(host).forEach((element, index) => assert.equal(element, blocks[index]));
  assert.deepEqual(mountedIndexes(host), rangeOf(result.window));
});

// ---------------------------------------------------------------------------
// 卸载与换文档
// ---------------------------------------------------------------------------

test('卸载：destroy 之后正文里一个节点都不剩', () => {
  const { fake, host, controller } = mount(paragraphs(30));
  controller.sync(0, 300);

  const before = removeCount(fake);
  assert.ok(host.children.length > 2, '前置自检：先要有块挂着');

  controller.destroy();

  assert.equal(host.children.length, 0, '占位块也要清掉');
  assert.ok(removeCount(fake) > before, 'destroy 应当把元素逐个摘掉（不是只清空数组）');
});

test('换文档时先把上一份开着的遮罩收掉', () => {
  // 换文档不会卸载 `DocumentBody`（`nodes` 变了而已），而遮罩挂在 `document.body` 上 ——
  // 不收就会留在屏幕上挡着新文档，唯一的出路是按 Esc。
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const body = (fake.document as unknown as { body: FakeElement }).body;

  const images = renderDocument('![图](a.png "标题")\n', {});
  const first = mountVirtualDocument(asElement(host), images.nodes, fake.document, {
    buffer: 0,
    maxLive: 8,
  });
  first.sync(0, 3000);

  const figure = liveBlocks(host)[0];
  assert.ok(figure !== undefined, '前置自检：图片块应当挂上了');
  const image = figure.children[0];
  assert.equal(image?.kind, 'element', '前置自检：figure 里应当有元素');
  if (image?.kind === 'element') {
    fake.click(image);
  }
  assert.ok(body.children.length > 0, '前置自检：点图之后应当出现遮罩');

  const second = renderDocument('第 0 段。\n', {});
  mountVirtualDocument(asElement(host), second.nodes, fake.document, { buffer: 0, maxLive: 8 });

  assert.deepEqual(body.children, [], '换文档必须把上一份的遮罩收掉');
});

// ---------------------------------------------------------------------------
// 锚点定位（窗口外的标题）
// ---------------------------------------------------------------------------

/**
 * 开头一个标题、结尾一个标题，中间垫足够多的段落把结尾那一个推出窗口。
 *
 * 块数固定是 42（`# 头` + 40 段 + `## 尾`），但用例里一律用 `controller.count`
 * 现算，不写死 —— 写死的话，哪天渲染器把标题包成一层，数字悄悄变了也没人发现。
 */
function withTailHeading(): string {
  return `# 头\n\n${paragraphs(40)}\n## 尾\n`;
}

test('anchorTop：窗口外的标题也算得出位置（DOM 里此刻没有它）', () => {
  const { controller } = mount(withTailHeading());
  const result = controller.sync(0, 300);
  const tail = controller.count - 1;

  // 前置自检：这一格必须真的"在窗口外"，否则这条用例什么都没验到。
  assert.ok(result.window.end <= tail, `前置自检：窗口已经盖到第 ${tail} 块了`);

  // 期望值用**朴素前缀和**另算一遍。拿 `model.offsetOf` 当答案等于拿实现验实现 ——
  // 前缀和是 Fenwick 树要维护的那个量，两套算法对上才算数。
  let sum = 0;
  for (let index = 0; index < tail; index += 1) {
    sum += controller.model.height(index);
  }
  assert.ok(sum > 0, '前置自检：前缀和应当大于 0');

  assert.equal(controller.anchorTop('头'), 0, '第一个标题就在内容原点');
  assert.equal(controller.anchorTop('尾'), sum, '窗口外的锚点也要算得出来');
});

test('anchorTop：不存在的锚点返回 null，而不是把索引守卫的异常漏出去', () => {
  // `model.offsetOf` 对越界下标是**抛**（守卫在纯数据层，见 `heights.ts`）。
  // 这里如果先把 `undefined` 递进去再判，症状是"点一个不存在的锚点让渲染器崩了"。
  const { controller } = mount(withTailHeading());

  assert.equal(controller.anchorTop('没有这个标题'), null);

  // 反向断言：真锚点必须给得出数 —— 否则"实现里恒返回 null"也能让上一条变绿。
  assert.notEqual(controller.anchorTop('头'), null);
});

test('anchorTop：只有 `h1`–`h6` 且带 id 的块算锚点', () => {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const nodes = [
    element('p', { id: '带 id 的段落' }, [text('正文')]),
    element('h2', {}, [text('没有 id 的标题')]),
    element('h3', { id: '真锚点' }, [text('真标题')]),
  ];
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, {
    buffer: 0,
    maxLive: 8,
  });

  assert.equal(controller.anchorTop('带 id 的段落'), null, '段落不是标题，不该进锚点表');
  assert.equal(controller.anchorTop('没有 id 的标题'), null, '没有 id 的标题无从定位');
  // 反向：真锚点必须命中，位置是**前两块之和**（第 3 块的下标是 2）。
  assert.equal(
    controller.anchorTop('真锚点'),
    controller.model.height(0) + controller.model.height(1),
  );
});

test('anchorTop 读的是**活的**模型：回填之后位置跟着走', () => {
  const { fake, host, controller } = mount(withTailHeading(), { buffer: 0, maxLive: 32 });
  controller.sync(0, 5000);

  const before = controller.anchorTop('尾');
  assert.ok(before !== null && before > 0, `前置自检：尾锚点应当有正位置，实得 ${String(before)}`);

  // 手工"布局"：每块占 200，比估算高得多。
  liveBlocks(host).forEach((element, index) => {
    fake.setRect(element, { top: index * 200, height: 40 });
  });
  controller.sync(0, 5000);

  const after = controller.anchorTop('尾');
  assert.ok(controller.model.measuredCount() > 0, '前置自检：先要真的量到几块');
  assert.ok(
    after !== null && after > before,
    `回填之后尾锚点必须往下挪（建时快照的话它不会变）：${String(before)} → ${String(after)}`,
  );
});

// ---------------------------------------------------------------------------
// blockTop：按**块号**定位（T9d 第二批的查找跳转）
// ---------------------------------------------------------------------------
//
// `anchorTop` 的入口是锚点 id，而 id 只挂在标题上。查找命中的可以是任何一块，
// 所以要第二条入口。两者要的是同一个量，实现里 `anchorTop` 直接复用 `blockTop`。
//
// 「读的是活的模型」那一格不在这里重写：`anchorTop` 那条用例走的已经是
// `blockTop` 这条路了（见上面那一条），再写一份是同一个机制验两遍。

test('⚠️ blockTop：任意块都给得出位置，且与 anchorTop 对同一个标题块给同一个数', () => {
  const { controller } = mount(withTailHeading());
  const result = controller.sync(0, 300);
  const tail = controller.count - 1;

  assert.ok(result.window.end <= tail, `前置自检：窗口已经盖到第 ${tail} 块了`);

  // 期望值用**朴素前缀和**另算一遍：拿 `model.offsetOf` 当答案等于拿实现验实现。
  let sum = 0;
  for (let index = 0; index < tail; index += 1) {
    sum += controller.model.height(index);
  }
  assert.ok(sum > 0, '前置自检：前缀和应当大于 0');

  // ① 窗口外的块也算得出来（DOM 里此刻没有它）。
  assert.equal(controller.blockTop(tail), sum, '窗口外的块也要算得出来');

  // ② **非标题**的块也算得出来 —— 这正是 `anchorTop` 做不到的那一半。
  assert.equal(controller.blockTop(1), controller.model.height(0), '第 1 块的顶边就是第 0 块的高');

  // ③ 同一个标题块，两条路必须给同一个数。这一条是"两者只有一份算术"的判据：
  //    哪天后人给 `blockTop` 另写一套前缀和，这里会先红。
  assert.equal(controller.anchorTop('头'), controller.blockTop(0));
  assert.equal(controller.anchorTop('尾'), controller.blockTop(tail));
});

test('blockTop：整篇一个标题都没有时照样给得出位置（那一篇里 anchorTop 恒为 null）', () => {
  const { controller } = mount(paragraphs(20));
  controller.sync(0, 300);

  // 前置自检：这一篇里确实没有锚点 —— 否则"给得出位置"这件事可能是锚点那条路
  // 偷偷帮了忙。
  assert.equal(controller.anchorTop('第 3 段。'), null);

  let sum = 0;
  for (let index = 0; index < 5; index += 1) {
    sum += controller.model.height(index);
  }
  assert.ok(sum > 0, '前置自检：前缀和应当大于 0');
  assert.equal(controller.blockTop(5), sum);
});

test('blockTop：越界的块号交回 null，而不是把索引守卫的异常漏出去', () => {
  // 块号来自**外面**（查找结果里那一个），它可能属于上一份文档 —— 所以
  // "越界"是一条真实路径，不是防御性代码。`model.offsetOf` 对越界是**抛**。
  const { controller } = mount(withTailHeading());

  assert.equal(controller.blockTop(-1), null);
  assert.equal(controller.blockTop(controller.count), null, '正好越界一格');
  assert.equal(controller.blockTop(1.5), null, '块号只能是整数');
  assert.equal(controller.blockTop(Number.NaN), null);

  // 反向断言：最后一个合法块号必须给得出数 —— 否则"实现里恒返回 null"
  // 也能让上面几条变绿。
  assert.notEqual(controller.blockTop(controller.count - 1), null);
  assert.notEqual(controller.blockTop(0), null);
});

// ---------------------------------------------------------------------------
// blockElement：按**块号**拿到那一块此刻的 DOM 节点（T9d 第三批的逐字高亮）
// ---------------------------------------------------------------------------
//
// 逐字高亮要往**真实 DOM** 上挂 `Range`，而块号是虚拟化的内部坐标 —— 中间需要
// 一次"块号 → 节点"的翻译。不给这条通道，外面只能拿 `blockTop` 自己猜节点。
//
// 与 `blockTop` 的关键差别：**那条永远给得出数，这条会给不出**。虚拟化只挂窗口
// 附近那几块，所以"目标块此刻不在 DOM 里"是常态而不是异常，交 `null` 就是答案 ——
// 调用方该做的是"这一帧先不画，滚过去再说"，而不是自己造一个节点。

test('⚠️ blockElement：块号交回的是**它自己**那个节点，不是随便一个', () => {
  const { host, controller } = mount(paragraphs(40));
  const result = controller.sync(0, 300);
  const live = liveBlocks(host);

  // 前置自检：窗口只盖住一小段 —— 整篇都挂着时这条用例什么都没验到。
  assert.ok(
    result.window.end < controller.count,
    `前置自检：窗口盖到了第 ${result.window.end} 块（共 ${controller.count} 块）`,
  );
  assert.ok(live.length > 0, '前置自检：总得有块挂着');

  // 用 `entries()` 而不是 `live[offset]`：`noUncheckedIndexedAccess` 下下标访问是
  // `FakeElement | undefined`，而这里要的是"DOM 里第几个"这个**序数**，本来就是
  // 遍历该给的东西。
  for (const [offset, node] of live.entries()) {
    const index = result.window.start + offset;

    // 先做一次**独立观测**：DOM 里第 `offset` 个块，文字说的就是"第 index 段。"。
    // 没有这一步，下面的身份比对只证明"两条路指着同一个节点"，不证明指对了节点 ——
    // 一个恒返回 `liveBlocks(host)[0]` 的实现能让它全绿。
    assert.equal(blockIndexOf(node), index, `DOM 里第 ${offset} 个块的块号不对`);

    assert.equal(controller.blockElement(index), node, `第 ${index} 块交回的节点不对`);
  }
});

test('⚠️ blockElement：窗口外的块交回 null —— 而 blockTop 对同一块给得出数', () => {
  // 这两句合起来才是这条通道的意义：**位置**永远算得出，**节点**不一定拿得到。
  const { controller } = mount(paragraphs(40));
  const result = controller.sync(0, 300);
  const tail = controller.count - 1;

  assert.ok(result.window.end <= tail, `前置自检：窗口已经盖到第 ${tail} 块了`);

  assert.equal(controller.blockElement(tail), null, '窗口外的块此刻没有节点');
  assert.notEqual(controller.blockTop(tail), null, '但它的位置照样算得出来');

  // 反向断言：窗口**内**的块必须拿得到节点 —— 否则"实现里恒返回 null"也能让
  // 上面那句变绿。
  for (let index = result.window.start; index < result.window.end; index += 1) {
    assert.notEqual(controller.blockElement(index), null, `第 ${index} 块应当挂着`);
  }
});

test('blockElement：越界 / 非整数块号交回 null，而不是抛', () => {
  // 与 `blockTop` 逐字同款理由：块号来自**外面**（查找结果里那一个），它可能属于
  // 上一份文档 —— "越界"是一条真实路径，不是防御性代码。
  //
  // 注意这里钉的是**对外契约**，不是"实现里有一道范围守卫"：`elements` 是 `Map`，
  // 越界本来就取不到值，所以实现里那道守卫是等价突变（拿掉也全绿），不该写。
  // 这条用例挡的是另一种改法 —— 有人把这里换成会抛的查表（`model.offsetOf` 那类），
  // 或者把 `?? null` 换成断言。
  const { controller } = mount(paragraphs(40));
  controller.sync(0, 300);

  assert.equal(controller.blockElement(-1), null);
  assert.equal(controller.blockElement(controller.count), null, '正好越界一格');
  assert.equal(controller.blockElement(1.5), null, '块号只能是整数');
  assert.equal(controller.blockElement(Number.NaN), null);

  // 反向断言：合法且挂着的块号必须拿得到节点。
  assert.notEqual(controller.blockElement(0), null);
});

test('⚠️ blockElement：读的是**活的** DOM 表 —— 滚走之后原来那块交回 null', () => {
  // "活的"是这条通道的全部价值：逐字高亮是在**用户看得见的那一刻**画的，而那一刻
  // 窗口在哪只有虚拟化知道。缓存一份"块号 → 节点"的映射，第一次滚动之后就是错的。
  const { controller } = mount(paragraphs(40));
  controller.sync(0, 300);

  const before = controller.blockElement(0);
  assert.notEqual(before, null, '前置自检：一开头第 0 块应当挂着');
  assert.equal(
    blockIndexOf(before as unknown as FakeElement),
    0,
    '前置自检：拿到的应当是第 0 块',
  );

  // 滚到很后面：第 0 块被拆掉。
  const after = controller.sync(100000, 300);
  assert.ok(after.window.start > 0, '前置自检：窗口真的挪走了');

  assert.equal(controller.blockElement(0), null, '拆掉的块不该再交回节点');

  for (let index = after.window.start; index < after.window.end; index += 1) {
    assert.notEqual(controller.blockElement(index), null, `第 ${index} 块应当挂着`);
  }

  // 而且新窗口里拿到的还是**那一块自己**，不是残留下来的旧引用。
  assert.equal(
    blockIndexOf(controller.blockElement(after.window.start) as unknown as FakeElement),
    after.window.start,
  );
});

test('虚拟窗口移动后仅当前挂载的表能取回自己的源码区间', () => {
  const first = '| H |\n|---|\n| first |\n';
  const last = '| H |\n|---|\n| last |\n';
  const markdown = first + '\n' + paragraphs(60) + '\n\n' + last;
  const { controller, host } = mount(markdown);
  controller.sync(0, 180);
  const original = asElement(liveBlocks(host)[0]!);
  assert.equal(controller.sourceRangeOf(original)?.from, 0);
  controller.sync(100000, 180);
  const lastTable = asElement(liveBlocks(host).at(-1)!);
  assert.equal(lastTable.tagName, 'TABLE');
  assert.equal(controller.sourceRangeOf(original), null);
  assert.deepEqual(controller.sourceRangeOf(lastTable), {
    from: markdown.indexOf(last), to: markdown.length,
  });
});

test('blockElement：重块的**骨架**也算挂着 —— 它就在 DOM 里，只是还没填内容', () => {
  // 逐字高亮会查代码块 / 图表这类重块里的字（用户查 `fn main` 是最常见的一种），
  // 而那些块在离视口够远时挂的是骨架。判据必须是"这个下标在 DOM 里有没有节点"，
  // 不能是"它是不是真产物" —— 后者会让重块恒交回 null，而且**看起来像**"窗口外"。
  const { host, controller } = mountHeavy(IMAGE);
  controller.sync(0, WHOLE_DOCUMENT);

  const skeleton = firstBlockOf(host);
  assert.equal(skeleton.attrs[SKELETON_ATTR], 'true', '前置自检：第 0 块应当是骨架');

  assert.equal(controller.blockElement(0), skeleton, '骨架也要交得出来');
});

test('blockElement：`destroy()` 之后一律交回 null（表被清干净了）', () => {
  const { controller } = mount(paragraphs(40));
  controller.sync(0, 300);
  assert.notEqual(controller.blockElement(0), null, '前置自检：destroy 之前挂着');

  controller.destroy();

  assert.equal(controller.blockElement(0), null);
  assert.equal(controller.blockElement(controller.count - 1), null);
});

// ---------------------------------------------------------------------------
// 一帧里的另外两步：按新模型重算窗口、占位写的幂等、重排的返回值
// ---------------------------------------------------------------------------

test('回填改变了布局：同一帧里按**新**模型重算窗口，多出来的块当场拆掉', () => {
  // 这是"一帧四步"的第 4 步。少了它，滚动条长度按估算走、屏幕上的内容按实测摆，
  // 两者对不上 —— 而且不报错，只是滚动条越滚越离谱。
  const { fake, host, controller } = mount(paragraphs(40));
  const first = controller.sync(0, 300);

  // 手工"布局"：每块 400，比估算高得多。于是同一个 300px 视口只装得下一两块，
  // 回填之后窗口必须**收窄**。
  liveBlocks(host).forEach((element, index) => {
    fake.setRect(element, { top: index * 400, height: 400 });
  });

  const result = controller.sync(0, 300);

  assert.ok(controller.model.measuredCount() > 0, '前置自检：先要真的量到几块');
  assert.ok(
    result.window.end < first.window.end,
    `前置自检：回填之后窗口应当收窄（${first.window.end} → ${result.window.end}）`,
  );
  assert.deepEqual(
    mountedIndexes(host),
    rangeOf(result.window),
    '窗口收窄之后多出来的块必须当场拆掉，否则它们一直留在 DOM 里白占内存',
  );
});

test('占位高只在**值真的变了**才写（否则会自造一个观察者循环）', () => {
  // 外层（`DocumentBody`）用 `ResizeObserver` 感知宽度变化，而它观察的正是在
  // 占位块撑起来的正文。无条件重写 `style.height` 会让"内容尺寸动过"每帧都成立 ——
  // 回调里再同步一次，于是滚一下就是无限循环。这条守卫就是那个刹车。
  const { fake, controller } = mount(paragraphs(50));
  controller.sync(0, 300);

  const before = styleWrites(fake);
  assert.ok(before > 0, '前置自检：第一次总得把占位高写上去');

  controller.sync(0, 300);

  assert.equal(styleWrites(fake), before, '同一个窗口再 sync 一次不该再碰 style.height');
});

test('reflow / refit 的返回值里带**锚点的绝对位置**（不能是 `null`）', () => {
  // `sync` 只会报**补偿量**，而重排之后要写的是锚点的绝对位置 —— 两者不是一回事。
  // 少了这一句，调用方拿到 `null` 就什么都不做：屏幕上留着旧尺度下的像素值，
  // 而内容已经按新尺度排好了，于是整篇跳到一个谁也没打算去的地方。
  const { controller } = mount(paragraphs(40), { buffer: 5, maxLive: 32 });
  controller.sync(500, 300);

  // 期望值用导出的两个纯函数另算一遍（它们在 `md-render` 里有自己的用例）。
  const anchor = readAnchor(controller.model, 500);
  const expected = anchorScrollTop(controller.model, anchor);
  assert.ok(expected > 0, `前置自检：锚点应当在文档中部，实得 ${expected}`);

  const estimates = Array.from({ length: controller.count }, (_, index) =>
    controller.model.estimate(index),
  );

  assert.equal(controller.reflow(500, 300, estimates).scrolledTo, expected, 'reflow');
  assert.equal(controller.refit(500, 300).scrolledTo, expected, 'refit');
});

// ---------------------------------------------------------------------------
// 换过标签的块（图片块的 mounter 会把 `<p>` 换成 `<figure>`）
// ---------------------------------------------------------------------------

/**
 * 挂一篇"开头就是图片"的文档。
 *
 * 图片块的 mounter（`image/figure.ts`）会把 `<p>` **换掉**，于是挂在 DOM 里的
 * 元素与"建出来的那个"不是同一个节点 —— 这是本项目唯一会换元素的地方，
 * 也是映射（下标 → 节点）唯一会失真的地方。两条用例都靠它。
 */
function mountWithFigure(): Harness {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(`![图](a.png)\n\n${paragraphs(40)}\n`, {});
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, {
    buffer: 1,
    maxLive: 8,
  });
  return { fake, host, controller };
}

/** 正文里此刻挂着几张图（`<figure>` 或 `<p>` 里的 `<img>` 都不算，只数 figure 标签）。 */
function figureCount(host: FakeElement): number {
  return liveBlocks(host).filter((child) => child.tag === 'figure').length;
}

test('拆块时摘掉的是 DOM 里**真实**那个节点（mounter 换过标签）', () => {
  // 映射里若还存着换之前那个 `<p>`，拆块就成了空操作 —— `<figure>` 永远留在正文里，
  // 而它对应的块早就不在窗口里了。症状是"内容重复 / 内存泄漏"，不报错。
  const { host, controller } = mountWithFigure();
  controller.sync(0, 300);
  assert.equal(figureCount(host), 1, '前置自检：图片块应当挂上并换成了 figure');

  // 滚到文档另一头：图片块出窗口，必须被真的摘掉。
  const result = controller.sync(2000, 300);

  assert.equal(result.removed.includes(0), true, '前置自检：第 0 块（图片）应当在这一帧被拆掉');
  assert.equal(figureCount(host), 0, '换过标签的块也要摘得掉');
});

test('refit 之后不重复：重测换过标签的块时不再插入一份', () => {
  const { host, controller } = mountWithFigure();
  controller.sync(0, 300);

  const result = controller.refit(0, 300);

  assert.equal(result.window.start, 0, '前置自检：重排之后窗口应当还在开头');
  assert.equal(figureCount(host), 1, '重排之后每个块只该有一份');
});

// ---------------------------------------------------------------------------
// 向上滚动（新块要插在**前面**）
// ---------------------------------------------------------------------------

test('向上滚动：新挂的块插在最前面，DOM 顺序仍然是升序', () => {
  // 插块是**从右往左**做的，这决定了向上滚时新块的位置。写成从头往后插，
  // 新块的"右邻"大多还没进 DOM，只能落到末尾 —— 顺序于是错乱。
  //
  // ⚠️ 往回滚的幅度必须**小到留下几块**：跨度一大，新旧窗口就互不相邻，
  // 两端各自升序、整体也升序，插错位置在那格恰好看不出来（实测过：2000 → 600
  // 时窗口从 [40,48) 跳到 [12,20)，旧块全被拆了，两种写法产出同一个 DOM）。
  const { host, controller } = mount(paragraphs(60));
  const down = controller.sync(2000, 300);
  assert.ok(down.window.start > 6, '前置自检：先滚到文档中部去');

  const back = controller.model.offsetOf(down.window.start - 4);
  const result = controller.sync(back, 300);

  const kept = rangeOf(down.window).filter(
    (index) => index >= result.window.start && index < result.window.end,
  );
  assert.ok(result.added.length > 0, '前置自检：往回滚应当挂上一批新块');
  assert.ok(kept.length > 0, '前置自检：必须留下几块 —— 新旧窗口不相邻时这条用例验不出东西');
  assert.ok(
    Math.min(...result.added) < Math.min(...kept),
    '前置自检：新挂的块必须落在保留下来的那些块**前面**',
  );
  assert.deepEqual(mountedIndexes(host), rangeOf(result.window), '往上滚时新块要插在最前面');
});

// ---------------------------------------------------------------------------
// 块**自己**改了高度（用户展开折叠的代码块）
// ---------------------------------------------------------------------------

/** 一个 `lines` 行的围栏代码块（带语言，于是头部条上有个标签）。 */
function codeBlock(lines: number): string {
  const body = Array.from({ length: lines }, (_, index) => `let x${index} = ${index};`).join('\n');
  return `\`\`\`rust\n${body}\n\`\`\``;
}

/**
 * 深度优先找一个带某属性的后代元素。
 *
 * 装具是**嵌套**的：折叠按钮在折叠条那个 `div` 里，复制按钮在头部条那个 `div` 里。
 * 只查直接子节点会找不到（而"找不到"在这里看起来像"折叠没建出来"）。判据用
 * "属性存在"，不用标签名或类名 —— 属性名是 `chrome.ts` 导出的常量。
 */
function findWithAttr(root: FakeElement, attr: string): FakeElement | null {
  for (const child of root.children) {
    if (child.kind !== 'element') {
      continue;
    }
    if (child.attrs[attr] !== undefined) {
      return child;
    }
    const found = findWithAttr(child, attr);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** 窗口里那个折叠按钮。找不到就当场炸 —— 静默返回会让下面的断言全部空转。 */
function foldToggle(host: FakeElement): FakeElement {
  for (const block of liveBlocks(host)) {
    const found = findWithAttr(block, CODE_TOGGLE_ATTR);
    if (found !== null) {
      return found;
    }
  }
  throw new Error('前置自检：窗口里没有折叠按钮（代码块没挂上，或者没超过阈值）');
}

/**
 * 挂一篇"开头就是长代码块"的文档，并把每块的矩形按固定台阶注入。
 *
 * 矩形必须注入：替身默认给全 0，而量到 0 **不回填**（那是"元素还没布局"）——
 * 于是"实测值被作废"这件事在默认夹具下**看不出来**（本来就没实测值）。
 */
function mountWithCode(): Harness {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(
    `${codeBlock(FOLD_THRESHOLD + 5)}\n\n${paragraphs(20)}\n`,
    {},
  );
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, {
    buffer: 0,
    maxLive: 32,
  });

  controller.sync(0, 5000);
  liveBlocks(host).forEach((block, index) => {
    fake.setRect(block, { top: index * 300, height: 280 });
  });
  controller.sync(0, 5000);

  return { fake, host, controller };
}

test('展开折叠的代码块：那一块的实测值作废，并请调用方再驱动一帧', () => {
  // 这条通道**没有别的触发源**：块自己改高度既不产生滚动事件，也不改变容器宽度
  // （`DocumentBody` 的 `ResizeObserver` 盯的是宽度，`MutationObserver` 盯的是字号）。
  // 不通知的后果不是"少一次重排"，而是高度模型里那一块**下面所有块**的坐标全是旧的
  // —— 滚过去露出一片空白，而且**不报错**。
  const { fake, host, controller } = mountWithCode();

  const blocks = liveBlocks(host);
  assert.equal(
    blocks[0]?.attrs[CODE_FOLD_ATTR],
    FOLD_COLLAPSED,
    '前置自检：长代码块的初始态是折叠',
  );
  assert.equal(controller.model.isMeasured(0), true, '前置自检：代码块应当已经量到');
  assert.notEqual(
    controller.model.height(0),
    controller.model.estimate(0),
    '前置自检：注入的矩形要让实测值与估算不同 —— 否则"作废"看不出来',
  );

  const drives: number[] = [];
  const off = controller.onNeedsDrive(() => {
    drives.push(1);
  });
  const toggle = foldToggle(host);
  const measuredBefore = controller.model.measuredCount();

  fake.click(toggle);

  assert.equal(blocks[0]?.attrs[CODE_FOLD_ATTR], FOLD_EXPANDED, '前置自检：点一下该切到展开态');
  assert.equal(drives.length, 1, '折叠状态变了必须请调用方驱动一帧');
  assert.equal(
    controller.model.isMeasured(0),
    false,
    '那一块的实测值必须作废（否则它一直用折叠时的高度摆坐标）',
  );
  assert.equal(
    controller.model.height(0),
    controller.model.estimate(0),
    '作废之后回落到估算，等常规那一帧重新量',
  );
  assert.equal(controller.model.measuredCount(), measuredBefore - 1, '只作废了它自己那一块');

  off();
});

test('退订之后不再被通知', () => {
  // 退订函数是 `onNeedsDrive` 的返回值。不退订不会报错，只会多一次"没人需要"的
  // 驱动 —— 而这正是 `DocumentBody` 卸载时最容易漏的一句。
  const { fake, host, controller } = mountWithCode();
  const drives: number[] = [];

  const off = controller.onNeedsDrive(() => {
    drives.push(1);
  });
  const toggle = foldToggle(host);

  fake.click(toggle);
  assert.equal(drives.length, 1, '前置自检：退订之前应当是收得到的');
  off();

  fake.click(toggle);
  assert.equal(drives.length, 1, '退订之后不该再收到通知');
});

test('destroy 之后不再通知（宿主已经不属于我们了）', () => {
  // 拆干净之后一个迟到的通知会让 `sync` 往**已经被清空的宿主**里重新挂回内容。
  // 监听器由 `destroy()` 兜底清掉（调用方那边也会退订，两个出口都能收）。
  const { fake, host, controller } = mountWithCode();
  const drives: number[] = [];
  controller.onNeedsDrive(() => {
    drives.push(1);
  });

  const toggle = foldToggle(host);
  controller.destroy();

  // 元素已经被摘出文档，但它的监听还在（监听是跟着元素走的）—— 正是"迟到通知"的形态。
  fake.click(toggle);

  assert.equal(drives.length, 0, '驱动监听必须随 destroy 一起清掉');
  assert.equal(liveBlocks(host).length, 0, '前置自检：块都该被拆掉了');
});

// ---------------------------------------------------------------------------
// 块**自己换了内容**（代码块的异步语法高亮落地）
// ---------------------------------------------------------------------------

/** 让挂起的微任务跑完 —— 代码块的高亮是异步的（这里走主线程降级那条路）。 */
async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

test('⚠️ 代码块异步高亮落地：请调用方驱动一帧，但**不作废**实测高度', async () => {
  // 与上面那条（折叠）是**同一类事、不同一件**：两条都要"请调用方驱动一帧"，
  // 但折叠**改了高度**，而高亮只是把同一段字符切成带作用域的片段 ——
  // 字符数 / 行数 / 字体一个都没变（`blocks.ts` 里"高度这件事要分三段看"）。
  //
  // ⚠️ 顺手 `model.forget` 的症状是"某块代码高亮画完的瞬间，视口自己挪了一下"：
  // 作废实测高度之后那一块回落到估算，补偿随之重算，而补偿会去写 `scrollTop`。
  // 所以这一条钉的是"只驱动、不作废"。
  const { controller } = mountWithCode();
  const measuredBefore = controller.model.measuredCount();
  assert.equal(controller.model.isMeasured(0), true, '前置自检：代码块应当已经量到');

  const drives: number[] = [];
  controller.onNeedsDrive(() => {
    drives.push(1);
  });

  // 挂载那一刻就发出去了（`mountWithCode` 里的第一次 `sync`），结果在下一个
  // 宏任务里回来。所以订阅一定要排在这一句**之前** —— 排后面就永远收不到。
  await flush();

  assert.equal(drives.length, 1, '换掉 code 的子树之后必须请调用方驱动一帧');
  assert.equal(
    controller.model.isMeasured(0),
    true,
    '⚠️ 高亮不改高度 —— 实测值不许作废（作废会让视口自己挪一下）',
  );
  assert.equal(controller.model.measuredCount(), measuredBefore, '一块都不许作废');
});

// ---------------------------------------------------------------------------
// 表格的 mounter 在生产挂载路径上真的被调到了（T3c）
// ---------------------------------------------------------------------------

const TABLE_MARKDOWN = ['| n |', '| --- |', '| 3 |', '| 1 |', '| 2 |'].join('\n');

/** 一个节点（含子树）的全部文字。 */
function deepText(node: FakeNode): string {
  if (node.kind === 'text') {
    return node.text;
  }
  return node.children.map(deepText).join('');
}

/** 表体每一行的文字（格子之间用 `|` 连），按**此刻的**文档顺序。 */
function tableRowsText(table: FakeElement): string[] {
  const tbody = table.children.find(
    (child): child is FakeElement => child.kind === 'element' && child.tag === 'tbody',
  );
  if (tbody === undefined) {
    return [];
  }
  return tbody.children
    .filter((child): child is FakeElement => child.kind === 'element' && child.tag === 'tr')
    .map((row) =>
      row.children
        .filter(
          (child): child is FakeElement =>
            child.kind === 'element' && (child.tag === 'td' || child.tag === 'th'),
        )
        .map(deepText)
        .join('|'),
    );
}

/** 窗口里那张表。找不到就当场炸 —— 静默返回会让下面的断言全部空转。 */
function liveTable(host: FakeElement): FakeElement {
  for (const block of liveBlocks(host)) {
    if (block.tag === 'table') {
      return block;
    }
  }
  throw new Error('前置自检：窗口里没有表格块（mounter 没被调到，或者它没进窗口）');
}

/**
 * 挂一篇"开头就是表格"的文档，并把每块的矩形按固定台阶注入。
 *
 * 矩阵必须注入，理由与 `mountWithCode` 逐字相同：替身默认给全 0，而量到 0
 * **不回填**，于是"实测值被作废"这件事在默认夹具下看不出来。
 */
function mountWithTable(): Harness {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(`${TABLE_MARKDOWN}\n\n${paragraphs(20)}\n`, {});
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, {
    buffer: 0,
    maxLive: 32,
  });

  controller.sync(0, 5000);
  liveBlocks(host).forEach((block, index) => {
    fake.setRect(block, { top: index * 300, height: 280 });
  });
  controller.sync(0, 5000);

  return { fake, host, controller };
}

test('表格：表头按钮在生产挂载路径上真的建了出来，点它会重排 DOM 并请调用方再驱动一帧', () => {
  // 这条守的是**接线**，不是判据：`paint.test.ts` / `blocks.test.ts` 已经证明了
  // "按钮建得出、点了会排序"，而这里问的是"生产挂载路径（`virtual.ts` 的
  // `attachBlocks`）有没有真的把 `BLOCKS.mount` 调到那张表上"。
  // 漏了的症状是**静默**的：表还是那张表，只是不能排序、对齐也不生效。
  const { fake, host, controller } = mountWithTable();

  const table = liveTable(host);
  const button = findWithAttr(table, TABLE_SORT_ATTR);
  assert.ok(button !== null, '前置自检：表头里的排序按钮（没被调到就没有）');
  assert.equal(button.attrs[TABLE_SORT_ATTR], '0', '属性值是列号');

  const header = button.parentNode;
  assert.ok(
    header !== null && header.kind === 'element',
    '前置自检：按钮应当挂在表头那个格子（`th`）里',
  );
  assert.equal(
    header.attrs[ARIA_SORT_ATTR],
    'none',
    '建了按钮就该有 aria-sort —— 没排序时是 none（属性缺席 = 这张表没有排序这回事）',
  );

  assert.deepEqual(tableRowsText(table), ['3', '1', '2'], '前置自检：文档顺序');
  assert.equal(controller.model.isMeasured(0), true, '前置自检：这一块已经被量到');
  assert.notEqual(
    controller.model.height(0),
    controller.model.estimate(0),
    '前置自检：注入的矩形要让实测值与估算不同 —— 否则"作废"看不出来',
  );

  const drives: number[] = [];
  const off = controller.onNeedsDrive(() => {
    drives.push(1);
  });

  fake.click(button);

  assert.deepEqual(tableRowsText(table), ['1', '2', '3'], '行序真的变了（不是只换了个箭头）');
  assert.equal(header.attrs[ARIA_SORT_ATTR], SORT_ASCENDING);
  assert.equal(drives.length, 1, '行序变了 → 这一块的高度可能变 → 必须请调用方驱动一帧');
  assert.equal(
    controller.model.isMeasured(0),
    false,
    '实测值必须作废 —— 否则它一直用排序前的高度摆坐标（下面那些块跟着错，不报错）',
  );
  assert.equal(controller.model.height(0), controller.model.estimate(0), '作废之后回落到估算');

  off();
});

// ---------------------------------------------------------------------------
// 视口优先调度（§4.2）：重块等"接近视口"才叫引擎
// ---------------------------------------------------------------------------
//
// 这一组验的是**两层的接缝**：`virtual.ts` 决定"块在不在 DOM 里"，注入的
// `ProximityWatcher` 决定"什么时候初始化"。缝没接好的坏法都是静默的 ——
// 重块永远停在骨架（图不出来）、或者一进窗口就全挂（等于没做视口优先）。

/** 窗口撑到覆盖全文 —— 这些用例验的是调度，不是窗口怎么算。 */
const WHOLE_DOCUMENT = 1e9;

/** 一块图片：`isHeavy` + 有 mounter，且 mounter 把 `<p>` 换成 `<figure>`（最好观测）。 */
const IMAGE = '![甲](甲.png)\n';

/** 一块块级公式：`isHeavy` + 有 mounter，而它的 mounter **原地**画（不换标签）。 */
const FORMULA = '$$\nx^2\n$$\n';

/** 可驱动的接近观察器。 */
interface FakeProximity {
  readonly watcher: ProximityWatcher;
  /** 被观察过的元素，按顺序。 */
  readonly watched: readonly Element[];
  /** 被退订过的元素，按顺序。 */
  readonly unwatched: readonly Element[];
  /** `disconnect()` 被调过几次。 */
  readonly disconnects: number;
  /** 报告"这个元素接近视口了"。没被观察过时**当场失败**（前置自检）。 */
  hit(element: Element): void;
  /**
   * 报告"这个元素接近视口了"，**即使它已经被退订**。
   *
   * 真机上 `IntersectionObserver` 的回调是**排队**的：块被拆掉（`unobserve`）
   * 与一个已经排进队列的回调之间隔着一次任务切换。所以"回调在退订之后才到"
   * 是真实存在的时序，而 `hit()` 复现不出来（它先查登记表）。
   */
  stale(element: Element): void;
}

function fakeProximity(): FakeProximity {
  const handlers = new Map<Element, () => void>();
  /** 曾经登记过的回调，**退订不清**（用来复现迟到的回调，见 `stale`）。 */
  const everSeen = new Map<Element, () => void>();
  const watched: Element[] = [];
  const unwatched: Element[] = [];
  let disconnects = 0;

  const watcher: ProximityWatcher = {
    watch(element, onNear) {
      watched.push(element);
      handlers.set(element, onNear);
      everSeen.set(element, onNear);
    },
    unwatch(element) {
      unwatched.push(element);
      handlers.delete(element);
    },
    disconnect() {
      disconnects += 1;
      handlers.clear();
    },
  };

  return {
    watcher,
    watched,
    unwatched,
    get disconnects(): number {
      return disconnects;
    },
    hit(element) {
      const onNear = handlers.get(element);
      assert.notEqual(onNear, undefined, '前置自检：这个元素没被观察过');
      handlers.delete(element);
      (onNear as () => void)();
    },
    stale(element) {
      const onNear = everSeen.get(element);
      assert.notEqual(onNear, undefined, '前置自检：这个元素从没被观察过');
      (onNear as () => void)();
    },
  };
}

/** 挂一篇文档，并注入一个可驱动的观察器。 */
function mountHeavy(
  markdown: string,
  options = { buffer: 1, maxLive: 8 },
): Harness & { readonly proximity: FakeProximity } {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const { nodes } = renderDocument(markdown, {});
  const proximity = fakeProximity();
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, options, {
    proximity: proximity.watcher,
  });
  return { fake, host, controller, proximity };
}

/** 挂一篇**手搓的**渲染树（`renderDocument` 产不出 `div[data-block="chart"]` 那种块）。 */
function mountNodes(
  nodes: readonly RenderNode[],
  options = { buffer: 1, maxLive: 8 },
): Harness & { readonly proximity: FakeProximity } {
  const fake = createFakeDom();
  const host = fakeElement(fake, 'article');
  const proximity = fakeProximity();
  const controller = mountVirtualDocument(asElement(host), nodes, fake.document, options, {
    proximity: proximity.watcher,
  });
  return { fake, host, controller, proximity };
}

/** 第一块渲染节点（`renderDocument` 一定产出至少一块时用）。 */
function firstNode(markdown: string): RenderNode {
  const { nodes } = renderDocument(markdown, {});
  const first = nodes[0];
  assert.notEqual(first, undefined, `前置自检：${markdown} 应当产出一个块`);
  return first as RenderNode;
}

/** 第一块挂上去的那个元素（去掉占位之后）。 */
function firstBlockOf(host: FakeElement): FakeElement {
  const first = liveBlocks(host)[0];
  assert.notEqual(first, undefined, '前置自检：第一块应当挂上了');
  return first as FakeElement;
}

test('夹具自检：图片块与公式块都是"有 mounter 的重块"', () => {
  // 少任何一个条件这一组用例都会**因为错误的原因**通过：没有 mounter 就不会
  // 推迟（`mount === undefined` 那条提前返回），不重就不会被观察。
  for (const markdown of [IMAGE, FORMULA]) {
    const block = { id: 'b0', index: 0, node: firstNode(markdown), range: null };
    assert.notEqual(BLOCKS.resolve(block).mount, undefined, `${markdown} 应当有 mounter`);
    assert.equal(BLOCKS.isHeavy(block), true, `${markdown} 应当是重块`);
  }
});

test('不注入观察器时：重块进窗口就**立刻挂**（降级路径）', () => {
  // 裸 Node 里没有 `IntersectionObserver`，老 WebView 也可能没有 —— 那时"立刻挂"
  // 是唯一能用的行为。这一条是它的**反向断言**：没有它，一个"永远只打骨架"的
  // 实现会通过上面所有用例（骨架也确实挂上了），而图永远不出来。
  const { host, controller } = mount(IMAGE);
  controller.sync(0, WHOLE_DOCUMENT);

  assert.equal(firstBlockOf(host).tag, 'figure', '没注入观察器时应当立刻挂');
});

test('注入观察器时：重块进窗口**只建骨架**，并登记进观察器', () => {
  const { host, controller, proximity } = mountHeavy(IMAGE);
  controller.sync(0, WHOLE_DOCUMENT);

  const skeleton = firstBlockOf(host);
  assert.equal(skeleton.tag, 'p', '重块不该在进窗口时就变成 figure —— 视口优先没生效');
  assert.equal(skeleton.attrs[SKELETON_ATTR], 'true', '骨架标记没打上（CSS 就没有钩子）');
  assert.equal(proximity.watched.length, 1, '没登记进观察器 —— 它永远不会被挂载');
  assert.equal(proximity.watched[0], asElement(skeleton));
});

test('命中之后才真的挂上（`<p>` → `<figure>`）', () => {
  const { host, controller, proximity } = mountHeavy(IMAGE);
  controller.sync(0, WHOLE_DOCUMENT);
  const skeleton = firstBlockOf(host);

  proximity.hit(asElement(skeleton));

  assert.equal(firstBlockOf(host).tag, 'figure', '命中之后没挂上 —— 图永远停在骨架上');
});

test('骨架标记在挂上之后**摘掉**（公式块原地渲染，标记留着会被一直当骨架画）', () => {
  // 为什么用公式块而不是图片块：图片块的 mounter 把 `<p>` 换成 `<figure>`，
  // 标记跟着那个 `<p>` 一起消失 —— "摘标记"这件事在它身上**看不出来**。
  // 公式块的 mounter 是原地画的（`paintMath` 改的是同一个 `div`），
  // 标记不摘的话，一个已经渲染好的公式会一直被 CSS 当骨架画（比如调暗）。
  const { host, controller, proximity } = mountHeavy(FORMULA);
  controller.sync(0, WHOLE_DOCUMENT);
  const skeleton = firstBlockOf(host);
  assert.equal(skeleton.attrs[SKELETON_ATTR], 'true', '前置自检：应当是骨架');

  proximity.hit(asElement(skeleton));

  const mounted = firstBlockOf(host);
  assert.equal(mounted, skeleton, '前置自检：公式块的 mounter 应当原地画（不换标签）');
  assert.equal(mounted.attrs[SKELETON_ATTR], undefined, '标记没摘');
  assert.equal(
    mounted.attrs[MATH_STATE_ATTR],
    MATH_STATE_RENDERED,
    '前置自检：公式应当渲染成功（否则"摘了标记"这件事本身没意义）',
  );
});

test('骨架**占住估算高度**（不占的话它会按源码的身高被回填进模型）', () => {
  // 这一条守的是"滚动时跳"：`measureWindow` 会把骨架当普通块实测回填，
  // 而它自然的高度远小于渲染之后。模型按 86px 记、真产物挂上来是 360px ——
  // 回填在前、挂载在后，那一段里滚动条长度与后面所有块的坐标都是错的。
  const { host, controller } = mountHeavy(FORMULA);
  controller.sync(0, WHOLE_DOCUMENT);

  const skeleton = firstBlockOf(host);
  const expected = `${BLOCKS.estimateHeight({ id: 'b0', index: 0, node: firstNode(FORMULA), range: null })}px`;
  assert.equal(skeleton.style.minHeight, expected, '骨架必须按估算高度占位');
});

test('挂上之后**摘掉**占位高（留着会让矮于估算的图下面多一段白）', () => {
  const { host, controller, proximity } = mountHeavy(FORMULA);
  controller.sync(0, WHOLE_DOCUMENT);
  const skeleton = firstBlockOf(host);
  assert.notEqual(skeleton.style.minHeight, '', '前置自检：骨架应当有占位高');

  proximity.hit(asElement(skeleton));

  assert.equal(firstBlockOf(host).style.minHeight, '', '占位高没摘 —— 真产物自己多高就是多高');
});

test('非重块**立刻**就有内容（推迟只针对重块）', () => {
  // 写成"所有块都推迟"的话，段落会一直空着 —— 而它连观察器都不该进。
  const { host, controller, proximity } = mountHeavy(`第 0 段。\n\n${IMAGE}`);
  controller.sync(0, WHOLE_DOCUMENT);

  const [paragraph, image] = liveBlocks(host);
  assert.notEqual(paragraph, undefined, '前置自检：两块都该挂上');
  assert.notEqual(image, undefined, '前置自检：两块都该挂上');
  const para = paragraph as FakeElement;
  const picture = image as FakeElement;

  assert.equal(proximity.watched.length, 1, '只有图片块该被观察');
  assert.equal(proximity.watched[0], asElement(picture), '被观察的应当是图片块（第 1 块）');
  assert.equal(para.attrs[SKELETON_ATTR], undefined, '段落不该带骨架标记');
  assert.equal(picture.attrs[SKELETON_ATTR], 'true', '前置自检：图片块是骨架');
});

test('【T8d】不变量：`isHeavy` 的插件**都**有 mounter（否则下一条用例要重写）', () => {
  // 这一条守的不是代码，是**下一条用例的守护者还在不在**。
  //
  // `virtual.ts` 里那两行判据是"先 `resolve(block).mount === undefined` → continue，
  // 再 `isHeavy` → 骨架"。T8c 时有一条专门用例守着它：`chart` 当时是 `isHeavy`
  // 却**没有生产者**（"契约先落、生产者后到"），于是"只筛 `isHeavy`"会让一个
  // **合法文档**上出现"还没有 mounter"这种看起来像 bug 的报错。
  //
  // T8d 摘掉了 `chart` 插件（理由见 `blocks.ts` 的注：它在 T8c 之后没有生产者了），
  // 于是今天**不存在**这种块 —— 那半条判据因此**没有输入**，下一条用例只能守
  // 剩下的一半。这是诚实的现状，不是"已经守住了"。
  //
  // 留着这条不变量是为了：将来谁再加回一个"先落契约、后到生产者"的插件，
  // 它会变红，提醒他"`virtual.ts` 的判据顺序需要一条自己的用例"——
  // 而不是悄悄少一层保护。
  const heavy = BLOCKS.plugins().filter((plugin) => plugin.isHeavy === true);
  assert.ok(
    heavy.length >= 1,
    '前置自检：一个重块插件都没有，这个循环是空操作（等于没测）',
  );

  for (const plugin of heavy) {
    assert.notEqual(
      plugin.mount,
      undefined,
      `插件 ${plugin.name} 是 isHeavy 却没有 mounter —— 请给 virtual.ts 的判据顺序补一条用例`,
    );
  }
});

test('【T8d】没有生产者的块型不推迟、不观察（`chart` 摘掉之后走 fallback）', () => {
  // 判据是"有没有 mounter" **且** "重不重"，两个都要。
  //
  // ⚠️ **这条用例的守护者换人了**：T8c 时它拿 `chart` 当例子（那时 `chart` 是
  // `isHeavy` 却没有生产者），守的是判据的**顺序** —— 只筛 `isHeavy` 会在
  // `registry.mount()` 上抛"还没有 mounter"，一个出现在**合法文档**上的、
  // 看起来像 bug 的配置错误。T8d 摘掉 `chart` 之后，`div[data-block="chart"]`
  // 走的是 `fallback` 插件（既不重也没有 mounter），于是这条用例现在守的是
  // **未知块型**（fallback 路径）不推迟、不观察、不带骨架标记。
  //
  // 那半条判据今天没有输入这件事，由上一条不变量用例守着。
  const chart = element('div', { 'data-block': 'chart' });
  assert.equal(
    BLOCKS.isHeavy({ id: 'b0', index: 0, node: chart, range: null }),
    false,
    '前置自检：T8d 之后 chart 走 fallback，不该再是重块（是的话上面那条不变量该红了）',
  );
  assert.equal(
    BLOCKS.resolve({ id: 'b0', index: 0, node: chart, range: null }).mount,
    undefined,
    '前置自检：chart 今天没有生产者',
  );

  const { host, controller, proximity } = mountNodes([chart, element('p', {}, [text('正文。')])]);
  controller.sync(0, WHOLE_DOCUMENT);

  assert.deepEqual(proximity.watched, [], '没有 mounter 的块也被观察了');
  assert.equal(firstBlockOf(host).attrs[SKELETON_ATTR], undefined, '它不该带骨架标记');
  assert.equal(firstBlockOf(host).tag, 'div');
});

test('块被拆掉时**退订**（观察器不许强引用游离的节点）', () => {
  const { host, controller, proximity } = mountHeavy(`${IMAGE}\n\n${paragraphs(30)}`, {
    buffer: 1,
    maxLive: 8,
  });
  controller.sync(0, 300);
  const skeleton = firstBlockOf(host);
  assert.equal(skeleton.attrs[SKELETON_ATTR], 'true', '前置自检：第 0 块应当是骨架');

  // 滚到很后面：第 0 块被拆掉。
  controller.sync(100000, 300);

  assert.equal(
    proximity.unwatched.includes(asElement(skeleton)),
    true,
    '拆掉的块没退订 —— 观察器会一直强引用它，而且回调会把引擎挂到一个游离节点上',
  );
});

test('`destroy()` 断开观察器', () => {
  const { controller, proximity } = mountHeavy(IMAGE);
  controller.sync(0, WHOLE_DOCUMENT);
  assert.equal(proximity.disconnects, 0, '前置自检：还没 destroy');

  controller.destroy();

  assert.equal(proximity.disconnects, 1, '观察器没断 —— 一只观察器会一直活着');
});

test('有 mounter 但**不重**的块不推迟（判据是两个都要）', () => {
  // 另一半判据的反向断言。上面两条（`chart` 走 fallback ⇒ 不推迟；不变量 ⇒
  // 今天不存在"isHeavy 却没 mounter"的插件）守的是"**有没有 mounter**"，
  // 这条守的是"**重不重**"：
  //
  // 只筛 `mount` 的话，**每个**有 mounter 的块都会推迟 —— 代码块（高亮）与表格
  // （sticky 表头 + 排序）都会先挂一个骨架。症状不是"坏了"，而是"一屏代码要等
  // 滚到眼前才亮"：视口优先变成了"什么都要等"，而 §4.2 点名要延迟的只有
  // Mermaid / KaTeX / 图表那几种重引擎。
  const { host, controller, proximity } = mountHeavy('```js\nconst a = 1;\n```\n');
  controller.sync(0, WHOLE_DOCUMENT);

  const code = firstBlockOf(host);
  assert.notEqual(BLOCKS.resolve({ id: 'b0', index: 0, node: firstNode('```js\nx\n```\n'), range: null }).mount, undefined,
    '前置自检：代码块应当有 mounter（否则这条用例验的是别的东西）');
  assert.equal(proximity.watched.length, 0, '代码块被观察了 —— 推迟的判据放宽成了"有 mounter 就行"');
  assert.equal(code.attrs[SKELETON_ATTR], undefined, '代码块不该是骨架');
});

test('迟到的"接近"回调不许把**别的**元素挂上（块挪走又挪回来）', () => {
  // 真机上 `IntersectionObserver` 的回调是排队的：块被拆掉（`unobserve`）与一个
  // 已经排进队列的回调之间隔着一次任务切换。而"同一个下标"在窗口挪动之后会指向
  // **另一个**节点。
  //
  // 少一句判据的后果不是"多挂一次"：`mountBlock` 里 `deferred.delete(index)` 会
  // 把**新**那个元素的登记也删掉，于是它此后再也不会被挂载 —— 屏幕上永远是一块
  // 骨架，而没有任何报错。
  const filler = '一段填充。\n\n'.repeat(40);
  const { host, controller, proximity } = mountHeavy(`${IMAGE}\n${filler}`, {
    buffer: 1,
    maxLive: 8,
  });

  controller.sync(0, 100);
  const first = liveBlocks(host)[0] as FakeElement;
  assert.equal(first.attrs[SKELETON_ATTR], 'true', '前置自检：图片块应当是骨架');

  // 挪走（图片块离开窗口）再挪回来（同一个下标、**另一个**元素）。
  controller.sync(100000, 100);
  controller.sync(0, 100);
  const second = liveBlocks(host)[0] as FakeElement;
  assert.notEqual(second, first, '前置自检：挪回来之后应当是另一个节点');
  assert.equal(second.attrs[SKELETON_ATTR], 'true', '前置自检：新节点也是骨架');

  // 迟到的回调报的是**旧**元素。
  proximity.stale(asElement(first));
  // 新元素自己的回调照常来 —— 它必须仍然挂得上。
  proximity.hit(asElement(second));

  assert.equal(
    (liveBlocks(host)[0] as FakeElement).tag,
    'figure',
    '迟到的那次把新元素的登记一起删了 —— 这块图再也挂不上',
  );
});

test('expanding and collapsing table actions invalidates the measured height', () => {
  const { fake, host, controller } = mountWithTable();
  const toggle = findWithAttr(liveTable(host), TABLE_MENU_TOGGLE_ATTR);
  assert.ok(toggle);
  let drives = 0;
  controller.onNeedsDrive(() => { drives++; });
  for (const expected of [1, 2]) {
    assert.equal(controller.model.isMeasured(0), true);
    fake.click(toggle);
    assert.equal(controller.model.isMeasured(0), false);
    assert.equal(drives, expected);
    controller.sync(0, 5000);
  }
  controller.destroy();
  fake.click(toggle);
  assert.equal(drives, 2);
});
