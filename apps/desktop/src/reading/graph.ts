/**
 * 应用侧的图块渲染链路 —— 把 `md-render` 的注入点填上。
 *
 * ## 注入项与各自的来源
 *
 * | 注入项 | 真实现 | 为什么在这儿 |
 * |---|---|---|
 * | `render` | 按引擎分发的**分发层**（`renderGraph`）→ mermaid / ECharts（**动态** `import()`） | 引擎只出现在应用层（`md-render` 的运行时依赖仍然只有 markdown-it）。两个适配器的入参都比 `GraphRenderSource` **窄**，裁形状是这一层的活（见 `renderGraph` 的注） |
 * | `version` | `ENGINE_VERSIONS` 表（按块自己的引擎查） | 缓存键的一维，且**必须在渲染之前**就能算出来（缓存是先查后渲染）。引擎懒加载 ⇒ 版本只能"加载完之后"才有，于是由本模块持表 |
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
 * 1. **引擎可以缺席。** T8b 时包确实没装（装它被进程级 fs broker 拦住，要在普通终端跑），
 *    静态 import 会让 `pnpm test` 在 import 期就炸；T8d 把 `mermaid@12.0.0` 与
 *    `echarts@6.1.0` 装进 `apps/desktop` 之后这条**不再是当前状态**，但那条契约不变：
 *    这一层的全部意义是"引擎加载失败时降级成源码块"，而静态 import 会让"加载失败"
 *    变成"进程起不来"。
 * 2. **它很大。** 首屏不该为"这篇文档可能没有图"付 mermaid 的体积（§4.5 的懒加载口径）。
 *    T8d 之后这条成了**唯一**理由，也正因为如此它才要**落成门禁**：`pnpm chunks:check`
 *    在**产物**上验"引擎不在入口 chunk、且有 `import()` 接缝"（见 `tools/check-lazy-chunks.mjs`）。
 *
 * 加载失败 ⇒ `render` 交回一条 `engine-threw` 的失败记录 ⇒ 块降级成源码 + 一行小字。
 * **不抛异常、不静默**：`GraphRenderSource` 的契约就是"永不 reject"。
 */

import { MESSAGE_KEYS, createEChartsAdapter, createGraphResultCache, createMermaidAdapter, type EChartsAdapter, type EChartsRender, type GraphEngine, type GraphFailure, type GraphRenderInput, type GraphRenderOptions, type GraphRenderOutcome, type GraphRenderSource, type GraphResultCache, type GraphTheme, type MermaidAdapter } from '@markdownbuddy/md-render';

import { mediaQueryMatches, watchMediaQuery } from './media.ts';
import { contentLabel, openGraphViewer } from './graphViewer.ts';
import { t } from '../locales/i18n.ts';
import { parseSvg } from './svg.ts';

// 转发出去：`graph.test.ts` 与将来的调用方按 `graph.ts` 找它。
// 写成 `import` + `export { … }` 而不是 `export { … } from './svg.ts'`：
// 后者**不建立本地绑定**，而下面 `GRAPH.parseSvg` 要用到这个标识符。
export { parseSvg };

/**
 * 引擎包名**只以字面量**出现在 `import()` 的位置，**一处都不留变量**。
 *
 * ⚠️ T8c 时这里写的是 `import(/* @vite-ignore *\/ MERMAID_PACKAGE)`，理由是"包还没装，
 * 静态 import 会让 `pnpm test` 在 import 期就炸"。T8d 把包装上了（mermaid 12.0.0 与
 * echarts 6.1.0 都进了 `apps/desktop` 的 dependencies），那条理由消失，
 * 而它的代价开始显形：`@vite-ignore` 让打包器**不解析**这个说明符 ⇒ 产物里
 * `import('mermaid')` 原样保留 ⇒ 浏览器解析不到 `node_modules` ⇒
 * **图永远渲染不出来**（降级成源码块，不报错 —— §4.5 点名的静默故障形态）。
 *
 * 所以 T8d 把变量**只**留在 `loadEngine` 的形参上（那是个收 `() => Promise` 的
 * 装载器，不碰说明符），两个调用点 `loadMermaid` / `loadECharts` 各自传**字面量**
 * —— 字面量是打包器唯一能切 chunk 的形态，`pnpm build:desktop` 的体积判据
 * 盯的就是它（见 §4.5 的懒加载口径）。
 */

