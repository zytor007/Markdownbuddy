/**
 * 缩放 / 平移状态机的测试。
 *
 * 四组：
 *
 * 1. **夹取**：缩放在 `[MIN, MAX]` 内；内容比容器小时居中、大时不许拖出视野外。
 * 2. **"适应窗口" vs "100%"**：前者撑满（小图会放大），后者 scale 恒为 1 居中。
 * 3. **锚点不动**：缩放围绕光标那一点，那一点要留在原地 —— 否则放大三次之后
 *    用户找不到刚才看的地方。触到夹取边界时以边界为准（这是**有意的**让步，
 *    单独一条用例写清楚）。
 * 4. **出口守卫**（最重要）：把 `NaN` / `±Infinity` 喂进**每一个**公开函数的
 *    **每一个**数值参数，返回值必须是三个有限数。
 *
 * 第 4 条守的是一类特别难受的故障：`NaN` 写进 `transform` 之后元素**整个消失**，
 * 而控制台一片安静。本项目已经因为"`Math.min(1, Math.max(0, NaN))` 还是 `NaN`"
 * 吃过一次同类的亏（`docs/04` §十）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clampGraphScale,
  clampGraphView,
  DEFAULT_GRAPH_SCALE,
  fitGraphView,
  graphTransform,
  IDENTITY_GRAPH_VIEW,
  isFiniteGraphView,
  MAX_GRAPH_SCALE,
  MIN_GRAPH_SCALE,
  normalizeGraphSize,
  panGraphView,
  resetGraphView,
  zoomGraphView,
  type GraphSize,
  type GraphView,
} from './zoom.ts';

/** 常用尺寸。 */
const BIG_CONTENT: GraphSize = { width: 1600, height: 1200 };
const SMALL_CONTENT: GraphSize = { width: 400, height: 300 };
const BOX: GraphSize = { width: 800, height: 600 };

/** 断言一个视图是三个有限数，并且顺手证明它没被序列化成 `null`。 */
function assertFiniteView(view: GraphView, label: string): void {
  assert.ok(isFiniteGraphView(view), `${label}：视图不是三个有限数 —— ${JSON.stringify(view)}`);
  // `JSON.stringify(NaN)` 是 `null`。上面那条已经挡住了 NaN，这条是给读的人看的
  // 第二道网：报错信息里出现 `null` 就等于说"这儿有个 NaN"。
  assert.doesNotMatch(JSON.stringify(view), /null/, `${label}：视图里出现了 null（= NaN）`);
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：上下限自洽、中性值在范围内、常量被冻结', () => {
  assert.ok(MIN_GRAPH_SCALE > 0, '缩放下限必须 > 0（0 会让内容消失，且除零会出 Infinity）');
  assert.ok(MIN_GRAPH_SCALE < DEFAULT_GRAPH_SCALE && DEFAULT_GRAPH_SCALE < MAX_GRAPH_SCALE);
  assert.equal(IDENTITY_GRAPH_VIEW.scale, DEFAULT_GRAPH_SCALE);
  assert.ok(Object.isFrozen(IDENTITY_GRAPH_VIEW), '中性视图是共享值，必须冻结');
  assert.ok(BIG_CONTENT.width > BOX.width && BIG_CONTENT.height > BOX.height, '夹具：大内容要比容器大');
  assert.ok(SMALL_CONTENT.width < BOX.width && SMALL_CONTENT.height < BOX.height, '夹具：小内容要比容器小');
});

// ---------------------------------------------------------------------------
// 入口守卫
// ---------------------------------------------------------------------------

test('normalizeGraphSize：非有限 / 负数一律归 0', () => {
  assert.deepEqual(normalizeGraphSize({ width: 800, height: 600 }), { width: 800, height: 600 });
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.deepEqual(normalizeGraphSize({ width: bad, height: bad }), { width: 0, height: 0 }, `${bad}`);
  }
  assert.deepEqual(normalizeGraphSize({ width: -5, height: -0.5 }), { width: 0, height: 0 });
  assert.deepEqual(normalizeGraphSize({ width: 0, height: 0 }), { width: 0, height: 0 });
});

test('clampGraphScale：夹进 [MIN, MAX]', () => {
  assert.equal(clampGraphScale(1), 1);
  assert.equal(clampGraphScale(0.5), 0.5);
  assert.equal(clampGraphScale(0.001), MIN_GRAPH_SCALE);
  assert.equal(clampGraphScale(-3), MIN_GRAPH_SCALE);
  assert.equal(clampGraphScale(100), MAX_GRAPH_SCALE);
});

