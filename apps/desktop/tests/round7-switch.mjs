import assert from 'node:assert/strict';
import { launch, browser, server, capture, errors } from './browser-fixture.mjs';
import { MESSAGE_KEYS as K } from '@markdownbuddy/md-render';
import { LOCALES, LANGUAGE_ENDONYMS } from '../src/locales/i18n.ts';
const languageOf=page=>page.evaluate(()=>document.documentElement.lang);
const engine=browser.browserType().name();
let page;
async function change(to) {
  const from=await languageOf(page);
  const label=LOCALES[from].table[K.toolbarSettings];
  const button=page.getByRole('button',{name:label,exact:true});
  if(!await button.isVisible())await page.getByRole('button',{name:LOCALES[from].table[K.toolbarMoreActions],exact:true}).click();
  await button.click();
  await page.getByRole('button',{name:LANGUAGE_ENDONYMS[to],exact:true}).click();
  await page.waitForFunction(tag=>document.documentElement.lang===tag,to);
  await page.keyboard.press('Escape');
  await page.locator('.app-settings-panel').waitFor({state:'hidden'});
}
try {
  for(const tag of Object.keys(LOCALES)) {
    const other=Object.keys(LOCALES).find(t=>t!==tag);
    page=await launch({startEmpty:true,language:tag,fontScale:1.5});
    await page.locator('.app-mode-switch button').nth(2).click();
    const field=page.locator('.start-source-host .cm-content');
    await field.focus();
    await page.keyboard.press('Control+Home');
    const before=await field.innerText();
    await page.keyboard.insertText('QA-TRIAL');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    assert.equal(await page.evaluate(()=>getSelection().toString()),'AL');
    await change(other);
    await field.waitFor();
    assert.ok(!(await field.innerText()).includes('QA-TRIAL'));
    await change(tag);
    await field.focus();
    await page.waitForFunction(()=>getSelection().toString()==='AL');
    assert.ok((await field.innerText()).startsWith('QA-TRIAL'));
    await capture(page,engine+'-'+tag+'-trial');
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForFunction(()=>!document.querySelector('.start-source-host .cm-content').innerText.includes('QA-TRIAL'));
    assert.equal(await field.innerText(),before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.ok((await field.innerText()).includes('QA-TRIAL'));
    console.log(tag, 'trial selection, draft body, undo and redo OK');
    await page.close();
    page=await launch({language:tag});
    await page.locator('.app-doc-scroll').waitFor();
    await page.locator('.app-mode-switch button').nth(2).click();
    const editor=page.locator('.cm-content');
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+f');
    await page.getByRole('textbox',{name:LOCALES[tag].table[K.cmFind],exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await change(other);
    await editor.focus();
    await page.keyboard.press('ControlOrMeta+f');
    await page.getByRole('textbox',{name:LOCALES[other].table[K.cmFind],exact:true}).waitFor();
    await capture(page,engine+'-'+other+'-cm');
    console.log(tag,other,'search accessibility OK');
    await page.close();
  }
  assert.deepEqual(errors,[]);
} catch(error) {
  if(page&&!page.isClosed()){await capture(page,engine+'-switch-fail');console.log((await page.locator('body').ariaSnapshot()).slice(0,580));}
  throw error;
} finally {await browser.close();await server.close()}
