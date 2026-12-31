// One record per document and running window. Independent editors can recover
// their own unsaved text without overwriting another window's recovery copy.
import type { DocumentSnapshot } from '../ipc/types.ts';
import type { LanguageChoice } from '../locales/languages.ts';

import { MAX_DRAFT_JOURNAL_UNITS, MAX_DRAFT_JOURNAL_STEPS, MAX_DRAFT_SINGLE_EDIT_ESTIMATE, replay, stage, staged, nativeEntries, retire, type Edit, type Entry, type Tail } from './draftJournal.ts';

export interface Draft {
  readonly sequence?: number;
  readonly path: string;
  readonly owner: string;
  readonly revision: string;
  /** Other revisions are selectable, but never promoted as the latest after it is consumed. */
  readonly reviewOnly?: boolean;
  readonly updated: number;
  readonly text: string;
  readonly modifiedMs: number;
  readonly byteLen: number;
  /** 早期草稿没有摘要，仍按大小和时间判断。 */
  readonly contentHash?: string;
}

let database: Promise<IDBDatabase> | undefined;
let owner: Promise<string> | undefined;
let ownerController: AbortController | undefined;
const lockPrefix = 'markdownbuddy-draft:';
let sequence = 0;
// Write the strict journal and both crash bridges on every change. Give a
// small edit the same bounded compaction interval even on its first stroke.
// An undo to disk can then cancel the expensive whole-document clone.
const CHECKPOINT_MS = 500;
const heads = new Map<string, string | Tail>();
const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; flush: () => void }>();
function stop(key: string) {
  clearTimeout(pending.get(key)?.timer);
  pending.delete(key);
}
export function flushDrafts() {
  for (const item of pending.values()) item.flush();
}


/** A virtual key keeps the bilingual welcome samples separate from real paths. */
export function trialDraftPath(language: LanguageChoice): string {
  return `markdownbuddy-trial://${language}`;
}

export async function readTrialDraft(language: LanguageChoice, currentOwner: string, defaultText: string): Promise<Draft | null> {
  return (await listDrafts(trialDraftPath(language), currentOwner, defaultText))[0] ?? null;
}

/** A reload can briefly overlap the previous page's lock. */
export async function listDrafts(path: string, currentOwner: string, diskText: string, diskHash?: string): Promise<Draft[]> {
  for (const delay of [0, 100, 300, 700, 1400]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const result = await readDraftState(path, currentOwner, diskText, false, diskHash);
    if (!result.blocked || result.copies.length) return result.copies;
  }
  return [];
}

/** Wait for live owners without repeatedly deserializing large draft bodies.
 * Lock requests are cancelled when the tab changes. On WebViews without locks,
 * probe only the outstanding owners, and never consume a timed-out source. */
export function watchDrafts(path: string, diskText: string,
  receive: (copies: Draft[]) => void, failed: (error: unknown) => void, diskHash?: string): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function scan() {
    if (pending || signal.aborted) return;
    pending = true;
    try {
      const id = await windowDraftOwner();
      const { copies, waiting, incomplete, writeError } = await readDraftState(path, id, diskText, false, diskHash);
      if (signal.aborted) return;
      receive(copies);
      if (writeError) failed(writeError);
      else if (incomplete) failed(new Error('Draft journal base changed'));
      if (!waiting.length) return;
      if (!navigator.locks) {
        const probe = async () => {
          if (signal.aborted) return;
          const live = await Promise.all(waiting.map(isLive));
          if (signal.aborted) return;
          if (live.every(Boolean)) schedule();
          else void scan();
        };
        const schedule = () => { timer = setTimeout(() => void probe().catch(failed), 1500); };
        schedule();
        return;
      }
      const turn = new AbortController();
      const cancel = () => turn.abort();
      signal.addEventListener('abort', cancel);
      try {
        await Promise.race(waiting.map(key => navigator.locks.request(lockPrefix + key,
          { mode: 'shared', signal: turn.signal }, () => undefined)));
      } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
      }
      timer = setTimeout(() => void scan(), 0);
    } catch (error) {
      if (!signal.aborted) failed(error);
    } finally { pending = false; }
  }
  void scan();
  return () => { controller.abort(); clearTimeout(timer); };
}

