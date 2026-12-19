import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChangeSet } from '@codemirror/state';
import { collectEdits, replay, type Tail } from './draftJournal.ts';

function tail(overrides: Partial<Tail> = {}): Tail {
  return {
    path: '/journal.md', owner: 'writer', revision: 'r2', sequence: 2,
    updated: 2, modifiedMs: 1, byteLen: 5, contentHash: 'disk',
    base: null, steps: [{ revision: 'r2', before: 5, after: 7, edits: [[5, 5, 'XY']] }],
    ...overrides,
  };
}
test('collects only compact ranges and preserves UTF-16 text', () => {
  const changes = ChangeSet.of([{ from: 1, to: 2, insert: '🪶' }, { from: 4, insert: '中' }], 5);
  assert.deepEqual(collectEdits(changes), [[1, 2, '🪶'], [4, 4, '中']]);
});
test('replays a journal against its exact disk hash', () => {
  assert.equal(replay(tail(), undefined, 'hello', 'disk')?.text, 'helloXY');
  assert.equal(replay(tail(), undefined, 'hello', 'other'), null);
  assert.equal(replay(tail({ steps: [{ revision: 'r1', before: 5, after: 6, edits: [[5, 5, '!']] }, { revision: 'r2', before: 6, after: 8, edits: [[6, 6, 'XY']] }] }), undefined, 'hello', 'disk')?.text, 'hello!XY');
});
test('replays only the suffix after an acknowledged checkpoint', () => {
  const base = { path: '/journal.md', owner: 'writer', revision: 'r1', sequence: 1, updated: 1, modifiedMs: 1, byteLen: 5, contentHash: 'disk', text: 'hello!' };
  assert.equal(replay(tail({ base: 'r1', steps: [{ revision: 'r1', before: 5, after: 6, edits: [[5, 5, '!']] }, { revision: 'r2', before: 6, after: 8, edits: [[6, 6, 'XY']] }] }), base, 'ignored', 'disk')?.text, 'hello!XY');
});

test('a 36k paste replays at the correct offset without embedding the whole base', () => {
  const disk = '水'.repeat(70000);
  const paste = '粘贴\n湖水。'.repeat(6000);
  const steps = [{ revision: 'r2', before: disk.length, after: disk.length + paste.length, edits: [[7, 7, paste] as const] }];
  const row = tail({ steps });
  assert.equal(replay(row, undefined, disk, 'disk')?.text, disk.slice(0, 7) + paste + disk.slice(7));
  assert.ok(JSON.stringify(row).length < 65536);
});

import { MAX_DRAFT_HANDOFF_BYTES, MAX_DRAFT_HANDOFF_UNITS, stage, staged, retire } from './draftJournal.ts';

function storage(t: import('node:test').TestContext) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const rows = new Map<string, string>();
  const store = {
    get length() { return rows.size; },
    getItem: (id: string) => rows.get(id) ?? null,
    setItem: (id: string, value: string) => { rows.set(id, value); },
    removeItem: (id: string) => rows.delete(id),
    key: (n: number) => [...rows.keys()].reverse()[n] ?? null,
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: store });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return { rows, store };
}

test('fragmented handoff is bounded in UTF-16 and UTF-8, rejects altered or missing parts and isolates owners', t => {
  const { rows } = storage(t);
  const row = { ...tail(), text: '水🪶\n\\"'.repeat(60000) };
  const draft = { path: row.path, text: row.text, revision: row.revision, owner: row.owner,
    updated: row.updated, sequence: row.sequence, modifiedMs: 0, byteLen: 0 };
  stage(draft);
  stage(tail({ owner: 'b' }));
  for (const record of rows.values()) {
    assert.ok(record.length <= MAX_DRAFT_HANDOFF_UNITS);
    assert.ok(Buffer.byteLength(record) <= MAX_DRAFT_HANDOFF_BYTES);
  }
  assert.deepEqual(staged(row.path), [tail({ owner: 'b' }), draft]);
  const fragment = [...rows].find(([id]) => id.includes('fragment:'));
  assert.ok(fragment);
  const [id, data] = fragment;
  rows.set(id, data.replace('水', '湖'));
  assert.deepEqual(staged(row.path), [tail({ owner: 'b' })]);
  rows.delete(id);
  assert.deepEqual(staged(row.path), [tail({ owner: 'b' })]);
  rows.set(id, data);
  retire(row.path, row.owner, 1);
  assert.equal(staged(row.path).length, 2);
  retire(row.path, row.owner, 2);
  assert.equal(rows.size, 1);
});

test('quota before manifest and a corrupt neighbour leave last valid handoff readable', t => {
  const { rows, store } = storage(t);
  stage(tail());
  const write = store.setItem;
  store.setItem = (id, value) => {
    if (id.includes('pending:')) throw new DOMException('full', 'QuotaExceededError');
    write(id, value);
  };
  stage(tail({ sequence: 3, revision: 'r3', steps: [{revision: 'r3', before: 5, after: 90005, edits: [[5, 5, '湖'.repeat(90000)]]}] }));
  assert.equal(rows.size, 1);
  rows.set('markdownbuddy:pending:["/journal.md","other"]', '{');
  let warning = false;
  assert.deepEqual(staged('/journal.md', () => { warning = true; }), [tail()]);
  assert.equal(warning, true);
});

test('invalid steps, duplicates, range overlap and a foreign checkpoint are never replayed', () => {
  const step = tail().steps[0]!;
  for (const steps of [[step, step], [{ ...step, edits: [null] }], [null], [{ ...step, edits: [[1, 3, ''], [2, 4, '']] }]]) {
    assert.equal(replay(tail({ steps: steps as Tail['steps'] }), undefined, 'hello', 'disk'), null);
  }
  assert.equal(replay(tail(), { ...tail(), owner: 'b', text: 'hello' }, 'hello', 'disk'), null);
});
