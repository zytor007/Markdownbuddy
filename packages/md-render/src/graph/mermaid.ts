/**
 * Mermaid 适配器：把 `mermaid.render()` 接到图块的契约上。
 *
 * **不 `import 'mermaid'`** —— 与 `math/katex.ts` / `math/mathjax.ts` 同一条口径：
 * 引擎由应用层注入（`createMermaidAdapter({ render, version })`）。于是
 * ① 渲染核心保持零运行时依赖，② 适配器能在裸 Node 里用**假引擎**测
 * （mermaid 需要真 `document`，裸 Node 里跑不起来 —— 见下「为什么容器是透传的」）。
 *
 * ## 「什么算失败」是**实测**出来的，不是猜的
 *
 * 红线 11 的同款陷阱：MathJax 错误时画红框、照样返回**合法 HTML**，所以
 * 「没抛错」不等于「成功了」。05 交接文件要求把 Mermaid 侧的对应物**读源码确认**。
 * 下面每条结论都来自 2026-09-16 读 `mermaid@12.0.0` 的
 * `dist/mermaid.esm.min.mjs`（30198 字节）—— 与 05 文件里的猜测**有一处不同**，
 * 所以把证据逐条记在这里，免得日后有人凭印象改判据。
 *
 * ### 1. 主要失败路径是**抛异常**，不是返回错误 SVG
 *
 * `mermaidAPI.render`（压缩后叫 `jo`）的骨架，逐字摘录：
 *
 * ```js
 * let E, b;
 * try { E = await _.fromText(o, {title: i.title}) }
 * catch (x) { if (n.suppressErrorRendering) throw l(), x; E = await _.fromText("error"), b = x }
 * let A = E.type;                                  // ← 就是 RenderResult.diagramType
 * …
 * try { await E.renderer.draw(e, t, "12.0.0", E) }
 * catch (x) { throw n.suppressErrorRendering ? l() : Rr.draw(e, t, "12.0.0"), x }
 * …
 * if (b) throw b;                                  // ← 画完错误图**仍然**把原异常抛出去
 * return l(), { diagramType: A, svg: sa, bindFunctions: E.db.bindFunctions }
 * ```
 *
 * 两条 `catch` 都是**先画错误图、再抛**：解析失败 → 抛；绘制失败 → 抛。
 * 也就是说 `mermaid.render()` **reject** 是常态失败形态，不是「交回一张错图」。
 *
 * ### 2. 但确实存在一条**不抛**的「合法错误 SVG」路径
 *
 * 错误图型是这样注册的（`z(id, diagram, detector)`）：
 *
 * ```js
 * z("error", jr, t => t.toLowerCase().trim() === "error")
 * ```
 *
 * 而 `jr` 是 `{ db: {}, renderer: St, parser: { parse: () => {} } }` —— **parser 是空操作**。
 * 于是：**围栏里只写一个 `error`**，`fromText` 会成功、`draw` 会成功、
 * `render()` 会**正常 resolve**，交回来一个 `diagramType === 'error'` 的合法 SVG。
 *
 * 这就是「没抛错但失败了」的真身。所以下面那道闸**不是防御性摆设**，
 * 它挡的是一条用户真能踩到的路径（` ```mermaid\nerror\n``` `）。
 *
 * ### 3. 错误产物的标记（`ti`，即 `St.draw`）
 *
 * ```js
 * i.attr("viewBox", "0 0 2412 512");
 * o.append("path").attr("class", "error-icon").attr("d", …);      // × 6 条路径
 * o.append("text").attr("class", "error-text").text("Syntax error in text");
 * o.append("text").attr("class", "error-text").text(`mermaid version ${a}`);
 * ```
 *
 * 无障碍标记来自 `Io(A, svg, …)` → `He(svg, A)` →
 * `svg.attr("role", "graphics-document document")` +
 * `svg.attr("aria-roledescription", A)`，而这里的 `A` 就是 `diagramType`，取值 `'error'`。
 *
 * ### 4. 产物形态随 `securityLevel` 变（`not-svg` 那条闸的由来）
 *
 * 序列化那步取的是**外层 div 的 `innerHTML`**，然后分三支：
 *
 * | `securityLevel` | 产物 |
 * |---|---|
 * | `sandbox` | **`<iframe …>`**（`To()` 把 SVG 塞进 base64 的 data URL） |
 * | `strict` / `antiscript`（**默认**是 `"strict"`，实测） | `<svg …>`，过 mermaid 内联的 DOMPurify |
 * | `loose` | `<svg …>`，不过净化 |
 *
 * 也就是**非 `sandbox` 时产物以 `<svg` 开头**；`sandbox` 时会交回一个 iframe ——
 * 那东西塞进正文是错的（它自成一个文档，量不到版心、也进不了我们的缩放/全屏状态机），
 * 必须判失败。这就是 `not-svg` 的判据，不是"看着不像"。
 *
 * ### 5. 顺带三条对下游有用的事实
 *
 * * `securityLevel` 默认 `"strict"`，产物**已经过 mermaid 内联的 DOMPurify**。
 *   （这不代表我们可以不设防 —— 注入边界仍按 T8c 的 `DOMParser` + `importNode` 走。）
 * * 不传容器时，mermaid 把临时节点挂到 **`document.body`**（`d = j("body")`）。
 *   所以本适配器把可选的 `container` **透传**下去：DOM 侧给一个游离容器，
 *   失败时那个错误图才不会留在页面上。这也解释了「为什么容器是透传的」。
 * * mermaid 自己依赖 `dompurify` / `katex` / `cytoscape` / `elkjs` / `d3` 等 24 个包，
 *   其中 **`katex` 与我们自己的 `katex` 版本不同**（它要 `^0.16.47`，我们钉 `0.18.7`）。
 *   T8d 的体积门禁要按这个事实算，别按「只多一个 mermaid」算。
 *
 * ## 为什么返回值是**判别联合**而不是抛异常
 *
 * `math/tex.ts` 那边的渲染器契约是「失败要抛错」，因为公式注册表要**收集原因**再降级。
 * 图块这边不一样：`graphEngineFor()` 一个围栏只判出**一个**引擎，没有引擎之间的降级链，
 * 所以"失败"这件事只需要一次**分类**，而分类的结果就是 `graph/fallback.ts` 的
 * `GraphFailure`（它带着**类型化**的 `reason`，不像公式那边只能塞一句字符串）。
 *
 * 于是这里的契约是：**「图没画出来」返回 `{ ok: false, failure }`，一个原因都不会丢；
 * 「调用方写错了」（注入的不是函数、版本号空、`id` 空）**当场抛 `TypeError`**。**
 * 这条分界线很重要：`id` 写错要是被降级成 `not-svg`，排查方向会被带到"引擎坏了"上。
 *
 * ## 已知取舍
 *
 * **`bindFunctions` 刻意不带出来。** mermaid 的 `RenderResult` 里有个
 * `bindFunctions?: (element: Element) => void`，是给 `click` 指令挂监听用的。
 * 不带它的理由有三条，任何一条单独成立就够：
 *
 * 1. 它是**函数**，跨不了 Worker、进不了缓存键、也没法进渲染树
 *    （渲染树是纯可序列化数据 —— 红线 8）。
 * 2. 我们的产物**要进缓存**（`graphCacheKey`）：同一个图重新挂载时走缓存、不重渲染，
 *    那时 `bindFunctions` 早就没了 —— 于是"第一次能点、滚走再滚回来点不动"
 *    这种最难查的坏法。
 * 3. 接上它等于把用户文档里的 `click` 目标接成**真实导航**，那是产品决策，不是适配器该顺手做的。
 *
 * 将来真要支持交互，正确的做法是在**挂载时**（DOM 边界内）由调用方自己持有
 * `render()` 的返回值去调，而不是把函数塞进适配器的产出里。
 */

