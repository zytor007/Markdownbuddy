import assert from 'node:assert/strict';
import { launchInContext, createContext, browser, server, errors, capture } from './browser-fixture.mjs';
const engine = browser.browserType().name();
const table = [
  '## Lake survey', '',
  '| Station | Change | Comment |',
  '| --- | ---: | --- |',
  '| East | 0 | reference |',
  '| South | -15 | falling |',
  '| North | 8 | ice \\| mist |',
  '| West | | no reading |',
].join('\n');
const context = await createContext();
const options = { startEmpty: true, language: 'en-US' };
const mode = (page, index) => page.locator('.app-mode-switch button').nth(index).click();
try {
  const page = await launchInContext(context, options);
  await page.locator('.start-count').first().click();
  const source = page.locator('.cm-content[contenteditable=true]');
  const body = () => source.locator('.cm-line').allTextContents().then(lines => lines.join('\n'));
  await source.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(table);
  await mode(page, 0);
  const grid = page.locator('.start-records');
  await grid.waitFor({ timeout: 5000 });
  assert.deepEqual(await grid.locator('.start-count strong').allTextContents(), ['0','-15','8','—']);
  assert.match(await grid.innerText(), /ice \| mist/);
  await grid.locator('th button').nth(1).click();
  const firstSort = await grid.locator('th').nth(1).getAttribute('aria-sort');
  assert.equal(firstSort,'ascending');
  await page.locator('.start-view-tools summary').click();
  await page.locator('.start-view-tools input[type=search]').fill('South');
  await page.locator('.start-records tbody tr').nth(1).waitFor({ state: 'detached' });
  assert.match(await grid.innerText(), /South/);
  await grid.locator('.start-count').click();
  await page.waitForFunction(() => window.getSelection()?.toString() === '-15', null, {timeout:4000});
  await page.keyboard.insertText('-23');
  assert.equal(await body(), table.replace('-15','-23'));
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await body(), table);
  await mode(page, 0);
  await page.locator('.start-view-tools input[type=search]').evaluate(el => { el.closest('details').open = true; });
  await page.locator('.start-view-tools input[type=search]').fill('');
  await page.locator('.start-data-switch button').nth(1).click();
  await page.locator('.start-bar').last().waitFor();
  assert.equal(await page.locator('.start-bar').count(), 4);
  for (const width of [1120,520,320]) {
    await page.setViewportSize({width,height:width===520?420:760});
    await page.locator('.start-graph').scrollIntoViewIfNeeded();
    await capture(page, engine+'-bars-'+width);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.waitForFunction(async text => {
    const db = await new Promise(resolve => {const r=indexedDB.open('markdownbuddy-drafts');r.onsuccess=()=>resolve(r.result)});
    const rows = await new Promise(resolve => {const q=db.transaction('drafts').objectStore('drafts').getAll();q.onsuccess=()=>resolve(q.result)});
    db.close();
    return rows.some(row=>row.path.startsWith('markdownbuddy-trial://') && row.text===text);
  }, table, {timeout:4000});
  await page.close();
  const reader=await launchInContext(context,options);
  await reader.locator('.draft-versions').waitFor({ timeout:5000 });
  await capture(reader,engine+'-trial-recovery');
  console.log(engine,'signed numbers, missing value, escaped pipe, source coordinates, undo and recovery');
  assert.deepEqual(errors,[]);
} finally {await context.close(); await browser.close(); await server.close();}
