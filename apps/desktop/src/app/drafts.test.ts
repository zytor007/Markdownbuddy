import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';

import { clearOwnDraft, discardDraft, readDraft, readTrialDraft, saveDraft, saveTrialDraft, trialDraftPath } from './drafts.ts';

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
  assert.equal(await readDraft('/a.md', 'window-b', 'saved'), null,
    'older orphaned copies are retired when the newest version is offered');
  await clearOwnDraft('/a.md', 'window-b');
  assert.equal(await readDraft('/a.md', 'new', 'saved'), null,
    'consuming the newest copy must not let an older stale snapshot reappear');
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

test('a live window suppresses older orphaned recovery copies for the same path', async (t) => {
  const clock = t.mock.method(Date, 'now', () => 10);
  const path = '/live-over-orphan.md';
  await saveDraft(snapshot(path, 'older orphan'), 'closed-window');
  clock.mock.mockImplementation(() => 20);
  await saveDraft(snapshot(path, 'live edit'), 'active-window');
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (name: string, _options: LockOptions, check: LockGrantedCallback<boolean>) =>
      check(name === 'markdownbuddy-draft:active-window' ? { name } as Lock : null),
  } });
  try {
    assert.equal(await readDraft(path, 'new-window', 'disk'), null,
      'an older closed-window copy must not be offered ahead of a live editor');
  } finally {
    if (original) Object.defineProperty(navigator, 'locks', original);
    else Reflect.deleteProperty(navigator, 'locks');
  }
  const recovered = await readDraft(path, 'new-window', 'disk');
  assert.equal(recovered?.text, 'live edit');
  await discardDraft(recovered!);
  assert.equal(await readDraft(path, 'new-window', 'disk'), null,
    'older orphaned copies must not reappear after the newest recovery is consumed');
});

test('recovery metadata includes the exact content hash when available', async () => {
  await saveDraft(snapshot('/hash.md', 'draft text'), 'hash-owner');
  const draft = await readDraft('/hash.md', 'different-owner', 'disk');
  assert.equal(draft?.contentHash, 'initial');
});

test('a later snapshot wins when multiple writes are queued for the same owner', async () => {
  const first = saveDraft(snapshot('/race.md', 'older'), 'same-window');
  const latest = saveDraft(snapshot('/race.md', 'newest'), 'same-window');
  await Promise.all([first, latest]);
  assert.equal((await readDraft('/race.md', 'reader', 'disk'))?.text, 'newest');
});

test('clearing a pending draft prevents its earlier write from returning', async () => {
  const write = saveDraft(snapshot('/clear-race.md', 'stale'), 'same-window');
  const clear = clearOwnDraft('/clear-race.md', 'same-window');
  await Promise.all([write, clear]);
  assert.equal(await readDraft('/clear-race.md', 'reader', 'disk'), null);
});

test('a new edit queued after cleanup remains recoverable', async () => {
  const path = '/edit-after-clear.md';
  await saveDraft(snapshot(path, 'older'), 'same-window');
  const clear = clearOwnDraft(path, 'same-window');
  const write = saveDraft(snapshot(path, 'latest'), 'same-window');
  await Promise.all([clear, write]);
  assert.equal((await readDraft(path, 'reader', 'disk'))?.text, 'latest');
});

test('welcome trials have separate language keys and recover without saving the sample', async () => {
  assert.notEqual(trialDraftPath('zh-CN'), trialDraftPath('en-US'));
  await saveTrialDraft('zh-CN', '# 中文修改', 'window-zh');
  await saveTrialDraft('en-US', '# English edit', 'window-en');
  assert.equal((await readTrialDraft('zh-CN', 'next-window', '# 中文样例'))?.text, '# 中文修改');
  assert.equal((await readTrialDraft('en-US', 'next-window', '# English sample'))?.text, '# English edit');
  assert.equal(await readTrialDraft('zh-CN', 'next-window', '# 中文修改'), null);
});

