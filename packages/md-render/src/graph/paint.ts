/**
 * 图块的 **DOM 边界** —— 把渲染好的 SVG 换进块里，失败时写回源码 + 一行小字。
 *
 * ## 这是全包**第八处**碰 DOM 的地方
 *
 * 前七处（`mount.ts` / `math/paint.ts` / `code/paint.ts` / `code/chrome.ts` /
 * `table/paint.ts` / `image/figure.ts` / `image/lightbox.ts`）的口径在这里全部沿用：
 *
 * * **只碰传进来的元素**，一个全局 `document` 都不读（要建节点就 `el.ownerDocument`）；
 * * 判定与估算不在这里（它们在 `graph/plan.ts`，纯数据，裸 Node 可跑）；
 * * 于是 `registry.test.ts` 的 DOM 哨兵照旧守得住"注册表不碰 DOM"这条性质。
 *
 * ## 为什么**不**走 `innerHTML`（这是本批最重要的一个决定）
 *
 * 红线 8 写着"`math/paint.ts` 的 `innerHTML` 是**全包唯一**"，而它的安全论证
 * 建立在三条前提上（见那个文件头）：产物来自 KaTeX、`trust: false` 已关、
 * 文档源码走 `data-latex` **属性**。
 *
 * **这三条在图块上一条都不成立**：进来的 SVG 是**用户文档里的源码**喂给 mermaid
 * 画出来的，而 mermaid 支持 `click` 交互与 `htmlLabels`（能往标签里塞 HTML）。
 * 把这样的字符串直接 `innerHTML` 进文档 = 把"sanitizer 该不该有"这个问题
 * 从 mermaid 挪到我们自己手上，而我们没有它那套 DOMPurify。
 *
 * 所以这里走 **`DOMParser` + `importNode`**：解析出来的节点默认是**另一个文档**
 * 里的，`importNode` 显式把它搬进来。两条收益：
 *
 * 1. **脚本不会执行** —— `DOMParser` 产出的文档是"非活跃"的，里面的 `<script>`
 *    既不运行也不加载；而 `innerHTML` 在真文档上会跑。
 * 2. **红线 8 的措辞不用动** —— `innerHTML` 仍然是全包唯一那一处，
 *    本文件一处都没有。那条规矩因此**不需要**变成"白名单里的唯 N 处"。
 *
 * ## `DOMParser` 为什么是**注入**的
 *
 * `md-render` 要能在裸 Node 里跑（测试用 `fake-dom.ts` 的替身），而替身
 * **刻意不实现** `DOMParser` —— 它的文件头写着"解析 HTML 等于在这里再写一个
 * HTML 解析器，那份实现的正确性没人守得住"。
 *
 * 于是解析器由应用层注入（真机给 `new DOMParser()`），测试给一个受控的替身。
 * 这与 Prism / KaTeX / MathJax / mermaid 的既有口径一致：**引擎永远不进
 * `md-render` 的运行时依赖**。
 *
 * ## 降级形态：源码块 + 一行小字
 *
 * 实施方案 §4.5：**错误态统一降级为原始代码块 + 一行小字说明，绝不显示红色报错框
 * 或空白。** 具体到 DOM：
 *
 * ```html
 * <figure data-block="graph" data-graph-state="degraded">
 *   <pre><code>…源码原文…</code></pre>
 *   <p data-graph-note="graph.note.engineThrew">图画不出来，已显示源码</p>
 * </figure>
 * ```
 *
 * 三条细节都是有意的：
 *
 * * **源码从 `graphFallback()` 的结果写回**（红线 14），不是"不动它"——
 *   后者在 `update()` 路径上会让上一次成功的 SVG 留在屏幕上，用户看到一张**旧图**
 *   而没有任何失败迹象（`math/paint.ts` 头注里那条同款）。
 * * **小字的文案由注入的 `translate` 翻**。`graph/fallback.ts` 的 `note` 是
 *   `{ key, params }` 而不是写死的中文，本文件只是那个设计的下游 ——
 *   渲染核心保持零运行时依赖，T12 加语言表时**不用再改这一层**。
 * * **`data-graph-note` 记的是键**，不是文案：CSS / 测试 / 将来的"查看详情"
 *   都按它找，文案改了不影响它们。
 *
 * ## 成功与失败**都换标签**
 *
 * 块在树里是 `<pre data-block="code">`（见 `graph/plan.ts` 头注），而挂载后换成
 * `<figure data-block="graph">`：
 *
 * * 成功时里面是 `<svg>` —— 放进 `pre` 会继承 `white-space: pre`，而且语义不对；
 * * 失败时里面是 `<pre>` + `<p>` —— `figure` 允许这两个子节点，`pre` 不允许。
 *
 * 两条路径都换标签（而不是"成功才换"），是因为 `update()` 会在两者之间来回切：
 * 只换一条的话，另一次切换就会把内容塞进一个形态不对的容器里。
 *
 * 换标签**不改变块的边界**（同一个位置、数量与顺序都没变），所以按窗口现建现插的
 * 虚拟化不受影响 —— 但 `elements` 映射里存的会是**换之前**那个 `<pre>`，
 * 所有"拿旧引用去操作 DOM"的地方都会操作到一个游离节点。那条静默故障记在
 * `apps/desktop/src/reading/virtual.ts` 的 `refreshElements` 里（每帧从 DOM 回读）。
 *
 * ## 换标签之后必须**报高度**
 *
 * 骨架（`<pre>`，高度按估算的 `chartHeight`）与真产物（`<figure>` 里那张 SVG）
 * 高度几乎不会相同。不报的话，高度模型里这一块**下面所有块的坐标全是旧的** ——
 * 滚过去露出一片空白，而且没有任何报错（与"用户展开折叠的代码块"是同一条通道）。
 *
 * ## 缓存：查得到就**不渲染**
 *
 * `cache` + `theme` + 适配器上的 `version` 三样都注入了才走缓存（键要那四个维度，
 * 少一个就不是"同一张图"）。**缓存里存的是 SVG 字符串**（理由写在 `graph/cache.ts`
 * 头注：节点被 `append` 到第二处会从第一处**移走**）。
 *
 * ⚠️ 缓存算不出键时**跳过缓存、照常渲染**，不抛。`graphCacheKey` 自己对非有限的
 * 宽高是抛的，但那个坏值来自**测量**（不是配置），而这里跑在虚拟化的帧循环里 ——
 * 为一次量歪了把整篇文档的渲染炸掉，代价与收益完全不成比例。
 * （"非有限 → 抛"这条判据本身仍然由 `cache-key.test.ts` 守着。）
 *
 * ## Viewer 入口是**可选**的
 *
 * `openViewer` 没注入就不出那个按钮（红线 14 的口径：链路没接就不给入口）。
 * 正文里那个按钮与遮罩里的控制条是**两套**标记（`data-graph-open` vs
 * `data-graph-action`）：前者在正文里、后者只在遮罩存在时存在，
 * CSS 要分别给它们定位 —— 共用一个属性只会让两边的选择器互相打架。
 */

