import { recoveryHandoff } from '../ipc/index.ts';
import type { ChangeSet } from '@codemirror/state';
import type { Draft } from './drafts.ts';

/** Limits shared by the browser journal and the native crash handoff. */
export const MAX_DRAFT_JOURNAL_UNITS = 32_768;
export const MAX_DRAFT_JOURNAL_STEPS = 64;
export const MAX_DRAFT_SINGLE_EDIT_ESTIMATE = 60_000;
export const MAX_DRAFT_HANDOFF_UNITS = 65_536;
export const MAX_DRAFT_HANDOFF_BYTES = 256 * 1024;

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
  if (!Array.isArray(steps) || !steps.length || !Number.isSafeInteger(tail.sequence) ||
      (base !== null && typeof base !== 'string') ||
      steps.some(s => !s || typeof s.revision !== 'string' || !Array.isArray(s.edits) ||
        !s.edits.length || s.edits.some(e => !Array.isArray(e) || e.length !== 3)) ||
      new Set(steps.map(s => s.revision)).size !== steps.length ||
      (checkpoint && (checkpoint.path !== tail.path || checkpoint.owner !== tail.owner))) return null;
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
function stageNative(entry: Entry, records: string[]) {
  const id = key(entry.path, entry.owner);
  const writes = inFlight.get(id) ?? new Map<number, Promise<unknown>>();
  inFlight.set(id, writes);
  const sequence = entry.sequence!;
  const writing = Promise.allSettled(records.map(json => recoveryHandoff({ action: 'stage', json })));
  writes.set(sequence, writing);
  void writing.finally(() => {
    writes.delete(sequence);
    if (writes.size === 0) inFlight.delete(id);
  });
}

// A fragment never occupies the legacy key. Commit its manifest last so that
// quota failures leave the previous handoff readable. The native directory
// uses the same records and may return them in arbitrary order.
const fragmentPrefix = 'markdownbuddy:fragment:';
interface Manifest {
  path: string; owner: string; sequence: number; revision: string;
  parts: number; checksum: number;
}
interface Fragment extends Manifest { part: number; data: string }
function fragmentKey(row: Manifest, part: number) {
  return fragmentPrefix + JSON.stringify([row.path, row.owner, row.sequence, row.revision, part]);
}

// Non-cryptographic corruption check over UTF-16, including unpaired units.
function checksum(json: string) {
  let value = 2166136261;
  for (let i = 0; i < json.length; ++i) value = Math.imul(value ^ json.charCodeAt(i), 16777619);
  return value >>> 0;
}

function split(entry: Entry, json: string): [string, string[]] {
  if (json.length <= MAX_DRAFT_HANDOFF_UNITS) return [json, []];
  const { path, owner, sequence, revision } = entry;
  const data: string[] = [];
  // JSON is already escaped. Quoting it again expands at most twofold.
  const room = MAX_DRAFT_HANDOFF_UNITS - JSON.stringify({ path, owner, revision }).length - 256;
  if (room < 4) throw new Error('Invalid handoff path');
  for (let i = 0; i < json.length;) {
    let end = Math.min(json.length, i + Math.floor(room / 2));
    const last = json.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) --end;
    data.push(json.slice(i, end));
    i = end;
  }
  const header: Manifest = { path, owner, revision, sequence: sequence!, parts: data.length, checksum: checksum(json) };
  return [JSON.stringify(header), data.map((data, part) => JSON.stringify({ ...header, part, data }))];
}

function parse(json: string | null) {
  try { return json ? JSON.parse(json) : null; } catch { return null; }
}

