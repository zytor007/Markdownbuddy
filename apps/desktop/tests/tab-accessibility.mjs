import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const screenshotDir = process.env.MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR;
// Tauri's onCloseRequested calls destroy even on the clean-window path.
// mockIPC cannot detect missing native permissions.
const capability = JSON.parse(await readFile(join(desktop, 'src-tauri/capabilities/default.json'), 'utf8'));
assert.deepEqual(capability.windows, ['main']);
assert.ok(capability.permissions.includes('core:window:allow-destroy'));

const html = await readFile(join(desktop, 'dist/index.html'), 'utf8');
const files = new Map([
  ['/', ['text/html', html.replace('<head>', '<head><script type="module" src="/__test/ipc.js"></script>')]],
  ['/__test/ipc.js', ['text/javascript', await readFile(new URL('tab-accessibility-ipc.mjs', import.meta.url))]],
  ['/__test/tauri-mocks.js', ['text/javascript', await readFile(fileURLToPath(import.meta.resolve('@tauri-apps/api/mocks')))]],
]);
for (const locale of ['zh-CN', 'en-US']) {
  const name = 'field-notes.' + locale + '.md';
  files.set('/samples/' + name, ['text/plain', await readFile(join(desktop, 'samples', name))]);
}
const server = await preview({
  root: desktop,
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
    },
  }],
});
const browser = await chromium.launch();
const errors = [];
async function launch(options = {}) {
  const page = await browser.newPage({ viewport: { width: 1120, height: 800 }, locale: options.language ?? 'zh-CN' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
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
try {
  const page = await launch();
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 2);
  await page.waitForFunction(() => window.__markdownBuddyDocumentListenerReady === true);
  const tabs = page.getByRole('tab');
  const firstName = 'same.md — /workspace/a/same.md';
  const secondName = 'same.md — /workspace/b/same.md';
  assert.equal(await tabs.count(), 2);
  assert.equal(await page.getByRole('tab', { name: firstName }).count(), 1);
  assert.equal(await page.getByRole('tab', { name: secondName }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '关闭 same.md — /workspace/a/same.md' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: '关闭 same.md — /workspace/b/same.md' }).count(), 1);
  assert.equal(await tabs.nth(0).innerText(), 'same.md · a');
  assert.equal(await tabs.nth(1).innerText(), 'same.md · b');

  const second = page.getByRole('tab', { name: secondName });
  await second.focus();
  await second.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), firstName);
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: firstName }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('tab', { name: firstName }).getAttribute('aria-selected'), 'true');

  await page.getByRole('button', { name: '关闭 same.md — /workspace/a/same.md' }).click();
  await page.waitForFunction(() => document.querySelector('[role="tablist"]') === null);
  await page.waitForFunction(() => document.querySelector('.app-status-path')?.getAttribute('title') === '/workspace/b/same.md');
  assert.equal(await page.locator('.app-status-path').innerText(), 'same.md');

  await page.keyboard.press('ControlOrMeta+E');
  await page.waitForSelector('.cm-content[contenteditable="true"]');
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' LOCAL DRAFT REVIEW ME');
  await page.evaluate(() => window.__markdownBuddyFixture.changeActiveFile());
  await page.getByRole('button', { name: '查看差异' }).waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: '接受磁盘上的版本' }).count(), 0);

  await page.getByRole('button', { name: '另存为 UTF-8' }).click();
  await page.getByText('已另存为 UTF-8：/workspace/b/same-utf8.md（原始文件未改动）').waitFor({ state: 'visible' });
  assert.deepEqual(await page.evaluate(() => window.__markdownBuddyFixture.savedCopy()), {
    path: '/workspace/b/same-utf8.md',
    text: '# Duplicate name\n\nKeyboard-accessible tab test.\n LOCAL DRAFT REVIEW ME',
  });

  await page.getByRole('button', { name: '查看差异' }).click();
  const diff = page.getByRole('dialog', { name: '磁盘上的改动' });
  await diff.waitFor({ state: 'visible' });
  assert.match(await diff.innerText(), /LOCAL DRAFT REVIEW ME/);
  assert.match(await diff.innerText(), /Disk revision from another editor/);

  // The narrow-width pass protects both the modal's readable area and the page edge.
  // Screenshots are opt-in so ordinary CI runs stay free of machine-specific artifacts.
  await page.setViewportSize({ width: 360, height: 640 });
  const diffLayout = await page.evaluate(() => {
    const dialog = document.querySelector('.app-diff-dialog');
    const banner = document.querySelector('.app-banner[data-tone="notice"]');
    if (!dialog || !banner) throw new Error('Expected the open diff and disk-change banner');
    const dialogRect = dialog.getBoundingClientRect();
    const bannerRect = banner.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
      dialogLeft: dialogRect.left,
      dialogRight: dialogRect.right,
      bannerLeft: bannerRect.left,
      bannerRight: bannerRect.right,
    };
  });
  assert.ok(diffLayout.pageWidth <= diffLayout.viewportWidth, `narrow page overflowed horizontally: ${JSON.stringify(diffLayout)}`);
  assert.ok(diffLayout.dialogLeft >= 0 && diffLayout.dialogRight <= diffLayout.viewportWidth, `diff escaped viewport: ${JSON.stringify(diffLayout)}`);
  assert.ok(diffLayout.bannerLeft >= 0 && diffLayout.bannerRight <= diffLayout.viewportWidth, `change banner escaped viewport: ${JSON.stringify(diffLayout)}`);
  assert.ok(await diff.locator('.app-diff-body').evaluate(body => body.scrollHeight <= body.clientHeight + 1),
    'Short changes, including empty lines, must fit without scrolling');
  await capture(page, 'diff-at-360');
  await page.setViewportSize({ width: 320, height: 250 });
  assert.ok(await diff.locator('.app-diff-body').evaluate(el => el.clientHeight >= 54));
  await diff.getByRole('button', { name: '拒绝这次变更' }).scrollIntoViewIfNeeded();
  assert.ok(await diff.locator('.app-diff-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 360, height: 640 });
  await diff.getByRole('button', { name: '收起' }).click();
  await page.getByRole('button', { name: '查看差异' }).waitFor({ state: 'visible' });

  await page.getByRole('button', { name: '拒绝这次变更' }).click();
  assert.match(await editor.innerText(), /LOCAL DRAFT REVIEW ME/);
  await page.getByRole('button', { name: '关闭 same.md' }).click();
  const closeDialog = page.getByRole('dialog', { name: '关闭前要保存「same.md」的修改吗？' });
  await closeDialog.waitFor({ state: 'visible' });
  const closeLayout = await closeDialog.boundingBox();
  assert.ok(closeLayout, 'close confirmation should have a visible box');
  assert.ok(closeLayout.x >= 0 && closeLayout.x + closeLayout.width <= 360, `close confirmation escaped viewport: ${JSON.stringify(closeLayout)}`);
  await capture(page, 'close-confirmation-at-360');
  await closeDialog.getByRole('button', { name: '保存并关闭' }).click();
  await closeDialog.getByRole('alert').filter({ hasText: '磁盘文件已变化' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__markdownBuddyFixture.saves()), []);
  await closeDialog.getByRole('button', { name: '另存为 UTF-8 并关闭' }).waitFor();
  await capture(page, 'close-conflict-at-360');
  await closeDialog.getByRole('button', { name: '继续编辑' }).click();
  await closeDialog.waitFor({ state: 'detached' });
  assert.match(await editor.innerText(), /LOCAL DRAFT REVIEW ME/);

  await page.waitForFunction(() => window.__markdownBuddyFixture.windowCloseReady());
  await page.evaluate(() => window.__markdownBuddyFixture.requestWindowClose());
  const quitDialog = page.getByRole('dialog', { name: '退出 MarkdownBuddy？' });
  await quitDialog.waitFor({ state: 'visible' });
  assert.match(await quitDialog.innerText(), /same\.md/);
  const quitLayout = await quitDialog.boundingBox();
  assert.ok(quitLayout, 'application quit confirmation should have a visible box');
  assert.ok(quitLayout.x >= 0 && quitLayout.x + quitLayout.width <= 360, `quit confirmation escaped viewport: ${JSON.stringify(quitLayout)}`);
  await capture(page, 'app-close-confirmation-at-360');
  await quitDialog.getByRole('button', { name: '继续使用' }).click();
  await quitDialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.windowDestroyed()), 0, 'cancelling app close must keep the native window alive');

  await page.evaluate(() => window.__markdownBuddyFixture.requestWindowClose());
  await page.getByRole('dialog', { name: '退出 MarkdownBuddy？' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '保存并退出' }).click();
  await quitDialog.getByRole('alert').filter({ hasText: '/workspace/b/same.md' }).waitFor();
  assert.equal(await page.evaluate(() => window.__markdownBuddyFixture.windowDestroyed()), 0);
  await quitDialog.getByRole('button', { name: '保留草稿并退出' }).click();
  await page.waitForFunction(() => window.__markdownBuddyFixture.windowDestroyed() === 1);
  assert.deepEqual(await page.evaluate(() => window.__markdownBuddyFixture.saves()), []);
  await page.reload();
  await page.getByRole('button', { name: '恢复草稿' }).click();
  await editor.filter({ hasText: 'LOCAL DRAFT REVIEW ME' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('cm-content'));
  await page.close();

  const multi = await launch();
  await multi.locator('.app-prose h1').waitFor();
  await multi.keyboard.press('ControlOrMeta+E');
  await appendText(multi, 'draft B');
  await multi.getByRole('tab', { name: firstName }).click();
  await multi.waitForFunction(() => document.querySelector('.app-status-path')?.title === '/workspace/a/same.md');
  await appendText(multi, 'draft A');
  await multi.evaluate(() => window.__markdownBuddyFixture.failSaveFor('/workspace/b/same.md'));
  await multi.evaluate(() => window.__markdownBuddyFixture.requestWindowClose());
  const quit = multi.getByRole('dialog');
  await quit.waitFor({ state: 'visible' });
  assert.equal(await quit.getByRole('listitem').count(), 2);
  await quit.getByRole('button', { name: '保存并退出' }).click();
  await quit.getByRole('alert').filter({ hasText: '磁盘已满' }).waitFor();
  assert.equal(await quit.getByRole('listitem').count(), 1);
  assert.equal(await multi.evaluate(() => window.__markdownBuddyFixture.windowDestroyed()), 0);
  await capture(multi, 'quit-retry');
  await multi.evaluate(() => window.__markdownBuddyFixture.failSaveFor(null));
  await quit.getByRole('button', { name: '保存并退出' }).click();
  await multi.waitForFunction(() => window.__markdownBuddyFixture.windowDestroyed() === 1);
  const writes = await multi.evaluate(() => window.__markdownBuddyFixture.saves());
  assert.deepEqual(writes.map(write => write.path), ['/workspace/a/same.md', '/workspace/b/same.md']);
  assert.match(writes[0].text, /draft A/);
  assert.match(writes[1].text, /draft B/);
  await multi.close();

  const legacy = await launch({ blockedPath: '/workspace/b/same.md' });
  await legacy.locator('.app-prose h1').waitFor();
  await legacy.keyboard.press('ControlOrMeta+E');
  await appendText(legacy, 'legacy draft B');
  await legacy.getByRole('tab', { name: firstName }).click();
  await legacy.waitForFunction(() => document.querySelector('.app-status-path')?.title === '/workspace/a/same.md');
  await legacy.getByRole('button', { name: '关闭 ' + secondName }).click();
  await legacy.getByRole('dialog').getByRole('button', { name: '另存为 UTF-8 并关闭' }).click();
  await legacy.getByRole('dialog').waitFor({ state: 'detached' });
  assert.match((await legacy.evaluate(() => window.__markdownBuddyFixture.savedCopy())).text, /legacy draft B/);
  assert.equal(await legacy.locator('.app-status-path').getAttribute('title'), '/workspace/a/same.md');
  await legacy.evaluate(() => window.__markdownBuddyFixture.requestWindowClose());
  await legacy.waitForFunction(() => window.__markdownBuddyFixture.windowDestroyed() === 1);
  await legacy.close();

  const drop = await launch({ startEmpty: true });
  await drop.locator('.start-page').waitFor();
  const drag = event => drop.evaluate(name => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
    event: name,
    payload: { paths: ['/workspace/a/same.md', '/workspace/b/same.md', '/workspace/a/same.md'], position: { x: 20, y: 60 } },
  }), event);
  await drag('tauri://drag-enter');
  await drop.locator('.app[data-dragging]').waitFor();
  await drag('tauri://drag-drop');
  await drop.locator('.app[data-dragging]').waitFor({ state: 'detached' });
  await drop.getByRole('tab', { name: secondName }).waitFor();
  assert.equal(await drop.getByRole('tab').count(), 2);
  await drop.keyboard.press('ControlOrMeta+E');
  await appendText(drop, 'edited B');
  await drop.evaluate(() => window.__markdownBuddyFixture.failSaveFor('/workspace/b/same.md'));
  await drop.getByRole('button', { name: '保存', exact: true }).click();
  await drop.getByRole('alert').getByRole('button', { name: '另存为 UTF-8' }).click();
  assert.match((await drop.evaluate(() => window.__markdownBuddyFixture.savedCopy())).text, /edited B/);
  await drop.getByRole('tab', { name: firstName }).click();
  await drop.getByRole('button', { name: '阅读设置' }).click();
  await drop.getByRole('button', { name: '检查更新' }).click();
  const install = drop.getByRole('button', { name: '下载并安装' });
  await install.waitFor();
  assert.ok(await install.isDisabled(), 'An installer must not exit over a background draft');
  await drop.getByText('仍有未保存的文稿，安装和重启已暂停。').waitFor();
  await drop.close();

  const writing = await launch({ startEmpty: true });
  const create = writing.getByRole('button', { name: '新建 Markdown 文件…' });
  await create.waitFor();
  await writing.evaluate(() => window.__markdownBuddyFixture.chooseTarget(null));
  await create.click();
  await writing.locator('.start-page').waitFor();
  await writing.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/notes.md'));
  await writing.keyboard.press('ControlOrMeta+N');
  const editable = writing.locator('.cm-content[contenteditable="true"]');
  await editable.waitFor();
  for (const name of ['编辑', '源码', '源码', '编辑']) {
    await writing.getByRole('button', { name, exact: true }).click();
    await writing.waitForFunction(() => document.activeElement?.classList.contains('cm-content'));
  }
  const text = '# 年度回顾\n\n已经完成的 **修订**。';
  await writing.keyboard.insertText(text);
  await writing.locator('.app-statusbar [role="status"]').filter({ hasText: '未保存' }).waitFor();
  assert.equal(await writing.locator('.workspace-file-size').count(), 0);
  await capture(writing, 'editor-dirty');
  await writing.keyboard.press('ControlOrMeta+S');
  await writing.waitForFunction(() => window.__markdownBuddyFixture.saves().length === 1);
  await writing.locator('.workspace-file-size').waitFor();
  assert.deepEqual(await writing.evaluate(() => window.__markdownBuddyFixture.saves()), [
    { path: '/workspace/notes.md', text },
  ]);
  await writing.keyboard.insertText('追加在草稿中的内容。');
  await writing.getByRole('button', { name: '阅读', exact: true }).click();
  await writing.locator('.app-prose strong').filter({ hasText: '修订' }).waitFor();
  await writing.setViewportSize({ width: 360, height: 640 });
  await writing.evaluate(() => {
    window.__markdownBuddyFixture.chooseTarget('/workspace/notes.html');
    window.__markdownBuddyFixture.failExport(true);
  });
  await writing.locator('.workspace-export').click();
  const dialog = writing.getByRole('dialog', { name: '导出文档' });
  await dialog.getByText('导出会包含未保存的修改。原文仍需单独保存。').waitFor();
  assert.equal(await dialog.getAttribute('aria-describedby'), 'export-unsaved');
  await dialog.getByRole('button', { name: '选择位置并导出' }).click();
  await dialog.getByRole('alert').filter({ hasText: '导出失败' }).waitFor();
  assert.deepEqual(await writing.evaluate(() => window.__markdownBuddyFixture.exportsWritten()), []);
  await writing.evaluate(() => window.__markdownBuddyFixture.failExport(false));
  await dialog.getByRole('button', { name: '再次导出' }).click();
  await dialog.getByText('导出完成').waitFor();
  const exported = await writing.evaluate(() => {
    const [file] = window.__markdownBuddyFixture.exportsWritten();
    const doc = new DOMParser().parseFromString(file.contents, 'text/html');
    return [file.sourcePath, file.targetPath, file.format, doc.querySelector('h1')?.textContent,
      doc.querySelector('strong')?.textContent, doc.body.textContent.includes('追加在草稿中的内容。')];
  });
  assert.deepEqual(exported, ['/workspace/notes.md', '/workspace/notes.html', 'html', '年度回顾', '修订', true]);
  assert.equal(await writing.evaluate(() => window.__markdownBuddyFixture.saves().length), 1);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture(writing, 'export-at-360');
  await dialog.getByRole('button', { name: 'Typst 源码' }).click();
  assert.equal(await dialog.getByText('导出完成').count(), 0);
  await writing.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/notes.typ'));
  await dialog.getByRole('button', { name: '选择位置并导出' }).click();
  await dialog.getByText('导出完成').waitFor();
  const typst = await writing.evaluate(() => window.__markdownBuddyFixture.exportsWritten()[1]);
  assert.equal(typst.format, 'typst');
  assert.match(typst.contents, /年度回顾/);
  assert.match(typst.contents, /追加在草稿中的内容/);
  await writing.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await writing.locator('.workspace-export').evaluate(el => document.activeElement === el));
  await writing.close();

  const outlinePage = await launch({
    text: Array.from({ length: 130 }, (_, n) =>
      `## 第 ${n + 1} 节 · ${n % 10 === 0 ? '笔记' : '记录'}\n\n${'本节正文。'.repeat(28)}\n`).join('\n'),
  });
  await outlinePage.emulateMedia({ reducedMotion: 'reduce' });
  const filter = outlinePage.getByRole('searchbox', { name: '筛选标题' });
  await filter.waitFor();
  const list = outlinePage.locator('.app-outline-list');
  const current = outlinePage.locator('.app-outline-item[aria-current="location"]');
  async function assertVisibleSection(number) {
    await outlinePage.waitForFunction(prefix => {
      const pane = document.querySelector('.app-doc-scroll')?.getBoundingClientRect();
      const heading = [...document.querySelectorAll('.app-prose h2')]
        .find(node => node.textContent.startsWith(prefix))?.getBoundingClientRect();
      return pane && heading && heading.top >= pane.top && heading.bottom <= pane.bottom;
    }, `第 ${number} 节`);
  }
  const focusedText = () => outlinePage.evaluate(() => document.activeElement?.textContent);
  // A scheduled follow must neither displace a keyboard user in the outline
  // nor fire after a new section has become current.
  const scrollPane = outlinePage.locator('.app-doc-scroll');
  await scrollPane.focus();
  await scrollPane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await current.filter({ hasText: '第 130 节' }).waitFor();
  await outlinePage.waitForFunction(() => {
    const link = document.querySelector('.app-outline-item[aria-current]');
    const nav = document.querySelector('.app-outline-list');
    return link && nav && link.getBoundingClientRect().bottom <= nav.getBoundingClientRect().bottom + 1;
  });
  assert.ok(await scrollPane.evaluate(el => document.activeElement === el));
  await scrollPane.evaluate(el => { el.scrollTop = 0; });
  await current.filter({ hasText: '第 1 节' }).waitFor();
  await list.locator('button').last().focus();
  await outlinePage.waitForTimeout(200);
  assert.ok(await list.locator('button').last().evaluate(el =>
    document.activeElement === el && el.getBoundingClientRect().bottom <=
      el.closest('nav').getBoundingClientRect().bottom + 1));
  await filter.fill('不存在的标题');
  await outlinePage.locator('.app-outline-empty').filter({ hasText: '没有找到' }).waitFor();
  await filter.press('Escape');
  assert.equal(await list.locator('.app-outline-item').count(), 130);
  assert.equal(await list.locator('[tabindex="0"]').count(), 1);
  await filter.press('ArrowDown');
  assert.equal(await focusedText(), '第 1 节 · 笔记');
  await outlinePage.keyboard.press('End');
  assert.equal(await focusedText(), '第 130 节 · 记录');
  await outlinePage.keyboard.press('ArrowUp');
  assert.equal(await focusedText(), '第 129 节 · 记录');
  await outlinePage.keyboard.press('Home');
  assert.equal(await focusedText(), '第 1 节 · 笔记');
  await outlinePage.keyboard.press('Tab');
  assert.equal(await outlinePage.evaluate(() => document.activeElement?.className), 'app-doc-scroll');
  await filter.fill('第 76 节');
  await filter.press('Enter');
  await current.filter({ hasText: '第 76 节' }).waitFor();
  await assertVisibleSection(76);
  await filter.press('Escape');
  await outlinePage.waitForFunction(() => {
    const link = document.querySelector('.app-outline-item[aria-current]');
    const nav = document.querySelector('.app-outline-list');
    // Scroll offsets are rounded to physical pixels. DOMRects keep fractional CSS pixels.
    return link && nav && link.getBoundingClientRect().bottom <= nav.getBoundingClientRect().bottom + 0.5 &&
      link.getBoundingClientRect().top >= nav.getBoundingClientRect().top - 0.5;
  });
  await outlinePage.emulateMedia({ reducedMotion: 'no-preference' });
  await filter.press('ArrowUp');
  await outlinePage.keyboard.press('Enter');
  await current.filter({ hasText: '第 130 节' }).waitFor();
  await assertVisibleSection(130);
  await filter.fill('笔记');
  assert.equal(await list.locator('.app-outline-item').count(), 13);
  await list.getByRole('button', { name: '第 91 节 · 笔记' }).click();
  await current.filter({ hasText: '第 91 节' }).waitFor();
  await assertVisibleSection(91);
  await capture(outlinePage, 'outline-filter');
  await outlinePage.setViewportSize({ width: 320, height: 480 });
  const select = outlinePage.getByRole('combobox', { name: '大纲' });
  await select.waitFor();
  assert.equal(await select.locator('option').count(), 14);
  await select.selectOption({ index: 5 });
  await assertVisibleSection(41);
  await outlinePage.waitForFunction(() => document.querySelector('.workspace-outline-select')?.selectedIndex === 5);
  assert.ok(await outlinePage.locator('.app-outline').evaluate(el => el.scrollWidth <= el.clientWidth));
  await capture(outlinePage, 'outline-at-320');
  await outlinePage.getByRole('tab', { name: firstName }).click();
  await outlinePage.waitForFunction(() => document.querySelector('.app-status-path')?.title === '/workspace/a/same.md');
  assert.equal(await filter.inputValue(), '');
  assert.equal(await select.locator('option').count(), 131);
  await outlinePage.close();

  for (const language of ['zh-CN', 'en-US']) {
    const start = await launch({ startEmpty: true, language });
    const heading = language === 'zh-CN' ? '晨间观鸟手记' : 'Morning bird notes';
    const sample = start.getByRole('button', { name: new RegExp(heading) });
    await sample.waitFor();
    assert.match(await start.locator('.start-hint').innerText(), language === 'zh-CN' ? /拖入/ : /Drop/);
    await capture(start, 'start-' + language);
    await start.setViewportSize({ width: 360, height: 640 });
    assert.ok(await start.locator('.start-page').evaluate(el => el.scrollWidth <= el.clientWidth));
    await capture(start, 'start-narrow-' + language);
    await sample.click();
    await start.locator('.app-prose h1').filter({ hasText: heading }).waitFor();
    await start.locator('.app-prose table tbody tr').first().waitFor();
    assert.equal(await start.locator('.app-prose h1').evaluate(el => getComputedStyle(el).marginTop), '0px');
    assert.equal(await start.locator('.app-prose table tbody tr').count(), 3);
    if (language === 'zh-CN') await capture(start, 'reading-at-360');
    await start.setViewportSize({ width: 1120, height: 800 });
    await start.locator('.app-prose table').waitFor();
    await capture(start, 'reading-' + language);
    if (language === 'en-US') {
      await start.emulateMedia({ colorScheme: 'dark' });
      await start.waitForFunction(() => getComputedStyle(document.querySelector('.app-main')).backgroundColor !== 'rgb(255, 255, 255)');
      await capture(start, 'reading-dark');
    }
    const sort = start.locator('[data-table-sort="2"]');
    await sort.press('Enter');
    const counts = start.locator('.app-prose table tbody tr td:nth-child(3)');
    assert.deepEqual(await counts.allTextContents(), ['3', '4', '7']);
    await start.locator('[data-table-menu-toggle]').click();
    await start.locator('[data-table-menu]:visible').waitFor();
    await capture(start, 'table-' + language);
    await start.locator('[data-table-menu-toggle]').click();
    await start.locator('[data-table-sort="2"]').press('Enter');
    assert.deepEqual(await counts.allTextContents(), ['7', '4', '3']);
    await start.locator('[data-table-sort="2"]').press('Enter');
    assert.deepEqual(await counts.allTextContents(), ['4', '7', '3']);
    const math = start.locator('[data-math-state="rendered"]');
    await start.locator('.app-prose h2').nth(1).evaluate(el => el.scrollIntoView());
    const chart = start.locator('figure[data-graph-state="rendered"] svg').first();
    await chart.waitFor();
    const geometry = await chart.evaluate(svg => ({
      bars: [...svg.querySelectorAll('path')].filter(p => {
        const box = p.getBBox();
        return box.width > 20 && box.height > 50 && p.getAttribute('fill') !== 'none';
      }).length,
      ticks: [...svg.querySelectorAll('text')].filter(el => /^[0-9]$/.test(el.textContent))
        .map(el => el.getBoundingClientRect().top).sort((a, b) => a - b),
    }));
    assert.ok(geometry.bars >= 3, JSON.stringify(geometry));
    assert.ok(geometry.ticks.length > 1 && geometry.ticks.every((y, i, a) => !i || y - a[i-1] >= 10));
    await math.first().waitFor();
    await start.locator('.app-prose h2').nth(1).evaluate(el => {
      const pane = el.closest('.app-doc-scroll');
      pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 18;
    });
    await capture(start, 'chart-formula-' + language);
    await start.setViewportSize({ width: 320, height: 480 });
    const settings = start.locator('[aria-controls="app-settings-dialog"]');
    await settings.press('Enter');
    const panel = start.locator('.app-settings-panel');
    await panel.waitFor();
    const size = panel.locator('input[type=range]').first();
    await size.press('End');
    assert.equal(await size.inputValue(), await size.getAttribute('max'));
    await capture(start, 'settings-at-320-' + language);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await start.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.ok(await settings.evaluate(el => document.activeElement === el));
    await start.locator('.app-doc-scroll').evaluate(el => { el.scrollTop = 0; });
    await start.locator('.app-prose h1').waitFor();
    await capture(start, 'large-text-at-320-' + language);
    assert.ok(await start.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await start.close();
  }
  assert.deepEqual(errors, []);
  console.log('UI smoke passed: tabs, multiple-file drop, disk conflicts, draft recovery, save retry, clean close, create, HTML and Typst export, filtered outline navigation and bilingual samples.');
} finally {
  await browser.close();
  await server.close();
}