import { createNode } from '../mount.ts';
import { element, text } from '../node.ts';
import { type BlockPlugin } from '../registry.ts';
import { graphCacheKey, type GraphTheme } from './cache-key.ts';
import { type GraphResultCache } from './cache.ts';
import { graphFallback, type GraphFailure, type GraphNote } from './fallback.ts';
import { type GraphEngine } from './kind.ts';
import { readGraphBlock } from './plan.ts';
import { readViewBox } from './view-box.ts';
import { GRAPH_FALLBACK_VIEWPORT, graphViewport } from './viewport.ts';
import { type GraphViewerPayload } from './viewer.ts';
import { type GraphSize } from './zoom.ts';

/** 画完之后打在块上的状态属性。CSS 据此给未渲染 / 降级的图块一个样式。 */
export const GRAPH_STATE_ATTR = 'data-graph-state';

/** 渲染成功，块里是引擎交回来的 SVG。 */
export const GRAPH_STATE_RENDERED = 'rendered';

/** 渲染失败，块里是**源码**加一行小字。 */
export const GRAPH_STATE_DEGRADED = 'degraded';

/**
 * 一行小字上的属性，**值是文案键**（不是文案本身）。
 *
 * 记键而不是文案：文案由注入的 `translate` 产出，换语言时这个属性不该跟着变 ——
 * 它是"这是哪一类失败"的稳定标识，测试与将来的"查看详情"都按它找。
 */
export const GRAPH_NOTE_ATTR = 'data-graph-note';

/**
 * 引擎要的元素 id 的前缀。
 *
 * mermaid 的 `render(id, …)` 要求 id 是**文档内唯一**且能当 CSS 选择器用，
 * 所以取块自己的 id（`render.ts` 分配的 `b0` / `b1`…，本来就是文档内唯一的）
 * 再加一个前缀 —— 加前缀是为了万一将来有别的块型也用块 id 当元素 id 时不撞。
 */
