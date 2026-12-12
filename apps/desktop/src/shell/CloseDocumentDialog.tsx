import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useLayoutEffect, useRef, useState } from 'react';

import { saveFailureMessage } from '../app/save.ts';
import { useAppStore } from '../app/store.ts';
import { useT } from '../locales/useT.ts';
import './document-dialogs.css';

export function CloseDocumentDialog() {
  const t = useT();
  const tab = useAppStore((state) => state.closeRequest);
  const blocked = useAppStore((state) => tab
    ? state.dirtyDocuments().find((doc) => doc.path === tab.path)?.saveBlocked
    : null);
  const saving = useAppStore((state) => state.saving && state.document?.path === tab?.path);
  const resolve = useAppStore((state) => state.resolveClose);
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = pending || saving;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || !tab) return;
    setFailure(null);
    element.showModal();
    return () => { element.close(); };
  }, [tab]);

  async function choose(choice: Parameters<typeof resolve>[0]) {
    if (busy) return;
    const before = useAppStore.getState().error;
    setPending(true);
    try {
      await resolve(choice);
      const state = useAppStore.getState();
      if (state.closeRequest !== tab) return;
      // A cancelled picker leaves the dialog and its previous explanation intact.
      if (choice === 'copy' && state.error === before) return;
      const explanation = state.error && saveFailureMessage(state.error);
      setFailure(explanation || t(MESSAGE_KEYS.operationFailed));
    } finally {
      setPending(false);
    }
  }

  if (!tab) return null;
  return (
    <dialog
      ref={dialog}
      className="app-close-document"
      aria-labelledby="mb-close-title"
      aria-describedby="mb-close-path"
      aria-busy={busy}
      onCancel={(event) => { event.preventDefault(); void choose('keep'); }}
    >
      <h2 id="mb-close-title">{t(MESSAGE_KEYS.noticeUnsavedClose, { name: tab.fileName })}</h2>
      <p id="mb-close-path" dir="auto">{tab.path}</p>
      {blocked ? <p>{saveFailureMessage(blocked) ?? t(MESSAGE_KEYS.bannerAutosaveOff)}</p> : null}
      {failure ? <p className="app-close-error" role="alert">{failure}</p> : null}
      <div className="app-close-actions">
        <button type="button" className="app-button" disabled={busy} onClick={() => void choose('keep')}>
          {t(MESSAGE_KEYS.closeKeep)}
        </button>
        <button type="button" className="app-button app-close-discard" disabled={busy} onClick={() => void choose('discard')}>
          {t(MESSAGE_KEYS.closeDiscard)}
        </button>
        {blocked || failure ? (
          <button type="button" className={blocked ? 'app-button app-button--primary' : 'app-button'}
            disabled={busy} onClick={() => void choose('copy')}>
            {t(MESSAGE_KEYS.closeCopy)}
          </button>
        ) : null}
        {!blocked ? (
          <button type="button" className="app-button app-button--primary" disabled={busy} onClick={() => void choose('save')}>
            {t(saving ? MESSAGE_KEYS.statusSaving : MESSAGE_KEYS.closeSave)}
          </button>
        ) : null}
      </div>
    </dialog>
  );
}
