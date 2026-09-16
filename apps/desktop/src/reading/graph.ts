/**
 * 应用侧的图块渲染链路 —— 把 `md-render` 的注入点填上。
 *
 * ## 注入项与各自的来源
 *
 * | 注入项 | 真实现 | 为什么在这儿 |
 * |---|---|---|
 * | `render` | `mermaid`（**动态** `import()`） | 引擎只出现在应用层（`md-render` 的运行时依赖仍然只有 markdown-it）。动态 import 让首屏不背 mermaid 的体积 —— 而且**包没装时也不会让 import 期炸**（`pnpm test` 能过） |
 * | `parseSvg` | `DOMParser` + `importNode` | 第八条 DOM 边界。实现挪到了 `svg.ts` —— 正文与 Viewer 共用那一份 |
 * | `translate` | 写死的中文表 | 渲染核心只产出 `{ key, params }`（T8a 的设计），查表是应用层的事。⚠️ **T12 的 i18n 批要把这张表换掉** —— 那是这一批唯一的 i18n 债，写在这里是为了让它显眼 |
 * | `cache` / `theme` | `GRAPH_RUNTIME` | **必须一起给**：缓存键要"源码 + 主题 + 宽高 + 引擎版本"四维，缺主题那一维就会"换主题后还是旧配色" |
 * | `registerRedraw` | `GRAPH_RUNTIME` | 主题变更时重渲染**已经挂着**的图。mermaid 把颜色**内联**在 SVG 里，换 CSS 对已经画出来的那张图毫无作用 |
 * | `openViewer` | `graphViewer.ts` | 正文那个"放大查看"按钮的入口 |
 *
 * 上面六项是 `md-render` 要的注入。另外这里还导出 `watchGraphTheme` ——
 * 它是"主题变了"的**来源**（`<html>` 的属性 + 系统配色两条），由 `DocumentBody`
 * 在挂载时接上；运行时那边只负责"换值 → 清缓存 → 重画"。
 *
 * ## 为什么主题是**推**进来的（`GRAPH_RUNTIME.setTheme`）而不是这里现读 DOM
 *
 * 读 `<html data-mb-theme>` 是 `app/preferences.ts` 的活（"跟随系统"= 属性不存在，
 * 见那个文件头）。这里再读一遍就等于**第二份**主题解析口径，而两份口径分叉的表现
 * 恰好是本批要防的那条：缓存键里的主题与界面上真实的主题不一致 ——
 * 图不会报错，只会一直是旧配色。
 *
 * 所以 `DocumentBody` 负责**把变更推过来**（它本来就在盯 `<html>` 的属性），
 * 这里只存着当前值、并在变更时清缓存 + 重画。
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
  createGraphResultCache,
  createMermaidAdapter,
  type GraphFailure,
  type GraphNoteKey,
  type GraphRenderOptions,
  type GraphRenderOutcome,
  type GraphResultCache,
  type GraphTheme,
  type MermaidAdapter,
} from '@markdownbuddy/md-render';

import { mediaQueryMatches, watchMediaQuery } from './media.ts';
import { openGraphViewer } from './graphViewer.ts';
import { parseSvg } from './svg.ts';

// 转发出去：`graph.test.ts` 与将来的调用方按 `graph.ts` 找它。
// 写成 `import` + `export { … }` 而不是 `export { … } from './svg.ts'`：
// 后者**不建立本地绑定**，而下面 `GRAPH.parseSvg` 要用到这个标识符。
export { parseSvg };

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
 * 图块运行时 —— 结果缓存、当前主题、以及"重画已经挂着的那几块"的登记表。
 *
 * ## 为什么是一个对象，而不是三个模块级变量
 *
 * 因为**测试要能隔离**。模块级可变状态会让用例之间互相污染（顺序一变就红），
 * 而这里的三个字段又确实要一起变（换主题 = 存新值 + 清缓存 + 逐个重画）。
 * 做成工厂 + 一个应用单例，测试拿 `createGraphRuntime()` 造干净的实例。
 *
 * ## `setTheme` 为什么返回布尔值
 *
 * 调用方是 `DocumentBody` 的一个 `MutationObserver`，而那个观察器**同时**盯着
 * 字号变化（`<html>` 的 `style`）。`<html>` 上任何一处属性变动都会把回调叫醒，
 * 而"主题没变"是绝大多数情况 —— 返回 `false` 让调用方能一眼看出"这次什么都没发生"，
 * 也顺带成了断言里可读的信号（"主题真的变了"与"我们以为变了"是两回事）。
 */
