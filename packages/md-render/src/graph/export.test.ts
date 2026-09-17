/**
 * 导出纯数据层的测试。
 *
 * 守的是"真机上那个下载文件名对不对"—— 那件事在真机上要**人去看**（而且每个
 * WebView 的下载行为都不一样），在这里是逐字符的断言。剩下的接线薄到看一眼就知道
 * 对不对，于是整条导出链路里唯一需要自动化守的就是这一份。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GRAPH_EXPORT_FORMATS,
  GRAPH_EXPORT_MIME,
  GRAPH_EXPORT_PREFIX,
  GRAPH_EXPORT_SCALE,
  graphExportFilename,
  graphExportRequest,
  graphRasterSize,
} from './export.ts';

/** 2026-09-16 13:05:07（本地时间）。月是 0-based，所以 8 = 九月。 */
const AT = new Date(2026, 8, 16, 13, 5, 7);

test('格式表：**按 §4.5 的工具条顺序**（矢量在前），且三张表的键**逐个一致**', () => {
  // 三张表分叉的症状很具体：`GRAPH_EXPORT_MIME[format]` 是 `undefined` 时
  // `new Blob([svg], { type: undefined })` **不报错**，只是产出一个 MIME 是
  // 空串的 blob —— 于是下载下来的文件没有类型，双击打不开。
  //
  // 顺序这条判据守的不是"好看"：`viewer.ts` 的 `buildBar` **遍历这个数组**建按钮，
  // 所以改这里的顺序 = 改界面上的按钮顺序。§4.5 那张图上写的是
  // `[ 导出 SVG ] [ 导出 PNG 2x ]`，而 T8d 第一版这里是 `['png','svg']`
  // （抄了 `GRAPH_ENGINES` 的"字典序、顺序不该影响判据"）—— 界面上于是反了。
  assert.deepEqual([...GRAPH_EXPORT_FORMATS], ['svg', 'png'], '格式表不是 §4.5 的工具条顺序');

  const keys = Object.keys(GRAPH_EXPORT_MIME).sort();
  assert.deepEqual(keys, [...GRAPH_EXPORT_FORMATS].sort(), 'MIME 表的键与格式表对不上');
  assert.deepEqual(
    Object.keys(GRAPH_EXPORT_SCALE).sort(),
    [...GRAPH_EXPORT_FORMATS].sort(),
    '倍率表的键对不上',
  );
});

test('MIME：SVG 是 `image/svg+xml`，PNG 是 `image/png`', () => {
  assert.equal(GRAPH_EXPORT_MIME.svg, 'image/svg+xml');
  assert.equal(GRAPH_EXPORT_MIME.png, 'image/png');
});

test('倍率：PNG 是 2（§4.5 的「导出 PNG 2x」），SVG 是 1', () => {
  // SVG 是矢量的，倍率对它没有意义。写成 1 而不是留空，是为了让这张表每个格式
  // 都有值 —— 否则调用方要为"不适用"多一个分支。
  assert.equal(GRAPH_EXPORT_SCALE.png, 2, 'PNG 不是 2x —— 高分屏上会明显发虚');
  assert.equal(GRAPH_EXPORT_SCALE.svg, 1);
});

test('文件名：前缀 + 本地时间 + 扩展名，月日时分秒都补零', () => {
  assert.equal(graphExportFilename('svg', AT), `${GRAPH_EXPORT_PREFIX}20260916-130507.svg`);
  assert.equal(graphExportFilename('png', AT), `${GRAPH_EXPORT_PREFIX}20260916-130507.png`);
});

test('文件名：**读的是传进来的时间**，不是时钟（否则这个函数不可测）', () => {
  const other = new Date(2026, 0, 2, 3, 4, 5);

  assert.equal(
    graphExportFilename('svg', AT),
    graphExportFilename('svg', AT),
    '同一个时间点两次调用给出了不同的名字 —— 这个函数读了时钟',
  );
  assert.equal(graphExportFilename('svg', other), `${GRAPH_EXPORT_PREFIX}20260102-030405.svg`);
  assert.notEqual(graphExportFilename('svg', AT), graphExportFilename('svg', other));
});

test('文件名：扩展名跟着格式走（两种格式同名会让下载互相覆盖）', () => {
  const svg = graphExportFilename('svg', AT);
  const png = graphExportFilename('png', AT);

  assert.ok(svg.endsWith('.svg'), `SVG 的扩展名不对：${svg}`);
  assert.ok(png.endsWith('.png'), `PNG 的扩展名不对：${png}`);
  assert.notEqual(svg, png);
  assert.equal(svg.slice(0, -4), png.slice(0, -4), '两种格式只有扩展名该不同');
});

