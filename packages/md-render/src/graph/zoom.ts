/**
 * 图形 Viewer 的**缩放 / 平移状态机**。纯数据 —— 一个数字都不来自 DOM。
 *
 * ## 为什么把它做成纯数据，而不是在 Viewer 组件里算
 *
 * "把图拖出视野外""滚轮放大到 1e300 之后再也缩不回来""容器尺寸还没量到就打开"
 * 这三件事都发生在界面里，但它们的**判据**是纯数学。放进组件里就只能靠肉眼看，
 * 而这三件事的共同点是**肉眼看不出边界在哪**：图还能拖、还能缩，只是拖出去之后
 * 找不回来了。
 *
 * 所以状态机在这里，DOM 侧（T8c 的 Viewer）只做三件事：量容器、把手势换算成
 * `factor` / `dx` / `dy`、把 `{ scale, x, y }` 写成 `transform`。
 *
 * ## 坐标约定
 *
 * `{ x, y }` 是**内容盒左上角相对容器左上角的位移**（单位：容器 px）。
 * 于是内容在屏幕上的位置 = `容器原点 + (x, y)`，缩放中心是容器原点。
 * 内容盒的显示尺寸 = `内容尺寸 × scale`。
 *
 * ## 非有限值一律**挡在入口**，绝不夹取
 *
 * 这条是 `docs/04` 的老账（§十：`f64::clamp` 不处理 `NaN`）：
 * `Math.min(1, Math.max(0, NaN))` 的结果是 **`NaN`**，不是 `0` —— 夹取函数本身
 * 就是 NaN 的通道。所以每个公开函数的**第一件事**是把入参过一遍
 * `Number.isFinite`，坏值换成中性值（`scale` → 1、位移 → 0、尺寸 → 0）。
 *
 * 中性值而不是抛错：这里既吃**用户手势**（滚轮 delta 可能是 `NaN`）也吃**测量值**
 * （容器还没布局完时 `clientWidth` 是 0）。为一次手势抛异常会把界面炸掉，
 * 而正确反应是"这一下不动"。
 *
 * ⚠️ 与 `graph/cache-key.ts` 的"非有限 → 抛"**刻意不同**：那边是缓存键，
 * 夹取会让不同的图共用一个键（串台）；这边是视图状态，夹取只是"这一下不动"。
 * 两处都写了理由，别把口径统一成一个。
 *
 * ## 每个出口都是有限数
 *
 * `isFiniteGraphView` 是给断言用的，`zoom.test.ts` 会把它套在**每一个**公开函数的
 * 返回值上（含把 `NaN` / `±Infinity` 喂进去的那些用例）。这条守的是一类
 * 特别难受的故障：`NaN` 写进 `transform` 之后元素**整个消失**，控制台一片安静。
 */

/** 一个尺寸（容器或内容的）。 */
export interface GraphSize {
  readonly width: number;
  readonly height: number;
}

/** 视图状态。`{ scale: 1, x: 0, y: 0 }` 是"100%，未平移"。 */
export interface GraphView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** 缩放下限。再小就只剩一个点，用户找不回来。 */
export const MIN_GRAPH_SCALE = 0.1;

/** 缩放上限。8× 够看一张万节点图的局部，再大就只是像素了。 */
export const MAX_GRAPH_SCALE = 8;

/** 中性缩放（100%）。 */
export const DEFAULT_GRAPH_SCALE = 1;

/** 中性视图。**冻结**：它是被返回给多个调用方的共享值，改它等于改所有人。 */
export const IDENTITY_GRAPH_VIEW: GraphView = Object.freeze({
  scale: DEFAULT_GRAPH_SCALE,
  x: 0,
  y: 0,
});

/** 非有限 → `fallback`。**唯一**的坏值出口，所有入口都过它。 */
function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** 尺寸入口守卫：非有限或负数 → `0`。见文件头"非有限值一律挡在入口"。 */
export function normalizeGraphSize(size: GraphSize): GraphSize {
  return {
    width: Math.max(0, finiteOr(size.width, 0)),
    height: Math.max(0, finiteOr(size.height, 0)),
  };
}

