import { useEffect, useState } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useAppStore } from '../app/store.ts';
import { clearOwnDraft, discardDraft, readDraft, saveDraft, windowDraftOwner, type Draft } from '../app/drafts.ts';
import { isDirty } from '../app/save.ts';
import { useT } from '../locales/useT.ts';

export function DraftRecovery() {
  const t = useT();
  const path = useAppStore((state) => state.document?.path);
  const saved = useAppStore((state) => state.savedText);
  const dirty = useAppStore((state) => isDirty(state.document, state.savedText));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState(false);
  const [generation, refresh] = useState(0);

  useEffect(() => {
    // Limit disk copies during continuous typing. Each path has its own timer
    // so switching tabs cannot cancel a pending write for the previous tab.
    const pending = new Map<string, () => void>();
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const flush = (key: string) => {
      clearTimeout(timers.get(key));
      timers.delete(key);
      const write = pending.get(key);
      pending.delete(key);
      write?.();
    };
    const flushAll = () => { for (const key of pending.keys()) flush(key); };
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      const doc = state.document;
      if (!doc || doc.path !== previous.document?.path || state.savedText === null) return;
      if (doc.text === previous.document.text && state.savedText === previous.savedText) return;
      const unsaved = isDirty(doc, state.savedText);
      pending.set(doc.path, () => {
        const work = windowDraftOwner().then((owner) =>
          unsaved ? saveDraft(doc, owner) : clearOwnDraft(doc.path, owner));
        void work.then(() => setFailure(false), () => setFailure(true));
      });
      if (!unsaved) flush(doc.path);
      else if (!timers.has(doc.path)) timers.set(doc.path, setTimeout(() => flush(doc.path), 200));
    });
    window.addEventListener('pagehide', flushAll);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', flushAll);
      flushAll();
    };
  }, []);

  useEffect(() => {
    let current = true;
    setDraft(null);
    if (path && saved !== null) {
      void windowDraftOwner().then((owner) => readDraft(path, owner, saved)).then((copy) => {
        if (current) {
          setDraft(copy);
          setFailure(false);
        }
      }, () => { if (current) setFailure(true); });
    }
    return () => { current = false; };
  }, [path, saved, generation]);

  async function handle(restore: boolean) {
    const state = useAppStore.getState();
    const doc = state.document;
    if (!draft || !doc || doc.path !== draft.path || isDirty(doc, state.savedText)) return;
    try {
      if (restore) {
        state.setMode(state.preferences.mode === 'read' ? 'edit' : state.preferences.mode);
        state.setDocumentText(draft.text);
        // Keep the original recovery record until the restored copy is durable.
        await saveDraft({ ...doc, text: draft.text }, await windowDraftOwner());
      }
      await discardDraft(draft);
      refresh((n) => n + 1);
    } catch { setFailure(true); }
  }

  if (failure) return (
    <div className="app-banners"><div className="app-banner" data-tone="warning" role="alert">
      {t(MESSAGE_KEYS.draftUnavailable)}
    </div></div>
  );
  if (!draft || draft.path !== path || dirty) return null;
  const disk = useAppStore.getState().document;
  const changed = draft.contentHash
    ? draft.contentHash !== disk?.contentHash
    : disk?.modifiedMs !== draft.modifiedMs || disk?.byteLen !== draft.byteLen;
  return (
    <div className="app-banners"><div className="app-banner" data-tone="notice" role="status">
      <div className="app-banner-body">
        <strong className="app-banner-title">{t(MESSAGE_KEYS.draftAvailable)}</strong>
        <p className="app-banner-text">{t(changed ? MESSAGE_KEYS.draftDiskChanged : MESSAGE_KEYS.draftHint)}</p>
      </div>
      <button className="app-button" type="button" onClick={() => void handle(true)}>{t(MESSAGE_KEYS.draftRestore)}</button>
      <button className="app-button" type="button" onClick={() => void handle(false)}>{t(MESSAGE_KEYS.draftDiscard)}</button>
    </div></div>
  );
}