test('clampGraphScale：非有限一律换成**中性值 1**（不是 MIN / MAX）', () => {
  // 换成 MAX 会让一次坏手势把图猛地放大到 8×；换成 MIN 会让它缩成一个点。
  // 中性值 = "这一下不动"，是坏输入唯一安全的反应。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(clampGraphScale(bad), DEFAULT_GRAPH_SCALE, `${bad} 应当换成中性值`);
  }
});

// ---------------------------------------------------------------------------
// 偏移夹取
// ---------------------------------------------------------------------------

test('内容比容器小 → 居中（不管传进来的偏移是多少）', () => {
  // 小图贴着左上角看起来像坏了，而且用户没有任何办法把它移回中间。
  for (const offset of [0, 100, -100, 99999, -99999]) {
    const view = clampGraphView({ scale: 1, x: offset, y: offset }, BOX, SMALL_CONTENT);
    assert.equal(view.x, (BOX.width - SMALL_CONTENT.width) / 2, `offset=${offset} 时 x 应当居中`);
    assert.equal(view.y, (BOX.height - SMALL_CONTENT.height) / 2);
  }
});

test('内容比容器大 → 夹在 [容器 - 内容, 0]，不许拖出视野外', () => {
  // 左边界不许落在容器左边之内（x ≤ 0），右边界不许落在容器右边之外（x ≥ 容器 - 内容）。
  const minX = BOX.width - BIG_CONTENT.width;
  const minY = BOX.height - BIG_CONTENT.height;

  assert.equal(clampGraphView({ scale: 1, x: 0, y: 0 }, BOX, BIG_CONTENT).x, 0);
  assert.equal(clampGraphView({ scale: 1, x: minX, y: minY }, BOX, BIG_CONTENT).x, minX);
  assert.equal(clampGraphView({ scale: 1, x: 500, y: 500 }, BOX, BIG_CONTENT).x, 0, '往右拖过头 → 贴左');
  assert.equal(clampGraphView({ scale: 1, x: minX - 500, y: minY - 500 }, BOX, BIG_CONTENT).x, minX, '往左拖过头 → 贴右');
  assert.equal(clampGraphView({ scale: 1, x: -100, y: -100 }, BOX, BIG_CONTENT).x, -100, '界内不动');
});

test('夹取按**夹后的**缩放算（不是按传进来的那个坏 scale）', () => {
  // 传 0.001 会被夹成 MIN=0.1，此时内容缩成 160×120 < 容器 → 应当**居中**。
  const view = clampGraphView({ scale: 0.001, x: 0, y: 0 }, BOX, BIG_CONTENT);
  assert.equal(view.scale, MIN_GRAPH_SCALE);
  assert.equal(view.x, (BOX.width - BIG_CONTENT.width * MIN_GRAPH_SCALE) / 2);
});

// ---------------------------------------------------------------------------
// "适应窗口" vs "100%"
// ---------------------------------------------------------------------------

test('适应窗口：取两个方向都能装下的比例（宽限制）', () => {
  const view = fitGraphView({ width: 200, height: 200 }, { width: 400, height: 100 });
  assert.equal(view.scale, 0.5, '应当由宽限制');
  assert.equal(view.x, 0, '撑满后宽方向贴齐');
  assert.equal(view.y, 75, '高方向居中：(200 - 100*0.5) / 2');
});

test('适应窗口：取两个方向都能装下的比例（高限制）', () => {
  const view = fitGraphView({ width: 200, height: 200 }, { width: 100, height: 400 });
  assert.equal(view.scale, 0.5, '应当由高限制');
  assert.equal(view.x, 75);
  assert.equal(view.y, 0);
});

test('适应窗口会**放大**小图（撑满，与 100% 的区别就在这里）', () => {
  const view = fitGraphView({ width: 400, height: 400 }, { width: 100, height: 100 });
  assert.equal(view.scale, 4, '小图应当被放大到撑满');
  assert.equal(view.x, 0);
  assert.equal(view.y, 0);

  // 反向：同样输入下 100% 必须**不**放大。
  const reset = resetGraphView({ width: 400, height: 400 }, { width: 100, height: 100 });
  assert.equal(reset.scale, 1, '100% 就是 100%');
  assert.equal(reset.x, 150, '小图在 100% 下居中');
});

