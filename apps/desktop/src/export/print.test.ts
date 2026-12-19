import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mock, test } from 'node:test';

import { printHtmlDocument } from './print.ts';

test('主窗口的 macOS 打印桥有对应的 Tauri 权限', () => {
  const capability = JSON.parse(readFileSync(new URL('../../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  assert.ok(capability.windows.includes('main'));
  assert.ok(capability.permissions.includes('core:webview:allow-print'));
});

// Model the two asynchronous host boundaries: resource loading and the
// non-blocking macOS print panel. Native pagination is checked on the saved PDF.
function printHost() {
  const classes = new Set<string>();
  const image = { loading: 'lazy', decode: mock.fn(async () => {}) };
  const article = {
    classList: new Set<string>(),
    isConnected: false,
    querySelectorAll: () => [image],
    getBoundingClientRect() {},
    remove() { this.isConnected = false; },
  };
  const style = { media: '', textContent: '', remove: mock.fn() };
  const css = '@page { margin: 2cm }';
  let finishFonts!: () => void;
  const fontsReady = new Promise<void>((resolve) => { finishFonts = resolve; });
  const document = {
    title: 'MarkdownBuddy',
    documentElement: { classList: { add: (s: string) => classes.add(s), remove: (s: string) => classes.delete(s) } },
    importNode: (node: unknown, deep: boolean) => {
      assert.equal(node, article);
      assert.equal(deep, true);
      return article;
    },
    fonts: { ready: fontsReady },
    createElement: () => style,
    head: { append: () => {} },
    body: { append: () => { article.isConnected = true; } },
  };
  const host = Object.assign(new EventTarget(), {
    document,
    print: mock.fn(async () => {}),
    DOMParser: class {
      parseFromString() {
        return { title: '论文', querySelector: (s: string) => s === 'style' ? { textContent: css } : article };
      }
    },
  });
  const controller = new AbortController();
  const start = () => printHtmlDocument('export', controller.signal, host as unknown as typeof window);
  return { article, classes, controller, css, document, finishFonts, host, image, start, style };
}

test('等字体与图片就绪才打印；原生调用返回后保留打印正文，afterprint 恢复窗口', async () => {
  const page = printHost();
  const printing = page.start();
  assert.equal(page.image.loading, 'eager');
  assert.equal(page.image.decode.mock.callCount(), 1);
  assert.equal(page.host.print.mock.callCount(), 0);
  page.finishFonts();
  await printing;
  assert.equal(page.host.print.mock.callCount(), 1);
  assert.equal(page.style.media, '', 'AppKit 在切换打印介质前就需要读到 @page');
  assert.equal(page.style.textContent, page.css);
  assert.equal(page.article.isConnected, true);
  assert.equal(page.document.title, '论文');
  page.host.dispatchEvent(new Event('afterprint'));
  assert.equal(page.article.isConnected, false);
  assert.equal(page.classes.size, 0);
  assert.equal(page.document.title, 'MarkdownBuddy');
  page.controller.abort();
  assert.equal(page.style.remove.mock.callCount(), 1);
});

test('准备期间取消会移除打印正文，资源迟到也不会唤起打印', async () => {
  const page = printHost();
  const printing = page.start();
  page.controller.abort();
  assert.equal(page.article.isConnected, false);
  await assert.rejects(printing, { name: 'AbortError' });
  page.finishFonts();
  assert.equal(page.host.print.mock.callCount(), 0);
});

test('宿主拒绝打印时清理现场并传回错误', async () => {
  const page = printHost();
  page.host.print.mock.mockImplementation(async () => { throw Error('print denied'); });
  page.finishFonts();
  await assert.rejects(page.start(), /print denied/);
  assert.equal(page.article.isConnected, false);
  assert.equal(page.document.title, 'MarkdownBuddy');
});

test('宿主未发 afterprint 时，关闭面板也会释放打印正文', async () => {
  const page = printHost();
  page.finishFonts();
  await page.start();
  page.controller.abort();
  assert.equal(page.article.isConnected, false);
  assert.equal(page.classes.size, 0);
  assert.equal(page.style.remove.mock.callCount(), 1);
});

test('GTK 在打印完成前保留正文，系统取消通过 AbortError 返回', async () => {
  for (const accepted of [true, false]) {
    const page = printHost();
    let finish!: (accepted: boolean) => void;
    const dialog = new Promise<boolean>((resolve) => { finish = resolve; });
    page.finishFonts();
    const printing = printHtmlDocument('export', page.controller.signal, page.host as unknown as typeof window, () => dialog);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    page.host.dispatchEvent(new Event('afterprint'));
    assert.equal(page.article.isConnected, true);
    finish(accepted);
    if (accepted) {
      await printing;
    } else {
      await assert.rejects(printing, { name: 'AbortError' });
    }
    assert.equal(page.host.print.mock.callCount(), 0);
    assert.equal(page.article.isConnected, false);
    assert.equal(page.document.title, 'MarkdownBuddy');
  }
});

test('AppKit preloads both print faces even when no GTK setup callback exists', async () => {
  const page = printHost();
  Object.assign(page.host, { __TAURI_INTERNALS__: {}, navigator: { userAgent: 'Macintosh' } });
  Object.assign(page.article, { textContent: '合法部首⽔和汉字水' });
  const load = mock.fn(async (_font: string, _text: string) => []);
  Object.assign(page.document.fonts, { load });
  const printing = page.start();
  page.finishFonts();
  await printing;
  assert.deepEqual(load.mock.calls.map(c => c.arguments[0]), ['400 16px MBPrintHan', '700 16px MBPrintHan']);
  assert.ok(page.style.textContent.includes('U+4E00-9FFF'));
  assert.match(page.style.textContent, /HiraginoSansGB-W3/);
  assert.match(page.style.textContent, /HiraginoSansGB-W6/);
  assert.match(page.style.textContent, /U\+2E80-2FDF/);
  page.host.dispatchEvent(new Event('afterprint'));
});

test('AppKit can paginate a second time after its preview event until the export dialog closes', async () => {
  const page = printHost();
  Object.assign(page.host, { __TAURI_INTERNALS__: {}, navigator: { userAgent: 'Macintosh' } });
  await Promise.all([page.start(), Promise.resolve(page.finishFonts())]);
  page.host.dispatchEvent(new Event('afterprint'));
  assert.ok(page.article.isConnected);
  page.controller.abort();
  assert.equal(page.article.isConnected, false);
  assert.equal(page.style.remove.mock.callCount(), 1);
});
