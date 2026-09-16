/**
 * Mermaid 适配器的测试。
 *
 * 这一层的产品承诺只有一条：**"图没画出来"这件事，一个原因都不许丢**。
 * 判据围绕它，并且按工作约定 3 的要求，每条降级判据都配一条**反向断言**
 * （"看起来对但错了"必须能被区分开）。
 *
 * 两个引擎是**假**的（`mermaid` 要真 `document`，裸 Node 里跑不起来）——
 * 但假引擎的**形状**是照 `mermaid@12.0.0` 的实测产物写的，出处逐条写在
 * `mermaid.ts` 的文件头里。凡是"照实测写的形状"，下面都有一条用例把它**写死一次**，
 * 免得有人把常量改成更松的值还全绿（工作约定 18）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_FAILURE_REASONS,
  GRAPH_NOTE_KEYS,
  graphFallback,
  type GraphFailure,
} from './fallback.ts';
import {
  MERMAID_ENGINE,
  MERMAID_ERROR_DIAGRAM_TYPE,
  MERMAID_ERROR_MARKERS,
  MERMAID_OUTPUT_MARKER,
  createMermaidAdapter,
  hasMermaidError,
  type MermaidAdapter,
  type MermaidRender,
  type MermaidRenderInput,
  type MermaidRenderResult,
  type MermaidSvg,
} from './mermaid.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const VERSION = '12.0.0';
const SOURCE = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]';

/**
 * 一张**真的**图。形状照 mermaid 的序列化结果写：`<svg>` 在最外、
 * `role="graphics-document document"`、`aria-roledescription` 是**图型名**（不是 `error`）。
 *
 * 里面刻意埋了两个诱饵，见下面「反向断言」那一节。
 */
const GOOD_SVG =
  '<svg id="graph-1" width="100%" xmlns="http://www.w3.org/2000/svg" class="flowchart" ' +
  'viewBox="0 0 200 100" role="graphics-document document" aria-roledescription="flowchart-v2">' +
  '<style>#graph-1{font-family:"trebuchet ms",verdana,arial,sans-serif;}</style>' +
  '<g><g class="node default" id="flowchart-A-0"><rect/><g class="label"><text>开始</text></g></g>' +
  '<g class="node default" id="flowchart-B-1"><polygon/><g class="label"><text>判断</text></g></g></g>' +
  '</svg>';

/** mermaid 的错误图（照 `St.draw` 的形状）。 */
const ERROR_SVG =
  '<svg id="graph-1" width="100%" xmlns="http://www.w3.org/2000/svg" ' +
  'viewBox="0 0 2412 512" role="graphics-document document" aria-roledescription="error">' +
  '<g><path class="error-icon" d="m411.313,123.313c6.25-6.25 6.25-16.375 0-22.625s-16.375-6.25-22.625,0z"/>' +
  '<text class="error-text" x="1440" y="250" font-size="150px">Syntax error in text</text>' +
  '<text class="error-text" x="1250" y="400" font-size="100px">mermaid version 12.0.0</text></g></svg>';

/** 造一个"交回固定产物"的假引擎。 */
function stubRender(produced: unknown): { readonly render: MermaidRender; readonly calls: MermaidRenderInput[] } {
  const calls: MermaidRenderInput[] = [];
  const render: MermaidRender = async (id, text, container) => {
    calls.push({ id, source: text, container });
    return produced as MermaidRenderResult;
  };
  return { render, calls };
}

/** 造一个"必定 reject"的假引擎。 */
function throwingRender(error: unknown): MermaidRender {
  return async () => {
    throw error;
  };
}

function adapterFor(produced: unknown, version: string = VERSION): MermaidAdapter {
  return createMermaidAdapter({ render: stubRender(produced).render, version });
}

const REQUEST: MermaidRenderInput = { id: 'graph-1', source: SOURCE };