test('适应窗口的放大也被上限挡住', () => {
  const view = fitGraphView({ width: 10000, height: 10000 }, { width: 1, height: 1 });
  assert.equal(view.scale, MAX_GRAPH_SCALE, '比例算出来是 10000，必须夹到 MAX');
});

test('适应窗口：容器或内容有一边是 0 → 退回 100%（不是缩放 0）', () => {
  const zeroContent = fitGraphView(BOX, { width: 0, height: 0 });
  assert.equal(zeroContent.scale, DEFAULT_GRAPH_SCALE, '比例无意义时不许算出 0');
  assertFiniteView(zeroContent, 'fit(零内容)');

  const zeroBox = fitGraphView({ width: 0, height: 0 }, SMALL_CONTENT);
  assert.equal(zeroBox.scale, DEFAULT_GRAPH_SCALE);
  assertFiniteView(zeroBox, 'fit(零容器)');
});

test('100%：scale 恒为 1，小图居中、大图贴左上', () => {
  const small = resetGraphView(BOX, SMALL_CONTENT);
  assert.deepEqual(small, { scale: 1, x: 200, y: 150 });

  const big = resetGraphView(BOX, BIG_CONTENT);
  assert.deepEqual(big, { scale: 1, x: 0, y: 0 });
});

// ---------------------------------------------------------------------------
// 缩放与锚点
// ---------------------------------------------------------------------------

test('放大：围绕容器中心，中心那一点不动', () => {
  const view = zoomGraphView({ scale: 1, x: 0, y: 0 }, 2, BOX, BIG_CONTENT);
  assert.deepEqual(view, { scale: 2, x: -400, y: -300 });

  // 锚点不动：容器中心 (400, 300) 下面的**内容点**缩放后仍在 (400, 300)。
  const contentX = (400 - 0) / 1;
  assert.equal(view.x + contentX * view.scale, 400, '锚点 x 没留住');
  assert.equal(view.y + 300 * view.scale, 300, '锚点 y 没留住');
});

test('围绕任意锚点缩放，那一点都留在原地（左边缘 / 右边缘各一条）', () => {
  for (const anchor of [
    { x: 0, y: 0 },
    { x: 800, y: 600 },
    { x: 123, y: 456 },
  ]) {
    const before: GraphView = { scale: 1, x: 0, y: 0 };
    const after = zoomGraphView(before, 2, BOX, BIG_CONTENT);
    const at = { x: 123, y: 456 };
    const view = zoomGraphView(before, 2, BOX, BIG_CONTENT, anchor);

    // 锚点下的内容点（内容坐标系）。
    const contentX = (anchor.x - before.x) / before.scale;
    const contentY = (anchor.y - before.y) / before.scale;
    assert.equal(view.x + contentX * view.scale, anchor.x, `锚点 ${JSON.stringify(anchor)} 的 x 没留住`);
    assert.equal(view.y + contentY * view.scale, anchor.y, `锚点 ${JSON.stringify(anchor)} 的 y 没留住`);

    assertFiniteView(view, '锚点缩放');
    assertFiniteView(after, '中心缩放');
    assert.equal(at.x, 123, '夹具自检：这个 at 只是为了读起来清楚');
  }
});

test('缩到比容器还小时，以**夹取边界**为准（锚点不再不动，这是有意的让步）', () => {
  // 小图在 100% 下是居中的。围绕左上角缩小 → 算出来的偏移会把图推到容器里，
  // 而"小图必须居中"这条更硬（否则用户没法把它挪回中间）。两者冲突时后者赢。
  const before: GraphView = { scale: 1, x: 400, y: 300 };
  const view = zoomGraphView(before, 0.5, BOX, { width: 100, height: 100 });

  assert.equal(view.scale, 0.5);
  assert.equal(view.x, (BOX.width - 50) / 2, '小图仍然居中（夹取赢）');
  assert.equal(view.y, (BOX.height - 50) / 2);
  assertFiniteView(view, '触夹取的缩放');
});

