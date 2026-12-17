import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext, launchInContext, browser, server, errors, registerPressureDocuments } from './browser-fixture.mjs';

const output = process.env.MARKDOWNBUDDY_PRESSURE_EVIDENCE;
if (!output) throw new Error('MARKDOWNBUDDY_PRESSURE_EVIDENCE is required');
await mkdir(output, { recursive: true });

const engine = browser.browserType().name();
const mebibyte = 1024 * 1024;
const series = [
  { tabs: 4, sizes: [1, 5, 10, 20] },
  { tabs: 8, sizes: [1, 5, 10, 20, 1, 5, 10, 20] },
  { tabs: 12, sizes: [1, 5, 10, 20, 1, 5, 10, 20, 1, 5, 10, 20] },
];

function makeCorpusDocument(index, sizeMib) {
  const targetBytes = sizeMib * mebibyte;
  const marker = `CORPUS_DOC_${String(index).padStart(2, '0')}_START`;
  const prefix = `# MarkdownBuddy pressure corpus ${marker}\n\n${marker}\n\n`;
  const section = `## Section ${index}\n\nThis is independent content for document ${index}. 中文段落、编辑定位与全文渲染都应保持在它自己的标签中。 The numbered material below expands the document while preserving ordinary paragraph flow.\n\n`;
  const prefixBytes = Buffer.byteLength(prefix);
  const sectionBytes = Buffer.byteLength(section);
  const sectionCount = Math.floor((targetBytes - prefixBytes) / sectionBytes);
  const content = prefix + section.repeat(sectionCount) + 'x'.repeat(targetBytes - prefixBytes - sectionCount * sectionBytes);
  assert.equal(Buffer.byteLength(content), targetBytes);
  return { marker, content, targetBytes };
}

function browserProcessMemory() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8' })
    .split('\n')
    .map(line => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
      return match ? { pid: Number(match[1]), ppid: Number(match[2]), rssKiB: Number(match[3]), command: match[4] } : null;
    })
    .filter(Boolean);
  const descendants = new Set([process.pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (descendants.has(row.ppid) && !descendants.has(row.pid)) {
        descendants.add(row.pid);
        changed = true;
      }
    }
  }
  const processes = rows.filter(row => row.pid !== process.pid && descendants.has(row.pid) && !row.command.startsWith('ps -axo'));
  return {
    processCount: processes.length,
    summedRssKiB: processes.reduce((sum, row) => sum + row.rssKiB, 0),
    processes: processes.map(({ pid, ppid, rssKiB, command }) => ({ pid, ppid, rssKiB, command: command.slice(0, 180) })),
  };
}

async function memorySnapshot(context, page, cdp) {
  if (cdp) await cdp.send('HeapProfiler.collectGarbage');
  const javascript = await page.evaluate(() => {
    const memory = performance.memory;
    return {
      usedJSHeapBytes: memory?.usedJSHeapSize ?? null,
      totalJSHeapBytes: memory?.totalJSHeapSize ?? null,
      limitJSHeapBytes: memory?.jsHeapSizeLimit ?? null,
      domNodes: document.getElementsByTagName('*').length,
      renderedTextBytes: new TextEncoder().encode(document.body.innerText).byteLength,
    };
  });
  if (cdp) {
    const heap = await cdp.send('Runtime.getHeapUsage');
    javascript.usedJSHeapBytes = heap.usedSize;
    javascript.totalJSHeapBytes = heap.totalSize;
  }
  return {
    javascript,
    browserProcessTree: browserProcessMemory(),
    pssBytes: null,
    pssReason: 'macOS does not expose Linux smaps PSS for these browser processes',
  };
}

const results = {
  engine,
  capturedAt: new Date().toISOString(),
  environment: process.platform + ' ' + process.arch,
  corpusUnit: 'MiB = 1,048,576 UTF-8 bytes',
  notes: [
    'Each document has a unique marker and independently generated content.',
    'JS heap is the active page renderer value. Process RSS is the sum of Playwright browser descendants and can double-count shared pages.',
    'PSS is unavailable in this macOS run. Linux release PSS remains separately measured in the Linux evidence.',
  ],
  cases: [],
};

