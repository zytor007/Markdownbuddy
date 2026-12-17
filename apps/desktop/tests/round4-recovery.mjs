import assert from 'node:assert/strict';
import { launchInContext, createContext, capture, appendText, browser, server, errors } from './browser-fixture.mjs';

const engine = browser.browserType().name();
const mode = (page, index) => page.locator('.app-mode-switch button').nth(index).click();
const rows = async () => {
  const db = await new Promise(resolve => {
    const req = indexedDB.open('markdownbuddy-drafts',1);
    req.onsuccess = () => resolve(req.result);
  });
  const request = db.transaction('drafts').objectStore('drafts').getAll();
  db.close();
  return new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
};
async function waitForCopy(page, text) {
  for (let i = 0; i < 100; ++i) {
    if ((await page.evaluate(rows)).some(r => r.text.includes(text))) return;
    await page.waitForTimeout(60);
  }
  assert.fail('No persisted copy of ' + text);
}
try {
  for (const fallback of [false,true]) {
    const ctx = await createContext();
    if (fallback) await ctx.addInitScript(() => Object.defineProperty(navigator,'locks',{value:undefined}));
    const opts = {initialPaths:['/workspace/notes.md']};
    const writers = [await launchInContext(ctx,opts), await launchInContext(ctx,opts)];
    for (const [i,writer] of writers.entries()) {
      await mode(writer,2);
      await appendText(writer,'DRAFT-'+i);
      await waitForCopy(writer,'DRAFT-'+i);
    }
    const initial = await writers[1].evaluate(rows);
    assert.equal(new Set(initial.map(x=>x.owner)).size,2);
    console.log({engine,fallback,initial});
    await writers[0].close();
    const reader = await launchInContext(ctx,opts);
    await reader.waitForTimeout(3300);
    const banner = reader.locator('.draft-versions');
    assert.equal(await banner.count(),1);
    assert.equal(await banner.locator('select').count(),0);
    await capture(reader,engine+'-mixed-'+fallback);
    await writers[1].close();
    await banner.locator('select option').nth(1).waitFor({state:'attached',timeout:7000});
    assert.deepEqual(await reader.evaluate(rows),initial);
    await capture(reader,engine+'-released-'+fallback);
    const other = await launchInContext(ctx,opts);
    await other.locator('.draft-versions select').waitFor();
    const source = initial.find(x=>x.text.includes('DRAFT-1'));
    await Promise.all([reader,other].map(async page=>{
      await page.locator('.draft-versions select').selectOption(source.revision);
      await page.getByText('恢复草稿',{exact:true}).click();
      await page.locator('.cm-content').filter({hasText:'DRAFT-1'}).waitFor();
    }));
    await reader.waitForTimeout(400);
    const copies = await reader.evaluate(rows);
    console.log('recovered',copies);
    assert.deepEqual(copies.find(x=>x.text.includes('DRAFT-0')),initial.find(x=>x.text.includes('DRAFT-0')));
    assert.equal(copies.filter(x=>x.text===source.text).length,fallback?3:2);
    assert.equal(new Set(copies.map(x=>x.revision)).size,copies.length);
    await ctx.close();
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); await server.close(); }
