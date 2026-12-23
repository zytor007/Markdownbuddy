// Run against the built application with the existing isolated Tauri fixture.
// OUT is an empty evidence directory. SELECT optionally filters the cases.
import assert from 'node:assert/strict';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MESSAGE_KEYS as K } from '@markdownbuddy/md-render';
import { LANGUAGES, LANGUAGE_ENDONYMS, LOCALES } from '../src/locales/i18n.ts';
import { browser, server, createContext } from './browser-fixture.mjs';

const engine = browser.browserType().name();
const base = join(process.env.OUT, engine);
const sizes = [[320,640], [520,420], [800,600], [1120,800], [1440,900], [1920,1080]];
const word = (tag, key, params = {}) => LOCALES[tag].translate({ key, params });
const button = (scope, tag, key) => scope.getByRole('button', { name: word(tag, key), exact: true });
const release = { rid: 71, version: '0.1.1', date: '2026-12-23T04:00:00Z', exitsOnInstall: false };
let failures = 0;
await mkdir(base, { recursive: true });

async function exercise(name, language, colorScheme, width, height, scenario, options = {}) {
  if (process.env.SELECT && !new RegExp(process.env.SELECT).test(name)) return;
  const row = { name, engine, language, colorScheme, width, height, stages: [], errors: [], remote: [] };
  const dir = join(base, name);
  await mkdir(dir);
  const context = await createContext({ language, colorScheme, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(5500);
  page.on('pageerror', e => row.errors.push({ message: e.message, stack: e.stack }));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, r => { row.remote.push(r.request().url()); return r.abort(); });
  const panel = page.locator('.app-updater');
  const banner = page.locator('.app-update-banner');
  const shot = async (stage, tag = language) => {
    const info = await page.evaluate(() => ({
      lang: document.documentElement.lang, dpr: devicePixelRatio,
      scale: Number(getComputedStyle(document.documentElement).getPropertyValue('--app-doc-scale')),
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      focus: document.activeElement?.outerHTML.slice(0, 160),
      overflow: [...document.querySelectorAll('html,.app-settings-panel,.app-updater,.app-update-banner,.app-updater-status')]
        .map(el => [el.className, el.scrollWidth - el.clientWidth]),
    }));
    row.stages.push({ stage, ...info });
    await page.screenshot({ path: join(dir, stage + '.jpg'), quality: 84, animations: 'disabled' });
    const ax = await page.locator('body').ariaSnapshot();
    await writeFile(join(dir, stage + '.txt'), ax);
    assert.equal(info.lang, tag);
    assert.equal(info.dark, colorScheme === 'dark');
    assert.equal(info.dpr, 2);
    assert.equal(info.scale, 1.5);
    assert.ok(info.overflow.every(([, n]) => n <= 1), JSON.stringify(info));
    return ax;
  };
  async function settings(tag = language) {
    const trigger = button(page, tag, K.toolbarSettings);
    if (!await trigger.isVisible()) await button(page, tag, K.toolbarMoreActions).click();
    await trigger.click();
    await panel.waitFor();
    await panel.scrollIntoViewIfNeeded();
  }
  async function switchTo(tag) {
    await page.getByRole('button', { name: LANGUAGE_ENDONYMS[tag], exact: true }).click();
    await page.waitForFunction(t => document.documentElement.lang === t, tag);
    await panel.scrollIntoViewIfNeeded();
  }
  const escape = async () => {
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
  };
  const phase = kind => panel.locator('[data-phase="' + kind + '"]').waitFor({ state: 'attached' });
  const calls = () => page.evaluate(() => window.qa.calls);
  const configure = config => page.evaluate(input => Object.assign(window.qa, input) && true, config);
  const proceed = () => page.evaluate(() => window.qa.proceed());
  const attach = async () => {
    await page.waitForFunction(() => window.__markdownBuddyFixture?.windowCloseReady());
    await page.evaluate(offer => {
      window.qa = { calls: [], offer };
      const real = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        const q = window.qa;
        if (!['check_update', 'download_update', 'install_update', 'plugin:process|restart',
          'plugin:opener|open_url', 'plugin:resources|close'].includes(cmd)) return real(cmd, args);
        q.calls.push([cmd, args, Date.now()]);
        if (cmd === 'download_update') args.progress.onmessage({ bytes: 1024, total: 4096 });
        if (q.hold === cmd) await new Promise(resolve => { q.proceed = resolve; });
        if (q.fail === cmd) throw q.code;
        if (cmd === 'check_update') return q.offer;
        if (cmd === 'download_update') return 81;
        return null;
      };
    }, release);
  };
  try {
    await page.setViewportSize({ width, height });
    await page.clock.install({ time: new Date('2026-12-23T04:30:00Z') });
    await page.addInitScript(value => { window.__markdownBuddyOptions = value; }, {
      text: '# Field notes\n\n海岸 North station \n\nNorth pier\n', language, fontScale: 1.5, ...options,
    });
    await page.goto(server.resolvedUrls.local[0]);
    await attach();
    await scenario({ page, context, language, panel, banner, settings, phase, escape, shot,
      switchTo, calls, configure, proceed, attach });
    assert.deepEqual(row.remote, []);
    assert.deepEqual(row.errors, []);
  } catch (e) {
    row.failure = e.stack;
    failures++;
    if (!page.isClosed()) await shot('failure').catch(err => { row.captureError = err.message; });
  } finally {
    row.calls = await calls().catch(() => []);
    await writeFile(join(dir, 'trace.json'), JSON.stringify(row, null, 2));
    await appendFile(join(base, 'matrix.jsonl'), JSON.stringify(row) + '\n');
    console.log(name, row.failure ?? 'PASS');
    await context.close();
  }
}