const tabSelector = path => `[role="tab"][title^="${path}"]`;

for (const testCase of series) {
  const documents = testCase.sizes.map((sizeMib, index) => {
    const documentIndex = index + 1;
    const path = `/pressure/Corpus-${String(documentIndex).padStart(2, '0')}-${sizeMib}MiB.md`;
    return { path, sizeMib, ...makeCorpusDocument(documentIndex, sizeMib) };
  });
  registerPressureDocuments(documents.map(document => [document.path, document.content]));

  const context = await createContext({ language: 'en-US', colorScheme: 'light' });
  const page = await launchInContext(context, {
    language: 'en-US',
    colorScheme: 'light',
    initialPaths: documents.map(document => document.path),
    pressurePaths: documents.map(document => document.path),
  });
  page.setDefaultTimeout(35_000);
  const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null;
  const record = {
    tabCount: testCase.tabs,
    documentSizesMiB: documents.map(document => document.sizeMib),
    documentBytes: documents.map(document => document.targetBytes),
    initialMemory: null,
    afterWarmRead: null,
    afterEditAndUndo: null,
    afterCloseAndReopen: null,
    checks: [],
  };

  try {
    await page.waitForFunction(count => document.querySelectorAll('[role="tab"]').length === count, testCase.tabs);
    await page.locator('.app-statusbar').waitFor();
    record.initialMemory = await memorySnapshot(context, page, cdp);

    for (const document of documents) {
      const tab = page.locator(tabSelector(document.path));
      await tab.click();
      await page.waitForFunction(path => document.querySelector(`[role="tab"][title^="${path}"]`)?.getAttribute('aria-selected') === 'true', document.path);
      await page.locator('.app-mode-switch button').nth(0).click();
      const reading = page.locator('.app-doc-scroll');
      try {
        await reading.waitFor({ timeout: 120_000 });
      } catch (error) {
        const diagnostic = await page.evaluate(() => ({
          title: document.title,
          body: document.body.innerText.slice(0, 2500),
          status: document.querySelector('.app-main')?.getAttribute('data-loading'),
          tabs: [...document.querySelectorAll('[role="tab"]')].map(tab => ({ title: tab.title, selected: tab.getAttribute('aria-selected') })),
          main: document.querySelector('.app-main')?.innerHTML.slice(0, 2000),
        }));
        await page.screenshot({ path: join(output, `${engine}-${testCase.tabs}-tabs-open-failure.png`), animations: 'disabled' }).catch(() => undefined);
        console.error(JSON.stringify({ diagnostic, path: document.path, marker: document.marker }));
        throw error;
      }
      await page.waitForFunction(marker => document.querySelector('.app-doc-scroll')?.innerText.includes(marker), document.marker);
      await page.locator('.app-mode-switch button').nth(1).click();
      const editor = page.locator('.cm-content[contenteditable="true"]');
      await editor.waitFor();
      await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), document.marker);
      const editMarker = `PRESSURE_EDIT_${String(documents.indexOf(document) + 1).padStart(2, '0')}`;
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText(editMarker);
      await page.keyboard.press('Shift+ArrowLeft');
      await page.waitForFunction(() => window.getSelection()?.toString().length === 1);
      await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), editMarker);
      console.log('edited',document.path);
      record.checks.push({ path: document.path, marker: document.marker, editMarker, originalBytes: document.targetBytes, typed: true });
    }

    record.afterWarmRead = await memorySnapshot(context, page, cdp);
    const screenshotPath = join(output, `${engine}-${testCase.tabs}-tabs-before-undo.png`);
    await page.screenshot({ path: screenshotPath, animations: 'disabled' });
    record.screenshot = screenshotPath;

    for (const [index, document] of documents.entries()) {
      await page.locator(tabSelector(document.path)).click();
      await page.waitForFunction(path => document.querySelector(`[role="tab"][title^="${path}"]`)?.getAttribute('aria-selected') === 'true', document.path);
      const editMarker = `PRESSURE_EDIT_${String(index + 1).padStart(2, '0')}`;
      await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), editMarker);
      await page.locator('.cm-content').focus();
      await page.waitForFunction(letter => window.getSelection()?.toString() === letter, editMarker.at(-1));
      await page.keyboard.press('ControlOrMeta+z');
      await page.waitForFunction(path => document.querySelector('[role="tab"][aria-selected="true"]')?.title === path, document.path);
      assert.ok(!(await page.locator('.cm-content').innerText()).includes(editMarker));
      console.log('selection and undo OK', document.path);
      await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), document.marker);
    }

    // Check a second editor view mode after the unique histories have been returned to baseline.
    await page.locator('.app-mode-switch button').nth(2).click();
    const finalDocument = documents.at(-1);
    await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), finalDocument.marker);
    await page.locator('.app-mode-switch button').nth(1).click();
    record.afterEditAndUndo = await memorySnapshot(context, page, cdp);

    // Closing clean tabs releases their per-document stash. Reopen one through the same drop path used by the desktop shell.
    for (const document of documents.slice(-2)) {
      const wrapper = page.locator('.app-tab').filter({ has: page.locator(tabSelector(document.path)) });
      await wrapper.locator('.app-tab-close').click();
    }
    await page.waitForFunction(count => document.querySelectorAll('[role="tab"]').length === count, testCase.tabs - 2);
    const reopen = documents.at(-1);
    await page.evaluate(path => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'tauri://drag-drop',
      payload: { paths: [path], position: { x: 24, y: 64 } },
    }), reopen.path);
    await page.waitForFunction(path => document.querySelector(`[role="tab"][title^="${path}"]`), reopen.path);
    await page.locator(tabSelector(reopen.path)).click();
    await page.waitForFunction(path => document.querySelector(`[role="tab"][title^="${path}"]`)?.getAttribute('aria-selected') === 'true', reopen.path);
    await page.waitForFunction(marker => document.querySelector('.cm-content')?.innerText.includes(marker), reopen.marker);
    record.afterCloseAndReopen = await memorySnapshot(context, page, cdp);
    assert.equal(await page.locator('[role="tab"]').count(), testCase.tabs - 1);
    record.reopenedDocument = { path: reopen.path, marker: reopen.marker, bytes: reopen.targetBytes };
    record.checks.push({ closedTabs: 2, reopened: true, remainingTabCount: testCase.tabs - 1 });
    // Return to a single document, and allow outstanding idle callbacks to run.
    for (const doc of documents.slice(1, -2).concat(reopen)) {
      await page.locator('.app-tab').filter({ has: page.locator(tabSelector(doc.path)) }).locator('.app-tab-close').click();
    }
    await page.waitForFunction(marker => !document.querySelector('[role="tab"]') && document.querySelector('.cm-content')?.innerText.includes(marker), documents[0].marker);
    await new Promise(resolve => setTimeout(resolve, 5000));
    record.onlyFirstRemains = await memorySnapshot(context, page, cdp);
    results.cases.push(record);
    await writeFile(join(output, `${engine}-multitab-pressure.json`), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ tabs: testCase.tabs, sizes: record.documentSizesMiB, memory: record.afterCloseAndReopen.javascript }));
  } catch (error) {
    console.error(errors, await page.evaluate(() => [document.body.innerText.slice(0,500), document.activeElement?.className, window.getSelection()?.toString().slice(0,60)]).catch(() => 'page unavailable'));
    await page.screenshot({ path: join(output, engine+'-'+testCase.tabs+'-failure.png') }).catch(() => undefined);
    throw error;
  } finally {
    if (cdp) await cdp.detach().catch(() => undefined);
    await context.close();
  }
}

assert.deepEqual(errors, []);
await writeFile(join(output, `${engine}-multitab-pressure.json`), JSON.stringify(results, null, 2));
await browser.close();
await server.close();
console.log(`Multitab pressure checks passed on ${engine}`);
