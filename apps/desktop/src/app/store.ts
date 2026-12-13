/**
 * 应用状态。
 *
 * ## 为什么把"渲染树"也放进 store
 *
 * 大纲侧栏要标题、正文要节点。如果两边各自解析一次，就会得到两份锚点 ——
 * 而锚点必须一致（Slugger 的重名编号依赖遍历顺序），否则"点大纲跳转"会跳错。
 * 所以**一次解析、两处消费**：`openPath` 里解析一次，`rendered` 同时喂给两者。
 *
 * ## M0 的已知取舍
 *
 * 解析发生在主线程。实施方案 §4.1 把解析安排在 Worker 里，但 Worker 池是 M2 的
 * 交付物（`workers/`）。M0 先用主线程 + 实测；1MB / 2 万行的首屏预算（300ms）
 * 在这个规模上通常够用。这条取舍是**已知的、有主的**，不是忘了。
 *
 * ## 编辑 → 文档 → 磁盘（T9b）
 *
 * 编辑态的正文有两条出口，一条立刻、一条去抖：
 *
 * | 动作 | 时机 | 为什么 |
 * |---|---|---|
 * | `setDocumentText` 写进 `document.text` | **立刻** | 正文是文档的真源。编辑器只负责"如实上报"，落点在这儿 |
 * | 重解析 `rendered` | 去抖 `RENDER_DELAY_MS` | 打字时每个字符都全量解析一遍会卡；而正文与大纲共用这一次解析 |
 * | 写盘 | **只在按保存键时** | 显式保存。编辑态**没有**自动保存 —— 见 `saveDocument` 的注释 |
 *
 * `dirty` 不是这里维护的字段，是从 `savedText` 派生出来的（`app/save.ts` 的
 * `isDirty`）。理由在那个文件头注里：派生写法让"保存期间用户又打了一个字"
 * 不可能被误标成已保存。
 *
 * ## 外部变更（T9e）
 *
 * 别人（多半是 AI 代理）改了用户正打开着的文件时，用户必须知道。这一层负责
 * 三件事，各自的判据都在别处、这里只做接线与状态：
 *
 * | 事 | 判据在哪 | 写错的症状 |
 * |---|---|---|
 * | 这次"磁盘变了"算不算外部变更 | `shell/external.ts` 的 `classifyChange` | 自己保存一次就弹一条横幅 |
 * | 那个状态下横幅该给哪些动作 | 同文件的 `promptFor` | **有未保存改动时给出接受，一点就丢** |
 * | 屏幕上画哪几行 | `shell/diff.ts` 的 `collapseUnchanged` | 改动淹没在无关正文里 |
 *
 * ⚠️ 三条**知道磁盘变了**的通路都汇到 [`AppState.refreshExternal`]：文件监听
 * （常规）、切回一个后台标签（它在后台时判定不了，见 `staleTabs`）、以及保存
 * 被闸门拦下（`CHANGED_ON_DISK_CODE`）。分散成三份实现的话，第三份迟早会漏掉
 * 某一档判定 —— 而它的症状是"那条横幅该出现的时候不出现"。
 */

import {
  MESSAGE_KEYS,
  blockText,
  insertChartFence,
  renderDocument,
  splitBlocks,
  type BlockRange,
  type GlobalInputs,
  type Heading,
  type RenderNode,
} from '@markdownbuddy/md-render';
import { create } from 'zustand';

import { detectLanguage, normalizeLanguage, t, type LanguageChoice } from '../locales/i18n.ts';
import { type RevealMiss } from '../editor/tableReveal.ts';
import { type AnnotationMiss } from '../editor/annotation-placement.ts';
import { carryBlockTexts, moveBlockIndex, type ReuseDecision } from './reparse.ts';
import { findInBlocks, type FindHit, type FindResults } from '../shell/find.ts';
import { clampSelection, moveSelection } from '../shell/selection.ts';
import {
  canOpenTab,
  closeTab as closeTabList,
  hasTab,
  MAX_TABS,
  openTab,
  replaceTab,
  tabDirtyOf,
  tabFromPath,
  tabIndexForNumber,
  tabOf,
  withTabDirty,
  type TabRef,
} from '../shell/tabs.ts';
import {
  assetUrl,
  createMarkdownFile,
  ensureSample,
  initialDocumentPath,
  MarkdownBuddyError,
  openDocument,
  pickDocument,
  pickSaveTarget,
  probeFonts as probeFontsIpc,
  readDocument,
  saveAsUtf8,
  saveDocument as saveDocumentIpc,
  sessionForget,
  sessionLoad,
  sessionRemember,
  sessionSaveView,
  sessionSetTabs,
  toError,
  watchSet,
} from '../ipc/index.ts';
import type { DocumentSnapshot, FontReport, SessionData, ViewUpdate, WatchPlan } from '../ipc/types.ts';
import {
  classifyChange,
  promptFor,
  type ChangePrompt,
  type ChangeVerdict,
} from '../shell/external.ts';
import { applySaveReport, CHANGED_ON_DISK_CODE, isDirty } from './save.ts';
import { openingBlocks, yieldForReadingStart } from './readingStart.ts';
import { type CellSelection } from './table-selection.ts';
import {
  applyPreferences,
  cachePreferences,
  clampFontScale,
  DEFAULT_PREFERENCES,
  FONT_SCALE_STEP,
  type LayoutChoice,
  normalizePreferences,
  normalizeSyncDirs,
  normalizeViewMode,
  type Preferences,
  readCachedLanguage,
  readFirstPaintPreferences,
  type ThemeChoice,
  type ViewMode,
} from './preferences.ts';

/** 一次解析的产物：正文节点 + 大纲。 */
interface RenderedDocument {
  /**
   * 产出这份树的**那份源码**（2026-10-27 第七批）。
   *
   * ⚠️ 没有它就算不出"这次编辑改了哪一段" —— `blockRanges` 只知道位置、不知道
   * 字节。而 `reparse.ts` 的 `changeBetween` 要的正是"上一份源码"与"这一份"。
   *
   * 它与 `document.text` **可能不同**：编辑态重解析有 250ms 去抖，窗口里用户
   * 接着打字时，树上挂的是上一次解析时的文本。
   */
  readonly text: string;
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /**
   * 每一块的源码区间（与 `nodes` 等长），**下一轮算增量要用**。
   *
   * 它是 `md-render` 的 `blockRanges` 原样带过来的一列 —— 不派生、不加工。
   */
  readonly ranges: readonly (BlockRange | null)[];
  /**
   * 这一次解析的**全局输入指纹**（跨块状态：引用定义 / 脚注 / 标题锚点）。
   *
   * 下一轮拿它与新的那一份比，就知道"别的块会不会被我改坏"。它是
   * `planReuse` 的第二个输入，与 `ranges` 来自**同一次**解析。
   */
  readonly globals: GlobalInputs;
  /**
   * 这一轮"哪些块的可见文字是沿用上一轮的"（T14 第七批的**第一个生产消费者**）。
   *
   * ⚠️ 它只是**诊断 + 判据**的载荷：最终那一列已经落在 `blockTexts` 里了。
   * 留在这里是为了让"这一次到底复用了几个块"能被断言 —— 否则"一个都没复用"
   * 与"全都复用对了"在结果上无法区分（工作约定 §二十）。
   */
  readonly reuse: ReuseDecision;
  /**
   * 每一块的**可见文字**（T9d 第二批），下标与块号一致。
   *
   * ⚠️ 它必须与 `nodes` **同一次解析**产出的：切块用的是 `splitBlocks`，
   * 而虚拟化控制器在 `mountVirtualDocument` 里也会切一次。两处同源、同序，
   * 所以"查找命中第 3 块"与"控制器挂的第 3 块"是同一块。
   *
   * 写在这里（而不是让正文组件现算）有两个理由：解析那一次已经遍历过整棵树，
   * 顺手摊平是零额外成本；而**放进这个对象里**意味着它不可能与 `nodes` 分家
   * —— 两个属性永远来自同一次 `renderOf`。
   */
  readonly blockTexts: readonly string[];
}

/**
 * 把一份快照解析成渲染树。**这是"正文变成渲染树"的唯一口径。**
 *
 * 打开文档与编辑态重解析都走这里。各写一遍的症状是"某一处忘了把图片路径
 * 换成 asset 地址"—— 那一路的图片会静默消失（WebView 加载不了本地文件）。
 *
 * ## 第二个参数是"上一份"（2026-10-27 第七批）
 *
 * 给了它就顺手算一次增量：`reparse.ts` 的 `carryBlockTexts` 决定"哪几块的
 * 可见文字还能照搬"。**不给就是全量**（第一次打开、换文档）。
 *
 * ⚠️ 它**不省解析** —— `renderDocument` 仍然是整篇的，理由见 `reparse.ts` 头注
 * （块的渲染树不是它自己源码的函数）。省的是"逐块摊平文字"那一遍。
 * ⚠️ 上一份来自**别的文档**时不需要特别处理：认块靠的是"区间 + 指纹"，
 * 两样都对上才沿用，而那时两边的字节本来就是一回事。
 */
function renderOf(
  snapshot: DocumentSnapshot,
  previous: RenderedDocument | null = null,
): RenderedDocument {
  const rendered = renderDocument(snapshot.text, {
    resolveImage: (src) => assetUrl(src, snapshot.directory),
  });

  const blocks = splitBlocks(rendered.nodes, rendered.blockRanges);

  const reuse = carryBlockTexts(
    previous === null
      ? null
      : {
          text: previous.text,
          ranges: previous.ranges,
          globals: previous.globals,
          blockTexts: previous.blockTexts,
        },
    {
      text: snapshot.text,
      ranges: rendered.blockRanges,
      globals: rendered.globalInputs,
      blockCount: blocks.length,
    },
  );

  return {
    text: snapshot.text,
    nodes: rendered.nodes,
    headings: rendered.headings,
    ranges: rendered.blockRanges,
    globals: rendered.globalInputs,
    reuse,
    // ⚠️ 与 `nodes` 必须用**同一次** `splitBlocks` 的口径（见 `RenderedDocument`
    // 里 `blockTexts` 的注）。沿用的那一格直接用上一轮的字符串，其余现算 ——
    // 两边**同源**是这条增量唯一的前提（`reparse.test.ts` 逐项对账）。
    blockTexts: blocks.map((block, at) => reuse.carried[at] ?? blockText(block)),
  };
}

/** 加载状态。 */
export type Status = 'idle' | 'starting' | 'loading' | 'ready' | 'error';

/**
 * 当前的查找结果 —— **唯一的计算入口**（组件与动作都从这里取）。
 *
 * 抽成函数而不是让两边各调一次 `findInBlocks`：口径（大小写、码点、非重叠、
 * 上限）全在那边，但**喂进去的两个输入**必须一致，而"从哪两个字段取"正是
 * 这里回答的。组件那边只多一层 `useMemo`（查询词每敲一个字都变，块文字表
 * 只在重新解析时变）。
 *
 * ⚠️ 结果**不进 store**（不存成状态）：那样就必须在"改查询词"与"重解析"
 * 两处都记得重算一次，而漏掉任何一处都会留下一份**陈旧的命中表** ——
 * 症状是"列表里的位置按上一版正文算的"，不报错。现算不可能陈旧。
 */
export function findResultsOf(
  query: string,
  blockTexts: readonly string[] | null,
): FindResults {
  return blockTexts === null ? { hits: [], truncated: false } : findInBlocks(query, blockTexts);
}

interface AppState {
  status: Status;
  readingStart: readonly RenderNode[] | null;
  document: DocumentSnapshot | null;
  rendered: RenderedDocument | null;
  session: SessionData | null;
  error: MarkdownBuddyError | null;
  notice: string | null;
  closeRequest: TabRef | null;
  resolveClose: (choice: 'keep' | 'discard' | 'save' | 'copy') => Promise<void>;
  /** 当前所有未保存标签的文档快照，包含缓存中的后台标签。 */
  dirtyDocuments: () => readonly DocumentSnapshot[];

  /**
   * 上一次**成功写进磁盘**的正文；`null` = 还没有可比的基准。
   *
   * ⚠️ 它与 `document.text` 一起构成"有没有未保存的改动"（`isDirty`），
   * 而**不是**"上一次看到的那份正文"。保存请求飞出去之后用户接着打字时，
   * 这两个值会不一样 —— 那正是我们要的：磁盘上留下的是这一份，
   * 而用户屏幕上的是另一份，于是状态栏照旧显示"未保存"。
   */
  savedText: string | null;
  /** 保存请求正在飞。它只用于**防重入**与状态栏显示，不参与任何判断。 */
  saving: boolean;
  /**
   * 正文的**重挂代数**。只有切语言会加它。
   *
   * ⚠️ 它是 `DocumentBody` 的 React `key`：数字一变，React 就把整棵正文
   * 卸载重建 —— 而只有重建才会重跑 mounter，把装具上的字
   * 按**新**语言重新翻一遍（`translate: t` 每次调用现查当前语言）。
   *
   * 为什么不用 `rendered` 的引用做 key：每次编辑重解析都会产出新对象，
   * 那样每次录入都会把整篇正文重挂一次（丢滚动位置、丢选区、
   * 每次都重跑一遍 mounter）。只有语言变了才值得付这个代价。
   */
  languageEpoch: number;

  /**
   * 进入编辑面板时要不要**把焦点交给编辑器**。
   *
   * ⚠️ 它区分的是两件看起来一样、但该有不同行为的事：
   *
   * | 怎么进来的 | 该不该抢焦点 | 为什么 |
   * |---|---|---|
   * | 用户点切换器 / 按 `Mod+E` | **该** | 他刚表达了"我要打字"。焦点留在按钮上，他敲字**什么都不会发生**（按空格还会再触发一次那个按钮） |
   * | 启动时会话说"上次在编辑态" | **不该** | 那时用户还没表达任何意图，可能正要点"打开" |
   *
   * 只有 `setMode`（**用户主动切档的唯一入口**）会写它；`bootstrap` 走的是
   * `commitPreferences`，碰不到它 —— 所以"启动即处于编辑态"天然是 `false`。
   */
  focusEditor: boolean;
  /** Re-selecting the active editing mode also requests keyboard focus. */
  editorFocusRequest: number;

