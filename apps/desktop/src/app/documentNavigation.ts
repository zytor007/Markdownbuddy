import { noticeFor } from './notice.ts';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { openDocument, sessionRemember, toError } from '../ipc/index.ts';
import { hasTab, openTab, replaceTab, tabOf } from '../shell/tabs.ts';
import { staleTabs } from './externalChanges.ts';
import { openingBlocks, yieldForReadingStart } from './readingStart.ts';
import { renderOf } from './renderedDocument.ts';
import { flushRender } from './renderQueue.ts';
import { isDirty } from './save.ts';
import type { AppState } from './store.ts';
import { beginNavigation, createDocumentSessionId, isCurrentNavigation, leaveActiveTab, persistTabs, savingPaths, syncWatch, tabStash } from './tabSessions.ts';
import { flushViewSave } from './viewPersistence.ts';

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
export async function loadDocument(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  path: string,
  mode: 'append' | 'replace' | 'close',
  request = beginNavigation(),
): Promise<void> {
  flushViewSave(get);
  set({ status: 'loading', readingStart: null, error: null, notice: null, noticeMessage: null });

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

    const view = session.view;
    const restored = view.positions?.[snapshot.path] ??
      (view.lastPath === snapshot.path && (!get().document || get().document?.path === snapshot.path)
        ? view.scrollRatio : null);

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
    flushRender(get, set);
    flushViewSave(get);
    const state = get();
    // 读取新文件期间仍可输入。提交替换前再核对一次，保留刚写的草稿。
    if (mode !== 'append' && isDirty(state.document, state.savedText)) {
      set({
        status: 'ready',
        ...noticeFor(MESSAGE_KEYS.noticeUnsavedOpen, { name: state.document?.fileName ?? '' }),
      });
      if (state.document) persistTabs(state.tabs, state.document.path);
      return;
    }
    const leaving = mode === 'close'
      ? state.tabs.filter(tab => tab.path !== state.document?.path)
      : leaveActiveTab(state);
    const tab = tabOf(snapshot);
    const currentPath = state.document?.path ?? null;
    const tabs =
      mode === 'replace' && currentPath !== null && hasTab(leaving, currentPath)
        ? replaceTab(leaving, currentPath, tab)
        : openTab(leaving, tab);

    if (!isCurrentNavigation(request)) {
      return;
    }

    tabStash.delete(snapshot.path);
    set({
      status: 'ready',
      readingStart: null,
      tabs,
      document: snapshot,
      documentSessionId: createDocumentSessionId(),
      memory: {},
      findQuery: '',
      findOpen: false,
      finding: false,
      findIndex: 0,
      error: null,
      rendered,
      // 刚打开的正文就是"磁盘上的那一份" —— 它是脏判断的基准。
      savedText: snapshot.text,
      // 上一份文档的保存可能还在飞。它回来时会按**路径**认出自己不属于
      // 新文档，然后安静退出（见 `saveDocument`）；这里把标志放掉，
      // 免得新文档的状态栏一直写着"保存中…"。
      saving: savingPaths.has(snapshot.path),
      session,
      progress: restored ?? 0,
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
      // 新文件有独立的查找状态，旧查询只在切回原标签时恢复。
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
