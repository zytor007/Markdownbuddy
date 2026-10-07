import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  DEFAULT_LAYOUT,
  DEFAULT_TIER,
  LAYOUT_IDS,
  type DegradedItem,
  type LayoutId,
  type MissingAsset,
  type TemplateTier,
} from '@markdownbuddy/md-export';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import type { DocumentSnapshot, ExportFormat } from '../ipc/types.ts';
import { pickExportTarget, toError } from '../ipc/index.ts';
import { useT } from '../locales/useT.ts';
import {
  defaultExportPath,
  exportDocument,
  openExportResult,
  revealExportResult,
  type DesktopExportResult,
  type ExportProgress,
} from '../export/service.ts';
import { IconClose } from './icons.tsx';

type ExportState =
  | { readonly kind: 'idle' | 'cancelled' }
  | { readonly kind: 'running'; readonly progress: ExportProgress; readonly cancelling: boolean }
  | { readonly kind: 'success'; readonly result: DesktopExportResult }
  | { readonly kind: 'error'; readonly code: string; readonly message: string };

interface ExportDialogProps {
  readonly open: boolean;
  readonly document: DocumentSnapshot | null;
  readonly onClose: () => void;
}

function phaseKey(phase: ExportProgress['phase']): (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS] {
  switch (phase) {
    case 'prepare': return MESSAGE_KEYS.exportPhasePrepare;
    case 'render': return MESSAGE_KEYS.exportPhaseRender;
    case 'assets': return MESSAGE_KEYS.exportPhaseAssets;
    case 'write': return MESSAGE_KEYS.exportPhaseWrite;
  }
}

const LAYOUT_MESSAGE_KEYS: Readonly<Record<LayoutId, (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS]>> = {
  technical: MESSAGE_KEYS.exportLayoutTechnical,
  report: MESSAGE_KEYS.exportLayoutReport,
  paper: MESSAGE_KEYS.exportLayoutPaper,
  letter: MESSAGE_KEYS.exportLayoutLetter,
};

function reportItems(degraded: readonly DegradedItem[], missing: readonly MissingAsset[]): readonly string[] {
  return [
    ...degraded.map((item) => `${item.kind}: ${item.detail}`),
    ...missing.map((asset) => `${asset.src} (${asset.where}: ${asset.reason})`),
  ];
}

