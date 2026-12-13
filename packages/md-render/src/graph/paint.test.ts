/**
 * 图块 DOM 边界（第八处）的测试。
 *
 * 守的是三件事：
 *
 * 1. **成功与失败都换标签**，形态分别是 `rendered` / `degraded`，且**都**是 `figure`；
 * 2. **降级时源码字面文本还在**（工作约定 15 的反向断言）—— 只断言
 *    `state === 'degraded'` 是不够的：那证明我们**决定**降级了，不证明源码**画出来了**；
 * 3. **一处 `innerHTML` 都没有**：这条由"替身根本没实现 `DOMParser`"隐式守着 ——
 *    本模块只认注入的 `parseSvg`，想写 `innerHTML` 得先自己造一个解析器。
 *
 * 异步那几条（`destroy` 取消在途渲染）是这一层最容易出静默故障的地方：
 * 虚拟化复用下标，不取消的话结果回来会改到**别的块**的元素上。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Block } from '../block.ts';
import {
  createFakeDom,
  mountAll,
  toRenderTree,
  type FakeDom,
  type FakeElement,
} from '../fake-dom.ts';
import { element, flattenText, text, type ElementNode } from '../node.ts';
import { type GraphTheme } from './cache-key.ts';
import { createGraphResultCache, type GraphResultCache } from './cache.ts';
import {
  createGraphMounter,
  GRAPH_ID_PREFIX,
  GRAPH_NOTE_ATTR,
  GRAPH_OPEN_ATTR,
  GRAPH_OPEN_VIEWER,
  GRAPH_STATE_ATTR,
  GRAPH_STATE_DEGRADED,
  GRAPH_STATE_RENDERED,
  type GraphRenderInput,
  type GraphRenderOutcome,
  type GraphRenderSource,
  type GraphSvgParser,
  type GraphTranslator,
  type GraphViewerEntry,
  type GraphViewerRequest,
} from './paint.ts';
import { readGraphBlock } from './plan.ts';
import { GRAPH_VIEWER_ACTION_ATTR } from './viewer.ts';
import { GRAPH_FALLBACK_VIEWPORT } from './viewport.ts';

const SOURCE = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]\n';
const GOOD_SVG = '<svg viewBox="0 0 10 10"><g class="node"/></svg>';

/** 引擎名写什么就认什么 —— 夹具直接用 `mermaid`。 */
const ENGINE = 'mermaid';

/** 夹具的解析器：只认 `<svg` 开头，其余返回 `null`（模拟"产物解析不出元素"）。 */
const parseSvg: GraphSvgParser = (svg, doc) => {
  if (!svg.trimStart().startsWith('<svg')) {
    return null;
  }
  return doc.createElement('svg');
};

/** 夹具的文案表：键包在方括号里，于是"小字确实来自 translate"一眼可见。 */
const translate: GraphTranslator = (note) => `[${note.key}]`;

/** 造一个 `pre[data-block="code"] > code[data-language]`，形状与 `render.ts` 的产物一致。 */
function graphNode(language: string = ENGINE, body: string = SOURCE): ElementNode {
  return element('pre', { 'data-block': 'code' }, [
    element('code', { 'data-language': language, class: `language-${language}` }, [text(body)]),
  ]);
}

/**
 * 造一个渲染来源：按顺序吐出准备好的结果（用光了就一直给最后一条）。
 *
 * ⚠️ 记的是**整份入参**（含 `engine` 与 `viewport`），不是只记 `id` / `source`：
 * T8d 把这两项加进契约之后，它们是"分发层能不能按引擎挑适配器"与
 * "引擎画的画布是不是量到的那一个"的唯一观测点 —— 不记下来，
 * 那两条契约就没有任何用例在守（改了也不会红）。
 */
function sourceOf(...outcomes: readonly GraphRenderOutcome[]): {
  readonly calls: GraphRenderInput[];
  readonly render: (input: GraphRenderInput) => Promise<GraphRenderOutcome>;
} {
  const calls: GraphRenderInput[] = [];
  let index = 0;
  return {
    calls,
    render(input) {
      calls.push(input);
      const outcome = outcomes[Math.min(index, outcomes.length - 1)];
      index += 1;
      if (outcome === undefined) {
        throw new Error('夹具没准备任何结果');
      }
      return Promise.resolve(outcome);
    },
  };
}

/** 一个成功的渲染结果。 */
function ok(svg: string = GOOD_SVG): GraphRenderOutcome {
  return { ok: true, engine: ENGINE, engineVersion: '12.0.0', svg };
}

/** 一个失败的渲染结果。 */
function fail(
  reason:
    | 'bad-config'
    | 'empty-output'
    | 'engine-missing'
    | 'engine-threw'
    | 'error-marker'
    | 'not-svg',
  detail = '夹具造的失败',
): GraphRenderOutcome {
  return { ok: false, failure: { engine: ENGINE, reason, detail } };
}