test('倍率为 1 / 非有限 → 视图不动', () => {
  const before: GraphView = { scale: 2, x: -400, y: -300 };
  for (const factor of [1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const view = zoomGraphView(before, factor, BOX, BIG_CONTENT);
    assert.equal(view.scale, before.scale, `factor=${factor} 时缩放不该变`);
    assert.equal(view.x, before.x, `factor=${factor} 时偏移不该变`);
    assert.equal(view.y, before.y);
  }
});

test('已经贴到上下限 → 继续缩放时**整个视图**原地不动（不只是 scale）', () => {
  // ⚠️ 只断言 `scale` 是不够的：`clampGraphView` 会在出口把 scale 夹回去，
  // 于是"内层不夹"的写法照样能让 `scale === MAX` 通过 —— 而**真正坏掉的是偏移**：
  // 越过上限再滚一下，图会横向跳走（"放大三次之后找不到刚才看的地方"那一类）。
  // 突变 M1411（去掉内层 `clampGraphScale`）就是靠这条断言才抓得住的。
  const maxed = zoomGraphView({ scale: MAX_GRAPH_SCALE, x: 0, y: 0 }, 4, BOX, BIG_CONTENT);
  assert.deepEqual(maxed, { scale: MAX_GRAPH_SCALE, x: 0, y: 0 }, '超过上限后整个视图必须原地不动');

  const minned = zoomGraphView({ scale: MIN_GRAPH_SCALE, x: 0, y: 0 }, 0.25, BOX, BIG_CONTENT);
  assert.deepEqual(
    minned,
    {
      scale: MIN_GRAPH_SCALE,
      // 缩到比容器还小 → 夹取把它居中。
      x: (BOX.width - BIG_CONTENT.width * MIN_GRAPH_SCALE) / 2,
      y: (BOX.height - BIG_CONTENT.height * MIN_GRAPH_SCALE) / 2,
    },
    '低于下限后整个视图必须原地不动（内容缩到比容器小 → 居中）',
  );
  assertFiniteView(minned, '贴下限');
});

test('非有限锚点 → 退回容器中心（不是 NaN）', () => {
  const view = zoomGraphView({ scale: 1, x: 0, y: 0 }, 2, BOX, BIG_CONTENT, {
    x: Number.NaN,
    y: Number.POSITIVE_INFINITY,
  });
  assert.deepEqual(view, { scale: 2, x: -400, y: -300 }, '应当与"锚点在容器中心"完全一样');
});

// ---------------------------------------------------------------------------
// 平移
// ---------------------------------------------------------------------------

test('平移：界内照搬位移', () => {
  const view = panGraphView({ scale: 1, x: 0, y: 0 }, -100, -50, BOX, BIG_CONTENT);
  assert.deepEqual(view, { scale: 1, x: -100, y: -50 });
});

test('平移：越界被夹住（拖出视野外之后还能拖回来）', () => {
  assert.equal(panGraphView({ scale: 1, x: 0, y: 0 }, 99999, 99999, BOX, BIG_CONTENT).x, 0);
  assert.equal(
    panGraphView({ scale: 1, x: 0, y: 0 }, -99999, -99999, BOX, BIG_CONTENT).x,
    BOX.width - BIG_CONTENT.width,
  );
});

test('平移：小图仍然居中（偏移被夹取吃掉）', () => {
  const view = panGraphView({ scale: 1, x: 0, y: 0 }, -500, -500, BOX, SMALL_CONTENT);
  assert.equal(view.x, (BOX.width - SMALL_CONTENT.width) / 2);
  assert.equal(view.y, (BOX.height - SMALL_CONTENT.height) / 2);
});

test('平移：非有限位移 → 不动（不是 NaN）', () => {
  const before: GraphView = { scale: 1, x: -100, y: -50 };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const view = panGraphView(before, bad, bad, BOX, BIG_CONTENT);
    assert.deepEqual(view, before, `位移 ${bad} 应当等于没动`);
  }
});

// ---------------------------------------------------------------------------
// 出口守卫：把坏值喂进每一个公开函数的每一个数值参数
// ---------------------------------------------------------------------------

const BAD_NUMBERS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const;