/** mermaid 的 default export 里我们用得着的那两个成员。 */
interface MermaidLike {
  /**
   * ⚠️ 声明了但**不读** —— 实测它的 ESM 入口**不暴露版本**
   * （`mermaid.default.version` 是 `undefined`，`mermaidAPI` 上也没有）。
   * 版本号只能从 `mermaid/package.json` 读（见 `ENGINE_VERSIONS` 的注）。
   * 留着这一行是为了记下"这条路上没有版本"，免得下一个人再去试一遍。
   */
  readonly version?: string;
  render(
    id: string,
    text: string,
    container?: unknown,
  ): Promise<{ readonly svg: string; readonly diagramType?: string }>;
}

/** ECharts 的命名空间里我们用得着的成员（SSR 通路，见 `graph/echarts.ts` 头注）。 */
interface EChartsLike {
  readonly version?: string;
  init(
    dom: unknown,
    theme: unknown,
    opts: {
      readonly renderer: string;
      readonly ssr: boolean;
      readonly width: number;
      readonly height: number;
    },
  ): {
    setOption(option: unknown): void;
    renderToSVGString(): string;
    dispose(): void;
  };
}

/**
 * 每个引擎的**真实版本号** —— 引擎加载完就填进去。
 *
 * ## 为什么必须由这一层持有
 *
 * 缓存键要"源码 + 主题 + 宽高 + **引擎版本**"四维（`graph/cache-key.ts` 头注），
 * 而版本号得**在渲染之前**就能算出来（缓存是先查后渲染）。引擎是懒加载的，
 * 所以版本只能"加载完之后"才有 —— 于是本模块持有一张表，
 * `GRAPH.version(engine)` 按块自己的引擎去查。
 *
 * ⚠️ **不能**把它写成一个手写常量：那样在升级引擎时没有人会想起去改，
 * 于是"引擎版本"这一维事实上恒为常数、等于没做。
 *
 * ## 版本号从哪来（两个引擎不一样，都是实测的）
 *
 * * **ECharts** —— `echarts.version` 就在模块命名空间上（实测 `'6.1.0'`）。
 * * **Mermaid** —— 它的 ESM 入口**不暴露**版本（`mermaid.default.version` 是
 *   `undefined`，`mermaidAPI` 上也没有），但它的 `package.json` 可以 import
 *   （实测 `import('mermaid/package.json', { with: { type: 'json' } })` → `12.0.0`）。
 *   这是一个**小 JSON**，与引擎本体是两个 chunk。
 */
const ENGINE_VERSIONS = new Map<GraphEngine, string>();

/** 记一次版本号。**只填不覆盖**（同一个引擎只加载一次，重复填没有意义）。 */
function rememberVersion(engine: GraphEngine, version: unknown): void {
  if (typeof version === 'string' && version.trim() !== '' && !ENGINE_VERSIONS.has(engine)) {
    ENGINE_VERSIONS.set(engine, version);
  }
}

/**
 * 懒加载并缓存适配器 —— **每个引擎一个 Promise**。
 *
 * 缓存的是 Promise（不是它的结果）：两块图同时进视口时只会加载一次引擎 ——
 * 缓存结果的话，第二个调用会在第一个还没 resolve 时又加载一遍。
 */
type AdapterKey = GraphEngine | 'echarts-print';
const ADAPTERS = new Map<AdapterKey, Promise<unknown>>();

/** 只加载一次。`loader` 里写**字面量**的说明符（见文件头那条注）。 */
function loadEngine(engine: AdapterKey, loader: () => Promise<unknown>): Promise<unknown> {
  const existing = ADAPTERS.get(engine);
  if (existing !== undefined) {
    return existing;
  }
  const started = loader();
  ADAPTERS.set(engine, started);
  return started;
}

/** 加载 mermaid 的适配器。 */
function loadMermaid(): Promise<MermaidAdapter> {
  return loadEngine('mermaid', async () => {
    // ⚠️ 字面量说明符：打包器据此把 mermaid 切成独立 chunk（首屏不背它的体积）。
    const loaded = (await import('mermaid')) as { readonly default?: MermaidLike } & Partial<MermaidLike>;
    // ESM 与 CJS 两种形状都兜住：打包器不同、mermaid 的导出方式就可能不同，
    // 而这里判错的症状是"图永远渲染不出来"（`default` 是 undefined）。
    const mermaid = loaded.default ?? (loaded as MermaidLike);

    // 版本号从 package.json 读（它的 ESM 入口不暴露版本，见 `ENGINE_VERSIONS` 的注）。
    const pkg = (await import('mermaid/package.json', { with: { type: 'json' } })) as {
      readonly default?: { readonly version?: string };
    };
    rememberVersion('mermaid', pkg.default?.version);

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
      version: ENGINE_VERSIONS.get('mermaid') ?? 'unknown',
    }) as MermaidAdapter;
  }) as Promise<MermaidAdapter>;
}