/** 等异步那一段跑完。`setImmediate` 比若干个 `await Promise.resolve()` 稳。 */
const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/** 替身文档的 `<body>`。`document.body` 的静态类型是 `HTMLElement`，实际给的是替身。 */
function bodyOf(fake: FakeDom): FakeElement {
  return fake.document.body as unknown as FakeElement;
}

interface Mounted {
  readonly fake: FakeDom;
  readonly handle: { destroy(): void };
  /** 换标签之后**当前**在文档里的那个元素（原来的 `<pre>` 已经游离了）。 */
  current(): FakeElement;
}

/** 把块挂进替身文档、跑 mounter、等异步结算。 */
async function mountGraph(
  outcomes: readonly GraphRenderOutcome[],
  options: { readonly language?: string; readonly source?: string } = {},
): Promise<Mounted> {
  const fake = createFakeDom();
  const node = graphNode(options.language ?? ENGINE, options.source ?? SOURCE);
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element', '夹具没造出元素');
  bodyOf(fake).append(pre);

  const source = sourceOf(...outcomes);
  const mount = createGraphMounter({ render: source.render, parseSvg, translate });
  const block: Block = { id: 'b0', index: 0, node, range: null };
  const handle = mount(pre as unknown as HTMLElement, { block });

  await settle();

  return {
    fake,
    handle,
    current() {
      const children = (fake.document.body as unknown as FakeElement).children;
      const found = children[children.length - 1];
      assert.ok(found !== undefined && found.kind === 'element', '文档里没有元素');
      return found;
    },
  };
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：造出来的块确实能被 readGraphBlock 认出来', () => {
  const block = readGraphBlock(graphNode());
  assert.ok(block !== null, '夹具造的块读不出来 —— 后面的用例都会因为错误的原因通过');
  assert.equal(block.source, SOURCE);
  assert.equal(block.engine, ENGINE);
});

// ---------------------------------------------------------------------------
// 成功
// ---------------------------------------------------------------------------

test('成功：换成 figure，state=rendered，SVG 在里面', async () => {
  const mounted = await mountGraph([ok()]);
  const figure = mounted.current();

  assert.equal(figure.tag, 'figure', '没换成 figure');
  assert.equal(figure.attrs['data-block'], 'graph');
  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_RENDERED);
  // 源码**不在**了 —— 成功时块里是图，不是源码。这一条与降级那条互为反面。
  assert.equal(flattenText(toRenderTree(figure.children)), '');
  assert.equal(figure.children.length, 1, '成功时 figure 里只该有那个 SVG');
});

test('成功：引擎拿到的 id 带前缀、源码是块里的源码', async () => {
  const fake = createFakeDom();
  const node = graphNode();
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element');
  bodyOf(fake).append(pre);

  const source = sourceOf(ok());
  const mount = createGraphMounter({ render: source.render, parseSvg, translate });
  mount(pre as unknown as HTMLElement, { block: { id: 'b7', index: 7, node, range: null } });
  await settle();

  assert.equal(source.calls.length, 1, '引擎被调了不止一次');
  assert.equal(source.calls[0]?.id, `${GRAPH_ID_PREFIX}b7`, 'id 没带前缀或没取块 id');
  assert.equal(source.calls[0]?.source, SOURCE, '传给引擎的不是块里的源码');
});

// ---------------------------------------------------------------------------
// T8d 新增的两项入参：engine 与 viewport
//
// 这两条各自对应一种静默故障：
//
// * `engine` 丢了 ⇒ ```` ```echarts ```` 被喂给 mermaid，而 mermaid 会把 JSON 当图源码、
//   抛一句语法错、降级成源码块 —— 看起来像"图表引擎坏了"，其实是分发没做；
// * `viewport` 与缓存键**不是同一份测量** ⇒ 键按 800 存、图按 801 画，
//   缓存永远命不中（像性能问题），或者更糟：命中时拿到一张按别的宽度画的图，
//   而界面上看不出异常（SVG 会安静地缩放）。
// ---------------------------------------------------------------------------

test('【T8d】传给引擎的 `engine` 是**块自己的**引擎（不是写死的 mermaid）', async () => {
  const rig = harness([ok()], { engine: 'echarts' });
  await rig.add('b0', RECT);

  assert.equal(rig.calls.length, 1);
  // 夹具自检：这一块真的不是 mermaid —— 否则"写死 mermaid"也会通过。
  assert.equal(readGraphBlock(graphNode('echarts'))?.engine, 'echarts');
  assert.equal(
    rig.calls[0]?.engine,
    'echarts',
    '分发层拿不到真正的引擎 —— ```echarts 会被喂给 mermaid，而降级成源码块看起来像引擎坏了',
  );
});

