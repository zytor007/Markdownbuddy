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
import { useAppStore } from './store.ts';
import { DocumentBody } from '../reading/DocumentBody.tsx';
import { Banners } from '../shell/Banners.tsx';
import { EmptyState } from '../shell/EmptyState.tsx';
import { Outline } from '../shell/Outline.tsx';
import { ReadingProgress } from '../shell/ReadingProgress.tsx';
import { Settings } from '../shell/Settings.tsx';
import { StatusBar } from '../shell/StatusBar.tsx';
import { Toolbar } from '../shell/Toolbar.tsx';

/** 是不是平台惯用的"命令键"（macOS 是 ⌘，其它平台是 Ctrl）。 */
function isModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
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

  const bootstrap = useAppStore((state) => state.bootstrap);
  const openPath = useAppStore((state) => state.openPath);
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const adjustFontScale = useAppStore((state) => state.adjustFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const consumeScrollRestore = useAppStore((state) => state.consumeScrollRestore);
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

  // 快捷键。用 `Mod` 而不是分别判 ⌘ 与 Ctrl —— 平台差异集中在这一个判断里。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isModifier(event)) {
        return;
      }

      switch (event.key) {
        case 'o':
          event.preventDefault();
          void openViaDialog();
          break;
        case '=':
        case '+':
          event.preventDefault();
          adjustFontScale(1);
          break;
        case '-':
          event.preventDefault();
          adjustFontScale(-1);
          break;
        case '0':
          event.preventDefault();
          resetFontScale();
          break;
        case 'b':
          event.preventDefault();
          toggleOutline();
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openViaDialog, adjustFontScale, resetFontScale, toggleOutline]);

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
    <div className="app" data-outline={outlineOpen ? 'open' : 'closed'}>
      <Toolbar settingsOpen={settingsOpen} onToggleSettings={() => setSettingsOpen((open) => !open)} />

      <Settings open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      <Banners />

      <div className="app-body">
        {ready && outlineOpen ? (
          <Outline headings={rendered.headings} activeId={activeHeading} />
        ) : null}

        <main className="app-main" data-loading={status === 'loading' ? 'true' : undefined}>
          {ready ? <ReadingProgress ratio={progress} /> : null}

          {ready ? (
            <DocumentBody
              nodes={rendered.nodes}
              headings={rendered.headings}
              restoreTo={pendingScrollRestore}
              onRestoreConsumed={consumeScrollRestore}
              onProgress={setProgress}
              onActive={setActiveHeading}
            />
          ) : (
            <EmptyState />
          )}
        </main>
      </div>

      <StatusBar />
    </div>
  );
}
