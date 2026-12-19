import assert from 'node:assert/strict';
import { mkdir, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext, launchInContext, browser, server, errors } from './browser-fixture.mjs';
import { LANGUAGES, LOCALES, LANGUAGE_ENDONYMS } from '../src/locales/i18n.ts';
import { MESSAGE_KEYS as K } from '@markdownbuddy/md-render';

const engine = browser.browserType().name();
const output = join(process.env.OUT, engine);
await mkdir(output, { recursive: true });
const text = '# Morning bird notes\n\n水面记录，春天。北岸「样本」⽔𠮷。 Test the paragraph.\n\n' +
  '| 地点 | Count |\n|---|---:|\n| 岸边 | 6 |\n\n' +
  '~~~ts\nconst value = 7;\n~~~\n\n$E=mc^2$\n\n![Missing image](lost.png)\n';
let failures = 0;
const sizes = [[320,640],[520,420],[800,600],[1120,800],[1440,900],[1920,1080]];
const word = (language, key) => LOCALES[language].table[key];
const options = { fontScale: 1.5, deviceScaleFactor: 2, text };
const mode = (page,n) => page.locator('.app-mode-switch button').nth(n).click();
async function toolbar(page, language, key) {
  const button = page.getByRole('button', { name: word(language, key), exact: true });
  if (!await button.first().isVisible()) {
    await page.getByRole('button', { name: word(language,K.toolbarMoreActions), exact:true }).click();
  }
  await button.first().click();
}
async function run(language, colorScheme, width, height) {
  const name = [language,colorScheme,width+'x'+height].join('-');
  if (process.env.SELECT && !new RegExp(process.env.SELECT).test(name)) return;
  const ctx = await createContext({ ...options, language, colorScheme });
  const row = { name,engine,language,colorScheme,width,height, dpr:2, fontScale:1.5, stages:[], failures:[] };
  const dir = join(output, name);
  await mkdir(dir);
  let page;
  const load = async opts => {
    if (page && !page.isClosed()) await page.close();
    page = await launchInContext(ctx, { ...options,language,...opts });
    page.setDefaultTimeout(6500);
    await page.setViewportSize({width,height});
  };
  const shot = async stage => {
    const state = await page.evaluate(() => ({
      lang: document.documentElement.lang, dpr:devicePixelRatio,
      scale: getComputedStyle(document.documentElement).getPropertyValue('--app-doc-scale'),
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      overflow:document.documentElement.scrollWidth-innerWidth,
      focus:document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.className,
      dialog: [...document.querySelectorAll('dialog[open]')].map(e=>[e.getBoundingClientRect().left,e.getBoundingClientRect().right,e.scrollWidth-e.clientWidth]),
    }));
    await page.screenshot({path:join(dir,stage+'.jpg'),quality:78,animations:'disabled'});
    const ax = await page.locator('body').ariaSnapshot();
    await writeFile(join(dir,stage+'.txt'),ax);
    row.stages.push({stage,...state});
    assert.ok(ax.length > 30);
    assert.equal(state.dpr,2);
    assert.equal(state.dark,colorScheme==='dark');
    assert.equal(state.lang,language);
    assert.equal(Number(state.scale),1.5);
    assert.ok(state.overflow <= 0,JSON.stringify(state));
    for(const [left,right,overflow] of state.dialog) assert.ok(left>=-1 && right<=width+1 && overflow<=1, JSON.stringify(state));
    return ax;
  };
  const check = async (scenario,fn) => {
    const startErrors = errors.length;
    try { await fn(); assert.deepEqual(errors.slice(startErrors),[]); }
    catch(error) {
      row.failures.push({scenario,error:String(error.stack),errors:errors.slice(startErrors)});
      if(page&&!page.isClosed()){
        await page.screenshot({path:join(dir,scenario+'-fail.png')}).catch(()=>{});
        await writeFile(join(dir,scenario+'-fail.txt'),await page.locator('body').ariaSnapshot().catch(()=>''));
      }
    }
  };
  const settings = async (lang) => {
    await toolbar(page,lang,K.toolbarSettings);
    await page.locator('.app-settings-panel').waitFor();
  };
  const closePanel = async () => {
    await page.keyboard.press('Escape');
    await page.locator('.app-settings-panel').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.tagName==='BUTTON'&&document.activeElement.offsetWidth>0);
  };
  try {
    await check('home',async()=>{
      await load({startEmpty:true});
      await page.locator('.start-cover').waitFor();
      await shot('home');
      await settings(language);
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(()=>document.activeElement.closest('.app-settings-panel')!==null));
      assert.equal(await page.locator('.app-settings-panel input[type=range]').first().inputValue(),'150');
      await shot('settings');
      await closePanel();
      row.keyboard = true;
    });
    await check('editing',async()=>{
      const other=LANGUAGES.find(id=>id!==language);
      await load({ language:other });
      const editor = page.locator('.cm-content').first();
      await page.locator('.app-prose h1').first().waitFor();
      await mode(page,2);
      await editor.focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('QASELECT');
      await page.keyboard.press('Shift+ArrowLeft');
      await page.keyboard.press('Shift+ArrowLeft');
      const tab=page.getByRole('tab',{selected:true});
      const active = await tab.getAttribute('title');
      const body = await editor.innerText();
      assert.ok(body.startsWith('QASELECT'));
      assert.equal(await page.evaluate(()=>getSelection().toString()),'CT');
      await settings(other);
      await page.getByRole('button',{name:LANGUAGE_ENDONYMS[language],exact:true}).click();
      await page.waitForFunction(tag=>document.documentElement.lang===tag,language);
      await closePanel();
      await editor.focus();
      assert.equal(await editor.innerText(),body);
      assert.equal(active,'/workspace/b/same.md'+word(other,K.tabUnsavedMark));
      assert.equal(await tab.getAttribute('title'),'/workspace/b/same.md'+word(language,K.tabUnsavedMark));
      row.immediateSelection=await page.evaluate(()=>getSelection().toString());
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      row.selection=await page.evaluate(()=>getSelection().toString());
      await page.keyboard.insertText('REPLACED');
      row.afterReplace=(await editor.innerText()).slice(0,35);
      assert.ok(row.afterReplace.startsWith('QASELEREPLACED# Morning'),row.afterReplace);
      await page.keyboard.press('ControlOrMeta+z');
      await page.waitForFunction(()=>document.querySelector('.cm-content').innerText.startsWith('QASELECT# Morning'));
      assert.equal(row.selection,'CT');
      const ax=await shot('switched-source');
      assert.ok(ax.includes(word(language,K.toolbarMoreActions)) || ax.includes(word(language,K.toolbarSettings)));
      await page.keyboard.press('ControlOrMeta+z');
      await page.waitForFunction(()=>document.querySelector('.cm-content').innerText.startsWith('# Morning'));
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await page.waitForFunction(()=>document.querySelector('.cm-content').innerText.startsWith('QASELECT'));
      await page.keyboard.press('ControlOrMeta+z');
      await mode(page,1);
      await shot('edit');
      await mode(page,0);
      await page.locator('.app-prose table').first().waitFor({state:'attached'});
      const pane = page.locator('.app-doc-scroll').first();
      await pane.hover();
      for (let i=0;i<8&&!await pane.locator('.katex').count();i++) {
        await page.mouse.wheel(0,180);
        await page.waitForTimeout(140);
      }
      row.scroll=await pane.evaluate(el=>[el.scrollTop,el.scrollHeight,el.clientHeight,el.querySelector('.app-prose').innerText.slice(-120)]);
      await page.locator('.app-prose .katex').first().waitFor({state:'attached'});
      await shot('math');
      await page.mouse.wheel(0,-4000);
      await page.waitForFunction(()=>document.querySelector('.app-doc-scroll').scrollTop<1);
      await page.locator('.app-prose h1').first().waitFor();
      assert.ok((await page.locator('.app-prose').first().innerText()).includes('const value'));
      row.lineBreak = await page.locator('.app-prose').first().evaluate(el=>getComputedStyle(el).lineBreak);
      const split=await page.locator('.app-prose h1').first().evaluate(h=>{
        const walker=document.createTreeWalker(h,NodeFilter.SHOW_TEXT),bad=[];
        for(let n=walker.nextNode();n;n=walker.nextNode()) for(const m of n.data.matchAll(/[A-Za-z]+/g)){
          const r=new Range();r.setStart(n,m.index);r.setEnd(n,m.index+m[0].length);
          if(new Set([...r.getClientRects()].map(b=>Math.round(b.top))).size>1)bad.push(m[0]);
        }
        return bad;
      });
      await shot('reading');
      assert.deepEqual(split,[]);
      row.switchState = true;
    });
    await check('export',async()=>{
      if(!row.switchState) {await load({});await page.locator('.app-doc-scroll').waitFor();}
      await toolbar(page,language,K.toolbarExport);
      await page.locator('.export-inventory .export-unavailable').filter({hasText:'lost.png'}).waitFor();
      await page.evaluate(()=>{ window.__markdownBuddyFixture.chooseTarget('/workspace/qa.html'); window.__markdownBuddyFixture.failExport(true); });
      await page.locator('dialog[open] .app-button--primary').last().click();
      await page.getByText(word(language,K.exportFailed),{exact:false}).first().waitFor();
      await shot('export-failed');
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({state:'detached'});
      await page.evaluate(()=>window.__markdownBuddyFixture.failExport(false));
      await toolbar(page,language,K.toolbarExport);
      await page.locator('dialog[open] .app-button--primary').last().click();
      await page.waitForFunction(()=>window.__markdownBuddyFixture.exportsWritten().length===1);
      const html=await page.evaluate(()=>window.__markdownBuddyFixture.exportsWritten()[0].contents);
      assert.ok(html.includes('lang="'+language+'"') && html.includes('const value') && html.includes('𠮷'));
      row.exportLanguage = language;
    });
    await check('conflict',async()=>{
      await load({});
      await mode(page,2);
      await page.locator('.cm-content').focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('SAVE-ME');
      await page.waitForFunction(()=>window.__markdownBuddyDocumentListenerReady);
      await page.evaluate(()=>window.__markdownBuddyFixture.changeActiveFile());
      await page.getByText(word(language,K.externalDirtyNote)).first().waitFor();
      assert.ok((await page.locator('.cm-content').innerText()).includes('SAVE-ME'));
      await shot('conflict');
    });
    await check('recovery',async()=>{
      await load({});
      await page.getByText(word(language,K.draftAvailable)).first().waitFor();
      await shot('recovery');
      await page.getByRole('button',{name:word(language,K.draftRestore),exact:true}).click();
      await mode(page,2);
      await page.waitForFunction(()=>document.querySelector('.cm-content')?.innerText.includes('SAVE-ME'));
      row.recovered = true;
    });
    await check('quota',async()=>{
      await load({initialPaths:['/qa/isolated-quota.md']});
      await mode(page,2);
      await page.locator('.cm-content').focus();
      await page.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
          if(this.name==='drafts')throw new DOMException('controlled quota','QuotaExceededError');
          return put.call(this,value,...args);
        };
      });
      await page.keyboard.insertText('Z');
      await page.locator('.app-banner[role=alert]').first().waitFor();
      const ax=await shot('quota');
      assert.ok(ax.includes(word(language,K.draftQuota)),ax.slice(-400));
    });
  } finally {
    await ctx.close();
    if (row.failures.length) failures++;
    console.log(name, row.stages.map(s=>s.stage),row.failures.map(f=>[f.scenario,f.error.slice(0,180)]));
    await appendFile(join(output,'matrix.jsonl'),JSON.stringify(row)+'\n');
  }
}
try {
  for(const language of LANGUAGES)for(const theme of ['light','dark'])for(const [w,h] of sizes) await run(language,theme,w,h);
}finally {await browser.close();await server.close()}
assert.equal(failures,0);
