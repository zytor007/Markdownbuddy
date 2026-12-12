import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';

import { clearOwnDraft, discardDraft, readDraft, saveDraft } from './drafts.ts';

function snapshot(path: string, text: string) {
  return { path, text, modifiedMs: 18, byteLen: 5, contentHash: 'initial' };
}

test('recover the newest foreign copy for this path and preserve each other document', async (t) => {
  const clock = t.mock.method(Date, 'now', () => 10);
  await saveDraft(snapshot('/a.md', 'first'), 'window-a');
  clock.mock.mockImplementation(() => 20);
  await saveDraft(snapshot('/a.md', 'second'), 'window-b');
  await saveDraft(snapshot('/b.md', 'separate'), 'window-b');
  const latest = await readDraft('/a.md', 'new', 'saved');
  assert.equal(latest?.text, 'second');
  assert.equal(latest.modifiedMs, 18);
  assert.equal(latest.byteLen, 5);
  assert.equal((await readDraft('/a.md', 'window-b', 'saved'))?.text, 'first');
  await clearOwnDraft('/a.md', 'window-b');
  assert.equal((await readDraft('/a.md', 'new', 'saved'))?.text, 'first');
  assert.equal((await readDraft('/b.md', 'new', 'saved'))?.text, 'separate');
});

test('a saved copy interrupted before cleanup cannot reappear after a later disk change', async () => {
  await saveDraft(snapshot('/saved.md', ''), 'previous');
  assert.equal(await readDraft('/saved.md', 'new', ''), null);
  assert.equal(await readDraft('/saved.md', 'new', 'external change'), null);
});

test('discarding an offered revision preserves a later edit by the same writer', async () => {
  const path = '/changing.md';
  await saveDraft(snapshot(path, 'first edit'), 'previous');
  const offered = await readDraft(path, 'new', 'disk');
  assert.ok(offered);
  await saveDraft(snapshot(path, 'revised edit'), 'previous');
  await discardDraft(offered);
  const changed = await readDraft(path, 'new', 'disk');
  assert.equal(changed?.text, 'revised edit');
  await discardDraft(changed);
  assert.equal(await readDraft(path, 'new', 'disk'), null);
});

test('another live window keeps its recovery record even if it matches the current disk', async () => {
  const path = '/other-window.md';
  await saveDraft(snapshot(path, 'pending'), 'other');
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (name: string, options: LockOptions, check: LockGrantedCallback<boolean>) => {
      assert.equal(name, 'markdownbuddy-draft:other');
      assert.equal(options.ifAvailable, true);
      return check(null);
    },
  } });
  try {
    assert.equal(await readDraft(path, 'new', 'different'), null);
    assert.equal(await readDraft(path, 'new', 'pending'), null);
  } finally {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else Reflect.deleteProperty(navigator, 'locks');
  }
  assert.equal((await readDraft(path, 'new', 'disk'))?.text, 'pending');
});

test('recovery metadata includes the exact content hash when available', async () => {
  await saveDraft(snapshot('/hash.md', 'draft text'), 'hash-owner');
  const draft = await readDraft('/hash.md', 'different-owner', 'disk');
  assert.equal(draft?.contentHash, 'initial');
});