test('短 ECharts 围栏保留图表高度，相同画布可复用缓存', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok()], { cache, theme: () => 'light', engine: 'echarts', versions: { echarts: '6.1.0' } });
  await rig.add('b0', { width: 672, height: 136 });
  await rig.add('b1', { width: 672, height: 85 });
  assert.deepEqual(rig.calls[0]?.viewport, { width: 672, height: 360 });
  assert.equal(cache.hits, 1);
  await rig.add('b2', { width: 672, height: 431 });
  assert.deepEqual(rig.calls[1]?.viewport, { width: 672, height: 431 });
});

test('【T8d】传给引擎的 `viewport` 是**量到的**尺寸（取整后）', async () => {
  const rig = harness([ok()]);
  await rig.add('b0', { width: 800.4, height: 360.6 });

  assert.deepEqual(rig.calls[0]?.viewport, { width: 800, height: 361 });
});

test('【T8d】量歪了（矩形是 0）⇒ 引擎按**兜底**尺寸画，键也按兜底尺寸存', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok()], { cache, theme: () => 'light' });
  await rig.add('b0', { width: 0, height: 0 });

  // 引擎照常被调（§4.5：绝不空白），画布用文档化的兜底尺寸。
  assert.equal(rig.calls.length, 1, '量不到尺寸就干脆不画了 —— 那会留下一块空白');
  assert.deepEqual(rig.calls[0]?.viewport, GRAPH_FALLBACK_VIEWPORT);
  assert.equal(cache.size, 1, '这一次没进缓存 —— 键算不出来时不缓存是 T8c 的行为，T8d 之后它不该再发生');

  // ⚠️ 这一条才是"键与画布吃同一份数"的**判别性**断言：
  // 第二块的矩形**正好等于兜底尺寸**。若第一块是用原始矩形（0×0）算的键，
  // 第二块就会 miss（引擎被调第二次）；用 `viewport` 算则命中。
  await rig.add('b1', GRAPH_FALLBACK_VIEWPORT);
  assert.equal(rig.calls.length, 1, '键里存的是 0×0 而不是兜底尺寸 —— 缓存键与画布分叉了');
  assert.equal(cache.hits, 1);
});

test('【T8d】缓存键的版本维是**按块自己的引擎**取的', async () => {
  // 两个引擎共用一个"版本维"就是"升级 echarts 之后用户看到的还是旧图"的成因：
  // 键里的版本维没变，缓存照命中。所以先钉住"问的是谁的版本"。
  const rig = harness([ok(), ok()], { engine: 'echarts', versions: { echarts: '6.1.0' } });
  await rig.add('b0', RECT);

  assert.deepEqual(rig.versionCalls, ['echarts'], '问的不是块自己的引擎 —— 版本维会串');
});

test('【T8d】版本不知道的引擎**不缓存**，知道的照常缓存（两个引擎各管各的）', async () => {
  const cache = createGraphResultCache(8);
  // echarts 的版本**还不知道**（模块还没加载完），mermaid 的知道。
  const rig = harness([ok(), ok(), ok()], {
    cache,
    theme: () => 'light',
    versions: { mermaid: '12.0.0' },
  });

  // echarts 两块：都不缓存（键缺一维）⇒ 引擎被调两次。
  await rig.add('e0', RECT, 'echarts');
  await rig.add('e1', RECT, 'echarts');
  assert.equal(rig.calls.length, 2, '版本不知道时不该缓存 —— 用一个猜的版本填键等于版本维恒为常数');

  // mermaid 两块：版本知道 ⇒ 第二块命中。
  const before = rig.calls.length;
  await rig.add('m0', RECT, 'mermaid');
  await rig.add('m1', RECT, 'mermaid');
  assert.equal(rig.calls.length, before + 1, 'mermaid 的版本知道却没缓存 —— 键算错了');
  assert.equal(cache.hits, 1);
});

test('【T8d】亚像素差异**不**导致重渲染（键与画布取整口径一致）', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok()], { cache, theme: () => 'light' });
  // 两组数**取整后相同**（都落到 800×361）—— 这是这条用例的前提，写错了它守不住东西。
  await rig.add('b0', { width: 800.4, height: 360.6 });
  await rig.add('b1', { width: 800.2, height: 360.9 });

  // 若缓存键与 `viewport` 的取整口径不一致，第二次会算出一个不同的键
  // ⇒ 引擎被调第二次（这一条就会红）。
  assert.equal(rig.calls.length, 1, '亚像素抖动让缓存失效了 —— 键与画布的取整口径分叉了');
  assert.equal(cache.hits, 1);
  assert.deepEqual(rig.calls[0]?.viewport, { width: 800, height: 361 });
});

// ---------------------------------------------------------------------------
// 降级
// ---------------------------------------------------------------------------

