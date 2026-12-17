import { useEffect, useRef, useState } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { DraftVersions } from './DraftVersions.tsx';
import { copyPath, useAppStore } from '../app/store.ts';
import { editsFor } from '../app/draftJournal.ts';
import { flushDrafts, clearOwnDraft, discardDraft, watchDrafts, saveDraft, windowDraftOwner, type Draft } from '../app/drafts.ts';
import { isDirty } from '../app/save.ts';
import { useT } from '../locales/useT.ts';

export function DraftRecovery() {
  const t = useT();
  const path = useAppStore((state) => state.document?.path);
  const saved = useAppStore((state) => state.savedText);
  const dirty = useAppStore((state) => isDirty(state.document, state.savedText));
  const [draft, setDraft] = useState<Draft | null>(null);
  const session = useAppStore(state => state.documentSessionId);
  const [versions, setVersions] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(new Map<string, string>());
  const failure = path ? failures.get(path) : undefined;
  function report(key: string, error?: unknown) {
    setFailures(previous => {
      if (!error && !previous.has(key)) return previous;
      const next = new Map(previous);
      if (!error) next.delete(key);
      else next.set(key, error instanceof DOMException && error.name === 'QuotaExceededError' ? 'quota' : 'failed');
      return next;
    });
  }
  const restoring = useRef<Draft | null>(null);
  const [generation, refresh] = useState(0);

  useEffect(() => {
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      const doc = state.document;
      const prior = previous.document;
      if (prior && prior.path !== doc?.path) flushDrafts();
      if (!doc || doc.path !== prior?.path || state.savedText === null) return;
      if (doc.text === prior.text && state.savedText === previous.savedText) return;
      const unsaved = isDirty(doc, state.savedText);
      const source = restoring.current ?? undefined;
      const key = doc.path;
      const edits = editsFor(doc);
      const change = edits && { edits, before: prior.text.length, clean: !isDirty(prior, previous.savedText),
        failed: (error: unknown) => report(key, error) };
      void windowDraftOwner().then(owner => unsaved
        ? saveDraft(doc, owner, source, change)
        : clearOwnDraft(key, owner)).then(() => {
          report(key);
          if (source) refresh(n => n + 1);
        }, error => report(key, error));
    });
    const onHidden = () => { if (document.hidden) flushDrafts(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flushDrafts);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flushDrafts);
      flushDrafts();
    };
  }, []);

  useEffect(() => {
    setDraft(null);
    setVersions([]);
    if (!path || saved === null || dirty) return;
    return watchDrafts(path, saved, copies => {
      setDraft(selected => copies.find(copy => copy.revision === selected?.revision) ?? copies[0] ?? null);
      setVersions(copies);
    }, error => report(path, error), useAppStore.getState().document?.contentHash);
  }, [path, saved, session, generation, dirty]);

  async function handle(action: 'restore' | 'copy' | 'discard') {
    const state = useAppStore.getState();
    const doc = state.document;
    if (busy || !draft || !doc || state.documentSessionId !== session || doc.path !== draft.path || isDirty(doc, state.savedText)) return;
    setBusy(true);
    try {
      if (action === 'copy') {
        // Leave the recovery source available even if opening the new file fails.
        await state.createDocument(draft.text, undefined, copyPath(doc.path, '-recovered'));
        return;
      }
      if (action === 'restore') {
        state.setMode(state.preferences.mode === 'read' ? 'edit' : state.preferences.mode);
        // Zustand notifies subscribers synchronously. The first dirty edit
        // already flushes immediately, so avoid a competing second write.
        restoring.current = draft;
        try { state.setDocumentText(draft.text); } finally { restoring.current = null; }
        return;
      }
      await discardDraft(draft);
      refresh((n) => n + 1);
    } catch (error) { report(doc.path, error); } finally { setBusy(false); }
  }

  const warning = failure ? (
    <div className="app-banners"><div className="app-banner" data-tone="warning" role="alert">
      {t(failure === 'quota' ? MESSAGE_KEYS.draftQuota : MESSAGE_KEYS.draftUnavailable)}
    </div></div>
  ) : null;
  if (!draft || draft.path !== path || dirty || saved === null) return warning;
  const disk = useAppStore.getState().document;
  const changed = draft.contentHash
    ? draft.contentHash !== disk?.contentHash
    : disk?.modifiedMs !== draft.modifiedMs || disk?.byteLen !== draft.byteLen;
  return (
    <div className="app-banners draft-banner">{warning}<div className="app-banner" data-tone="notice" role="status">
      <div className="app-banner-body">
        <strong className="app-banner-title">{t(MESSAGE_KEYS.draftAvailable)}</strong>
        <p className="app-banner-text">{t(changed ? MESSAGE_KEYS.draftDiskChanged : MESSAGE_KEYS.draftHint)}</p>
        <DraftVersions drafts={versions} selected={draft} saved={saved} onChoose={setDraft} disabled={busy} />
      </div>
      <button className="app-button app-button--primary" type="button" disabled={busy} onClick={() => void handle('restore')}>{t(MESSAGE_KEYS.draftRestore)}</button>
      <button className="app-button" type="button" disabled={busy} onClick={() => void handle('copy')}>{t(MESSAGE_KEYS.draftNew)}</button>
      <button className="app-button" type="button" disabled={busy} onClick={() => void handle('discard')}>{t(MESSAGE_KEYS.draftDiscard)}</button>
    </div></div>
  );
}
