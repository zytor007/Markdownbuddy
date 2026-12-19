import { getCurrentWindow } from '@tauri-apps/api/window';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useAppStore } from '../app/store.ts';
import { isDirty, saveFailureMessage } from '../app/save.ts';
import { isTauri } from '../ipc/index.ts';
import { clearOwnDraft, windowDraftOwner, saveDraft, saveTrialDraft, trialDraftPath } from '../app/drafts.ts';
import type { LanguageChoice } from '../locales/languages.ts';
import { useT } from '../locales/useT.ts';
import { useTrials, unsavedTrials } from '../app/trials.ts';
import './document-dialogs.css';

export function AppCloseDialog() {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const busyRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const trials = unsavedTrials(useTrials(state => state.drafts));
  const dirty = useAppStore(useShallow((state) => open ? state.dirtyDocuments() : []));

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested((event) => {
      const state = useAppStore.getState();
      if (!busyRef.current && !state.closeRequest && state.dirtyDocuments().length === 0 && !unsavedTrials(useTrials.getState().drafts).length) return;
      event.preventDefault();
      if (busyRef.current || state.closeRequest) return;
      setOpen(true);
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    element.showModal();
    return () => element.close();
  }, [open]);

  async function keepDraftsAndQuit(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const owner = await windowDraftOwner();
      const copies = useAppStore.getState().dirtyDocuments();
      const trialCopies = Object.entries(useTrials.getState().drafts)
        .flatMap(([language, draft]) => draft?.dirty ? [{ language: language as LanguageChoice, value: draft.value }] : []);
      for (const snapshot of copies) {
        await saveDraft(snapshot, owner);
      }
      for (const trial of trialCopies) {
        await saveTrialDraft(trial.language, trial.value, owner);
      }
      if (useAppStore.getState().dirtyDocuments().some((doc) => !copies.includes(doc)) ||
          trialCopies.some((trial) => useTrials.getState().drafts[trial.language]?.value !== trial.value)) {
        throw new Error('Draft changed while closing');
      }
      await getCurrentWindow().destroy();
    } catch {
      setFailure(t(MESSAGE_KEYS.appCloseFailure));
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function discardTrialsAndQuit(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    const trials = useTrials.getState().drafts;
    const discarded = unsavedTrials(trials)
      .flatMap(language => trials[language] ? [[language, trials[language]] as const] : []);
    try {
      const owner = await windowDraftOwner();
      for (const [language] of discarded) {
        await clearOwnDraft(trialDraftPath(language), owner);
      }
      const latestTrials = useTrials.getState().drafts;
      if (useAppStore.getState().dirtyDocuments().length !== 0 ||
          discarded.some(([language, draft]) => latestTrials[language]?.value !== draft.value || !latestTrials[language]?.dirty)) {
        throw new Error('Unsaved documents remain');
      }
      await getCurrentWindow().destroy();
    } catch {
      setFailure(t(MESSAGE_KEYS.appCloseFailure));
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function saveAndQuit(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    const store = useAppStore.getState();
    const previousPath = store.document?.path;
    let explanation: string | null = null;
    try {
      for (const language of unsavedTrials(useTrials.getState().drafts)) {
        await store.saveTrial(language);
        if (useTrials.getState().drafts[language]?.dirty) throw new Error('Trial not saved');
      }
      for (const snapshot of store.dirtyDocuments()) {
        await useAppStore.getState().activateTab(snapshot.path);
        let current = useAppStore.getState();
        if (current.document?.path !== snapshot.path || current.savedText === null) {
          throw new Error('The document could not be activated for saving');
        }
        if (isDirty(current.document, current.savedText)) {
          if (current.document.saveBlocked) {
            explanation = saveFailureMessage(current.document.saveBlocked) ?? t(MESSAGE_KEYS.bannerAutosaveOff);
            explanation = snapshot.path + ' · ' + explanation;
            throw new Error('Original requires a UTF-8 copy');
          }
          await current.saveDocument();
          current = useAppStore.getState();
          if (current.document?.path !== snapshot.path || isDirty(current.document, current.savedText)) {
            const reason = current.error && saveFailureMessage(current.error);
            explanation = snapshot.path + ' · ' + (reason || t(MESSAGE_KEYS.appCloseFailure));
            throw new Error('The document still has unsaved changes');
          }
        }
      }
      const current = useAppStore.getState();
      if (previousPath && current.document?.path !== previousPath && current.tabs.some((tab) => tab.path === previousPath)) {
        await current.activateTab(previousPath);
      }
      if (unsavedTrials(useTrials.getState().drafts).length || useAppStore.getState().dirtyDocuments().length > 0) throw new Error('Unsaved documents remain');
      await getCurrentWindow().destroy();
    } catch {
      setFailure(explanation ?? t(MESSAGE_KEYS.appCloseFailure));
      const current = useAppStore.getState();
      if (previousPath && current.document?.path !== previousPath && current.tabs.some((tab) => tab.path === previousPath)) {
        await current.activateTab(previousPath);
      }
      busyRef.current = false;
      setBusy(false);
    }
  }

  function continueWorking(): void {
    if (busyRef.current) return;
    setFailure(null);
    setOpen(false);
  }

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      className="app-close-document app-quit-dialog"
      aria-labelledby="mb-quit-title"
      aria-describedby="mb-quit-description"
      aria-busy={busy}
      onCancel={(event) => { event.preventDefault(); continueWorking(); }}
    >
      <h2 id="mb-quit-title">{t(MESSAGE_KEYS.appCloseTitle)}</h2>
      <p id="mb-quit-description">{t(trials.length ? MESSAGE_KEYS.quitTrial : MESSAGE_KEYS.appCloseDescription)}</p>
      <ul className="app-quit-documents">
        {trials.map(key => <li key={key}>{t(MESSAGE_KEYS.trialName)} · {key}</li>)}
        {dirty.map((snapshot) => (
          <li key={snapshot.path}>
            <strong>{snapshot.fileName}</strong>
            <span dir="auto">{snapshot.path}</span>
          </li>
        ))}
      </ul>
      {failure ? <p className="app-close-error" role="alert">{failure}</p> : null}
      <div className="app-close-actions">
        <button className="app-button" type="button" disabled={busy} onClick={continueWorking}>
          {t(MESSAGE_KEYS.appCloseContinue)}
        </button>
        <button className="app-button" type="button" disabled={busy} onClick={() => void keepDraftsAndQuit()}>
          {t(MESSAGE_KEYS.appCloseKeepDraftsAndExit)}
        </button>
        {trials.length > 0 && dirty.length === 0 ? (
          <button className="app-button" type="button" disabled={busy} onClick={() => void discardTrialsAndQuit()}>
            {t(MESSAGE_KEYS.discardTrial)}
          </button>
        ) : null}
        <button className="app-button app-button--primary" type="button" disabled={busy} onClick={() => void saveAndQuit()}>
          {t(MESSAGE_KEYS.appCloseSaveAndExit)}
        </button>
      </div>
    </dialog>
  );
}