export const GRAPH_ID_PREFIX = 'mb-graph-';

/**
 * 正文里那个"放大查看"按钮上的标记属性，值固定是 `viewer`。
 *
 * 与遮罩里控制条用的 `data-graph-action`（`graph/viewer.ts`）**刻意分开**：
 * 那个只在遮罩存在时存在、那个在正文里，CSS 要分别给它们定位（一个跟着块走、
 * 一个固定在屏幕角上）。共用一个属性只会让两边的选择器互相打架。
 */
export const GRAPH_OPEN_ATTR = 'data-graph-open';

/** `GRAPH_OPEN_ATTR` 的值。 */
export const GRAPH_OPEN_VIEWER = 'viewer';

/** 把 SVG 字符串变成节点。**解析不出来返回 `null`**（调用方据此降级）。 */
export interface GraphSvgParser {
  (svg: string, doc: Document): Element | null;
}

/** 把 `{ key, params }` 翻成人话。T12 之前应用层给一个写死中文的实现即可。 */
export interface GraphTranslator {
  (note: GraphNote): string;
}

/** 一次成功的渲染。字段与 `MermaidSvg` **结构兼容**（那边多一个 `diagramType`）。 */
export interface GraphSvgSuccess {
  readonly ok: true;
  readonly engine: GraphEngine;
  readonly engineVersion: string;
  readonly svg: string;
}

/** 一次失败的渲染。 */
export interface GraphSvgFailure {
  readonly ok: false;
  readonly failure: GraphFailure;
}

/** 引擎交回来的东西：成功给 SVG，失败给**失败记录**（不是异常）。 */
export type GraphRenderOutcome = GraphSvgSuccess | GraphSvgFailure;

/**
 * 一次渲染请求 —— 这是**分发层**的入参，不是某个具体适配器的入参。
 *
 * ## 为什么 T8d 要在这里加 `engine` 与 `viewport`
 *
 * T8c 时只有一个引擎（mermaid），所以入参里没有 `engine` —— 注入的那个函数
 * 只能是 mermaid 的。T8d 之后 ```` ```echarts ```` 也会走到**同一个** mounter 上
 * （`readGraphBlock` 读出的 `engine` 是 `'echarts'`），于是：
 *
 * * 没有 `engine` ⇒ 分不清该调哪个引擎。表现是"```echarts 被喂给 mermaid"，
 *   而 mermaid 会把 JSON 当成图源码、抛一句语法错、降级成源码块 ——
 *   **看起来像"图表引擎坏了"，其实是分发没做**；
 * * 没有 `viewport` ⇒ ECharts 的 SSR 通路没有 DOM 可量，`width` / `height`
 *   是必填。见 `graph/viewport.ts`。
 *
 * ## 为什么两个适配器的入参形状仍然更窄
 *
 * `MermaidAdapter` 收 `{ id, source, container? }`、`EChartsAdapter` 收
 * `{ id, source, viewport }` —— 都比这里窄。于是**它们不能直接赋进来**
 * （`strictFunctionTypes` 下参数逆变，窄的接不住宽的）。
 *
 * 这是**刻意**的：分发是应用层的活（`apps/desktop/src/reading/graph.ts` 的
 * `GRAPH.render`），它按 `engine` 挑适配器、再把入参**裁成**那个适配器认的形状。
 * 让两个适配器的入参都长成"分发层的入参"（都加一个用不上的 `engine`）
 * 才是真的坏法：那会造出第二份"哪个引擎"的口径，而它与 `engine` 分叉的症状
 * 是"echarts 的适配器收到 engine: 'mermaid'"、**不报错**。
 */
export interface GraphRenderInput {
  /**
   * 给引擎用的元素 id。**必须由调用方保证同一次会话内唯一**
   * （mermaid 拿它当 SVG 的 id 与无障碍引用的根，见 `mermaid.ts`）。
   */
  readonly id: string;
  /** 哪个引擎画它。分发层按它挑适配器。 */
  readonly engine: GraphEngine;
  /** 围栏里的源码原文，**原样**（含 `render.ts` 补的结尾换行）。 */
  readonly source: string;
  /**
   * 画布尺寸。来源、取整口径与兜底都在 `graph/viewport.ts`。
   *
   * ⚠️ 它与缓存键吃的是**同一份测量**（见下面 `cacheKey` 的注）——
   * 两处若分叉，表现是"键按 800 存、图按 801 画"，缓存永远命不中（像性能问题），
   * 或者更糟：命中时拿到一张按别的宽度画的图，而界面上看不出异常。
   */
  readonly viewport: GraphSize;
}