test('opening a recovery prompt does not delete the other window’s independent edits', async t => {
  const now = t.mock.method(Date, 'now', () => 1);
  const path = '/two-crashes.md';
  await saveDraft(snapshot(path, 'independent A'), 'a');
  now.mock.mockImplementation(() => 2);
  await saveDraft(snapshot(path, 'independent B'), 'b');
  const chosen = await readDraft(path, 'next', 'disk');
  assert.equal(chosen?.text, 'independent B');
  await discardDraft(chosen);
  const db = await new Promise<IDBDatabase>(resolve => {
    const request = indexedDB.open('markdownbuddy-drafts');
    request.onsuccess = () => resolve(request.result);
  });
  const rows = await new Promise<{ text: string }[]>(resolve => {
    const request = db.transaction('drafts').objectStore('drafts').index('path').getAll(path);
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  assert.deepEqual(rows.map(row => row.text), ['independent A']);
});

test('a committed short edit can be replayed before the first checkpoint', async () => {
  const path = '/initial-journal.md';
  const disk = '水'.repeat(40000);
  await saveDraft(snapshot(path, '湖' + disk), 'writer', undefined, {
    edits: [[0, 0, '湖']], before: disk.length, clean: true, failed: () => assert.fail(),
  });
  assert.equal((await readDraft(path, 'reader', disk, 'initial'))?.text, '湖' + disk);
  await clearOwnDraft(path, 'writer');
});

test('interrupted checkpoint never becomes a dependency for subsequent writes', async t => {
  const path = '/failed-checkpoint.md';
  const disk = '水'.repeat(40000);
  const put = IDBObjectStore.prototype.put;
  const fault = t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: unknown) {
    this.transaction.abort();
    return put.call(this, value);
  });
  await assert.rejects(saveDraft(snapshot(path, 'a' + disk), 'writer'));
  fault.mock.restore();
  await saveDraft(snapshot(path, 'ba' + disk), 'writer', undefined, {
    edits: [[0, 0, 'b']], before: disk.length + 1, clean: false, failed: () => assert.fail(),
  });
  assert.equal((await readDraft(path, 'reader', 'outside edit', 'changed'))?.text, 'ba' + disk);
  await clearOwnDraft(path, 'writer');
});

test('one unreplayable tail cannot hide an independent valid draft', async t => {
  const clock = t.mock.method(Date, 'now', () => 100);
  const path = '/changed-base.md';
  const disk = '稿'.repeat(42000);
  await saveDraft(snapshot(path, 'other'), 'second');
  clock.mock.mockImplementation(() => 200);
  await saveDraft(snapshot(path, disk + '甲'), 'first', undefined, {
    edits: [[disk.length, disk.length, '甲']], before: disk.length, clean: true, failed: () => assert.fail(),
  });
  assert.equal((await readDraft(path, 'reader', 'different', 'changed'))?.text, 'other');
  assert.equal((await readDraft(path, 'reader', disk, 'initial'))?.text, disk + '甲');
  await clearOwnDraft(path, 'first');
  await clearOwnDraft(path, 'second');
});

test('clearing a journal cancels its scheduled checkpoint', async () => {
  const path = '/undo.md';
  const disk = '水'.repeat(40000);
  await saveDraft(snapshot(path, disk + '!'), 'writer', undefined, {
    edits: [[disk.length, disk.length, '!']], before: disk.length, clean: true, failed: () => assert.fail(),
  });
  await clearOwnDraft(path, 'writer');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(await readDraft(path, 'reader', disk, 'initial'), null);
});

test('fast undo cancels a full clone but each dirty revision is immediately journalled', async t => {
  const path = '/journal-burst.md';
  const disk = '# 水🪶\n'.repeat(100000);
  const puts: { units: number; steps: number }[] = [];
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value: {
    text: string; steps?: unknown[];
  }) {
    puts.push({ units: value.text.length, steps: value.steps?.length ?? 0 });
    return put.call(this, value);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (let i = 0; i < 2; i++) {
    await saveDraft(snapshot(path, 'x' + disk.slice(1)), 'writer', undefined, {
      edits: [[0, 1, 'x']], before: disk.length, clean: true, failed: () => assert.fail(),
    });
    t.mock.timers.tick(100);
    await clearOwnDraft(path, 'writer');
  }
  t.mock.timers.tick(1000);
  assert.equal(await readDraft(path, 'next', disk, 'initial'), null);
  assert.deepEqual(puts, [{ units: 0, steps: 1 }, { units: 0, steps: 1 }]);
});

test('dirty edits survive compaction and a disk change, with no lost intermediate step', async t => {
  const path = '/journal-persist.md';
  const disk = '水'.repeat(42000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await saveDraft(snapshot(path, '首' + disk), 'writer', undefined, {
    edits: [[0, 0, '首']], before: disk.length, clean: true, failed: () => assert.fail(),
  });
  t.mock.timers.tick(350);
  await saveDraft(snapshot(path, '首' + disk + '末🪶'), 'writer', undefined, {
    edits: [[disk.length + 1, disk.length + 1, '末🪶']], before: disk.length + 1, clean: false, failed: () => assert.fail(),
  });
  t.mock.timers.tick(150);
  const draft = await readDraft(path, 'reader', 'outside edit', 'changed');
  assert.equal(draft?.text, '首' + disk + '末🪶');
  assert.equal(draft.contentHash, 'initial');
  await clearOwnDraft(path, 'writer');
});
