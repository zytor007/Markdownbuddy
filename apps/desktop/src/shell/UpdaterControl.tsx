import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import { MESSAGE_KEYS as K, type MessageKey } from '@markdownbuddy/md-render';
import { formatBytes, formatPercent, formatUpdateDate } from '../app/format.ts';
import { useAppStore } from '../app/store.ts';
import { unsavedTrials, useTrials } from '../app/trials.ts';
import { canCheck, createUpdater, type UpdateFault, type UpdateState } from '../app/updates.ts';
import { isTauri, updateApi } from '../ipc/index.ts';
import { useT } from '../locales/useT.ts';

const hasEdits = (app: ReturnType<typeof useAppStore.getState>) => app.saving || app.dirtyDocuments().length > 0;
const hasTrials = (app: ReturnType<typeof useTrials.getState>) => app.busy || unsavedTrials(app.drafts).length > 0;
const updates = createUpdater(updateApi, () => hasEdits(useAppStore.getState()) || hasTrials(useTrials.getState()));

const faults = {
  offline: K.updateOffline, network: K.updateNetwork, proxy: K.updateProxy, timeout: K.updateTimeout,
  manifest: K.updateManifest, signature: K.updateSignature, version: K.updateVersion, downgrade: K.updateDowngrade,
  unsupported: K.updateUnsupported, architecture: K.updateArchitecture, missing: K.updateMissing,
  install: K.updateInstallError, cancelled: K.updateCancelled, restart: K.updateRestartError,
  notes: K.updateNotesError, unavailable: K.settingsUpdaterUnavailable,
} satisfies Record<UpdateFault, MessageKey>;

function UpdateSummary({ state }: { state: UpdateState }) {
  const t = useT();
  const { offer, phase, progress, error } = state;
  const date = offer?.date && formatUpdateDate(offer.date);
  const ratio = progress.total && progress.total > 0 ? Math.min(1, progress.bytes / progress.total) : undefined;
  const message = () => {
    switch (phase) {
      case 'checking': return t(K.settingsCheckingUpdates);
      case 'none': return t(K.settingsNoUpdates);
      case 'downloading': return t(K.updateDownloading, {
        progress: ratio === undefined ? formatBytes(progress.bytes) : formatPercent(ratio),
      });
      case 'ready': return t(K.updateReady);
      case 'installing': return t(K.settingsInstallingUpdate);
      case 'installed': return t(K.settingsUpdateInstalled);
      case 'restarting': return t(K.updateRestarting);
      default: return null;
    }
  };
  return (
    <div className="app-updater-status" role="status" aria-atomic="true" data-phase={phase}>
      {offer && <>
        <strong>{t(phase === 'available' ? K.settingsUpdateAvailable : K.updateVersionLabel, { version: offer.version })}</strong>
        <span>{date ? t(K.updatePublished, { date }) : t(K.updateUndated)}</span>
      </>}
      {message()}
      {phase === 'downloading' && <progress aria-label={t(K.updateProgress)} value={ratio} max={1} />}
      {error && <span data-error={error}>{t(faults[error])}</span>}
    </div>
  );
}

function Notes({ version }: { version: string }) {
  const t = useT();
  return (
    <button type="button" className="app-button update-notes" aria-label={t(K.updateNotesLabel, { version })}
      onClick={() => void updates.notes()}>{t(K.updateNotes)}</button>
  );
}

// Always mounted with the app. No background event opens a modal or moves focus.
export function UpdateBanner({ onReview }: { onReview: () => void }) {
  const t = useT();
  const state = useStore(updates.state);
  useEffect(() => isTauri() ? updates.start() : undefined, []);
  // Keep the live region mounted before the response arrives.
  if (!state.banner || !state.offer) return <section aria-live="polite" />;
  return (
    <section className="app-update-banner" aria-live="polite" aria-label={t(K.settingsUpdates)}>
      <UpdateSummary state={state} />
      <div className="app-settings-row">
        <Notes version={state.offer.version} />
        <button type="button" className="app-button app-button--primary" aria-haspopup="dialog"
          onClick={event => { event.currentTarget.focus(); onReview(); }}>{t(K.updateReview)}</button>
        <button type="button" className="app-button" onClick={updates.dismiss}>
          {t(state.phase === 'installed' ? K.updateRestartLater : K.updateDismiss)}
        </button>
      </div>
    </section>
  );
}