test('导出请求：倍率与文件名都按格式算好，产物与尺寸原样带过', () => {
  const payload = { svg: '<svg viewBox="0 0 800 360"></svg>', content: { width: 800, height: 360 } };

  const svg = graphExportRequest(payload, 'svg', AT);
  assert.equal(svg.format, 'svg');
  assert.equal(svg.scale, 1);
  assert.equal(svg.filename, `${GRAPH_EXPORT_PREFIX}20260916-130507.svg`);
  assert.equal(svg.svg, payload.svg, '产物不是原样带过');
  assert.deepEqual(svg.content, { width: 800, height: 360 });

  const png = graphExportRequest(payload, 'png', AT);
  assert.equal(png.scale, 2, 'PNG 的倍率没按 2x 算 —— 画布会开成 1x');
  assert.equal(png.filename, `${GRAPH_EXPORT_PREFIX}20260916-130507.png`);
  assert.equal(png.svg, payload.svg, '两种格式拿到的必须是同一份产物字符串');
});

test('导出请求：`content` 是**传进来的那个对象**（不拷贝、不兜底）', () => {
  // 这一层不做归一化：尺寸的归一化在 `graph/viewport.ts` 与 `zoom.ts` 里已经做过
  // 一次，这里再兜一次就是**第二份口径** —— 而两份口径分叉时，"PNG 画布开成
  // 800×360 还是 801×361"会取决于走的是哪条路，且没人会去比对。
  const content = { width: 0, height: 0 };
  const request = graphExportRequest({ svg: '', content }, 'png', AT);

  assert.equal(request.content, content, '这一层不该拷贝尺寸对象');
  assert.deepEqual(request.content, { width: 0, height: 0 }, '这一层不该替调用方兜底');
});

// ── 画布尺寸：宿主唯一**不该**自己算的东西 ─────────────────────────────────

test('graphRasterSize：固有尺寸 × 倍率（2x 就是两倍）', () => {
  assert.deepEqual(graphRasterSize({ width: 800, height: 360 }, 2), { width: 1600, height: 720 });
  assert.deepEqual(graphRasterSize({ width: 800, height: 360 }, 1), { width: 800, height: 360 });
});

test('graphRasterSize：**先取整再判可用**（与 `viewport.ts` 同一口径）', () => {
  // 反过来的话，`0.4 × 2 = 0.8` 会通过判据然后被取整成 0 —— 而 `canvas.width = 0`
  // 在真机上会让 `toBlob` 交回 `null`，表现是"点导出没反应"。
  assert.deepEqual(graphRasterSize({ width: 0.4, height: 0.4 }, 2), { width: 1, height: 1 });
  assert.deepEqual(graphRasterSize({ width: 0.5, height: 0.5 }, 1), { width: 1, height: 1 });
  assert.deepEqual(graphRasterSize({ width: 800.4, height: 360.6 }, 1), { width: 800, height: 361 });
});

test('graphRasterSize：非有限 / 负数 / 0 一律落到 1（画布不能是 0 宽）', () => {
  assert.deepEqual(graphRasterSize({ width: Number.NaN, height: Number.POSITIVE_INFINITY }, 2), {
    width: 1,
    height: 1,
  });
  assert.deepEqual(graphRasterSize({ width: -800, height: -360 }, 2), { width: 1, height: 1 });
  // 产物没有 viewBox 时 `paint.ts` 给的就是 `{0,0}` —— 1×1 是**事实**，
  // 编一个 800×360 只会让用户以为导出成功了（见 `graphRasterSize` 的注）。
  assert.deepEqual(graphRasterSize({ width: 0, height: 0 }, 2), { width: 1, height: 1 });
});

test('导出请求：`raster` 已经按倍率算好（宿主不该再乘一次）', () => {
  const content = { width: 800, height: 360 };

  const svg = graphExportRequest({ svg: '<svg/>', content }, 'svg', AT);
  assert.deepEqual(svg.raster, { width: 800, height: 360 }, 'SVG 的倍率是 1，画布应与固有尺寸相同');

  const png = graphExportRequest({ svg: '<svg/>', content }, 'png', AT);
  assert.deepEqual(png.raster, { width: 1600, height: 720 }, 'PNG 的画布没按 2x 开');
  assert.equal(png.raster.width, content.width * png.scale, '`raster` 与 `scale` 分叉了');
});