  preferences: Preferences;
  outlineOpen: boolean;

  /** 阅读进度，0–1。 */
  progress: number;
  /** 当前所在章节的标题锚点。 */
  activeHeading: string | null;
  /**
   * 待恢复的滚动位置。
   *
   * 由"打开文档"写入、由正文组件消费一次后清空 —— 因为滚动恢复必须等正文
   * 真的挂载完才能做，而 store 这边不知道 DOM 什么时候就绪。
   */
  pendingScrollRestore: number | null;

  /**
   * 阅读态点出来的那一格（T9c 第六批）。`null` = 没有待办。
   *
   * 由正文组件写入、由编辑面板消费一次后清空 —— 与 `pendingScrollRestore`
   * 是同一个形状，理由也一样：写的时候目标 DOM 还不存在（阅读态的正文里没有
   * 编辑器），只有编辑面板挂载之后才谈得上"把光标放过去"。
   *
   * ⚠️ 它装的是**源码坐标**（表格的块区间 + 行列号），不是 DOM 引用、
   * 也不是"第几张表"。理由见 `app/table-selection.ts` 头注：跨解析器数表已经被
   * 实测证伪过同口径。
   *
   * ⚠️ 消费是**一次性的**（成功与失败都消费）。留着不清的症状很具体：
   * 用户点了一格、切到编辑态（已经定位过了），然后切回阅读态又切回来 ——
   * 光标会**再一次**跳到那一格上，而他这次什么都没点。
   */
  pendingSelection: CellSelection | null;

  /**
   * 上一次定位的**结论**：`null` = 成功了（或还没有过）；否则是失败的那一种（T9c 第八批）。
   *
   * ⚠️ 存的是**事实**（判别联合的 tag），不是文案 —— 文案由读者查表
   * （`editor/tableReveal.ts` 的 `revealMissCopy`，在 `StatusBar` 里查）。
   * 这与 `error` / `saveFailureMessage` 那一对**完全同一个模式**，照搬它的理由：
   * 文案会改、会翻译，而"为什么失败"是一个稳定的结论；把文案存进状态层，
   * 等于让状态层记住一份界面的措辞。
   *
   * ⚠️ 只有 `no-cell` 查得到文案（见 `revealMissCopy` 的表），所以另外三种
   * 写进来也**不会显示** —— 那不是漏了，是它们构造上到不了。写进来是为了
   * "结论如实"：状态里记的是真的发生了什么，而不是"要不要显示"。
   *
   * 换文档时清掉（与 `pendingSelection` 同一处）：它是上一份文档的结论。
   * 切回阅读态**不必**清 —— 显示条件里带着"当前在编辑档"，而那正是它成立的范围。
   */
  revealMiss: RevealMiss | null;

  /**
   * "给当前选区插一条批注"这个请求的**序号**：`requestAnnotation` 每叫一次就 +1。
   *
   * ## 为什么是序号而不是布尔值 / 目标对象
   *
   * 与 `findFocusRequest` 同一条理由：**只有序号能让"同一件事再来一次"被看见**。
   * 用户按一次 `Mod+Shift+R`，插进去、没插成、或者插完又删掉了再按一次 ——
   * 三次请求之间状态里**没有任何差别**，布尔值变不了，React 也就不会重跑。
   *
   * ## 为什么它需要一个"消费一次"的口径
   *
   * ⚠️ 这个字段是**单调递增**的，而消费者（`EditorPane`）用 ref 记住"上一次
   * 处理到第几号"。少了那一手会有一个很难查的故障：没有文档时按了几次
   * （`EditorPane` 那时根本没挂载），随后打开一份文档 —— 新挂上的组件会看到
   * `annotateRequest` 是个非零值而**立刻往刚打开的文档里插一条批注**。
   * ref 在挂载那一刻就用**当前值**初始化，于是那几次按键被如实丢掉
   * （"没有文档可批注"本来就该什么都不发生）。
   */
  annotateRequest: number;

  /**
   * 上一次批注请求的**结论**：`null` = 插进去了（或还没有过）；否则是没插成的
   * 那一种理由（`AnnotationMiss`，六种）。
   *
   * ⚠️ 存的是**事实**（判别联合的 tag），不是文案 —— 文案由读者查表
   * （`editor/annotation-placement.ts` 的 `annotationMissCopy`，在 `StatusBar` 里查）。
   * 与 `revealMiss` / `error` / `saveFailureMessage` **完全同一个模式**：文案会改、
   * 会翻译，而"为什么没插成"是一个稳定的结论。
   *
   * ⚠️ **切档就清**（见 `setMode`）。理由是每一条理由都**只在自己那一档里成立**：
   * `read-mode` 说的是"你在阅读态"，而另外五种说的是"你在编辑态选的那一段不行"。
   * 不清的话，用户从编辑态带着一条"这一行上放不下批注"切到阅读态，
   * 状态栏会一直挂着一句说的是上一档的话。
   *
   * 与 `revealMiss` 的另一处差别：**它显示时不看当前档**（`StatusBar` 里
   * `revealMiss` 那句带 `isEditorMode(mode)`）。因为 `read-mode` 这一条
   * 恰恰是**阅读态该听的话** —— 按当前档过滤会把它滤掉，而它正是最需要说的那一条。
   */
  annotateMiss: AnnotationMiss | null;

  /**
   * 查找栏开着没有（T9d 第二批）。
   *
   * ⚠️ 它**只**表示"栏该开着"：栏挂在阅读态那一支上（`App.tsx` 里
   * `mode === 'read'` 那道门），所以编辑态按 `Mod+F` 会把这一位写成 `true`
   * 而屏幕上什么都不出现 —— 与 `outlineOpen` 在编辑态没有可见效果是同一个形状
   * （那条被 CSS 藏掉了）。切回阅读态时栏会自己出现，查询词还在。
   */
  findOpen: boolean;
  /**
   * 查找词。**原样存、不 `trim`** —— 与命令面板的 `filterCommands` 相反。
   * 文档内查找是**逐字**找，而空格是正文里真实存在的东西（缩进、代码里的对齐）。
   */
  findQuery: string;
  /**
   * 当前是第几处。**未夹取** —— 渲染与判定一律用 `clampSelection` 夹过的值
   * （与命令面板的选中项同一条纪律：清单随打字变短，而"选中项该跟着改"是
   * 另一处状态，两处同时改对很难，夹一次很便宜）。
   */
  findIndex: number;
  /**
   * "把焦点交给查找输入框"这个请求的**序号**：`openFind` 每叫一次就 +1。
   *
   * ⚠️ 它存在的理由很具体：`findOpen` 是布尔值，栏**已经开着**时再按一次
   * `Mod+F` 不会让它变化，于是 React 那边什么都不会重跑 —— 而用户按第二下的
   * 意图恰恰是"我要打字"（他刚点到正文上，焦点跑掉了）。没有这个序号，
   * 那一下就是**按了没反应**，而那是本仓最不愿意留的一类毛病。
   *
   * 与 `pendingFindTarget` 那条"对象身份就是新的一次请求"是同一个思路，
   * 只是布尔值没有身份可言，所以显式给一个序号。
   */
  findFocusRequest: number;
  /**
   * 待跳到的**那一处命中**；由查找栏排上、由正文组件消费一次后清空。
   *
   * 与 `pendingSelection` 同一个形状、同一个理由：写的时候目标 DOM 还不存在
   * （命中的那一块可能还没进窗口），只有正文组件驱动一帧之后才谈得上"滚过去"。
   *
   * ⚠️ 装的是**整条命中**而不只是块号：块号是这一批用的那一半，`start` / `end`
   * 是下一批（正文里高亮当前这一处）要用的那一半 —— 它们是同一个事实，
   * 拆成两半再拼回来只会多出一处可能对不上的地方。
   *
   * ⚠️ **对象身份就是"这是新的一次去看"**：`findInBlocks` 每次都新建命中对象，
   * 所以连按两下"下一处"（只有一处命中时目标块号不变）也会让正文那边重跑一次
   * 定位 —— 而那正是用户要的（他从别处滚开了，按一下就是想回去）。
   * 与 `pendingScrollRestore` 那种"值变了才重跑"的形状刻意不同。
   *
   * ⚠️ 三条纪律，都是同一个故障的不同入口（症状都是"屏幕自己跳了一下，
   * 而我什么都没点"）：**一次性消费**（成功与失败都消费）、**换文档必清**、
   * 以及**排上它的只有阅读态**（栏只在阅读态挂载，而正文组件在同一个提交里
   * 就把它消费掉了 —— 所以不存在"编辑态排上一个、切回阅读态才发作"的路径）。
   */
  pendingFindTarget: FindHit | null;
  /**
   * **当前这一处**命中（T9d 第三批）。正文据此把那一处**逐字画出来**。
   *
   * ## 与 `pendingFindTarget` 是两个字段，因为**寿命不同**
   *
   * | 字段 | 说的是 | 寿命 |
   * |---|---|---|
   * | `pendingFindTarget` | "**请现在**滚到这一处" | 一次（正文组件消费完就清） |
   * | `findSpot` | "当前这一处**是**它" | 持久（随查询 / 位置 / 开栏状态变） |
   *
   * 把两件事挤进一个字段是**做不到的**，而不是"不优雅"：逐字高亮画在真实
   * DOM 上，而虚拟化会反复把块摘掉再挂回来 —— 每挂回来一次，高亮就得重画一次
   * （见 `reading/find-paint.ts` 的注）。所以正文那边**每帧都要问**"当前这一处
   * 在哪"，而那件事不能是一次性的。
   *
   * ## 三条清除规则，与"栏关了就结束这一轮查找"同一个口径
   *
   * * `closeFind` 清掉 —— 用户按 Esc 就是"找完了"。留着的话，屏幕上会一直亮着
   *   一处他早已不再关心的命中，而且**没有任何路能把它去掉**。
   * * 查询或位置变了就跟着换（`setFindQuery` / `stepFind` / `selectFind`）；
   *   查不到东西时是 `null` —— 计数写着"没有找到"而正文里还亮着一处，那是两句话。
   * * **换文档必清**（与 `pendingFindTarget` 同一个理由：块号说的是上一份文档）。
   *
   * `openFind` 会按当前查询**重算**一次（所以关掉再开，高亮还在）——
   * 与那个动作"查询词与当前处都留着"的既有口径一致。
   *
   * ⚠️ 它**不参与跳转**：跳转只看 `pendingFindTarget`。让跳转也读这个字段的话，
   * 每次重解析（编辑完切回阅读态）`nodes` 一变就会重跑一次定位 ——
   * 症状是"切回来，视口自己跳了一下"，而那正是 `pendingFindTarget` 那三条
   * 纪律要挡掉的毛病。
   */
  findSpot: FindHit | null;

  /**
   * 打开着的标签（有序）。空 = 还没有打开过任何东西。
   *
   * ## 一份文档 = 一个标签，正文只属于**活动**的那一个
   *
   * `document` / `rendered` / `savedText` / `progress` 这几个字段说的都是
   * **活动标签**，没有变。其余标签的正文住在 `tabStash` 里（模块级的
   * `Map`，不进 store）—— 它们不影响渲染，只在切换那一刻被读写一次。
   *
   * ⚠️ **为什么不把每个标签的正文都放进 store**：那样每次 `setDocumentText`
   * 都要先找到"活动的那一项"再改它，而 store 里就多出一份"活动标签是谁"的
   * 真源（今天那个真源是 `document.path`）。两处对不上的症状是
   * "打字的字进了另一个标签的正文里"—— 不报错，而且看起来像随机丢字。
   *
   * ⚠️ **`tabs` 里的顺序就是标签栏的顺序**，不要当集合用。
   */
  tabs: readonly TabRef[];

  /**
   * 待用户处理的一次外部变更（T9e）。`null` = 没有。
   *
   * ⚠️ 它**只属于活动标签**，与 `document` / `savedText` 同一条口径 ——
   * `path` 就是用来核对这一点的。后台标签的变更不走这里（见 `staleTabs`）。
   */
  external: ExternalChange | null;

  /**
   * 中文字体探测的最近一次结论（T12e）。
   *
   * `null` = **还没探过**，与 `verdict: 'unknown'`（探过、但没测成）
   * 是两件不同的事。合成一件会让"启动那一帧还没探完"显示成"说不清"。
   */
  font: FontReport | null;
  /**
   * 「缺中文字体」横幅被用户关掉了吗（T12e）。
   *
   * 只有 `missing` 会弹横幅，所以一个布尔就够了；不必做成
   * `Record<FontVerdict, boolean>` —— 那是"为将来可能的第二档预留"，
   * 而第二档（`unknown`）已经决定**不弹横幅**了。
   */
  fontNoticeDismissed: boolean;
  /**
   * 最近一次监听同步算出来的通道分配（T12e）。
   *
   * 状态栏那一项读它。`null` = 还没同步过（或同步失败了）。
   */
  watchPlan: WatchPlan | null;

  bootstrap: () => Promise<void>;
  openPath: (path: string) => Promise<void>;
  openPaths: (paths: readonly string[]) => Promise<void>;
  /** 打开应用缓存里的内置样例，让空状态可以直接展示真实能力。 */
  openSample: () => Promise<void>;
  createDocument: () => Promise<void>;
  /** 在当前标签里打开另一个文件（`Mod+O`）—— 老行为，替换掉当前这一份。 */
  openInCurrentTab: (path: string) => Promise<void>;
  /**
   * 弹对话框并**新开一个标签**（`Mod+T`）。
   *
   * ⚠️ 标签已到上限（`MAX_TABS`）时**不弹对话框**，直接给一句提示就返回 ——
   * 理由是"用户明确要一个新标签，而当前放不下"，此时退化成"换掉当前标签"
   * 与用户的请求相反。详见实现里那段注释。
   */
  openInNewTab: () => Promise<void>;
  openViaDialog: () => Promise<void>;
  convertToUtf8: () => Promise<boolean>;
  forgetRecent: (path: string) => Promise<void>;