export interface GraphRuntime {
  /** 渲染结果缓存。`md-render` 侧的 mounter 每挂一块都会问它。 */
  readonly cache: GraphResultCache;
  /** 当前主题（缓存键的一维）。 */
  theme(): GraphTheme;
  /**
   * 换主题：存新值 → 清缓存 → 重画**已经挂着**的图。返回"真的换了没有"。
   *
   * 清缓存不是可选项：旧条目是按**旧主题的键**存的，换主题之后它们永远命中不了，
   * 留着只是占内存。而重画必须做 —— mermaid 把颜色**内联**在 SVG 里，
   * 换 CSS 对已经画出来的那张图毫无作用（§4.5 点名"这一条极易踩坑"）。
   */
  setTheme(next: GraphTheme): boolean;
  /** 登记"重画这一块"，返回注销函数（mounter 的 `destroy` 会调它）。 */
  registerRedraw(redraw: () => void): () => void;
}

/** 造一个干净的图块运行时。 */
export function createGraphRuntime(initial: GraphTheme = 'light'): GraphRuntime {
  const cache = createGraphResultCache();
  const redraws = new Set<() => void>();
  let current = initial;

  return {
    cache,
    theme: () => current,
    setTheme(next) {
      if (next === current) {
        return false;
      }
      current = next;
      cache.clear();
      // 快照遍历：重画回调里可能有人 `destroy()`（那会从集合里删自己），
      // 直接遍历一个正在被改的 Set 会漏掉后面的项。
      for (const redraw of [...redraws]) {
        redraw();
      }
      return true;
    },
    registerRedraw(redraw) {
      redraws.add(redraw);
      return () => {
        redraws.delete(redraw);
      };
    },
  };
}

/**
 * 应用唯一的图块运行时。
 *
 * ⚠️ **启动时不知道主题**（那要读 `<html>`，而本模块在裸 Node 里也会被 import）。
 * 所以初值是中性的 `light`，由 `DocumentBody` 在挂载前推一次真值
 * （`setTheme` 在值相同时是空操作，所以重复推没有代价）。
 */
export const GRAPH_RUNTIME: GraphRuntime = createGraphRuntime();

/**
 * 主题档位写在 `<html>` 上的属性。
 *
 * 真源是 `app/preferences.ts` 的 `applyPreferences`（**`system` 档要删属性**，
 * 不是写 `"system"`）。这里只读，不写。
 */
export const GRAPH_THEME_ATTR = 'data-mb-theme';

/**
 * "跟随系统时真实主题是暗的吗"那一条查询。
 *
 * 提成常量是因为它有**两个**消费者（`resolveGraphTheme` 读一次、`watchGraphTheme`
 * 订一次），而两处写错任何一处都不会报错 —— 只会让"系统配色变了"这件事
 * 在一半的路径上不生效。
 */
export const GRAPH_DARK_QUERY = '(prefers-color-scheme: dark)';

/**
 * 从 `<html>` 上解析出**真实**主题。
 *
 * "跟随系统"= 属性不存在（见 `app/preferences.ts` 的注：写 `data-mb-theme="system"`
 * 会让令牌层的 `:not([data-mb-theme])` 全部落空、主题卡在浅色），
 * 那种情况下真实主题由媒体查询决定 —— 这与令牌层 `emit.ts` 的口径是同一条。
 *
 * ⚠️ 它读的是**全局 `document`**（只在省略参数时），所以省略参数的调用只该发生在
 * 应用里（不要在裸 Node 测试里调）。传 `root` 进去则是纯函数。
 */