async function appearance({ page, language, panel, banner, phase, escape, shot, switchTo, calls }) {
  const other = LANGUAGES.find(tag => tag !== language);
  await page.locator('.app-doc-scroll').waitFor();
  await page.keyboard.press('ControlOrMeta+f');
  const query = page.locator('.app-find-input');
  await query.fill('North');
  const selected = page.getByRole('tab', { selected: true });
  const tab = await selected.innerText();
  await page.clock.fastForward(24000);
  assert.deepEqual(await calls(), []);
  await page.clock.fastForward(7000);
  await banner.waitFor();
  assert.ok(await query.evaluate(el => el === document.activeElement), 'background check stole focus');
  const initial = await shot('banner');
  assert.ok(initial.includes(word(language, K.updateNotesLabel, { version: release.version })));
  const date = tag => new Intl.DateTimeFormat(tag, { dateStyle: 'medium' }).format(new Date(release.date));
  assert.ok(initial.includes(date(language)));
  const review = button(banner, language, K.updateReview);
  await review.focus();
  await page.keyboard.press('Enter');
  await phase('available');
  assert.ok(await panel.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await panel.locator('input').evaluate(el => el === document.activeElement && el.checked));
  const first = await shot('settings');
  assert.ok(first.includes(word(language, K.updateAuto)));
  await switchTo(other);
  const changed = await shot('switched', other);
  assert.ok(changed.includes(word(other, K.settingsInstallUpdate)));
  assert.ok(changed.includes(word(other, K.updateNotesLabel, { version: release.version })));
  assert.ok(changed.includes(date(other)));
  assert.ok(!changed.includes(date(language)));
  await escape();
  assert.ok(await button(banner, other, K.updateReview).evaluate(el => el === document.activeElement));
  const final = await shot('notice', other);
  assert.ok(final.includes(word(other, K.updateReview)) && final.includes(date(other)));
  assert.equal(await query.inputValue(), 'North');
  assert.equal(await selected.innerText(), tab);
  assert.deepEqual((await calls()).map(([cmd]) => cmd), ['check_update']);
  await banner.locator('.update-notes').click();
  assert.equal((await calls()).at(-1)[1].url, 'https://github.com/zytor007/Markdownbuddy/releases/tag/v0.1.1');
}