let channel: BroadcastChannel | undefined;
function announceOwner(id: string) {
  if (typeof BroadcastChannel !== 'function') return;
  try {
    channel = new BroadcastChannel('markdownbuddy-drafts:presence');
    channel.onmessage = ({ data }) => {
      if (data?.ask === id) channel?.postMessage({ alive: id, token: data.token });
    };
  } catch { /* A restricted WebView can still write its own draft. */ }
}

async function isLive(id: string): Promise<boolean> {
  const locks = navigator.locks;
  if (locks) return locks.request(lockPrefix + id, { ifAvailable: true }, lock => !lock);
  const bus = channel;
  if (!bus) return false;
  const token = crypto.randomUUID();
  return new Promise(resolve => {
    const finish = (alive: boolean) => {
      clearTimeout(timer);
      bus.removeEventListener('message', check);
      resolve(alive);
    };
    const check = ({ data }: MessageEvent) => {
      if (data?.alive === id && data.token === token) finish(true);
    };
    const timer = setTimeout(() => finish(false), 180);
    bus.addEventListener('message', check);
    bus.postMessage({ ask: id, token });
  });
}

export function saveTrialDraft(language: LanguageChoice, text: string, currentOwner: string, source?: Draft): Promise<void> {
  return saveDraft({
    path: trialDraftPath(language),
    text,
    modifiedMs: 0,
    byteLen: new TextEncoder().encode(text).length,
  }, currentOwner, source);
}

/** The WebView releases this lock when the window closes or its process dies. */
export function windowDraftOwner(): Promise<string> {
  if (owner) return owner;
  const id = crypto.randomUUID();
  announceOwner(id);
  const locks = navigator.locks;
  if (!locks) return (owner = Promise.resolve(id));
  const controller = new AbortController();
  ownerController = controller;
  const releaseWhenLeaving = (event: PageTransitionEvent) => {
    // A page entering the back-forward cache is still a live editor. Other
    // windows must keep treating its recovery copy as owned until it closes.
    if (!event.persisted) controller.abort();
  };
  window.addEventListener('pagehide', releaseWhenLeaving, { once: true });
  owner = new Promise<string>((resolve, reject) => {
    void locks.request(lockPrefix + id, { signal: controller.signal }, () => {
      resolve(id);
      return new Promise<void>(() => {});
    }).catch(reject);
  }).catch((error: unknown) => {
    window.removeEventListener('pagehide', releaseWhenLeaving);
    if (ownerController === controller) {
      owner = undefined;
      ownerController = undefined;
    }
    throw error;
  });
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

type Guard = (write: () => void) => void;

async function changeDrafts(operation: (store: IDBObjectStore, guard: Guard) => void): Promise<void> {
  const db = await openDrafts();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Draft transaction aborted'));
    // A synchronous put() exception inside onsuccess occurs after the initial
    // operation has returned. Preserve its DOMException and roll back all writes.
    const guard: Guard = write => {
      try { write(); }
      catch (error) { reject(error); tx.abort(); }
    };
    guard(() => operation(tx.objectStore('drafts'), guard));
  });
}

export async function readDraft(path: string, owner: string, diskText: string, diskHash?: string): Promise<Draft | null> {
  const result = await readDraftState(path, owner, diskText, true, diskHash);
  if (result.blocked) return null;
  // Single-version clients may only propose the newest version. The chooser
  // exposes every independent revision, including earlier alternatives.
  const [latest] = result.copies;
  return latest && !latest.reviewOnly ? latest : null;
}