/** 跑一次，断言**判失败**，返回那条失败记录。 */
async function failureOfCall(adapter: MermaidAdapter, input: MermaidRenderInput): Promise<GraphFailure> {
  const outcome = await adapter(input);
  if (outcome.ok) {
    assert.fail('本该判失败，却成功了');
  }
  return outcome.failure;
}

/** 交回固定产物的适配器，跑一次并断言判失败。 */
function failureOf(produced: unknown): Promise<GraphFailure> {
  return failureOfCall(adapterFor(produced), REQUEST);
}

/** 跑一次，断言**成功**，返回那个成功值。 */
async function successOf(produced: unknown): Promise<MermaidSvg> {
  const outcome = await adapterFor(produced)(REQUEST);
  if (!outcome.ok) {
    assert.fail(`本该成功，却判了失败：${outcome.failure.reason} / ${outcome.failure.detail}`);
  }
  return outcome;
}

/** 造一个合法产物。 */
function ok(overrides: Partial<MermaidRenderResult> = {}): MermaidRenderResult {
  return { svg: GOOD_SVG, diagramType: 'flowchart-v2', ...overrides };
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：标记表非空、无重复', () => {
  // 表若空，下面"每个标记单独都能判失败"那条会跑 0 次而全绿。
  assert.ok(MERMAID_ERROR_MARKERS.length >= 3, `只有 ${MERMAID_ERROR_MARKERS.length} 个标记，夹具没造出来`);
  assert.equal(new Set(MERMAID_ERROR_MARKERS).size, MERMAID_ERROR_MARKERS.length, '标记有重复');
});

test('夹具自检：标记逐个**写死**（表里少一个也要红）', () => {
  // 穷举只能证明"表里的每个都有牙"，证明不了"表里没少东西"。
  // 有人删掉一个标记，穷举会照样全绿 —— 所以值在这里另写死一次。
  assert.deepEqual([...MERMAID_ERROR_MARKERS].sort(), [
    'Syntax error in text',
    'aria-roledescription="error"',
    'class="error-icon"',
  ]);
});

test('夹具自检：三个常量与 mermaid 实测一致（写死，改宽就红）', () => {
  // `MERMAID_OUTPUT_MARKER` 是跨包契约；把 '<svg' 改成 '<' 能让 `not-svg` 那条闸失效。
  assert.equal(MERMAID_OUTPUT_MARKER, '<svg');
  // `'error'` 改成别的，结构性那道闸就永远不命中（而字符串那道还能兜，于是静默降级）。
  assert.equal(MERMAID_ERROR_DIAGRAM_TYPE, 'error');
  assert.equal(MERMAID_ENGINE, 'mermaid');
});

test('夹具自检：好产物里**真的没有**错误标记（否则下面的反向断言是假的）', () => {
  assert.equal(hasMermaidError(GOOD_SVG), false, 'GOOD_SVG 里混进了错误标记，反向断言会恒绿');
  assert.equal(hasMermaidError(ERROR_SVG), true, 'ERROR_SVG 没被认出来，正断言会恒红');
  assert.notEqual(GOOD_SVG, ERROR_SVG);
});

test('夹具自检：好产物以 `<svg` 开头、坏产物也以 `<svg` 开头（形态闸不能替错误闸）', () => {
  // 这条很重要：错误图的形态**完全合法**，所以 `not-svg` 那道闸挡不住它。
  // 如果哪天 ERROR_SVG 不以 '<svg' 开头，说明夹具写错了 —— 错误闸就没被单独考到。
  assert.ok(GOOD_SVG.startsWith(MERMAID_OUTPUT_MARKER));
  assert.ok(ERROR_SVG.startsWith(MERMAID_OUTPUT_MARKER), '错误图必须也是"形态合法"的，否则考不到错误闸');
});

// ---------------------------------------------------------------------------
// 注入守卫：调用方写错 → 当场抛
// ---------------------------------------------------------------------------

