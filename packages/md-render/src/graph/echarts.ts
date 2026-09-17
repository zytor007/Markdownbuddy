/**
 * ECharts 适配器：把 ECharts 的 **SSR 渲染**接到图块的契约上。
 *
 * **不 `import 'echarts'`** —— 与 `graph/mermaid.ts` / `math/katex.ts` 同一条口径：
 * 引擎由应用层注入（`createEChartsAdapter({ render, version })`）。于是
 * ① 渲染核心保持零运行时依赖，② 适配器能在裸 Node 里用假引擎测。
 *
 * ## 与 Mermaid 的关键差别：这个引擎**能在裸 Node 里真跑**
 *
 * `echarts@6.1.0` 有一条 SSR 通路（实测，2026-09-16）：
 *
 * ```js
 * const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
 * chart.setOption(option);
 * const svg = chart.renderToSVGString();   // ← 带 viewBox 的标准 <svg>，不需要 DOM
 * chart.dispose();
 * ```
 *
 * 于是 `echarts.test.ts` 里有一条**用真引擎**的集成断言 —— 这是 mermaid 做不到的
 * （它内部直接用 `document.body` / `getBBox`，本机 headless 起不来、项目也不引 jsdom）。
 * 代价是 ECharts 的产物形态可以**实测**，而不是像 mermaid 那样只能读源码确认。
 *
 * ## 为什么它需要宽高，而 mermaid 不需要
 *
 * `ssr: true` 时没有 DOM 可量，`width` / `height` 是**必填**。所以"画布多大"
 * 从"引擎自己的事"变成了本层的事 —— 尺寸的来源、取整口径与兜底都在
 * `graph/viewport.ts` 里，本模块只负责**把收到的尺寸原样转给引擎**，
 * 不自己算、也不自己兜底（两处口径 = 迟早分叉）。
 *
 * ## 「什么算失败」是**实测**出来的
 *
 * 与 `mermaid.ts` 的文件头同款要求（"要读它的源码与产物确认，别猜"）。
 * 下面每条结论都来自 2026-09-16 拿 `echarts@6.1.0` 的 SSR 通路逐例试出来的：
 *
 * ### 1. 结构写错 → **抛异常**
 *
 * | 配置 | 结果 |
 * |---|---|
 * | `xAxis: 'not-an-object'` | 抛 `xAxis "0" not found` |
 * | `series: { … }`（不是数组） | 抛 `xAxis "0" not found` |
 * | 有 `series` 但没有坐标系 | 抛 `xAxis "0" not found` |
 *
 * 所以"抛异常"是主要失败路径（与 mermaid 一致），归 `engine-threw`。
 *
 * ### 2. 它**没有** mermaid 那种"合法错误 SVG"路径
 *
 * 逐例扫过产物里的 `error` / `Syntax` / `error-icon` /
 * `aria-roledescription="error"` —— **一个都没有**。ECharts 不画错误图，
 * 所以本适配器**没有** `error-marker` 那道闸。
 *
 * ⚠️ 这一条是**刻意留空**的，不是漏了：照着 mermaid 抄一道"扫错误标记"的闸，
 * 挡的是一条这个引擎根本不走的路径 —— 而它的代价是**误判**（用户图里一个
 * 叫 `error` 的系列名就会被判失败）。红线 11 那条陷阱说的是"没抛错 ≠ 成功了"，
 * 不是说每个引擎都有一条错误标记路径。
 *
 * ### 3. 有一条**静默**路径，但**不**判失败（写在这里免得日后有人以为漏了一道闸）
 *
 * | 配置 | 结果 |
 * |---|---|
 * | `series: [{ type: 'nonexistent', data: […] }]` | resolve，产物是"坐标轴画出来了、series 没画" |
 * | `series: []` | 同上 |
 *
 * 判它失败需要一条"数一数产物里有没有图元"的判据，而那类判据极脆
 * （合法图表里也可以只有文字、只有 `graphic`、只有 `geo`），误判的代价比漏判大。
 * 而且产物**不是空白** —— 坐标轴与标签都在，用户看得出"这张图没数据"。
 * §4.5 禁的是"红色报错框或空白"，不是"用户自己写错了配置"。
 *
 * ## 为什么必须给 `dispose()` 留位置
 *
 * 每次渲染都 `echarts.init` 一个实例。不 `dispose` 的话每个图块都会泄漏一个
 * 实例（它挂着定时器与事件），而"这篇文档有 800 张图"是完全正常的输入。
 * 本模块不持有引擎，所以这条只能写在**注入方**的契约里 —— 见
 * `EChartsRender` 的注，以及 `apps/desktop/src/reading/graph.ts` 里的实现。
 *
 * ## 实测到的两条对下游有用的事实
 *
 * * 产物的 CSS 类前缀是 `zr<N>-cls-*`，`N` 是模块级的实例计数器（逐例实测：
 *   三次 `init` 拿到 `zr0-` / `zr1-` / `zr2-`）。所以同一页面里的多张图**不会**
 *   撞类名 —— ECharts 把 `<style>` 内联在各自的 `<svg>` 里，而 SVG 的 `<style>`
 *   是文档级的，前缀撞了就会互相串 hover 样式。这条是"为什么可以直接内联"
 *   的依据，别改成"给每个图加一个随机前缀"（那是把已成立的性质又做一遍）。
 * * 产物必然带 `viewBox`（实测 `viewBox="0 0 400 300"`，与请求的宽高一致）——
 *   于是 Viewer 的"适应窗口"（读 `viewBox`，见 `view-box.ts`）对图表围栏天然成立。
 */

