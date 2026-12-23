import assert from 'node:assert/strict';
import { launch, launchInContext, createContext, capture, appendText, browser, server, errors } from './browser-fixture.mjs';

const engine = browser.browserType().name();
const mode = (page, index) => page.locator('.app-mode-switch button').nth(index).click();
const tab = async (page, index) => {
  await page.getByRole('tab').nth(index).click();
  await page.waitForFunction(i => document.querySelectorAll('[role=tab]')[i]?.getAttribute('aria-selected') === 'true', index);
};
const quit = page => page.evaluate(() => window.__markdownBuddyFixture.requestWindowClose());
const shot = (page, name) => capture(page, engine + '-' + name);

async function check(name, options, run) {
  const page = await launch(options);
  try {
    await run(page);
    console.log(engine, name, 'passed');
  } catch (error) {
    await shot(page, 'failure-' + name);
    throw error;
  } finally {
    await page.close();
  }
}

async function checkShared(name, options, run) {
  const context = await createContext(options);
  let page;
  try {
    page = await launchInContext(context, options);
    await run(page, context);
    console.log(engine, name, 'passed');
  } catch (error) {
    if (page && !page.isClosed()) await shot(page, 'failure-' + name).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function waitForTrialCopy(page, language, text) {
  await page.waitForFunction(async ({ language, text }) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('markdownbuddy-drafts', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records = await new Promise((resolve, reject) => {
      const request = database.transaction('drafts').objectStore('drafts').index('path')
        .getAll('markdownbuddy-trial://' + language);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return records.some(record => record.text.includes(text));
  }, { language, text });
}

try {
  await check('close', {}, async page => {
    await page.locator('.app-doc-scroll').waitFor();
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        if (cmd === 'open_document' && args.path.includes('/a/')) {
          throw { code: 'read_failed', message: 'moved', path: args.path };
        }
        return original(cmd, args, opts);
      };
    });
    await page.locator('.app-tab-close').nth(1).click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.getByRole('tab').count(), 2);
    assert.equal(await page.getByRole('tab').nth(1).getAttribute('aria-selected'), 'true');
    await mode(page, 2);
    await appendText(page, 'KEEP');
    await quit(page);
    await page.locator('.app-quit-dialog').waitFor();
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.windowDestroyed()), 0);
    await shot(page, 'failed-close-protected');
    await page.getByRole('button', { name: '继续使用' }).click();
    await page.locator('.workspace-save').click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.saves()[0]?.text.includes('KEEP'));
  });
  await checkShared('quota-during-recovery', { startEmpty: true }, async (home, context) => {
    const path = '/qa/recovery-quota.md';
    const original = '# Untouched 原文\n';
    const text = 'last edit 最后一笔🪶\n' + original;
    const options = { initialPaths: [path], text: original };
    await context.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (this.name === 'drafts' && localStorage.getItem('qa-full')) {
          throw new DOMException('Controlled full storage', 'QuotaExceededError');
        }
        return put.call(this, value, ...args);
      };
    });
    await home.evaluate(() => localStorage.setItem('qa-full', '1'));
    const writer = await launchInContext(context, options);
    await mode(writer, 2);
    await writer.locator('.cm-content').focus();
    await writer.keyboard.press('Control+Home');
    await writer.keyboard.insertText('last edit 最后一笔🪶\n');
    const quota = page => page.getByRole('alert').filter({ hasText: '本机草稿空间不足' });
    await quota(writer).waitFor();
    assert.deepEqual(await writer.evaluate(() => window.__markdownBuddyFixture.saves()), []);
    await writer.close();

    // Now the first write happens inside the recovery transaction's success callback.
    const reader = await launchInContext(context, options);
    await reader.locator('.draft-banner').waitFor();
    await quota(reader).waitFor();
    assert.deepEqual(await reader.evaluate(() => window.__markdownBuddyFixture.saves()), []);
    await reader.evaluate(() => localStorage.removeItem('qa-full'));
    await reader.reload();
    await reader.getByRole('button', { name: '恢复草稿', exact: true }).click();
    await mode(reader, 2);
    await reader.locator('.cm-content').filter({ hasText: '最后一笔' }).waitFor();
    assert.equal(await reader.getByRole('alert').count(), 0);
    assert.deepEqual(await reader.evaluate(() => window.__markdownBuddyFixture.saves()), []);
    await reader.keyboard.press('ControlOrMeta+s');
    await reader.waitForFunction(() => window.__markdownBuddyFixture.saves().length === 1);
    assert.deepEqual(await reader.evaluate(() => window.__markdownBuddyFixture.saves()), [{ path, text }]);
  });

  await check('trial', { startEmpty: true }, async page => {
    await page.locator('.start-count').nth(1).click();
    await page.waitForFunction(() => window.getSelection()?.toString() === '7');
    await page.keyboard.insertText('13');
    await mode(page, 0);
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        if (cmd === 'open_document' && !window.retry) throw { code: 'read_failed', message: 'moved', path: args.path };
        return original(cmd, args, opts);
      };
    });
    await page.keyboard.press('ControlOrMeta+s');
    await page.getByRole('alert').waitFor();
    assert.match(await page.evaluate(() => window.__markdownBuddyFixture.saves()[0].text), /柳树林 \| 13/);
    assert.deepEqual(await page.locator('.start-count strong').allTextContents(), ['4', '13', '3']);
    await shot(page, 'trial-kept');
    await quit(page);
    await page.getByRole('button', { name: '继续使用' }).click();
    await page.evaluate(() => { window.retry = true; });
    await page.getByRole('button', { name: '重新打开已写入的文件' }).click();
    await page.locator('.app-doc-scroll').waitFor();
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.saves().length), 1);
  });

  await check('trial-quit-discard', { startEmpty: true }, async page => {
    await mode(page, 2);
    await appendText(page, 'DISCARD-ONLY-ME');
    await waitForTrialCopy(page, 'zh-CN', 'DISCARD-ONLY-ME');
    await quit(page);
    await page.getByRole('button', { name: '放弃试写并退出' }).click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.windowDestroyed() || document.querySelector('.app-close-error'));
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.windowDestroyed()), 1);
    await page.reload();
    await page.locator('.start-notebook').waitFor();
    await page.waitForFunction(async () => {
      const db = await new Promise(resolve => {
        const opening = indexedDB.open('markdownbuddy-drafts', 1);
        opening.onsuccess = () => resolve(opening.result);
      });
      const count = db.transaction('drafts').objectStore('drafts').count();
      db.close();
      return new Promise(resolve => { count.onsuccess = () => resolve(count.result === 0); });
    });
    assert.equal(await page.locator('.start-trial-recovery').count(), 0);
  });

  await check('trial-recovery-new-input', { startEmpty: true }, async page => {
    await mode(page, 2);
    await appendText(page, 'OLDER-DRAFT');
    await waitForTrialCopy(page, 'zh-CN', 'OLDER-DRAFT');
    await page.reload();
    await page.locator('.start-trial-recovery').waitFor();
    await shot(page, 'recover-before-edit');
    await mode(page, 2);
    await appendText(page, 'NEW-DRAFT');
    await waitForTrialCopy(page, 'zh-CN', 'NEW-DRAFT');
    assert.equal(await page.locator('.start-trial-recovery').count(), 0,
      'editing after recovery must retire the stale recovery prompt');
    assert.match(await page.locator('.cm-content').innerText(), /NEW-DRAFT/);
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await page.locator('.start-trial-recovery').count(), 0,
      'undoing a new edit must keep the active copy without reviving the recovered snapshot');
  });

  await check('trial-crash-recovery', { startEmpty: true }, async page => {
    await mode(page, 2);
    await appendText(page, '\n\n## 恢复校验内容');
    await page.waitForFunction(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('markdownbuddy-drafts', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const records = await new Promise((resolve, reject) => {
        const request = database.transaction('drafts').objectStore('drafts').index('path')
          .getAll('markdownbuddy-trial://zh-CN');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      return records.some(record => record.text.includes('恢复校验内容'));
    });

    await page.reload();
    await page.locator('.start-trial-recovery').waitFor();
    assert.equal(await page.locator('.start-trial-recovery').getByRole('button', { name: '恢复草稿' }).count(), 1);
    await page.locator('.start-trial-recovery').getByRole('button', { name: '恢复草稿' }).click();
    await page.locator('.start-demo-code .cm-content').filter({ hasText: '恢复校验内容' }).waitFor();

    await page.reload();
    await page.locator('.start-trial-recovery').waitFor();
    await page.locator('.start-trial-recovery').getByRole('button', { name: '丢弃草稿' }).click();
    await page.locator('.start-trial-recovery').waitFor({ state: 'detached' });
    await page.waitForFunction(async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('markdownbuddy-drafts', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const records = await new Promise((resolve, reject) => {
        const request = database.transaction('drafts').objectStore('drafts').index('path')
          .getAll('markdownbuddy-trial://zh-CN');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      database.close();
      return records.length === 0;
    });
    await page.reload();
    assert.equal(await page.locator('.start-trial-recovery').count(), 0);
  });

  await check('trial-recovery-visible-on-returning-home', {
    startEmpty: true,
    width: 520,
    height: 420,
    recent: [{ path: '/workspace/previous.md', fileName: 'previous.md', openedAt: Date.now() }],
  }, async page => {
    await mode(page, 2);
    await appendText(page, '\n\n## 回访首页可见恢复提示');
    await waitForTrialCopy(page, 'zh-CN', '回访首页可见恢复提示');
    await page.reload();
    const recovery = page.locator('.start-trial-recovery');
    await recovery.waitFor();
    assert.equal(await recovery.isVisible(), true,
      'recovery controls must remain visible when a returning home page collapses the trial sample');
    await recovery.getByRole('button', { name: '恢复草稿' }).click();
    await page.locator('.start-demo-code .cm-content').filter({ hasText: '回访首页可见恢复提示' }).waitFor();
  });

  await checkShared('trial-multiwindow-language-isolation', { startEmpty: true, language: 'zh-CN' }, async (zhOwner, context) => {
    await mode(zhOwner, 2);
    await appendText(zhOwner, '\n\n## 中文窗口专属草稿');
    await waitForTrialCopy(zhOwner, 'zh-CN', '中文窗口专属草稿');

    const enOwner = await launchInContext(context, { startEmpty: true, language: 'en-US' });
    await mode(enOwner, 2);
    await appendText(enOwner, '\n\n## English window draft');
    await waitForTrialCopy(enOwner, 'en-US', 'English window draft');
    assert.equal(await enOwner.locator('.start-trial-recovery').count(), 0,
      'English trial must not offer the Chinese window copy');

    const zhObserver = await launchInContext(context, { startEmpty: true, language: 'zh-CN' });
    await zhObserver.waitForTimeout(2800);
    assert.equal(await zhObserver.locator('.start-trial-recovery').count(), 0,
      'a live same-language editor must suppress recovery in another window');

    await zhOwner.close();
    await zhObserver.reload();
    await zhObserver.locator('.start-trial-recovery').waitFor();
    await zhObserver.locator('.start-trial-recovery').getByRole('button', { name: '恢复草稿' }).click();
    await zhObserver.locator('.start-demo-code .cm-content').filter({ hasText: '中文窗口专属草稿' }).waitFor();

    await enOwner.close();
    const enObserver = await launchInContext(context, { startEmpty: true, language: 'en-US' });
    await enObserver.locator('.start-trial-recovery').waitFor();
    await enObserver.locator('.start-trial-recovery').getByRole('button', { name: 'Restore draft' }).waitFor();
    await enObserver.locator('.start-trial-recovery').getByRole('button', { name: 'Restore draft' }).click();
    await enObserver.locator('.start-demo-code .cm-content').filter({ hasText: 'English window draft' }).waitFor();
  });

  if (engine === 'chromium') {
    await checkShared('trial-renderer-crash-recovery', { startEmpty: true }, async (ownerPage, context) => {
      await mode(ownerPage, 2);
      await appendText(ownerPage, '\n\n## Chromium 进程崩溃恢复');
      await waitForTrialCopy(ownerPage, 'zh-CN', 'Chromium 进程崩溃恢复');
      const crashed = ownerPage.waitForEvent('crash');
      const session = await context.newCDPSession(ownerPage);
      void session.send('Page.crash').catch(() => {});
      await crashed;
      const recoveredPage = await launchInContext(context, { startEmpty: true, language: 'zh-CN' });
      await recoveredPage.locator('.start-trial-recovery').waitFor();
      await recoveredPage.locator('.start-trial-recovery').getByRole('button', { name: '恢复草稿' }).click();
      await recoveredPage.locator('.start-demo-code .cm-content').filter({ hasText: 'Chromium 进程崩溃恢复' }).waitFor();
    });
  }

  await check('trial-cancel-collision', { startEmpty: true }, async page => {
    await page.locator('.start-count').nth(1).click();
    await page.waitForFunction(() => window.getSelection()?.toString() === '7');
    await page.keyboard.insertText('23');
    await mode(page, 0);
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.failures = ['file_exists', 'write_failed'];
      window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        if (cmd === 'create_markdown_file' && window.failures.length) {
          throw { code: window.failures.shift(), path: args.path, message: 'fixture failure' };
        }
        return original(cmd, args, opts);
      };
      window.__markdownBuddyFixture.chooseTarget(null);
    });
    const save = page.locator('.start-save-draft');
    await save.click();
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/trial.md'));
    for (const remaining of [1, 0]) {
      await save.click();
      await page.waitForFunction(n => window.failures.length === n, remaining);
      assert.deepEqual(await page.locator('.start-count strong').allTextContents(), ['4', '23', '3']);
    }
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.saves().length), 0);
    await save.click();
    await page.locator('.app-editor .cm-content').waitFor();
    assert.match(await page.evaluate(() => window.__markdownBuddyFixture.saves()[0].text), /柳树林 \| 23/);
  });

  await check('background', {}, async page => {
    await page.locator('.app-doc-scroll').waitFor();
    await mode(page, 2);
    await appendText(page, 'KEEP');
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
        if (cmd === 'save_document' && !window.resume) {
          await new Promise(resolve => { window.resume = resolve; });
          throw { code: 'write_failed', message: 'disk full', path: args.path };
        }
        return original(cmd, args, opts);
      };
    });
    await page.locator('.workspace-save').click();
    await page.waitForFunction(() => !!window.resume);
    await tab(page, 0);
    await page.evaluate(() => window.resume());
    await page.locator('.app-tab-error').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    await appendText(page, 'OTHER');
    await tab(page, 1);
    await page.getByRole('button', { name: '重试保存' }).waitFor();
    await shot(page, 'background-failed');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.doesNotMatch(await page.locator('.cm-content').innerText(), /KEEP/);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await page.getByRole('button', { name: '重试保存' }).click();
    await page.waitForFunction(() => !document.querySelector('.app-tab-error'));
    await tab(page, 0);
    assert.match(await page.locator('.cm-content').innerText(), /OTHER/);
    assert.doesNotMatch(await page.locator('.cm-content').innerText(), /KEEP/);
  });

  await check('save-snapshot-during-edit', {}, async page => {
    await page.locator('.app-doc-scroll').waitFor();
    await mode(page, 2);
    await appendText(page, ' SAVED-SNAPSHOT');
    await page.evaluate(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
        if (command === 'save_document' && !window.releaseDelayedSave) {
          window.pendingSaveText = args.request.text;
          await new Promise(resolve => { window.releaseDelayedSave = resolve; });
        }
        return original(command, args, options);
      };
    });
    await page.locator('.workspace-save').click();
    await page.waitForFunction(() => !!window.releaseDelayedSave);
    await appendText(page, ' EDITED-WHILE-SAVING');
    await page.evaluate(() => window.releaseDelayedSave());
    await page.waitForFunction(() => window.__markdownBuddyFixture.saves().length === 1);
    const saved = await page.evaluate(() => ({
      snapshot: window.pendingSaveText,
      persisted: window.__markdownBuddyFixture.saves()[0].text,
      live: document.querySelector('.cm-content')?.innerText,
    }));
    assert.match(saved.snapshot, /SAVED-SNAPSHOT/);
    assert.doesNotMatch(saved.snapshot, /EDITED-WHILE-SAVING/);
    assert.equal(saved.persisted, saved.snapshot);
    assert.match(saved.live ?? '', /SAVED-SNAPSHOT/);
    assert.match(saved.live ?? '', /EDITED-WHILE-SAVING/);
    assert.notEqual(await page.locator('.workspace-save').getAttribute('aria-disabled'), 'true',
      'new edits made after the save snapshot must remain saveable');
    await shot(page, 'save-snapshot-edited');
  });

  const text = Array.from({ length: 100 }, (_, i) =>
    '## 第 ' + (i + 1) + ' 节 · 湖畔记录\n\n' + '柳树林与湖畔记录。'.repeat(24) + '\n').join('\n');
  await check('position', { text }, async page => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const heading = page.locator('.app-outline-item').nth(79);
    await heading.click();
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 80 节' }).waitFor();
    await mode(page, 1);
    await page.waitForFunction(() => document.querySelector('.cm-scroller')?.scrollTop > 1000);
    await mode(page, 2);
    await page.locator('.cm-line').filter({ hasText: '第 80 节' }).waitFor();
    await shot(page, 'source-80');
    await mode(page, 0);
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 80 节' }).waitFor();
    await shot(page, 'return-80');
    await tab(page, 0);
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 1 节' }).waitFor();
  });

  await check('end-and-start', { text }, async page => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.app-outline-item').last().click();
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 100 节' }).waitFor();
    await mode(page, 2);
    await page.locator('.cm-line').filter({ hasText: '第 100 节' }).waitFor();
    await mode(page, 0);
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 100 节' }).waitFor();
    await page.locator('.app-outline-item').first().click();
    await page.locator('.app-outline-item[aria-current]').filter({ hasText: '第 1 节' }).waitFor();
    await mode(page, 1);
    await page.locator('.cm-line').filter({ hasText: '第 1 节' }).waitFor();
  });

  await check('format', { text: '中文标点，Markdown' }, async page => {
    await page.locator('.app-doc-scroll').waitFor();
    await mode(page, 2);
    const editor = page.locator('.cm-content');
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+b');
    await page.waitForFunction(() => document.querySelector('.cm-content').innerText.includes('**中文标点，Markdown**'));
    assert.equal(await page.getByRole('button', { name: '加粗所选文字' }).getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('ControlOrMeta+Shift+s');
    await page.waitForFunction(() => window.__markdownBuddyFixture.saves().length === 1);
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.saves()[0].text), '**中文标点，Markdown**');
    assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.suggestedPath()), '/workspace/b/same-copy.md');
  });

  await check('navigation-201', { text: '匹配\n\n'.repeat(212) }, async page => {
    await page.locator('.app-doc-scroll').waitFor();
    await page.keyboard.press('ControlOrMeta+f');
    const search = page.locator('.app-find-input');
    await search.fill('匹配');
    await page.locator('.app-find-count').filter({ hasText: '212' }).waitFor();
    for (let n = 0; n < 13; n++) await search.press('Shift+Enter');
    await page.locator('.app-find-count').filter({ hasText: '200' }).waitFor();
    await search.press('Enter');
    await page.locator('.app-find-count').filter({ hasText: '201' }).waitFor();
    assert.ok(await page.locator('.app-find-item').count() <= 25);
    await tab(page, 0);
    assert.equal(await page.locator('.app-find-input').count(), 0);
    await tab(page, 1);
    await page.locator('.app-find-count').filter({ hasText: '201' }).waitFor();
  });

  await check('preflight', { text: '# 报告\n\n![图](lost.png)\n\n> ```echarts\n> invalid\n> ```\n\n$x+1$' }, async page => {
    await page.locator('.workspace-export').click();
    await page.locator('.export-inventory .export-unavailable').filter({ hasText: 'lost.png' }).waitFor();
    await shot(page, 'asset-warning');
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/note.html'));
    await page.locator('dialog[open] .app-button--primary').last().click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.exportsWritten().length === 1);
    const html = await page.evaluate(() => window.__markdownBuddyFixture.exportsWritten()[0].contents);
    assert.match(html, /invalid/);
    assert.match(html, /katex/);
    await page.locator('dialog[open]').filter({ hasText: 'echarts' }).waitFor();
  });

  await check('multiline-diagram', { text: '~~~mermaid\nflowchart LR\nA["湖畔出发<br/>North pier"] --> B[Review]\n~~~' }, async page => {
    await page.locator('.workspace-export').click();
    await page.locator('.export-inventory').waitFor();
    await page.locator('dialog[open] .app-segmented button').nth(2).click();
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/diagram.typ'));
    await page.locator('dialog[open] .app-button--primary').last().click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.exportsWritten().length > 0);
    const source = await page.evaluate(() => window.__markdownBuddyFixture.exportsWritten()[0].contents);
    assert.match(source, /image\(bytes\(/);
    assert.ok(source.includes('湖畔出发<\/tspan>') && source.includes('North pier<\/tspan>'));
  });

  await check('typst-static-and-fallback', { colorScheme: 'dark',
    text: ['```mermaid', 'flowchart LR', '  A[湖畔] --> B[Willows]', '```', '',
      '```echarts', '{"xAxis":{"data":["A"]},"yAxis":{},"series":[{"type":"bar","data":[7]}]}', '```',
      '', '> ```echarts', '> invalid', '> ```'].join('\n'),
  }, async page => {
    await page.locator('.workspace-export').click();
    await page.locator('dialog[open] .app-segmented button').nth(2).click();
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/note.typ'));
    await page.locator('dialog[open] .app-button--primary').last().click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.exportsWritten().length > 0);
    const source = await page.evaluate(() => window.__markdownBuddyFixture.exportsWritten()[0].contents);
    assert.equal(source.split('image(bytes(').length - 1, 2);
    assert.match(source, />湖畔<\/text>/);
    assert.doesNotMatch(source, /foreignObject|rgb\(4,8,16\)/);
    assert.match(source, /#raw\("invalid"/);
    assert.match(source, /A\[湖畔\] --> B/);
    await shot(page, 'typst-fallback');
  });

  await check('diagrams', { startEmpty: true }, async page => {
    await page.locator('.start-open-sample').click();
    await page.locator('.app-doc-scroll').waitFor();
    await page.locator('.workspace-export').click();
    await page.locator('.export-inventory').filter({ hasText: '2 张图' }).waitFor();
    await shot(page, 'export-inventory');
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/note.html'));
    await page.locator('dialog[open] .app-button--primary').last().click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.exportsWritten().length > 0);
    const figures = await page.evaluate(async () => {
      const payload = window.__markdownBuddyFixture.exportsWritten()[0].contents;
      const doc = new DOMParser().parseFromString(payload, 'text/html');
      return Promise.all([...doc.querySelectorAll('.mb-static-graph img')].map(async img => {
        const picture = new Image();
        picture.src = img.src;
        await picture.decode();
        return [img.alt, picture.naturalWidth > 0, !!img.parentElement.querySelector('details pre')];
      }));
    });
    assert.deepEqual(figures.sort(), [['echarts', true, true], ['mermaid', true, true]]);
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