// V1 readers use an exact string path. Array keys occupy a disjoint key
// space in the same store, allowing an atomic checkpoint without a DB upgrade.
async function readDraftState(path: string, owner: string, diskText: string, single = true, diskHash?: string) {
  const db = await openDrafts();
  const [records, tails] = await new Promise<[Draft[], Tail[]]>((resolve, reject) => {
    const tx = db.transaction('drafts');
    const index = tx.objectStore('drafts').index('path');
    const full = index.getAll(path);
    const delta = index.getAll([path]);
    tx.oncomplete = () => resolve([full.result, delta.result.map(row => ({ ...row, path }))]);
    tx.onabort = () => reject(tx.error);
  });
  let incomplete = false;
  let writeError: unknown;
  const damaged = () => { incomplete = true; };
  const native = await nativeEntries(path, damaged);
  const snapshots = new Map(records.map(row => [row.owner, row]));
  const updates = new Map<string, Entry>();
  for (const row of [...tails, ...native, ...staged(path, damaged)]) {
    if ((updates.get(row.owner)?.sequence ?? 0) < (row.sequence ?? 0)) updates.set(row.owner, row);
  }
  const ids = new Set([...snapshots.keys(), ...updates.keys()]);
  ids.delete(owner);
  const waiting: string[] = [];
  await Promise.all([...ids].map(async id => {
    if (await isLive(id)) { waiting.push(id); return; }
    const row = updates.get(id);
    if (!row) return;
    const old = snapshots.get(id);
    if (old && (old.sequence ?? 0) >= (row.sequence ?? 0)) {
      retire(path, id, old.sequence!);
      return;
    }
    const recovered = 'steps' in row ? replay(row, old, diskText, diskHash) : row;
    if (!recovered) { incomplete = true; return; }
    snapshots.set(id, recovered);
    // CAS against both records. A second reader may already have consumed
    // this version, or a suspended window may have resumed writing.
    const priorTail = tails.find(t => t.owner === id);
    let replaced = false;
    await changeDrafts((store, guard) => {
      const current = store.get([path, id]);
      const delta = store.get([[path], id]);
      delta.onsuccess = () => guard(() => {
        if (current.result?.revision !== old?.revision || delta.result?.revision !== priorTail?.revision) return;
        store.put(recovered);
        replaced = true;
        store.delete([[path], id]);
      });
    }).then(() => { if (replaced) retire(path, id, row.sequence!); }, error => {
      // Keep the readable handoff and offer it alongside the storage warning.
      writeError ??= error;
    });
  }));
  const others = [...snapshots.values()].filter(copy => copy.owner !== owner);
  const live = others.map(copy => waiting.includes(copy.owner));
  if (single && waiting.length) return { incomplete, writeError, copies: [], blocked: true, waiting };
  const copies = others.filter((copy, i) => !live[i] && copy.text !== diskText)
    .sort((a, b) => b.updated - a.updated || a.revision.localeCompare(b.revision));
  // A matching disk copy may be a writer that was suspended mid-save. Keep
  // the bytes, but don't advertise it automatically after later disk changes.
  if (!single) return { incomplete, writeError, copies, blocked: waiting.length > 0, waiting };
  const alternatives = others.filter(d => d !== copies[0] && !d.reviewOnly);
  if (alternatives.length) await changeDrafts((store, guard) => {
    for (const draft of alternatives) {
      const read = store.get([draft.path, draft.owner]);
      read.onsuccess = () => guard(() => {
        if (read.result?.revision === draft.revision) store.put({ ...draft, reviewOnly: true });
      });
    }
  }).catch(() => { /* An optional legacy hint must never block recovery on a full volume. */ });
  return { incomplete, writeError, copies, blocked: false, waiting };
}

type Snapshot = Pick<DocumentSnapshot, 'path' | 'text' | 'modifiedMs' | 'byteLen'> & { readonly contentHash?: string };
type Change = { edits: Edit[]; before: number; clean: boolean; failed: (error: unknown) => void };

// Store transactions are enqueued in call order, including clear and discard.
// A checkpoint never erases a later edit. Only oncomplete retires the bridge.
function checkpoint(draft: Draft, source?: Draft) {
  const { path, owner } = draft;
  return changeDrafts(store => {
    store.put(draft);
    store.delete([[path], owner]);
    if (source && source.path === path && source.text === draft.text && source.owner !== owner && navigator.locks) {
      deleteRevision(store, source);
    }
  }).then(() => retire(path, owner, draft.sequence!));
}