/**
 * 图块渲染来源 —— **分发层**（`GRAPH.render`）就长这样。
 *
 * **承诺永不 reject**：失败一律走 `{ ok: false, failure }`。这条与 `HighlightSource`
 * 的契约同款，理由也一样 —— 调用方在异步回调里没法接异常，让它以
 * unhandled rejection 的形式冒出来只会变成一个没人认领的报错。
 *
 * ⚠️ 具体适配器（`MermaidAdapter` / `EChartsAdapter`）**不**直接实现这个接口：
 * 它们的入参更窄，由分发层裁形状（理由见 `GraphRenderInput` 的注）。
 */
export interface GraphRenderSource {
  (input: GraphRenderInput): Promise<GraphRenderOutcome>;
  /**
   * **按引擎**取版本号（进缓存键的第四维）。
   *
   * ## 为什么是函数，不是字符串
   *
   * T8c 时它是个字符串 —— 那时只有一个引擎，一个值就够了。T8d 之后有两个，
   * 而一个字符串必然错：mermaid `12.0.0` 与 echarts `6.1.0` 共用一个"版本维"，
   * 症状正是 T8a 那条口径要防的坏法 —— **升级 echarts 之后用户看到的还是旧图**
   * （键里的版本维没变），而"为什么没生效"要查到缓存才想得到。
   *
   * 入参是 `GraphEngine`，于是"哪个引擎的版本"这件事**不可能**搞错：
   * 调用方（mounter）手里只有块自己的 `engine`。
   *
   * ## 返回 `undefined` = "这个引擎的版本还不知道"
   *
   * 引擎是**懒加载**的（首屏不背它的体积），而版本号要等模块加载完才知道 ——
   * 于是**第一次**渲染某个引擎时，这个函数只能交回 `undefined`。
   * 那时**不缓存**（`undefined` 的语义与"没注入 `version`"完全一样）：
   * 与其用一个猜的版本填进键里（那等于让版本维恒为常数），不如这一次不缓存。
   *
   * 代价是每个引擎的前两次渲染不命中（第一次不知道版本、第二次才存进去）。
   * 一篇文章里同一张图出现三次以上就赚回来了 —— 而正确性没有第二种做法。
   *
   * 省略整个 `version` = 永远不缓存（键缺一维就不该用缓存，见文件头）。
   */
  readonly version?: (engine: GraphEngine) => string | undefined;
}

/**
 * 打开 Viewer 的入口。**没注入就不出那个按钮。**
 *
 * `label` 由应用层给（`md-render` 不产出用户可见的文字，T12 加语言表时不必改这一层）。
 */
export interface GraphViewerEntry {
  /** 按钮的可见文字与无障碍名称。 */
  readonly label: string;
  /** 拿到产物与固有尺寸，去打开 Viewer。 */
  readonly open: (request: GraphViewerRequest) => void;
}

/**
 * 打开 Viewer 时要给它的东西 = Viewer 的 payload 去掉文案。
 *
 * 写成 `Omit` 而不是再抄一遍字段：Viewer 那边将来多一个必填字段时，
 * 这里会**编译错**而不是悄悄少给一样东西。
 */
export type GraphViewerRequest = Omit<GraphViewerPayload, 'label'>;

