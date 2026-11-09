/**
 * 表格 → 图表纯数据层（T10d）的测试。
 *
 * 守的全是"不报错"的坏法：类目轴/系列搬错列、藏列没跟着投影、空单元格画成 0、
 * 文本列混进 series 画出一堆空图元、围栏 JSON 进不了图块管线。
 * 最后一条用**真 echarts@6.1.0 SSR** 把生成的 option 真渲染成 SVG ——
 * 证明这份 option 不是"看起来对"，而是引擎真的吃得下（`graph/echarts.test.ts` 同款）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { element, text } from '../node.ts';
import { parseGraphConfig } from '../graph/config.ts';
import { createEChartsAdapter } from '../graph/echarts.ts';
import { readTableNode, type TableModel } from './model.ts';
import { allColumnsVisible, type ColumnVisibility } from './visibility.ts';
import {
  CHART_TYPES,
  chartFenceSource,
  tableChartOption,
} from './chart.ts';

/** 手造一张表（与 visibility.test.ts 的 gridOf 同款）。 */
function gridOf(rows: readonly (readonly string[])[], headers: readonly string[]): TableModel {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, headers.map((h) => element('th', {}, [text(h)])))]),
    element('tbody', {}, rows.map((cells) => element('tr', {}, cells.map((c) => element('td', {}, [text(c)]))))),
  ]);
  const model = readTableNode(node);
  assert.ok(model !== null, '前置：手造的表应该能读出模型');
  return model;
}

const SAMPLE = (): TableModel =>
  gridOf(
    [
      ['一月', '10', '2'],
      ['二月', '20', '4'],
      ['三月', '30', '6'],
    ],
    ['月份', '销量', '利润'],
  );

const vis = (model: TableModel): ColumnVisibility => allColumnsVisible(model.columnCount);

test('类目轴 = 首个可见列的表体文字；系列 = 其余数值列（名字取表头）', () => {
  const model = SAMPLE();
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.deepEqual(out.option.xAxis, { type: 'category', data: ['一月', '二月', '三月'] });
  assert.deepEqual(out.option.yAxis, { type: 'value' });
  assert.deepEqual(
    out.option.series.map((s) => [s.name, s.type, s.data]),
    [
      ['销量', 'bar', [10, 20, 30]],
      ['利润', 'bar', [2, 4, 6]],
    ],
  );
});

test('藏掉一个数值列 ⇒ 它不进 series（选列口径 = 复用列显隐）', () => {
  const model = SAMPLE();
  const visibility: ColumnVisibility = [true, true, false]; // 藏"利润"
  const out = tableChartOption(model, visibility);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.deepEqual(out.option.series.map((s) => s.name), ['销量']);
  assert.deepEqual(out.sourceColumns, [0, 1]);
});

test('藏掉首列 ⇒ 类目轴换成下一个可见列（首列口径跟着投影走）', () => {
  const model = SAMPLE();
  const visibility: ColumnVisibility = [false, true, true]; // 藏"月份"
  const out = tableChartOption(model, visibility);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  // 投影后首列 = 源码"销量"（数值），它作类目轴；"利润"作系列。
  assert.deepEqual(out.option.xAxis.data, ['10', '20', '30']);
  assert.deepEqual(out.option.series.map((s) => s.name), ['利润']);
  assert.deepEqual(out.sourceColumns, [1, 2]);
});

test('非首列的文本列不进 series（只收数值列）', () => {
  const model = gridOf(
    [
      ['一月', '备注甲', '10'],
      ['二月', '备注乙', '20'],
    ],
    ['月份', '备注', '销量'],
  );
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.deepEqual(out.option.series.map((s) => s.name), ['销量']);
});

test('空单元格 ⇒ null（不是 0，不凭空造谷值）', () => {
  const model = gridOf(
    [
      ['一月', '10'],
      ['二月', ''],
      ['三月', '30'],
    ],
    ['月份', '销量'],
  );
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, true);
  if (!out.ok) return;
  const first = out.option.series[0];
  assert.ok(first !== undefined);
  assert.deepEqual(first.data, [10, null, 30]);
});

test('列全藏 ⇒ normalize 至少留首列 ⇒ 只剩类目轴 ⇒ no-numeric-series', () => {
  // ⚠️ 不是 no-visible-columns：normalizeVisibility 有"至少留一列"兜底，
  // 全藏时首列仍可见。只剩类目轴、没有数值系列，故 no-numeric-series。
  const model = SAMPLE();
  const out = tableChartOption(model, [false, false, false]);
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, 'no-numeric-series');
});

test('表体没有行 ⇒ no-rows', () => {
  const model = gridOf([], ['月份', '销量']);
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, 'no-rows');
});

test('除类目轴外没有数值列 ⇒ no-numeric-series', () => {
  const model = gridOf(
    [
      ['一月', '甲'],
      ['二月', '乙'],
    ],
    ['月份', '备注'],
  );
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, 'no-numeric-series');
});

test('图表类型两种都支持，line 真的进 series.type', () => {
  assert.deepEqual(CHART_TYPES, ['bar', 'line']);
  const model = SAMPLE();
  for (const type of CHART_TYPES) {
    const out = tableChartOption(model, vis(model), type);
    assert.equal(out.ok, true);
    if (!out.ok) continue;
    assert.ok(out.option.series.every((s) => s.type === type));
  }
});

test('围栏源是 ```echarts，内层 JSON 与 option 逐字往返', () => {
  const model = SAMPLE();
  const out = tableChartOption(model, vis(model));
  assert.equal(out.ok, true);
  if (!out.ok) return;
  const fence = chartFenceSource(out.option);
  assert.ok(fence.startsWith('```echarts\n'), '围栏语言必须是规范名 echarts');
  assert.ok(fence.endsWith('\n```'));
  const inner = fence.slice('```echarts\n'.length, -'\n```'.length);
  assert.deepEqual(JSON.parse(inner), out.option);
  // 内层 JSON 必须能进图块管线的严格 JSON 解析（不是"看起来像 JSON"）。
  assert.equal(parseGraphConfig(inner).ok, true);
});

test('⚠️ 真 echarts SSR：生成的 option 真的渲染成 SVG（引擎吃得下）', async () => {
  const model = SAMPLE();
  const out = tableChartOption(model, vis(model), 'line');
  assert.equal(out.ok, true);
  if (!out.ok) return;

  // 动态 import：只有这一条用例需要真引擎（与 graph/echarts.test.ts 同款）。
  const echarts = await import('echarts');
  const render = async (config: unknown, viewport: { width: number; height: number }) => {
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: viewport.width,
      height: viewport.height,
    });
    chart.setOption(config as never);
    const svg = chart.renderToSVGString();
    chart.dispose();
    return { svg };
  };
  const adapter = createEChartsAdapter({ render, version: echarts.version });
  const outcome = await adapter({
    id: 't10d-chart',
    source: JSON.stringify(out.option),
    viewport: { width: 400, height: 300 },
  });
  assert.equal(outcome.ok, true, `真引擎应渲染成功：${JSON.stringify(outcome)}`);
  if (!outcome.ok) return;
  assert.ok(outcome.svg.trimStart().startsWith('<svg'));
  assert.ok(outcome.svg.includes('viewBox'));
});