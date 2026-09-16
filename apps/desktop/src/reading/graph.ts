/**
 * 应用侧的图块渲染链路 —— 把 `md-render` 的注入点填上。
 *
 * ## 三件事，三种来源
 *
 * | 注入项 | 真实现 | 为什么在这儿 |
 * |---|---|---|
 * | `render` | `mermaid`（**动态** `import()`） | 引擎只出现在应用层（`md-render` 的运行时依赖仍然只有 markdown-it）。动态 import 让首屏不背 mermaid 的体积 —— 而且**包没装时也不会让 import 期炸**（`pnpm test` 能过） |
 * | `parseSvg` | `DOMParser` + `importNode` | 第八条 DOM 边界。**不走 `innerHTML`** —— 产物来自用户文档里的源码，安全前提与公式那处完全不同（理由写在 `graph/paint.ts` 头注） |
 * | `translate` | 写死的中文表 | 渲染核心只产出 `{ key, params }`（T8a 的设计），查表是应用层的事。⚠️ **T12 的 i18n 批要把这张表换掉** —— 那是这一批唯一的 i18n 债，写在这里是为了让它显眼 |
 *
 * ## 为什么 `render` 是**懒**的，而不是模块级 `import mermaid from 'mermaid'`
 *
 * 两个理由，都不是风格问题：
 *
 * 1. **包还没装。** `mermaid` 不在依赖树里（T8b 记录过：装它被进程级 fs broker 拦住，
 *    要在普通终端跑）。静态 import 会让 `pnpm test` 在 import 期就炸 —— 而这一层
 *    的全部意义是"引擎可以缺席，缺席时降级成源码块"。
 * 2. **它很大。** 首屏不该为"这篇文档可能没有图"付 mermaid 的体积（§4.5 的懒加载口径）。
 *
 * 加载失败 ⇒ `render` 交回一条 `engine-threw` 的失败记录 ⇒ 块降级成源码 + 一行小字。
 * **不抛异常、不静默**：`GraphRenderSource` 的契约就是"永不 reject"。
 */

import {
  createMermaidAdapter,
  type GraphFailure,
  type GraphNoteKey,
  type GraphRenderOptions,
  type GraphRenderOutcome,
  type MermaidAdapter,
} from '@markdownbuddy/md-render';

/**
 * 包名走变量，不走字面量。
 *
 * ⚠️ 这是**故意的**，两处后果都要知道：
 *
 * * 打包器不会尝试解析它（`@vite-ignore`）—— 于是"包不存在"不会变成**构建失败**，
 *   只会在运行时变成一次降级。这是 T8c 想要的（引擎可以缺席）。
 * * 代价是打包后（静态资源）这个 import 也解析不到 `node_modules`。
 *   **T8d 的懒加载批要把它换成真正的动态 import + chunk 拆分**，那时包已经装好了，
 *   并且体积判据（§4.5）会一起落。
 */
const MERMAID_PACKAGE: string = 'mermaid';

/** mermaid 的 default export 里我们用得着的那两个成员。 */
interface MermaidLike {
  readonly version?: string;
  render(
    id: string,
    text: string,
    container?: unknown,
  ): Promise<{ readonly svg: string; readonly diagramType?: string }>;
}

/**
 * 一行小字的文案表。
 *
 * `Record<GraphNoteKey, string>` 而不是 `Record<string, string>`：少写一个键会**编译错**，
 * 而"降级了但没有文案"在界面上是一片空白 —— 那正是 §4.5 明令禁止的形态。
 *
 * ⚠️ **T12 的 i18n 债就在这里**（`code/chrome.ts` 里那几处写死的中文是另一处）。
 */
const NOTE_TEXT: Record<GraphNoteKey, string> = {
  'graph.note.emptyOutput': '图画不出来（引擎交回了空白），已显示源码',
  'graph.note.engineMissing': '图画不出来（没有可用的渲染引擎），已显示源码',
  'graph.note.engineThrew': '图画不出来（引擎报错），已显示源码',
  'graph.note.errorMarker': '图画不出来（源码里有语法错误），已显示源码',
  'graph.note.notSvg': '图画不出来（引擎交回的不是图形），已显示源码',
};

/**
 * 懒加载并缓存适配器。
 *
 * **缓存的是 Promise**（不是它的结果）：两块图同时进视口时只会加载一次引擎 ——
 * 缓存结果的话，第二个调用会在第一个还没 resolve 时又加载一遍。
 */