/** 造图块 mounter 需要的东西。全部注入，`md-render` 不持有任何一个的真实现。 */
export interface GraphMounterOptions {
  /** 引擎适配器。 */
  readonly render: GraphRenderSource;
  /** SVG 字符串 → 节点（真机是 `DOMParser`）。 */
  readonly parseSvg: GraphSvgParser;
  /** 文案查表。 */
  readonly translate: GraphTranslator;
  /**
   * 渲染结果缓存。省略 = 每块都渲染。
   *
   * ⚠️ 它**必须**与 `theme` 一起注入才生效：缓存键要"源码 + 主题 + 宽高 + 引擎版本"
   * 四维，缺主题那一维就会"换主题后还是旧配色"（`graph/cache-key.ts` 头注那张表）。
   * 与其用一个猜的主题填进去，不如干脆不缓存。
   */
  readonly cache?: GraphResultCache;
  /**
   * 当前主题。省略 = 不参与缓存键 ⇒ 不缓存。
   *
   * 做成**函数**而不是值：主题是会话里会变的东西，而 mounter 是在挂载那一刻建的
   * （值会被冻在那个时刻，换主题后新挂的块还用旧主题渲染）。
   */
  readonly theme?: () => GraphTheme;
  /**
   * 登记"重画这一块"。返回注销函数。
   *
   * 主题变更时应用层要**重渲染已经挂着的图**（§4.5 明确写了"这一条极易踩坑"）：
   * mermaid 把颜色**内联**在 SVG 里，换 CSS 对已经画出来的那张图毫无作用。
   * 应用层持有一份登记表，换主题时逐个调 —— 于是"哪些图还挂着"这件事只有
   * 虚拟化知道（它才知道窗口里有哪几块），而"主题变了"只有应用层知道。
   */
  readonly registerRedraw?: (redraw: () => void) => () => void;
  /** Viewer 入口。省略 = 不出那个按钮。 */
  readonly openViewer?: GraphViewerEntry;
  /**
   * 这块图**是什么**的无障碍名（读屏念的那一句，应用层给的是 `'图形'`）。
   *
   * §6.4 要求"图表产出的 SVG 要有 `<title>` / `aria-label`"。两个引擎交回来的
   * 产物在这件事上不一样（mermaid 自带、ECharts 一个都没有）⇒ 由 `nameGraph()`
   * **只补不覆盖**。
   *
   * ⚠️ 省略 = **不补**（而不是拿一个默认值顶上）：渲染核心一个中文字面量都没有，
   * 补一个英文占位只会让读屏念出更奇怪的东西。与 `openViewer` 不同，这一项缺失
   * 不会让任何入口消失 —— 产物自带名字时它本来就没用。
   */
  readonly contentLabel?: string;
}

/**
 * 造图块的 mounter。
 *
 * ## 它是**异步**的，所以有两条别人没有的责任
 *
 * 与 `makeCodeMounter` 逐字同源（那边写得更细，这里只列结论）：
 *
 * 1. **`destroy()` 必须取消在途的那次渲染。** 虚拟化会频繁拆块，而渲染要走一次
 *    Promise。不取消的话结果回来时会去改一个**可能已经属于别的块**的元素 ——
 *    虚拟化复用下标，`figure` 被回收再分配是正常现象。症状是"某块图偶尔显示成
 *    另一块的内容"，极难复现。
 * 2. **不许在异步回调里抛。** 那是一个游离的微任务，抛出去没有调用方接得住
 *    （`registry.mount()` 早就返回了）。所以判据分叉那两处的报错**都在同步段**里炸。
 *
 * ## 有意**不提供** `update`
 *
 * 与 `makeCodeMounter` 同一条理由：应用层今天**没有任何调用者**
 * （`virtual.ts` 只调 `destroy`；文档一变就整篇重建）。写一个没人走的 `update`
 * 等于多一条没人守着的路径。
 */