test('【05-T8 验收】失败降级：state=degraded，且**源码字面文本还在**', async () => {
  const mounted = await mountGraph([fail('engine-threw', 'Parse error on line 2')]);
  const figure = mounted.current();

  assert.equal(figure.tag, 'figure');
  assert.equal(figure.attrs['data-block'], 'graph');
  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_DEGRADED);

  // ⚠️ 反向断言：只断言 state 只能证明"我们决定降级了"，证明不了源码画出来了。
  // 逐段找源码里的字面文本 —— 与 T8b 那条适配器用例用的是同一组片段。
  const rendered = flattenText(toRenderTree(figure.children));
  for (const fragment of ['graph TD', 'A[开始]', 'B{判断}', 'B -->|是| C[结束]']) {
    assert.ok(rendered.includes(fragment), `降级后源码里的 ${fragment} 不见了`);
  }
});

test('降级：源码块的形状与 render.ts 的产物一致（pre > code）', async () => {
  const mounted = await mountGraph([fail('error-marker')]);
  const figure = mounted.current();
  const pre = figure.children[0];
  assert.ok(pre !== undefined && pre.kind === 'element');
  assert.equal(pre.tag, 'pre');
  const code = pre.children[0];
  assert.ok(code !== undefined && code.kind === 'element');
  assert.equal(code.tag, 'code');
  assert.equal(code.attrs['data-language'], ENGINE, '降级块丢了 data-language');
});

test('降级：一行小字带文案键，文案本身来自注入的 translate', async () => {
  const mounted = await mountGraph([fail('engine-threw')]);
  const figure = mounted.current();
  const note = figure.children[1];
  assert.ok(note !== undefined && note.kind === 'element', '没有那一行小字');
  assert.equal(note.tag, 'p');
  // 属性记的是**键**（稳定标识），文本是 translate 的产物（可翻译）。
  assert.equal(note.attrs[GRAPH_NOTE_ATTR], 'graph.note.engineThrew');
  assert.equal(note.textContent, '[graph.note.engineThrew]');
});

test('降级：产物解析不出元素时按 not-svg 记', async () => {
  // 引擎说成功了，但 `parseSvg` 交回 null —— 走的是同一条降级路径，
  // 只是原因不同。⚠️ 这条要独立存在：两条路都写 `degraded`，
  // 只断言 state 的话，"not-svg 被误记成 engine-threw"永远看不出来。
  const mounted = await mountGraph([ok('这不是 SVG')]);
  const figure = mounted.current();
  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_DEGRADED);
  const note = figure.children[1];
  assert.ok(note !== undefined && note.kind === 'element');
  assert.equal(note.attrs[GRAPH_NOTE_ATTR], 'graph.note.notSvg');
});

test('降级：适配器违约 reject 时按 engine-threw 记（不静默）', async () => {
  const fake = createFakeDom();
  const node = graphNode();
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element');
  bodyOf(fake).append(pre);

  const mount = createGraphMounter({
    render: () => Promise.reject(new Error('适配器没守约')),
    parseSvg,
    translate,
  });
  mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node, range: null } });
  await settle();

  const figure = (fake.document.body as unknown as FakeElement).children.at(-1);
  assert.ok(figure !== undefined && figure.kind === 'element');
  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_DEGRADED);
  const note = figure.children[1];
  assert.ok(note !== undefined && note.kind === 'element');
  assert.equal(note.attrs[GRAPH_NOTE_ATTR], 'graph.note.engineThrew');
});

// ---------------------------------------------------------------------------
// 取消
// ---------------------------------------------------------------------------

test('destroy 之后在途的渲染结果**不改 DOM**（虚拟化会复用下标）', async () => {
  const fake = createFakeDom();
  const node = graphNode();
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element');
  bodyOf(fake).append(pre);

  const mount = createGraphMounter({ render: sourceOf(ok()).render, parseSvg, translate });
  const handle = mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node, range: null } });

  // 还没等异步结算就销毁 —— 这正是"滚出视口被拆掉"的样子。
  handle.destroy();
  await settle();

  const body = fake.document.body as unknown as FakeElement;
  assert.equal(body.children.length, 1, 'destroy 之后还有东西被换上去');
  assert.equal(body.children[0], pre, '原来的元素被动过了');
});

// ---------------------------------------------------------------------------
// 判据分叉（都在**同步段**里炸）
// ---------------------------------------------------------------------------

test('判据分叉：mounter 拿到不是图块的节点，当场抛', () => {
  const fake = createFakeDom();
  // 普通代码块（`js` 不是引擎）—— `match` 不可能认它，但 mounter 得自己发现。
  const node = graphNode('js');
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element');
  bodyOf(fake).append(pre);

  const mount = createGraphMounter({ render: sourceOf(ok()).render, parseSvg, translate });
  assert.throws(
    () => mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node, range: null } }),
    /读不出图块/,
    '判据分叉没有当场炸',
  );
});

