import assert from 'node:assert/strict';
import { launch, launchInContext, createContext, capture, appendText, browser, server, errors } from './browser-fixture.mjs';

const engine = browser.browserType().name();
const before = process.env.MB_REFERENCE === '1';
const shot = (page, name) => capture(page, engine + '-' + (before ? 'before-' : 'after-') + name);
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
let page;
try {
  const context = await createContext();
  const opts = { initialPaths: ['/workspace/notes.md'] };
  const a = await launchInContext(context,opts);
  const b = await launchInContext(context,opts);
  for (const [writer,id] of [[a,'ALPHA'],[b,'BRAVO']]) {
    await mode(writer,2);
    await appendText(writer,id);
    await waitForCopy(writer,id);
  }
  assert.equal((await b.evaluate(rows)).length,2);
  await a.close(); await b.close();
  page = await launchInContext(context,opts);
  await page.getByText('恢复草稿',{exact:true}).waitFor();
  if (!before) {
    const prompt = page.locator('.draft-versions');
    await prompt.locator('select').selectOption({index:1});
    await prompt.locator('summary').click();
    assert.match(await prompt.innerText(),/ALPHA/);
    assert.equal((await page.evaluate(rows)).length,2);
  }
  await shot(page,'recovery');
  await page.setViewportSize({ width: 320, height: 640 });
  await shot(page,'recovery-narrow');
  await page.setViewportSize({ width: 1120, height: 800 });
  if (!before) {
    await page.evaluate(() => window.__markdownBuddyFixture.chooseTarget('/workspace/recovered.md'));
    await page.getByText('恢复为新文稿',{exact:true}).click();
    await page.waitForFunction(() => window.__markdownBuddyFixture.saves().length > 0);
    assert.match(await page.evaluate(() => window.__markdownBuddyFixture.saves()[0].text),/ALPHA/);
    assert.equal((await page.evaluate(rows)).length,2);
    await page.close();
    page = await launchInContext(context,opts);
    await page.locator('.draft-versions select').waitFor();
    await page.getByText('丢弃草稿',{exact:true}).click();
    await page.locator('.draft-versions select').waitFor({state:'detached'});
    assert.equal((await page.evaluate(rows)).length,1);
    await page.getByText('恢复草稿',{exact:true}).click();
    await page.locator('.cm-content').filter({hasText:'ALPHA'}).waitFor();
    console.log('two owners, switch, copy, revision discard and recovery passed');
  }
  await context.close();
  page = await launch({startEmpty:true});
  const table = page.locator('.start-records');
  await table.scrollIntoViewIfNeeded();
  if (!before) {
    await page.locator('.start-view-tools summary').click();
    const label = (await table.locator('tbody tr').nth(1).locator('td').nth(1).innerText()).trim();
    await page.locator('.start-view-tools input[type=search]').fill(label);
    await page.locator('.start-view-tools input[type=checkbox]').first().uncheck();
    await table.locator('th button').nth(1).click();
    assert.equal(await table.locator('tbody tr').count(),1);
    assert.equal(await table.locator('th').count(),3);
    await page.locator('.start-data-switch button').last().click();
    assert.equal(await page.locator('.start-bar').count(),1);
    await page.locator('.start-data-switch button').first().click();
    await table.scrollIntoViewIfNeeded();
    await shot(page,'table');
    await table.locator('.start-edit-cell').first().click();
    await page.locator('.cm-content').waitFor();
    await page.waitForFunction(value => window.getSelection()?.toString().trim() === value,label);
    await page.keyboard.insertText('Revised');
    await page.locator('.start-view-tools input[type=search]').fill('');
    await table.getByText('Revised',{exact:true}).waitFor();
    await shot(page,'edit');
    console.log('filter, column projection, sorting, chart and exact source selection passed');
  } else await shot(page,'table');
  await page.close();
  if (!before) {
    page = await launch(opts);
    const open = page.locator('.workspace-export');
    await open.focus(); await page.keyboard.press('Enter');
    await page.locator('#app-export-dialog[open]').waitFor();
    for (const key of ['Tab','Shift+Tab',...(engine==='webkit'?['Alt+Tab']:[])]) {
      const distinct = new Set();
      for(let i=0;i<24;++i) {
        await page.keyboard.press(key);
        const focus = await page.evaluate(() => document.activeElement.closest('#app-export-dialog') &&
          document.activeElement.outerHTML.slice(0,120));
        assert.ok(focus, key+' escaped modal');
        distinct.add(focus);
      }
      assert.ok(distinct.size>=3);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.matches('.workspace-export'));
    console.log('modal forward, reverse and return passed');
    await mode(page,2);
    await page.locator('.cm-content').waitFor();
    await page.evaluate(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if(this.name==='drafts') {
          this.transaction.abort();
          return;
        }
        return original.apply(this,args);
      };
    });
    await appendText(page,'SAVE-ME');
    await page.locator('.app-banner[role=alert]').waitFor();
    assert.match(await page.locator('.cm-content').innerText(),/SAVE-ME/);
    await shot(page,'storage-failure');
    console.log('aborted draft transaction retains text and shows alert');
    await page.close();
    page = await launch(opts);
    await mode(page,2);
    await page.locator('.cm-content').waitFor();
    await page.evaluate(() => {
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        if (args[1] === 'readwrite') throw new DOMException('Storage full','QuotaExceededError');
        return original.apply(this,args);
      };
    });
    await appendText(page,'QUOTA');
    await page.getByText(/本机草稿空间不足/).waitFor();
    await shot(page,'quota');
    await page.close();
    console.log('quota warning passed');
  }
  assert.deepEqual(errors,[]);
} catch (error) {
  if(page && !page.isClosed()) await shot(page,'failure').catch(()=>{});
  throw error;
} finally { await browser.close(); await server.close(); }
