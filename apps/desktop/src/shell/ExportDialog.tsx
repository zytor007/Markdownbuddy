import { exportInventory, exportNodes } from '../export/prepare.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_LAYOUT,
  DEFAULT_TIER,
  LAYOUT_IDS,
  type LayoutId,
  type TemplateTier,
} from '@markdownbuddy/md-export';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import type { DocumentSnapshot, ExportFormat } from '../ipc/types.ts';
import { importTypstArchive, pickExportTarget, toError } from '../ipc/index.ts';
import { useT } from '../locales/useT.ts';
import { formatBytes, formatCount } from '../app/format.ts';
import {
  defaultExportPath,
  exportDocument,
  unavailableImages,
  openExportResult,
  revealExportResult,
  type DesktopExportResult,
  type ExportProgress,
} from '../export/service.ts';
import { exportOptionsFor, tiersFor } from '../export/options.ts';
import { planExport, selectExportTarget } from '../export/route.ts';
import { exportReportGroups, reportCountMessage, severityLabel } from '../export/report.ts';
import { activeElementOf, focusStack, restoreFocus } from './focus.ts';
import { IconCheck, IconClose, IconExport } from './icons.tsx';
import './document-dialogs.css';

type ExportState =
  | { readonly kind: 'idle' | 'cancelled' }
  | { readonly kind: 'running'; readonly progress: ExportProgress; readonly cancelling: boolean }
  | { readonly kind: 'success'; readonly result: DesktopExportResult }
  | { readonly kind: 'error'; readonly code: string; readonly message: string };

interface ExportDialogProps {
  readonly open: boolean;
  readonly dirty: boolean;
  readonly document: DocumentSnapshot | null;
  readonly onClose: () => void;
}

function phaseKey(phase: ExportProgress['phase']): (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS] {
  switch (phase) {
    case 'prepare': return MESSAGE_KEYS.exportPhasePrepare;
    case 'render': return MESSAGE_KEYS.exportPhaseRender;
    case 'assets': return MESSAGE_KEYS.exportPhaseAssets;
    case 'write': return MESSAGE_KEYS.exportPhaseWrite;
    case 'print': return MESSAGE_KEYS.exportPrintStart;
  }
}

const LAYOUT_MESSAGE_KEYS: Readonly<Record<LayoutId, (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS]>> = {
  technical: MESSAGE_KEYS.exportLayoutTechnical,
  report: MESSAGE_KEYS.exportLayoutReport,
  paper: MESSAGE_KEYS.exportLayoutPaper,
  letter: MESSAGE_KEYS.exportLayoutLetter,
};

const TIER_MESSAGE_KEYS = {
  good: MESSAGE_KEYS.exportTierGood,
  fine: MESSAGE_KEYS.exportTierFine,
  fast: MESSAGE_KEYS.exportTierFast,
} satisfies Record<TemplateTier, string>;

