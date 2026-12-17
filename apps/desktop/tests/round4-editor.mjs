import assert from 'node:assert/strict';
import { launch, browser, server, errors, capture } from './browser-fixture.mjs';

const engine = browser.browserType().name();
try {
  for (const trial of [true, false]) {
    const text = '# Table\n\n| Label | Number |\n| --- | ---: |\n| North | 41 |\n| East | 42 |\n\nTail';
    const page = await launch(trial ? {startEmpty:true} : {text});
    const source = page.locator('.cm-content[contenteditable=true]');
    if (trial) await page.locator('.start-count').nth(1).click();
    else {
      await page.locator('.app-mode-switch button').nth(2).click();
      await source.locator('.cm-line').filter({hasText:'North'}).click();
    }
    const tools = page.locator('.workspace-table-actions select');
    await tools.waitFor();
    const original = await source.innerText();
    for (const command of ['columnAfter','rowAfter','removeColumn','removeRow','tableChart']) {
      await tools.selectOption(command);
      await page.waitForFunction(before => document.querySelector('.cm-content').innerText !== before,original);
      const changed = await source.innerText();
      if (command === 'tableChart') {
        assert.ok(changed.includes('echarts'));
        await capture(page,engine+'-'+(trial?'trial':'formal')+'-chart-source');
        if (trial) {
          await page.waitForFunction(async () => {
            const db=await new Promise(res=>{const r=indexedDB.open('markdownbuddy-drafts');r.onsuccess=()=>res(r.result)});
            const rows=await new Promise(res=>{const r=db.transaction('drafts').objectStore('drafts').getAll();r.onsuccess=()=>res(r.result)});
            db.close(); return rows.some(x=>x.text.includes('echarts'));
          });
        }
      }
      await source.focus();
      await page.keyboard.press('ControlOrMeta+z');
      await page.waitForFunction(before=>document.querySelector('.cm-content').innerText===before,original);
      console.log(engine, trial?'trial':'formal',command,changed.length,'undo exact');
    }
    await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
    await page.setViewportSize({width:320,height:640});
    await capture(page,engine+'-'+(trial?'trial':'formal')+'-contrast');
    await page.close();
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); await server.close(); }