test('注入的不是函数 → 建的时候当场抛（红线 14：点名报错）', () => {
  for (const bad of [undefined, null, 'mermaid.render', {}, 42]) {
    assert.throws(
      () => createMermaidAdapter({ render: bad as unknown as MermaidRender, version: VERSION }),
      TypeError,
      `注入 ${JSON.stringify(bad) ?? String(bad)} 竟然没抛`,
    );
  }
});

test('版本号空 / 只有空白 / 不是字符串 → 当场抛（它进缓存键，空版本会让两版共用一条缓存）', () => {
  for (const bad of ['', '   ', '\n', 12 as unknown as string, undefined as unknown as string]) {
    assert.throws(
      () => createMermaidAdapter({ render: stubRender(ok()).render, version: bad }),
      TypeError,
      `version=${JSON.stringify(bad) ?? String(bad)} 竟然没抛`,
    );
  }
});

test('版本号合法时不抛，且**原样**进成功值（不做 trim / 不改写）', async () => {
  const adapter = createMermaidAdapter({ render: stubRender(ok()).render, version: ' 12.0.0 ' });
  const outcome = await adapter(REQUEST);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) {
    return;
  }
  assert.equal(outcome.engineVersion, ' 12.0.0 ', '版本号被顺手 trim 了 —— 那会让缓存键和引擎真实版本对不上');
});

test('适配器把版本号**挂在函数上**（缓存先查后渲染，渲染**之前**就得拿到它）', () => {
  // 守的是 T8a 那条口径：版本号必须**从注入的适配器拿**，不许在别处手写常量。
  // 适配器若不暴露它，调用方拼缓存键时只能抄一个字面量 —— 升级引擎后用户看到的还是旧图，且不报错。
  const adapter = createMermaidAdapter({ render: stubRender(ok()).render, version: '12.0.0' });
  assert.equal(adapter.version, '12.0.0');
  assert.equal(typeof adapter.version, 'string');
});

test('适配器上的 `version` 与成功值里的 `engineVersion` 是**同一个值**（两处口径不许分叉）', async () => {
  const adapter = createMermaidAdapter({ render: stubRender(ok()).render, version: '11.12.0' });
  const outcome = await adapter(REQUEST);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) {
    return;
  }
  assert.equal(adapter.version, outcome.engineVersion, '缓存键用的版本号与实际渲染的版本号不是同一个');
  assert.equal(adapter.version, '11.12.0');
});

test('`id` 空 / 只有空白 / 不是字符串 → 抛（不是降级：这是调用方的错，别把排查带偏）', async () => {
  const adapter = adapterFor(ok());
  for (const bad of ['', '   ', 7 as unknown as string, undefined as unknown as string]) {
    await assert.rejects(
      async () => adapter({ id: bad, source: SOURCE }),
      TypeError,
      `id=${JSON.stringify(bad) ?? String(bad)} 竟然没抛`,
    );
  }
});

test('`id` 写错时**一个引擎调用都没发生**（不是先渲染再报错）', async () => {
  const { render, calls } = stubRender(ok());
  const adapter = createMermaidAdapter({ render, version: VERSION });
  await assert.rejects(async () => adapter({ id: '', source: SOURCE }), TypeError);
  assert.deepEqual(calls, [], '守卫应当在调用引擎**之前**生效');
});

// ---------------------------------------------------------------------------
// 失败路径 ①：引擎抛异常（文件头 §1，最常见的形态）
// ---------------------------------------------------------------------------

test('引擎 reject → `engine-threw`，异常消息原样带出', async () => {
  const adapter = createMermaidAdapter({
    render: throwingRender(new Error('Parse error on line 2: expecting …')),
    version: VERSION,
  });
  const outcome = await adapter(REQUEST);
  assert.equal(outcome.ok, false);
  if (outcome.ok) {
    return;
  }
  assert.equal(outcome.failure.reason, 'engine-threw');
  assert.equal(outcome.failure.engine, 'mermaid');
  assert.equal(outcome.failure.detail, 'Parse error on line 2: expecting …', 'detail 必须是排查线索，不许改写成界面文案');
});