test('元素没有父节点时当场抛（换标签的前提）', () => {
  const fake = createFakeDom();
  const node = graphNode();
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element');
  // 刻意**不**挂进 body。

  const mount = createGraphMounter({ render: sourceOf(ok()).render, parseSvg, translate });
  assert.throws(
    () => mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node, range: null } }),
    /没有父节点/,
  );
});

// ---------------------------------------------------------------------------
// 结果缓存 · 主题重渲染 · Viewer 入口 · 高度上报
//
// 这四件是 T8c 尾巴接进来的，各自的坏法都是静默的：
//
// * 缓存不生效 ⇒ 只是慢（没人看得出来），但**缓存串台**（键少一维）会让两块图
//   显示同一张 —— 界面上完全正常；
// * 主题变了不重渲染 ⇒ 换主题后图还是旧配色（mermaid 把颜色内联在 SVG 里）；
// * Viewer 入口把**节点**传出去 ⇒ 正文那块图当场空掉，关掉 Viewer 也回不来；
// * 换标签不报高度 ⇒ 模型里这一块下面所有块的坐标全是旧的，滚过去一片空白。
// ---------------------------------------------------------------------------

/** 一条可复用的挂载夹具：能连续挂多块、能拿到引擎调用记录与高度上报次数。 */
function harness(
  outcomes: readonly GraphRenderOutcome[],
  options: {
    readonly cache?: GraphResultCache;
    readonly theme?: () => GraphTheme;
    readonly registerRedraw?: (redraw: () => void) => () => void;
    readonly openViewer?: GraphViewerEntry;
    /** 正文那块图的**无障碍名**（T12c）。省略 = 不补名字。 */
    readonly contentLabel?: string;
    /** 适配器上挂不挂版本号（不挂 = 不该走缓存）。 */
    readonly withVersion?: boolean;
    readonly source?: string;
    /** 围栏上写哪个引擎标识（默认 `mermaid`）。用来验"块自己的引擎被原样交出去"。 */
    readonly engine?: string;
    /** 按引擎给的版本表（默认只给夹具引擎一个值）。`undefined` = 那个引擎的版本还不知道。 */
    readonly versions?: Record<string, string | undefined>;
  } = {},
) {
  const fake = createFakeDom();
  const base = sourceOf(...outcomes);
  /**
   * 版本表：**按引擎**给版本（T8d 之后 `version` 是个函数，理由见
   * `GraphRenderSource.version` 的注）。默认两个引擎都给同一个值 ——
   * "每个引擎各是各的"那件事由专门的用例守（用 `versions` 选项覆盖）。
   */
  const versions: Record<string, string | undefined> = options.versions ?? {
    [ENGINE]: '12.0.0',
  };
  /** 每次问版本时传进来的引擎名 —— "问的是谁的版本"只有记下来才看得见。 */
  const versionCalls: string[] = [];
  const render: GraphRenderSource =
    options.withVersion === false
      ? base.render
      : Object.assign(base.render, {
          version: (engine: string): string | undefined => {
            versionCalls.push(engine);
            return versions[engine];
          },
        });

  const mount = createGraphMounter({
    render,
    parseSvg,
    translate,
    ...(options.cache === undefined ? {} : { cache: options.cache }),
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(options.registerRedraw === undefined ? {} : { registerRedraw: options.registerRedraw }),
    ...(options.openViewer === undefined ? {} : { openViewer: options.openViewer }),
    ...(options.contentLabel === undefined ? {} : { contentLabel: options.contentLabel }),
  });

  let heightChanges = 0;
  const handles: { destroy(): void }[] = [];

  return {
    fake,
    calls: base.calls,
    versionCalls,
    /** 已挂上的块（换标签**之后**的元素）。 */
    mounted: [] as FakeElement[],
    heightChanges: () => heightChanges,
    handle: (index = 0): { destroy(): void } => {
      const found = handles[index];
      assert.ok(found !== undefined, `第 ${String(index)} 块还没挂上`);
      return found;
    },
    /**
     * 挂一块，返回换标签之后那个元素。
     *
     * @param engine 覆盖这一块的围栏标识（默认用夹具那一档）。逐个块给，
     *   是为了在同一篇"文档"里同时出现两个引擎 —— 多引擎的行为（版本维、
     *   分发）只有那样才测得出来。
     */
    async add(
      id: string,
      rect: { readonly width: number; readonly height: number },
      engine: string = options.engine ?? ENGINE,
    ): Promise<FakeElement> {
      const node = graphNode(engine, options.source ?? SOURCE);
      const [pre] = mountAll([node], fake.document);
      assert.ok(pre !== undefined && pre.kind === 'element', '夹具没造出元素');
      const element = pre as unknown as FakeElement;
      bodyOf(fake).append(element);
      // 缓存键的宽高是**挂载那一刻**量的，所以矩形要在 mount 之前注入。
      fake.setRect(element, rect);

      handles.push(
        mount(element as unknown as HTMLElement, {
          block: { id, index: 0, node, range: null },
          onHeightChange: () => {
            heightChanges += 1;
          },
        }),
      );
      await settle();

      const children = bodyOf(fake).children;
      const current = children[children.length - 1];
      assert.ok(current !== undefined && current.kind === 'element', '文档里没有元素');
      const figure = current as FakeElement;
      this.mounted.push(figure);
      return figure;
    },
  };
}

