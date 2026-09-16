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
import {
  createGraphMounter,
  GRAPH_ID_PREFIX,
  GRAPH_NOTE_ATTR,
  GRAPH_STATE_ATTR,
  GRAPH_STATE_DEGRADED,
  GRAPH_STATE_RENDERED,
  type GraphRenderOutcome,
  type GraphSvgParser,
  type GraphTranslator,
} from './paint.ts';
import { readGraphBlock } from './plan.ts';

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

/** 造一个渲染来源：按顺序吐出准备好的结果（用光了就一直给最后一条）。 */
function sourceOf(...outcomes: readonly GraphRenderOutcome[]): {
  readonly calls: { id: string; source: string }[];
  readonly render: (input: { readonly id: string; readonly source: string }) => Promise<GraphRenderOutcome>;
} {
  const calls: { id: string; source: string }[] = [];
  let index = 0;
  return {
    calls,
    render(input) {
      calls.push({ id: input.id, source: input.source });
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
  reason: 'empty-output' | 'engine-missing' | 'engine-threw' | 'error-marker' | 'not-svg',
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
  const block: Block = { id: 'b0', index: 0, node };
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
  mount(pre as unknown as HTMLElement, { block: { id: 'b7', index: 7, node } });
  await settle();

  assert.equal(source.calls.length, 1, '引擎被调了不止一次');
  assert.equal(source.calls[0]?.id, `${GRAPH_ID_PREFIX}b7`, 'id 没带前缀或没取块 id');
  assert.equal(source.calls[0]?.source, SOURCE, '传给引擎的不是块里的源码');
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
  mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node } });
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
  const handle = mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node } });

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
    () => mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node } }),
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
    () => mount(pre as unknown as HTMLElement, { block: { id: 'b0', index: 0, node } }),
    /没有父节点/,
  );
});