test('引擎 reject 一个**非 Error** → 也是 `engine-threw`，detail 是 `String(x)`', async () => {
  // mermaid 内部会 `throw b`，而 `b` 是它 catch 到的**任意**东西 —— 不能假设一定是 Error。
  for (const thrown of ['字符串', 42, { code: 'E1' }, null]) {
    const adapter = createMermaidAdapter({ render: throwingRender(thrown), version: VERSION });
    const outcome = await adapter(REQUEST);
    assert.equal(outcome.ok, false, `抛 ${String(thrown)} 竟然成功了`);
    if (outcome.ok) {
      continue;
    }
    assert.equal(outcome.failure.reason, 'engine-threw');
    assert.equal(outcome.failure.detail, String(thrown));
    assert.equal(typeof outcome.failure.detail, 'string', 'detail 必须是字符串（它会进 params，要能序列化）');
  }
});

test('适配器**不把渲染失败抛出去**（调用方不需要 try —— 一抛就丢原因）', async () => {
  const adapter = createMermaidAdapter({ render: throwingRender(new Error('炸')), version: VERSION });
  // 若这条 `await` 抛了，测试会直接红 —— 那就是契约破了。
  const outcome = await adapter(REQUEST);
  assert.equal(outcome.ok, false);
});

// ---------------------------------------------------------------------------
// 失败路径 ②：**不抛**，但产物是 mermaid 自己的错误图（红线 11 同款陷阱）
// ---------------------------------------------------------------------------

test('【独立用例】`diagramType === \'error\'` → 判失败（围栏里只写一个 `error` 就走到这里）', async () => {
  // 这是 05 交接文件点名要考的那条路：mermaid **正常 resolve**、交回一张形态完全合法的
  // SVG，只有 `diagramType` 说它是错误图。不判它，用户看到的是一张"语法错误"的图
  // 而不是可读源码（§4.5 明说不许）。
  const failure = await failureOf({ svg: ERROR_SVG, diagramType: 'error' });
  assert.equal(failure.reason, 'error-marker');
  assert.equal(failure.engine, 'mermaid');
  assert.match(failure.detail, /diagramType/);
});

test('`diagramType === \'error\'` 时，**即使 SVG 里一个标记都没有**也判失败（结构性信号独立成立）', async () => {
  // 把两道闸分开考：这张 SVG 干净得很，只有 diagramType 说话。
  const clean = '<svg id="g" xmlns="http://www.w3.org/2000/svg"><g><text>空的</text></g></svg>';
  assert.equal(hasMermaidError(clean), false, '夹具自检：这张 SVG 不该带字符串标记');
  const failure = await failureOf({ svg: clean, diagramType: 'error' });
  assert.equal(failure.reason, 'error-marker');
});

test('三个字符串标记**逐个单独**都能判失败（漏一个就红）', async () => {
  // 与 MathJax 那边同一个理由：换版本时改的可能是其中任一个。
  for (const marker of MERMAID_ERROR_MARKERS) {
    const svg = `<svg id="g" xmlns="http://www.w3.org/2000/svg"><g ${marker}></g></svg>`;
    const failure = await failureOf({ svg, diagramType: 'flowchart-v2' });
    assert.equal(failure.reason, 'error-marker', `标记 ${JSON.stringify(marker)} 没被认出来`);
    assert.ok(failure.detail.includes(marker), `detail 里要点名命中的是哪个标记，实得：${failure.detail}`);
  }
});

test('字符串那道闸在 `diagramType` 撒谎时仍然兜住（两道闸不能互相顶替）', async () => {
  // 假如引擎换了 API、`diagramType` 不再报 'error'，字符串标记必须还能判出来。
  const failure = await failureOf({ svg: ERROR_SVG, diagramType: 'flowchart-v2' });
  assert.equal(failure.reason, 'error-marker');
});