/**
 * 加载 ECharts 的适配器。
 *
 * 注入的 `render` 走 ECharts 的 **SSR 通路**（`renderer: 'svg'` + `ssr: true`），
 * 与 `graph/echarts.ts` 头注里实测的那一段逐字一致 —— 那条通路不需要 DOM，
 * 所以同一个实现在真机与裸 Node 里跑出来是同一个东西。
 *
 * ⚠️ `dispose()` 放在 `finally` 里：每渲染一块就 `init` 一个实例，不回收的话
 * 每块泄漏一个（挂着定时器与事件），而"这篇文档有 800 张图"是完全正常的输入。
 * 产物是**字符串**，所以回收实例不影响它。
 */
function loadECharts(print = false): Promise<EChartsAdapter> {
  return loadEngine(print ? 'echarts-print' : 'echarts', async () => {
    const echarts = (await import('echarts')) as EChartsLike & { readonly default?: EChartsLike };
    // ESM / CJS 两种形状都兜住（理由与 mermaid 那一处相同）。
    const api = echarts.default ?? echarts;
    rememberVersion('echarts', api.version);

    const render: EChartsRender = async (config, viewport) => {
      const chart = api.init(null, !print && GRAPH_RUNTIME.theme() === 'dark' ? 'dark' : null, {
        renderer: 'svg',
        ssr: true,
        width: viewport.width,
        height: viewport.height,
      });
      try {
        chart.setOption(config);
        return { svg: chart.renderToSVGString() };
      } finally {
        chart.dispose();
      }
    };

    return createEChartsAdapter({ render, version: ENGINE_VERSIONS.get('echarts') ?? 'unknown' });
  }) as Promise<EChartsAdapter>;
}

/** 把"加载引擎失败"转成一条失败记录。 */
function loadFailure(engine: GraphEngine, error: unknown): GraphFailure {
  const detail = error instanceof Error ? error.message : String(error);
  return { engine, reason: 'engine-threw', detail: `加载 ${engine} 失败：${detail}` };
}

/**
 * 按引擎挑适配器 —— **分发层**。
 *
 * ## 为什么必须在这一层做，而不是让 `md-render` 认识引擎
 *
 * 渲染核心零运行时依赖（红线），所以 `graph/paint.ts` 只把 `engine` 交给注入的
 * `render`，自己不 import 任何引擎。两个具体适配器的入参都比分发层的入参**窄**
 * （mermaid 要容器、ECharts 要尺寸），所以它们**不能**直接赋进 `GraphRenderSource`
 * —— 裁形状是这里的活（见 `GraphRenderInput` 的注）。
 *
 * ## 没有适配器的引擎：`engine-missing`，不是抛
 *
 * `graphEngineFor` 认下的引擎都在 `GRAPH_ENGINES` 里，而**本批只实现了两个**
 * （见 `graph/kind.ts` 头注：D2 / Vega-Lite / Chart.js 都不做）。真遇到没实现的
 * 那一个，走的是与"引擎报错"同一条降级路径 —— 源码块 + 一行小字，
 * 而 `detail` 里点名是哪个引擎、为什么没有。
 *
 * ## `version` 为什么挂在这个函数上，而不是 `GRAPH` 的一个键
 *
 * 因为 `GraphRenderSource` 是个**可调用对象**：`version` 是它的一个属性
 * （`graph/paint.ts`），而不是 `GraphMounterOptions` 的同级字段。写成
 * `{ render, version }` 会编译错（`'version' does not exist in type
 * 'GraphMounterOptions'`），而"顺手把它删掉让编译过"正是 T8c 那个静默故障的成因
 * —— 应用里缓存从此再也没生效过（见 `GRAPH` 的注）。
 *
 * 写法与 `graph/echarts.ts` 里 `Object.assign(renderOnce, { version })` 同款。
 */
// Export independently of live theme changes. Do not disturb the reading cache.
export async function renderExportGraph(input: GraphRenderInput): Promise<GraphRenderOutcome> {
  if (input.engine !== 'echarts') return renderGraph(input);
  const adapter = await loadECharts(true);
  return adapter({ id: input.id, source: input.source, viewport: input.viewport });
}