async function scheduling({ page, context, settings, panel, language, banner, configure, attach, calls, phase, shot }) {
  const toggle = panel.getByRole('checkbox');
  const check = button(panel, language, K.settingsCheckUpdates);
  await settings();
  await toggle.uncheck();
  await shot('disabled');
  await page.reload();
  await attach();
  await settings();
  assert.equal(await toggle.isChecked(), false);
  await page.clock.fastForward(31000);
  assert.deepEqual(await calls(), []);
  await configure({ offer: null });
  await check.click();
  await phase('none');
  assert.ok((await shot('latest')).includes(word(language, K.settingsNoUpdates)));
  await toggle.check();
  await page.reload();
  await attach();
  await page.clock.fastForward(86300000);
  assert.deepEqual(await calls(), []);
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await page.clock.fastForward(110000);
  await settings();
  await panel.locator('[data-error="offline"]').waitFor();
  await check.click();
  assert.deepEqual(await calls(), []);
  await shot('offline');
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  await phase('available');
  await shot('reconnected');
  assert.equal((await calls()).length, 1);
  assert.ok(await banner.isVisible());
  await page.clock.fastForward(86300000);
  assert.equal((await calls()).length, 1);
  await page.clock.fastForward(110000);
  await page.waitForFunction(() => window.qa.calls.filter(([cmd]) => cmd === 'check_update').length === 2);
  assert.ok((await calls()).filter(([cmd]) => cmd === 'check_update').every(([,args]) => !Object.keys(args ?? {}).length));
}

async function lifecycle({ page, language, panel, settings, configure, proceed, calls, phase, shot, switchTo }) {
  const other = LANGUAGES.find(tag => tag !== language);
  const click = key => button(panel, language, key).click();
  await settings();
  await configure({ hold: 'check_update' });
  await click(K.settingsCheckUpdates);
  await phase('checking');
  assert.ok(await button(panel, language, K.settingsCheckUpdates).isDisabled());
  await shot('checking');
  await proceed();
  await phase('available');
  await configure({ hold: 'download_update' });
  await click(K.settingsInstallUpdate);
  await phase('downloading');
  await panel.getByText(/25%/).waitFor();
  assert.equal(await panel.getByRole('progressbar').getAttribute('value'), '0.25');
  await shot('downloading');
  await switchTo(other);
  assert.equal(await panel.getByRole('progressbar').getAttribute('aria-label'), word(other, K.updateProgress));
  await shot('progress-switched', other);
  await switchTo(language);
  await proceed();
  await phase('ready');
  await shot('verified');
  await click(K.updateCancel);
  await phase('available');
  await shot('cancelled');
  assert.ok(!(await calls()).some(([cmd]) => cmd === 'install_update'));
  assert.ok((await calls()).some(([cmd,args]) => cmd === 'plugin:resources|close' && args.rid === 81));
  await configure({ hold: 'install_update' });
  await click(K.settingsInstallUpdate);
  await phase('ready');
  await click(K.updateConfirm);
  await phase('installing');
  await shot('installing');
  await proceed();
  await phase('installed');
  await shot('installed');
  await switchTo(other);
  assert.ok((await shot('restart-switched', other)).includes(word(other, K.settingsRestartAfterUpdate)));
  await button(panel, other, K.updateRestartLater).click();
  await panel.waitFor({ state: 'detached' });
  assert.ok(!(await calls()).some(([cmd]) => cmd === 'plugin:process|restart'));
  await settings(other);
  await configure({ fail: 'plugin:process|restart', code: 'simulated failure' });
  await button(panel, other, K.settingsRestartAfterUpdate).click();
  await panel.locator('[data-error="restart"]').waitFor();
  await shot('restart-error', other);
  await configure({ fail: null });
  await button(panel, other, K.settingsRestartAfterUpdate).click();
  await phase('restarting');
  await shot('restarting', other);
  assert.equal((await calls()).filter(([cmd]) => cmd === 'plugin:process|restart').length, 2);
  assert.deepEqual((await calls()).filter(([cmd]) => cmd === 'install_update').map(([,args]) => args), [{ rid: 81 }]);
}

