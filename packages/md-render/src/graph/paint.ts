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
 */

import { createNode } from '../mount.ts';
import { element, text } from '../node.ts';
import { type BlockPlugin } from '../registry.ts';
import { graphFallback, type GraphFailure, type GraphNote } from './fallback.ts';
import { type GraphEngine } from './kind.ts';
import { readGraphBlock } from './plan.ts';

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
 * 图块渲染来源 —— 适配器（`createMermaidAdapter` 的产物）就长这样。
 *
 * **承诺永不 reject**：失败一律走 `{ ok: false, failure }`。这条与 `HighlightSource`
 * 的契约同款，理由也一样 —— 调用方在异步回调里没法接异常，让它以
 * unhandled rejection 的形式冒出来只会变成一个没人认领的报错。
 *
 * 参数形状刻意比 `MermaidRenderInput` **窄**（少一个可选的 `container`）：
 * 于是 `MermaidAdapter` 在 `strictFunctionTypes` 下能直接赋进来（参数逆变），
 * 而本模块不必 import `mermaid.ts` —— 图块这一层不认识任何具体引擎。
 */
export interface GraphRenderSource {
  (input: { readonly id: string; readonly source: string }): Promise<GraphRenderOutcome>;
}

/** 造图块 mounter 需要的东西。全部注入，`md-render` 不持有任何一个的真实现。 */
export interface GraphMounterOptions {
  /** 引擎适配器。 */
  readonly render: GraphRenderSource;
  /** SVG 字符串 → 节点（真机是 `DOMParser`）。 */
  readonly parseSvg: GraphSvgParser;
  /** 文案查表。 */
  readonly translate: GraphTranslator;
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
  const { render, parseSvg, translate } = options;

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

    /** 把 `figure` 换上去。成功与失败**都**走这里，形态只差里面的子节点。 */
    const swapIn = (built: Element): void => {
      parent.replaceChild(built, el);
    };

    const renderOnce = async (): Promise<void> => {
      let outcome: GraphRenderOutcome;
      try {
        outcome = await render({
          id: `${GRAPH_ID_PREFIX}${context.block.id}`,
          source: block.source,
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
        swapIn(buildDegraded(doc, block, outcome.failure, translate));
        return;
      }

      const svg = parseSvg(outcome.svg, doc);
      if (svg === null) {
        // 引擎说成功了，但产物解析不出元素 —— 按 `not-svg` 记（`fallback.ts` 里
        // 那一条说的正是"引擎换了 API、或给回来一个 HTML 包装"）。
        swapIn(
          buildDegraded(
            doc,
            block,
            { engine: outcome.engine, reason: 'not-svg', detail: '产物解析不出元素' },
            translate,
          ),
        );
        return;
      }

      swapIn(buildRendered(doc, svg));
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

    return {
      destroy() {
        cancelled = true;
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
 */
function buildRendered(doc: Document, svg: Element): Element {
  const figure = doc.createElement('figure');
  figure.setAttribute('data-block', 'graph');
  figure.setAttribute(GRAPH_STATE_ATTR, GRAPH_STATE_RENDERED);
  figure.append(svg);
  return figure;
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