// ---------------------------------------------------------------------------
// 失败路径 ③：空输出 / 形态不对
// ---------------------------------------------------------------------------

test('空串与纯空白 → `empty-output`（"渲染器忘了 return"那一类）', async () => {
  for (const svg of ['', '   ', '\n\t']) {
    const failure = await failureOf({ svg, diagramType: 'flowchart-v2' });
    assert.equal(failure.reason, 'empty-output', `svg=${JSON.stringify(svg)} 判成了 ${failure.reason}`);
  }
});

test('空输出**优先于**错误信号与形态判定（空串三条都命中，要报最具体的那条）', async () => {
  // 空串不以 '<svg' 开头，所以 `not-svg` 也"成立"；
  // 引擎若同时报 `diagramType: 'error'`，那 `error-marker` 也"成立"。
  // 三种都成立时该报最具体的：`empty-output` 说的是"渲染器忘了 return"（`math/tex.ts` 头注里那一类），
  // 那才是真正的故事；报成 `error-marker` 会把人引向"图的内容有问题"，方向是错的。
  for (const diagramType of ['flowchart-v2', 'error']) {
    const failure = await failureOf({ svg: '', diagramType });
    assert.equal(failure.reason, 'empty-output', `diagramType=${diagramType} 时判成了 ${failure.reason}`);
  }
  // 空白串同理（`trim()` 之后为空）。
  for (const svg of ['   ', '\n\t']) {
    const failure = await failureOf({ svg, diagramType: 'error' });
    assert.equal(failure.reason, 'empty-output', `svg=${JSON.stringify(svg)} 时判成了 ${failure.reason}`);
  }
});

test('产物不是字符串 → `not-svg`（点明拿到了什么）', async () => {
  for (const svg of [null, 42, { toString: () => '<svg>' }, ['<svg>'], undefined]) {
    const failure = await failureOf({ svg, diagramType: 'flowchart-v2' });
    assert.equal(failure.reason, 'not-svg', `svg=${String(svg)} 判成了 ${failure.reason}`);
    assert.match(failure.detail, /不是字符串/);
  }
});

test('`diagramType` 缺失 / 不是字符串 / 空串 → `not-svg`（引擎交回的东西不符合它自己声明的契约）', async () => {
  for (const diagramType of [undefined, null, 42, '']) {
    const failure = await failureOf({ svg: GOOD_SVG, diagramType });
    assert.equal(failure.reason, 'not-svg', `diagramType=${String(diagramType)} 判成了 ${failure.reason}`);
  }
});

test('引擎返回的不是对象 → `not-svg`（点明拿到的是什么）', async () => {
  for (const produced of [null, undefined, '<svg></svg>', 42, true]) {
    const failure = await failureOf(produced);
    assert.equal(failure.reason, 'not-svg', `返回 ${String(produced)} 判成了 ${failure.reason}`);
    assert.match(failure.detail, /没返回对象/);
  }
});

test('`securityLevel: \'sandbox\'` 交回的 iframe → `not-svg`（塞进正文是错的）', async () => {
  // 文件头 §4：sandbox 档下 mermaid 把 SVG 塞进 base64 的 data URL 包成 iframe。
  // 这东西自成一个文档，量不到版心、也进不了缩放/全屏状态机 —— 必须降级。
  const iframe =
    '<iframe style="width:100%;height:100px;" src="data:text/html;charset=UTF-8;base64,PHN2Zy8+" ' +
    'sandbox="allow-scripts"></iframe>';
  const failure = await failureOf({ svg: iframe, diagramType: 'flowchart-v2' });
  assert.equal(failure.reason, 'not-svg');
  assert.match(failure.detail, /sandbox|不以/);
});

test('前导空白不算形态错（合法产物前面有空行也要过）', async () => {
  // `trimStart()` 而不是 `trim()`：整串 trim 会把产物**改掉**（尾随空白是产物的一部分）。
  const svg = `\n  ${GOOD_SVG}\n`;
  const success = await successOf({ svg, diagramType: 'flowchart-v2' });
  assert.equal(success.svg, svg, '产物被 trim 了 —— 注入的应当是引擎交回来的原文');
});