  /**
   * 切到某个标签。
   *
   * 目标就是当前文档时什么都不做。其余情况从 `tabStash` 里取回它上次的状态
   * （正文、渲染树、滚动位置），**不重新读磁盘** —— 那正是"切走再切回来，
   * 未保存的字还在"这条行为的全部实现。
   */
  activateTab: (path: string) => Promise<void>;
  /**
   * 切到第 N 个标签（`Mod+1`…`Mod+9`）。
   *
   * ⚠️ `n` 是**人按的那个数**（1 起），不是下标 —— 换算住在
   * `shell/tabs.ts` 的 `tabIndexForNumber` 里，而越界（按了 `Mod+5` 却只有
   * 3 个标签）**什么都不做**：跳到一个用户没要求的标签比什么都不做更困惑。
   */
  activateTabNumber: (n: number) => Promise<void>;
  /**
   * 关掉一个标签。**有未保存改动时拒绝关闭**并给一句提示。
   *
   * 关的是活动标签时自动切到"右边那个（没有就左边）"；关的是后台标签时
   * 正文一动不动 —— 后一条比看起来重要，见 `shell/tabs.ts` 的 `closeTab`。
   */
  closeTab: (path: string) => void;
  /** 关掉当前标签（`Mod+W`）。 */
  closeActiveTab: () => void;

  setTheme: (theme: ThemeChoice) => void;
  cycleTheme: () => void;
  setLayout: (layout: LayoutChoice) => void;
  /**
   * 切三态（阅读 / 编辑 / 源码）。
   *
   * 它落在 `preferences.mode` 上而不是另开一个顶层字段：三态要**双存**
   * （会话 + localStorage 镜像，工作约定 11），而 `preferences` 正是那个被双存的形状。
   * 另开一份 = 第二处真源。
   */
  setMode: (mode: ViewMode) => void;
  /**
   * 切界面语言。
   *
   * 它落在 `preferences.language` 上，与 `mode` 同一条理由：语言也是一份
   * 会落盘的偏好（会话 + localStorage 镜像），另开一份就是第二处真源。
   *
   * ⚠️ 它比其他偏好多一件事：**正文必须重挂**。
   * 渲染核心只出 `{ key, params }`，字是**建节点那一刻**翻好的
   * （代码块装具 / 表格交互条 / 图块小字都是 mounter 建的）。
   * 所以只切查表器的话，已经建好的那些节点会停在旧语言上
   * —— 而它看起来完全正常（本批最典型的静默故障）。
   * 重挂靠 `languageEpoch`：它是 `DocumentBody` 的 React `key`（见 `App.tsx`）。
   */
  setLanguage: (language: LanguageChoice) => void;
  adjustFontScale: (delta: number) => void;
  setFontScale: (scale: number) => void;
  resetFontScale: () => void;
  toggleOutline: () => void;

  /**
   * 编辑态的正文变了。**立刻**写进 `document.text`，重解析走去抖。
   *
   * 判据（"与当前正文相同就什么都不做"）在函数体里，不在调用方 ——
   * `EditorPane` 的 `onChange` 是"文档真的变了"才回调，但那是它的保证；
   * 这里再挡一次，是因为这个 action 是 store 的公共入口，
   * 将来还会有别的生产者（T9c 的表格原地编辑）。
   */
  setDocumentText: (text: string) => void;
  /**
   * 表格"生成图表"的落盘（T10d）：把围栏插到该表格源码区间之后，走 `setDocumentText`
   * （标 dirty、重解析去抖），**不自动保存** —— 与编辑态同一条"用户显式保存"口径。
   * 区间不合法 / 没有文档时静默不动（插入点算不出来，宁可不做也不插错地方）。
   */
  insertChart: (fence: string, range: BlockRange) => void;
  /**
   * 把当前正文写回磁盘。**只在用户显式按下保存键时调用。**
   *
   * ⚠️ 这里**没有**自动保存，而且这不是"还没做"：`DocumentSnapshot` 上的
   * `autoSaveAllowed` / `saveBlocked` 说的就是"能不能**不打断用户**地保存"，
   * 而编辑态的每一次自动写盘都会走一遍乐观并发闸门 —— 一旦文件被别的程序
   * 碰过，用户会在打字打到一半时收到一条"文件被改过了"的横幅。
   * 显式保存把这件事变成一次**用户主动发起、且期待结果**的动作。
   */
  saveDocument: () => Promise<void>;

  setProgress: (ratio: number) => void;
  setActiveHeading: (id: string | null) => void;
  consumeScrollRestore: () => void;

  /**
   * 阅读态点中了表格里的一格（T9c 第六批）。
   *
   * 只写状态，**不切档**：切档是用户的动作（`Mod+E`），不是点击的副作用。
   * 顺手切档看起来"更顺"，代价是用户点一下格子就被从阅读态踢出去 ——
   * 而他可能只是想接着往下读。
   */
  selectCell: (selection: CellSelection) => void;
  /**
   * 编辑面板定位**了结**了：清掉待办，并记下结论（`null` = 定位成功）。
   *
   * ⚠️ 一个动作管两件事，是因为它们本来就是**同一件事**（"这次定位结束了，
   * 结论是 X"）。拆成 `consumeSelection()` + `reportRevealMiss(miss)` 的话，
   * 两个 `set` 之间会有一瞬"待办已清、结论还是上一次的"，而那一瞬足够
   * React 渲染一轮 —— 状态栏会闪一下上一条结论。
   *
   * 名字从 `consumeSelection` 改过来（T9c 第八批）就是这个原因：原来那个名字
   * 只说了一半，下一个人读到它不会想到"它还在写 `revealMiss`"。
   */
  settleSelection: (miss: RevealMiss | null) => void;

  /**
   * 给编辑器里当前选中的那一段插一条行内批注（`Mod+Shift+R`）。
   *
   * ## 它只做一件事：把请求排上
   *
   * **不判档、不判选区、不算落点**。三件事分别在别处：
   *
   * | 判断 | 住在哪 |
   * |---|---|
   * | 这一档能不能插（阅读态不能） | `EditorPane` 传 `editable`，判据在 `planAnnotationRun` |
   * | 选区合不合法 | `md-editor` 的 `selectionRejection`（转交，不重写） |
   * | 插在哪个偏移 | `annotation-placement.ts` 的 `planAnnotation` |
   *
   * 写在这里的话，这一层就要拿到 `EditorView`（选区与语法树都只有它有），
   * 而 store 一个 CodeMirror 类型都不碰是本仓的分层红线。所以这里只排一个序号，
   * 由 `EditorPane`（它握着 view）消费。
   *
   * ## 为什么不是"阅读态直接返回、什么都不排"
   *
   * 因为那样用户在阅读态按下去会**一点反应都没有**。排上请求之后，
   * `EditorPane` 会如实回一条 `read-mode` 的结论，状态栏就会说一句
   * "批注要在编辑态插入" —— 这与 `revealMiss` 那条"点了没反应会被读成功能坏了"
   * 是同一条立场。
   */
  requestAnnotation: () => void;
  /**
   * 批注请求**了结**了：记下结论（`null` = 插进去了）。
   *
   * 与 `settleSelection` 同一个形状：成功与失败都走这一个入口，因为
   * "上一次的结论该换成新的"是同一件事。失败也上报是**必须**的 ——
   * 这一层不查文案，但"没插成"这件事不能不说（`annotationMissCopy` 那张表
   * 有五条文案等着用，见 `AnnotationMiss` 的注）。
   */
  settleAnnotation: (miss: AnnotationMiss | null) => void;

  /**
   * 打开查找栏（`Mod+F`）。**只开栏，不动查询与当前处** —— 再按一次是想接着
   * 上一次找，而不是从头开始（命令面板那边正好相反：它每次打开都清空查询，
   * 因为"被上次搜索过滤过的命令清单"看起来就是"命令不见了"）。
   *
   * ⚠️ 每次调用都会把 `findFocusRequest` +1：栏已经开着时这一位就是唯一能让
   * 输入框重新拿到焦点的信号（见那个字段的注）。
   */
  openFind: () => void;
  /** 关栏。顺手丢掉还没被消费的跳转目标 —— 用户已经把它关掉了。 */
  closeFind: () => void;
  /** 改查询词。每次都回到**第一处**（与浏览器查找一致）。 */
  setFindQuery: (query: string) => void;
  /**
   * 移到上一处 / 下一处并**排上跳转**。
   *
   * ⚠️ 一个动作管两件事，与 `settleSelection` 同一条理由：它们是**同一件事**
   *（"当前这一处变了，去看它"）。拆成两个 `set` 会有一帧"当前处变了但还没跳"，
   * 而那一帧足够 React 渲染一轮 —— 列表高亮和正文位置会短暂地对不上。
   */
  stepFind: (delta: number) => void;
  /** 点了结果列表里的某一条（与 `stepFind` 同一件事，只是位置是给定的）。 */
  selectFind: (index: number) => void;
  /** 正文组件跳完了（或发现这个块号已经不存在了）。 */
  consumeFindTarget: () => void;

  /**
   * 磁盘上这个路径被改过了（T9e）—— 读一遍、判定、然后决定弹不弹。
   *
   * **三条通路共用这一个入口**（见文件头注那张表）：文件监听事件、切到一个
   * 后台标签、以及保存被并发闸门拦下。合成一个是因为判定只有一套。
   *
   * 不是我们开着的文件、或读盘失败时，它自己会退出并说明原因 —— 调用方
   * 不需要先判一次（那种写法等于把同一条规则写两遍）。
   */
  refreshExternal: (path: string) => Promise<void>;
  /**
   * 接受磁盘上的版本 —— 用它**原地替换**当前正文。
   *
   * ⚠️ 这一个动作服务**两个按钮**：`clean` 档横幅上的「接受磁盘上的版本」，
   * 以及差异视图里的「丢弃本地改动，接受磁盘版本」。合成一个是刻意的 ——
   * 它们做的是**同一件事**，拆成两个就多出一份必须保持一致的实现。
   * "哪一档才给按钮"那条决策住在 `shell/external.ts` 的 `promptFor` 里，
   * 由**调用方**守着（横幅读 `acceptLabel`，差异视图读 `forceAccept`）。
   *
   * 正文换掉之后渲染树要重算（去抖那一只，与编辑态打字同一条路）。
   */
  acceptExternal: (reviewed?: ExternalChange) => void;
  /**
   * 拒绝这次变更：横幅消失，**磁盘上一个字节都不动**。
   *
   * ⚠️ 它也不动并发令牌 —— 与「接受」正好相反。理由：令牌说的是"磁盘上那份
   * 长什么样"，而用户此刻的意思是"我不认它"。于是下一次保存会被闸门拦下，
   * 并**如实**告诉他磁盘被改过（那是保存闸门本来就有的行为，不是本批引入的）。
   *
   * ⚠️ 由此带来一处**已知缺口**（记在 `docs/04` §2.3）：拒绝之后，磁盘那一版
   * 在"下一次外部写入"或"下一次保存被拦"之前**没有入口**再看一眼。
   * 补它要么加一个常驻指示器、要么让保存失败把横幅带回来 —— 本批选了后者
   *（`saveDocument` 里那一段），前者留给下一批定。
   */
  dismissExternal: () => void;
  /** 展开 / 收起差异视图。没有待处理变更时什么都不做。 */
  toggleDiff: () => void;

  dismissError: () => void;
  dismissNotice: () => void;

  /**
   * 重新探一次中文字体（T12e）。
   *
   * 用户装完字体不必重启应用：设置项上有一个"重新检测"就调它。
   * **不抛错**：探测失败是一种结论（`unknown`），不是异常。
   */
  probeFonts: () => Promise<void>;
  /** 关掉「缺中文字体」横幅（不改变结论，只表示"我知道了"）。 */
  dismissFontNotice: () => void;
  /**
   * 覆盖"额外的网盘同步目录"清单（T12e）。
   *
   * 全量语义：传什么就是什么。落盘**立刻**走 `saveViewNow`（不去抖），
   * 并立刻重算一次通道分配 —— 用户加完目录就该看见状态栏变了。
   */
  setSyncDirs: (dirs: readonly string[]) => void;
}

// ── 标签的正文缓存（T9d 第三批）──────────────────────────────────────────

/**
 * 非活动标签的正文快照。
 *
 * ## 为什么不进 store
 *
 * 它**不影响渲染正确性**：正文面板读的永远是 store 里那份（活动标签的）。
 * 这份缓存只在"切走"与"切回来"两个时刻被读写，而那两个时刻本来就要 `set`
 * 一次。放进 store 的代价是每次 `setDocumentText` 都要多改一处，
 * 而多出来的那一处只会制造"两个地方谁先谁后"的问题。
 *
 * ## 为什么键是**路径**
 *
 * 路径就是标签的身份（`shell/tabs.ts` 头注）。用下标当键的话，关掉中间一个
 * 标签之后**后面所有标签的缓存都会错位** —— 而那个症状是"切到某个标签，
 * 看到的是另一个文件的正文"，不报错。
 *
 * ## 为什么滚动位置也在这里
 *
 * 它是"切回来还看到原来的位置"这条行为的全部实现。放进 `TabRef` 是不行的：
 * 那个数每秒会变几十次（`setProgress`），进了列表就是整棵标签栏跟着重渲染。
 */
interface TabStash {
  readonly snapshot: DocumentSnapshot;
  readonly rendered: RenderedDocument;
  readonly savedText: string;
  readonly progress: number;
}

const tabStash = new Map<string, TabStash>();
const savingPaths = new Set<string>();

