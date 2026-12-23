/**
 * 应用外壳。
 *
 * 这里只做"接线"和"平台入口"两类事，具体展示全部下放到 `reading/` 与 `shell/`。
 *
 * ## 三条平台入口，缺一条就会在某个平台上表现成"打开了空应用"
 *
 * | 来源 | 平台 | 接法 |
 * |---|---|---|
 * | 命令行参数 | Windows / Linux 双击 .md | Rust 侧 `initial_document_path`，`bootstrap` 里调 |
 * | `document:open-request` 事件 | macOS / iOS 双击 .md | 这里 `listen` |
 * | 拖拽 | 三平台 | 这里 `onDragDropEvent` |
 *
 * 另外两条入口（对话框、最近文件）在界面里，与平台无关。
 *
 * ## 文件监听（T9e）
 *
 * Rust 侧只在"哪个路径被碰过"这件事上发一条事件；判定与界面动作全在 store 与
 * `shell/external.ts` 里。这里只做**接线**：
 *
 * ```text
 * document:changed ──▶ refreshExternal(path) ──▶ 读盘 → classifyChange → promptFor
 * ```
 *
 * ⚠️ 事件载荷是**一批路径**（去抖窗口内可能攒了好几个），所以这里遍历着调。
 * 路径的合法性（是不是我们开着的文件）由 `refreshExternal` 自己判 —— 写在
 * 这里的话，那条规则就有两处，而漏掉任何一处都会在"刚关掉的标签"上弹横幅。
 */

import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { MESSAGE_KEYS, renderInto, type RenderNode } from '@markdownbuddy/md-render';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { assetUrl, isTauri, onDocumentChanged, toError } from '../ipc/index.ts';
import { currentPlatform, matchShortcut, type ShortcutName } from './accelerator.ts';
import { isDirty } from './save.ts';
import { saveCurrentAs, useAppStore } from './store.ts';
import { useT } from '../locales/useT.ts';
import {
  isEditorMode,
  mountedEditorMode,
  nextViewMode,
  previousViewMode,
} from '../editor/modes.ts';
import { containDialogFocus } from '../shell/dialogFocus.ts';
import { DraftRecovery } from '../shell/DraftRecovery.tsx';
import { CloseDocumentDialog } from '../shell/CloseDocumentDialog.tsx';
import { AppCloseDialog } from '../shell/AppCloseDialog.tsx';
import { Banners } from '../shell/Banners.tsx';
import { CommandPalette } from '../shell/CommandPalette.tsx';
import { shortcutWhilePaletteOpen } from '../shell/commands.ts';
import { DiffView } from '../shell/DiffView.tsx';
import { EmptyState } from '../shell/EmptyState.tsx';
import { FindBar } from '../shell/FindBar.tsx';
import { Outline } from '../shell/Outline.tsx';
import { ReadingProgress } from '../shell/ReadingProgress.tsx';
import { UpdateBanner } from '../shell/UpdaterControl.tsx';
import { Settings } from '../shell/Settings.tsx';
import { StatusBar } from '../shell/StatusBar.tsx';
import { TabStrip } from '../shell/TabStrip.tsx';
import { tabNumberOf } from '../shell/tabs.ts';
import { Toolbar } from '../shell/Toolbar.tsx';
import { ExportDialog } from '../shell/ExportDialog.tsx';

function ReadingStart({ nodes }: { nodes: readonly RenderNode[] }) {
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (article.current) renderInto(article.current, nodes);
  }, [nodes]);
  return (
    <div className="app-doc-scroll app-reading-start" inert>
      <article className="app-prose" ref={article} />
    </div>
  );
}

const loadDocumentPanes = () => import('../reading/DocumentBody.tsx');
const loadEditor = () => import('../editor/EditorPane.tsx');