/** 在 figure 里找"放大查看"按钮。 */
function openButtonOf(figure: FakeElement): FakeElement | undefined {
  return figure.children.find(
    (child): child is FakeElement =>
      child.kind === 'element' && child.attrs[GRAPH_OPEN_ATTR] === GRAPH_OPEN_VIEWER,
  );
}

const RECT = { width: 800, height: 360 };

test('【05-T8 验收】结果缓存命中：同键两次 → 引擎只被调一次', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok()], { cache, theme: () => 'light' });

  const first = await rig.add('b0', RECT);
  const second = await rig.add('b1', RECT);

  assert.equal(rig.calls.length, 1, '同键第二次又渲染了一遍 —— 缓存没生效');
  assert.equal(cache.hits, 1);
  assert.equal(cache.size, 1);
  // 反向断言：命中的那一块**真的画出来了**，不是"跳过渲染于是留了个空块"。
  assert.equal(second.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_RENDERED, '缓存命中却是个降级块');
  assert.equal(second.children.length, first.children.length, '缓存命中的块与真渲染的块形状不同');
});

test('换主题 → 键变了 → 必须重渲染（不是命中）', async () => {
  const cache = createGraphResultCache(8);
  let theme: GraphTheme = 'light';
  const rig = harness([ok(), ok()], { cache, theme: () => theme });

  await rig.add('b0', RECT);
  theme = 'dark';
  const second = await rig.add('b1', RECT);

  assert.equal(rig.calls.length, 2, '换主题后复用了旧配色那张图 —— 这就是"换主题后图还是旧颜色"');
  assert.equal(second.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_RENDERED);
});

test('换宽高 → 键变了 → 必须重渲染', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok(), ok()], { cache, theme: () => 'light' });

  await rig.add('b0', RECT);
  await rig.add('b1', { width: 500, height: 360 });

  assert.equal(rig.calls.length, 2, '不同宽度复用了同一张图 —— 排版会错位');
});

test('只注入 `cache` 没注入 `theme` → **不**缓存（键少一维就不用缓存）', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok(), ok()], { cache });

  await rig.add('b0', RECT);
  await rig.add('b1', RECT);

  assert.equal(rig.calls.length, 2, '缺主题维还走了缓存 —— 换主题后必然还是旧配色');
  assert.equal(cache.size, 0);
});

test('适配器上没挂版本号 → **不**缓存', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([ok(), ok()], { cache, theme: () => 'light', withVersion: false });

  await rig.add('b0', RECT);
  await rig.add('b1', RECT);

  assert.equal(rig.calls.length, 2, '缺版本维还走了缓存 —— 升级引擎后用户看到的还是旧图');
  assert.equal(cache.size, 0);
});

test('降级**不**写缓存（它反映的是"此刻的失败"，不是可复用的内容）', async () => {
  const cache = createGraphResultCache(8);
  const rig = harness([fail('engine-threw')], { cache, theme: () => 'light' });

  const figure = await rig.add('b0', RECT);

  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_DEGRADED, '夹具没造出降级');
  assert.equal(cache.size, 0, '降级被缓存了 —— 下一次会直接画出上一次的失败');
});

test('重画登记：调一次 → 重新渲染并**换掉** DOM 里那一块', async () => {
  const redraws: (() => void)[] = [];
  const cache = createGraphResultCache(8);
  const rig = harness([ok(GOOD_SVG), ok('<svg viewBox="0 0 99 99"><g class="node"/></svg>')], {
    cache,
    theme: () => 'light',
    registerRedraw: (redraw) => {
      redraws.push(redraw);
      return () => undefined;
    },
  });

  await rig.add('b0', RECT);
  assert.equal(redraws.length, 1, '没登记重画 —— 主题变更时这块图永远不会重画');

  // 应用层换主题时会**先清缓存**再重画（旧条目按旧主题的键存的，永远命中不了）。
  cache.clear();
  const trigger = redraws[0];
  assert.notEqual(trigger, undefined);
  (trigger as () => void)();
  await settle();

  assert.equal(rig.calls.length, 2, '重画没有真的重新渲染');
  const after = rig.mounted[rig.mounted.length - 1];
  assert.notEqual(after, undefined);
  assert.equal(after?.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_RENDERED);
});