/**
 * 当前文档导航请求的单调序号。
 *
 * 读盘与会话读取都跨越异步边界。用户在这两个边界之间切换标签时，旧请求
 * 仍可能回来；没有这个序号，它会把较新的正文、标签列表和滚动位置整个盖掉。
 */
let navigationRequest = 0;
let fontProbeRequest = 0;

function beginNavigation(): number {
  navigationRequest += 1;
  return navigationRequest;
}

function isCurrentNavigation(request: number): boolean {
  return request === navigationRequest;
}

/**
 * 离开当前活动标签：把它的正文存进缓存，并把它**此刻**的脏标记写进列表。
 *
 * ⚠️ 脏标记只能在这里算。非活动标签的正文不在 store 里（只有一份 `document`，
 * 属于活动标签），所以"切走之后那个标签脏不脏"现算不出来 —— 必须在离开
 * 那一刻记下来。见 `shell/tabs.ts` 的 `tabDirtyOf`。
 *
 * 交回更新后的 `tabs`（脏标记可能变了，也可能原引用不动）。
 */
function leaveActiveTab(state: AppState): readonly TabRef[] {
  const { document, rendered, savedText } = state;
  if (document === null || rendered === null || savedText === null) {
    return state.tabs;
  }

  // ⚠️ 这个标签**已经不在列表里了**（正在被关掉）就不存缓存。
  //
  // 这一支真的会走到：`closeTab` 先把列表更新掉、再切到下一个标签，而切标签
  // 会调到这里。存了的话，用户**下一次打开同一个文件**会看到上次那份未保存的
  // 内容 —— 他以为打开的是磁盘上那一份，而屏幕上写着别的。
  if (!hasTab(state.tabs, document.path)) {
    return state.tabs;
  }

  if (state.external?.path === document.path || externalReads.has(document.path)) {
    staleTabs.add(document.path);
    externalReads.delete(document.path);
  }
  tabStash.set(document.path, {
    snapshot: document,
    rendered,
    savedText,
    progress: state.progress,
  });

  return withTabDirty(state.tabs, document.path, isDirty(document, savedText));
}

/**
 * 把标签列表写进会话。
 *
 * 失败**不提示** —— 与 `scheduleViewSave` 同一条理由：一份记不住的标签列表
 * 不值得在用户读书的时候弹一条横幅。代价是"下次启动标签栏是空的"，
 * 而那件事用户自己看得见。
 *
 * ⚠️ `active` 传 `null` 表示"这次不动活动标签"（关掉的是一个后台标签）。
 */
function persistTabs(tabs: readonly TabRef[], active: string | null): void {
  void sessionSetTabs(
    tabs.map((tab) => tab.path),
    active,
  ).catch(() => undefined);
}

/**
 * 让 Rust 侧的监听集合与标签列表完全一致。
 *
 * **全量**语义（与 `persistTabs` 同一条规矩）：传什么就是什么，差集在 Rust 侧
 * 算（`src-tauri/src/watch.rs`，那里有用例）。前端**不维护**"已经监听过的路径"
 * 那份镜像 —— 那种镜像状态迟早与真相对不上，而它对不上时的症状是"某个文件
 * 的外部变更永远收不到"。
 *
 * ⚠️ 调用点只有"标签列表真的变了"那三处（`loadDocument` / `closeTab` /
 * `bootstrap`）。**不要在每次 store 变化时调** —— 那会在滚动、打字这些每秒
 * 几十次的路径上反复发 IPC。
 *
 * 失败**不提示**，与 `persistTabs` / `scheduleViewSave` 同一条理由：一份装不上
 * 的监听不值得在用户读书的时候弹一条横幅。代价是那个文件的外部变更不再被察觉，
 * 而这条通路**几乎到不了** —— Rust 侧的 `set_paths` 对单个路径的失败只记日志、
 * 不整体失败（见那里的注）。
 */
function syncWatch(
  set: (partial: Partial<AppState>) => void,
  tabs: readonly TabRef[],
  syncDirs: readonly string[],
): void {
  const paths = tabs.map((tab) => tab.path);

  // ⚠️ `syncDirs` **每一次**都要传。少了它 Rust 侧会按"用户没有自定义目录"
  // 处理 —— 于是用户在设置里加的那个网盘目录会被当成普通目录，
  // 走回那个会漏事件的 watcher，而界面上什么都不会变。
  void watchSet(paths, syncDirs)
    .then((plan) => {
      set({ watchPlan: plan });
    })
    .catch(() => {
      // 监听同步失败不该让用户看到一条错误横幅：它没有用户能做的动作。
      // 但**也不能留着上一次的计划** —— 那份计划对应的路径集合已经过期了，
      // 留在状态栏上就是一句假话。
      set({ watchPlan: null });
    });
}


// ── 外部变更（T9e）──────────────────────────────────────────────────────

/**
 * 一次待用户处理的磁盘变更。
 *
 * ⚠️ 装的是**整份快照**，不只是正文。理由是"接受"那一步要拿它当下一份
 * `document`：快照里的 `byteLen` / `modifiedMs` / `contentHash` 是刚读回来的磁盘事实，也就是
 * 下一次保存要比的并发令牌。只存正文的话，用户接受完磁盘版本、接着一保存就撞上
 * "文件被别的程序改过了" —— 而那个提示此时毫无道理。
 */
export interface ExternalChange {
  readonly path: string;
  readonly snapshot: DocumentSnapshot;
  readonly verdict: ChangeVerdict;
  /**
   * 差异视图开着没有。
   *
   * ⚠️ 它**不**是"要不要弹横幅"（那是 `promptFor(verdict).show`）。两件事分开
   * 是因为它们的寿命不同：横幅活到用户处理掉这次变更为止，而差异视图是用户
   * 按一下「查看差异」才展开的一层，随时可以收起。
   */
  readonly diffOpen: boolean;
}

/**
 * 这次变更在界面上表现成什么。`null` = 没有待处理的变更。
 *
 * ⚠️ **派生**，不是存进状态的第二个字段：`promptFor` 是 `verdict` 的纯函数，
 * 存两份的话它们迟早会分叉，而分叉的症状是"横幅上的按钮与它说的话对不上"。
 * 组件一律走这里，**不许自己判"要不要给接受按钮"**（见 `shell/external.ts`）。
 */
export function externalPromptOf(external: ExternalChange | null): ChangePrompt | null {
  return external === null ? null : promptFor(external.verdict);
}

/**
 * 后台标签的磁盘变更 —— 只记路径，不进 store。
 *
 * ## 为什么后台标签要单独记一笔
 *
 * 判定要用的三个文本里有两个（`localText` / `savedText`）只有**活动**文档才有：
 * 其余标签的正文住在 `tabStash` 里（模块级的 `Map`，见那里的注）。所以一条
 * "后台标签的文件被改了"的通知在收到的那一刻**判定不了**。
 *
 * 而它必须被记下来。不记的话：AI 改了某个后台标签的文件，用户切过去看到的是
 * 离开时那份内容，而屏幕上**没有任何东西**提示它已经在磁盘上被改过 ——
 * 他会以为这就是文件现在的样子。
 *
 * ## 为什么键是路径、以及什么时候被清
 *
 * 路径就是标签的身份（同 `tabStash`）。清除有四处：切到它（走一次判定）、
 * 它被关掉、它被重新读盘（`loadDocument` 读的就是磁盘，不陈旧了），
 * 以及一次运行的开始（`bootstrap`）。
 */
const staleTabs = new Set<string>();
const externalReads = new Map<string, symbol>();

// 磁盘通知、继续编辑和撤销都要用同一组版本判定。正文一致时只更新磁盘元数据。
function reconcileExternal(
  state: AppState,
  document: DocumentSnapshot,
  snapshot: DocumentSnapshot,
): Partial<AppState> {
  const verdict = classifyChange({
    diskText: snapshot.text,
    savedText: state.savedText,
    localText: document.text,
  });
  if (verdict === 'same' || verdict === 'converged') {
    return {
      document: { ...snapshot, text: document.text },
      savedText: snapshot.text,
      external: null,
      ...(verdict === 'converged' && state.error?.code === CHANGED_ON_DISK_CODE ? { error: null } : {}),
    };
  }

  return {
    document,
    external: {
      path: document.path,
      snapshot,
      verdict,
      diffOpen: state.external?.path === document.path && state.external.diffOpen,
    },
  };
}

function copyPath(path: string): string {
  const start = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  const dot = path.lastIndexOf('.');
  const end = dot > start ? dot : path.length;
  return path.slice(0, end) + '-utf8' + path.slice(end);
}

/**
 * 把一个文件读进来，并让它成为活动标签。
 *
 * `mode` 决定新标签怎么进列表：
 *
 * * `'append'` —— 追加（打开一个新文件、启动恢复、切到一个还没读过的标签）。
 * * `'replace'` —— 换掉当前活动标签（`Mod+O`）。当前没有文档时退化成追加。
 *
 * 每次读入都带一个单调序号。读盘、会话读取和错误处理前后都检查它；用户在
 * 等待期间切到另一份文档时，旧请求只能安静结束，不能覆盖较新的状态。
 */
async function loadDocument(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  path: string,
  mode: 'append' | 'replace',
  request = beginNavigation(),
): Promise<void> {
  set({ status: 'loading', readingStart: null, error: null, notice: null });

  // Cache the edited text and its matching reading tree together when switching tabs.
  flushRender(get, set);

  try {
    if (!isCurrentNavigation(request)) {
      return;
    }

    const snapshot = await openDocument(path);

    if (!isCurrentNavigation(request)) {
      return;
    }

    const session = await sessionRemember(path);

    if (!isCurrentNavigation(request)) {
      return;
    }

    const lastPath = session.view.lastPath;
    const restored = lastPath === snapshot.path ? session.view.scrollRatio : null;

    // Keep this read-only prefix out of document, tab history, search and saves.
    if (snapshot.byteLen >= 512 * 1024 && !get().document && get().preferences.mode === 'read' &&
        !restored && typeof requestAnimationFrame === 'function' && !globalThis.document?.hidden) {
      const nodes = openingBlocks(snapshot.text);
      if (nodes.length > 0) {
        set({ readingStart: nodes });
        await yieldForReadingStart();
        if (!isCurrentNavigation(request)) return;
      }
    }
    // 正式正文和大纲共用全文解析结果，锚点和图片路径都以全文为准。
    const rendered = renderOf(snapshot);

    if (!isCurrentNavigation(request)) {
      return;
    }

    // ⚠️ 读盘或会话读取期间状态可能已经变了（用户编辑、切换或关闭了标签）。
    // 列表、缓存和脏标记一律按**最终提交前**的 `get()` 算；过早调用
    // `leaveActiveTab` 会把旧正文放进缓存，迟到提交后切回来就会丢掉等待期间的编辑。
    const state = get();
    // 读取新文件期间仍可输入。提交替换前再核对一次，保留刚写的草稿。
    if (mode === 'replace' && isDirty(state.document, state.savedText)) {
      set({
        status: 'ready',
        notice: t(MESSAGE_KEYS.noticeUnsavedOpen, { name: state.document?.fileName ?? '' }),
      });
      if (state.document) persistTabs(state.tabs, state.document.path);
      return;
    }
    const leaving = leaveActiveTab(state);
    const tab = tabOf(snapshot);
    const currentPath = state.document?.path ?? null;
    const tabs =
      mode === 'replace' && currentPath !== null && hasTab(leaving, currentPath)
        ? replaceTab(leaving, currentPath, tab)
        : openTab(leaving, tab);

    if (!isCurrentNavigation(request)) {
      return;
    }

    set({
      status: 'ready',
      readingStart: null,
      tabs,
      document: snapshot,
      rendered,
      // 刚打开的正文就是"磁盘上的那一份" —— 它是脏判断的基准。
      savedText: snapshot.text,
      // 上一份文档的保存可能还在飞。它回来时会按**路径**认出自己不属于
      // 新文档，然后安静退出（见 `saveDocument`）；这里把标志放掉，
      // 免得新文档的状态栏一直写着"保存中…"。
      saving: savingPaths.has(snapshot.path),
      session,
      progress: 0,
      activeHeading: rendered.headings[0]?.id ?? null,
      pendingScrollRestore: typeof restored === 'number' ? restored : null,
      // ⚠️ 换文档必须丢掉上一份的待定位坐标：它是**源码偏移**，而新文档的
      // 偏移空间是另一套。留着的症状是"打开新文件、切到编辑态，光标落在
      // 一段莫名其妙的位置上" —— 旧文档的偏移在新文档里仍然是一个合法下标。
      pendingSelection: null,
      // 上一份文档的定位结论同理：它说的是**那一份**的行写得窄不窄。
      revealMiss: null,
      // 批注结论同理：它说的是**那一份**里那一段选区行不行（围栏、表格分隔行……
      // 在新文档里是别的位置）。⚠️ `annotateRequest` **不清** —— 它是一个
      // **单调递增**的序号，"当前值"才是它唯一有意义的读法（见那个字段的注）。
      annotateMiss: null,
      // ⚠️ 查找的跳转目标也是**块号**，而新文档的块号空间是另一套。留着的症状
      // 是"打开新文件之后屏幕自己跳了一下"—— 旧文档的块号在新文档里仍然是一个
      // 合法下标，所以它跳得成、只是跳到了一个没人要的位置。
      //
      // `findQuery` / `findIndex` **不清**：它们是用户自己打的字，而新文档上
      // 立刻给出命中数是件有用的事（栏没开时它们也看不见，不会造成困惑）。
      //
      // ⚠️ 但**当前那一处**要清：它同样是块号，而正文那边的逐字高亮会拿它去
      // `blockElement` 取节点 —— 不清的话，新文档的第 N 块上会亮起一段
      // **属于上一份文档**的文字区间。
      pendingFindTarget: null,
      findSpot: null,
      // ⚠️ 上一份文档的"磁盘变了"横幅说的是**另一个文件**。留着的症状是
      // "刚打开的文件上挂着一条说别的文件的横幅"，而用户点接受就会拿那份
      // 磁盘内容替换掉这一份 —— 静默丢数据。`acceptExternal` 里还有一道
      // 按路径核对的守卫，但那是兜底，这里清掉才是正解。
      external: null,
    });

    // 这个路径刚刚**从磁盘读出来**，所以"它在后台被改过"那条标记过时了。
    if (currentPath && !hasTab(tabs, currentPath)) {
      tabStash.delete(currentPath);
      staleTabs.delete(currentPath);
    }
    staleTabs.delete(path);
    persistTabs(tabs, snapshot.path);
    syncWatch(set, tabs, get().preferences.syncDirs);
  } catch (reason) {
    if (!isCurrentNavigation(request)) {
      return;
    }

    set({ status: get().document ? 'ready' : 'error', readingStart: null, error: toError(reason) });
  }
}