export function saveDraft(document: Snapshot, owner: string, source?: Draft, change?: Change): Promise<void> {
  const { path, modifiedMs, byteLen, contentHash, text } = document;
  const key = JSON.stringify([path, owner]);
  const fields = { path, owner, modifiedMs, byteLen, ...(contentHash === undefined ? {} : { contentHash }),
    sequence: ++sequence, revision: crypto.randomUUID(), updated: Date.now() };
  const headBefore = heads.get(key);
  const previous = typeof headBefore === 'string' && headBefore.startsWith('pending:') ? undefined : headBefore;
  const draft: Draft = { ...fields, text };
  // Small documents keep their first full copy. Thereafter adjacent typing
  // shares one step until a checkpoint is queued, regardless of draft size.
  if (!source && change && contentHash && (change.clean ? text.length > MAX_DRAFT_JOURNAL_UNITS : previous)) {
    const head = change.clean ? undefined : previous ?? undefined;
    const steps = typeof head === 'object' ? head.steps.slice() : [];
    const step = { revision: fields.revision, before: change.before, after: text.length, edits: change.edits };
    const last = steps.at(-1);
    const a = last?.edits[0];
    const b = step.edits[0];
    if (pending.has(key) && last && last.edits.length === 1 && step.edits.length === 1 &&
        a && b && a[0] === a[1] && b[0] === b[1] && a[0] + a[2].length === b[0] &&
        last.after === step.before && a[2].length + b[2].length < MAX_DRAFT_JOURNAL_UNITS) {
      steps.pop();
      step.before = last.before;
      step.edits = [[a[0], a[1], a[2] + b[2]]];
    }
    const tail: Tail = { ...fields, base: typeof head === 'object' ? head.base : head ?? null, steps: [...steps, step] };
    const size = tail.steps.reduce((n, s) => n + s.edits.reduce((m, e) => m + e[2].length + 32, 0), 0);
    const latestSize = step.edits.reduce((n, edit) => n + edit[2].length + 32, 0);
    // One paste can exceed the normal cumulative budget. When the
    // insertion itself is bounded, hand off the edit before compacting.
    const bulk = size > MAX_DRAFT_JOURNAL_UNITS && size <= MAX_DRAFT_SINGLE_EDIT_ESTIMATE;
    if ((size <= MAX_DRAFT_JOURNAL_UNITS || bulk) &&
        latestSize <= MAX_DRAFT_SINGLE_EDIT_ESTIMATE &&
        tail.steps.length <= MAX_DRAFT_JOURNAL_STEPS) {
      heads.set(key, tail);
      stage(tail);
      const flush = () => {
        stop(key);
        // A later change may already have been queued before oncomplete.
        // Keep its cumulative steps until the base is known to be durable.
        void checkpoint(draft).then(() => {
          const current = heads.get(key);
          if (current === tail) heads.set(key, fields.revision);
        }, change.failed);
      };
      if (bulk) stop(key);
      const timer = pending.get(key)?.timer ?? setTimeout(() => pending.get(key)?.flush(), bulk ? 24 : CHECKPOINT_MS);
      pending.set(key, { timer, flush });
      return changeDrafts(store => { store.put({ ...tail, path: [path], text: '' }); })
        .then(() => retire(path, owner, fields.sequence));
    }
    // Prefer a bounded series of fragments of the actual edit, even when
    // the accumulated journal must now be compacted into a full snapshot.
    stage(tail);
    stop(key);
    heads.set(key, tail);
    return checkpoint(draft).then(() => {
      if (heads.get(key) === tail) heads.set(key, fields.revision);
    });
  }
  stop(key);
  // Do not reference an uncommitted snapshot from later deltas. A failed
  // replacement (including quota errors) must force another full write.
  const writing = 'pending:' + fields.revision;
  heads.set(key, writing);
  // During a restore the source revision itself is the durable handoff.
  // Staging the same text under a new owner before the transfer commits
  // creates two recovery offers if the renderer dies at that instant.
  if (!source || source.text !== text) stage(draft);
  return checkpoint(draft, source).then(() => {
    if (heads.get(key) === writing) heads.set(key, fields.revision);
  }, error => {
    if (heads.get(key) === writing) heads.delete(key);
    throw error;
  });
}

export function clearOwnDraft(path: string, owner: string): Promise<void> {
  const key = JSON.stringify([path, owner]);
  stop(key);
  heads.delete(key);
  const current = ++sequence;
  return changeDrafts(store => {
    store.delete([path, owner]);
    store.delete([[path], owner]);
  }).then(() => retire(path, owner, current));
}

/** A different process may have edited the same recovery copy since it was offered. */
export function discardDraft(draft: Draft): Promise<void> {
  return changeDrafts(store => deleteRevision(store, draft));
}

function deleteRevision(store: IDBObjectStore, draft: Draft) {
  const key = [draft.path, draft.owner];
  const read = store.get(key);
  read.onsuccess = () => {
    if ((read.result as Draft | undefined)?.revision === draft.revision) store.delete(key);
  };
}