export function ExportDialog({ open, document: snapshot, onClose }: ExportDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [format, setFormat] = useState<ExportFormat>('html');
  const [layout, setLayout] = useState<LayoutId>(DEFAULT_LAYOUT);
  const [tier, setTier] = useState<TemplateTier>(DEFAULT_TIER);
  const [state, setState] = useState<ExportState>({ kind: 'idle' });
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      return;
    }
    setFormat('html');
    setLayout(DEFAULT_LAYOUT);
    setTier(DEFAULT_TIER);
    setState({ kind: 'idle' });
    setActionError(null);
    requestAnimationFrame(() => dialogRef.current?.focus());
  }, [snapshot?.path, open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open || snapshot === null) {
    return null;
  }

  const currentSnapshot = snapshot;

  const running = state.kind === 'running';
  const completed = state.kind === 'success' ? state.result : null;
  const details = completed === null ? [] : reportItems(completed.degraded, completed.missingAssets);

  function dismiss(): void {
    controllerRef.current?.abort();
    controllerRef.current = null;
    onClose();
  }

  async function startExport(): Promise<void> {
    if (running) {
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    setActionError(null);
    setState({ kind: 'running', cancelling: false, progress: { phase: 'prepare', percent: 0 } });

    try {
      const outputPath = await pickExportTarget(
        defaultExportPath(currentSnapshot.directory, currentSnapshot.fileName, format),
        format,
      );
      if (controller.signal.aborted) {
        return;
      }
      if (outputPath === null) {
        setState({ kind: 'idle' });
        return;
      }

      const result = await exportDocument({
        format,
        sourcePath: currentSnapshot.path,
        sourceDirectory: currentSnapshot.directory,
        sourceName: currentSnapshot.fileName,
        markdown: currentSnapshot.text,
        outputPath,
        layout,
        tier,
        signal: controller.signal,
        onProgress: (progress) => {
          setState((current) => current.kind === 'running' ? { ...current, progress } : current);
        },
      });
      if (!controller.signal.aborted) {
        setState({ kind: 'success', result });
      }
    } catch (reason) {
      if (controller.signal.aborted || (reason instanceof Error && reason.name === 'AbortError')) {
        setState({ kind: 'cancelled' });
      } else {
        const error = toError(reason);
        setState({ kind: 'error', code: error.code, message: error.message });
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    }
  }

  async function runOutputAction(action: () => Promise<void>): Promise<void> {
    setActionError(null);
    try {
      await action();
    } catch (reason) {
      setActionError(toError(reason).message);
    }
  }

  function trapTab(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Tab') {
      return;
    }
    const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), select:not(:disabled), [tabindex="0"]',
    );
    if (!controls || controls.length === 0) {
      event.preventDefault();
      return;
    }
    const first = controls.item(0);
    const last = controls.item(controls.length - 1);
    if (event.shiftKey && globalThis.document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && globalThis.document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <div
      className="app-export-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !running) {
          dismiss();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="app-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        tabIndex={-1}
        onKeyDown={trapTab}
      >
        <header className="app-export-head">
          <div>
            <h2 id="export-title" className="app-export-title">{t(MESSAGE_KEYS.exportTitle)}</h2>
            <p className="app-export-file" title={currentSnapshot.path}>{currentSnapshot.fileName}</p>
          </div>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismiss}
            aria-label={t(MESSAGE_KEYS.exportClose)}
            title={t(MESSAGE_KEYS.exportClose)}
          >
            <IconClose />
          </button>
        </header>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.exportFormat)}</legend>
          <div className="app-segmented" role="group" aria-label={t(MESSAGE_KEYS.exportFormat)}>
            <button type="button" className="app-segmented-item" aria-pressed={format === 'html'} disabled={running} onClick={() => setFormat('html')}>
              {t(MESSAGE_KEYS.exportHtml)}
            </button>
            <button type="button" className="app-segmented-item" aria-pressed={format === 'typst'} disabled={running} onClick={() => setFormat('typst')}>
              {t(MESSAGE_KEYS.exportTypst)}
            </button>
            <button
              type="button"
              className="app-segmented-item"
              aria-pressed={format === 'pdf'}
              disabled={running}
              aria-label={t(MESSAGE_KEYS.exportPdf)}
              title={t(MESSAGE_KEYS.exportPdfHint)}
              onClick={() => setFormat('pdf')}
            >
              {t(MESSAGE_KEYS.exportPdf)}
            </button>
          </div>
          {format === 'pdf' ? (
            <p className="app-field-hint">{t(MESSAGE_KEYS.exportPdfHint)}</p>
          ) : null}
        </fieldset>

        {format === 'typst' || format === 'pdf' ? (
          <div className="app-export-options">
            <label className="app-field">
              <span className="app-field-label">{t(MESSAGE_KEYS.exportLayout)}</span>
              <select className="app-select" value={layout} disabled={running} onChange={(event) => setLayout(event.currentTarget.value as LayoutId)}>
                {LAYOUT_IDS.map((id) => (
                  <option key={id} value={id}>{t(LAYOUT_MESSAGE_KEYS[id])}</option>
                ))}
              </select>
            </label>
            <label className="app-field">
              <span className="app-field-label">{t(MESSAGE_KEYS.exportTier)}</span>
              <select className="app-select" value={tier} disabled={running} onChange={(event) => setTier(event.currentTarget.value as TemplateTier)}>
                <option value="good">{t(MESSAGE_KEYS.exportTierGood)}</option>
                <option value="fine">{t(MESSAGE_KEYS.exportTierFine)}</option>
              </select>
            </label>
          </div>
        ) : null}

        {state.kind === 'running' ? (
          <div className="app-export-progress" role="status" aria-live="polite">
            <div className="app-export-progress-label">
              <span>{t(phaseKey(state.progress.phase))}</span>
              <span>{Math.floor(state.progress.percent)}%</span>
            </div>
            <progress value={state.progress.percent} max={100} aria-label={t(phaseKey(state.progress.phase))} />
            {state.cancelling ? <p className="app-field-hint">{t(MESSAGE_KEYS.exportCancelled)}</p> : null}
          </div>
        ) : null}

        {state.kind === 'cancelled' ? <p className="app-export-status" role="status">{t(MESSAGE_KEYS.exportCancelled)}</p> : null}
        {state.kind === 'error' ? (
          <div className="app-export-error" role="alert">
            <strong>{t(MESSAGE_KEYS.exportFailed)} · {state.code}</strong>
            <p>{state.message}</p>
          </div>
        ) : null}
        {completed !== null ? (
          <div className="app-export-result" role="status">
            <strong>{t(MESSAGE_KEYS.exportComplete)}</strong>
            <p className="app-export-file" title={completed.outputPath}>{completed.outputPath}</p>
            <p>{t(MESSAGE_KEYS.exportBytes, { bytes: String(completed.bytesWritten) })}</p>
            <div className="app-export-actions">
              <button type="button" className="app-button" onClick={() => void runOutputAction(() => openExportResult(completed.outputPath))}>
                {t(MESSAGE_KEYS.exportOpenFile)}
              </button>
              <button type="button" className="app-button" onClick={() => void runOutputAction(() => revealExportResult(completed.outputPath))}>
                {t(MESSAGE_KEYS.exportRevealFile)}
              </button>
            </div>
            {completed.htmlSize === null ? null : (
              <p className="app-field-hint">HTML {t(MESSAGE_KEYS.exportBytes, { bytes: String(completed.htmlSize.totalBytes) })}</p>
            )}
            {details.length === 0 ? null : (
              <details className="app-export-details" open>
                <summary>{t(MESSAGE_KEYS.exportDegraded)} ({details.length})</summary>
                <ul>{details.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul>
              </details>
            )}
          </div>
        ) : null}

        {actionError === null ? null : <p className="app-export-error" role="alert">{actionError}</p>}

        <footer className="app-export-footer">
          {running ? (
            <button
              type="button"
              className="app-button"
              disabled={state.kind === 'running' && state.cancelling}
              onClick={() => {
                controllerRef.current?.abort();
                setState((current) => current.kind === 'running' ? { ...current, cancelling: true } : current);
              }}
            >
              {t(MESSAGE_KEYS.exportCancel)}
            </button>
          ) : completed !== null || state.kind === 'cancelled' || state.kind === 'error' ? (
            <button type="button" className="app-button" onClick={() => setState({ kind: 'idle' })}>
              {t(MESSAGE_KEYS.exportAgain)}
            </button>
          ) : (
            <button type="button" className="app-button app-button--primary" onClick={() => void startExport()}>
              {t(MESSAGE_KEYS.exportStart)}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