/**
 * 视图设置的落盘去抖。
 *
 * 滚动时进度每秒会变几十次，每次都写一次 IPC + 落盘既浪费又会让会话文件频繁
 * 重写。拖到停手之后再写一次就够了 —— 这里存的是"上次看到哪儿"，
 * 差最后半秒的滚动位置没有任何影响。
 *
 * 导出是为了让测试能**只接管这一只定时器**：测试里不能去动全局 `setTimeout`
 * （那会连 `node:test` 自己的超时机制一起接管），所以它需要一个能和别的定时器
 * 区分开的时长。
 */
export const VIEW_SAVE_DELAY_MS = 600;
let viewSaveTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 组装一次视图更新的载荷。
 *
 * ⚠️ 两条落盘路径（去抖的与立刻的）**共用**这一份 —— 各写一份必然分叉，
 * 而分叉的症状是"某一条路径少带了一个字段"：某个设置只在**某几种**操作下才记得住。
 */
function viewUpdateOf(state: AppState): ViewUpdate {
  return {
    // 契约：跟随系统 = **没有值**（`null`），不是字符串 `'system'`。
    theme: state.preferences.theme === 'system' ? null : state.preferences.theme,
    fontScale: state.preferences.fontScale,
    mode: state.preferences.mode,
    // ⚠️ 与 `mode` 同一档：**每一档都有值**，没有"清空"这种状态。
    language: state.preferences.language,
    scrollRatio: state.progress,
    // 用户自定义的同步目录也落盘（T12e）。它是**偏好**、与滚动位置不同，
    // 所以不跟着 `scheduleViewSave` 那 600ms 去抖 —— 见 `setSyncDirs`。
    syncDirs: state.preferences.syncDirs,
  };
}

function scheduleViewSave(get: () => AppState): void {
  if (viewSaveTimer !== null) {
    clearTimeout(viewSaveTimer);
  }

  viewSaveTimer = setTimeout(() => {
    viewSaveTimer = null;
    const { document } = get();

    // 失败不提示：视图设置写不进去不值得打断阅读。
    void sessionSaveView(document?.path ?? '', viewUpdateOf(get())).catch(() => undefined);
  }, VIEW_SAVE_DELAY_MS);
}

/**
 * 立刻落盘，不等去抖。
 *
 * ⚠️ 只有**单次刻意动作**才走这条路，今天只有 `setMode`。
 *
 * 去抖存在的理由是"滚动时进度每秒会变几十次"（见 `VIEW_SAVE_DELAY_MS` 的注释）。
 * 切三态不是那种事件：用户点一下、然后可能马上就关窗口。走 600ms 去抖意味着
 * "切到编辑态、立刻退出"会**丢掉这一档** —— 下次启动又回到阅读态，
 * 而用户只会觉得"这个按钮有时候不灵"。
 */
function saveViewNow(get: () => AppState): void {
  if (viewSaveTimer !== null) {
    // 待发的那次已经冗余了：它的载荷正是我们现在要发的这一份（同一个 `viewUpdateOf`）。
    clearTimeout(viewSaveTimer);
    viewSaveTimer = null;
  }

  const { document } = get();
  void sessionSaveView(document?.path ?? '', viewUpdateOf(get())).catch(() => undefined);
}

/** 应用并缓存一组偏好。 */
function commitPreferences(
  set: (partial: Partial<AppState>) => void,
  preferences: Preferences,
): void {
  applyPreferences(preferences);
  cachePreferences(preferences);
  set({ preferences });
}

// ── 编辑态重解析的去抖 ────────────────────────────────────────────────────

/**
 * 编辑态重解析的去抖窗口。
 *
 * 打字时正文每个字符都会变，而"正文节点 + 大纲"要重算一整篇。1MB / 2 万行的
 * 文档解析一次是几百毫秒量级 —— 每个字符都算一遍，编辑器会明显卡顿。
 *
 * ⚠️ 这个定时器**不是为了省事**，它是一条功能通路：切回阅读态时正文面板
 * 读的就是 `rendered`。没有它，用户在编辑态打的字在阅读态**根本不出现**
 * （正文面板拿的是打开时解析的那一份）；有它但不去抖，就是打字卡顿。
 *
 * 导出理由与 `VIEW_SAVE_DELAY_MS` 相同：测试要能**只接管这两只**定时器。
 */
export const RENDER_DELAY_MS = 250;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

function runRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  renderTimer = null;

  // 文档可能在窗口还没到点时就没了（今天没有"关闭文档"这条路径，
  // 但 `runRender` 也会被 `flushRender` 直接从 `setMode` 里叫起来）。
  const { document, rendered } = get();
  if (document === null) {
    return;
  }

  const next = renderOf(document, rendered);
  const state = get();
  const hadSpot = state.findSpot !== null;
  const moved = moveSpot(state.findSpot, next.reuse.sources);
  // ⚠️ `findIndex` 与 `findSpot` 是**两份真源**（"第几处" vs "哪一处"）。重解析
  // 之后前者是旧数字、后者是新坐标 —— 只搬后者的话，栏里写"第 2 / 共 4 处"
  // 而正文亮着第 4 处，"下一处"又从第 2 处往后走（第九批）。
  //
  // 反查用的是**新**结果表：`hits` 是现算的（结果不进状态），所以它永远与
  // `next.blockTexts` 同源。
  //
  // ⚠️ 这一遍扫描只在"确实有当前命中"时发生。`findSpot === null`（栏关着）
  // 就整段跳过 —— 否则它会把上一批省下来的 `blockTexts` 那一遍**吃回去**
  // （`findInBlocks` 是 O(全部块文字)）。空查询由 `findResultsOf` 自己早退。
  const at = moved === null ? -1 : indexOfHit(moved, state.findQuery, next.blockTexts);

  // 三档，**不能合并成两档**：
  //  ① 认回来且表里有它 ⇒ 两样都更新
  //  ② 本来有命中、现在认不回来（含"认回来了但表里没有"）⇒ 两样**一起**收
  //  ③ 本来就没有命中（栏关着）⇒ `findIndex` 是"上次走到第几处"的记忆，**不许动**
  // ⚠️ ② 与 ③ 在 `moved === null` 上是同一件事，只看它就必然把 ③ 也归零 ——
  // 而那是**静默丢状态**（重开栏回不到第 5 处）。
  const spotPatch =
    moved !== null && at >= 0
      ? { findSpot: moved, findIndex: at }
      : hadSpot
        ? { findSpot: null, findIndex: 0 }
        : { findSpot: null };

  set({
    // ⚠️ 把上一份传下去：这是增量唯一的输入。传 `null` 会退回全量（正确但更贵），
    // 所以这里**不许**写成 `renderOf(document)` 省事 —— 那样 `reuse.kind` 永远是
    // `fresh`，而"一个都没复用"与"复用对了"在结果上分不出来（判据会红）。
    rendered: next,
    // ⚠️ **块号跟着 `rendered` 一起换坐标系**，所以那个装块号的字段要一起处理。
    // 留着一个没跟过去的旧块号，症状是"编辑完切回阅读态，某个块上亮着一段不属于
    // 它的高亮"—— 旧块号在新文档里仍然是一个合法下标，所以它画得出，只是画在了
    // 没人要的位置上。
    //
    // 第八批起**先试着平移**（`moveBlockIndex`：旧块号 → 新块号）。认得回来就留着，
    // 认不回来（那一块被改到了 / 被删了 / 被合并了）才清掉。
    // ⚠️ 旧口径是**一律清掉**，症状是"编辑一个字，查找高亮就没了" —— 而用户眼睛
    // 还盯着那一处，查找栏还写着"第 3 / 共 12 处"。
    //
    // ⚠️ `start` / `end` 不用动：它们是**块内**码点下标，而"认得回来"的前提是
    // 那一块的字节一个字没变 ⇒ 可见文字也没变 ⇒ 区间仍然落在同一个词上。
    //
    // 用户自己打的那个查询词（`findQuery`）**不清**：它是用户的输入，不是坐标。
    ...spotPatch,
    pendingFindTarget: null,
  });
}

/**
 * 这一处命中在新结果表里是**第几处**（0 基）；不在表里交 `-1`。
 *
 * ⚠️ 用"块号 + 块内区间"三样全等来认，而不是"块号相同就算"。同一个块里可能
 * 有两处命中（`'甲甲'` 查 `'甲'`），只比块号会把当前这一处挪到**块里另一处**上。
 */
function indexOfHit(
  hit: FindHit,
  query: string,
  blockTexts: readonly string[],
): number {
  return findResultsOf(query, blockTexts).hits.findIndex(
    (candidate) =>
      candidate.block === hit.block &&
      candidate.start === hit.start &&
      candidate.end === hit.end,
  );
}

/**
 * 把当前这一处查找命中搬到新坐标系。**认不回来就交 `null`**（清掉）。
 *
 * 抽出来是因为它有两个"看起来能省"的错法，而两个都**不报错**：
 *
 * * **拿 `findIndex` 重算**（`findResultsOf(query, 新 blockTexts)[findIndex]`）：
 *   正文一改，命中总数就变了，"第 3 处"于是指向**另一个词**。用户盯的是那一块，
 *   不是"第 3 处"。
 * * **只搬块号、不查那一块还在不在**：块号是合法的，画出来的是**别人的文字**。
 */
function moveSpot(
  spot: FindHit | null,
  sources: readonly (number | null)[],
): FindHit | null {
  if (spot === null) {
    return null;
  }
  const at = moveBlockIndex(spot.block, sources);
  return at === null ? null : { block: at, start: spot.start, end: spot.end };
}

function scheduleRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  if (renderTimer !== null) {
    clearTimeout(renderTimer);
  }

  renderTimer = setTimeout(() => {
    runRender(get, set);
  }, RENDER_DELAY_MS);
}

/**
 * 把还没到点的那次重解析**立刻**做完。
 *
 * 调用点只有一处：`setMode` 里"目标是阅读态"那一支。理由很具体 ——
 * 去抖窗口是 250ms，而"打完字马上按 `Mod+E` 回阅读"完全落在窗口里。
 * 不补这一次，正文面板会先挂上**上一版**的渲染树，250ms 后才换成新的：
 * 用户看到自己刚打的字消失了一下又出现。
 */
function flushRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  if (renderTimer === null) {
    return;
  }

  clearTimeout(renderTimer);
  runRender(get, set);
}

