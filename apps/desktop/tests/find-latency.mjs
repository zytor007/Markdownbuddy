import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { makeTenMbDocument } from '../../../tests/perf/corpus.mjs';
import { launch, browser, capture, server, errors } from './browser-fixture.mjs';

const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
let page;
try {
  const text = makeTenMbDocument();
  const recent = [{ path: '/workspace/notes.md', fileName: 'notes.md', openedAt: Date.now() }];
  page = await launch({ text, startEmpty: true, recent });
  await page.locator('.app-recent-open').click();
  await page.locator('.app-doc-scroll:not(.app-reading-start) .app-prose p').first().waitFor();
  await page.waitForTimeout(700);
  await page.keyboard.press('ControlOrMeta+f');
  const field = page.locator('.app-find-input');
  await field.waitFor();
  await field.evaluate(input => {
    const count = document.querySelector('.app-find-count');
    window.samples = [];
    input.addEventListener('input', event => {
      const start = performance.now();
      const row = { query: event.target.value };
      window.samples.push(row);
      const observer = new MutationObserver(() => {
        if (count.getAttribute('aria-busy') !== 'false') return;
        row.full = performance.now() - start;
        row.label = count.textContent;
        observer.disconnect();
      });
      observer.observe(count, { childList: true, attributes: true, subtree: true, characterData: true });
      requestAnimationFrame(() => { row.frame = performance.now() - start; });
    }, true);
  });
  const missing = ['不存在甲', '不存在乙', '不存在丙', '不存在丁', '不存在戊'];
  for (const query of [...missing, '第 10000 节', '第 9998 节', '第 9997 节', '第 9996 节', '第 9995 节', '第']) {
    await field.fill(query);
    await page.waitForFunction(q => {
      const row = window.samples.at(-1);
      return row?.query === q && row.frame !== undefined && row.full !== undefined;
    }, query);
    await page.waitForTimeout(130);
  }
  const samples = await page.evaluate(() => window.samples);
  const negatives = samples.slice(0, missing.length);
  const result = {
    engine: browser.browserType().name(), bytes: Buffer.byteLength(text),
    medianFrame: median(negatives.map(row => row.frame)),
    medianFull: median(negatives.map(row => row.full)), samples,
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.MB_FIND_RESULT) await writeFile(process.env.MB_FIND_RESULT, JSON.stringify(result, null, 2));
  for (const sample of samples) {
    const expected = sample.query === '第' ? 50000 : sample.query.startsWith('不存在') ? 0 : 4;
    const total = Number(sample.label.match(/共 (\d+) 处/)?.[1] ?? (sample.label === '没有找到' ? 0 : NaN));
    assert.equal(total, expected, sample.query);
    assert.ok(sample.frame >= 0 && sample.full > 0);
  }
  assert.ok(result.medianFrame < 100);
  assert.match(samples.at(-1).label, /50000/);
  await field.press('Shift+Enter');
  await page.waitForFunction(() => document.querySelector('.app-find-item[aria-selected=true]')?.textContent.includes('10000'));
  await capture(page, result.engine + '-find-last');
  const last = page.locator('.app-find-item[aria-selected=true]');
  const visible = await last.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { text: el.textContent, index: el.getAttribute('aria-posinset'), visible: !!hit && el.contains(hit) };
  });
  assert.ok(visible.visible, JSON.stringify(visible));
  assert.equal(visible.index, '50000');
  const checks = [];
  for (const query of [missing[0], '第 10000 节']) {
    await field.fill(query);
    await page.waitForFunction(q => window.samples.at(-1)?.query === q && window.samples.at(-1)?.full, query);
    if (query === missing[0]) {
      assert.equal(await page.locator('.app-find-item').count(), 0);
      checks.push({ query, count: 0, last: null });
    } else {
      await field.press('Shift+Enter');
      await page.waitForFunction(() => document.querySelector('.app-find-item[aria-selected=true]')?.getAttribute('aria-posinset') === '4');
      assert.ok(await last.isVisible());
      checks.push({ query, count: 4, last: await last.innerText() });
      await capture(page, result.engine + '-find-tail');
    }
  }
  if (process.env.MB_FIND_RESULT) await writeFile(process.env.MB_FIND_RESULT, JSON.stringify({ ...result, visible, checks }, null, 2));
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) await capture(page, browser.browserType().name() + '-find-failed');
  throw error;
} finally {
  await browser.close();
  await server.close();
}