export function UpdaterControl({ onClose }: { onClose: () => void }) {
  const t = useT();
  const state = useStore(updates.state);
  const { auto, last, phase, offer, persistent } = state;
  const documentDirty = useAppStore(hasEdits);
  const trialDirty = useTrials(hasTrials);
  const unsaved = documentDirty || trialDirty;
  const guard = { disabled: unsaved, 'aria-describedby': unsaved ? 'update-unsaved' : undefined };
  const field = useRef<HTMLFieldSetElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  // Focus a safe action after each transition. Holding Enter must never
  // carry a download through installation or restart.
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current || !field.current?.closest('dialog[open]')) return;
    if (phase === 'checking' || phase === 'downloading' || phase === 'installing') return;
    moveFocus.current = false;
    if (document.activeElement === field.current) {
      if (phase === 'available') field.current.scrollIntoView({ block: 'nearest' });
      (action.current && !action.current.disabled ? action.current : field.current).focus();
    }
  }, [phase]);

  function run(operation: () => void) {
    field.current?.focus({ preventScroll: true });
    moveFocus.current = true;
    operation();
  }

  return (
    <fieldset className="app-field app-updater" ref={field} tabIndex={-1} aria-labelledby="update-heading">
      <legend className="app-field-label" id="update-heading">{t(K.settingsUpdates)}</legend>
      <label className="update-toggle">
        <input type="checkbox" checked={auto && isTauri()} disabled={!isTauri()}
          aria-describedby="update-schedule" onChange={event => updates.setAuto(event.currentTarget.checked)} />
        {t(K.updateAuto)}
      </label>
      <p className="app-field-hint" id="update-schedule">{t(K.updateSchedule)}</p>
      {last > 0 && <p className="app-field-hint update-last">{t(K.updateLast, { date: formatUpdateDate(last, true) ?? '' })}</p>}
      {!persistent && <p className="app-field-hint" role="status">{t(K.updateStorage)}</p>}
      <UpdateSummary state={state} />
      {offer && unsaved && <p id="update-unsaved" role="status">{t(K.settingsUpdateUnsaved)}</p>}
      {phase === 'available' && <p className="app-field-hint">{t(K.updateHint)}</p>}
      {offer?.exitsOnInstall && phase === 'ready' && <p role="status">{t(K.updateWindows)}</p>}
      <div className="app-settings-row">
        {canCheck(phase) || phase === 'checking' ? (
          <button type="button" className="app-button" disabled={!canCheck(phase)} ref={action}
            onClick={() => run(updates.check)}>{t(K.settingsCheckUpdates)}</button>
        ) : null}
        {offer && <Notes version={offer.version} />}
        {phase === 'available' && (
          <button type="button" className="app-button app-button--primary" {...guard}
            onClick={() => run(updates.download)}>{t(K.settingsInstallUpdate)}</button>
        )}
        {phase === 'ready' && <>
          <button type="button" className="app-button" ref={action} onClick={() => run(updates.cancel)}>{t(K.updateCancel)}</button>
          <button type="button" className="app-button app-button--primary" {...guard}
            onClick={() => run(updates.install)}>{t(K.updateConfirm)}</button>
        </>}
        {phase === 'installed' && <>
          <button type="button" className="app-button" ref={action} onClick={() => { updates.dismiss(); onClose(); }}>
            {t(K.updateRestartLater)}
          </button>
          <button type="button" className="app-button app-button--primary" {...guard}
            onClick={() => run(updates.restart)}>{t(K.settingsRestartAfterUpdate)}</button>
        </>}
      </div>
    </fieldset>
  );
}