const renderGraph: GraphRenderSource = Object.assign(
  async (input: GraphRenderInput): Promise<GraphRenderOutcome> => {
    const { engine } = input;

    if (engine === 'mermaid' || engine === 'echarts') {
      let adapter: MermaidAdapter | EChartsAdapter;
      try {
        adapter = engine === 'mermaid' ? await loadMermaid() : await loadECharts();
      } catch (error) {
        // 引擎加载不出来也是一种失败，走同一条降级路径 —— 与"引擎报错"分开
        // 只是为了 detail 里那句话更好读（`reason` 仍然是 `engine-threw`）。
        return { ok: false, failure: loadFailure(engine, error) };
      }
      // 裁成那个适配器认的形状：`viewport` 只给 ECharts，`engine` 谁都不给
      // （适配器自己知道自己是哪个引擎，再传一遍就是第二份口径）。
      return engine === 'mermaid'
        ? (adapter as MermaidAdapter)({ id: input.id, source: input.source })
        : (adapter as EChartsAdapter)({
            id: input.id,
            source: input.source,
            viewport: input.viewport,
          });
    }

    return {
      ok: false,
      failure: {
        engine,
        reason: 'engine-missing',
        detail: `本版本还没有实现 ${engine} 引擎（见 docs/04 §2.3）`,
      },
    };
  },
  {
    /**
     * 缓存键的第四维，**按块自己的引擎**取。
     *
     * 表里查不到（引擎还没加载完）⇒ `undefined` ⇒ mounter 不缓存。
     * 这是**安全方向**：宁可多画一次，也不要拿一个猜的版本号去命中旧条目
     * （`GraphRenderSource.version` 的注里写了代价 —— 每个引擎的前两次渲染不命中）。
     */
    version: (engine: GraphEngine): string | undefined => ENGINE_VERSIONS.get(engine),
  },
);

/**
 * 一行小字的文案表 —— **已经搬走了**（T12d）。
 *
 * 它原来在这里（`Record<GraphNoteKey, string>`），T12d 搬进
 * `apps/desktop/src/locales/zh-CN.ts` 那张**唯一的**中文表里。理由：
 * "界面上的中文"此前散在两处（这里 + `code/chrome.ts` 里写死的那些），
 * 而加英文表时**必然漏掉一处** —— 那种漏翻不会报错，只会让英文用户看见中文。
 *
 * 类型上的穷尽性没丢：那张表的类型是 `Record<MessageKey | GraphNoteKey, string>`，
 * 少一个键照样**编译错**。这里只剩一个转发（`GRAPH.translate` 直接给它）。
 */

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

/**
 * 应用唯一的图块渲染链路。`blocks.ts` 把它注进 `BLOCKS`。
 *
 * ## ⚠️ T8d 修掉的一处静默故障：`version` 从来没挂上过
 *
 * T8c 把 `GraphRenderSource.version` 从字符串改成了函数，但**忘了给 `GRAPH` 挂上**。
 * 后果不是报错，是 `render.version === undefined` ⇒ mounter 里
 * `cacheKey` 恒为 `null` ⇒ **应用里缓存从来没生效过**：每块图每次进视口都重画一遍
 * （mermaid 一次渲染几十毫秒，图表更久），而且没有任何迹象 ——
 * 看起来只是"滚动有点卡"。
 *
 * 现在版本挂在 `renderGraph` 自己身上（`Object.assign`，见那个函数的注），
 * 于是"缓存三件套"（`cache` + `theme` + `version`）在类型上就是一起给的，
 * 少一个要显式删掉才会编译过。
 */
export const GRAPH: GraphRenderOptions = {
  render: renderGraph,
  parseSvg,
  // 图块降级小字：查 `locales/zh-CN.ts` 那张唯一的表（T12d 之前这里有一份 `NOTE_TEXT`）。
  // `GraphNote` 与 `Message` 是同一个形状（`{ key, params }`）⇒ 同一只 `t` 通吃。
  translate: t,
  cache: GRAPH_RUNTIME.cache,
  theme: () => GRAPH_RUNTIME.theme(),
  registerRedraw: (redraw) => GRAPH_RUNTIME.registerRedraw(redraw),
  // 正文那块图的**无障碍名**（T12c）：ECharts 的 SSR 产物一个名字都没有，
  // 由 `md-render` 的 `nameGraph()` 补上；mermaid 自带 `aria-labelledby`，它不覆盖。
  // 与 Viewer 里那份共用同一个串 —— 真源在 `graphViewer.ts`。
  get contentLabel() { return contentLabel(); },
  openViewer: {
    get label() { return t(MESSAGE_KEYS.viewerOpen); },
    open: openGraphViewer,
  },
};
