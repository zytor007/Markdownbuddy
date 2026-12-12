/**
 * 应用内更新入口。
 *
 * 更新插件把下载与 minisign 验签放在 Rust 侧：前端只负责触发检查、显示状态，
 * 以及在安装完成后请求重启。签名失败会从 `check` / `downloadAndInstall` 抛出，
 * 这里只显示错误，不提供任何绕过验签的分支。
 */

import { useEffect, useRef, useState } from 'react';

import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

import { isTauri } from '../ipc/index.ts';
import { useAppStore } from '../app/store.ts';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';

type UpdateState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'none' }
  | { readonly kind: 'available'; readonly version: string }
  | { readonly kind: 'installing' }
  | { readonly kind: 'installed' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error'; readonly reason: string };

function errorText(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim() !== '') {
    return reason.message;
  }
  return String(reason);
}

export function UpdaterControl() {
  const t = useT();
  const unsaved = useAppStore((app) => app.dirtyDocuments().length > 0);
  const [state, setState] = useState<UpdateState>({ kind: 'idle' });
  const [, setUpdate] = useState<Update | null>(null);
  const updateRef = useRef<Update | null>(null);

  async function closeUpdate(pending: Update | null): Promise<void> {
    if (pending !== null) {
      await pending.close();
    }
  }

  useEffect(() => {
    return () => {
      const pending = updateRef.current;
      updateRef.current = null;
      void closeUpdate(pending);
    };
  }, []);

  async function disposeUpdate(): Promise<void> {
    const pending = updateRef.current;
    updateRef.current = null;
    setUpdate(null);
    await closeUpdate(pending);
  }

  function replaceUpdate(candidate: Update | null): void {
    const previous = updateRef.current;
    updateRef.current = candidate;
    setUpdate(candidate);
    if (previous !== null && previous !== candidate) {
      void closeUpdate(previous);
    }
  }

  async function checkForUpdates(): Promise<void> {
    if (!isTauri()) {
      setState({ kind: 'unavailable' });
      return;
    }

    setState({ kind: 'checking' });
    try {
      const candidate = await check();
      if (candidate === null) {
        replaceUpdate(null);
        setState({ kind: 'none' });
        return;
      }
      replaceUpdate(candidate);
      setState({ kind: 'available', version: candidate.version });
    } catch (reason) {
      setState({ kind: 'error', reason: errorText(reason) });
    }
  }

  async function installUpdate(): Promise<void> {
    const pending = updateRef.current;
    // On Windows the installer can close the process before relaunch().
    if (pending === null || useAppStore.getState().dirtyDocuments().length > 0) {
      return;
    }

    setState({ kind: 'installing' });
    try {
      // Tauri 在此之前会下载并验证签名；验签失败会抛错，绝不会进入安装器。
      await pending.downloadAndInstall();
      await disposeUpdate();
      setState({ kind: 'installed' });
    } catch (reason) {
      await disposeUpdate();
      setState({ kind: 'error', reason: errorText(reason) });
    }
  }

  const busy = state.kind === 'checking' || state.kind === 'installing';
  const message = (() => {
    switch (state.kind) {
      case 'checking':
        return t(MESSAGE_KEYS.settingsCheckingUpdates);
      case 'none':
        return t(MESSAGE_KEYS.settingsNoUpdates);
      case 'available':
        return t(MESSAGE_KEYS.settingsUpdateAvailable, { version: state.version });
      case 'installing':
        return t(MESSAGE_KEYS.settingsInstallingUpdate);
      case 'installed':
        return t(MESSAGE_KEYS.settingsUpdateInstalled);
      case 'unavailable':
        return t(MESSAGE_KEYS.settingsUpdaterUnavailable);
      case 'error':
        return t(MESSAGE_KEYS.settingsUpdateError, { reason: state.reason });
      case 'idle':
        return null;
    }
  })();

  return (
    <fieldset className="app-field">
      <legend className="app-field-label">{t(MESSAGE_KEYS.settingsUpdates)}</legend>
      {message !== null ? <p className="app-field-hint app-updater-status">{message}</p> : null}
      {unsaved && (state.kind === 'available' || state.kind === 'installed') ? (
        <p id="update-unsaved" className="app-field-hint" role="status">{t(MESSAGE_KEYS.settingsUpdateUnsaved)}</p>
      ) : null}
      <div className="app-settings-row">
        <button
          type="button"
          className="app-button"
          disabled={busy || state.kind === 'unavailable' || state.kind === 'installed'}
          onClick={() => void checkForUpdates()}
        >
          {t(MESSAGE_KEYS.settingsCheckUpdates)}
        </button>
        {state.kind === 'available' ? (
          <button type="button" className="app-button" disabled={unsaved} aria-describedby={unsaved ? 'update-unsaved' : undefined}
            onClick={() => void installUpdate()}>
            {t(MESSAGE_KEYS.settingsInstallUpdate)}
          </button>
        ) : null}
        {state.kind === 'installed' ? (
          <button type="button" className="app-button" disabled={unsaved} aria-describedby={unsaved ? 'update-unsaved' : undefined}
            onClick={() => { if (!useAppStore.getState().dirtyDocuments().length) void relaunch(); }}>
            {t(MESSAGE_KEYS.settingsRestartAfterUpdate)}
          </button>
        ) : null}
      </div>
    </fieldset>
  );
}