import { parseGraphConfig } from './config.ts';
import { type GraphFailure, type GraphFailureReason } from './fallback.ts';
import { type GraphEngine } from './kind.ts';
import { type GraphSize } from './zoom.ts';

// ---------------------------------------------------------------------------
// 引擎名与标记
// ---------------------------------------------------------------------------

/**
 * 引擎名（`GraphFailure.engine` / 缓存键里的 `engine` 都是它）。
 *
 * `satisfies` 而不是 `: GraphEngine` 标注，理由与 `MERMAID_ENGINE` 逐字相同：
 * 保住字面量类型，同时被检查"这个名字真的在 `GraphEngine` 里"。
 */
export const ECHARTS_ENGINE = 'echarts' satisfies GraphEngine;

/**
 * 合法产物必然以它开头。
 *
 * ⚠️ 跨包契约，而测试里全是引用这个常量 —— "只把它改宽"是测不到的。
 * 所以它的值在 `echarts.test.ts` 里**被写死过一次**（`MERMAID_OUTPUT_MARKER` 同款）。
 */
export const ECHARTS_OUTPUT_MARKER = '<svg';

// ---------------------------------------------------------------------------
// 注入的形状（不 import 'echarts'）
// ---------------------------------------------------------------------------

/** ECharts 交回来的东西里我们用到的部分。 */
export interface EChartsRenderResult {
  /** 渲染出的 SVG 标记。 */
  readonly svg: string;
}

/**
 * 注入进来的那个函数 —— 由应用层用 ECharts 的 SSR 通路实现。
 *
 * ## 注入方必须遵守的两条
 *
 * 1. **`dispose()` 自己负责。** 本模块拿不到实例，也就没法替它回收。
 *    不回收的后果是每块图泄漏一个实例（挂着定时器与事件）。
 * 2. **不许把异常吞掉。** 引擎抛了就让它抛出来 —— 本模块把它归到
 *    `engine-threw` 并带上原始消息；吞掉之后交回空串会被记成 `empty-output`，
 *    排查方向就从"配置写错了"偏到"渲染器忘了 return"上。
 *
 * ## 为什么第二个参数是尺寸而不是"容器"
 *
 * mermaid 的第三个参数是容器（它要往 DOM 里挂临时节点）。ECharts 的 SSR
 * **没有 DOM**，它要的是两个数。写成 `GraphSize` 而不是 `{width,height}` 字面量：
 * 那样与 `graphViewport()` 的产出是同一个类型，改一处会一起改。
 */
export type EChartsRender = (
  config: unknown,
  viewport: GraphSize,
) => Promise<EChartsRenderResult>;

/** 工厂入参。 */
export interface EChartsAdapterOptions {
  /** 引擎入口。不是函数就**当场抛**（红线 14：点名报错，别拖到第一次渲染）。 */
  readonly render: EChartsRender;
  /**
   * 引擎版本号，**必填且非空** —— 它进图块缓存键（`graphCacheKey` 的 `engineVersion`）。
   * 空版本号会让两个不同版本的引擎**共用一条缓存**，症状是升级后仍看到旧图。
   */
  readonly version: string;
}

// ---------------------------------------------------------------------------
// 请求与产出
// ---------------------------------------------------------------------------

/** 一次渲染请求。 */
export interface EChartsRenderInput {
  /**
   * 给产物用的标识。**必须由调用方保证同一次会话内唯一**。
   *
   * ⚠️ 与 mermaid 不同，ECharts **不**拿它当 SVG 的 id（实测产物里没有它）。
   * 保留这个入参是为了与 `MermaidRenderInput` 同形 —— 图块的 `render` 注入点
   * 只认一种入参形状，两个适配器长得不一样会让调用方多一层分支。
   * 它仍然要唯一：将来若要给产物打 `id` / 无障碍名，唯一性是前提。
   */
  readonly id: string;
  /** 围栏里的源码原文，**原样**（解析成 JSON 是本模块的事）。 */
  readonly source: string;
  /** 画布尺寸。来源与口径见 `graph/viewport.ts`。 */
  readonly viewport: GraphSize;
}

/** 成功：一段可以注入的 SVG。 */
export interface EChartsSvg {
  readonly ok: true;
  readonly engine: 'echarts';
  /** 与 `EChartsAdapterOptions.version` 是同一个值（进缓存键用）。 */
  readonly engineVersion: string;
  readonly svg: string;
}

/** 失败：一条可直接进 `graphFallback()` 的记录。 */
export interface EChartsFailure {
  readonly ok: false;
  readonly failure: GraphFailure;
}