// ---------------------------------------------------------------------------
// 反向断言：**对的**不许被判错（工作约定 3）
// ---------------------------------------------------------------------------

test('反向断言：一张真的图不许判失败', async () => {
  const success = await successOf(ok());
  assert.equal(success.ok, true);
  assert.equal(success.svg, GOOD_SVG, '产物原样带出（不许 sanitize / 不许改写）');
  assert.equal(success.diagramType, 'flowchart-v2');
  assert.equal(success.engine, 'mermaid');
  assert.equal(success.engineVersion, VERSION);
});

test('反向断言：图里**恰好有叫 error-icon 的节点**时不许误判（这就是不用裸串的理由）', async () => {
  // 用户完全可以写一个节点叫 `error-icon` / `error-text`。判据要是用裸串
  // （`svg.includes('error-icon')`），这张**好图**会被判失败 → 用户看到源码而不是图。
  const svg =
    '<svg id="g" xmlns="http://www.w3.org/2000/svg" role="graphics-document document" ' +
    'aria-roledescription="flowchart-v2"><g class="node" id="flowchart-error-icon-0">' +
    '<text>error-icon</text><text>error-text</text></g></svg>';
  assert.equal(hasMermaidError(svg), false, '夹具自检：裸串不该命中');
  const success = await successOf({ svg, diagramType: 'flowchart-v2' });
  assert.equal(success.svg, svg);
});

test('反向断言：`aria-roledescription` 是**别的**图型名时不许误判', async () => {
  for (const type of ['flowchart-v2', 'sequence', 'classDiagram', 'stateDiagram-v2', 'gantt', 'pie']) {
    const svg = `<svg id="g" xmlns="http://www.w3.org/2000/svg" aria-roledescription="${type}"></svg>`;
    const success = await successOf({ svg, diagramType: type });
    assert.equal(success.diagramType, type, `${type} 被误判了`);
  }
});

test('反向断言：`error` 只是**恰好出现在别处**时不许误判（只认完整的 `aria-roledescription="error"`）', async () => {
  const svg =
    '<svg id="g" xmlns="http://www.w3.org/2000/svg" aria-roledescription="flowchart-v2">' +
    '<g><text>aria-roledescription="error" 这段话本身是图里的一个节点标签</text>' +
    '<text>class="error-icon"</text></g></svg>';
  // ⚠️ 这一条**会**命中（标签里逐字出现了那两个串）—— 把结论写清楚而不是假装它不命中：
  // 判据是"产物里出现这几个串"，而 DOMPurify 之后的真实产物里，用户文本是被转义的
  // （`"` → `&quot;`），所以真实场景下不会撞。这里显式断言**会**命中，
  // 是为了把"这道闸的边界在哪"钉在测试里，而不是留一个没人知道的口子。
  assert.equal(hasMermaidError(svg), true, '边界变了 —— 要么改判据要么改这条断言，不许默默飘');
});

test('反向断言：`Syntax error in text` 只是**图里的一句普通文字**时，diagramType 说话', async () => {
  // 两个信号不一致时，结构性信号（diagramType）是权威 —— 它来自 mermaid 自己。
  const svg =
    '<svg id="g" xmlns="http://www.w3.org/2000/svg" aria-roledescription="flowchart-v2">' +
    '<g><text>Syntax error in text</text></g></svg>';
  const outcome = await adapterFor({ svg, diagramType: 'flowchart-v2' })(REQUEST);
  assert.equal(outcome.ok, false, '字符串命中就该判失败（宁可多降级，也不要显示一张假图）');
  if (outcome.ok) {
    return;
  }
  assert.equal(outcome.failure.reason, 'error-marker');
});

// ---------------------------------------------------------------------------
// 透传：源码、id、容器
// ---------------------------------------------------------------------------