export function ExportDialog({ open, document: snapshot, dirty, onClose }: ExportDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const [format, setFormat] = useState<ExportFormat>('html');
  const [layout, setLayout] = useState<LayoutId>(DEFAULT_LAYOUT);
  const [tier, setTier] = useState<TemplateTier>(DEFAULT_TIER);
  const [state, setState] = useState<ExportState>({ kind: 'idle' });
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (!open || snapshot === null) {
      if (dialog?.open) {
        dialog.close();
      }
      // 关掉时还焦点 —— 走 `shell/focus.ts`（五处浮层同一个实现）。
      // ⚠️ 在 `dialog?.open` 判断的**外面**：「记了账」与「dialog 是不是开着」是两件事，
      // 塞进那个 `if` 里的话，"记了账而 dialog 已合上"会让这一层**永远弹不掉**、
      // 一直占着栈顶（详见 `DiffView.tsx` 里的同一处）。
      restoreFocus(focusStack.dismiss('export'));
      return;
    }
    if (dialog === null) {
      return;
    }
    setFormat('html');
    setLayout(DEFAULT_LAYOUT);
    setTier(DEFAULT_TIER);
    setState({ kind: 'idle' });
    setActionError(null);
    if (!dialog.open) {
      // ⚠️ 顺序：**先 `capture` 再 `showModal()`**。后者会把焦点搬进面板内部，
      // 之后再读 `activeElement` 读到的就不是"打开它的那个元素"了。
      focusStack.capture('export', activeElementOf(globalThis.document));
      dialog.showModal();
    }
    requestAnimationFrame(() => {
      if (dialogRef.current?.open) {
        initialFocusRef.current?.focus({ preventScroll: true });
      }
    });
  }, [snapshot?.path, open]);

  // App 在关闭状态下卸载原生 dialog；卸载时中止进行中的任务并清理焦点栈，
  // 防止被移除的 opener 留在栈顶。
  useEffect(() => () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    restoreFocus(focusStack.dismiss('export'));
  }, []);

  const inventory = useMemo(() => exportInventory(exportNodes(snapshot?.text ?? '')), [snapshot?.text]);
  const [unavailable, setUnavailable] = useState<readonly string[]>([]);
  useEffect(() => {
    setUnavailable([]);
    if (!open || !snapshot || !inventory.images.length) return;
    const check = new AbortController();
    void unavailableImages(inventory.images, snapshot.directory, snapshot.path, check.signal)
      .then(paths => { if (!check.signal.aborted) setUnavailable(paths); })
      .catch(() => { if (!check.signal.aborted) setUnavailable(inventory.images); });
    return () => check.abort();
  }, [open, snapshot, inventory]);
  const currentSnapshot = snapshot;

  const [pack, setPack] = useState<'idle' | 'checking' | 'ready' | 'failed'>('idle');
  const running = state.kind === 'running' || pack === 'checking';
  async function importPack() {
    if (running) return;
    setPack('checking');
    try { setPack(await importTypstArchive() ? 'ready' : 'idle'); }
    catch { setPack('failed'); }
  }
  const completed = state.kind === 'success' ? state.result : null;
  const file = completed?.kind === 'file' ? completed : null;
  const formatOptions = exportOptionsFor(format);
  const plan = planExport(format, tier);
  const pdfHint = plan.kind === 'print' ? MESSAGE_KEYS.exportPrintHint : MESSAGE_KEYS.exportPdfHint;
  const formatHints = { html: MESSAGE_KEYS.exportHtmlHint, typst: MESSAGE_KEYS.exportTypstHint, pdf: pdfHint };
  // ⚠️ 报告**只在这里算一次**：分组、排序、计数全在 `export/report.ts` 的纯函数里
  // （那个文件解释了为什么"缺失资源"要按 `where` 分 `跳过` 与 `失败` 两档，以及
  // 为什么 40 条一模一样的字要合并成一行）。组件这一侧只负责画。
  const reportGroups = completed === null ? [] : exportReportGroups(completed.degraded, completed.missingAssets);
  const reportedCount = reportGroups.reduce((total, group) => total + group.technicals.length, 0);

  function dismiss(): void {
    controllerRef.current?.abort();
    controllerRef.current = null;
    onClose();
  }

  function clearResult(): void {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setActionError(null);
    setState({ kind: 'idle' });
  }

  async function startExport(): Promise<void> {
    if (running || currentSnapshot === null) {
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setActionError(null);
    setState({ kind: 'running', cancelling: false, progress: { phase: 'prepare', percent: 0 } });

    try {
      const target = await selectExportTarget(plan, () => pickExportTarget(
        defaultExportPath(currentSnapshot.directory, currentSnapshot.fileName, format),
        format,
      ));
      controller.signal.throwIfAborted();
      if (target === null) {
        setState({ kind: 'idle' });
        return;
      }

      const result = await exportDocument({
        target,
        sourcePath: currentSnapshot.path,
        sourceDirectory: currentSnapshot.directory,
        sourceName: currentSnapshot.fileName,
        markdown: currentSnapshot.text,
        layout,
        signal: controller.signal,
        onProgress: (progress) => {
          if (controllerRef.current === controller) {
            setState((current) => current.kind === 'running' ? { ...current, progress } : current);
          }
        },
      });
      if (controllerRef.current === controller) {
        setState({ kind: 'success', result });
      }
    } catch (reason) {
      if (controllerRef.current !== controller) {
        return;
      }
      if (controller.signal.aborted || (reason instanceof Error && reason.name === 'AbortError')) {
        setState({ kind: 'cancelled' });
      } else {
        const error = toError(reason);
        setState({ kind: 'error', code: error.code, message: error.message });
      }
    }
  }

  async function runOutputAction(action: () => Promise<void>): Promise<void> {
    const owner = controllerRef.current;
    setActionError(null);
    try {
      await action();
    } catch (reason) {
      if (owner === controllerRef.current) setActionError(toError(reason).message);
    }
  }

  return (
    <dialog
      id="app-export-dialog"
      ref={dialogRef}
      className="app-export-backdrop"
      aria-modal="true"
      aria-labelledby="export-title"
      aria-describedby={dirty ? 'export-unsaved' : undefined}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !running) {
          dismiss();
        }
      }}
    >
      {currentSnapshot === null ? null : (
        <section className="app-export-dialog">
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
          {dirty && <p className="workspace-export-note" id="export-unsaved">{t(MESSAGE_KEYS.exportUnsaved)}</p>}

          <fieldset className="app-field">
            <legend className="app-field-label">{t(MESSAGE_KEYS.exportFormat)}</legend>
            <div className="app-segmented" role="group" aria-label={t(MESSAGE_KEYS.exportFormat)} aria-describedby="app-export-format-hint">
              {([
                ['html', MESSAGE_KEYS.exportHtml],
                ['pdf', MESSAGE_KEYS.exportPdf],
                ['typst', MESSAGE_KEYS.exportTypst],
              ] as const).map(([value, key]) => (
                <button
                  key={value}
                  ref={value === 'html' ? initialFocusRef : undefined}
                  type="button"
                  className="app-segmented-item"
                  aria-pressed={format === value}
                  disabled={running}
                  onClick={() => {
                    if (value !== format) {
                      clearResult();
                      setFormat(value);
                    }
                  }}
                >{t(key)}</button>
              ))}
            </div>
            {plan.kind === 'typst' && plan.pdf && <div>
              <button className="app-button" type="button" disabled={running} onClick={() => void importPack()}>
                {t(MESSAGE_KEYS.exportImportPack)}
              </button>
              <span role="status" className="app-field-hint">{pack === 'idle' ? '' :
                t(pack === 'ready' ? MESSAGE_KEYS.exportPackReady : pack === 'checking'
                  ? MESSAGE_KEYS.exportPackChecking : MESSAGE_KEYS.exportPackFailed)}</span>
            </div>}
            <p id="app-export-format-hint" className="app-field-hint">{t(formatHints[format])}</p>
            {state.kind === 'idle' && <div className="export-inventory" role="status">
              {inventory.graphs.length > 0 && <p>
                {t(format === 'html' || plan.kind === 'print' ? MESSAGE_KEYS.exportStatic : MESSAGE_KEYS.exportCode,
                  { count: formatCount(inventory.graphs.length) })} {inventory.graphs.join(' · ')}
              </p>}
              {unavailable.length > 0 && <div className="export-unavailable">
                {t(MESSAGE_KEYS.exportUnavailable, { count: formatCount(unavailable.length) })}
                {unavailable.slice(0, 3).map(src => <div key={src}>{src.slice(0, 160)}</div>)}
              </div>}
              {inventory.images.length > 0 && <details>
                <summary>{t(MESSAGE_KEYS.exportAssetsHint, { count: formatCount(inventory.images.length) })}</summary>
                {inventory.images.map((src, index) => <div key={index}>{src.slice(0, 160)}</div>)}
              </details>}
              {inventory.formulas > 0 && <p>{t(MESSAGE_KEYS.exportMathHint, { count: formatCount(inventory.formulas) })}</p>}
            </div>}
          </fieldset>

          {formatOptions.layout || formatOptions.tier ? (
            <div className="app-export-options" onChange={clearResult}>
              {formatOptions.layout ? (
                <label className="app-field">
                  <span className="app-field-label">{t(MESSAGE_KEYS.exportLayout)}</span>
                  <select className="app-select" value={layout} disabled={running} onChange={(event) => setLayout(event.currentTarget.value as LayoutId)}>
                    {LAYOUT_IDS.map((id) => (
                      <option key={id} value={id}>{t(LAYOUT_MESSAGE_KEYS[id])}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              {formatOptions.tier ? (
                <label className="app-field">
                  <span className="app-field-label">{t(MESSAGE_KEYS.exportTier)}</span>
                  <select className="app-select" value={plan.kind === 'typst' ? plan.tier : tier} disabled={running} onChange={(event) => setTier(event.currentTarget.value as TemplateTier)}>
                    {tiersFor(format).map((id) => (
                      <option key={id} value={id}>{t(TIER_MESSAGE_KEYS[id])}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}

          {state.kind === 'running' ? (
            <div className="app-export-progress" role="status" aria-live="polite">
              <div className="app-export-progress-label">
                <span>{t(phaseKey(state.progress.phase))}</span>
                <span>{Math.floor(state.progress.percent)}%</span>
              </div>
              <progress value={state.progress.percent} max={100} aria-label={t(phaseKey(state.progress.phase))} />
              {state.progress.printFallback ? <p className="app-field-hint">{t(MESSAGE_KEYS.exportPrintFallback)}</p> : null}
              {state.cancelling ? <p className="app-field-hint">{t(MESSAGE_KEYS.exportCancelling)}</p> : null}
            </div>
          ) : null}

          {state.kind === 'cancelled' ? <p className="app-export-status" role="status">{t(MESSAGE_KEYS.exportCancelled)}</p> : null}
          {state.kind === 'error' ? (
            <div className="app-export-error" role="alert">
              <strong>{t(MESSAGE_KEYS.exportFailed)} · {state.code}</strong>
              {state.code === 'safe_publish_unavailable' && <p>{t(MESSAGE_KEYS.saveVolume)}</p>}
              {state.code === 'displaced_file' && <p>{t(MESSAGE_KEYS.saveDisplaced)}</p>}
              <p>{state.message}</p>
            </div>
          ) : null}
          {completed !== null ? (
            <div className="app-export-result" role="status">
              <strong className="app-export-confirmation"><IconCheck />{t(completed.kind === 'print' ? MESSAGE_KEYS.exportPrintRequested : MESSAGE_KEYS.exportComplete)}</strong>
              {completed.kind === 'print' && completed.fallback ? <p>{t(MESSAGE_KEYS.exportPrintFallback)}</p> : null}
              {file === null ? null : (
                <>
                  <p className="app-export-file" title={file.outputPath}>{file.outputPath}</p>
                  <p>{formatBytes(file.bytesWritten)}</p>
                  <div className="app-export-actions">
                    <button type="button" className="app-button" onClick={() => void runOutputAction(() => openExportResult(file.outputPath))}>
                      {t(MESSAGE_KEYS.exportOpenFile)}
                    </button>
                    <button type="button" className="app-button" onClick={() => void runOutputAction(() => revealExportResult(file.outputPath))}>
                      {t(MESSAGE_KEYS.exportRevealFile)}
                    </button>
                  </div>
                </>
              )}
              {/*
                P1-06：默认只给**用户文案**（结果 / 影响 / 动作 + 一枚严重度徽标），
                `kind` / `detail` / `src` / `where` / `reason` 收进每一组自己的可展开区域。
                组与组的顺序、合并与否全在 `report.ts` 定完 —— 这里不做任何判断。
              */}
              {reportGroups.length === 0 ? null : (
                <details className="app-export-details" open>
                  <summary>
                    <span>{t(MESSAGE_KEYS.exportDegraded)}</span>
                    <span className="app-export-count">{t(reportCountMessage(reportedCount))}</span>
                  </summary>
                  <ul className="app-export-report">
                    {reportGroups.map((group) => (
                      <li
                        key={`${group.severity}:${group.result.key}`}
                        className="app-export-item"
                        data-severity={group.severity}
                      >
                        <p className="app-export-item-head">
                          <span className="app-export-chip">{t(severityLabel(group.severity))}</span>
                          {group.technicals.length > 1 ? (
                            <span className="app-export-count">{t(reportCountMessage(group.technicals.length))}</span>
                          ) : null}
                        </p>
                        <p className="app-export-line">{t(group.result)}</p>
                        <p className="app-export-line">{t(group.impact)}</p>
                        <p className="app-export-line">{t(group.action)}</p>
                        <details className="app-export-tech">
                          <summary>{t(MESSAGE_KEYS.exportReportTechnical)}</summary>
                          <ul>
                            {group.technicals.map((line, index) => (
                              <li key={`${String(index)}:${line}`}><code>{line}</code></li>
                            ))}
                          </ul>
                        </details>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ) : null}

          {actionError === null ? null : <p className="app-export-error" role="alert">{actionError}</p>}

          <footer className="app-export-footer">
            {state.kind === 'running' ? (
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
            ) : (
              <button type="button" className="app-button app-button--primary" disabled={running} onClick={() => void startExport()}>
                <IconExport />
                {t(state.kind !== 'idle' ? MESSAGE_KEYS.exportAgain : plan.kind === 'print' ? MESSAGE_KEYS.exportPrintStart : MESSAGE_KEYS.exportStart)}
              </button>
            )}
          </footer>
        </section>
      )}
    </dialog>
  );
}
