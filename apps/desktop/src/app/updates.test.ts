import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createUpdater, lastAttempt, UPDATE_DAY, UPDATE_DELAY } from './updates.ts';
import { formatUpdateDate } from './format.ts';
import { setLanguage } from '../locales/i18n.ts';
import type { Offer, updateApi } from '../ipc/index.ts';

const offer: Offer = { rid: 17, version: '1.2.3', date: '2026-12-23T02:00:00Z', exitsOnInstall: false };
const original = new Map<string, PropertyDescriptor | undefined>();
function setup(t: TestContext, patch: Partial<typeof updateApi> = {}) {
  const data = new Map<string, string>();
  const calls: string[] = [];
  const events = new EventTarget();
  let blocked = false;
  let offline = false;
  let quota = false;
  let wait = 0;
  const replacements = {
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem(key: string, value: string) {
        if (quota) throw new Error('quota');
        data.set(key, value);
      },
    },
    navigator: { get onLine() { return !offline; } },
    window: Object.assign(events, {
      setTimeout(_fn: () => void, delay: number) { wait = delay; return 1; },
      clearTimeout() { wait = -1; },
    }),
  };
  for (const [key, value] of Object.entries(replacements)) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  const controller = createUpdater({
    async check() { calls.push('check'); return offer; },
    async download(id, progress) { calls.push('download ' + id); progress({ bytes: 70, total: null }); return 25; },
    async install(id) { calls.push('install ' + id); },
    async close(id) { calls.push('close ' + id); },
    async restart() { calls.push('restart'); },
    async notes(version) { calls.push('notes ' + version); },
    ...patch,
  }, () => blocked);
  const stop = controller.start();
  t.after(() => {
    stop();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return {
    ...controller, get: controller.state.getState, calls, stop, data, wait: () => wait,
    block: (value: boolean) => { blocked = value; },
    offline: (value: boolean) => { offline = value; },
    quota: () => { quota = true; },
  };
}

test('invalid or future check times do not suppress a fresh check', () => {
  for (const input of [null, '', 'future', '-1', '2.5', '99999', 'Infinity']) assert.equal(lastAttempt(input, 99), 0);
  assert.equal(lastAttempt('98', 99), 98);
});

test('delay, cooldown and manual override use one attempt clock', async t => {
  const c = setup(t);
  assert.ok(c.wait() > UPDATE_DELAY - 200 && c.wait() <= UPDATE_DELAY);
  await c.check(true);
  assert.deepEqual(c.calls, []);
  await c.check();
  assert.ok(c.wait() > UPDATE_DAY - 200 && c.wait() <= UPDATE_DAY);
  await c.check(true);
  assert.deepEqual(c.calls, ['check']);
  c.setAuto(false);
  assert.equal(c.wait(), -1);
  await c.check();
  assert.deepEqual(c.calls, ['check', 'close 17', 'check']);
  assert.equal(c.get().auto, false);
});

test('offline does not consume a request, quota failure stops scheduling', async t => {
  const c = setup(t);
  c.offline(true);
  await c.check();
  assert.equal(c.get().error, 'offline');
  assert.equal(c.data.size, 0);
  c.offline(false);
  c.quota();
  await c.check();
  assert.equal(c.get().persistent, false);
  assert.equal(c.get().auto, false);
  assert.deepEqual(c.calls, ['check']);
});

test('concurrent checks coalesce and a late offer is disposed after unmount', async t => {
  let resolveOffer: (offer: Offer) => void = () => {};
  const pending = new Promise<Offer>(resolve => { resolveOffer = resolve; });
  let count = 0;
  const c = setup(t, { check() { count++; return pending; } });
  const first = c.check();
  await c.check();
  c.stop();
  resolveOffer(offer);
  await first;
  assert.equal(count, 1);
  assert.equal(c.get().offer, null);
  assert.deepEqual(c.calls, ['close 17']);
});

test('dirty checks are repeated at every explicit boundary and restarts are opt-in', async t => {
  const c = setup(t);
  await c.check();
  c.block(true);
  await c.download();
  assert.deepEqual(c.calls, ['check']);
  c.block(false);
  await c.download();
  assert.equal(c.get().phase, 'ready');
  assert.deepEqual(c.get().progress, { bytes: 70, total: null });
  c.block(true);
  await c.install();
  assert.equal(c.get().phase, 'ready');
  c.block(false);
  await Promise.all([c.install(), c.install()]);
  assert.equal(c.get().phase, 'installed');
  c.dismiss();
  c.block(true);
  await c.restart();
  await c.check();
  assert.deepEqual(c.calls, ['check', 'download 17', 'install 25', 'close 17']);
  c.block(false);
  await Promise.all([c.restart(), c.restart()]);
  assert.deepEqual(c.calls.slice(4), ['restart']);
});

test('cancel releases verified bytes and invalidates the install action', async t => {
  const c = setup(t);
  await c.check();
  await c.download();
  c.cancel();
  await c.install();
  assert.equal(c.get().error, 'cancelled');
  assert.deepEqual(c.calls, ['check', 'download 17', 'close 25']);
});

test('a rejected signature can never reach installation or restart', async t => {
  const c = setup(t, { async download() { throw 'signature'; } });
  await c.check();
  await c.download();
  await c.install();
  await c.restart();
  assert.equal(c.get().error, 'signature');
  assert.deepEqual(c.calls, ['check', 'close 17']);
});

test('errors use stable categories and never expose raw paths', async t => {
  const c = setup(t, { async check() { throw new Error('/private/path'); } });
  await c.check();
  assert.equal(c.get().error, 'network');
  assert.equal(c.get().banner, false);
  assert.ok(!JSON.stringify(c.get()).includes('/private'));
});

test('release date and attempt time follow language and handle malformed dates', () => {
  assert.equal(formatUpdateDate('invalid'), null);
  for (const tag of ['en-US', 'zh-CN'] as const) {
    setLanguage(tag);
    assert.equal(formatUpdateDate(1798000000000, true),
      new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }).format(1798000000000));
  }
});
