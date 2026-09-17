/**
 * ECharts 适配器的测试。
 *
 * 与 `mermaid.test.ts` 同款结构（夹具自检 → 注入守卫 → 失败分类 → 反向断言 →
 * 契约形状 → 降级闭环），但重点不同：**这个引擎能在裸 Node 里真跑**，
 * 所以最后有一组**用真 `echarts@6.1.0`** 的集成用例。那组用例是本文件里
 * 唯一能证明"适配器与真实引擎对得上"的东西 —— 其余的用例都只是"与假引擎对得上"。
 *
 * 另一处与 mermaid 不同的重点：**`bad-config` 那一道闸**。图表围栏的配置要过
 * `JSON.parse`（安全决策，见 `config.ts` 头注），而"配置读不出来"发生在
 * **调引擎之前** —— 用例要钉住"那时一个引擎调用都没发生"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createEChartsAdapter,
  ECHARTS_ENGINE,
  ECHARTS_OUTPUT_MARKER,
  type EChartsAdapter,
  type EChartsRender,
} from './echarts.ts';
import { GRAPH_FAILURE_REASONS, graphFallback, type GraphFailure } from './fallback.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 一个合法产物（形状照实测的 ECharts SSR 输出）。 */
const GOOD_SVG =
  '<svg width="400" height="300" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">' +
  '<rect width="400" height="300" x="0" y="0" fill="none"></rect>' +
  '<path d="M60 220.5L360 220.5" fill="none" stroke="#54555a"></path>' +
  '</svg>';

/**
 * 一份合法配置 —— **真能画出来的那种**。
 *
 * ⚠️ 它必须带上 `xAxis` / `yAxis`：ECharts 对 `bar` 系列会拿默认的 `xAxisIndex: 0`
 * 去查轴，缺了就抛 `xAxis "0" not found`（实测）。少这一层的话，这份夹具在假引擎
 * 上照旧"能用"（假引擎不看内容），但一喂给真引擎就失败 —— 而它的名字叫 `GOOD`，
 * 那种分叉会让下一个人以为"是适配器坏了"。
 */
const GOOD_SOURCE = JSON.stringify({
  xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed'] },
  yAxis: { type: 'value' },
  series: [{ type: 'bar', data: [120, 200, 150] }],
});

/** 一个能用的画布尺寸。 */
const VIEWPORT = { width: 400, height: 300 } as const;

/**
 * 造一个"交回固定产物"的假引擎，并把每次调用记下来。
 *
 * 记调用是必要的：好几条用例要断言"**没有**调引擎"（`bad-config`、`id` 写错），
 * 而那件事不记就看不出来。
 */
function fakeEngine(produced: unknown): { render: EChartsRender; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    render: async (config, viewport) => {
      calls.push([config, viewport]);
      return produced as { svg: string };
    },
  };
}

/** 造一个"必定 reject"的假引擎。 */
function throwingEngine(message: string): EChartsRender {
  return async () => {
    throw new Error(message);
  };
}

/** 跑一次，断言**判失败**，返回那条失败记录。 */
async function expectFailure(
  adapter: EChartsAdapter,
  input: { id?: string; source?: string; viewport?: { width: number; height: number } } = {},
): Promise<GraphFailure> {
  const outcome = await adapter({
    id: input.id ?? 'mb-graph-b0',
    source: input.source ?? GOOD_SOURCE,
    viewport: input.viewport ?? VIEWPORT,
  });
  assert.equal(outcome.ok, false, '这次本该判失败');
  if (outcome.ok) {
    throw new Error('不可达');
  }
  return outcome.failure;
}

/** 跑一次，断言**成功**，返回那个成功值。 */
async function expectSuccess(adapter: EChartsAdapter, source = GOOD_SOURCE) {
  const outcome = await adapter({ id: 'mb-graph-b0', source, viewport: VIEWPORT });
  assert.equal(outcome.ok, true, '这次本该成功');
  if (!outcome.ok) {
    throw new Error('不可达');
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：好产物以 `<svg` 开头、不是空串', () => {
  assert.ok(GOOD_SVG.trimStart().startsWith('<svg'));
  assert.ok(GOOD_SVG.trim() !== '');
});

