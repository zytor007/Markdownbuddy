import assert from 'node:assert/strict';
import { launch, capture, appendText, selectEditorText, browser, server, errors } from './browser-fixture.mjs';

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
  await drop.getByRole('button', { name: '更多操作' }).click();
  await drop.getByRole('button', { name: '阅读设置', exact: true }).click();
  await drop.getByRole('button', { name: '检查更新' }).click();
  const install = drop.getByRole('button', { name: '下载并安装' });
  await install.waitFor();
  assert.ok(await install.isDisabled(), 'An installer must not exit over a background draft');
  await drop.getByText('仍有未保存的文稿，安装和重启已暂停。').waitFor();
  await drop.close();

  const writing = await launch({ startEmpty: true });
  assert.equal(await writing.locator('.app-statusbar').count(), 0,
    'an empty start page should not reserve a status bar for the missing document');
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
  const undoButton = writing.getByRole('button', { name: '撤销' });
  const redoButton = writing.getByRole('button', { name: '重做' });
  assert.ok(await undoButton.isDisabled());
  assert.ok(await redoButton.isDisabled());
  const text = '# 年度回顾\n\n已经完成的 **修订**。';
  await writing.keyboard.insertText(text);
  await selectEditorText(writing, '已经完成的');
  assert.equal(await writing.evaluate(() => document.activeElement?.classList.contains('cm-content')), true);
  await capture(writing, 'editor-selection');
  await writing.getByRole('button', { name: '加粗所选文字' }).click();
  assert.equal(await writing.evaluate(() => document.activeElement?.classList.contains('cm-content')), true,
    'formatting must keep keyboard focus in the editor');
  assert.equal(await writing.evaluate(() => window.getSelection()?.toString()), '已经完成的',
    'toolbar mouse interaction must preserve the editor selection');
  const formatted = '# 年度回顾\n\n**已经完成的** **修订**。';
  assert.ok(await undoButton.isEnabled());
  assert.ok(await redoButton.isDisabled());
  await writing.getByRole('button', { name: '加粗所选文字' }).click();
  await writing.getByRole('button', { name: '撤销' }).waitFor();
  await writing.getByRole('button', { name: '源码', exact: true }).click();
  assert.deepEqual(await editable.locator('.cm-line').allTextContents(), text.split('\n'),
    'clicking bold a second time should remove its wrapper without losing the selection text');
  await writing.getByRole('button', { name: '撤销' }).click();
  assert.deepEqual(await editable.locator('.cm-line').allTextContents(), formatted.split('\n'),
    'undo should restore the prior bold span as one distinct toolbar action');
  await writing.getByRole('button', { name: '编辑', exact: true }).click();
  await capture(writing, 'editor-format');
  assert.ok(await writing.getByRole('button', { name: '更多操作' }).isVisible(),
    'secondary actions should be grouped behind a menu at tablet and compact desktop widths');
  assert.equal(await writing.locator('.app-fontsize').isVisible(), false);
  assert.equal(await writing.locator('.workspace-tools').isVisible(), false);
  const moreActions = writing.getByRole('button', { name: '更多操作' });
  await moreActions.click();
  await writing.getByRole('button', { name: '阅读设置', exact: true }).waitFor();
  await writing.keyboard.press('Escape');
  assert.equal(await writing.evaluate(() => document.activeElement?.getAttribute('aria-label')), '更多操作');
  await writing.setViewportSize({ width: 900, height: 800 });
  assert.equal(await writing.locator('.workspace-export').isVisible(), false);
  assert.equal(await writing.locator('.workspace-outline-toggle').isVisible(), false);
  await moreActions.click();
  await writing.locator('.workspace-overflow-panel').getByRole('button', { name: '导出文档' }).waitFor();
  await writing.keyboard.press('Escape');
  await writing.setViewportSize({ width: 360, height: 640 });
  assert.ok(await writing.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'the editor toolbar should wrap without widening the mobile workspace');
  assert.ok(await writing.locator('.app-toolbar').evaluate(el => el.clientHeight <= 52),
    'the mobile workspace header should stay on one compact row');
  await moreActions.click();
  await writing.getByRole('button', { name: '打开', exact: true }).waitFor();
  await writing.getByRole('button', { name: '导出文档' }).waitFor();
  await capture(writing, 'more-actions-at-360');
  await writing.keyboard.press('Escape');
  assert.equal(await writing.evaluate(() => document.activeElement?.getAttribute('aria-label')), '更多操作',
    'Escape should close the mobile actions panel and restore focus');
  const formatButtons = writing.locator('.workspace-formatbar-tools .workspace-format-button');
  assert.equal(await formatButtons.count(), 11);
  const formatbar = writing.locator('.workspace-formatbar');
  assert.ok(await formatbar.evaluate(el => el.clientHeight <= 48),
    'formatting controls should fit in one compact mobile row');
  assert.equal(await writing.locator('.workspace-formatbar-hint').isVisible(), false,
    'the mobile formatting row should prioritize document space');
  const formatGroupRows = await writing.locator('.workspace-formatbar-group').evaluateAll(groups =>
    groups.map(group => Math.round(group.getBoundingClientRect().top)));
  assert.equal(new Set(formatGroupRows).size, 1,
    'formatting groups should stay on one aligned row');
  assert.ok(await formatbar.evaluate(el => el.scrollWidth > el.clientWidth),
    'the compact formatting row should expose overflow through horizontal scrolling');
  await capture(writing, 'editor-format-at-360');
  await formatbar.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  assert.ok(await formatButtons.last().evaluate(el => {
    const bar = el.closest('.workspace-formatbar').getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return rect.left >= bar.left && rect.right <= bar.right && rect.bottom <= bar.bottom;
  }), 'horizontal scrolling should reveal the final formatting action');
  await writing.setViewportSize({ width: 1120, height: 800 });
  await writing.getByRole('button', { name: '源码', exact: true }).click();
  // All three source lines fit in the viewport. innerText would count the
  // placeholder <br> in CodeMirror's empty line as an extra newline.
  const sourceLines = () => editable.locator('.cm-line').allTextContents();
  assert.deepEqual(await sourceLines(), formatted.split('\n'));
  await writing.getByRole('button', { name: '撤销' }).click();
  assert.ok(await redoButton.isEnabled());
  assert.deepEqual(await sourceLines(), text.split('\n'));
  await writing.getByRole('button', { name: '重做' }).click();
  assert.ok(await redoButton.isEnabled(), 'the second formatting action should still be available to redo');
  assert.deepEqual(await sourceLines(), formatted.split('\n'));
  await writing.getByRole('button', { name: '重做' }).click();
  await writing.waitForFunction(() =>
    document.querySelector('.workspace-formatbar-history [aria-label="重做"]')?.disabled === true);
  assert.deepEqual(await sourceLines(), text.split('\n'));
  await writing.getByRole('button', { name: '编辑', exact: true }).click();
  await writing.locator('.app-statusbar [role="status"]').filter({ hasText: '未保存' }).waitFor();
  assert.equal(await writing.locator('.workspace-file-size').count(), 0);
  await capture(writing, 'editor-dirty');
  await writing.keyboard.press('ControlOrMeta+S');
  await writing.waitForFunction(() => window.__markdownBuddyFixture.saves().length === 1);
  await writing.locator('.workspace-file-size').waitFor();
  assert.deepEqual(await writing.evaluate(() => window.__markdownBuddyFixture.saves()), [
    { path: '/workspace/notes.md', text },
  ]);
  await writing.keyboard.press('ControlOrMeta+End');
  await writing.keyboard.insertText('追加在草稿中的内容。');
  await writing.getByRole('button', { name: '阅读', exact: true }).click();
  await writing.locator('.app-prose strong').filter({ hasText: '修订' }).waitFor();
  await writing.setViewportSize({ width: 360, height: 640 });
  await writing.evaluate(() => {
    window.__markdownBuddyFixture.chooseTarget('/workspace/notes.html');
    window.__markdownBuddyFixture.failExport(true);
  });
  await writing.getByRole('button', { name: '更多操作' }).click();
  await writing.getByRole('button', { name: '导出文档' }).click();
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
      [...doc.querySelectorAll('strong')].map(el => el.textContent), doc.body.textContent.includes('追加在草稿中的内容。')];
  });
  assert.deepEqual(exported, ['/workspace/notes.md', '/workspace/notes.html', 'html', '年度回顾', ['修订'], true]);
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
  assert.equal(await writing.evaluate(() => document.activeElement?.getAttribute('aria-label')), '更多操作',
    'closing the mobile export dialog should return focus to its visible toolbar trigger');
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

  const trial = await launch({ startEmpty: true });
  await trial.locator('.start-count').nth(1).click();
  await trial.waitForFunction(() => window.getSelection()?.toString() === '7');
  await trial.keyboard.insertText('13');
  const copy = trial.locator('.start-save-draft');
  await trial.evaluate(() => window.__markdownBuddyFixture.chooseTarget(null));
  await copy.click();
  assert.deepEqual(await trial.locator('.start-count strong').allTextContents(), ['4', '13', '3']);
  assert.deepEqual(await trial.evaluate(() => window.__markdownBuddyFixture.saves()), []);
  await trial.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/scratch.md'));
  await trial.getByRole('textbox', { name: '编辑示例 Markdown' }).press('ControlOrMeta+s');
  await trial.waitForFunction(() => document.querySelector('.app-status-path')?.title === '/workspace/scratch.md'
    && window.__markdownBuddyFixture.saves().length === 1);
  const [saved] = await trial.evaluate(() => window.__markdownBuddyFixture.saves());
  assert.equal(saved.path, '/workspace/scratch.md');
  assert.match(saved.text, /柳树林 \| 13 \|/);
  assert.doesNotMatch(saved.text, /echarts/);
  await trial.close();

  for (const language of ['zh-CN', 'en-US']) {
    const recent = language === 'zh-CN' ? [
      { path: '/workspace/guide/setup.md', fileName: 'setup.md', openedAt: 1786500000000 },
      { path: '/workspace/notes.md', fileName: 'notes.md', openedAt: 1786413600000 },
    ] : [];
    const start = await launch({ startEmpty: true, language, recent });
    const heading = language === 'zh-CN' ? '晨间观鸟手记' : 'Morning bird notes';
    const sample = start.locator('.start-open-sample');
    await sample.waitFor();
    const workspaceColumns = await start.evaluate(() => {
      const recentRect = document.querySelector('.start-recent').getBoundingClientRect();
      const introRect = document.querySelector('.start-demo-card').getBoundingClientRect();
      return { recentRight: recentRect.right, introLeft: introRect.left };
    });
    assert.ok(workspaceColumns.recentRight < workspaceColumns.introLeft,
      'the desktop welcome screen should read as a file workspace with a recent-documents rail');
    const modeSwitch = start.locator('.app-toolbar .app-mode-switch');
    await modeSwitch.getByRole('button').nth(2).waitFor();
    assert.equal(await modeSwitch.getByRole('button').count(), 3,
      'the welcome screen should expose the preferred mode without requiring an open document');
    const title = start.locator('.start-cover h1');
    assert.equal(await title.innerText(), heading);
    assert.equal(await start.locator('.start-records tbody tr').count(), 3);
    const readLabel = language === 'zh-CN' ? '阅读' : 'Read';
    const editLabel = language === 'zh-CN' ? '编辑' : 'Edit';
    const sourceLabel = language === 'zh-CN' ? '源码' : 'Source';
    const mode = name => modeSwitch.getByRole('button', { name, exact: true });
    await start.evaluate(() => document.fonts.ready);
    await capture(start, 'start-' + language);
    if (language === 'en-US') {
      await start.emulateMedia({ colorScheme: 'dark' });
      await start.waitForFunction(() => document.querySelector('.app-main') &&
        getComputedStyle(document.querySelector('.app-main')).backgroundColor !== 'rgb(255, 255, 255)');
      await capture(start, 'start-dark');
      await start.emulateMedia({ colorScheme: 'light' });
    }
    const sortByCount = start.locator('.start-records th button').nth(2);
    const values = start.locator('.start-count strong');
    for (const expected of [['3', '4', '7'], ['7', '4', '3'], ['4', '7', '3']]) {
      await sortByCount.click();
      assert.deepEqual(await values.allTextContents(), expected);
    }
    const views = start.locator('.start-data-switch button');
    await views.last().click();
    const bars = start.locator('.start-bar strong');
    assert.deepEqual(await bars.allTextContents(), ['4', '7', '3']);
    await start.mouse.move(1, 1);
    await capture(start, 'start-chart-' + language);
    await views.first().click();
    await sortByCount.click();
    await sortByCount.click();
    await views.last().click();
    assert.deepEqual(await bars.allTextContents(), ['7', '4', '3']);
    await start.locator('.start-bar').first().click();
    const scratch = start.getByRole('textbox', { name: language === 'zh-CN'
      ? '编辑示例 Markdown' : 'Edit sample Markdown' });
    await scratch.waitFor();
    await start.waitForFunction(() => window.getSelection()?.toString() === '7');
    assert.equal(await mode(editLabel).getAttribute('aria-pressed'), 'true');
    await start.mouse.move(1, 1);
    await capture(start, 'start-edit-' + language);
    await start.keyboard.insertText('11');
    await bars.filter({ hasText: /^11$/ }).waitFor();
    assert.deepEqual(await bars.allTextContents(), ['11', '4', '3']);
    await capture(start, 'start-edited-' + language);
    await mode(sourceLabel).click();
    await start.locator('.start-notebook[data-view="source"] .start-demo-code .cm-content').waitFor();
    assert.ok((await scratch.innerText()).includes(heading));
    assert.match(await scratch.innerText(), /\| 11 \|/);
    assert.equal(await mode(sourceLabel).getAttribute('aria-pressed'), 'true');
    await capture(start, 'start-source-' + language);
    await mode(readLabel).click();
    await start.locator('.start-notebook[data-view="read"] .start-demo-reading').waitFor();
    assert.deepEqual(await bars.allTextContents(), ['11', '4', '3']);
    await mode(editLabel).click();
    await scratch.press('ControlOrMeta+a');
    const testTitle = language === 'zh-CN' ? '实时预览测试' : 'Live preview test';
    const testBody = language === 'zh-CN' ? '这段文字来自页面内的草稿。' : 'This text comes from the page-only draft.';
    await start.keyboard.insertText('# ' + testTitle + '\n\n' + testBody);
    await title.filter({ hasText: testTitle }).waitFor();
    assert.equal(await start.locator('.start-prose p').innerText(), testBody);
    await mode(readLabel).click();
    assert.equal(await title.innerText(), testTitle);
    const resetSample = start.locator('.start-reset');
    await resetSample.click();
    assert.equal(await title.innerText(), heading);
    await resetSample.click();
    assert.equal(await title.innerText(), testTitle);
    await resetSample.click();
    await views.first().click();
    assert.deepEqual(await values.allTextContents(), ['7', '4', '3']);
    await start.reload();
    await title.waitFor();
    if (language === 'zh-CN') {
      const recentSearch = start.getByRole('searchbox', { name: '搜索最近打开的文档' });
      await recentSearch.fill('missing-document');
      await start.locator('.start-empty-match').waitFor();
      await recentSearch.press('Escape');
      assert.equal(await recentSearch.inputValue(), '');
      await start.getByRole('button', { name: '从最近打开中移除 /workspace/guide/setup.md' }).click();
      await start.waitForFunction(() => document.querySelectorAll('.start-recent li').length === 1);
      assert.ok(await start.locator('.app-recent-open').evaluate(el => document.activeElement === el));
      await recentSearch.fill('/workspace/notes.md');
      await recentSearch.press('Enter');
      await start.waitForFunction(() => document.querySelector('.app-status-path')?.title === '/workspace/notes.md');
      await start.getByRole('button', { name: '关闭 notes.md' }).waitFor();
      await start.getByRole('button', { name: '关闭 notes.md' }).click();
      await start.locator('.start-page').waitFor();
      assert.equal(await start.getByRole('searchbox', { name: '搜索最近打开的文档' }).inputValue(), '',
        'the recent search should reset after opening a file');
    }
    await start.setViewportSize({ width: 520, height: 420 });
    if (recent.length) {
      const first = start.locator('.app-recent-open').first();
      assert.ok(await first.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
      assert.equal(await start.locator('.start-notebook').isVisible(), false);
      await capture(start, 'returning-minimum-' + language);
      await start.locator('.start-expand').click();
    }
    await start.setViewportSize({ width: 520, height: 800 });
    assert.ok(await start.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await start.locator('.start-demo-card').evaluate(el => el.getBoundingClientRect().width >= 380));
    assert.equal(await modeSwitch.getByRole('button').count(), 3);
    assert.ok(await start.locator('.start-demo-reading').evaluate(el => el.scrollWidth <= el.clientWidth));
    if (language === 'zh-CN') {
      const recentButton = start.locator('.start-recent .app-recent-open').first();
      assert.equal(await recentButton.evaluate(el => getComputedStyle(el).flexDirection), 'row');
      const recentParts = await recentButton.evaluate(el => {
        const icon = el.querySelector('.start-file-icon').getBoundingClientRect();
        const detail = el.querySelector('.start-file-detail').getBoundingClientRect();
        return { iconCenter: icon.top + icon.height / 2, detailCenter: detail.top + detail.height / 2 };
      });
      assert.ok(Math.abs(recentParts.iconCenter - recentParts.detailCenter) < 2, JSON.stringify(recentParts));
    }
    await capture(start, 'start-minimum-' + language);
    await start.setViewportSize({ width: 360, height: 640 });
    assert.ok(await start.locator('.start-page').evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await start.locator('.start-demo-card').evaluate(el => el.getBoundingClientRect().width >= 280));
    assert.notEqual(await start.locator('.app-brand span').evaluate(el => getComputedStyle(el).display), 'none',
      'the welcome toolbar should retain its app name on small screens');
    await capture(start, 'start-narrow-' + language);
    await sample.click();
    await start.locator('.app-prose h1').filter({ hasText: heading }).waitFor();
    await start.locator('.app-prose table tbody tr').first().waitFor();
    assert.equal(await start.locator('.app-prose h1').evaluate(el => getComputedStyle(el).marginTop), '0px');
    assert.equal(await start.locator('.app-prose table tbody tr').count(), 3);
    if (language === 'zh-CN') {
      const tableActions = start.locator('[data-table-menu-toggle]');
      assert.equal(await tableActions.evaluate(el => getComputedStyle(el).writingMode), 'horizontal-tb');
      assert.ok(await tableActions.evaluate(el => el.getBoundingClientRect().width >= 72));
      await capture(start, 'reading-at-360');
      await tableActions.click();
      const mobileMenu = start.locator('[data-table-menu]:visible');
      await mobileMenu.waitFor();
      assert.ok(await mobileMenu.evaluate(el => el.scrollWidth <= el.clientWidth),
        'table controls should fit the narrow document width');
      assert.ok(await mobileMenu.evaluate(el => {
        const caption = el.closest('caption');
        return caption && el.getBoundingClientRect().width >= caption.getBoundingClientRect().width * .9;
      }), 'the table menu should use the full reading column on narrow screens');
      await capture(start, 'table-at-360');
      const numericFilter = mobileMenu.locator('[data-table-value="2"]');
      assert.equal(await numericFilter.getAttribute('aria-label'), '筛选 目击次数');
      const locationFilter = mobileMenu.locator('[data-table-filter="1"]');
      await locationFilter.fill('柳树林');
      await start.waitForFunction(() => document.querySelectorAll('.app-prose table tbody tr').length === 1);
      await start.setViewportSize({ width: 1120, height: 800 });
      const resizedLocationFilter = start.locator('[data-table-filter="1"]');
      assert.equal(await resizedLocationFilter.inputValue(), '柳树林',
        'table filters should survive a reading-column resize');
      assert.ok(await start.locator('[data-table-menu]').evaluate(el => !el.hidden),
        'the open table menu should stay open after resizing');
      await resizedLocationFilter.fill('');
      await start.waitForFunction(() => document.querySelectorAll('.app-prose table tbody tr').length === 3);
      await start.setViewportSize({ width: 360, height: 640 });
      assert.equal(await start.locator('[data-table-filter="1"]').inputValue(), '');
      await tableActions.click();
    }
    await start.setViewportSize({ width: 1120, height: 800 });
    await start.locator('.app-prose table').waitFor();
    await start.locator('.app-doc-scroll').evaluate(el => { el.scrollTop = 0; });
    await start.waitForFunction(() => document.querySelector('.app-prose h1')?.getBoundingClientRect().top > 0);
    await capture(start, 'reading-' + language);
    await start.getByRole('button', { name: language === 'zh-CN' ? '编辑' : 'Edit', exact: true }).click();
    await start.locator('.workspace-formatbar').waitFor();
    await start.waitForFunction(() => document.querySelectorAll('.app-editor .cm-line').length > 8);
    const writingSheet = await start.locator('.app-editor > .cm-editor > .cm-scroller').boundingBox();
    assert.ok(writingSheet && writingSheet.width <= 960 && writingSheet.width >= 850,
      `the writing sheet should keep a comfortable line length on desktop: ${JSON.stringify(writingSheet)}`);
    assert.ok(Math.abs(writingSheet.x - (1120 - writingSheet.width) / 2) < 1,
      `the writing sheet should stay centered: ${JSON.stringify(writingSheet)}`);
    await capture(start, 'editor-sample-' + language);
    await start.getByRole('button', { name: language === 'zh-CN' ? '阅读' : 'Read', exact: true }).click();
    await start.locator('.app-prose table').waitFor();
    await start.setViewportSize({ width: 520, height: 800 });
    assert.ok(await start.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await start.locator('.app-toolbar').evaluate(el => el.scrollWidth <= el.clientWidth));
    if (language === 'zh-CN') await capture(start, 'reading-minimum');
    await start.setViewportSize({ width: 1120, height: 800 });
    if (language === 'en-US') {
      await start.emulateMedia({ colorScheme: 'dark' });
      await start.locator('.app-doc-scroll').evaluate(el => { el.scrollTop = 0; });
      await start.waitForFunction(() => getComputedStyle(document.querySelector('.app-main')).backgroundColor !== 'rgb(255, 255, 255)');
      await capture(start, 'reading-dark');
    }
    const sort = start.locator('[data-table-sort="2"]');
    await sort.click();
    const counts = start.locator('.app-prose table tbody tr td:nth-child(3)');
    const waitForCounts = values => start.waitForFunction(expected => {
      const actual = [...document.querySelectorAll('.app-prose table tbody tr td:nth-child(3)')]
        .map(cell => cell.textContent.trim());
      return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
    }, values);
    await waitForCounts(['3', '4', '7']);
    assert.deepEqual(await counts.allTextContents(), ['3', '4', '7']);
    await start.locator('[data-table-menu-toggle]').click();
    await start.locator('[data-table-menu]:visible').waitFor();
    const tableMenuControls = start.locator('[data-table-menu] [data-table-copy]').first();
    assert.ok(await tableMenuControls.evaluate(el => el.getBoundingClientRect().height >= 30),
      'table actions should use a readable, consistent control height');
    const chartAction = start.locator('[data-table-chart]');
    assert.equal(await chartAction.evaluate(el => getComputedStyle(el).fontFamily),
      await start.locator('[data-table-copy]').first().evaluate(el => getComputedStyle(el).fontFamily));
    assert.equal(await start.locator('[data-table-menu]').evaluate(el =>
      getComputedStyle(el).gridTemplateColumns.match(/\d+(?:\.\d+)?px/g)?.length ?? 0), 2,
      'the wide table panel should use two balanced control columns');
    assert.ok(await start.locator('[data-table-menu]').evaluate(el => el.scrollWidth <= el.clientWidth));
    await capture(start, 'table-' + language);
    await start.locator('[data-table-menu-toggle]').click();
    await sort.focus();
    await sort.press('Enter');
    await waitForCounts(['7', '4', '3']);
    assert.deepEqual(await counts.allTextContents(), ['7', '4', '3']);
    await start.setViewportSize({ width: 360, height: 640 });
    await start.setViewportSize({ width: 1120, height: 800 });
    await waitForCounts(['7', '4', '3']);
    assert.equal(await start.locator('.app-prose thead th').nth(2).getAttribute('aria-sort'), 'descending');
    await sort.click();
    await waitForCounts(['4', '7', '3']);
    assert.deepEqual(await counts.allTextContents(), ['4', '7', '3']);
    const selectedCell = start.locator('.app-prose td[data-row="2"][data-column="2"]');
    await selectedCell.click();
    assert.equal(await selectedCell.getAttribute('data-cell-selected'), 'true',
      'reading a document should show which table cell will be selected for editing');
    if (language === 'zh-CN') await capture(start, 'reading-cell-selected');
    await start.getByRole('button', { name: language === 'zh-CN' ? '编辑' : 'Edit', exact: true }).click();
    await start.waitForFunction(() => window.getSelection()?.toString() === '7');
    await start.getByRole('button', { name: language === 'zh-CN' ? '阅读' : 'Read', exact: true }).click();
    await start.locator('.app-prose table').waitFor();
    const math = start.locator('[data-math-state="rendered"]');
    await start.locator('.app-prose h2').nth(1).evaluate(el => el.scrollIntoView());
    const chart = start.locator('figure[data-graph-state="rendered"] svg').first();
    await chart.waitFor();
    await start.waitForFunction(() => {
      const svg = document.querySelector('figure[data-graph-state="rendered"] svg');
      return svg && [...svg.querySelectorAll('path')].filter(path => {
        const box = path.getBBox();
        return box.width > 20 && box.height > 50 && path.getAttribute('fill') !== 'none';
      }).length >= 3;
    }, undefined, { timeout: 8000 });
    const geometry = await chart.evaluate(svg => ({
      bars: [...svg.querySelectorAll('path')].filter(p => {
        const box = p.getBBox();
        return box.width > 20 && box.height > 50 && p.getAttribute('fill') !== 'none';
      }).length,
      ticks: [...svg.querySelectorAll('text')].filter(el => /^[0-9]$/.test(el.textContent))
        .map(el => el.getBoundingClientRect().top).sort((a, b) => a - b),
      shapes: [...svg.querySelectorAll('path,rect')].map(el => ({
        tag: el.tagName, fill: el.getAttribute('fill'), box: (() => { const b = el.getBBox(); return [b.width,b.height]; })(),
      })),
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
    const moreActionsLabel = language === 'zh-CN' ? '更多操作' : 'More actions';
    const moreActions = start.getByRole('button', { name: moreActionsLabel });
    await moreActions.click();
    await start.getByRole('button', {
      name: language === 'zh-CN' ? '阅读设置' : 'Reading settings', exact: true,
    }).click();
    const panel = start.locator('.app-settings-panel');
    await panel.waitFor();
    const size = panel.locator('input[type=range]').first();
    await size.press('End');
    assert.equal(await size.inputValue(), await size.getAttribute('max'));
    await capture(start, 'settings-at-320-' + language);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    await start.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await start.evaluate(() => document.activeElement?.getAttribute('aria-label')), moreActionsLabel,
      'closing mobile settings should restore focus to its visible toolbar trigger');
    await start.locator('.app-doc-scroll').evaluate(el => { el.scrollTop = 0; });
    await start.locator('.app-prose h1').waitFor();
    await capture(start, 'large-text-at-320-' + language);
    assert.ok(await start.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (language === 'en-US') {
      const brokenWords = await start.locator('.app-prose h1').first().evaluate(heading => {
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
        const split = [];
        let node;
        while ((node = walker.nextNode())) {
          for (const match of node.data.matchAll(/[A-Za-z]+/g)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            if (new Set(Array.from(range.getClientRects(), rect => rect.top)).size > 1) {
              split.push(match[0]);
            }
          }
        }
        return split;
      });
      assert.deepEqual(brokenWords, [], 'large text should keep each word of the sample heading intact');
    }
    await start.close();
  }
  // Test the actual reading width. The outline consumes part of the window
  // and document zoom changes the number of characters a column can hold.
  const report = await launch({
    width: 1760, height: 960, initialPaths: ['/workspace/走访记录.md'],
    text: [
      '# 步道观察', '', '沿湖记录。'.repeat(36), '',
      '| 序号 | 地点 | 现场观察 | 影响 | 建议 |',
      '| ---: | --- | --- | --- | --- |',
      ...[2, 1, 3].map(i => `| ${i} | 沿河步道 | ${'观察记录。'.repeat(10)} | ${'步行时间。'.repeat(9)} | ${'改进方向。'.repeat(15)} |`),
    ].join('\n'),
  });
  const grid = report.locator('.app-doc-scroll table');
  await grid.locator('td[data-table-label]').first().waitFor();
  const wide = await grid.evaluate(table => {
    const para = table.closest('article').querySelector('p');
    const td = table.querySelector('td');
    const style = getComputedStyle(td);
    return {
      width: table.clientWidth,
      measure: para.clientWidth / parseFloat(getComputedStyle(para).fontSize),
      leading: parseFloat(style.lineHeight) / parseFloat(style.fontSize),
      columns: [...table.querySelectorAll('th')].map(cell => cell.clientWidth),
      position: getComputedStyle(table.querySelector('th')).position,
    };
  });
  assert.ok(wide.width > 1100 && wide.measure <= 53 && wide.leading >= 1.7, JSON.stringify(wide));
  assert.ok(wide.columns[2] > 2 * wide.columns[0] && wide.columns[1] > wide.columns[0]);
  assert.equal(wide.position, 'sticky');
  await capture(report, 'reading-wide-report');

  const settings = report.locator('#app-settings-dialog');
  await report.locator('button[aria-controls="app-settings-dialog"]:visible').first().click();
  const choose = name => settings.getByRole('button', { name, exact: true }).click();
  const typography = () => report.evaluate(() => {
    const style = selector => {
      const css = getComputedStyle(document.querySelector(selector));
      return { family: css.fontFamily, size: css.fontSize, leading: parseFloat(css.lineHeight) };
    };
    return { sample: style('.app-reading-preview'), paragraph: style('.app-doc-scroll p'),
      cell: style('.app-prose td'), chrome: style('.app-toolbar') };
  });
  const normal = await typography();
  assert.deepEqual(normal.sample, normal.paragraph);
  await choose('宋体');
  await choose('宽松');
  const relaxed = await typography();
  assert.deepEqual(relaxed.sample, relaxed.paragraph);
  assert.notEqual(relaxed.paragraph.family, normal.paragraph.family);
  assert.equal(relaxed.cell.family, relaxed.paragraph.family);
  assert.ok(relaxed.paragraph.leading > normal.paragraph.leading && relaxed.cell.leading > normal.cell.leading);
  assert.deepEqual(relaxed.chrome, normal.chrome);
  await choose('紧凑');
  const compact = await typography();
  assert.ok(compact.paragraph.leading < normal.paragraph.leading && compact.cell.leading < normal.cell.leading);
  await report.reload();
  await grid.locator('td').first().waitFor();
  await report.locator('button[aria-controls="app-settings-dialog"]:visible').first().click();
  assert.deepEqual(await typography(), compact);
  await choose('跟随版式');
  await choose('适中');
  assert.deepEqual(await typography(), normal);
  await report.keyboard.press('Escape');

  for (const [width, scale] of [[1120, 1.25], [850, 1], [320, 1.5]]) {
    await report.setViewportSize({ width, height: 840 });
    await report.evaluate(value => document.documentElement.style.setProperty('--app-doc-scale', String(value)), scale);
    await grid.locator('thead').waitFor({ state: 'hidden' });
    assert.ok(await grid.evaluate(table => {
      const pane = table.closest('.app-doc-scroll');
      return pane.scrollWidth <= pane.clientWidth + 1 &&
        [...table.querySelectorAll('td')].every(cell => getComputedStyle(cell, '::before').display !== 'none'
          && cell.scrollWidth <= cell.clientWidth + 1);
    }), `missing label or clipped cell at ${width} and ${scale}`);
  }
  await grid.locator('[data-table-menu-toggle]').click();
  const firstSort = grid.locator('[data-table-sort="0"]');
  await firstSort.click();
  await report.waitForFunction(() => document.querySelector('tbody td')?.textContent.trim() === '1');
  await grid.locator('[data-table-menu-toggle]').click();
  await grid.locator('thead').waitFor({ state: 'hidden' });
  assert.deepEqual(await report.evaluate(() => window.__markdownBuddyFixture.saves()), []);
  await report.close();
  assert.deepEqual(errors, []);
  console.log('UI smoke passed: tabs, multiple-file drop, disk conflicts, draft recovery, save retry, clean close, create, HTML and Typst export, filtered outline navigation and bilingual samples.');
} finally {
  await browser.close();
  await server.close();
}