export function resolveGraphTheme(root: Element = document.documentElement): GraphTheme {
  const explicit = root.getAttribute(GRAPH_THEME_ATTR);
  if (explicit === 'dark' || explicit === 'light') {
    return explicit;
  }
  return mediaQueryMatches(GRAPH_DARK_QUERY) ? 'dark' : 'light';
}

/** `MutationObserver` 里我们用到的那两个成员。 */
interface MutationObserverLike {
  observe(
    target: Node,
    options: { readonly attributes: boolean; readonly attributeFilter: readonly string[] },
  ): void;
  disconnect(): void;
}

/** 构造器形状。回调不收参数 —— 我们只关心"变了"，不关心变了什么。 */
interface MutationObserverCtorLike {
  new (callback: () => void): MutationObserverLike;
}

/**
 * 把"真实主题"的变化接到图块运行时上。交回**退订函数**。
 *
 * ## 为什么要订阅，而不是每次渲染现读
 *
 * 因为图块的颜色**内联在 SVG 里**（引擎画的），换 CSS 对已经画出来的那张图
 * 毫无作用 —— §4.5 点名"这一条极易踩坑"。所以主题一变就得**重画**，而"变了"
 * 这件事必须有人通知。
 *
 * ## 两个来源，**都要**盯
 *
 * | 来源 | 什么时候是真值 |
 * |---|---|
 * | `<html data-mb-theme>` 属性 | 用户显式选了亮 / 暗 |
 * | `prefers-color-scheme` | **跟随系统**（属性不存在）—— 而这是默认档位 |
 *
 * 少了第二个的症状很具体：用户把系统切成暗色，整个界面跟着变了（令牌层是纯 CSS，
 * 不需要 JS），**只有图还是浅色**。而且它不产生任何属性变化，所以属性观察器
 * 一条都收不到。
 *
 * ## 为什么不必自己比对"变了没有"
 *
 * `GraphRuntime.setTheme` 在值相同时返回 `false` 并且什么都不做（见那个接口的注）。
 * 这里两次订阅都可能被无关的变动叫醒（`<html>` 上还有版式与字号），
 * 把去重放在运行时那一处，两条路径就只有**一份**判据。
 *
 * ## 初始那次推送不能省
 *
 * `GRAPH_RUNTIME` 的初值是中性的 `light`（启动时读不到 `<html>`，而且这个模块
 * 在裸 Node 里也会被 import）。不推的话，"系统是暗色 + 跟随系统"的用户第一眼
 * 看到的是**浅色图**，而切一下主题就好了 —— 这种"重启才复现"的毛病最难查。
 */
export function watchGraphTheme(
  root: Element,
  runtime: GraphRuntime = GRAPH_RUNTIME,
): () => void {
  runtime.setTheme(resolveGraphTheme(root));

  const Observer = (globalThis as { MutationObserver?: MutationObserverCtorLike })
    .MutationObserver;
  let observer: MutationObserverLike | null = null;
  if (typeof Observer === 'function') {
    observer = new Observer(() => {
      runtime.setTheme(resolveGraphTheme(root));
    });
    observer.observe(root, { attributes: true, attributeFilter: [GRAPH_THEME_ATTR] });
  }

  const stopMedia = watchMediaQuery(GRAPH_DARK_QUERY, () => {
    runtime.setTheme(resolveGraphTheme(root));
  });

  return () => {
    observer?.disconnect();
    stopMedia?.();
  };
}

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
  cache: GRAPH_RUNTIME.cache,
  theme: () => GRAPH_RUNTIME.theme(),
  registerRedraw: (redraw) => GRAPH_RUNTIME.registerRedraw(redraw),
  openViewer: {
    label: '放大查看',
    open: openGraphViewer,
  },
};
