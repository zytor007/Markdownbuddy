import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

import {
  describeDocument, LARGE_SECTIONS, makeDocument, TARGET_LINES, TEN_MB_SECTIONS,
} from '../../../tests/perf/corpus.mjs';
import { metricById } from '../../../tests/perf/metrics.mjs';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const outputRoot = resolve(process.argv[2] ?? 'tests/perf/results/first-screen');
const runs = 5;

async function serveFixture(markdown, size) {
  const html = await readFile(join(desktop, 'dist/index.html'), 'utf8');
  assert.match(html, /<script type="module"[^>]+src="\/assets\//, 'Build the desktop frontend first');
  const files = new Map([
    ['/', ['text/html', html.replace('<head>', '<head><script type="module" src="/__test/ipc.js"></script>')]],
    ['/__test/ipc.js', ['text/javascript', await readFile(new URL('first-screen-ipc.mjs', import.meta.url))]],
    ['/__test/tauri-mocks.js', ['text/javascript', await readFile(fileURLToPath(import.meta.resolve('@tauri-apps/api/mocks')))]],
    ['/__test/document.json', ['application/json', JSON.stringify({
      path: '/fixtures/first-screen.md', fileName: 'first-screen.md', directory: '/fixtures',
      text: markdown, byteLen: size.bytes, modifiedMs: 1,
      encoding: { label: 'UTF-8', kind: 'utf8', hasBom: false },
      lineEndings: { label: 'LF', breaks: size.lines - 1, mixed: false },
      lossless: true, autoSaveAllowed: true, saveBlocked: null,
    })]],
  ]);
  return preview({
    root: desktop,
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

// Runs inside Chromium. Mark the actual first paragraph before layout so that
// Element Timing supplies its presentation timestamp on the same clock as click.
function observeParagraph(button, firstParagraph) {
  if (!PerformanceObserver.supportedEntryTypes.includes('element')) {
    throw new Error('Chromium Element Timing is required');
  }
  button.addEventListener('click', (event) => {
    const clicked = event.timeStamp;
    const trusted = event.isTrusted;
    const paints = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        if (entry.identifier !== 'first-screen-paragraph' || !entry.renderTime) continue;
        window.firstScreen = {
          trusted, clicked, painted: entry.renderTime,
          milliseconds: Number((entry.renderTime - clicked).toFixed(2)),
          width: entry.intersectionRect.width, height: entry.intersectionRect.height,
        };
        paints.disconnect();
      }
    });
    paints.observe({ type: 'element', buffered: true });
    const changes = new MutationObserver(() => {
      const paragraph = document.querySelector('.app-prose p');
      if (paragraph?.textContent !== firstParagraph) return;
      paragraph.setAttribute('elementtiming', 'first-screen-paragraph');
      changes.disconnect();
    });
    changes.observe(document.getElementById('root'), { subtree: true, childList: true });
  }, { capture: true, once: true });
}

async function measure(browser, url, directory, sections, firstParagraph) {
  await mkdir(directory, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1120, height: 800 }, locale: 'zh-CN' });
  await context.tracing.start({ screenshots: true, snapshots: true, title: `Open ${sections} sections` });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    const recent = page.locator('button.app-recent-open', { hasText: 'first-screen.md' });
    await recent.evaluate(observeParagraph, firstParagraph);
    await recent.click();
    const paint = await page.waitForFunction(() => window.firstScreen, null, { timeout: 15000 });
    const sample = await paint.jsonValue();
    assert.ok(sample.trusted && sample.milliseconds > 0 && sample.width > 0 && sample.height > 0, JSON.stringify(sample));
    const outline = page.locator('.app-outline-item');
    assert.equal(await outline.count(), sections);
    assert.equal(await outline.last().textContent(), `第 ${sections} 节 · 压测语料`);
    assert.equal(await page.locator('.app').getAttribute('data-mode'), 'read');
    await page.screenshot({ path: join(directory, 'readable.png') });
    assert.deepEqual(errors, []);
    return { ...sample, headings: sections };
  } finally {
    try {
      await context.tracing.stop({ path: join(directory, 'trace.zip') });
    } finally {
      await context.close();
    }
  }
}

await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(join(outputRoot, 'run-'));
console.log(`Playwright evidence: ${output}`);
const browser = await chromium.launch();
try {
  const report = {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: desktop, encoding: 'utf8' }).trim(),
    platform: `${process.platform}-${process.arch}`, browser: browser.version(), node: process.version,
    playwright: require('playwright/package.json').version,
    source: 'production frontend, fixture Tauri IPC, new browser context per click',
    measurement: 'Trusted recent-file click to first paragraph Element Timing renderTime',
    cases: {},
  };
  for (const [id, sections] of [['first-screen-1mb', LARGE_SECTIONS], ['open-10mb', TEN_MB_SECTIONS]]) {
    const markdown = makeDocument(sections);
    const size = describeDocument(markdown);
    assert.equal(size.lines, TARGET_LINES * sections / LARGE_SECTIONS);
    const budget = metricById(id).budget;
    const result = {
      ...size, sha256: createHash('sha256').update(markdown).digest('hex'), budget, samples: [],
    };
    report.cases[id] = result;
    const server = await serveFixture(markdown, size);
    try {
      const firstParagraph = markdown.split('\n', 3)[2];
      for (let i = 1; i <= runs; i++) {
        const path = join(id, `run-${i}`);
        const sample = await measure(browser, server.resolvedUrls.local[0], join(output, path), sections, firstParagraph);
        result.samples.push({ run: i, ...sample });
        console.log(`${path}: ${sample.milliseconds.toFixed(1)} ms`);
      }
      const times = result.samples.map((sample) => sample.milliseconds).sort((a, b) => a - b);
      result.median = times[Math.floor(times.length / 2)];
      result.underBudget = times.filter((time) => time < budget).length;
      console.log(`${id}: median ${result.median} ms, ${result.underBudget}/${runs} under ${budget} ms`);
    } catch (error) {
      result.error = String(error);
      throw error;
    } finally {
      await server.close();
      await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
    }
  }
  for (const [id, result] of Object.entries(report.cases)) {
    assert.ok(result.median < result.budget, `${id}: median ${result.median} ms, budget <${result.budget} ms (${result.underBudget}/${runs} within budget)`);
  }
} finally {
  await browser.close();
}
