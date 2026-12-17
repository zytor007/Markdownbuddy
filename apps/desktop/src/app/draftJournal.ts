import { recoveryHandoff } from '../ipc/index.ts';
import type { ChangeSet } from '@codemirror/state';
import type { Draft } from './drafts.ts';

// Each step uses CodeMirror's UTF-16 offsets in the *previous* document.
// Never retain the ChangeSet, its Text slices, the view or a whole editor state.
export type Edit = readonly [from: number, to: number, insert: string];
export interface Step {
  revision: string;
  before: number;
  after: number;
  edits: Edit[];
}
export interface Tail extends Omit<Draft, 'text'> {
  sequence: number;
  base: string | null; // null means the disk version identified by contentHash
  steps: Step[];
}
export type Entry = Draft | Tail;
export function collectEdits(changes: ChangeSet): Edit[] {
  const edits: Edit[] = [];
  changes.iterChanges((from, to, _a, _b, insert) => edits.push([from, to, insert.toString()]));
  return edits;
}

export function replay(tail: Tail, checkpoint: Draft | undefined, disk: string, hash?: string): Draft | null {
  const { steps, base, ...fields } = tail;
  let text: string;
  let start = 0;
  if (checkpoint && (checkpoint.sequence ?? 0) >= tail.sequence) return checkpoint;
  if (checkpoint && (checkpoint.revision === base || steps.some(s => s.revision === checkpoint.revision))) {
    text = checkpoint.text;
    start = steps.findIndex(s => s.revision === checkpoint.revision) + 1;
  } else if (base === null && hash && hash === tail.contentHash) {
    text = disk;
  } else return null;
  if (!steps.length || steps.at(-1)?.revision !== tail.revision) return null;
  for (const step of steps.slice(start)) {
    if (text.length !== step.before) return null;
    const parts: string[] = [];
    let offset = 0;
    for (const [from, to, value] of step.edits) {
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < offset ||
          to < from || to > text.length || typeof value !== 'string') return null;
      parts.push(text.slice(offset, from), value);
      offset = to;
    }
    parts.push(text.slice(offset));
    text = parts.join('');
    if (text.length !== step.after) return null;
  }
  return { ...fields, text };
}

// Bridge the small interval before a strict IndexedDB transaction commits.
// Web Storage is a best-effort handoff to the browser process, never an ack.
const prefix = 'markdownbuddy:pending:';
function key(path: string, owner: string) { return prefix + JSON.stringify([path, owner]); }
const inFlight = new Map<string, Map<number, Promise<unknown>>>();
function stageNative(entry: Entry, json: string) {
  const id = key(entry.path, entry.owner);
  const writes = inFlight.get(id) ?? new Map<number, Promise<unknown>>();
  inFlight.set(id, writes);
  const sequence = entry.sequence!;
  const writing = recoveryHandoff({ action: 'stage', json }).catch(() => undefined);
  writes.set(sequence, writing);
  void writing.finally(() => {
    writes.delete(sequence);
    if (writes.size === 0) inFlight.delete(id);
  });
}

export async function nativeEntries(path: string): Promise<Entry[]> {
  const result: Entry[] = [];
  const records = await recoveryHandoff({ action: 'read', path }).catch(() => []);
  for (const json of records) {
    try {
      const row = JSON.parse(json) as Entry;
      if (row.path === path && Number.isSafeInteger(row.sequence) && typeof row.owner === 'string' &&
          typeof row.revision === 'string' && (('text' in row && typeof row.text === 'string') ||
          ('steps' in row && Array.isArray(row.steps)))) result.push(row);
    } catch { /* Preserve unknown files for manual recovery. */ }
  }
  return result;
}

export function stage(entry: Entry) {
  try {
    if ('text' in entry && entry.text.length > 60000) return;
    const json = JSON.stringify(entry);
    if (json.length <= 65536) {
      stageNative(entry, json);
      localStorage.setItem(key(entry.path, entry.owner), json);
    }
  } catch { /* IndexedDB may still be writable. */ }
}

export function retire(path: string, owner: string, sequence: number) {
  const writes = inFlight.get(key(path, owner));
  const covered = [...(writes ?? [])].filter(([n]) => n <= sequence).map(([, promise]) => promise);
  void Promise.all(covered).then(() => recoveryHandoff({ action: 'retire', path, owner, sequence }))
    .catch(() => { /* A later scan can retire a duplicate using its sequence. */ });
  try {
    const id = key(path, owner);
    const json = localStorage.getItem(id);
    if (json && JSON.parse(json).sequence <= sequence) localStorage.removeItem(id);
  } catch { /* Storage can be restricted independently of IndexedDB. */ }
}

export function staged(path: string) {
  const result: Entry[] = [];
  try {
    for (let i = 0; i < localStorage.length; ++i) {
      const id = localStorage.key(i);
      if (!id?.startsWith(prefix)) continue;
      const row = JSON.parse(localStorage.getItem(id) ?? 'null') as Entry | null;
      if (row?.path === path && id === key(path, row.owner) && Number.isSafeInteger(row.sequence)) result.push(row);
    }
  } catch { /* Leave unreadable records intact. */ }
  return result;
}

// Metadata for the synchronous store notification only. Weak keys prevent
// retaining a closed document, and the renderer never imports the editor.
const edits = new WeakMap<object, Edit[]>();
export function trackEdit(document: { text: string }, before: number, changes: ChangeSet) {
  if (document.text.length > 32768 && changes.length === before && changes.newLength === document.text.length) {
    edits.set(document, collectEdits(changes));
  }
}
export function editsFor(document: object) {
  const value = edits.get(document);
  edits.delete(document);
  return value;
}