async function faults({ page, language, panel, settings, configure, calls, phase, shot, escape }) {
  await page.locator('.app-doc-scroll').waitFor();
  await configure({ fail: 'check_update', code: 'network' });
  await page.clock.fastForward(31000);
  await page.waitForFunction(() => window.qa.calls.length === 1);
  assert.equal(await page.locator('dialog[open],.app-update-banner').count(), 0);
  await shot('silent');
  await settings();
  const check = button(panel, language, K.settingsCheckUpdates);
  const download = button(panel, language, K.settingsInstallUpdate);
  for (const code of ['network', 'proxy', 'timeout', 'manifest', 'downgrade', 'architecture', 'unsupported', 'missing',
    'signature', 'version', 'install']) {
    const fail = ['signature','version'].includes(code) ? 'download_update'
      : code === 'install' ? 'install_update' : 'check_update';
    await configure({ fail, code });
    await check.click();
    if (fail !== 'check_update') await download.click();
    if (fail === 'install_update') await button(panel, language, K.updateConfirm).click();
    await phase('error');
    const error = panel.locator('[data-error="' + code + '"]');
    await error.waitFor();
    const key = code === 'install' ? K.updateInstallError : K['update' + code[0].toUpperCase() + code.slice(1)];
    assert.equal(await error.innerText(), word(language, key));
    await panel.scrollIntoViewIfNeeded();
    await shot(code);
    if (code !== 'install') assert.ok(!(await calls()).some(([cmd]) => cmd === 'install_update'));
  }
  await configure({ fail: null, offer: { ...release, date: null, exitsOnInstall: true } });
  await check.click();
  await download.click();
  await phase('ready');
  await panel.scrollIntoViewIfNeeded();
  const windows = await shot('windows-warning');
  assert.ok(windows.includes(word(language, K.updateWindows)) && windows.includes(word(language, K.updateUndated)));
  await button(panel, language, K.updateCancel).click();
  await escape();
}

async function protect({ page, language, settings, panel, configure, proceed, calls, phase, escape, shot }) {
  await settings();
  await button(panel, language, K.settingsCheckUpdates).click();
  await configure({ hold: 'download_update' });
  await button(panel, language, K.settingsInstallUpdate).click();
  await phase('downloading');
  await escape();
  const edit = async () => {
    await page.locator('.app-mode-switch button').nth(2).click();
    await page.locator('.cm-content').focus();
    await page.keyboard.insertText('QA-unsaved');
  };
  await edit();
  await proceed();
  await settings();
  await phase('ready');
  assert.ok(await button(panel, language, K.updateConfirm).isDisabled());
  assert.equal(await panel.locator('#update-unsaved').innerText(), word(language, K.settingsUpdateUnsaved));
  await shot('blocked-install');
  await escape();
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await settings();
  await configure({ hold: null });
  await button(panel, language, K.updateConfirm).click();
  await phase('installed');
  await escape();
  await edit();
  await page.getByRole('tab').first().click();
  await settings();
  assert.ok(await button(panel, language, K.settingsRestartAfterUpdate).isDisabled());
  await shot('blocked-restart');
  assert.ok(!(await calls()).some(([cmd]) => cmd === 'plugin:process|restart'));
}

async function trials({ page, language, settings, panel, phase, switchTo, calls, shot }) {
  await page.locator('.app-mode-switch button').nth(2).click();
  await page.locator('.start-source-host .cm-content').focus();
  await page.keyboard.insertText('QA-trial');
  await settings();
  await button(panel, language, K.settingsCheckUpdates).click();
  await phase('available');
  const other = LANGUAGES.find(tag => tag !== language);
  await switchTo(other);
  assert.ok(await button(panel, other, K.settingsInstallUpdate).isDisabled());
  await shot('trial-blocked', other);
  assert.ok(!(await calls()).some(([cmd]) => cmd === 'download_update'));
}

try {
  for (const tag of LANGUAGES) {
    for (const scheme of ['light', 'dark']) {
      for (const [w,h] of sizes) {
        await exercise([tag,scheme,w+'x'+h].join('-'), tag, scheme, w, h, appearance);
      }
    }
    for (const test of [scheduling, lifecycle, faults, protect, trials]) {
      await exercise(tag + '-' + test.name, tag, 'dark', 800, 600, test, { startEmpty: test === trials });
    }
  }
} finally { await browser.close(); await server.close(); }
assert.equal(failures, 0, 'See matrix.jsonl and failure screenshots');