/**
 * 穷尽检查：`SHORTCUTS` 里加了新键而这里没接上时，**`pnpm check` 会在这里报错**。
 *
 * 这是刻意留的一道编译期闸门。快捷键最坏的失效形态不是"按下去没反应"，
 * 而是"表里加了一条、界面上也照着它显示了键位，但处理器里没有这个分支" ——
 * 那时 `tools/check-mod-keys.mjs` 全绿（没人绕开抽象层）、表级用例也全绿
 * （那条绑定自己命得中自己），只有用户按下去发现没反应。
 *
 * 参数类型写成 `never` 就是那道闸门：所有分支都接上之后，`default` 里剩下的
 * 类型才收成 `never`；漏一个就是一个具体的字符串字面量类型，`tsc` 当场红。
 */
function unwired(shortcut: never): never {
  throw new Error(`快捷键 ${String(shortcut)} 在 SHORTCUTS 里，但 App.tsx 没有接线`);
}

export function App() {
  useEffect(() => {
    window.addEventListener('keydown', containDialogFocus, true);
    return () => window.removeEventListener('keydown', containDialogFocus, true);
  }, []);
  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState<boolean | 'updates'>(false);
  const [dragging, setDragging] = useState(false);
  const [editorFindRequest, setEditorFindRequest] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);

  const status = useAppStore((state) => state.status);
  const readingStart = useAppStore((state) => state.readingStart);
  const [panes, setPanes] = useState<Awaited<ReturnType<typeof loadDocumentPanes>> | null>(null);
  const [stagedOpening, setStagedOpening] = useState<readonly RenderNode[] | null>(null);
  // Parsing and importing the panes race. Keep the displayed prefix until both finish.
  useLayoutEffect(() => {
    if (status === 'loading') setStagedOpening(readingStart);
    else if (panes || status !== 'ready') setStagedOpening(null);
  }, [panes, readingStart, status]);
  const [editor, setEditor] = useState<Awaited<ReturnType<typeof loadEditor>> | null>(null);
  const EditorPane = editor?.EditorPane;
  const DocumentBody = panes?.DocumentBody;
  useEffect(() => {
    if (panes || (status !== 'loading' && status !== 'ready')) return;

    let current = true;
    // The native read and module imports can start together. The welcome screen only restores the session.
    void loadDocumentPanes().then(
      (loaded) => {
        if (current) setPanes(loaded);
      },
      (reason: unknown) => {
        // A file open can still fail in its own right. Report a missing UI module once the file is ready.
        if (current && status === 'ready' && useAppStore.getState().status === 'ready') {
          useAppStore.setState({ status: 'error', error: toError(reason) });
        }
      },
    );
    return () => { current = false; };
  }, [status, panes]);

  const document = useAppStore((state) => state.document);
  const rendered = useAppStore((state) => state.rendered);
  const insertChart = useAppStore((state) => state.insertChart);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const progress = useAppStore((state) => state.progress);
  const activeHeading = useAppStore((state) => state.activeHeading);
  const pendingScrollRestore = useAppStore((state) => state.pendingScrollRestore);
  const pendingSelection = useAppStore((state) => state.pendingSelection);
  const pendingFindTarget = useAppStore((state) => state.pendingFindTarget);
  const findSpot = useAppStore((state) => state.findSpot);
  const mode = useAppStore((state) => state.preferences.mode);
  useEffect(() => {
    if (editor || !isEditorMode(mode) || status !== 'ready' || !document) return;
    let current = true;
    void loadEditor().then(module => { if (current) setEditor(module); }, reason => {
      if (!current) return;
      useAppStore.getState().setMode('read');
      useAppStore.setState({ error: toError(reason) });
    });
    return () => { current = false; };
  }, [mode, status, editor, document?.path]);

  const language = useAppStore((state) => state.preferences.language);
  const diffOpen = useAppStore((state) => (
    state.external?.diffOpen === true &&
    state.document !== null &&
    state.document.path === state.external.path
  ));
  // 切语言时正文必须**重挂**（它是下面那个 `key`）。
  // 理由见 `store.ts` 的 `languageEpoch`：装具上的字是 mounter 建节点那一刻
  // 翻好的，不重挂就停在旧语言上。
  const languageEpoch = useAppStore((state) => state.languageEpoch);

  const bootstrap = useAppStore((state) => state.bootstrap);
  const openPaths = useAppStore((state) => state.openPaths);
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const openInNewTab = useAppStore((state) => state.openInNewTab);
  const activateTabNumber = useAppStore((state) => state.activateTabNumber);
  const closeActiveTab = useAppStore((state) => state.closeActiveTab);
  const adjustFontScale = useAppStore((state) => state.adjustFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const openFind = useAppStore((state) => state.openFind);
  const requestAnnotation = useAppStore((state) => state.requestAnnotation);
  const settleAnnotation = useAppStore((state) => state.settleAnnotation);
  const annotateRequest = useAppStore((state) => state.annotateRequest);
  const setMode = useAppStore((state) => state.setMode);
  const setDocumentText = useAppStore((state) => state.setDocumentText);
  const saveDocument = useAppStore((state) => state.saveDocument);
  const editorFocusRequest = useAppStore((state) => state.editorFocusRequest);
  const dirty = useAppStore((state) => isDirty(state.document, state.savedText));
  const focusEditor = useAppStore((state) => state.focusEditor);
  const consumeScrollRestore = useAppStore((state) => state.consumeScrollRestore);
  const selectCell = useAppStore((state) => state.selectCell);
  const settleSelection = useAppStore((state) => state.settleSelection);
  const consumeFindTarget = useAppStore((state) => state.consumeFindTarget);
  const memory = useAppStore(state => state.memory);
  const setProgress = useAppStore((state) => state.setProgress);
  const setActiveHeading = useAppStore((state) => state.setActiveHeading);
  const refreshExternal = useAppStore((state) => state.refreshExternal);

  // 启动：读会话 → 决定打开哪一份文件（命令行 / 上次的）。
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // macOS / iOS：系统要求打开某个文件时发这条事件。
  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let dispose: (() => void) | undefined;
    let cancelled = false;

    void listen<string[]>('document:open-request', (event) => {
      void openPaths(event.payload);
    }).then((unlisten) => {
      // 组件可能在监听器注册完成前就卸载了，此时要立刻退订，
      // 否则会留下一个引用着旧 store 的监听器。
      if (cancelled) {
        unlisten();
      } else {
        dispose = unlisten;
      }
    });

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [openPaths]);

  // 别人改了我们打开着的文件（T9e）。
  //
  // ⚠️ 订阅**只建一次**（依赖里只有那个稳定的 store 动作）：`onDocumentChanged`
  // 每次调用都会往 Tauri 的事件系统里注册一条监听，而 React 在开发模式下会把
  // effect 跑两遍 —— 依赖写错的话会叠出两条，同一份变化报两次、横幅闪两下。
  //
  // 它内部已经处理了"订阅还没建立就退订"（见 `ipc/index.ts`），所以这里的
  // cleanup 只要调那个退订函数就够了。
  useEffect(
    () =>
      onDocumentChanged((paths) => {
        for (const path of paths) {
          // 一次一条，不并发：`refreshExternal` 自己会按**此刻**的状态判定，
          // 而并发读回来的两份快照谁先落地是不确定的 —— 那会让"最后弹出来的
          // 那条横幅"变成随机的。
          void refreshExternal(path);
        }
      }),
    [refreshExternal],
  );

  // 拖拽打开。
  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let dispose: (() => void) | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'over') return;
        setDragging(event.payload.type === 'enter');
        if (event.payload.type === 'drop') void openPaths(event.payload.paths);
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          dispose = unlisten;
        }
      });

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [openPaths]);

  /**
   * 执行一条命令 —— **键盘与命令面板共用的唯一一条路**。
   *
   * ⚠️ 抽成函数不是为了好看：面板里点一下"保存"与按 `Mod+S` 必须走同一段代码。
   * 各写一份的症状是"面板里能存、快捷键存不了"（或者反过来），而两边都不报错
   * （`shell/commands.ts` 头注把这件事写成了一张表）。
   */
  const runCommand = useCallback(
    (command: ShortcutName): void => {
      switch (command) {
        case 'openDocument':
          // ⚠️ `Mod+O` 是**替换当前标签**（`openViaDialog` → `openInCurrentTab`），
          // 不是新开一个。理由是肌肉记忆：`Mod+O` 在各编辑器里都是"换一份文档看"，
          // 而"再多开一个"是 `Mod+T`（下面那条）。两条并存是刻意的 ——
          // 只留一条的话，两种意图里总有一种要绕路。
          void openViaDialog();
          break;
        // 在新标签里打开（`Mod+T`）。**弹文件对话框**而不是造一个空白标签：
        // 本批的标签必然对应一个真实文件（`shell/tabs.ts` 头注讲了为什么）。
        case 'createDocument':
          void useAppStore.getState().createDocument();
          break;
        case 'newTab':
          void openInNewTab();
          break;
        // 关掉当前标签（`Mod+W`）。有未保存改动时它自己会拒绝并给一句提示 ——
        // 判据在 store 里，不在组件里（否则两处各写一遍）。
        case 'closeTab':
          closeActiveTab();
          break;
        // 显式保存。**这是编辑态唯一一条落盘的路**（没有自动保存，
        // 理由见 `store.ts` 的 `saveDocument`）。
        //
        // 阅读态按下去也照样调 —— 那个 action 自己会判断"没有改动就什么都不做"。
        // 在组件里再判一次等于把同一条规则写两遍，而两份迟早只改一处。
        case 'saveAs':
          void saveCurrentAs();
          break;
        case 'saveDocument':
          void saveDocument();
          break;
        case 'zoomIn':
          adjustFontScale(1);
          break;
        case 'zoomOut':
          adjustFontScale(-1);
          break;
        case 'resetZoom':
          resetFontScale();
          break;
        case 'toggleOutline':
          if (mode === 'read' && useAppStore.getState().document) toggleOutline();
          break;
        // 三态往前一档：阅读 → 编辑 → 源码 → 阅读。
        //
        // "下一档是哪一档"是**决策**，住在 `editor/modes.ts` 里（可裸 Node 断言）；
        // 这里只是接线。写在组件里的话，它唯一的验证方式是"真按一下看对不对"。
        case 'toggleEdit':
          setMode(nextViewMode(mode));
          break;
        // 三态往后一档：阅读 → 源码 → 编辑 → 阅读。
        //
        // 两条键都做成**循环**而不是两态互切，是为了让它们永远都有意义：
        // 两态互切的话源码态就没有键能出去（只能去点工具栏），而且从默认档
        // 出发正好是两条直达编辑器的路 —— `toggleEdit` 到编辑、`toggleSource` 到源码。
        case 'toggleSource':
          setMode(previousViewMode(mode));
          break;
        // 命令面板。**键盘与工具栏按钮共用这一个处理函数**：按钮在面板开着时
        // 被遮罩盖住、根本点不到，所以它那边永远是"从关到开"；
        // 而键盘按第二次该是"关掉它"，于是这里写成开关。
        case 'openPalette':
          setPaletteOpen((open) => !open);
          break;
        // 文档内查找。**每次调用都会把焦点交给查找框**（`openFind` 里那个
        // 序号），所以栏已经开着时再按一次是"我要打字"，不是"关掉它" ——
        // 关掉它走 `Esc` 或栏上那个 ×。
        case 'findInDocument':
          if (!useAppStore.getState().document) break;
          if (mode === 'read') openFind();
          else setEditorFindRequest((n) => n + 1);
          break;
        // 行内批注（`Mod+Shift+R`，T11e 的接线批）。**只排一个请求** ——
        // 选区、语法树、落点判据全都只有编辑器那一侧拿得到，所以这里不判任何事。
        // 连"当前是不是阅读态"都不在这里判：那种写法会让阅读态按下去
        // **一点反应都没有**，而正确做法是让编辑器如实回一条 `read-mode`
        // 的结论、由状态栏说一句（见 `store.requestAnnotation` 那条注）。
        case 'insertAnnotation':
          requestAnnotation();
          break;
        // 跳到第 1…9 个标签。**九个 `case` 共用一段函数体**（而不是九份一样的
        // `activateTabNumber(1)` … `activateTabNumber(9)`）：那九个数与键位名字的
        // 对应住在 `shell/tabs.ts` 的 `tabNumberOf` 里，有用例钉着
        //（"`activateTab3` 换回 3"、"名字里的数与实际跳的那一格一致"）。
        // 抄在这里的话就是**第二份口径**，而错一位的症状是"按 `Mod+3` 跳到第四个标签"
        // —— 不报错，而且看起来像"标签顺序乱了"，会去查别处。
        //
        // ⚠️ 九行 `case` 标签**必须全列出来**（不能写成 `default` 里判前缀）：
        // `unwired(never)` 那道闸门就是靠"每个分支都显式接上"才收成 `never` 的。
        case 'activateTab1':
        case 'activateTab2':
        case 'activateTab3':
        case 'activateTab4':
        case 'activateTab5':
        case 'activateTab6':
        case 'activateTab7':
        case 'activateTab8':
        case 'activateTab9':
          void activateTabNumber(tabNumberOf(command));
          break;
        default:
          unwired(command);
      }
    },
    [
      mode,
      setMode,
      openViaDialog,
      openInNewTab,
      closeActiveTab,
      activateTabNumber,
      saveDocument,
      adjustFontScale,
      resetFontScale,
      toggleOutline,
      openFind,
      requestAnnotation,
    ],
  );

  // 快捷键。**平台差异只有一处**：`app/accelerator.ts`（`docs/02` §3.2 W10）。
  //
  // 这里刻意不判 ⌘ / Ctrl，也不自己比 `event.key` —— 只问"这一条事件命中了表里的哪一条"。
  // 于是**判定**与**工具提示上显示的键位**一定说的是同一件事（两者都从 `SHORTCUTS` 派生）。
  // 分开写的症状很具体：提示里写着 `⌘E`，而处理器在等 `Ctrl+E`，按下去没反应、没有报错。
  // `tools/check-mod-keys.mjs` 扫着"有人绕开这一层"这件事。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229) return;
      const shortcut = matchShortcut(event, currentPlatform());
      if (shortcut === null) {
        return;
      }

      // 原生模态对话框会让背景失活，但 window 监听器仍会收到面板内的按键。
      // 设置、导出或差异视图打开时不把它们派发成保存、切档等应用快捷键。
      if (settingsOpen || exportOpen || diffOpen || useAppStore.getState().closeRequest || window.document.querySelector('dialog[open]')) {
        return;
      }

      // ⚠️ 面板开着时全局快捷键**让路**。这个处理器认的是"命令键 + 字母"、
      // **不认焦点在哪** —— 不拦的话，用户在搜索框里按 `Mod+S` 会真的把文档存盘、
      // 按 `Mod+O` 会弹出文件对话框。例外只有面板自己那一条（用来关掉它）；
      // 规则住在 `shell/commands.ts`，有用例拿整张 `SHORTCUTS` 遍历着验。
      if (paletteOpen && !shortcutWhilePaletteOpen(shortcut)) {
        return;
      }

      // CodeMirror 的编辑器 / 搜索面板在目标阶段先处理键盘事件，并会在
      // `searchKeymap` 命中时标记 `defaultPrevented`。让它留在本地，避免编辑态
      // 的 `Mod+F` 又冒泡到阅读态 `FindBar` 的 store 状态。
      if (event.defaultPrevented) {
        return;
      }

      // `preventDefault` 提到分支外面：表里每一条都要挡浏览器的默认行为，
      // 而写在八个分支里只会漏掉第九条。
      event.preventDefault();
      runCommand(shortcut);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [diffOpen, exportOpen, paletteOpen, runCommand, settingsOpen]);

  const waitingForPanes = status === 'ready' && (!panes || (isEditorMode(mode) && !editor));
  const ready = status === 'ready' && !waitingForPanes && document !== null && rendered !== null;
  const loading = status === 'starting' || status === 'loading' || waitingForPanes;
  const opening = mode !== 'read' ? null
    : status === 'loading' ? readingStart : waitingForPanes ? stagedOpening : null;

  return (
    /* `data-mode` 是**这一档唯一的 DOM 真源**（`preferences.ts` 的 `applyPreferences`
       刻意不把它贴到 `<html>` 上，理由见那里的注释）。今天它只被一条 CSS 规则用着：
       编辑态藏掉大纲侧栏 —— 那里的锚点在编辑态根本不存在，点了不会有任何反应
       （见 `Toolbar.tsx` 头注）。 */
    <div className="app" data-outline={outlineOpen ? 'open' : 'closed'} data-mode={mode} data-dragging={dragging || undefined}>
      <Toolbar
        settingsOpen={!!settingsOpen}
        onToggleSettings={() => setSettingsOpen((open) => !open)}
        onExport={() => setExportOpen(true)}
        onFind={() => runCommand('findInDocument')}
        onOpenPalette={() => setPaletteOpen((open) => !open)}
      />

      {/* 标签栏（T9d 第三批）。⚠️ 它自己判断"该不该出现"（`tabStripVisible`：
          两个及以上），所以这里**不写条件** —— 写在组件里是一条没有机器判据的
          规则（本仓没有 `.test.tsx`），而住在 `shell/tabs.ts` 里就有用例。

          放在工具栏**下面**而不是里面：工具栏那一行已经排了六组东西，
          而标签栏的宽度随文件数增长（12 个标签会横向溢出），塞进同一行会
          把字号控件挤出去。 */}
      <TabStrip />
      <UpdateBanner onReview={() => setSettingsOpen('updates')} />

      {settingsOpen ? (
        <Settings open={true} focusUpdates={settingsOpen === 'updates'} onClose={() => setSettingsOpen(false)} />
      ) : null}
      {exportOpen && document !== null ? (
        <ExportDialog open={true} document={document} dirty={dirty} onClose={() => setExportOpen(false)} />
      ) : null}

      {/* 命令面板。放在 `Banners` **之前**：它的遮罩是 `position: fixed`、
          层级比横幅高，所以顺序只影响读代码时的先后，不影响画面。
          `onRun` 走的是键盘那**同一条** `runCommand` —— 见上面那条注释。 */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onRun={(command) => {
          // 先关面板再执行：命令可能是"切到编辑态"（会去抢焦点），
          // 而面板留着的话它的输入框还握着焦点。
          setPaletteOpen(false);
          runCommand(command);
        }}
      />

      <CloseDocumentDialog />
      <AppCloseDialog />
      <DraftRecovery />
      <Banners />

      {/* 差异视图（T9e）。⚠️ 它自己判断"该不该出现"（`external.diffOpen` 且
          路径对得上），所以这里**不写条件** —— 写在组件里是一条没有机器判据的
          规则（本仓没有 `.test.tsx`），而住在 store 的 `toggleDiff` 里就有用例。

          放在 `Banners` **之后**：它是浮层（`position: fixed`），顺序只影响
          读代码时的先后，不影响画面。 */}
      {diffOpen ? <DiffView /> : null}

      <div className="app-body">
        {opening && outlineOpen ? <aside className="app-outline" aria-hidden="true" /> : null}
        {ready && outlineOpen && mode === 'read' ? (
          <Outline key={document.path} headings={rendered.headings} activeId={activeHeading} />
        ) : null}

        <main className="app-main" data-loading={loading ? 'true' : undefined} aria-busy={loading}>
          {/* 阅读进度只在阅读态有意义：`progress` 是正文面板的滚动回调写的，
              编辑态没人更新它 —— 留在那儿就是一根冻住的进度条。 */}
          {ready && mode === 'read' ? <ReadingProgress ratio={progress} /> : null}

          {/* 查找栏只在阅读态挂载（T9d 第二批）。本栏跳的是"第几块"，而编辑态
              没有正文容器、也没有块这个概念；编辑 / 源码态由同一个 EditorPane
              里的 `@codemirror/search` 面板接管 `Mod+F`。 */}
          {ready && mode === 'read' ? <FindBar /> : null}

          {ready && DocumentBody ? (
            <>
              {/* 编辑 / 源码两档共用**同一个** `EditorPane`：切档走
                 `Compartment` 重配，不重建 view —— 重建会丢掉撤销历史、
                 滚动位置与输入法组合态（见 `EditorPane.tsx` 头注第 3 条）。
                 所以这里**不能**给它加 `key={mode}`。

                 首次编辑时创建实例。回到阅读态后只隐藏容器；`mountedEditorMode` 会让
                 隐藏时使用源码档，避免实时预览在不可见 DOM 上运行。 */}
              {/* `autoFocus` 只来自 `store.focusEditor`，而它只被 `setMode`
                 写 —— 也就是**用户主动切档**。⚠️ 别在这里写死 `true`：
                 启动时会话说"上次在编辑态"那一路也走这个挂载点，写死就会
                 让一个刚打开的应用去抢键盘焦点（`store.ts` 那条注释）。 */}
              {EditorPane && <EditorPane
                key={document.path}
                memory={memory}
                findRequest={editorFindRequest}
                text={document.text}
                mode={mountedEditorMode(mode)}
                language={language}
                visible={isEditorMode(mode)}
                onChange={setDocumentText}
                autoFocus={focusEditor}
                focusRequest={editorFocusRequest}
                revealTo={pendingSelection}
                onRevealSettled={settleSelection}
                // 行内批注（T11e 的接线批）。⚠️ 占位内容**按当前语言查表**：
                // 那串字会被写进用户的文档，一份英文文档里留一个中文词比
                // 留一个英文词更像出错。这里查一次、传下去 —— `EditorPane`
                // 自己不碰 `t`（它一个 store 字段都不读，见那个文件头注）。
                annotateRequest={annotateRequest}
                annotationPlaceholder={t(MESSAGE_KEYS.annotationPlaceholder)}
                onAnnotationSettled={settleAnnotation}
                // ⚠️ 与 `store.ts` 的 `renderOf` 是**同一条口径**（`assetUrl(src, 目录)`）：
                // 阅读态与编辑态的图必须解析成同一个地址，否则"同一张图在两种模式下
                // 一张显示、一张是破图"——而两处各写一份的话，这种分叉不会有任何报错。
                // 这里给的是 `document.directory`（当前文档的目录），不是工作目录。
                resolveImage={(src) => assetUrl(src, document.directory)}
              />}
              {mode === 'read' ? (
                <DocumentBody
                  // ⚠️ 这个 `key` 只有一个作用：切语言时把整棵正文重建一次。
                  // 它不是 `rendered` 的引用 —— 那样每次编辑重解析都会重挂，
                  // 滚动位置与选区都会丢。理由见 `store.ts` 的 `languageEpoch`。
                  key={document.path + languageEpoch}
                  memory={memory}
                  nodes={rendered.nodes}
                  headings={rendered.headings}
                  blockRanges={rendered.ranges}
                  onInsertChart={insertChart}
                  blockTexts={rendered.blockTexts}
                  restoreTo={pendingScrollRestore}
                  onRestoreConsumed={consumeScrollRestore}
                  onProgress={setProgress}
                  onActive={setActiveHeading}
                  onCellSelect={selectCell}
                  findTarget={pendingFindTarget}
                  findSpot={findSpot}
                  onFindConsumed={consumeFindTarget}
                  // 重解析之后把视口摆回"同一块"（T14 第十批）。传的是**裸数组**
                  // 而不是整个复用决策：组件只需要"新块号 → 旧块号"这一列，
                  // 它不该知道决策有几种 `kind`（换文档那一列全 null ⇒ 锚点自动作废）。
                  sources={rendered.reuse.sources}
                />
              ) : null}
            </>
          ) : null}
          {opening ? <ReadingStart nodes={opening} /> : !ready ? <EmptyState waitingForPanes={waitingForPanes} /> : null}
        </main>
      </div>

      <StatusBar />
    </div>
  );
}