test('夹具自检：合法配置真的能过 `parseGraphConfig`', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(calls.length, 1, '夹具配置没走到引擎 —— 下面的用例会因为错误的原因通过');
});

test('夹具自检：输出标记与实测一致（写死，改宽就红）', () => {
  // 工作约定 18：测试引用常量时，常量的值要另写死一次 —— 否则"把标记改宽"
  // （比如改成 `<`）不会有任何用例红。
  assert.equal(ECHARTS_OUTPUT_MARKER, '<svg');
  assert.equal(ECHARTS_ENGINE, 'echarts');
});

// ---------------------------------------------------------------------------
// 注入守卫
// ---------------------------------------------------------------------------

test('注入的不是函数 → 建的时候当场抛（红线 14：点名报错）', () => {
  assert.throws(
    () => createEChartsAdapter({ render: undefined as unknown as EChartsRender, version: '6.1.0' }),
    TypeError,
  );
  assert.throws(
    () => createEChartsAdapter({ render: {} as unknown as EChartsRender, version: '6.1.0' }),
    TypeError,
  );
});

test('版本号空 / 只有空白 / 不是字符串 → 当场抛（它进缓存键）', () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  for (const version of ['', '   ', undefined as unknown as string, 6 as unknown as string]) {
    assert.throws(
      () => createEChartsAdapter({ render, version }),
      TypeError,
      `版本号 ${JSON.stringify(version)} 本该被拒`,
    );
  }
});

test('适配器把版本号**挂在函数上**（缓存先查后渲染，渲染**之前**就得拿到它）', () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  assert.equal(adapter.version, '6.1.0');
});

test('适配器上的 `version` 与成功值里的 `engineVersion` 是**同一个值**', async () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  const success = await expectSuccess(adapter);
  assert.equal(success.engineVersion, adapter.version);
});

test('`id` 空 / 只有空白 / 不是字符串 → 抛（不是降级：这是调用方的错）', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  for (const id of ['', '   ', undefined as unknown as string]) {
    await assert.rejects(
      adapter({ id, source: GOOD_SOURCE, viewport: VIEWPORT }),
      TypeError,
      `id ${JSON.stringify(id)} 本该被拒`,
    );
  }
  assert.equal(calls.length, 0, '`id` 写错时引擎还是被调了 —— 判据应当在调引擎之前');
});

test('画布尺寸非有限 / 非正 → 抛（它的唯一来源是 `graphViewport()`）', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  const bad = [
    { width: 0, height: 300 },
    { width: 400, height: 0 },
    { width: Number.NaN, height: 300 },
    { width: 400, height: Number.POSITIVE_INFINITY },
    { width: -1, height: 300 },
  ];
  for (const viewport of bad) {
    await assert.rejects(
      adapter({ id: 'mb-graph-b0', source: GOOD_SOURCE, viewport }),
      TypeError,
      `${JSON.stringify(viewport)} 本该被拒`,
    );
  }
  assert.equal(calls.length, 0, '尺寸写错时引擎还是被调了 —— 判据应当在调引擎之前');
});

// ---------------------------------------------------------------------------
// bad-config：唯一一条"调引擎之前"的失败
// ---------------------------------------------------------------------------

test('配置不是合法 JSON → `bad-config`，且**一个引擎调用都没发生**', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });

  const failure = await expectFailure(adapter, { source: '{ 这不是 JSON }' });
  assert.equal(failure.reason, 'bad-config');
  assert.equal(failure.engine, 'echarts');
  assert.equal(calls.length, 0, 'JSON 都没读懂就调了引擎 —— 报出来会是"xAxis not found"，方向全错');
});

test('顶层不是对象 / 是空对象 → `bad-config`', async () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  for (const source of ['[]', 'null', '42', '"x"', '{}']) {
    const failure = await expectFailure(adapter, { source });
    assert.equal(failure.reason, 'bad-config', `${source} 本该判 bad-config`);
  }
});

test('围栏是空的 → `bad-config`，detail 说的是"没有内容"', async () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  const failure = await expectFailure(adapter, { source: '   \n  ' });
  assert.equal(failure.reason, 'bad-config');
  assert.match(failure.detail, /没有内容/);
});