let adapterPromise: Promise<MermaidAdapter> | null = null;

function loadAdapter(): Promise<MermaidAdapter> {
  adapterPromise ??= (async () => {
    const loaded = (await import(/* @vite-ignore */ MERMAID_PACKAGE)) as {
      readonly default?: MermaidLike;
    } & Partial<MermaidLike>;

    // ESM 与 CJS 两种形状都兜住：打包器不同、mermaid 的导出方式就可能不同，
    // 而这里判错的症状是"图永远渲染不出来"（`default` 是 undefined）。
    const mermaid = loaded.default ?? (loaded as MermaidLike);

    return createMermaidAdapter({
      render: async (id, text, container) => {
        const result = await mermaid.render(id, text, container);
        // ⚠️ mermaid 的**类型声明**里 `diagramType` 是可选的，而适配器的契约
        // （`MermaidRenderResult`）要求它非空 —— 这一层负责把这个差补上。
        // 兜底成 `'unknown'` 而**不是** `''`：空串会被适配器判成 `not-svg`
        // （把"没给图型"误报成"产物不是 SVG"），而 `'unknown'` 让它走完两道闸 ——
        // 真出错的图仍然由**字符串标记**那道闸抓住（见 `graph/mermaid.ts` 头注）。
        return { svg: result.svg, diagramType: result.diagramType ?? 'unknown' };
      },
      // ⚠️ **T8d 待办**：真版本号要从构建期注入。写死 `unknown` 的话，
      // 缓存键的"引擎版本"那一维恒为常数 —— 升级 mermaid 之后用户看到的还是旧图
      // （`graph/cache-key.ts` 头注里点名的三种静默故障之一）。
      version: typeof mermaid.version === 'string' ? mermaid.version : 'unknown',
    });
  })();
  return adapterPromise;
}

/** 把"加载引擎失败"转成一条失败记录。 */
function loadFailure(error: unknown): GraphFailure {
  const detail = error instanceof Error ? error.message : String(error);
  return { engine: 'mermaid', reason: 'engine-threw', detail: `加载 mermaid 失败：${detail}` };
}

/**
 * SVG 字符串 → 节点。
 *
 * ## 为什么必须自己判"解析失败"
 *
 * `DOMParser.parseFromString` **不抛异常** —— 解析失败时它交回一个含
 * `<parsererror>` 元素的文档。不判的话，那个错误文档会被当成"渲染结果"
 * 挂进页面，用户看到一块空白，而 `data-graph-state` 写着 `rendered`。
 * 这条与 mermaid 那条"不抛错但产物是错误图"是同一类陷阱（红线 11）。
 *
 * ## `importNode` 而不是直接 append
 *
 * `parseFromString` 产出的节点属于**另一个文档**，`append` 到本文档会抛
 * `WrongDocumentError`。`importNode(node, true)` 深拷贝进本文档 —— 顺带把
 * "解析出的文档是非活跃的、里面的脚本不会跑"这条性质带过来（`graph/paint.ts` 头注）。
 */
export const parseSvg: GraphRenderOptions['parseSvg'] = (svg, doc) => {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');

  // 见上：解析失败不抛异常，交回的是含 parsererror 的文档。
  if (parsed.getElementsByTagName('parsererror').length > 0) {
    return null;
  }

  const root = parsed.documentElement;
  if (root === null || root.tagName.toLowerCase() !== 'svg') {
    return null;
  }

  return doc.importNode(root, true) as unknown as Element;
};

/** 应用唯一的图块渲染链路。`blocks.ts` 把它注进 `BLOCKS`。 */
export const GRAPH: GraphRenderOptions = {
  render(input) {
    return (async (): Promise<GraphRenderOutcome> => {
      let adapter: MermaidAdapter;
      try {
        adapter = await loadAdapter();
      } catch (error) {
        // 引擎加载不出来也是一种失败，走同一条降级路径 —— 与"引擎报错"分开
        // 只是为了 detail 里那句话更好读（`reason` 仍然是 `engine-threw`）。
        return { ok: false, failure: loadFailure(error) };
      }
      return adapter(input);
    })();
  },
  parseSvg,
  translate: (note) => NOTE_TEXT[note.key],
};