import { type GraphFailure, type GraphFailureReason } from './fallback.ts';
import { type GraphEngine } from './kind.ts';

// ---------------------------------------------------------------------------
// 引擎名与标记
// ---------------------------------------------------------------------------

/**
 * 引擎名（`GraphFailure.engine` / 缓存键里的 `engine` 都是它）。
 *
 * `satisfies` 而不是 `: GraphEngine` 标注：前者**同时**保住两件事 ——
 * 类型仍是字面量 `'mermaid'`（于是 `MermaidSvg.engine` 能收窄），
 * 又会被检查"这个名字真的在 `GraphEngine` 里"（写错一个字母就编译不过）。
 * 标注成 `GraphEngine` 会丢掉字面量，`MermaidSvg.engine` 就宽成了整个联合。
 */
export const MERMAID_ENGINE = 'mermaid' satisfies GraphEngine;

/**
 * 合法产物必然以它开头。
 *
 * ⚠️ 这是**跨包契约**（应用层也拿它认产物），而测试里全是引用这个常量 ——
 * 于是"只把它改宽"是测不到的。所以它的值在 `mermaid.test.ts` 里**被写死过一次**，
 * 改这里就会红（`math/mathjax.ts` 的 `MATHJAX_OUTPUT_MARKER` 同款）。
 */