export function createGraphMounter(
  options: GraphMounterOptions,
): NonNullable<BlockPlugin['mount']> {
  const { render, parseSvg, translate, cache, theme, registerRedraw, openViewer, contentLabel } =
    options;

  return (el, context) => {
    const block = readGraphBlock(context.block.node);
    if (block === null) {
      // `match` 认下的块却读不出图块素材 = 两处判据分叉了。当场炸，
      // 而不是留一个没换成的 `<pre>` 在页面上 —— 后者看起来只是"图没渲染"。
      throw new Error(
        '图块插件拿到了读不出图块的节点：match 的判据（readGraphBlock）' +
          '与 mounter 里重算的结果必须一致。',
      );
    }

    const doc = el.ownerDocument;
    const parent = el.parentNode;
    if (parent === null) {
      throw new Error(
        '图块拿到的元素没有父节点 —— 换标签要求它已经挂在文档里（挂载路径是' +
          '"先 insertBefore 进正文、再 registry.mount"，元素此刻应当已经有父节点）。',
      );
    }

    let cancelled = false;

    /**
     * 当前**真的挂在文档里**的那个元素。
     *
     * ⚠️ 不能一直拿 `el`（参数里那个 `<pre>`）：第一次换标签之后它就**游离**了，
     * 再拿它去 `replaceChild` 会抛 `NotFoundError` —— 而这正是"重画"（主题变更）
     * 那条路必然走到的第二遍。`virtual.ts` 的 `refreshElements` 里记着同族的坑
     * （"所有拿旧引用去操作 DOM 的地方都会操作到一个游离节点"），这里是它在
     * 块内部的对应物。
     */
    let live: Element = el;

    /** 把 `figure` 换上去。成功与失败**都**走这里，形态只差里面的子节点。 */
    const swapIn = (built: Element): void => {
      parent.replaceChild(built, live);
      live = built;
      // 换标签改了高度：骨架 `<pre>` 的高度按估算来，真产物按引擎来，两者几乎不会
      // 相同。不报的话，模型里这一块**下面所有块的坐标全是旧的**（见文件头）。
      context.onHeightChange?.();
    };

    /**
     * 画布尺寸 —— **量一次，喂两处**。
     *
     * 挂载这一刻量到的矩形同时喂给引擎（`render` 的 `viewport`）与缓存键。
     * 只量一次是刻意的：两处若各量一次，`getBoundingClientRect()` 的亚像素抖动
     * 会让它们差最后几位 —— 而"键按 800 存、图按 801 画"的表现是缓存永远命不中，
     * 看起来像性能问题、查不到源头。
     *
     * 挂载时量到的可能是只有几行 JSON 的 pre。ECharts 默认坐标轴会吃掉
     * 大部分高度，因此短配置也要给绘图区留出正常的图表高度。
     */
    const measured = graphViewport(el.getBoundingClientRect());
    const viewport = block.engine === 'echarts'
      ? { ...measured, height: Math.max(measured.height, GRAPH_FALLBACK_VIEWPORT.height) }
      : measured;

    /**
     * 缓存键。**算不出来就是 `null`**（跳过缓存），不抛 —— 理由见文件头。
     *
     * ⚠️ 宽高取的是上面那个 `viewport`，**不是**原始矩形。两处吃同一份数是刻意的：
     *
     * * 取原始矩形 ⇒ 亚像素抖动会让键与画布差最后几位（`getBoundingClientRect()`
     *   给的是小数），表现是"键按 800 存、图按 801 画"—— 缓存永远命不中（像性能问题），
     *   或者更糟：命中时拿到一张按别的宽度画的图，而界面上看不出异常（SVG 会安静地缩放）；
     * * 取 `viewport` ⇒ 两者**恒等**（同一个对象里的两个字段），这条不变量不需要推理。
     *
     * T8c 时这里有一段 `try/catch`（"量歪了 ⇒ 不缓存"）。T8d 之后它**够不着**了：
     * `graphViewport` 已经保证交出来的宽高是**有限正数**，而 `graphCacheKey` 只对
     * 非有限 / 负数抛。留着一段没有输入的防御分支，比删掉它更危险 ——
     * 它会让人以为"那条路还在走"。`graphCacheKey` 自己的守卫仍在，且由
     * `cache-key.test.ts` 直接测（它的契约没有变，只是这个调用方不再能触发它）。
     */
    const cacheKey = ((): string | null => {
      // 版本**按块自己的引擎**取 —— 两个引擎共用一个"版本维"就是"升级 echarts
      // 之后还看到旧图"的成因（见 `GraphRenderSource.version` 的注）。
      const version = render.version?.(block.engine);
      const currentTheme = theme?.();
      if (cache === undefined || currentTheme === undefined || version === undefined) {
        return null;
      }
      return graphCacheKey({
        engine: block.engine,
        engineVersion: version,
        source: block.source,
        theme: currentTheme,
        width: viewport.width,
        height: viewport.height,
      });
    })();

    /** 画"渲染成功"的块（缓存命中与真渲染两条路共用）。 */
    const paintRendered = (svgText: string, svg: Element): void => {
      swapIn(buildRendered(doc, svgText, svg, openViewer, contentLabel));
    };

    const degrade = (failure: GraphFailure): void => {
      swapIn(buildDegraded(doc, block, failure, translate));
    };

    const renderOnce = async (): Promise<void> => {
      // ── 先查缓存 ──────────────────────────────────────────────────────
      if (cache !== undefined && cacheKey !== null) {
        const cached = cache.get(cacheKey);
        if (cached !== null) {
          if (cancelled) {
            return;
          }
          const svg = parseSvg(cached, doc);
          if (svg === null) {
            // 缓存里的东西解析不出来（不该发生）。按 `not-svg` 降级，
            // **不**"悄悄再渲染一遍" —— 后者会把"缓存坏了"这件事彻底抹掉。
            degrade({
              engine: block.engine,
              reason: 'not-svg',
              detail: '缓存里的产物解析不出元素',
            });
            return;
          }
          paintRendered(cached, svg);
          return;
        }
      }

      // ── 真渲染 ────────────────────────────────────────────────────────
      let outcome: GraphRenderOutcome;
      try {
        outcome = await render({
          id: `${GRAPH_ID_PREFIX}${context.block.id}`,
          // `engine` 是 T8d 加的：`readGraphBlock` 读出来是什么引擎，就交给
          // 分发层去挑适配器。少了它，```echarts 会被喂给 mermaid。
          engine: block.engine,
          source: block.source,
          viewport,
        });
      } catch (error) {
        // 适配器**承诺**永不 reject（见 `GraphRenderSource`）。真 reject 了说明
        // 注入的东西没守约 —— 按 `engine-threw` 记，与 mermaid 适配器内部
        // 接住引擎异常时用的是同一个原因。
        const message = error instanceof Error ? error.message : String(error);
        outcome = {
          ok: false,
          failure: { engine: block.engine, reason: 'engine-threw', detail: message },
        };
      }

      if (cancelled) {
        return;
      }

      if (!outcome.ok) {
        degrade(outcome.failure);
        return;
      }

      const svg = parseSvg(outcome.svg, doc);
      if (svg === null) {
        // 引擎说成功了，但产物解析不出元素 —— 按 `not-svg` 记（`fallback.ts` 里
        // 那一条说的正是"引擎换了 API、或给回来一个 HTML 包装"）。
        degrade({
          engine: outcome.engine,
          reason: 'not-svg',
          detail: '产物解析不出元素',
        });
        return;
      }

      // 只缓存**渲染成功且解析成功**的产物：降级形态每次都要重画（它便宜，
      // 而且它反映的是"此刻的失败"，不是可以复用的内容）。
      if (cache !== undefined && cacheKey !== null) {
        cache.set(cacheKey, outcome.svg);
      }
      paintRendered(outcome.svg, svg);
    };

    // 用两参 `then(ok, err)` 而不是 `.catch()`：后者会把 `ok` 抛出的异常也吸进
    // 错误分支，于是同一个元素被画两次；而实现里的 bug 应当以 unhandled rejection
    // 的形式**大声**冒出来，不该被降级路径顺手接住。
    void renderOnce().then(undefined, (error: unknown) => {
      // 走到这里说明 `renderOnce` **自己**抛了（不是引擎抛的 —— 那已经在里面接住）。
      // 不许静默：抛出去会变成 unhandled rejection，所以这里显式记一条。
      // eslint 风格上它看着像吞异常，但 `renderOnce` 的每一条失败路径都已经
      // 转成了 `buildDegraded`，能到这里的是本模块自己的 bug。
      throw error;
    });

    // 登记"重画这一块"：主题变更时应用层会逐个调（见 `GraphMountOptions.registerRedraw`）。
    // 登记表在**应用层**：它才知道主题变了；而"哪些图还挂着"只有虚拟化知道。
    const unregisterRedraw = registerRedraw?.(() => {
      void renderOnce().then(undefined, (error: unknown) => {
        throw error;
      });
    });

    return {
      destroy() {
        cancelled = true;
        unregisterRedraw?.();
      },
    };
  };
}