test('`destroy` 之后重画不再改 DOM（登记被注销了）', async () => {
  let unregistered = 0;
  const rig = harness([ok(), ok()], {
    theme: () => 'light',
    cache: createGraphResultCache(8),
    registerRedraw: () => () => {
      unregistered += 1;
    },
  });

  const figure = await rig.add('b0', RECT);
  rig.handle(0).destroy();

  assert.equal(unregistered, 1, 'destroy 没注销重画 —— 迟到的重画会改一个已经作废的元素');
  assert.equal(figure.attrs[GRAPH_STATE_ATTR], GRAPH_STATE_RENDERED);
});

test('注入了 `openViewer` → figure 里多一个"放大查看"按钮，文字来自注入', async () => {
  const requests: GraphViewerRequest[] = [];
  const rig = harness([ok()], {
    openViewer: { label: '放大查看', open: (request) => requests.push(request) },
  });

  const figure = await rig.add('b0', RECT);
  const button = openButtonOf(figure);

  assert.notEqual(button, undefined, '没出按钮');
  assert.equal(button?.tag, 'button');
  assert.equal(button?.attrs['type'], 'button', '默认 type=submit，落进 form 里会提交并刷新页面');
  assert.equal(button?.attrs['aria-label'], '放大查看');
  assert.equal(button?.attrs[GRAPH_VIEWER_ACTION_ATTR], undefined, '正文的入口不该用遮罩里那套动作属性');
});

test('没注入 `openViewer` → **一个按钮都不建**（反向断言）', async () => {
  const rig = harness([ok()]);
  const figure = await rig.add('b0', RECT);

  assert.equal(openButtonOf(figure), undefined);
  assert.equal(figure.children.length, 1, 'figure 里只该有那个 SVG');
});

test('点按钮交出去的是**字符串**，且正文那块 SVG **还在**', async () => {
  const requests: GraphViewerRequest[] = [];
  const rig = harness([ok()], {
    openViewer: { label: '放大查看', open: (request) => requests.push(request) },
  });

  const figure = await rig.add('b0', RECT);
  const button = openButtonOf(figure);
  assert.notEqual(button, undefined);
  rig.fake.click(button as FakeElement);

  assert.equal(requests.length, 1, '按钮点了没反应');
  // ⚠️ 这一条是本批最容易踩的坑：交出去节点的话，Viewer 把它 `append` 进自己的遮罩
  // 会**从正文移走** —— 正文那块图当场空掉，关掉 Viewer 也回不来，且不报错。
  assert.equal(requests[0]?.svg, GOOD_SVG, '交出去的不是原始字符串');
  assert.equal(typeof requests[0]?.svg, 'string');
  assert.equal(figure.children.length, 2, '正文里的 SVG 不见了 —— 交出去的必须是字符串，不是节点');
  assert.equal(figure.children[0]?.kind, 'element', '第一个子节点应当是 SVG');
});

test('交给 Viewer 的固有尺寸是从 `viewBox` 读出来的（不是量 DOM）', async () => {
  const requests: GraphViewerRequest[] = [];
  const rig = harness([ok('<svg viewBox="0 0 220 140"><g class="node"/></svg>')], {
    openViewer: { label: '放大查看', open: (request) => requests.push(request) },
  });

  const figure = await rig.add('b0', RECT);
  rig.fake.click(openButtonOf(figure) as FakeElement);

  assert.deepEqual(requests[0]?.content, { width: 220, height: 140 });
});

test('读不出 `viewBox` → 尺寸给 0×0（Viewer 据此退回 100% 居中）', async () => {
  const requests: GraphViewerRequest[] = [];
  const rig = harness([ok('<svg><g class="node"/></svg>')], {
    openViewer: { label: '放大查看', open: (request) => requests.push(request) },
  });

  const figure = await rig.add('b0', RECT);
  rig.fake.click(openButtonOf(figure) as FakeElement);

  assert.deepEqual(requests[0]?.content, { width: 0, height: 0 });
});

test('换标签之后**报高度**（成功与降级两条路都要报）', async () => {
  // 骨架 `<pre>` 与真产物 `<figure>` 的高度几乎不会相同。不报的话，模型里
  // 这一块下面所有块的坐标全是旧的 —— 滚过去露出一片空白，且不报错。
  const okRig = harness([ok()]);
  await okRig.add('b0', RECT);
  assert.equal(okRig.heightChanges(), 1, '成功那条路没报高度');

  const failRig = harness([fail('engine-threw')]);
  await failRig.add('b0', RECT);
  assert.equal(failRig.heightChanges(), 1, '降级那条路没报高度（小字会多占一行）');
});