export const MERMAID_OUTPUT_MARKER = '<svg';

/**
 * mermaid 用它自己的 `error` **图型**表示"这张图没画出来"。
 *
 * 它是**结构性**信号（`RenderResult.diagramType`，mermaid 公开类型里就有这个字段），
 * 比扫 SVG 里的字符串可靠 —— 字符串那一份是给"引擎换了 API、不再报 diagramType"
 * 留的第二道闸。
 */
export const MERMAID_ERROR_DIAGRAM_TYPE = 'error';

/**
 * 错误产物里的字符串标记，逐字来自 `St.draw`（见文件头 §3）。
 *
 * 收录三个而不是一个，与 `MATHJAX_ERROR_MARKERS` 同一个理由：换版本时改的可能是
 * 其中任一个，而"判据漏了"的后果是**错误图被当成渲染成功**。
 *
 * ⚠️ 刻意**不用**裸的 `error-icon` / `error-text`：那两串太短，
 * 用户图里一个叫 `error-icon` 的节点就会误判成失败（下面有对应用例）。
 */
export const MERMAID_ERROR_MARKERS = [
  'aria-roledescription="error"',
  'class="error-icon"',
  'Syntax error in text',
] as const;

// ---------------------------------------------------------------------------
// 注入的形状（不 import 'mermaid'）
// ---------------------------------------------------------------------------

/**
 * `mermaid.render()` 交回来的东西里我们用到的部分 —— `RenderResult` 的结构子集。
 *
 * ⚠️ **刻意不声明 `bindFunctions`**，两个理由：
 *
 * 1. 我们用不到它（见文件头「已知取舍」）。
 * 2. 更要紧的是**类型方差**：mermaid 那边它是 `(element: Element) => void`，
 *    而 `strictFunctionTypes` 下函数参数是**逆变**的 —— 我们若声明成
 *    `(element: unknown) => void`，真实类型会**编译不过**，逼应用层去 `as unknown as`，
 *    等于把类型检查关掉。`math/mathjax.ts` 里 `createInputJax` 写成方法而不是构造签名，
 *    是同一类坑的同一种绕法。
 *
 * 少声明一个用不到的字段还能让"注入方直接递 `mermaid.render`"成立：多出来的属性
 * 在结构化类型下是被允许的。
 */
export interface MermaidRenderResult {
  /** 渲染出的 SVG 标记（`securityLevel` 为 `sandbox` 时是 iframe，见文件头 §4）。 */
  readonly svg: string;
  /** mermaid 判出来的图型，如 `'flowchart-v2'`；失败时是 `'error'`。 */
  readonly diagramType: string;
}

/**
 * 注入进来的那个函数 —— 就是 `mermaid.render`。
 *
 * 第三个参数是 mermaid 自己的 `svgContainingElement`。类型写 `unknown` 是**故意的**：
 * 本文件不是 DOM 边界（红线 8 只给了那七条），这里一个 DOM 类型都不该出现 ——
 * 收窄是调用方（DOM 侧）的事。`math/mathjax.ts` 的 `outerHTML(node: unknown)` 同款。
 */