test('出口守卫：坏尺寸喂进去，每个公开函数都返回有限数', () => {
  for (const bad of BAD_NUMBERS) {
    const badBox: GraphSize = { width: bad, height: bad };
    const badContent: GraphSize = { width: bad, height: bad };
    const badView: GraphView = { scale: bad, x: bad, y: bad };

    assertFiniteView(clampGraphView(badView, badBox, badContent), `clamp(全坏) ${bad}`);
    assertFiniteView(clampGraphView(badView, BOX, BIG_CONTENT), `clamp(坏视图) ${bad}`);
    assertFiniteView(clampGraphView({ scale: 1, x: 0, y: 0 }, badBox, badContent), `clamp(坏尺寸) ${bad}`);
    assertFiniteView(fitGraphView(badBox, badContent), `fit(全坏) ${bad}`);
    assertFiniteView(fitGraphView(BOX, badContent), `fit(坏内容) ${bad}`);
    assertFiniteView(fitGraphView(badBox, BIG_CONTENT), `fit(坏容器) ${bad}`);
    assertFiniteView(resetGraphView(badBox, badContent), `reset(全坏) ${bad}`);
    assertFiniteView(zoomGraphView(badView, bad, badBox, badContent), `zoom(全坏) ${bad}`);
    assertFiniteView(zoomGraphView(badView, 2, BOX, BIG_CONTENT), `zoom(坏视图) ${bad}`);
    assertFiniteView(panGraphView(badView, bad, bad, badBox, badContent), `pan(全坏) ${bad}`);
    assertFiniteView(panGraphView(badView, -1, -1, BOX, BIG_CONTENT), `pan(坏视图) ${bad}`);
  }
});

test('出口守卫：只坏一个分量也不许漏出去', () => {
  // "三个都坏"可能被某条兜底分支整体接住；这条把坏值**逐个**放进去。
  for (const bad of BAD_NUMBERS) {
    assertFiniteView(clampGraphView({ scale: bad, x: 0, y: 0 }, BOX, BIG_CONTENT), `scale=${bad}`);
    assertFiniteView(clampGraphView({ scale: 1, x: bad, y: 0 }, BOX, BIG_CONTENT), `x=${bad}`);
    assertFiniteView(clampGraphView({ scale: 1, x: 0, y: bad }, BOX, BIG_CONTENT), `y=${bad}`);
    assertFiniteView(fitGraphView({ width: bad, height: 600 }, BIG_CONTENT), `容器宽=${bad}`);
    assertFiniteView(fitGraphView({ width: 800, height: bad }, BIG_CONTENT), `容器高=${bad}`);
    assertFiniteView(fitGraphView(BOX, { width: bad, height: 1200 }), `内容宽=${bad}`);
    assertFiniteView(fitGraphView(BOX, { width: 1600, height: bad }), `内容高=${bad}`);
    assertFiniteView(zoomGraphView({ scale: 1, x: 0, y: 0 }, 2, BOX, BIG_CONTENT, { x: bad, y: 0 }), `锚点 x=${bad}`);
    assertFiniteView(zoomGraphView({ scale: 1, x: 0, y: 0 }, 2, BOX, BIG_CONTENT, { x: 0, y: bad }), `锚点 y=${bad}`);
    assertFiniteView(panGraphView({ scale: 1, x: 0, y: 0 }, bad, 0, BOX, BIG_CONTENT), `dx=${bad}`);
    assertFiniteView(panGraphView({ scale: 1, x: 0, y: 0 }, 0, bad, BOX, BIG_CONTENT), `dy=${bad}`);
  }
});

test('坏视图分量被当成 0，不是"夹取擦掉就完事"（值与 0 完全等价）', () => {
  // 这条比"出口是有限数"更严：非有限分量必须被换成**中性值 0**，
  // 而不是"让它流下去、最后被夹取擦掉"——后者也能得到有限数，但值是另一回事，
  // 而两种写法在只看"有限性"的用例下**分不出来**。
  const healthy = { scale: 1, x: 0, y: 0 };
  const broken = { scale: 1, x: Number.NaN, y: Number.NEGATIVE_INFINITY };

  assert.deepEqual(zoomGraphView(broken, 2, BOX, BIG_CONTENT), zoomGraphView(healthy, 2, BOX, BIG_CONTENT));
  assert.deepEqual(panGraphView(broken, -100, -50, BOX, BIG_CONTENT), panGraphView(healthy, -100, -50, BOX, BIG_CONTENT));
  assert.deepEqual(clampGraphView(broken, BOX, BIG_CONTENT), clampGraphView(healthy, BOX, BIG_CONTENT));
});

test('坏**尺寸**分量被当成 0（容器宽坏掉 → 与宽为 0 完全等价）', () => {
  const broken = fitGraphView({ width: Number.NaN, height: 600 }, BIG_CONTENT);
  const zeroed = fitGraphView({ width: 0, height: 600 }, BIG_CONTENT);
  assert.deepEqual(broken, zeroed);

  assert.deepEqual(
    normalizeGraphSize({ width: Number.POSITIVE_INFINITY, height: -3 }),
    normalizeGraphSize({ width: 0, height: 0 }),
  );
});