/** 缩放入口守卫：非有限 → 100%，然后夹进 `[MIN, MAX]`。 */
export function clampGraphScale(scale: number): number {
  const safe = finiteOr(scale, DEFAULT_GRAPH_SCALE);
  // 用比较而不是 `Math.min/Math.max`：夹取函数**只**在入参已经有限时才安全，
  // 而"入参有限"这件事刚刚由上面那一行保证。写成 `Math.min(MAX, Math.max(MIN, safe))`
  // 也对，但那样读者要自己再推一遍"这里为什么不会 NaN"。
  if (safe < MIN_GRAPH_SCALE) {
    return MIN_GRAPH_SCALE;
  }
  if (safe > MAX_GRAPH_SCALE) {
    return MAX_GRAPH_SCALE;
  }
  return safe;
}

/**
 * 单轴偏移夹取。
 *
 * 内容比容器小 → **居中**（不管传进来的偏移是多少：小图贴着左上角看起来像坏了）。
 * 内容比容器大 → 夹进 `[容器 - 内容, 0]`，也就是"不许把图拖出视野外"：
 * 左边界不许露在容器左边之内，右边界不许露在容器右边之外。
 */
function clampAxis(offset: number, containerExtent: number, contentExtent: number, scale: number): number {
  const scaled = contentExtent * scale;
  if (scaled <= containerExtent) {
    return (containerExtent - scaled) / 2;
  }
  const min = containerExtent - scaled;
  if (offset > 0) {
    return 0;
  }
  if (offset < min) {
    return min;
  }
  return offset;
}

/** 把整个视图夹到合法范围：先夹缩放，再按**夹后的**缩放夹偏移。 */
export function clampGraphView(view: GraphView, container: GraphSize, content: GraphSize): GraphView {
  const box = normalizeGraphSize(container);
  const inner = normalizeGraphSize(content);
  const scale = clampGraphScale(view.scale);

  return {
    scale,
    // 偏移的坏值出口：非有限 → 0（"没平移过"），再交给夹取。
    x: clampAxis(finiteOr(view.x, 0), box.width, inner.width, scale),
    y: clampAxis(finiteOr(view.y, 0), box.height, inner.height, scale),
  };
}

/**
 * "适应窗口"：把内容**撑满**容器（可能放大也可能缩小），然后居中。
 *
 * 与 `resetGraphView` 的区别只有一处，但很关键：这里是**撑满**（scale 由比例算出，
 * 小图会被放大），那里是**100%**（scale 恒为 1，小图保持原大小居中）。
 *
 * 容器或内容有一边是 0 → 比例无意义，退回 100%（不是"缩放 0"）。
 */
export function fitGraphView(container: GraphSize, content: GraphSize): GraphView {
  const box = normalizeGraphSize(container);
  const inner = normalizeGraphSize(content);

  if (box.width <= 0 || box.height <= 0 || inner.width <= 0 || inner.height <= 0) {
    return resetGraphView(box, inner);
  }

  // `min` 而不是 `max`：取"两个方向都能装下"的那个比例，否则会有一个方向被裁掉。
  const scale = clampGraphScale(Math.min(box.width / inner.width, box.height / inner.height));
  // 偏移交给夹取：撑满时它会把两边都贴齐（或居中）。
  return clampGraphView({ scale, x: 0, y: 0 }, box, inner);
}

/** "100%"：scale 恒为 1，然后居中（内容比容器大时夹到左上角对齐）。 */
export function resetGraphView(container: GraphSize, content: GraphSize): GraphView {
  return clampGraphView(
    { scale: DEFAULT_GRAPH_SCALE, x: 0, y: 0 },
    normalizeGraphSize(container),
    normalizeGraphSize(content),
  );
}

/**
 * 缩放。
 *
 * @param factor 倍率（滚轮一格大约是 1.1）。非有限 → 不动。
 * @param anchor 缩放**围绕哪个点**（容器坐标）。省略 / 非有限 → 容器中心。
 *   锚点的意义：用户把光标放在图的一角滚轮，那一角要**留在原地** ——
 *   否则每次缩放图都会往中心跑，放大三次之后就找不到刚才看的地方了。
 */
