import { sessionSetTabs, watchSet } from '../ipc/index.ts';
import type { DocumentSnapshot } from '../ipc/types.ts';
import { hasTab, withTabDirty, type TabRef } from '../shell/tabs.ts';
import { isDirty } from './save.ts';
import type { AppState } from './store.ts';
import type { DocumentSession } from './documentSession.ts';
import type { RenderedDocument } from './renderedDocument.ts';
import { externalReads, staleTabs } from './externalChanges.ts';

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
  readonly sessionId: number;
  readonly memory: DocumentSession;
  readonly find: Pick<AppState, 'findOpen' | 'findQuery' | 'findIndex' | 'findSpot'>;
  readonly snapshot: DocumentSnapshot;
  readonly rendered: RenderedDocument | null;
  readonly savedText: string;
  readonly progress: number;
}

function isLargeTree(tree: RenderedDocument) {
  return tree.text.length >= 512 * 1024 || tree.blockTexts.length > 10_000;
}

export const tabStash = new Map<string, TabStash>();
export const savingPaths = new Set<string>();

let documentSessionSequence = 0;

/** A path can be closed and reopened while its previous save is still in flight. */
export function createDocumentSessionId(): number {
  documentSessionSequence += 1;
  return documentSessionSequence;
}

/**
 * 当前文档导航请求的单调序号。
 *
 * 读盘与会话读取都跨越异步边界。用户在这两个边界之间切换标签时，旧请求
 * 仍可能回来；没有这个序号，它会把较新的正文、标签列表和滚动位置整个盖掉。
 */
export let navigationRequest = 0;

export function beginNavigation(): number {
  navigationRequest += 1;
  return navigationRequest;
}

export function isCurrentNavigation(request: number): boolean {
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
export function leaveActiveTab(state: AppState): readonly TabRef[] {
  const { document, rendered, savedText } = state;
  if (document === null || rendered === null || savedText === null || state.documentSessionId === null) {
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
  // Keep one warm large background tree for fast A ↔ B switching.
  // Source, history and positions stay in memory even for a cold tab.
  if (isLargeTree(rendered)) {
    for (const [path, entry] of tabStash) {
      if (entry.rendered && isLargeTree(entry.rendered)) {
        tabStash.set(path, { ...entry, rendered: null });
      }
    }
  }
  tabStash.set(document.path, {
    sessionId: state.documentSessionId,
    memory: state.memory,
    find: { findOpen: state.findOpen, findQuery: state.findQuery, findIndex: state.findIndex, findSpot: state.findOpen ? state.findSpot : null },
    snapshot: document,
    // Large previews can keep an obsolete source alive through sliced strings.
    // The editor and its two history branches live separately in memory.editor.
    rendered: rendered.text.length >= 4 * 1024 * 1024 ? null : rendered,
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
export function persistTabs(tabs: readonly TabRef[], active: string | null): void {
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
export function syncWatch(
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
