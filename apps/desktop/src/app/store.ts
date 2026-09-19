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
 */

import { blockText, renderDocument, splitBlocks, type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { create } from 'zustand';

import { type RevealMiss } from '../editor/tableReveal.ts';
import { findInBlocks, type FindHit, type FindResults } from '../shell/find.ts';
import { clampSelection, moveSelection } from '../shell/selection.ts';
import {
  assetUrl,
  initialDocument,
  MarkdownBuddyError,
  openDocument,
  pickDocument,
  pickSaveTarget,
  saveAsUtf8,
  saveDocument as saveDocumentIpc,
  sessionForget,
  sessionLoad,
  sessionRemember,
  sessionSaveView,
  toError,
} from '../ipc/index.ts';
import type { DocumentSnapshot, SessionData, ViewUpdate } from '../ipc/types.ts';
import { applySaveReport, isDirty } from './save.ts';
import { type CellSelection } from './table-selection.ts';
import {
  applyPreferences,
  cachePreferences,
  clampFontScale,
  DEFAULT_PREFERENCES,
  FONT_SCALE_STEP,
  type LayoutChoice,
  normalizePreferences,
  normalizeViewMode,
  type Preferences,
  readCachedPreferences,
  type ThemeChoice,
  type ViewMode,
} from './preferences.ts';

/** 一次解析的产物：正文节点 + 大纲。 */
interface RenderedDocument {
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
  /**
   * **顶层**表在源码里的起点（`RenderedDocument.tableStarts` 原样带过来）。
   *
   * 它是"点了哪张表"这条通道的载荷来源（T9c 第六批）。**必须从这里过一手** ——
   * 正文组件拿不到 `md-render` 的 `RenderedDocument`，只拿得到 store 里这份。
   * 少带这一项的症状很安静：`tableStarts` 恒为空数组 ⇒ 点表格**什么都不发生**。
   */
  readonly tableStarts: readonly number[];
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
 */
function renderOf(snapshot: DocumentSnapshot): RenderedDocument {
  const rendered = renderDocument(snapshot.text, {
    resolveImage: (src) => assetUrl(src, snapshot.directory),
  });

  return {
    nodes: rendered.nodes,
    headings: rendered.headings,
    tableStarts: rendered.tableStarts,
    // ⚠️ 与 `nodes` 必须用**同一次** `splitBlocks` 的口径（见 `RenderedDocument`
    // 里 `blockTexts` 的注）。这里顺手摊平，比正文组件每次现算便宜得多。
    blockTexts: splitBlocks(rendered.nodes).map((block) => blockText(block)),
  };
}

/** 加载状态。 */
export type Status = 'idle' | 'loading' | 'ready' | 'error';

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
  document: DocumentSnapshot | null;
  rendered: RenderedDocument | null;
  session: SessionData | null;
  error: MarkdownBuddyError | null;
  notice: string | null;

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
   * ⚠️ 它装的是**源码坐标**（`tableStarts` 里的偏移 + 行列号），不是 DOM 引用、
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

  bootstrap: () => Promise<void>;
  openPath: (path: string) => Promise<void>;
  openViaDialog: () => Promise<void>;
  convertToUtf8: () => Promise<void>;
  forgetRecent: (path: string) => Promise<void>;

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

  dismissError: () => void;
  dismissNotice: () => void;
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
    scrollRatio: state.progress,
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
  const { document } = get();
  if (document === null) {
    return;
  }

  set({ rendered: renderOf(document) });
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

/** 丢掉还没到点的那次重解析。换文档时用 —— 见 `openPath`。 */
function cancelRender(): void {
  if (renderTimer !== null) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
}

export const useAppStore = create<AppState>()((set, get) => ({
  status: 'idle',
  document: null,
  rendered: null,
  session: null,
  error: null,
  notice: null,

  savedText: null,
  saving: false,
  focusEditor: false,

  // 首屏先用缓存里的偏好，异步读到会话之后再覆盖。
  //
  // 这里必须是 `readCachedPreferences()` 而不是 `DEFAULT_PREFERENCES`：
  // `main.tsx` 在渲染之前已经按缓存把主题/版式贴到 `<html>` 上了，store 要是
  // 从默认值起步，工具栏就会显示"跟随系统"和 100% 字号，而页面已经是深色 125%
  // —— 一直错到 bootstrap 读完会话为止；会话读失败时它会一直错着。
  preferences: readCachedPreferences(),
  outlineOpen: true,

  progress: 0,
  activeHeading: null,
  pendingScrollRestore: null,
  pendingSelection: null,
  revealMiss: null,

  findOpen: false,
  findQuery: '',
  findIndex: 0,
  findFocusRequest: 0,
  pendingFindTarget: null,

  async bootstrap() {
    set({ status: 'loading' });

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
      });

      // 会话是权威，覆盖缓存。
      commitPreferences(set, preferences);
      set({ session });

      // 命令行带的文件（Windows / Linux 双击 .md 走这里）。
      const fromArgv = await initialDocument();
      if (fromArgv) {
        await get().openPath(fromArgv.path);
        return;
      }

      // 没有命令行参数就看上次打开的是哪个，还在的话直接续上。
      const last = session.view.lastPath;
      if (last) {
        await get().openPath(last);
        return;
      }

      set({ status: 'idle' });
    } catch (reason) {
      set({ status: 'error', error: toError(reason) });
    }
  },

  async openPath(path) {
    set({ status: 'loading', error: null, notice: null });

    // ⚠️ 上一份文档可能还有一次没到点的重解析。`runRender` 读的是
    // `get().document` —— 也就是**新的这一份** —— 不取消就是白白全量解析一遍
    // （大文档上是几百毫秒的卡顿，而且发生在一个和用户操作无关的时刻）。
    cancelRender();

    try {
      const snapshot = await openDocument(path);

      // 解析一次，正文与大纲共用 —— 两处分别解析会得到两份锚点编号。
      // 图片路径在这里就转成 asset 协议地址，渲染树里存的已经是可加载的 URL。
      const rendered = renderOf(snapshot);

      const session = await sessionRemember(path);
      const lastPath = session.view.lastPath;
      const restored = lastPath === snapshot.path ? session.view.scrollRatio : null;

      set({
        status: 'ready',
        document: snapshot,
        rendered,
        // 刚打开的正文就是"磁盘上的那一份" —— 它是脏判断的基准。
        savedText: snapshot.text,
        // 上一份文档的保存可能还在飞。它回来时会按**路径**认出自己不属于
        // 新文档，然后安静退出（见 `saveDocument`）；这里把标志放掉，
        // 免得新文档的状态栏一直写着"保存中…"。
        saving: false,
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
        // ⚠️ 查找的跳转目标也是**块号**，而新文档的块号空间是另一套。留着的症状
        // 是"打开新文件之后屏幕自己跳了一下"—— 旧文档的块号在新文档里仍然是一个
        // 合法下标，所以它跳得成、只是跳到了一个没人要的位置。
        //
        // `findQuery` / `findIndex` **不清**：它们是用户自己打的字，而新文档上
        // 立刻给出命中数是件有用的事（栏没开时它们也看不见，不会造成困惑）。
        pendingFindTarget: null,
      });
    } catch (reason) {
      set({ status: 'error', error: toError(reason) });
    }
  },

  async openViaDialog() {
    try {
      const picked = await pickDocument();
      if (picked) {
        await get().openPath(picked);
      }
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async convertToUtf8() {
    const current = get().document;
    if (!current) {
      return;
    }

    try {
      const target = await pickSaveTarget(current.path.replace(/(\.[^.]*)?$/, '-utf8$1'));
      if (!target) {
        return;
      }

      const report = await saveAsUtf8(current.path, target);
      // 转换后原文件一个字节都没动，所以这里不做"已保存"的暗示，只说事实：
      // 新文件在哪、用的是哪个编码。
      set({
        notice: `已另存为 UTF-8：${report.path}（原始文件未改动）`,
      });
    } catch (reason) {
      set({ error: toError(reason) });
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
    set({ focusEditor: mode !== 'read' });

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

  setDocumentText(text) {
    const document = get().document;

    // 没有文档时不该发生（`EditorPane` 只在有文档时挂载），但这是 store 的
    // 公共入口：静默丢掉，好过造一份没有路径、没有编码信息的假文档。
    //
    // "与当前正文相同"这一支同样要挡住。`EditorPane` 的 `onChange` 是
    // "文档真的变了"才回调，但那是它的保证；而这里多挡一次几乎没有成本，
    // 挡掉的却是一整棵树的空转重渲染（正文、大纲、状态栏都订阅了 store）。
    if (document === null || text === document.text) {
      return;
    }

    // ⚠️ **只换 `text`**。`byteLen` / `modifiedMs` 一个字都不能动 ——
    // 它们是下一次保存的乐观并发令牌，说的是"打开（或上次保存）时磁盘上的
    // 那一份长什么样"。跟着正文一起变的话，保存闸门就永远比不过，
    // 而用户看到的是一句"文件被别的程序改过了"。
    set({ document: { ...document, text } });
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
    // 而两次并发的保存会带**同一个**期望字节数出去 —— 第一次成功之后，
    // 第二次必然撞上 `file_changed_on_disk`。用户按住一个键，换来一条
    // "文件被别的程序改过了"的红色横幅。
    if (document === null || before.saving || !isDirty(document, before.savedText)) {
      return;
    }

    // ⚠️ 记下**这一次要写出去的那一份**。它不是"当前正文" —— 保存期间用户
    // 还可以接着打字，而磁盘上留下的是这一份。`savedText` 收的就是它。
    const sent = document.text;
    const path = document.path;

    set({ saving: true });

    try {
      const report = await saveDocumentIpc(path, {
        text: sent,
        // 期望值来自打开时（或上次保存后）记下的字节层事实，不是正文长度。
        expectedByteLen: document.byteLen,
        expectedModifiedMs: document.modifiedMs,
        // `allowNonUtf8` / `allowLossy` 刻意不传：两者的默认都是"不放行"，
        // 而放行必须由用户在编码对话框里明确选择（那条通路今天还没有）。
        // 传了等于替用户做决定 —— 而代价是永久丢掉原始字节。
      });

      const after = get();

      // ⚠️ 保存期间用户可能换了一份文档。那时这份报告说的是**别人**的字节数
      // 与修改时间 —— 套到新文档上，新文档的第一次保存就会被闸门拦下，
      // 而且拦得毫无道理。所以这里按**路径**认人。
      if (after.document === null || after.document.path !== path) {
        set({ saving: false });
        return;
      }

      set({
        saving: false,
        savedText: sent,
        document: applySaveReport(after.document, report, sent),
      });
    } catch (reason) {
      // 失败时**不动** `savedText`：正文照旧是脏的，状态栏照旧写着"未保存"。
      // 把失败也当成"存过了"是这里最坏的一种写法 —— 用户会关掉窗口。
      //
      // ⚠️ 这里不区分"需要用户确认"（`non_utf8` / `lossy_decode`）与真故障：
      // 两类都不该被静默吞掉，而按码查文案是 `Banners` 的活
      //（`app/save.ts` 的 `saveFailureMessage`）。今天那条通路还差一个
      // "确认编码后重试"的对话框 —— 见 `docs/04` §2.3。
      set({ saving: false, error: toError(reason) });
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
    set({ pendingSelection: selection });
  },

  settleSelection(miss) {
    set({ pendingSelection: null, revealMiss: miss });
  },

  openFind() {
    // 只开栏：查询词与当前处都留着（见接口上那条注）。序号每次都要 +1 ——
    // 它是"栏已经开着时再按一次"唯一能看见的信号。
    set({ findOpen: true, findFocusRequest: get().findFocusRequest + 1 });
  },

  closeFind() {
    // 顺手丢掉还没被消费的跳转目标：用户已经把它关掉了，而正文那边可能
    // 还没跑到消费它的那一帧（关闭与打字可能落在同一批里）。
    set({ findOpen: false, pendingFindTarget: null });
  },

  setFindQuery(query) {
    const results = findResultsOf(query, get().rendered?.blockTexts ?? null);

    set({
      findQuery: query,
      // 每次改查询都回到**第一处**（浏览器也是这个行为：一边打字一边跳到第一处）。
      findIndex: 0,
      pendingFindTarget: results.hits[0] ?? null,
    });
  },

  stepFind(delta) {
    const state = get();
    const results = findResultsOf(state.findQuery, state.rendered?.blockTexts ?? null);
    const next = moveSelection(state.findIndex, delta, results.hits.length);

    set({ findIndex: next, pendingFindTarget: results.hits[next] ?? null });
  },

  selectFind(index) {
    const state = get();
    const results = findResultsOf(state.findQuery, state.rendered?.blockTexts ?? null);
    const next = clampSelection(index, results.hits.length);

    set({ findIndex: next, pendingFindTarget: results.hits[next] ?? null });
  },

  consumeFindTarget() {
    set({ pendingFindTarget: null });
  },

  dismissError() {
    set({ error: null });
  },

  dismissNotice() {
    set({ notice: null });
  },
}));