test('isFiniteGraphView 真的会红（不是恒真的装饰）', () => {
  // 反向断言：一个只写 `return true` 的实现能过上面所有用例。
  assert.equal(isFiniteGraphView({ scale: Number.NaN, x: 0, y: 0 }), false);
  assert.equal(isFiniteGraphView({ scale: 1, x: Number.NaN, y: 0 }), false);
  assert.equal(isFiniteGraphView({ scale: 1, x: 0, y: Number.NaN }), false);
  assert.equal(isFiniteGraphView({ scale: Number.POSITIVE_INFINITY, x: 0, y: 0 }), false);
  assert.equal(isFiniteGraphView({ scale: 1, x: 0, y: 0 }), true);
});

// ---------------------------------------------------------------------------
// 视图 → `transform` 字符串
// ---------------------------------------------------------------------------

/** 把 `graphTransform` 的输出解析回三个数。格式不对就交回 `null`。 */
function parseTransform(value: string): { scale: number; x: number; y: number } | null {
  const match = /^translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((-?[\d.]+)\)$/.exec(value);
  if (match === null) {
    return null;
  }
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
}

test('中性视图 → `translate(0px, 0px) scale(1)`', () => {
  assert.equal(graphTransform(IDENTITY_GRAPH_VIEW), 'translate(0px, 0px) scale(1)');
});

test('缩放与平移如实写进字符串', () => {
  assert.equal(graphTransform({ scale: 2.5, x: -40, y: 12 }), 'translate(-40px, 12px) scale(2.5)');
});

test('**round-trip**：输出能被解析回原来的三个数（格式与值一起钉）', () => {
  const view = { scale: 1.75, x: -123.5, y: 8 };
  const parsed = parseTransform(graphTransform(view));

  assert.notEqual(parsed, null, '格式不是 `translate(<x>px, <y>px) scale(<s>)` —— CSS 会整条忽略');
  assert.deepEqual(parsed, view);
});

test('`translate` 必须在 `scale` **之前**（顺序反了平移量会被一起缩放）', () => {
  // CSS 的变换从右往左作用：`translate(x,y) scale(s)` 把内容点映到 `(x + s·cx, y + s·cy)`，
  // 那才是 `zoom.ts` 的坐标约定。写成 `scale(s) translate(x,y)` 得到的是
  // `(s·(x + cx), s·(y + cy))` —— 手感不对（拖动同样距离，图只动 `s` 倍）但看不出是 bug。
  const value = graphTransform({ scale: 2, x: 10, y: 20 });
  assert.ok(
    value.indexOf('translate') < value.indexOf('scale'),
    `translate 排在了 scale 后面：${value}`,
  );
});

test('缩放在出口处被夹进 `[MIN, MAX]`（不夹的话 1e300 会原样写进去）', () => {
  assert.equal(graphTransform({ scale: 1e300, x: 0, y: 0 }), `translate(0px, 0px) scale(${MAX_GRAPH_SCALE})`);
  assert.equal(graphTransform({ scale: 1e-300, x: 0, y: 0 }), `translate(0px, 0px) scale(${MIN_GRAPH_SCALE})`);
});

test('三个分量喂坏值，输出里**不含** `NaN` / `Infinity`', () => {
  // 这是本函数存在的全部理由：`NaN` 写进 `transform` 之后元素**整个消失**，
  // 而 `data-graph-state` 还写着 `rendered` —— "图不见了"看起来像引擎没渲染出来。
  const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const value of bad) {
    for (const view of [
      { scale: value, x: 0, y: 0 },
      { scale: 1, x: value, y: 0 },
      { scale: 1, x: 0, y: value },
    ]) {
      const text = graphTransform(view);
      assert.ok(!/NaN|Infinity/.test(text), `坏值漏进了 transform：${text}`);
      const parsed = parseTransform(text);
      assert.notEqual(parsed, null, `坏值让格式崩了：${text}`);
      assert.equal(isFiniteGraphView(parsed as GraphView), true);
    }
  }
});

test('坏分量被换成**中性值**（不是"夹取擦掉就完事"）', () => {
  const broken = { scale: Number.NaN, x: Number.NaN, y: Number.NaN };
  const neutral = { scale: DEFAULT_GRAPH_SCALE, x: 0, y: 0 };
  assert.equal(graphTransform(broken), graphTransform(neutral));
});