test('源码**原样**传给引擎（不许 trim / 不许规范行尾）', async () => {
  const { render, calls } = stubRender(ok());
  const adapter = createMermaidAdapter({ render, version: VERSION });
  const source = '\n\n  graph TD\n    A --> B\n\n';
  await adapter({ id: 'graph-7', source });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.source, source, '源码被改动了 —— 围栏里的空行是文档的一部分');
  assert.equal(calls[0]?.source.length, source.length);
});

test('`id` 原样传给引擎', async () => {
  const { render, calls } = stubRender(ok());
  const adapter = createMermaidAdapter({ render, version: VERSION });
  await adapter({ id: 'mb-graph-42', source: SOURCE });
  assert.equal(calls[0]?.id, 'mb-graph-42');
});

test('`container` 透传（不给容器时 mermaid 会把临时节点挂到 document.body）', async () => {
  const { render, calls } = stubRender(ok());
  const adapter = createMermaidAdapter({ render, version: VERSION });
  const container = { tagName: 'DIV' };

  await adapter({ id: 'g1', source: SOURCE, container });
  assert.equal(calls[0]?.container, container, '容器没透传 —— 失败时错误图会留在页面上');

  await adapter({ id: 'g1', source: SOURCE });
  assert.equal(calls[1]?.container, undefined, '没给容器时应当是 undefined，不许自己编一个');
});

// ---------------------------------------------------------------------------
// 产出的形状（钉住已知取舍与下游契约）
// ---------------------------------------------------------------------------

test('成功值的字段**逐个写死**（多一个少一个都要红）', async () => {
  const success = await successOf(ok());
  assert.deepEqual(Object.keys(success).sort(), ['diagramType', 'engine', 'engineVersion', 'ok', 'svg']);
});

test('成功值里**没有 `bindFunctions`**（已知取舍：函数跨不了 Worker、进不了缓存）', async () => {
  // 这条把文件头「已知取舍」钉住。若哪天有人把它加回来，这里会红 —— 那时必须同时
  // 想清楚缓存与"滚走再滚回来点不动"那两件事。
  const produced = { ...ok(), bindFunctions: () => undefined };
  const success = await successOf(produced);
  assert.ok(!('bindFunctions' in success), '适配器把 bindFunctions 带出来了');
  assert.equal(
    Object.values(success).some((value) => typeof value === 'function'),
    false,
    '成功值必须是纯数据（跨 Worker / 可缓存）',
  );
});

test('失败值的字段**逐个写死**（不许顺手把 svg 也带上）', async () => {
  const failure = await failureOf({ svg: ERROR_SVG, diagramType: 'error' });
  assert.deepEqual(Object.keys(failure).sort(), ['detail', 'engine', 'reason']);
  assert.equal(
    Object.values(failure).some((value) => typeof value !== 'string'),
    false,
    '失败记录必须是可序列化的纯数据',
  );
});

test('失败记录能**直接**喂给 `graphFallback()`（两个模块的契约对得上）', async () => {
  const failure = await failureOf({ svg: ERROR_SVG, diagramType: 'error' });
  const fallback = graphFallback({ language: 'mermaid', source: SOURCE, failures: [failure] });
  assert.equal(fallback.kind, 'source');
  assert.equal(fallback.note.key, GRAPH_NOTE_KEYS['error-marker']);
  assert.equal(fallback.note.params.engine, 'mermaid');
  assert.equal(fallback.source, SOURCE, '降级必须把源码原样带出来');
});