export type MermaidRender = (
  id: string,
  text: string,
  container?: unknown,
) => Promise<MermaidRenderResult>;

/** 工厂入参。 */
export interface MermaidAdapterOptions {
  /** 引擎入口。不是函数就**当场抛**（红线 14：点名报错，别拖到第一次渲染）。 */
  readonly render: MermaidRender;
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
export interface MermaidRenderInput {
  /**
   * 给 mermaid 用的 SVG 元素 id。**必须由调用方保证同一次会话内唯一**。
   *
   * 理由不是洁癖：mermaid 拿它当 SVG 的 `id`，还派生出 `chart-title-<id>` 与
   * `chart-desc-<id>` 两个**无障碍引用**（`Ne()` 里 `aria-labelledby` / `aria-describedby`），
   * 而它自己内部也按 `#<id>` 选元素（`d.select("#" + g)`）。id 撞了，
   * 轻则无障碍引用指错元素，重则选到上一个图的节点。
   */
  readonly id: string;
  /** 围栏里的源码原文，**原样**传给引擎（不许 trim、不许规范行尾）。 */
  readonly source: string;
  /** 透传给 mermaid 的临时容器，见文件头 §5 第二条。不给就会挂到 `document.body`。 */
  readonly container?: unknown;
}

/** 成功：一段可以注入的 SVG。 */
export interface MermaidSvg {
  readonly ok: true;
  readonly engine: 'mermaid';
  /** 与 `MermaidAdapterOptions.version` 是同一个值（进缓存键用）。 */
  readonly engineVersion: string;
  /** mermaid 判出来的图型。成功路径上**一定不是** `'error'`（那是失败）。 */
  readonly diagramType: string;
  readonly svg: string;
}

/** 失败：一条可直接进 `graphFallback()` 的记录。 */
export interface MermaidFailure {
  readonly ok: false;
  readonly failure: GraphFailure;
}

/** 一次渲染的结论。判别联合，`ok` 为 `true` 时 `svg` 已被收窄。 */
export type MermaidOutcome = MermaidSvg | MermaidFailure;

/** 适配器。**不抛渲染失败**（只抛调用方写错的那种 `TypeError`）。 */
export interface MermaidAdapter {
  (input: MermaidRenderInput): Promise<MermaidOutcome>;
  /**
   * 引擎版本号 —— 与 `MermaidAdapterOptions.version` 是同一个值。
   *
   * **为什么它必须暴露在适配器上，而不是只留在 options 里**：
   * 缓存是**先查后渲染**（命中就一次引擎都不调），而缓存键的四个维度里有一个是版本号。
   * 调用方若拿不到它，就只能手写一个常量 —— 而那正是 T8a 那条口径要防的坏法：
   * "升级引擎后用户看到的还是旧图"，且**不报错**。
   */
  readonly version: string;
}

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------

/**
 * 这段产物是不是 mermaid 的**错误图**（而不是一张真的图）。
 *
 * 导出是因为它是"跨包契约"级别的事实：应用层要拿它写门禁（断言"坏图仍然降级成源码"），
 * 而它的判据必须和适配器里用的**是同一份** —— 各写一遍迟早分叉
 * （`hasMathJaxError` 的同款理由）。
 *
 * 注意它只管**字符串**这一道闸；`diagramType === 'error'` 那道是结构性的，
 * 在适配器里单独判（调用方要复现那一道，得自己比 `diagramType`）。
 */
export function hasMermaidError(svg: string): boolean {
  return MERMAID_ERROR_MARKERS.some((marker) => svg.includes(marker));
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 造一个走 Mermaid 的渲染器。
 *
 * 注入不合法**当场抛**（配错了要在启动时就炸，不是等用户打开第一篇带图的文档）；
 * 渲染失败**返回** `{ ok: false }`，原因一条不丢。
 */
export function createMermaidAdapter(options: MermaidAdapterOptions): MermaidAdapter {
  if (typeof options?.render !== 'function') {
    throw new TypeError(
      '传进来的东西没有 `render` 函数 —— 这不是 `mermaid.render`（或拿到了模块命名空间而不是具名导出）。',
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

  const fail = (reason: GraphFailureReason, detail: string): MermaidFailure => ({
    ok: false,
    failure: { engine: MERMAID_ENGINE, reason, detail },
  });

  // ⚠️ 这里**不能**标成 `MermaidAdapter`：那个类型要求 `version` 属性，
  // 而一个光秃秃的箭头函数没有它 —— 标上去会编译不过（这正是我们想要的约束：
  // 版本号只能由下面那一处 `Object.assign` 挂上，没有第二条路）。
  const renderOnce = async (input: MermaidRenderInput): Promise<MermaidOutcome> => {
    if (typeof input?.id !== 'string' || input.id.trim() === '') {
      // 抛而不是降级：`id` 写错是**调用方**的问题，降级成 `not-svg` 会把排查方向
      // 带偏到"引擎坏了"上。见文件头「为什么返回值是判别联合」。
      throw new TypeError(
        `\`id\` 必须是非空字符串（拿到 ${JSON.stringify(input?.id)}）—— ` +
          'mermaid 拿它当 SVG 的 id 与无障碍引用（chart-title-/chart-desc-）的根，' +
          '重复或为空会让那些引用指错元素。',
      );
    }

    let produced: MermaidRenderResult;
    try {
      produced = await render(input.id, input.source, input.container);
    } catch (error) {
      // 最常见的失败形态（文件头 §1）。原样带出消息：它是排查线索，不是界面文案。
      const message = error instanceof Error ? error.message : String(error);
      return fail('engine-threw', message);
    }

    if (produced === null || typeof produced !== 'object') {
      return fail('not-svg', `render() 没返回对象（拿到 ${typeof produced}）`);
    }

    const { svg, diagramType } = produced;

    // 下面两条是"引擎交回来的东西不符合它自己声明的契约"。归到 `not-svg`
    // 是因为 `fallback.ts` 给这个原因的定义正是「引擎换了 API、或给回来一个 HTML 包装」。
    if (typeof svg !== 'string') {
      return fail('not-svg', `render() 的 svg 不是字符串（拿到 ${typeof svg}）`);
    }
    if (typeof diagramType !== 'string' || diagramType === '') {
      return fail('not-svg', `render() 的 diagramType 不是非空字符串（拿到 ${typeof diagramType}）`);
    }

    // 顺序有讲究：先空、再错误信号、最后形态。
    // 空串三条都命中，而 `empty-output` 是最具体的那一条（"渲染器忘了 return"）。
    if (svg.trim() === '') {
      return fail('empty-output', 'render() 返回了空白字符串');
    }

    // 结构性信号优先：它不依赖产物的字符串形态，也就不会被"换了个引号"绕过。
    if (diagramType === MERMAID_ERROR_DIAGRAM_TYPE) {
      return fail(
        'error-marker',
        `mermaid 交回来的是它自己的错误图（diagramType === ${JSON.stringify(MERMAID_ERROR_DIAGRAM_TYPE)}）`,
      );
    }

    if (hasMermaidError(svg)) {
      // 标记**不加引号也不转义**地写进 detail：它是给人看的排查线索，
      // 而 `JSON.stringify('aria-roledescription="error"')` 会把它变成
      // `"aria-roledescription=\"error\""` —— 反斜杠只会让读的人多停一秒。
      const hit = MERMAID_ERROR_MARKERS.find((marker) => svg.includes(marker)) ?? '';
      return fail('error-marker', `产物里带着 mermaid 的错误标记（命中 ${hit}）`);
    }

    if (!svg.trimStart().startsWith(MERMAID_OUTPUT_MARKER)) {
      return fail(
        'not-svg',
        `产物不以 ${MERMAID_OUTPUT_MARKER} 开头（securityLevel 为 'sandbox' 时 mermaid 交回的是 iframe）`,
      );
    }

    return { ok: true, engine: MERMAID_ENGINE, engineVersion: version, diagramType, svg };
  };

  // 版本号**挂在函数上**（理由见 `MermaidAdapter.version`）：缓存是先查后渲染，
  // 调用方必须在渲染**之前**就拿到版本号去拼缓存键，否则只能手写常量。
  return Object.assign(renderOnce, { version });
}