/**
 * 造"渲染成功"的块：`figure[data-block="graph"][data-graph-state="rendered"]` + SVG。
 *
 * `data-block` 从 `code` 换成 `graph`：换标签之后这一块**不再是代码块**，
 * 属性跟着语义走。⚠️ 这不影响 spec 门禁 —— 那道门禁跑的是 `render.ts` 的
 * **序列化输出**（那时还是 `pre[data-block="code"]`），挂载后的 DOM 不在它的
 * 视野里（与 `image/figure.ts` 的 `p → figure` 是同一条分工）。
 *
 * `openViewer` 没注入时**一个按钮都不建**（红线 14：链路没接就不给入口）。
 * 建了的话它带的是**原始字符串**而不是节点：Viewer 会把节点 `append` 进自己的遮罩，
 * 而 `append` 是**移动**语义 —— 正文里那块图会当场空掉，且关掉 Viewer 也回不来。
 *
 * ## 无障碍名：**只补不覆盖**（T12c 收口 §6.4 的"图表 SVG 要有 `<title>` / `aria-label`"）
 *
 * 两个引擎交回来的产物在这一点上并不一样，而这件事**只能靠读产物**发现：
 *
 * * mermaid 自带一整套：`role="graphics-document document"` +
 *   `aria-roledescription="<图型名>"` + 指向它自己那两个 `<title>` / `<desc>` 的
 *   `aria-labelledby` / `aria-describedby`（见 `graph/mermaid.ts` 头注那张表）。
 *   给它再盖一个 `role="img"` 会**丢掉比我们更准的语义**（"这是一份图形文档"
 *   比"这是一张图"精确）。
 * * ECharts 的 SSR 产物**一个都没有** —— 它交回来的就是一张纯 `<svg>`。
 *   读屏用户在那块上听到的是"图形"，没有任何名字。
 *
 * 所以这里的口径是**只补不覆盖**：产物自己带了 `aria-label` 或 `aria-labelledby`
 * 就一个字都不动；两者都没有时才补 `role="img"` + 注入进来的名字。
 * ⚠️ **没注入名字就不补**（而不是拿一个猜的默认值填上）：渲染核心一个中文字面量
 * 都没有，而"补一个英文占位"只会让读屏念出更奇怪的东西。这一条与红线 14 同源 ——
 * 缺什么就如实缺着，别拿看起来像样的东西顶上。
 */