export function zoomGraphView(
  view: GraphView,
  factor: number,
  container: GraphSize,
  content: GraphSize,
  anchor?: { readonly x: number; readonly y: number },
): GraphView {
  const box = normalizeGraphSize(container);
  const inner = normalizeGraphSize(content);

  const safeFactor = finiteOr(factor, 1);
  const previous = clampGraphScale(view.scale);
  const scale = clampGraphScale(previous * safeFactor);

  // 缩放到头了（factor 是坏的、或者已经贴到上下限）→ 除了夹取什么都不做。
  // 早退而不是继续算：`scale / previous` 在 previous 为 0 时是 Infinity，
  // 而 MIN_SCALE 保证它不会是 0 —— 但"保证"这种话说多了就会有人改坏。
  if (scale === previous) {
    return clampGraphView({ scale, x: view.x, y: view.y }, box, inner);
  }

  const point = {
    x: finiteOr(anchor?.x ?? box.width / 2, box.width / 2),
    y: finiteOr(anchor?.y ?? box.height / 2, box.height / 2),
  };

  // 锚点下面那个**内容点**（内容坐标系，未缩放）。缩放后它要回到同一个屏幕位置。
  const contentX = (point.x - finiteOr(view.x, 0)) / previous;
  const contentY = (point.y - finiteOr(view.y, 0)) / previous;

  return clampGraphView(
    { scale, x: point.x - contentX * scale, y: point.y - contentY * scale },
    box,
    inner,
  );
}

/** 平移。`dx` / `dy` 是容器 px 的位移；非有限 → 不动。 */
export function panGraphView(
  view: GraphView,
  dx: number,
  dy: number,
  container: GraphSize,
  content: GraphSize,
): GraphView {
  const box = normalizeGraphSize(container);
  const inner = normalizeGraphSize(content);
  const scale = clampGraphScale(view.scale);

  return clampGraphView(
    {
      scale,
      x: finiteOr(view.x, 0) + finiteOr(dx, 0),
      y: finiteOr(view.y, 0) + finiteOr(dy, 0),
    },
    box,
    inner,
  );
}

/**
 * 三个分量都是有限数。**给断言用的**。
 *
 * 它是"出口守卫"这条性质的判据载体：`zoom.test.ts` 把每一个公开函数的返回值
 * 都过一遍它。写成函数而不是散在断言里，是为了让"这条性质"有一个名字 ——
 * 而有一个名字的性质才会被人记得去检查。
 */
export function isFiniteGraphView(view: GraphView): boolean {
  return Number.isFinite(view.scale) && Number.isFinite(view.x) && Number.isFinite(view.y);
}

/**
 * 视图状态 → CSS `transform` 的值。
 *
 * ## 为什么这条序列化要单独有一个函数
 *
 * 它是"图在屏幕上长什么样"的**唯一出口**，而它的坏法特别安静：
 * `NaN` 写进 `transform` 之后，那个元素**整个消失**（规范里含 `NaN` 的变换矩阵
 * 是无效的，元素不绘制），控制台一片安静，`data-graph-state` 还写着 `rendered`。
 * 于是"图不见了"这件事看起来像"引擎没渲染出来"，而真正的问题在这一行字符串上。
 *
 * 做成纯函数之后，这条性质可以在裸 Node 里被断言 —— `zoom.test.ts` 把 `NaN` /
 * `±Infinity` 喂进每一个公开函数（含本函数），并断言输出里**不含** `NaN`。
 *
 * ## `translate` 在前、`scale` 在后，且元素必须 `transform-origin: 0 0`
 *
 * CSS 的变换按"从右往左"作用到坐标上，所以 `translate(x, y) scale(s)` 把内容点
 * `(cx, cy)` 映到 `(x + s·cx, y + s·cy)` —— 这正是本文件的坐标约定
 * （"内容在屏幕上的位置 = 容器原点 + (x, y)"、"显示尺寸 = 内容尺寸 × scale"）。
 *
 * ⚠️ 写成 `scale` 在前会得到 `(s·(x + cx), s·(y + cy))`：平移量被**一起缩放**了，
 * 于是"缩小到 0.5 之后拖动同样的距离，图只动一半" —— 手感不对但看不出是 bug。
 * 而 `transform-origin` 的默认值是 `50% 50%`，**不是**左上角：不改它的话缩放
 * 中心跑到元素中心，本文件里那套"缩放中心是容器原点"的锚点算法全部失效。
 * 那条耦合落在 CSS 上（`app.css`），由一条跨文件门禁钉住（见
 * `apps/desktop/src/styles/app.test.ts`）。
 *
 * ## 本函数**不**夹取
 *
 * 夹取（`clampGraphView`）需要容器与内容尺寸，而这里只有视图状态。调用方
 * （Viewer）在每次改动之后都已经夹过一遍，写进来的是合法视图。这里只做
 * **非有限**兜底：那是"值本身坏了"，与"值合法但没夹取"是两回事。
 */
export function graphTransform(view: GraphView): string {
  const scale = clampGraphScale(view.scale);
  const x = finiteOr(view.x, 0);
  const y = finiteOr(view.y, 0);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}
