import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { preview } from 'vite';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const screenshotDir = process.env.MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR;
// Tauri's onCloseRequested calls destroy even on the clean-window path.
// mockIPC cannot detect missing native permissions.
const capability = JSON.parse(await readFile(join(desktop, 'src-tauri/capabilities/default.json'), 'utf8'));
assert.deepEqual(capability.windows, ['main']);
assert.ok(capability.permissions.includes('core:window:allow-destroy'));

const html = await readFile(join(process.env.MB_DIST || join(desktop, 'dist'), 'index.html'), 'utf8');
const files = new Map([
  ['/', ['text/html', html.replace('<head>', '<head><script type="module" src="/__test/ipc.js"></script>')]],
  ['/__test/ipc.js', ['text/javascript', await readFile(new URL('tab-accessibility-ipc.mjs', import.meta.url))]],
  ['/__test/tauri-mocks.js', ['text/javascript', await readFile(fileURLToPath(import.meta.resolve('@tauri-apps/api/mocks')))]],
]);
const pressureDocuments = new Map();

export function registerPressureDocuments(entries) {
  for (const [path, text] of entries) pressureDocuments.set(path, text);
}
for (const locale of ['zh-CN', 'en-US']) {
  const name = 'field-notes.' + locale + '.md';
  files.set('/samples/' + name, ['text/plain', await readFile(join(desktop, 'samples', name))]);
}
const server = await preview({
  root: desktop,
    build: { outDir: process.env.MB_DIST || 'dist' },
  configFile: false,
  logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'tab-accessibility-fixture',
    configurePreviewServer({ middlewares }) {
      middlewares.use((request, response, next) => {
        const fixture = files.get(request.url);
        if (!fixture) return next();
        const [type, content] = fixture;
        response.setHeader('Content-Type', type + '; charset=utf-8');
        response.end(content);
      });
      middlewares.use((request, response, next) => {
        const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
        const encodedPath = pathname.match(/^\/__pressure\/([^/]+)$/)?.[1];
        if (!encodedPath) return next();
        let documentPath;
        try {
          documentPath = decodeURIComponent(encodedPath);
        } catch {
          response.statusCode = 400;
          response.end('Invalid pressure corpus path');
          return;
        }
        const content = pressureDocuments.get(documentPath);
        if (content === undefined) {
          response.statusCode = 404;
          response.end('Unknown pressure corpus path');
          return;
        }
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.end(content);
      });
    },
  }],
});
const engine = process.argv[2] === 'webkit' ? webkit : chromium;
const browser = await engine.launch(engine === webkit && process.env.MB_WEBKIT_PATH
  ? { executablePath: process.env.MB_WEBKIT_PATH } : {});
const errors = [];
async function createContext(options = {}) {
  return browser.newContext({
    viewport: { width: 1120, height: 800 },
    locale: options.language ?? 'zh-CN',
    colorScheme: options.colorScheme ?? 'light',
    deviceScaleFactor: options.deviceScaleFactor ?? 1,
  });
}
async function launchInContext(context, options = {}) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.stack || error.message || String(error)));
  await page.addInitScript(value => { window.__markdownBuddyOptions = value; }, options);
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__markdownBuddyFixture?.windowCloseReady());
  return page;
}
async function launch(options = {}) {
  const page = await browser.newPage({
    viewport: { width: options.width ?? 1120, height: options.height ?? 800 },
    locale: options.language ?? 'zh-CN',
    colorScheme: options.colorScheme ?? 'light',
  });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.stack || error.message || String(error)));
  await page.addInitScript(value => { window.__markdownBuddyOptions = value; }, options);
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => window.__markdownBuddyFixture?.windowCloseReady());
  return page;
}
async function capture(page, name) {
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, name + '.png'), animations: 'disabled' });
  }
}
async function appendText(page, text) {
  const editor = page.locator('.cm-content[contenteditable="true"]');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
  assert.ok((await editor.innerText()).includes(text));
}

async function selectEditorText(page, text) {
  const coordinates = await page.evaluate(needle => {
    const editor = document.querySelector('.cm-content');
    if (!editor) throw new Error('The editor is not mounted');
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const start = node.nodeValue?.indexOf(needle) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + needle.length);
      const rect = range.getBoundingClientRect();
      return { left: rect.left + 0.5, right: rect.right - 0.5, y: rect.top + rect.height / 2 };
    }
    throw new Error('Could not find selected text in the editor');
  }, text);
  await page.mouse.move(coordinates.left, coordinates.y);
  await page.mouse.down();
  await page.mouse.move(coordinates.right, coordinates.y, { steps: 6 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.getSelection()?.toString()), text);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export { launch, launchInContext, createContext, capture, appendText, selectEditorText, browser, server, errors };