function buildRendered(
  doc: Document,
  svgText: string,
  svg: Element,
  openViewer: GraphViewerEntry | undefined,
  contentLabel: string | undefined,
): Element {
  const figure = doc.createElement('figure');
  figure.setAttribute('data-block', 'graph');
  figure.setAttribute(GRAPH_STATE_ATTR, GRAPH_STATE_RENDERED);
  nameGraph(svg, contentLabel);
  figure.append(svg);

  if (openViewer !== undefined) {
    // 固有尺寸从**字符串**上读（`readViewBox`）：它是产物自带的、与布局无关的量。
    // 读不出来给 0×0，Viewer 据此退回"100% 居中"（那是明确的降级形态）。
    const content: GraphSize = readViewBox(svgText) ?? { width: 0, height: 0 };
    const button = doc.createElement('button');
    // 默认 `type` 是 `submit`：万一这一块落进 `<form>` 里，点一下会提交并刷新页面。
    button.setAttribute('type', 'button');
    button.setAttribute(GRAPH_OPEN_ATTR, GRAPH_OPEN_VIEWER);
    button.setAttribute('aria-label', openViewer.label);
    button.textContent = openViewer.label;
    button.addEventListener('click', () => {
      openViewer.open({ svg: svgText, content });
    });
    figure.append(button);
  }

  return figure;
}

/**
 * 给产物的 `<svg>` 补一个无障碍名 —— **只补不覆盖**（理由见 `buildRendered` 的头注）。
 *
 * 判据是"产物自己有没有名字"，而名字有**两种**写法，缺一不可：
 * `aria-label`（字面名字）与 `aria-labelledby`（指向产物里某个元素的 id）。
 * 只查前者的话，mermaid 那种用 `aria-labelledby` 的产物会被我们盖掉 ——
 * 覆盖的症状是"读屏念的名字从'流程图'变成'图形'"，没有任何报错。
 */
function nameGraph(svg: Element, contentLabel: string | undefined): void {
  if (contentLabel === undefined || contentLabel === '') {
    return;
  }
  if (svg.getAttribute('aria-label') !== null || svg.getAttribute('aria-labelledby') !== null) {
    return;
  }
  // `role="img"`：读屏把整块当一个对象念，而不是去数里面那几十个 `<path>`。
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', contentLabel);
}

/**
 * 造"降级"的块：源码 + 一行小字。
 *
 * 源码块用 `createNode` 建（而不是手搓 `createElement`）—— 它与 `render.ts` 产出的
 * 那个 `pre > code` **必须是同一个形状**，两条路径各写一遍迟早分叉。走 `createNode`
 * 还顺带保证了"源码文本只经过 `textContent`，不经过任何解析"。
 */
function buildDegraded(
  doc: Document,
  block: { readonly language: string; readonly source: string },
  failure: GraphFailure,
  translate: GraphTranslator,
): Element {
  const figure = doc.createElement('figure');
  figure.setAttribute('data-block', 'graph');
  figure.setAttribute(GRAPH_STATE_ATTR, GRAPH_STATE_DEGRADED);

  const codeAttrs: Record<string, string> = {};
  if (block.language !== '') {
    codeAttrs.class = `language-${block.language}`;
    codeAttrs['data-language'] = block.language;
  }
  const pre = element('pre', { 'data-block': 'code' }, [
    element('code', codeAttrs, [text(block.source)]),
  ]);
  figure.append(createNode(pre, doc));

  const fallback = graphFallback({
    language: block.language,
    source: block.source,
    failures: [failure],
  });
  const note = doc.createElement('p');
  note.setAttribute(GRAPH_NOTE_ATTR, fallback.note.key);
  note.textContent = translate(fallback.note);
  figure.append(note);

  return figure;
}