export const useAppStore = create<AppState>()((set, get) => ({
  status: 'idle',
  readingStart: null,
  closeRequest: null,
  dirtyDocuments() {
    const state = get();
    const activePath = state.document?.path ?? null;
    const activeDirty = isDirty(state.document, state.savedText);
    const documents: DocumentSnapshot[] = [];
    for (const tab of state.tabs) {
      if (!tabDirtyOf(tab, activePath, activeDirty)) continue;
      if (tab.path === activePath && state.document) {
        documents.push(state.document);
      } else {
        const stashed = tabStash.get(tab.path);
        if (stashed) documents.push(stashed.snapshot);
      }
    }
    return documents;
  },
  document: null,
  rendered: null,
  session: null,
  error: null,
  notice: null,

  savedText: null,
  saving: false,
  focusEditor: false,
  editorFocusRequest: 0,
  languageEpoch: 0,

  // 首屏先用缓存里的偏好，异步读到会话之后再覆盖。
  //
  // 这里必须是 `readFirstPaintPreferences()` 而不是 `DEFAULT_PREFERENCES`：
  // `main.tsx` 在渲染之前已经按缓存把主题/版式贴到 `<html>` 上了，store 要是
  // 从默认值起步，工具栏就会显示"跟随系统"和 100% 字号，而页面已经是深色 125%
  // —— 一直错到 bootstrap 读完会话为止；会话读失败时它会一直错着。
  preferences: readFirstPaintPreferences(),
  outlineOpen: true,

  progress: 0,
  activeHeading: null,
  pendingScrollRestore: null,
  pendingSelection: null,
  revealMiss: null,
  annotateRequest: 0,
  annotateMiss: null,

  findOpen: false,
  findQuery: '',
  findIndex: 0,
  findFocusRequest: 0,
  pendingFindTarget: null,
  findSpot: null,

  // 启动时一个标签都没有。`bootstrap` 读完会话之后才铺上（见那里）。
  tabs: [],

  // 还没有任何外部变更。它只在活动文档上成立，所以"打开一份新文档"必然清掉它。
  external: null,

  // 环境探测（T12e）：启动时还没探过；状态栏也不该先亮一句"轮询 0"。
  font: null,
  fontNoticeDismissed: false,
  watchPlan: null,

  async bootstrap() {
    set({ status: 'starting' });

    // ⚠️ 一次运行的开始：标签缓存必须从零开始。
    //
    // 它是**模块级**的（`setState` 重置 store 时碰不到它），而"上一次运行留下的
    // 缓存"与"这一次该有的"没有任何关系 —— 留着它的话，从会话里恢复出来的标签
    // 会读到上一次那份正文（`activateTab` 的缓存命中分支）。
    // 产品上这不可能发生（`bootstrap` 只在启动时调一次），但把"运行的开始"
    // 明确写出来，比依赖"它只被调一次"这个隐含前提稳。
    tabStash.clear();
    // 后台标签的"磁盘变过"标记同理：上一次运行的文件与这一次无关。
    staleTabs.clear();
    externalReads.clear();

    try {
      const session = await sessionLoad();
      const preferences = normalizePreferences({
        // 会话里 `theme: null` 表示"跟随系统"，正好和 ThemeChoice 的 'system' 对应。
        theme: session.view.theme ?? 'system',
        fontScale: session.view.fontScale ?? DEFAULT_PREFERENCES.fontScale,
        layout: get().preferences.layout,
        // ⚠️ 三态：会话里没有这一项时（旧版本写下的会话、或读会话失败）
        // 退回**首屏缓存**那一档，**不是** `DEFAULT_PREFERENCES.mode`。
        //
        // 这是 `layout` 那条坑的同一形状 —— 上面那行 `layout` 至今还是这个写法，
        // 因为会话里根本没有 `layout`，缓存是唯一来源。`mode` 现在两会话里也有了，
        // 但"旧会话"这一档仍然存在（用户升级上来的第一启动就是它），
        // 而拿默认值去顶会把他缓存的编辑态**重置**成阅读态 —— 一次、静默、不可逆。
        //
        // `normalizeViewMode` 认不出来时交回 `null`（不是默认档），正是为了这里能区分
        // "会话说阅读"与"会话没说"。
        mode: normalizeViewMode(session.view.mode) ?? get().preferences.mode,
        // ⚠️ 语言这一格是**三步**，与 `mode` 那两步不同：
        //
        // 1. **会话说了就听会话**（工作约定 11：会话是权威）；
        // 2. 会话没说 ⇒ **看缓存**。这一步不能省：用户选过英文、
        //    而会话写失败了的话，没有这一步就会把他的英文界面
        //    悄悄变回中文（T9b 那条坑的镜像版）；
        // 3. 两边都没说 ⇒ **检测**。这就是"老会话缺字段"那一档：
        //    T12d2 之前写下的会话**与**缓存里都没有这一项，
        //    那时唯一说得通的来源就是 `navigator.language`。
        //
        // 三步都认不出来时才落到 `detectLanguage(…)` 自己的默认（中文）。
        language:
          normalizeLanguage(session.view.language) ??
          readCachedLanguage() ??
          detectLanguage(navigator.language),
        // 会话里那一份是权威（与 `tabs` / `mode` 同款），localStorage 只是
        // 首屏镜像。`normalizeSyncDirs` 顺手做清理与上限 —— 手改过的
        // `session.json` 不该让后面的判定循环失去上界。
        syncDirs: normalizeSyncDirs(session.view.syncDirs),
      });

      // 会话是权威，覆盖缓存。
      commitPreferences(set, preferences);
      set({ session });

      // ── 恢复标签（T9d 第三批）───────────────────────────────────────
      //
      // ⚠️ 只铺**路径**，不读盘。12 个标签就是 12 次读 + 12 次解析，而用户
      // 这一刻只看得到其中一个 —— 其余标签的内容切过去的时候才读
      //（`activateTab` 那条降级分支）。
      //
      // ⚠️ 这里**不调** `sessionSetTabs`：会话里已经是想要的状态了，
      // 而无脑调一次的话，"标签列表为空"那条路会把 `last_path` 一起清掉
      //（Rust 侧 `apply_set_tabs` 的第一条规则）—— 于是旧版本写下的会话
      // （只有 `lastPath`、没有 `tabs`）会在**第一次启动时就丢掉上次的文档**。
      const savedTabs = session.view.tabs;
      if (savedTabs.length > 0) {
        set({ tabs: savedTabs.map(tabFromPath) });
        // ⚠️ 恢复出来的标签**也要被看着**，而且要在这里同步一次。
        //
        // 不能只依赖后面那次 `openPath`：标签列表在它之前就已经是最终形状了，
        // 而"恢复了 3 个标签、目标那个文件不见了"那条路上 `openPath` 会失败，
        // 于是**一个监听都没装上** —— 屏幕上有 3 个标签，外部变更一个都收不到。
        syncWatch(set, get().tabs, get().preferences.syncDirs);
      }

      // 命令行带的文件（Windows / Linux 双击 .md 走这里）。
      // 环境探测（T12e）。**刻意**放在这里而不是与 `sessionLoad` 并行：
      // 探测要 spawn `fc-list` 并扫字体目录，让首屏先出来、横幅晚一拍出现，
      // 比让首屏等它更划算。
      //
      // 失败也**不**写 `error`：探测失败是一种结论（`unknown`），不是异常。
      void get().probeFonts();

      const fromArgv = await initialDocumentPath();
      if (fromArgv) {
        await get().openPath(fromArgv);
        return;
      }

      // 没有命令行参数就看上次打开的是哪个，还在的话直接续上。
      //
      // 有标签列表时以它为准：`lastPath` 指向的那个**在列表里**就用它，
      // 不在（用户手改过会话文件、或它刚被 `prune_missing` 清掉）就退回第一个。
      // 不判的话，`lastPath` 可能是个已经不在标签栏里的文件 ——
      // 于是启动后"标签栏亮着 A、正文显示着 B"。
      const last = session.view.lastPath;
      const target =
        savedTabs.length > 0
          ? (savedTabs.find((path) => path === last) ?? savedTabs[0])
          : last;

      if (target) {
        await get().openPath(target);
        return;
      }

      set({ status: 'idle' });
    } catch (reason) {
      set({ status: 'error', error: toError(reason) });
    }
  },

  async openPaths(paths) {
    const unique = new Set(paths.filter(Boolean));
    let firstError: MarkdownBuddyError | null = null;
    for (const path of unique) {
      // A batch must never replace a tab opened earlier in the same batch.
      if (unique.size > 1 && !canOpenTab(get().tabs, path)) {
        set({ notice: t(MESSAGE_KEYS.noticeTooManyTabs, { count: String(MAX_TABS) }) });
        break;
      }
      const pending = get().openPath(path);
      const request = navigationRequest;
      await pending;
      if (!isCurrentNavigation(request)) return;
      firstError ??= get().error;
    }
    if (firstError) set({ error: firstError });
  },

  async openPath(path) {
    const state = get();

    // 已经在标签栏里了 → **激活它**，不重新读盘。
    // 重新读盘会丢掉那个标签里未保存的改动，而用户只是点了同一个文件一下。
    if (hasTab(state.tabs, path)) {
      await get().activateTab(path);
      return;
    }

    // 到上限了：退化成"在当前标签里打开"，并**说一句**。
    // ⚠️ 不是"悄悄挤掉最旧的" —— 那会连同它的未保存改动一起消失（见 `MAX_TABS`）。
    if (!canOpenTab(state.tabs, path)) {
      await get().openInCurrentTab(path);

      // ⚠️ 提示必须设在**打开之后**：`loadDocument` 开头会把上一条 `notice`
      // 清掉（"换了文档，旧通知过时了"），先设的话会被它一起清掉 ——
      // 用户什么都看不见，而"按了没反应"正是这里最不该有的手感。
      //
      // 而"要不要说这一句"要看**文档真的换了没有**，不能无条件设：当前标签
      // 有未保存改动时 `openInCurrentTab` 会拦住，并给出**更相关**的那句话
      // （"先保存，再打开别的文件"）—— 无条件覆盖会把"为什么什么都没发生"
      // 的解释盖掉。
      if (get().document?.path === path) {
        set({ notice: t(MESSAGE_KEYS.noticeTabLimit, { count: String(MAX_TABS) }) });
      }
      return;
    }

    await loadDocument(get, set, path, 'append');
  },

  async openSample() {
    try {
      const path = await ensureSample(get().preferences.language);
      await get().openPath(path);
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async createDocument() {
    const atCapacity = () => {
      if (get().tabs.length < MAX_TABS) return false;
      set({ notice: t(MESSAGE_KEYS.noticeTooManyTabs, { count: String(MAX_TABS) }) });
      return true;
    };
    if (atCapacity()) return;
    try {
      const target = await pickSaveTarget(t(MESSAGE_KEYS.newFileName));
      if (!target || atCapacity()) return;
      await createMarkdownFile(target);
      await get().openPath(target);
      if (get().status === 'ready' && get().document?.path === target) get().setMode('edit');
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async openInCurrentTab(path) {
    const state = get();

    if (state.document?.path === path) {
      return;
    }

    // 当前文档有未保存的改动 → 拦住。与 `closeTab` 同一条判据、同一句话的形状：
    // 这两处都是"要丢掉一份文档"的时刻，而它们丢掉的东西一模一样。
    if (hasTab(state.tabs, path)) {
      await get().activateTab(path);
      return;
    }

    if (isDirty(state.document, state.savedText)) {
      set({
        notice: t(MESSAGE_KEYS.noticeUnsavedOpen, { name: state.document?.fileName ?? '' }),
      });
      return;
    }

    // 目标文件已经在**别的**标签里开着 → 切过去，而不是再开一份。
    // 两个标签指向同一个文件的话，同一个文件会有两份正文，而保存时谁覆盖谁
    // 取决于用户最后点的是哪一个 —— 那是"静默丢数据"的另一种写法。
    await loadDocument(get, set, path, 'replace');
  },

  async openInNewTab() {
    // ⚠️ 到上限了**先拒绝，不弹对话框**。
    //
    // 不拒的话会发生什么：对话框照弹、用户选完文件，然后 `openPath` 到上限那条
    // 兜底把新文件**放进当前标签**（`replaceTab`）—— 用户明确要的是"再开一个"，
    // 拿到的却是"当前这份被换掉"。提示会说明原因，但那是一次白跑的对话框
    // 加一次意料之外的换档。
    //
    // ## 为什么这里能拒、而 `openPath` 那条兜底不能拒
    //
    // `canOpenTab(tabs, path)` 认的是**具体路径**（"已经在列表里"也算能开，
    // 因为那不是新开、是激活）。而这里**还没有路径** —— 文件是用户接下来
    // 在对话框里选的。所以判据只能是"还有没有空位"，也就是
    // `tabs.length < MAX_TABS`。代价是"12 个标签时想通过 `Mod+T` 挑一个
    // 已经开着的文件跳过去"这条路被挡了 —— 而那条路有更好的入口：
    // 标签栏就在眼前，`Mod+1`…`Mod+9` 也在。
    //
    // 与工具栏那个按钮的 `disabled` 是**同一件事的两层**：按钮那层是"根本
    // 点不动 + 说明为什么"，这一层兜的是键盘入口（以及将来别的调用方）。
    // 只留一层的话，另一条入口会漏。
    if (get().tabs.length >= MAX_TABS) {
      set({ notice: t(MESSAGE_KEYS.noticeTooManyTabs, { count: String(MAX_TABS) }) });
      return;
    }

    try {
      const picked = await pickDocument();
      if (picked) {
        await get().openPath(picked);
      }
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async openViaDialog() {
    // `Mod+O`：在**当前标签**里打开 —— 多标签之前就是这个行为，保持不变。
    // 新开一个标签走 `openInNewTab`（`Mod+T`）。
    try {
      const picked = await pickDocument();
      if (picked) {
        await get().openInCurrentTab(picked);
      }
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async activateTab(path) {
    const request = beginNavigation();
    flushRender(get, set);
    const state = get();

    if (state.document?.path === path) {
      if (state.status !== 'ready') set({ status: 'ready' });
      return;
    }

    const tabs = leaveActiveTab(state);
    const stashed = tabStash.get(path);

    // 缓存里没有 → 这个标签还没被读过（启动恢复只铺了路径）。
    // 走正常的读盘路径：`openTab` 会因为"已经在列表里"而短路，不会多出一项。
    //
    // ⚠️ 这条路上**不**补一次判定：`loadDocument` 读的就是磁盘，正文不陈旧，
    // 那个标记由它自己清掉（见那里）。
    if (stashed === undefined) {
      set({ tabs });
      await loadDocument(get, set, path, 'append', request);
      return;
    }

    set({
      status: 'ready',
      tabs,
      document: stashed.snapshot,
      rendered: stashed.rendered,
      savedText: stashed.savedText,
      // 保存状态按路径归属。切换到别的标签时不会显示上一份的保存状态，
      // 切回仍在保存中的标签时则继续显示进行中状态。
      saving: savingPaths.has(path),
      progress: stashed.progress,
      activeHeading: stashed.rendered.headings[0]?.id ?? null,
      // ⚠️ 回到离开时那个位置。传 `stashed.progress` 而不是 `null` ——
      // `null` 的语义是"没记录过"，而这里明确记录过（哪怕记的是 0）。
      pendingScrollRestore: stashed.progress,
      // 四个"待办 / 坐标"一律清掉：它们说的是**上一份**文档里的坐标（源码偏移、
      // 块号），而这一份的坐标空间是另一套。留着的症状是"切回来，光标/视口
      // 自己跳了一下"，以及"第 N 块上亮着一段不属于这一份的文字"。
      pendingSelection: null,
      revealMiss: null,
      // 同理：上一条批注结论说的是上一份文档里那一段选区。
      annotateMiss: null,
      pendingFindTarget: null,
      findSpot: null,
      // 同理：上一条横幅说的是上一份文档。
      external: null,
    });

    persistTabs(tabs, path);

    // ⚠️ **补上那条在后台时判定不了的变更**（T9e）。
    //
    // 它出现在后台的那段时间里，判定要用的 `localText` / `savedText` 取不到
    // （那份正文在 `tabStash` 里），所以当时只记了路径。现在这一份已经是活动
    // 文档了，`refreshExternal` 拿得到三个文本 —— 走的是与监听事件**同一条**路。
    //
    // 放在 `set` **之后**：判定要读的就是刚恢复出来的这份状态。
    // 清标记放在这里而不是 `refreshExternal` 里，是因为"这一次判定"已经把
    // 那个事实消费掉了；判定本身可能因为读盘失败而什么都没弹，但那不是
    // "还没判定"。
    if (staleTabs.delete(path)) {
      await get().refreshExternal(path);
    }
  },

  async activateTabNumber(n) {
    const { tabs } = get();
    const index = tabIndexForNumber(tabs, n);
    if (index === null) {
      return;
    }

    const tab = tabs[index];
    if (tab !== undefined) {
      await get().activateTab(tab.path);
    }
  },

  closeTab(path) {
    const state = get();
    const tab = state.tabs.find((entry) => entry.path === path);
    if (tab === undefined) {
      return;
    }

    // ⚠️ 未保存的改动**拦住关闭**（本批选定的策略：绝不静默丢数据）。
    // 活动标签现算、后台标签看它离开时记下的标记 —— 那条规则住在
    // `shell/tabs.ts` 的 `tabDirtyOf` 里，这里只负责问。
    if (tabDirtyOf(tab, state.document?.path ?? null, isDirty(state.document, state.savedText))) {
      set({ closeRequest: { ...tab } });
      return;
    }

    const activePath = state.document?.path ?? null;
    const result = closeTabList(state.tabs, path, activePath);

    // ⚠️ 缓存跟着标签一起丢。关的是**后台**标签时这一步是唯一清它的地方
    //（活动标签那条路由 `leaveActiveTab` 挡住不存）。
    // 不丢的话，用户重新打开同一个文件会看到**上次那份未保存的内容** ——
    // 而他以为打开的是磁盘上那一份。
    tabStash.delete(path);
    // "它在后台被改过"那条标记同理：这个标签已经不在了。
    staleTabs.delete(path);

    if (result.activePath === null) {
      // 没有下一个标签可激活时也要结束当前导航世代。否则一个仍在等待会话
      // 读取的旧 `loadDocument` 会在空态之后迟到，把已经关闭的文档重新写回来。
      beginNavigation();

      // 一个都不剩：退回空状态（正文面板据此显示 `EmptyState`）。
      set({
        tabs: [],
        status: 'idle',
        readingStart: null,
        document: null,
        rendered: null,
        savedText: null,
        saving: false,
        progress: 0,
        activeHeading: null,
        pendingScrollRestore: null,
        pendingSelection: null,
        revealMiss: null,
        annotateMiss: null,
        pendingFindTarget: null,
        findSpot: null,
        // 关掉的正是活动标签，横幅说的是它。
        external: null,
      });
      persistTabs([], null);
      syncWatch(set, [], get().preferences.syncDirs);
      return;
    }

    if (result.activePath === activePath) {
      // 关掉的是**后台**标签：正文一动不动。这一条由 `closeTabList` 算好
      // （关的不是活动标签就照原样交回它），这里只负责照做。
      //
      // ⚠️ 但**监听集合要同步**：少了一条路径就少一份监听，而"那个文件后来
      // 被改了"这件事从此收不到。`external` 不用动 —— 横幅说的是活动文档。
      set({ tabs: result.tabs });
      persistTabs(result.tabs, result.activePath);
      syncWatch(set, result.tabs, get().preferences.syncDirs);
      return;
    }

    // 关掉的是**活动**标签：切到算出来的那一个。
    set({ tabs: result.tabs });
    // ⚠️ 先清横幅再切：它说的是刚被关掉的那份文档。`activateTab` 也会清一次
    //（那条路要挡的是"切走"），两处都写是因为这里的 `set` 与那里的 `set`
    // 之间隔着一次异步读盘 —— 不清的话，那段时间里屏幕上挂着一条说别的
    // 文件的横幅。
    set({ external: null });
    syncWatch(set, result.tabs, get().preferences.syncDirs);
    void get().activateTab(result.activePath);
  },

  async resolveClose(choice) {
    const tab = get().closeRequest;
    if (!tab) return;
    if (choice === 'keep') {
      set({ closeRequest: null });
      return;
    }
    // Keep the confirmation open while a save is running or fails. The previous
    // flow dismissed it and forced the user to request close again.
    if (savingPaths.has(tab.path)) return;
    if (!hasTab(get().tabs, tab.path)) {
      set({ closeRequest: null });
      return;
    }
    const previousPath = get().document?.path;
    await get().activateTab(tab.path);
    const current = get();
    if (current.closeRequest !== tab || current.document?.path !== tab.path || current.savedText === null) return;
    if (choice === 'save') {
      await current.saveDocument();
      const afterSave = get();
      if (afterSave.closeRequest !== tab || afterSave.document?.path !== tab.path ||
          isDirty(afterSave.document, afterSave.savedText)) return;
    } else {
      if (choice === 'copy') {
        // Only release the original draft if the copy contains this exact revision.
        if (!await current.convertToUtf8()) return;
        if (get().closeRequest !== tab || get().document !== current.document) return;
      }
      current.setDocumentText(current.savedText);
    }
    set({ closeRequest: null });
    get().closeTab(tab.path);
    if (previousPath && previousPath !== tab.path && hasTab(get().tabs, previousPath)) {
      await get().activateTab(previousPath);
    }
  },
  closeActiveTab() {
    const path = get().document?.path;
    if (path !== undefined) {
      get().closeTab(path);
    }
  },

  async convertToUtf8() {
    const current = get().document;
    if (!current) {
      return false;
    }

    set({ notice: null });
    try {
      const target = await pickSaveTarget(copyPath(current.path));
      if (!target) {
        return false;
      }

      const report = await saveAsUtf8(current.path, target, current.text);
      // 转换后原文件一个字节都没动，所以这里不做"已保存"的暗示，只说事实：
      // 新文件在哪、用的是哪个编码。
      set({
        notice: t(MESSAGE_KEYS.noticeSavedAsUtf8, { path: report.path }),
        error: null,
      });
      return true;
    } catch (reason) {
      set({ error: toError(reason) });
      return false;
    }
  },

  async forgetRecent(path) {
    try {
      set({ session: await sessionForget(path) });
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  setTheme(theme) {
    commitPreferences(set, { ...get().preferences, theme });
    scheduleViewSave(get);
  },

  cycleTheme() {
    const order: readonly ThemeChoice[] = ['system', 'light', 'dark'];
    const current = order.indexOf(get().preferences.theme);
    const next = order[(current + 1) % order.length] ?? 'system';
    get().setTheme(next);
  },

  setLayout(layout) {
    commitPreferences(set, { ...get().preferences, layout });
  },

  setMode(mode) {
    // ⚠️ 切**回阅读态**之前，把还没到点的那次重解析补上。
    //
    // 去抖窗口是 250ms，而"打完字马上按 Mod+E 回阅读"完全落在窗口里。
    // 不补这一次，正文面板会先挂上上一版的渲染树、250ms 后才换成新的 ——
    // 用户看到自己刚打的字消失了一下又出现。见 `flushRender` 的注释。
    if (mode === 'read') {
      flushRender(get, set);
    }

    // 用户主动切档 ⇒ 进入编辑面板时把焦点交给编辑器。理由见 `focusEditor`
    // 的注释（不写这一句的症状是"点进编辑态、敲字什么都没发生"）。
    //
    // 阅读态写 `false`：那时没有编辑器，留一个 `true` 只会让**下一次**因为
    // 别的原因挂载编辑面板时莫名其妙地抢一次焦点。
    //
    // ⚠️ 顺手清 `annotateMiss`：批注的每一条失败理由**只在自己那一档里成立**
    //（`read-mode` 说的是"你在阅读态"，另外五种说的是"你在编辑态选的那一段不行"），
    // 所以切档之后那一句就是错的。不清的症状很具体：在编辑态选到一段围栏里的
    // 代码、得到"这一行上放不下批注"，切回阅读态接着读 —— 状态栏一直挂着那句话，
    // 而它说的是你上一档干的事。与"换文档必清 `revealMiss`"是同一条纪律。
    set((state) => ({
      focusEditor: mode !== 'read',
      editorFocusRequest: state.editorFocusRequest + (mode === 'read' ? 0 : 1),
      annotateMiss: null,
    }));

    if (get().preferences.mode === mode) {
      // 已经在那一档了。**照样**要落一次盘 —— 这一档可能刚从缓存读出来、
      // 而会话里还没有它（首次升级后的第一次点击正是这个情形）。
      saveViewNow(get);
      return;
    }

    commitPreferences(set, { ...get().preferences, mode });
    // 立刻落盘，不走 600ms 去抖：见 `saveViewNow` 的注释。
    saveViewNow(get);
  },

  setLanguage(language) {
    if (get().preferences.language === language) {
      // 已经是这一门了。**照样**要落一次盘 —— 与 `setMode` 那
      // "已经在那一档了"同一条理由：首次升级后的第一次点击就是
      // 把这一档写进会话的机会。
      saveViewNow(get);
      return;
    }

    commitPreferences(set, { ...get().preferences, language });

    // ① 重算渲染树：它本身与语言无关（只有 `{ key, params }`），
    // 但 `blockTexts`、`headings` 这些派生物跟着一起重算总是对的。
    runRender(get, set);
    // ② 把正文整棵重挂：只有这一步会重跑 mounter，把装具上已经
    // 翻好的字换成新语言（理由见 `languageEpoch` 的注释）。
    set({ languageEpoch: get().languageEpoch + 1 });

    // 立刻落盘，不走 600ms 去抖：与 `setMode` 同一条理由。
    saveViewNow(get);
  },

  insertChart(fence, range) {
    const document = get().document;
    if (document === null) {
      return;
    }
    const next = insertChartFence(document.text, range, fence);
    if (next === null) {
      return;
    }
    get().setDocumentText(next);
  },

  setDocumentText(text) {
    const state = get();
    const { document, external } = state;

    // 没有文档时不该发生（`EditorPane` 只在有文档时挂载），但这是 store 的
    // 公共入口：静默丢掉，好过造一份没有路径、没有编码信息的假文档。
    //
    // "与当前正文相同"这一支同样要挡住。`EditorPane` 的 `onChange` 是
    // "文档真的变了"才回调，但那是它的保证；而这里多挡一次几乎没有成本，
    // 挡掉的却是一整棵树的空转重渲染（正文、大纲、状态栏都订阅了 store）。
    if (document === null || text === document.text) {
      return;
    }

    // ⚠️ **只换 `text`**。`byteLen` / `modifiedMs` / `contentHash` 一个字都不能动 ——
    // 它们是下一次保存的并发令牌，说的是"打开（或上次保存）时磁盘上的
    // 那一份长什么样"。跟着正文一起变的话，保存闸门就永远比不过，
    // 而用户看到的是一句"文件被别的程序改过了"。
    const edited = { ...document, text };
    const change = external?.path === edited.path
      ? reconcileExternal(state, edited, external.snapshot)
      : { document: edited };
    set({ ...change, pendingSelection: null });
    scheduleRender(get, set);
  },

  async saveDocument() {
    const before = get();
    const document = before.document;

    // 三件事各挡一种：没有文档、已经有一次在飞、没有改动。
    //
    // ⚠️ "没有改动就不写盘"是**判据**，不是优化。理由：写盘会走乐观并发闸门，
    // 而"没改过还按保存"本来就没有可写的东西；此时若磁盘上的文件被别的程序
    // 碰过，用户会为一次**什么都没改的保存**收到一条"文件被改过了"。
    // 状态栏上的"已保存"就是他需要的反馈。
    //
    // ⚠️ 重入守卫挡的是**按住保存键**：keydown 会以每秒几十次的频率重复，
    // 而两次并发的保存会带**同一份**磁盘快照出去 —— 第一次成功之后，
    // 第二次必然撞上 `file_changed_on_disk`。用户按住一个键，换来一条
    // "文件被别的程序改过了"的红色横幅。
    if (document === null || savingPaths.has(document.path) || !isDirty(document, before.savedText)) {
      return;
    }

    // ⚠️ 记下**这一次要写出去的那一份**。它不是"当前正文" —— 保存期间用户
    // 还可以接着打字，而磁盘上留下的是这一份。`savedText` 收的就是它。
    const sent = document.text;
    const path = document.path;

    savingPaths.add(path);
    set({ saving: true });

    try {
      const report = await saveDocumentIpc(path, {
        text: sent,
        // 期望值来自打开时（或上次保存后）记下的字节层事实，不是正文长度。
        expectedByteLen: document.byteLen,
        expectedModifiedMs: document.modifiedMs,
        expectedContentHash: document.contentHash,
        // `allowNonUtf8` / `allowLossy` 刻意不传：两者的默认都是"不放行"，
        // 而放行必须由用户在编码对话框里明确选择（那条通路今天还没有）。
        // 传了等于替用户做决定 —— 而代价是永久丢掉原始字节。
      });

      const after = get();

      // ⚠️ 保存期间用户可能换了一份文档。那时这份报告说的是**别人**的字节数、
      // 修改时间和摘要 —— 套到新文档上，新文档的第一次保存就会被闸门拦下，
      // 而且拦得毫无道理。所以这里按**路径**认人。
      if (after.document === null || after.document.path !== path) {
        const cached = tabStash.get(path);
        if (cached && hasTab(after.tabs, path)) {
          const snapshot = applySaveReport(cached.snapshot, report, sent);
          tabStash.set(path, { ...cached, snapshot, savedText: sent });
          set({ tabs: withTabDirty(after.tabs, path, isDirty(snapshot, sent)) });
        }
        return;
      }

      const recheck = externalReads.delete(path) || after.external !== null;
      set({
        saving: false,
        error: null,
        external: null,
        savedText: sent,
        document: applySaveReport(after.document, report, sent),
      });
      if (recheck) void get().refreshExternal(path);
    } catch (reason) {
      // 失败时**不动** `savedText`：正文照旧是脏的，状态栏照旧写着"未保存"。
      // 把失败也当成"存过了"是这里最坏的一种写法 —— 用户会关掉窗口。
      //
      // ⚠️ 这里不区分"需要用户确认"（`non_utf8` / `lossy_decode`）与真故障：
      // 两类都不该被静默吞掉，而按码查文案是 `Banners` 的活
      //（`app/save.ts` 的 `saveFailureMessage`）。今天那条通路还差一个
      // "确认编码后重试"的对话框 —— 见 `docs/04` §2.3。
      const failure = toError(reason);
      if (get().document?.path === path) {
        set({ saving: false, error: failure });
      }

      // ⚠️ **第二条"知道磁盘变了"的通路**（T9e）。
      //
      // 保存闸门比对字节数、修改时间和摘要，文件层还会在替换前再次校验。
      // 它拒掉这次保存，就等于告诉我们"磁盘上那份已经不是我记的那一份了"。
      // 于是去读一遍、走一次判定 ——
      // 与文件监听事件**同一个入口**。
      //
      // 为什么非要有这一条：①监听器可能压根没装上（平台后端不支持 / 路径注册
      // 失败，那条路是静默的）；②用户可能刚按过「拒绝」，把横幅收掉了，此时
      // 他需要的正是"再看一眼磁盘那一版"的入口，而屏幕上只剩一句
      // "文件被别的程序改过了"，**没有任何按钮能往下走**。
      //
      // 结果可能是"其实内容没变"（`same`，比如文件被 `touch` 过）—— 那时
      // `refreshExternal` 会静默把并发令牌换成新的，于是**下一次保存就能成功**。
      // 红色横幅留着（它确实失败过），但路已经通了。
      //
      // ⚠️ 这里**等**它读完再返回（而不是 `void`）：调用方拿到的是"这次保存
      // 连同善后都结束了"这个事实。不等的话，调用方紧接着读状态会看到一份
      // 还没善后的快照 —— 而"刚失败、横幅还没出现"那一瞬间正是最容易被
      // 误判成"什么都没发生"的时刻。
      if (failure.code === CHANGED_ON_DISK_CODE) {
        await get().refreshExternal(path);
      }
    } finally {
      savingPaths.delete(path);
    }
  },

  adjustFontScale(delta) {
    const scale = clampFontScale(get().preferences.fontScale + delta * FONT_SCALE_STEP);
    commitPreferences(set, { ...get().preferences, fontScale: scale });
    scheduleViewSave(get);
  },

  setFontScale(scale) {
    commitPreferences(set, { ...get().preferences, fontScale: clampFontScale(scale) });
    scheduleViewSave(get);
  },

  resetFontScale() {
    commitPreferences(set, { ...get().preferences, fontScale: 1 });
    scheduleViewSave(get);
  },

  async probeFonts() {
    const request = ++fontProbeRequest;
    const font = await probeFontsIpc().catch(() => null);
    if (request === fontProbeRequest) {
      // 只让最近一次重新检测更新设置。IPC 失败时清空结果，保留横幅的关闭状态。
      set(font === null ? { font } : { font, fontNoticeDismissed: false });
    }
  },

  dismissFontNotice() {
    set({ fontNoticeDismissed: true });
  },

  setSyncDirs(dirs) {
    const syncDirs = normalizeSyncDirs(dirs);
    commitPreferences(set, { ...get().preferences, syncDirs });

    // 落盘**不走 600ms 去抖**：用户敲完一行就切走标签、甚至直接关窗口的话，
    // 去抖里的那一次就丢了 —— 而这条偏好的丢失方式是"目录悄悄回到 watcher"，
    // 一个只在网盘目录上、隔一段时间才显形的故障。
    saveViewNow(get);

    // 立刻重算通道分配：用户加完目录就该**当场**看见状态栏那一项出现。
    syncWatch(set, get().tabs, syncDirs);
  },

  toggleOutline() {
    set({ outlineOpen: !get().outlineOpen });
  },

  setProgress(ratio) {
    // 只认有限数。`Math.max(0, NaN)` 仍然是 NaN —— 它会一路传到状态栏显示成
    // "NaN%"，还会被写进会话。越界值照旧夹到 0–1，但"压根不是个数"整个忽略：
    // 给 NaN 找一个边界值是无意义的，那只是让它看起来像真的。
    // （Rust 侧 `apply_view_update` 对非有限值做同样的选择。）
    if (!Number.isFinite(ratio)) {
      return;
    }

    // 只在真的变了的时候写 store：滚动事件每秒触发几十次，无脑 set 会让
    // 整棵树反复重渲染。
    const next = Math.min(1, Math.max(0, ratio));
    if (Math.abs(next - get().progress) < 0.002) {
      return;
    }

    set({ progress: next });
    scheduleViewSave(get);
  },

  setActiveHeading(id) {
    if (get().activeHeading !== id) {
      set({ activeHeading: id });
    }
  },

  consumeScrollRestore() {
    set({ pendingScrollRestore: null });
  },

  selectCell(selection) {
    const { document, rendered } = get();
    // 接受外部修改或恢复草稿后，旧渲染树在去抖期间仍可收到点击。
    set({ pendingSelection: rendered?.text === document?.text ? selection : null });
  },

  settleSelection(miss) {
    set({ pendingSelection: null, revealMiss: miss });
  },

  requestAnnotation() {
    // ⚠️ 只 +1，**不**顺手清 `annotateMiss`。
    //
    // 清了会闪一下：`set` → 重渲染 → effect 消费 → 再 `set` 成新结论，
    // 中间那一帧状态栏是空的。不清则新结论一到就覆盖旧值，一帧都不空。
    //
    // 代价是"消费者这一轮什么都没上报"时旧值会留着 —— 而那只有一种情形：
    // `EditorPane` 还没挂载（没有文档）。那种情形下这次请求本来就被如实丢掉
    // （见 `annotateRequest` 那条注），留着的旧值说的是**上一次的真话**，
    // 比清空（看起来像"我们从没说过什么"）诚实。
    //
    // 真正要清的两个时机都在别处，各自有理由：**换文档**（坐标换了一套）与
    // **切档**（每一条理由只在自己那一档里成立）—— 见那两处的注。
    set({ annotateRequest: get().annotateRequest + 1 });
  },

  settleAnnotation(miss) {
    set({ annotateMiss: miss });
  },

  openFind() {
    // 只开栏：查询词与当前处都留着（见接口上那条注）。序号每次都要 +1 ——
    // 它是"栏已经开着时再按一次"唯一能看见的信号。
    //
    // ⚠️ `findSpot` 要在这里**重算**一次，不能只靠"上次关栏时清掉的那个值"：
    // 关栏会清它（见 `closeFind`），所以不重算的话，重新打开栏会看到
    // "第 1 / 共 5 处"而正文里一处都没亮 —— 那与"查询词与当前处都留着"这句话
    // 是两回事。这里是全篇唯一一次为了重开栏而扫一遍正文，`Mod+F` 的频率撑得住。
    const state = get();
    const results = findResultsOf(state.findQuery, state.rendered?.blockTexts ?? null);

    set({
      findOpen: true,
      findFocusRequest: state.findFocusRequest + 1,
      findSpot: results.hits[state.findIndex] ?? null,
    });
  },

  closeFind() {
    // 顺手丢掉还没被消费的跳转目标：用户已经把它关掉了，而正文那边可能
    // 还没跑到消费它的那一帧（关闭与打字可能落在同一批里）。
    //
    // 正文里那一处高亮也一起清：留着的话它会**永远**亮在那里（没有任何一条路
    // 能把它去掉，因为清除它的唯一入口就是"换一处命中"），而用户按 Esc 的
    // 意思正是"这一轮找完了"。重开栏时 `openFind` 会把它算回来。
    set({ findOpen: false, pendingFindTarget: null, findSpot: null });
  },

  setFindQuery(query) {
    const results = findResultsOf(query, get().rendered?.blockTexts ?? null);

    set({
      findQuery: query,
      // 每次改查询都回到**第一处**（浏览器也是这个行为：一边打字一边跳到第一处）。
      findIndex: 0,
      pendingFindTarget: results.hits[0] ?? null,
      // 与跳转目标取**同一处**：一次改查询只该有一次"当前命中"这个结论。
      findSpot: results.hits[0] ?? null,
    });
  },

  stepFind(delta) {
    const state = get();
    const results = findResultsOf(state.findQuery, state.rendered?.blockTexts ?? null);
    const next = moveSelection(state.findIndex, delta, results.hits.length);

    set({
      findIndex: next,
      pendingFindTarget: results.hits[next] ?? null,
      findSpot: results.hits[next] ?? null,
    });
  },

  selectFind(index) {
    const state = get();
    const results = findResultsOf(state.findQuery, state.rendered?.blockTexts ?? null);
    const next = clampSelection(index, results.hits.length);

    set({
      findIndex: next,
      pendingFindTarget: results.hits[next] ?? null,
      findSpot: results.hits[next] ?? null,
    });
  },

  consumeFindTarget() {
    // ⚠️ **只清待办，不碰 `findSpot`** —— 这两行看起来像"顺手也清一下"，
    // 而清掉它等于正文那边永远画不出高亮（消费发生在本组件自己刚画完的那一帧）。
    set({ pendingFindTarget: null });
  },

  async refreshExternal(path) {
    const state = get();

    // 只认我们开着的文件。监听集合本来就是标签列表，所以走到这里的路径通常都在
    // 列表里 —— 但"刚关掉的标签"那条路真的会到（关标签与事件在飞有时间差），
    // 而那时弹一条横幅说的是一个已经不在屏幕上的文件。
    if (!hasTab(state.tabs, path)) {
      staleTabs.delete(path);
      return;
    }

    // ⚠️ 后台标签：判定要用的 `localText` / `savedText` 只有活动文档才有
    //（其余标签的正文在 `tabStash` 里）。所以只**记下来**，等它被激活时再判 ——
    // 见 `staleTabs` 的注。
    if (state.document?.path !== path) {
      staleTabs.add(path);
      return;
    }

    // 同一文档的多次通知可能乱序返回，只采用最新一次。
    const request = Symbol();
    externalReads.set(path, request);
    let snapshot: DocumentSnapshot;
    try {
      snapshot = await readDocument(path);
    } catch (reason) {
      if (externalReads.get(path) !== request) return;
      externalReads.delete(path);
      // 读不回来（文件被删了 / 挪走了 / 权限变了）。这**不是**"外部变更"，
      // 是一次失败 —— 用错误横幅说清楚，而不是弹一条"文件被改过了"
      //（那会让人以为内容还在，只是变了）。
      // 读盘期间用户可能已经切走；旧文档的异常不能污染新文档的状态。
      const now = get();
      if (now.document?.path === path) {
        set({ error: toError(reason) });
      } else if (hasTab(now.tabs, path)) {
        staleTabs.add(path);
      }
      return;
    }

    if (externalReads.get(path) !== request) return;
    externalReads.delete(path);
    // ⚠️ 读盘期间状态可能已经变了（用户切了标签 / 关掉了它 / 又保存了一次）。
    // 判定一律按**此刻**的 `get()` 算 —— 用上面那份快照里带的状态的话，
    // "这次变更是相对哪一份正文"会被算错，而错的结果可能是
    // **在用户有未保存改动时不拦住他**。那是本批唯一会丢数据的方向。
    const now = get();
    const document = now.document;
    if (document === null || document.path !== path) {
      if (hasTab(now.tabs, path)) {
        staleTabs.add(path);
      }
      return;
    }

    set(reconcileExternal(now, document, snapshot));
  },

  acceptExternal(reviewed) {
    const state = get();
    const external = state.external;
    if (external === null) {
      return;
    }

    // ⚠️ 按路径核对。横幅说的是**某一份**文档，而用户完全可能在它挂着的时候
    // 切到了别的标签（`activateTab` / `loadDocument` 都会清它，但两道守卫比
    // 一道稳）。这里少一道的失败方式是"拿 A 的磁盘内容替换掉 B 的正文"——
    // 静默丢数据，而且看起来像"切了个标签，正文自己变了"。
    const document = state.document;
    if (document === null || document.path !== external.path) {
      set({ external: null });
      return;
    }

    // 旧按钮、旧差异视图都不能丢弃后续输入。只有当前差异视图的明确操作可以放弃草稿。
    if (reviewed && reviewed !== external) return;
    if (isDirty(document, state.savedText) && !(reviewed === external && external.diffOpen)) return;

    set({
      ...(state.error?.code === CHANGED_ON_DISK_CODE ? { error: null } : {}),
      // ⚠️ 换**整份快照**，不是只换 `text`。快照里的 `byteLen` / `modifiedMs` / `contentHash`
      // 是刚读回来的磁盘事实 —— 也就是下一次保存要比的并发令牌。只换正文的话，
      // 用户接受完磁盘版本、接着一保存就撞上"文件被别的程序改过了"，
      // 而那个提示此时毫无道理（磁盘上就是他刚接受的那一份）。
      document: external.snapshot,
      savedText: external.snapshot.text,
      pendingSelection: null,
      external: null,
    });

    // 正文换了 ⇒ 渲染树必须重算。走**去抖那一只**（与编辑态打字同一条路）：
    // 接受是一个动作，而正文可能很大 —— 立刻全量解析会让那一下卡住。
    //
    // 编辑态那边不用管：`EditorPane` 的第 3 个 effect 盯着 `text` 属性，
    // 会走一次 `replaceDocumentFor`（一次事务，撤销历史保留）。
    scheduleRender(get, set);
  },

  dismissExternal() {
    // 拒绝 = **磁盘上一个字节都不动**，并发令牌也不动（与「接受」正好相反）。
    //
    // ⚠️ 令牌不动是有意的：它说的是"磁盘上那份长什么样"，而用户此刻的意思是
    // "我不认它"。于是下一次保存会被闸门拦下，并**如实**告诉他磁盘被改过 ——
    // 那是保存闸门本来就有的行为。顺手把令牌刷新成磁盘那份（= 下次保存直接
    // 覆盖掉别人的修改）是**静默丢数据**的另一种写法，不做。
    set({ external: null });
  },

  toggleDiff() {
    const external = get().external;
    if (external === null) {
      return;
    }

    set({ external: { ...external, diffOpen: !external.diffOpen } });
  },

  dismissError() {
    set({ error: null });
  },

  dismissNotice() {
    set({ notice: null });
  },
}));
