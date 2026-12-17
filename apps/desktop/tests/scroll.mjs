import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { describeDocument, makeTenMbDocument, TEN_MB_SECTIONS } from '../../../tests/perf/corpus.mjs';
import { metricById } from '../../../tests/perf/metrics.mjs';
import { verifyOutline } from './verify-outline.mjs';
import { serveFixture } from './reading-fixture.mjs';

const path = resolve(process.argv[2] ?? 'tests/perf/results/scroll');
const source = makeTenMbDocument();
const size = describeDocument(source);
await mkdir(path, { recursive: true });
const server = await serveFixture(source, size);
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1120, height: 800 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.app-recent-open').click();
  const view = page.locator('.app-doc-scroll:not(.app-reading-start)');
  await view.locator('.app-prose p').first().waitFor();
  if (await page.locator('.app-outline-list[data-windowed]').count()) await verifyOutline(page, TEN_MB_SECTIONS);
  else assert.equal(await page.locator('.app-outline-item').count(), TEN_MB_SECTIONS);

  // Count rAF opportunities while driving the production scroll handler.
  // This is browser cadence, not proof of what a physical WebView displays.
  const samples = [];
  for (let trial = 0; trial < 3; trial++) {
    const sample = await view.evaluate(async root => {
      const next = () => new Promise(resolve => requestAnimationFrame(resolve));
      const start = root.scrollTop;
      const times = [await next()];
      for (let i = 0; i < 180; i++) {
        root.scrollTop += 32;
        times.push(await next());
      }
      const deltas = times.slice(1).map((t, i) => t - times[i]);
      const elapsed = times.at(-1) - times[0];
      return {
        frames: deltas.length, elapsed, fps: Number((1000 * deltas.length / elapsed).toFixed(2)),
        start, end: root.scrollTop, p95Ms: Number(deltas.sort((a, b) => a - b)[170].toFixed(2)),
        worstMs: Number(deltas.at(-1).toFixed(2)),
      };
    });
    assert.ok(sample.end > sample.start + 2000, JSON.stringify(sample));
    samples.push(sample);
  }
  const filter = page.getByRole('searchbox', { name: '筛选标题' });
  const last = '第 ' + TEN_MB_SECTIONS + ' 节 · 压测语料';
  await filter.fill(last);
  await filter.press('Enter');
  await page.waitForFunction(title => {
    const pane = document.querySelector('.app-doc-scroll')?.getBoundingClientRect();
    const heading = [...document.querySelectorAll('.app-prose :is(h1,h2,h3)')]
      .find(h => h.textContent === title)?.getBoundingClientRect();
    return document.querySelector('.app-outline-item[aria-current]')?.textContent === title &&
      pane && heading && heading.top >= pane.top && heading.bottom <= pane.bottom;
  }, last, { timeout: 10000 });
  await page.screenshot({ path: join(path, 'last-heading.png') });
  assert.deepEqual(errors, []);
  const report = {
    environment: 'headless Chromium, production frontend, fixture IPC, 1120x800',
    browser: browser.version(), platform: process.platform + '-' + process.arch,
    method: '180 requestAnimationFrame intervals per sample, 32 CSS px per frame, continuous scroll, no tracing',
    ...size, lastHeading: last, samples, medianFps: samples.map(sample => sample.fps).sort((a, b) => a - b)[1],
    targetFps: metricById('scroll-fps-10mb').budget,
  };
  await writeFile(join(path, 'scroll.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  await server.close();
}