/** 一次渲染的结论。判别联合，`ok` 为 `true` 时 `svg` 已被收窄。 */
export type EChartsOutcome = EChartsSvg | EChartsFailure;

/** 适配器。**不抛渲染失败**（只抛调用方写错的那种 `TypeError`）。 */
export interface EChartsAdapter {
  (input: EChartsRenderInput): Promise<EChartsOutcome>;
  /**
   * 引擎版本号 —— 与 `EChartsAdapterOptions.version` 是同一个值。
   *
   * **为什么必须暴露在适配器上**：缓存是先查后渲染，而缓存键的四个维度里
   * 有一个是版本号。调用方拿不到它就只能手写常量，那正是 T8a 那条口径要防的坏法
   * （`MermaidAdapter.version` 的同款理由）。
   */
  readonly version: string;
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 造一个走 ECharts 的渲染器。
 *
 * 注入不合法**当场抛**；渲染失败**返回** `{ ok: false }`，原因一条不丢。
 */
export function createEChartsAdapter(options: EChartsAdapterOptions): EChartsAdapter {
  if (typeof options?.render !== 'function') {
    throw new TypeError(
      '传进来的东西没有 `render` 函数 —— 这不是一个 ECharts SSR 渲染函数（或拿到了模块命名空间而不是具名导出）。',
    );
  }
  if (typeof options.version !== 'string' || options.version.trim() === '') {
    throw new TypeError(
      `\`version\` 必须是非空字符串（拿到 ${JSON.stringify(options.version)}）—— ` +
        '它进图块缓存键：空版本号会让两个不同版本的引擎共用一条缓存，升级后仍看到旧图。',
    );
  }

  const render = options.render;
  const version = options.version;

  const fail = (reason: GraphFailureReason, detail: string): EChartsFailure => ({
    ok: false,
    failure: { engine: ECHARTS_ENGINE, reason, detail },
  });

  // ⚠️ 不能标成 `EChartsAdapter`：那个类型要求 `version` 属性，而光秃秃的箭头函数
  // 没有它 —— 标上去会编译不过（这正是想要的约束：版本号只能由下面那处挂上）。
  const renderOnce = async (input: EChartsRenderInput): Promise<EChartsOutcome> => {
    if (typeof input?.id !== 'string' || input.id.trim() === '') {
      // 抛而不是降级：`id` 写错是**调用方**的问题，降级成 `not-svg` 会把排查方向
      // 带偏到"引擎坏了"上（`mermaid.ts` 的同一条分界线）。
      throw new TypeError(
        `\`id\` 必须是非空字符串（拿到 ${JSON.stringify(input?.id)}）—— ` +
          '图块的渲染注入点只认一种入参形状，缺了它调用方会在两个适配器之间分叉。',
      );
    }

    const { width, height } = input.viewport;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      // 同一条分界线：尺寸只有一个来源（`graphViewport()` 的产出，它保证可用），
      // 非有限 / 非正只可能是调用方绕过了那一层。
      throw new TypeError(
        `\`viewport\` 必须是正的有限宽高（拿到 ${String(width)}×${String(height)}）—— ` +
          '它的唯一来源是 `graphViewport()`，绕过它等于把"画布多大"变成第二份口径。',
      );
    }

    // ── 配置 ────────────────────────────────────────────────────────────
    const parsed = parseGraphConfig(input.source);
    if (!parsed.ok) {
      // 唯一一条**在调引擎之前**就能判出来的失败。放在最前面：JSON 都没读懂时
      // 调引擎只会拿到一句"xAxis not found"，那句话指向的是错误的方向。
      return fail('bad-config', parsed.detail);
    }

    // ── 真渲染 ──────────────────────────────────────────────────────────
    let produced: EChartsRenderResult;
    try {
      produced = await render(parsed.config, { width, height });
    } catch (error) {
      // 主要失败形态（文件头 §1）。原样带出消息：它是排查线索，不是界面文案。
      const message = error instanceof Error ? error.message : String(error);
      return fail('engine-threw', message);
    }

    if (produced === null || typeof produced !== 'object') {
      return fail('not-svg', `render() 没返回对象（拿到 ${typeof produced}）`);
    }

    const { svg } = produced;
    if (typeof svg !== 'string') {
      return fail('not-svg', `render() 的 svg 不是字符串（拿到 ${typeof svg}）`);
    }

    // 顺序有讲究：先空、后形态（空串两条都命中，而 `empty-output` 更具体）。
    if (svg.trim() === '') {
      return fail('empty-output', 'render() 返回了空白字符串');
    }

    if (!svg.trimStart().startsWith(ECHARTS_OUTPUT_MARKER)) {
      return fail(
        'not-svg',
        `产物不以 ${ECHARTS_OUTPUT_MARKER} 开头（renderer 不是 'svg' 时 ECharts 交回的是 canvas）`,
      );
    }

    return { ok: true, engine: ECHARTS_ENGINE, engineVersion: version, svg };
  };

  // 版本号挂在函数上（理由见 `EChartsAdapter.version`）。
  return Object.assign(renderOnce, { version });
}
