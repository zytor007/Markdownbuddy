// One record per document and running window. Independent editors can recover
// their own unsaved text without overwriting another window's recovery copy.
import type { DocumentSnapshot } from '../ipc/types.ts';

export interface Draft {
  readonly path: string;
  readonly owner: string;
  readonly revision: string;
  readonly updated: number;
  readonly text: string;
  readonly modifiedMs: number;
  readonly byteLen: number;
  /** 早期草稿没有摘要，仍按大小和时间判断。 */
  readonly contentHash?: string;
}

let database: Promise<IDBDatabase> | undefined;
let owner: Promise<string> | undefined;
const lockPrefix = 'markdownbuddy-draft:';

/** The WebView releases this lock when the window closes or its process dies. */
export function windowDraftOwner(): Promise<string> {
  if (owner) return owner;
  const id = crypto.randomUUID();
  const locks = navigator.locks;
  if (!locks) return (owner = Promise.resolve(id));
  owner = new Promise<string>((resolve, reject) => {
    void locks.request(lockPrefix + id, () => {
      resolve(id);
      return new Promise<void>(() => {});
    }).catch(reject);
  }).catch((error: unknown) => { owner = undefined; throw error; });
  return owner;
}

function openDrafts(): Promise<IDBDatabase> {
  if (database) return database;
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('markdownbuddy-drafts', 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('drafts', { keyPath: ['path', 'owner'] });
      store.createIndex('path', 'path');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => { database = undefined; throw error; });
  return database;
}

async function changeDrafts(operation: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDrafts();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Draft transaction aborted'));
    operation(tx.objectStore('drafts'));
  });
}

export async function readDraft(path: string, owner: string, diskText: string): Promise<Draft | null> {
  const db = await openDrafts();
  const copies = await new Promise<Draft[]>((resolve, reject) => {
    const request = db.transaction('drafts').objectStore('drafts').index('path').getAll(path);
    request.onsuccess = () => resolve(request.result as Draft[]);
    request.onerror = () => reject(request.error);
  });
  let newest: Draft | null = null;
  for (const draft of copies) {
    if (draft.owner === owner) continue;
    // A window acquires its unique lock before its first write. Never offer
    // another open editor's unsaved text for recovery or deletion.
    const locks = navigator.locks;
    if (locks && await locks.request(lockPrefix + draft.owner, { ifAvailable: true }, lock => !lock)) continue;
    if (draft.text === diskText) {
      await discardDraft(draft);
    } else if (!newest || draft.updated > newest.updated) {
      newest = draft;
    }
  }
  return newest;
}

export function saveDraft(document: Pick<DocumentSnapshot, 'path' | 'text' | 'modifiedMs' | 'byteLen' | 'contentHash'>, owner: string): Promise<void> {
  const draft: Draft = {
    owner, path: document.path, text: document.text, modifiedMs: document.modifiedMs,
    byteLen: document.byteLen, contentHash: document.contentHash, updated: Date.now(), revision: crypto.randomUUID(),
  };
  return changeDrafts((store) => { store.put(draft); });
}

export function clearOwnDraft(path: string, owner: string): Promise<void> {
  return changeDrafts((store) => { store.delete([path, owner]); });
}

/** A different process may have edited the same recovery copy since it was offered. */
export function discardDraft(draft: Draft): Promise<void> {
  return changeDrafts((store) => {
    const key = [draft.path, draft.owner];
    const read = store.get(key);
    read.onsuccess = () => {
      if ((read.result as Draft | undefined)?.revision === draft.revision) store.delete(key);
    };
  });
}