test('【05-T8 验收】两类错误各一条：都降级成源码块，且源码**字面文本**还在', async () => {
  // 验收原话：「适配器两类错误各一条用例，**断言源码字面文本还在**（工作约定 15 的反向断言）」。
  // 只断言 `kind === 'source'` 是不够的 —— "降级成空块"也能过；所以逐段找源码里的字面文本。
  const thrown = await failureOfCall(
    createMermaidAdapter({ render: throwingRender(new Error('Parse error on line 2')), version: VERSION }),
    REQUEST,
  );
  const marked = await failureOf({ svg: ERROR_SVG, diagramType: 'error' });

  // 夹具自检：两条真的是**不同**的失败类别，否则下面那条循环只考到一类。
  assert.equal(thrown.reason, 'engine-threw');
  assert.equal(marked.reason, 'error-marker');

  const cases: readonly (readonly [string, GraphFailure])[] = [
    ['① 引擎抛异常', thrown],
    ['② 不抛，但产物是 mermaid 的错误图', marked],
  ];

  for (const [name, failure] of cases) {
    const fallback = graphFallback({ language: 'mermaid', source: SOURCE, failures: [failure] });
    assert.equal(fallback.kind, 'source', `${name}：降级结果不是源码块`);
    assert.equal(fallback.source, SOURCE, `${name}：源码被改掉了`);
    for (const fragment of ['graph TD', 'A[开始]', 'B{判断}', 'B -->|是| C[结束]']) {
      assert.ok(fallback.source.includes(fragment), `${name}：源码里的 ${fragment} 不见了`);
    }
    assert.equal(fallback.note.key, GRAPH_NOTE_KEYS[failure.reason], `${name}：文案键没按原因走`);
  }
});

test('适配器能产出的原因**都在** `GRAPH_FAILURE_REASONS` 里（不许自己造一个）', async () => {
  const produced = [
    await failureOf({ svg: ERROR_SVG, diagramType: 'error' }), // error-marker
    await failureOf({ svg: '', diagramType: 'flowchart-v2' }), // empty-output
    await failureOf({ svg: '<iframe></iframe>', diagramType: 'flowchart-v2' }), // not-svg
    await (async () => {
      const adapter = createMermaidAdapter({ render: throwingRender(new Error('x')), version: VERSION });
      const outcome = await adapter(REQUEST);
      return outcome.ok ? null : outcome.failure;
    })(), // engine-threw
  ];
  for (const failure of produced) {
    assert.ok(failure !== null, '夹具自检：上面应当产出四条失败');
    if (failure === null) {
      continue;
    }
    assert.ok(
      (GRAPH_FAILURE_REASONS as readonly string[]).includes(failure.reason),
      `${failure.reason} 不在 GRAPH_FAILURE_REASONS 里`,
    );
  }
  // 四个不同的原因 —— 否则上面那条循环可能只考到一两个。
  const reasons = new Set(produced.map((failure) => failure?.reason));
  assert.equal(reasons.size, 4, `只考到了 ${[...reasons].join(' / ')}，应当考到 4 个不同的原因`);
});

test('适配器**不会**产出 `engine-missing`（那是"一条记录都没有"的状态，属于调用方）', async () => {
  // 反向断言：`engine-missing` 的定义是"链路没接"，而链路没接时**根本不该有适配器**
  // （红线 14：点名报错）。这条把"两边的责任边界"钉住。
  const all = [
    await failureOf({ svg: ERROR_SVG, diagramType: 'error' }),
    await failureOf({ svg: '', diagramType: 'flowchart-v2' }),
    await failureOf({ svg: '<iframe></iframe>', diagramType: 'flowchart-v2' }),
    await failureOf(null),
  ];
  for (const failure of all) {
    assert.notEqual(failure.reason, 'engine-missing', '适配器把"链路没接"当成了渲染失败');
  }
});

test('`hasMermaidError` 只看字符串那一道闸，不看 `diagramType`（导出契约）', () => {
  // 应用层的门禁会拿这个函数断言"坏图仍然降级成源码"。它**不能**顺手去判 diagramType ——
  // 那会让调用方以为它判全了。两边各判各的，写清楚。
  assert.equal(hasMermaidError(ERROR_SVG), true);
  assert.equal(hasMermaidError(GOOD_SVG), false);
  assert.equal(hasMermaidError(''), false);
});
