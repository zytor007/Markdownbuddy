import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const desktop = fileURLToPath(new URL('../', import.meta.url));

export async function serveFixture(markdown, size) {
  const html = await readFile(join(process.env.MB_DIST || join(desktop, 'dist'), 'index.html'), 'utf8');
  assert.match(html, /<script type="module"[^>]+src="\/assets\//, 'Build the desktop frontend first');
  const files = new Map([
    ['/', ['text/html', html.replace('<head>', '<head><script type="module" src="/__test/ipc.js"></script>')]],
    ['/__test/ipc.js', ['text/javascript', await readFile(new URL('first-screen-ipc.mjs', import.meta.url))]],
    ['/__test/tauri-mocks.js', ['text/javascript', await readFile(fileURLToPath(import.meta.resolve('@tauri-apps/api/mocks')))]],
    ['/__test/document.json', ['application/json', JSON.stringify({
      path: '/fixtures/first-screen.md', fileName: 'first-screen.md', directory: '/fixtures',
      text: markdown, byteLen: size.bytes, modifiedMs: 1, contentHash: 'fixture',
      encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
      lineEndings: { label: 'LF', breaks: size.lines - 1, mixed: false },
      lossless: true, autoSaveAllowed: true, saveBlocked: null,
    })]],
  ]);
  return preview({
    root: desktop,
    build: { outDir: process.env.MB_DIST || 'dist' },
    configFile: false,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'first-screen-fixture',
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
}