test('配置里写函数 → `bad-config`（`JSON.parse` 挡的，这就是"不做表达式"那条边界）', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  const failure = await expectFailure(adapter, {
    source: '{"tooltip":{"formatter":function(a){return a}}}',
  });
  assert.equal(failure.reason, 'bad-config');
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// engine-threw
// ---------------------------------------------------------------------------

test('引擎 reject → `engine-threw`，异常消息原样带出', async () => {
  const adapter = createEChartsAdapter({
    render: throwingEngine('xAxis "0" not found'),
    version: '6.1.0',
  });
  const failure = await expectFailure(adapter);
  assert.equal(failure.reason, 'engine-threw');
  assert.equal(failure.detail, 'xAxis "0" not found');
});

test('引擎 reject 一个**非 Error** → 也是 `engine-threw`，detail 是 `String(x)`', async () => {
  const adapter = createEChartsAdapter({
    render: async () => {
      throw 'xAxis "0" not found';
    },
    version: '6.1.0',
  });
  const failure = await expectFailure(adapter);
  assert.equal(failure.reason, 'engine-threw');
  assert.equal(failure.detail, 'xAxis "0" not found');
});

test('适配器**不把渲染失败抛出去**（调用方不需要 try —— 一抛就丢原因）', async () => {
  const adapter = createEChartsAdapter({ render: throwingEngine('炸了'), version: '6.1.0' });
  const outcome = await adapter({ id: 'mb-graph-b0', source: GOOD_SOURCE, viewport: VIEWPORT });
  assert.equal(outcome.ok, false);
});

// ---------------------------------------------------------------------------
// 产物形态
// ---------------------------------------------------------------------------

test('引擎返回的不是对象 → `not-svg`（点明拿到的是什么）', async () => {
  for (const produced of [null, undefined, 'svg 字符串', 42]) {
    const { render } = fakeEngine(produced);
    const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
    assert.equal(failure.reason, 'not-svg', `${String(produced)} 本该判 not-svg`);
  }
});

test('产物不是字符串 → `not-svg`（点明拿到了什么）', async () => {
  const { render } = fakeEngine({ svg: 42 });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(failure.reason, 'not-svg');
  assert.match(failure.detail, /number/);
});

test('空串与纯空白 → `empty-output`（"渲染器忘了 return"那一类）', async () => {
  for (const svg of ['', '   ', '\n\t ']) {
    const { render } = fakeEngine({ svg });
    const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
    assert.equal(failure.reason, 'empty-output', `${JSON.stringify(svg)} 本该判 empty-output`);
  }
});

test('空输出**优先于**形态判定（空串两条都命中，要报最具体的那条）', async () => {
  const { render } = fakeEngine({ svg: '' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(failure.reason, 'empty-output');
  assert.notEqual(failure.reason, 'not-svg');
});

test('`renderer` 不是 svg（交回 canvas / 别的包装）→ `not-svg`', async () => {
  const { render } = fakeEngine({ svg: '<canvas width="400" height="300"></canvas>' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(failure.reason, 'not-svg');
  assert.match(failure.detail, /canvas/, 'detail 里要点明"renderer 不是 svg"这条线索');
});

test('前导空白不算形态错（合法产物前面有空行也要过）', async () => {
  const { render } = fakeEngine({ svg: `\n\n  ${GOOD_SVG}` });
  const success = await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(success.svg, `\n\n  ${GOOD_SVG}`, '产物被改写了 —— 缓存里存的与界面上挂的会不是同一份');
});

// ---------------------------------------------------------------------------
// 反向断言
// ---------------------------------------------------------------------------

test('反向断言：一张真的图不许判失败', async () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const success = await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(success.engine, 'echarts');
  assert.equal(success.svg, GOOD_SVG);
});

test('反向断言：图里**恰好有叫 error 的系列**时不许误判（这个引擎没有错误标记那道闸）', async () => {
  // 这一条守的是"**刻意不做**的事"：照着 mermaid 抄一道"扫错误标记"的闸，
  // 会把用户图里一个叫 `error` 的系列名判成失败。ECharts 不画错误图
  // （实测：坏配置要么抛、要么画坐标轴），所以那道闸在这里挡的是不存在的路径。
  const svgWithErrorWords =
    '<svg viewBox="0 0 400 300"><text>error</text>' +
    '<path class="error-icon"></path><text>Syntax error in text</text></svg>';
  const { render } = fakeEngine({ svg: svgWithErrorWords });
  const success = await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(success.svg, svgWithErrorWords);
});

// ---------------------------------------------------------------------------
// 传给引擎的东西
// ---------------------------------------------------------------------------

test('配置**解析后**传给引擎（不是原始字符串）', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.equal(calls.length, 1);
  // 这里**逐个写死**而不是 `JSON.parse(GOOD_SOURCE)`：后者会让"适配器把配置改了
  // 一个字段"（比如把 `xAxis` 吃掉）静默通过 —— 而那正是这一层最该防的改写。
  assert.deepEqual(calls[0]?.[0], {
    xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed'] },
    yAxis: { type: 'value' },
    series: [{ type: 'bar', data: [120, 200, 150] }],
  });
});

test('画布尺寸**原样**传给引擎（适配器不自己算、不自己兜底）', async () => {
  const { render, calls } = fakeEngine({ svg: GOOD_SVG });
  const adapter = createEChartsAdapter({ render, version: '6.1.0' });
  await adapter({ id: 'mb-graph-b0', source: GOOD_SOURCE, viewport: { width: 801, height: 360 } });
  assert.deepEqual(calls[0]?.[1], { width: 801, height: 360 });
});

// ---------------------------------------------------------------------------
// 契约形状
// ---------------------------------------------------------------------------

test('成功值的字段**逐个写死**（多一个少一个都要红）', async () => {
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const success = await expectSuccess(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.deepEqual(Object.keys(success).sort(), ['engine', 'engineVersion', 'ok', 'svg']);
});

test('失败值的字段**逐个写死**（不许顺手把 svg 也带上）', async () => {
  const { render } = fakeEngine({ svg: '' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.deepEqual(Object.keys(failure).sort(), ['detail', 'engine', 'reason']);
});

test('失败记录能**直接**喂给 `graphFallback()`（两个模块的契约对得上）', async () => {
  const { render } = fakeEngine({ svg: '' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  const fallback = graphFallback({ language: 'echarts', source: GOOD_SOURCE, failures: [failure] });
  assert.equal(fallback.kind, 'source');
  assert.equal(fallback.source, GOOD_SOURCE, '降级要**主动写回源码**（红线 14）');
  assert.equal(fallback.note.params.engine, 'echarts');
});

test('【05-T8 验收】配置读不出来 → 降级成源码块，且源码**字面文本**还在', async () => {
  const source = '{ 这不是 JSON }';
  const { render } = fakeEngine({ svg: GOOD_SVG });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }), {
    source,
  });
  const fallback = graphFallback({ language: 'echarts', source, failures: [failure] });

  assert.equal(fallback.kind, 'source');
  assert.equal(fallback.language, 'echarts');
  // 反向断言：没有它，"降级成空块"也能全绿。
  assert.equal(fallback.source, source);
  assert.ok(fallback.source.includes('这不是 JSON'), '源码的字面文本必须还在');
  assert.equal(fallback.note.key, 'graph.note.badConfig');
});

test('适配器能产出的原因**都在** `GRAPH_FAILURE_REASONS` 里（不许自己造一个）', async () => {
  const cases: Array<{ render: EChartsRender; source?: string }> = [
    { render: fakeEngine({ svg: GOOD_SVG }).render, source: '{ 坏' },
    { render: throwingEngine('炸了') },
    { render: fakeEngine({ svg: '' }).render },
    { render: fakeEngine({ svg: 42 }).render },
    { render: fakeEngine('不是对象').render },
  ];
  const seen = new Set<string>();
  for (const item of cases) {
    const failure = await expectFailure(
      createEChartsAdapter({ render: item.render, version: '6.1.0' }),
      item.source === undefined ? {} : { source: item.source },
    );
    seen.add(failure.reason);
    assert.ok(
      (GRAPH_FAILURE_REASONS as readonly string[]).includes(failure.reason),
      `${failure.reason} 不在 GRAPH_FAILURE_REASONS 里`,
    );
  }
  // 夹具自检：这些用例真的覆盖了多条原因，不是全落进同一个。
  assert.ok(seen.size >= 4, `只覆盖了 ${seen.size} 条原因，夹具太窄`);
});

test('适配器**不会**产出 `engine-missing`（那是"一条记录都没有"，属于调用方）', async () => {
  const { render } = fakeEngine({ svg: '' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.notEqual(failure.reason, 'engine-missing');
});

test('适配器**不会**产出 `error-marker`（实测：ECharts 没有错误标记路径）', async () => {
  // 见 `echarts.ts` 文件头 §2。这一条是"刻意留空"的守卫：
  // 哪天有人照着 mermaid 补一道"扫错误标记"的闸，它就会开始产出 error-marker，
  // 而这条断言会红 —— 那时该做的是回去读 ECharts 的产物，不是改这条断言。
  const { render } = fakeEngine({ svg: '' });
  const failure = await expectFailure(createEChartsAdapter({ render, version: '6.1.0' }));
  assert.notEqual(failure.reason, 'error-marker');
});

// ---------------------------------------------------------------------------
// 真引擎集成（这个引擎能在裸 Node 里跑，所以这条能自动化）
// ---------------------------------------------------------------------------

test('【真引擎】ECharts 的 SSR 通路能出带 viewBox 的 SVG，适配器判成功', async () => {
  // 动态 import：只有这一条用例需要真引擎，其余全用假引擎 —— 让套件的启动
  // 不为它买单（echarts 的 ESM 入口不小）。
  const echarts = await import('echarts');

  const render: EChartsRender = async (config, viewport) => {
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: viewport.width,
      height: viewport.height,
    });
    try {
      chart.setOption(config as Record<string, unknown>);
      return { svg: chart.renderToSVGString() };
    } finally {
      // 注入方的契约：必须回收（不回收每块图泄漏一个实例，而"800 张图"是正常输入）。
      chart.dispose();
    }
  };

  const adapter = createEChartsAdapter({ render, version: echarts.version });

  const outcome = await adapter({ id: 'mb-graph-b0', source: GOOD_SOURCE, viewport: { width: 400, height: 300 } });
  assert.equal(outcome.ok, true, '真引擎的产物没通过适配器 —— 判据与引擎对不上');
  if (!outcome.ok) {
    throw new Error('不可达');
  }
  assert.equal(outcome.engineVersion, echarts.version);
  assert.ok(outcome.svg.trimStart().startsWith('<svg'));
  // `viewBox` 是 Viewer「适应窗口」的输入（`view-box.ts`）。它缺席的话
  // 打开 Viewer 会退回"100% 居中"而不是适应窗口 —— 而这条对图表围栏天然成立。
  assert.match(outcome.svg, /viewBox="0 0 400 300"/, '产物的 viewBox 与请求的画布不一致');
});

test('【真引擎】坏配置真的会抛（实测结论的守卫：主要失败路径是 engine-threw）', async () => {
  const echarts = await import('echarts');
  const render: EChartsRender = async (config, viewport) => {
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: viewport.width,
      height: viewport.height,
    });
    try {
      chart.setOption(config as Record<string, unknown>);
      return { svg: chart.renderToSVGString() };
    } finally {
      chart.dispose();
    }
  };
  const adapter = createEChartsAdapter({ render, version: echarts.version });

  // `xAxis` 是个字符串 —— 实测抛 `xAxis "0" not found`。
  const outcome = await adapter({
    id: 'mb-graph-b0',
    source: '{"xAxis":"not-an-object","series":[{"type":"bar","data":[1]}]}',
    viewport: { width: 400, height: 300 },
  });
  assert.equal(outcome.ok, false, '坏配置没被判失败 —— 实测里它是抛异常的');
  if (outcome.ok) {
    throw new Error('不可达');
  }
  assert.equal(outcome.failure.reason, 'engine-threw');
  assert.ok(outcome.failure.detail.length > 0, 'detail 空了 —— 排查线索没了');
});