function decode(path: string, row: Entry | Manifest | null, part: (m: Manifest, i: number) => Fragment | null): Entry | null {
  if (!row || typeof row !== 'object' || row.path !== path || typeof row.owner !== 'string' ||
      typeof row.revision !== 'string' || !Number.isSafeInteger(row.sequence) || row.sequence! < 1) return null;
  if ('parts' in row) {
    if ('part' in row || !Number.isSafeInteger(row.parts) || row.parts <= 0) return null;
    const data: string[] = [];
    for (let i = 0; i < row.parts; ++i) {
      const f = part(row, i);
      if (!f || f.part !== i || f.parts !== row.parts || typeof f.data !== 'string' ||
          f.checksum !== row.checksum || fragmentKey(f, i) !== fragmentKey(row, i)) return null;
      data.push(f.data);
    }
    const json = data.join('');
    if (checksum(json) !== row.checksum) return null;
    const body = parse(json);
    if (!body || typeof body !== 'object' || 'parts' in body || fragmentKey(body, 0) !== fragmentKey(row, 0)) return null;
    return decode(path, body, part);
  }
  return Number.isFinite(row.updated) && ('steps' in row ? Array.isArray(row.steps) : typeof row.text === 'string') ? row : null;
}

export async function nativeEntries(path: string, damaged?: () => void): Promise<Entry[]> {
  const records = await recoveryHandoff({ action: 'read', path }).catch(() => []);
  const rows = records.map(parse);
  const fragments = new Map<string, Fragment>();
  for (const row of rows) if (row?.part !== undefined) fragments.set(fragmentKey(row, row.part), row);
  const result: Entry[] = [];
  for (const row of rows) {
    if (row?.part !== undefined) continue;
    const entry = decode(path, row, (m, i) => fragments.get(fragmentKey(m, i)) ?? null);
    if (entry) result.push(entry);
    else damaged?.();
  }
  return result;
}

function removeFragments(row: Manifest) {
  if (!Number.isSafeInteger(row?.parts) || row.parts <= 0) return;
  for (let i = 0; i < row.parts; ++i) {
    const id = fragmentKey(row, i);
    if (!localStorage.getItem(id)) break;
    localStorage.removeItem(id);
  }
}

export function stage(entry: Entry) {
  try {
    const [json, parts] = split(entry, JSON.stringify(entry));
    stageNative(entry, [...parts, json]);
    const id = key(entry.path, entry.owner);
    const prior = parse(localStorage.getItem(id));
    if (prior?.sequence >= entry.sequence!) return;
    if (parts.length) {
      const row = parse(json);
      try {
        parts.forEach((data, i) => localStorage.setItem(fragmentKey(row, i), data));
        localStorage.setItem(id, json);
      } catch {
        removeFragments(row);
        return;
      }
    } else localStorage.setItem(id, json);
    if (prior && prior.path === entry.path && prior.owner === entry.owner) removeFragments(prior);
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
    const row = parse(json);
    if (row?.path === path && row.owner === owner && row.sequence <= sequence) {
      localStorage.removeItem(id);
      removeFragments(row);
    }
  } catch { /* Storage can be restricted independently of IndexedDB. */ }
}

export function staged(path: string, damaged?: () => void) {
  const result: Entry[] = [];
  try {
    for (let i = 0; i < localStorage.length; ++i) {
      const id = localStorage.key(i);
      if (!id?.startsWith(prefix)) continue;
      const pair = parse(id.slice(prefix.length));
      if (!Array.isArray(pair) || pair[0] !== path) continue;
      const row = decode(path, parse(localStorage.getItem(id)), (m, n) => parse(localStorage.getItem(fragmentKey(m, n))));
      if (row && id === key(path, row.owner)) result.push(row);
      else damaged?.();
    }
  } catch { /* Leave unreadable records intact. */ }
  return result;
}

// Metadata for the synchronous store notification only. Weak keys prevent
// retaining a closed document, and the renderer never imports the editor.
const edits = new WeakMap<object, Edit[]>();
export function trackEdit(document: { text: string }, before: number, changes: ChangeSet) {
  if (changes.length === before && changes.newLength === document.text.length) {
    edits.set(document, collectEdits(changes));
  }
}
export function editsFor(document: object) {
  const value = edits.get(document);
  edits.delete(document);
  return value;
}