// ---------------------------------------------------------------------------
// T12c · 正文那块图的无障碍名（§6.4「图表产出的 SVG 要有 title / aria-label」）
//
// 两个引擎在这件事上**不一样**，而这件事只能靠读产物发现：
//
// * mermaid 自带 `role="graphics-document document"` + `aria-roledescription` +
//   指向它自己 `<title>` / `<desc>` 的 `aria-labelledby` / `aria-describedby`；
// * ECharts 的 SSR 产物**一个都没有**，读屏用户在那块上听到的只有"图形"。
//
// 于是口径是**只补不覆盖**。三条用例各守一面：补（裸产物）、不覆盖（自带名字）、
// 不注入就不补（不拿默认值顶）。
// ---------------------------------------------------------------------------

test('正文 SVG 没有名字时补上注入的那一个（ECharts 那种裸产物）', async () => {
  const rig = harness([ok()], { contentLabel: '图形' });
  const figure = await rig.add('b0', RECT);
  const svg = figure.children[0];

  assert.ok(svg !== undefined && svg.kind === 'element', '前置自检：figure 里应当有那个 SVG');
  assert.equal(svg.attrs['role'], 'img', '读屏要把整块当一个对象念');
  assert.equal(svg.attrs['aria-label'], '图形');
});

test('产物**自带**名字时一个字都不动（mermaid 用 `aria-labelledby`）', async () => {
  // ⚠️ 只查 `aria-label` 的实现会在这里把它盖掉 —— 而症状是"读屏念的名字
  // 从'流程图'变成'图形'"，界面上完全看不出来。
  //
  // 夹具的 `parseSvg` 交回的是一个**光板** `<svg>`（不带产物自己的属性），
  // 所以这一条必须自带一个会把 `aria-labelledby` 写上去的解析器 ——
  // 用夹具默认那个的话，"不覆盖"这条分支**根本走不到**，用例会假绿。
  const withOwnName: GraphSvgParser = (svg, doc) => {
    if (!svg.trimStart().startsWith('<svg')) {
      return null;
    }
    const parsed = doc.createElement('svg');
    parsed.setAttribute('aria-labelledby', 'chart-title-g1');
    parsed.setAttribute('role', 'graphics-document document');
    parsed.setAttribute('aria-roledescription', 'flowchart-v2');
    return parsed;
  };

  const fake = createFakeDom();
  const node = graphNode();
  const [pre] = mountAll([node], fake.document);
  assert.ok(pre !== undefined && pre.kind === 'element', '夹具没造出元素');
  bodyOf(fake).append(pre);

  const mount = createGraphMounter({
    render: sourceOf(ok()).render,
    parseSvg: withOwnName,
    translate,
    contentLabel: '图形',
  });
  mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node, range: null } });
  await settle();

  const children = bodyOf(fake).children;
  const figure = children[children.length - 1];
  assert.ok(figure !== undefined && figure.kind === 'element', '文档里没有元素');
  const svg = figure.children[0];
  assert.ok(svg !== undefined && svg.kind === 'element', '前置自检：figure 里应当有那个 SVG');

  assert.equal(svg.attrs['aria-labelledby'], 'chart-title-g1', '产物自己的引用被覆盖了');
  assert.equal(svg.attrs['aria-label'], undefined, '不许盖掉产物自己的名字');
  assert.equal(svg.attrs['role'], 'graphics-document document', '不许把更准的语义降成 img');
});

test('没注入名字就**不补**（不拿一个默认值顶上）', async () => {
  // 渲染核心一个中文字面量都没有；补一个英文占位只会让读屏念出更奇怪的东西。
  const rig = harness([ok()]);
  const figure = await rig.add('b0', RECT);
  const svg = figure.children[0];

  assert.ok(svg !== undefined && svg.kind === 'element', '前置自检：figure 里应当有那个 SVG');
  assert.equal(svg.attrs['aria-label'], undefined);
  assert.equal(svg.attrs['role'], undefined);
});

test('**空串**也算"没名字"（写了 `aria-label=""` 比不写更糟）', async () => {
  // ⚠️ 这一条是突变验证逼出来的：`nameGraph` 里那个 `contentLabel === ''` 的分支
  // 原本一条判据都没有 —— 把它删掉全套 34 条**一条都不红**，而后果是给图形挂上
  // `role="img"` + 一个**空的**无障碍名。那比什么都不写更糟：读屏会把它当成
  // "一个有名字的图形"，只是名字是空的（有的实现干脆念"图形"），
  // 而"我们本来就没接上名字"这条事实反而被这层假外壳盖住了。
  const rig = harness([ok()], { contentLabel: '' });
  const figure = await rig.add('b0', RECT);
  const svg = figure.children[0];

  assert.ok(svg !== undefined && svg.kind === 'element', '前置自检：figure 里应当有那个 SVG');
  assert.equal(svg.attrs['aria-label'], undefined, '空串不许写成 `aria-label=""`');
  assert.equal(svg.attrs['role'], undefined, '没补名字就不该顺手把 role 也改了');
});
