/**
 * `graphViewport` 的测试。
 *
 * 这个函数只有两个职责，用例也分成两半：
 *
 * * **把量到的数原样（取整后）交给引擎** —— 它与缓存键吃的是同一份测量，
 *   所以"取整"必须与 `graphCacheKey` 同口径，否则"键按 800 存、图按 800.4 画"。
 * * **量不出来时兜底** —— 非有限、0、负数都来自真实布局状态（元素没进文档、
 *   `display: none`），是合法状态而不是程序错误，必须兜住。
 *
 * 另有一条**跨文件门禁**：兜底高度必须等于 `DEFAULT_BLOCK_METRICS.chartHeight`。
 * 那两个数描述同一件事（一块图在文档里占多高），分叉的症状是"每块图挂上时跳一下"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_BLOCK_METRICS } from '../blocks.ts';
import {
  GRAPH_FALLBACK_VIEWPORT,
  GRAPH_FALLBACK_VIEWPORT_FIELDS,
  graphViewport,
} from './viewport.ts';

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：一个正常的测量值确实被原样带出来', () => {
  const size = graphViewport({ width: 640, height: 480 });
  assert.deepEqual(size, { width: 640, height: 480 });
  // 与兜底值不同 —— 否则"走了兜底"这件事在断言里看不出来。
  assert.notDeepEqual(size, GRAPH_FALLBACK_VIEWPORT);
});

// ---------------------------------------------------------------------------
// 正常路径
// ---------------------------------------------------------------------------

test('小数取整，与 graphCacheKey 同一口径', () => {
  // `getBoundingClientRect()` 给的是小数。取整是杀掉亚像素抖动（`cache-key.ts` 头注）。
  assert.deepEqual(graphViewport({ width: 800.5, height: 360.4 }), { width: 801, height: 360 });
  // 0.5 向上（`Math.round` 的口径），写出来是为了让"哪天改成 `Math.floor`"会红。
  assert.deepEqual(graphViewport({ width: 800.5, height: 0.5 }), { width: 801, height: 1 });
});

test('已经是整数的值不会被改动（取整是幂等的）', () => {
  assert.deepEqual(graphViewport({ width: 1, height: 1 }), { width: 1, height: 1 });
  assert.deepEqual(graphViewport({ width: 1920, height: 1080 }), { width: 1920, height: 1080 });
});

// ---------------------------------------------------------------------------
// 兜底：逐维
// ---------------------------------------------------------------------------

test('宽度是 0 / 非有限 → 只兜底宽度，高度照旧', () => {
  assert.deepEqual(graphViewport({ width: 0, height: 300 }), {
    width: GRAPH_FALLBACK_VIEWPORT.width,
    height: 300,
  });
  assert.deepEqual(graphViewport({ width: Number.NaN, height: 300 }), {
    width: GRAPH_FALLBACK_VIEWPORT.width,
    height: 300,
  });
  assert.deepEqual(graphViewport({ width: Number.POSITIVE_INFINITY, height: 300 }), {
    width: GRAPH_FALLBACK_VIEWPORT.width,
    height: 300,
  });
});

test('高度是 0 / 非有限 → 只兜底高度，宽度照旧', () => {
  assert.deepEqual(graphViewport({ width: 500, height: 0 }), {
    width: 500,
    height: GRAPH_FALLBACK_VIEWPORT.height,
  });
  assert.deepEqual(graphViewport({ width: 500, height: Number.NaN }), {
    width: 500,
    height: GRAPH_FALLBACK_VIEWPORT.height,
  });
});

test('负数（`zoom.ts` 的入口守卫会夹成 0）→ 兜底', () => {
  assert.deepEqual(graphViewport({ width: -10, height: -20 }), GRAPH_FALLBACK_VIEWPORT);
});

test('两个维度都坏 → 整份兜底', () => {
  assert.deepEqual(graphViewport({ width: 0, height: 0 }), GRAPH_FALLBACK_VIEWPORT);
});

test('小于 0.5px 的容器**兜底**，不许把取整后的 0 交给引擎', () => {
  // 顺序陷阱：先判"量到了吗"再取整，`0.4` 会通过判据、然后变成 0 ——
  // 引擎收到 0 宽的画布只会画出一张退化图（或直接报错），而 §4.5 明令不许空白。
  // 判据必须是"**取整之后**仍然 > 0"。
  assert.deepEqual(graphViewport({ width: 0.4, height: 0.4 }), GRAPH_FALLBACK_VIEWPORT);
  // 0.5 取整成 1，是可用值 —— 它不该走兜底。
  assert.deepEqual(graphViewport({ width: 0.5, height: 0.5 }), { width: 1, height: 1 });
});

// ---------------------------------------------------------------------------
// 跨文件门禁
// ---------------------------------------------------------------------------

test('兜底高度必须等于 DEFAULT_BLOCK_METRICS.chartHeight', () => {
  // 兜底高度与图块骨架的估算高度描述的是同一件事。分叉的症状是
  // "骨架占 400、图按 360 画" ⇒ 每块图挂上时跳一下（`onHeightChange` 会报变化，
  // 虚拟化会修正 —— 但用户先看到了一次跳动）。
  assert.equal(
    GRAPH_FALLBACK_VIEWPORT.height,
    DEFAULT_BLOCK_METRICS.chartHeight,
    '改了其中一个没改另一个 —— 骨架占位与引擎画布会差一截，滚动时每块图都跳',
  );
});

test('兜底尺寸的字段表与对象本身对得上（门禁逐个比对时不会漏一个）', () => {
  assert.deepEqual(
    [...GRAPH_FALLBACK_VIEWPORT_FIELDS].sort(),
    Object.keys(GRAPH_FALLBACK_VIEWPORT).sort(),
    '字段表漏了一个 —— 拿它做门禁时那个字段就不被检查了',
  );
});

test('兜底尺寸是冻结的（它是被返回给多个调用方的共享值）', () => {
  assert.equal(Object.isFrozen(GRAPH_FALLBACK_VIEWPORT), true);
});
