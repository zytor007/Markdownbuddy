/**
 * 应用外壳。
 *
 * 这里只做"接线"和"平台入口"两类事，具体展示全部下放到 `reading/` 与 `shell/`。
 *
 * ## 三条平台入口，缺一条就会在某个平台上表现成"打开了空应用"
 *
 * | 来源 | 平台 | 接法 |
 * |---|---|---|
 * | 命令行参数 | Windows / Linux 双击 .md | Rust 侧 `initial_document`，`bootstrap` 里调 |
 * | `document:open-request` 事件 | macOS / iOS 双击 .md | 这里 `listen` |
 * | 拖拽 | 三平台 | 这里 `onDragDropEvent` |
 *
 * 另外两条入口（对话框、最近文件）在界面里，与平台无关。
 */

import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { useEffect, useState } from 'react';

import { isTauri } from '../ipc/index.ts';
import { currentPlatform, matchShortcut } from './accelerator.ts';
import { useAppStore } from './store.ts';
import { EditorPane } from '../editor/EditorPane.tsx';
import { isEditorMode, nextViewMode, previousViewMode } from '../editor/modes.ts';
import { DocumentBody } from '../reading/DocumentBody.tsx';
import { Banners } from '../shell/Banners.tsx';
import { EmptyState } from '../shell/EmptyState.tsx';
import { Outline } from '../shell/Outline.tsx';
import { ReadingProgress } from '../shell/ReadingProgress.tsx';
import { Settings } from '../shell/Settings.tsx';
import { StatusBar } from '../shell/StatusBar.tsx';
import { Toolbar } from '../shell/Toolbar.tsx';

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
  const [settingsOpen, setSettingsOpen] = useState(false);

  const status = useAppStore((state) => state.status);
  const document = useAppStore((state) => state.document);
  const rendered = useAppStore((state) => state.rendered);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const progress = useAppStore((state) => state.progress);
  const activeHeading = useAppStore((state) => state.activeHeading);
  const pendingScrollRestore = useAppStore((state) => state.pendingScrollRestore);
  const pendingSelection = useAppStore((state) => state.pendingSelection);
  const mode = useAppStore((state) => state.preferences.mode);

  const bootstrap = useAppStore((state) => state.bootstrap);
  const openPath = useAppStore((state) => state.openPath);
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const adjustFontScale = useAppStore((state) => state.adjustFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const setMode = useAppStore((state) => state.setMode);
  const setDocumentText = useAppStore((state) => state.setDocumentText);
  const saveDocument = useAppStore((state) => state.saveDocument);
  const focusEditor = useAppStore((state) => state.focusEditor);
  const consumeScrollRestore = useAppStore((state) => state.consumeScrollRestore);
  const selectCell = useAppStore((state) => state.selectCell);
  const consumeSelection = useAppStore((state) => state.consumeSelection);
  const setProgress = useAppStore((state) => state.setProgress);
  const setActiveHeading = useAppStore((state) => state.setActiveHeading);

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
      const [first] = event.payload;
      if (first) {
        void openPath(first);
      }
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
  }, [openPath]);

  // 拖拽打开。
  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let dispose: (() => void) | undefined;
    let cancelled = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'drop') {
          const [first] = event.payload.paths;
          if (first) {
            void openPath(first);
          }
        }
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
  }, [openPath]);

  // 快捷键。**平台差异只有一处**：`app/accelerator.ts`（`docs/02` §3.2 W10）。
  //
  // 这里刻意不判 ⌘ / Ctrl，也不自己比 `event.key` —— 只问"这一条事件命中了表里的哪一条"。
  // 于是**判定**与**工具提示上显示的键位**一定说的是同一件事（两者都从 `SHORTCUTS` 派生）。
  // 分开写的症状很具体：提示里写着 `⌘E`，而处理器在等 `Ctrl+E`，按下去没反应、没有报错。
  // `tools/check-mod-keys.mjs` 扫着"有人绕开这一层"这件事。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const shortcut = matchShortcut(event, currentPlatform());
      if (shortcut === null) {
        return;
      }

      switch (shortcut) {
        case 'openDocument':
          event.preventDefault();
          void openViaDialog();
          break;
        // 显式保存。**这是编辑态唯一一条落盘的路**（没有自动保存，
        // 理由见 `store.ts` 的 `saveDocument`）。
        //
        // 阅读态按下去也照样调 —— 那个 action 自己会判断"没有改动就什么都不做"。
        // 在组件里再判一次等于把同一条规则写两遍，而两份迟早只改一处。
        case 'saveDocument':
          event.preventDefault();
          void saveDocument();
          break;
        case 'zoomIn':
          event.preventDefault();
          adjustFontScale(1);
          break;
        case 'zoomOut':
          event.preventDefault();
          adjustFontScale(-1);
          break;
        case 'resetZoom':
          event.preventDefault();
          resetFontScale();
          break;
        case 'toggleOutline':
          event.preventDefault();
          toggleOutline();
          break;
        // 三态往前一档：阅读 → 编辑 → 源码 → 阅读。
        //
        // "下一档是哪一档"是**决策**，住在 `editor/modes.ts` 里（可裸 Node 断言）；
        // 这里只是接线。写在组件里的话，它唯一的验证方式是"真按一下看对不对"。
        case 'toggleEdit':
          event.preventDefault();
          setMode(nextViewMode(mode));
          break;
        // 三态往后一档：阅读 → 源码 → 编辑 → 阅读。
        //
        // 两条键都做成**循环**而不是两态互切，是为了让它们永远都有意义：
        // 两态互切的话源码态就没有键能出去（只能去点工具栏），而且从默认档
        // 出发正好是两条直达编辑器的路 —— `toggleEdit` 到编辑、`toggleSource` 到源码。
        case 'toggleSource':
          event.preventDefault();
          setMode(previousViewMode(mode));
          break;
        default:
          unwired(shortcut);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    mode,
    setMode,
    openViaDialog,
    saveDocument,
    adjustFontScale,
    resetFontScale,
    toggleOutline,
  ]);

  // Esc 关闭设置面板。
  useEffect(() => {
    if (!settingsOpen) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setSettingsOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsOpen]);

  const ready = status === 'ready' && document !== null && rendered !== null;

  return (
    /* `data-mode` 是**这一档唯一的 DOM 真源**（`preferences.ts` 的 `applyPreferences`
       刻意不把它贴到 `<html>` 上，理由见那里的注释）。今天它只被一条 CSS 规则用着：
       编辑态藏掉大纲侧栏 —— 那里的锚点在编辑态根本不存在，点了不会有任何反应
       （见 `Toolbar.tsx` 头注）。 */
    <div className="app" data-outline={outlineOpen ? 'open' : 'closed'} data-mode={mode}>
      <Toolbar settingsOpen={settingsOpen} onToggleSettings={() => setSettingsOpen((open) => !open)} />

      <Settings open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <Banners />

      <div className="app-body">
        {ready && outlineOpen ? (
          <Outline headings={rendered.headings} activeId={activeHeading} />
        ) : null}

        <main className="app-main" data-loading={status === 'loading' ? 'true' : undefined}>
          {/* 阅读进度只在阅读态有意义：`progress` 是正文面板的滚动回调写的，
              编辑态没人更新它 —— 留在那儿就是一根冻住的进度条。 */}
          {ready && mode === 'read' ? <ReadingProgress ratio={progress} /> : null}

          {ready ? (
            isEditorMode(mode) ? (
              /* 编辑 / 源码两档共用**同一个** `EditorPane`：切档走
                 `Compartment` 重配，不重建 view —— 重建会丢掉撤销历史、
                 滚动位置与输入法组合态（见 `EditorPane.tsx` 头注第 3 条）。
                 所以这里**不能**给它加 `key={mode}`。 */
              /* `autoFocus` 只来自 `store.focusEditor`，而它只被 `setMode`
                 写 —— 也就是**用户主动切档**。⚠️ 别在这里写死 `true`：
                 启动时会话说"上次在编辑态"那一路也走这个挂载点，写死就会
                 让一个刚打开的应用去抢键盘焦点（`store.ts` 那条注释）。 */
              <EditorPane
                text={document.text}
                mode={mode}
                onChange={setDocumentText}
                autoFocus={focusEditor}
                revealTo={pendingSelection}
                onRevealConsumed={consumeSelection}
              />
            ) : (
              <DocumentBody
                nodes={rendered.nodes}
                headings={rendered.headings}
                tableStarts={rendered.tableStarts}
                restoreTo={pendingScrollRestore}
                onRestoreConsumed={consumeScrollRestore}
                onProgress={setProgress}
                onActive={setActiveHeading}
                onCellSelect={selectCell}
              />
            )
          ) : (
            <EmptyState />
          )}
        </main>
      </div>

      <StatusBar />
    </div>
  );
}
