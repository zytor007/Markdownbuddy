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
