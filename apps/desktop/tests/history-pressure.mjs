import assert from 'node:assert/strict';

import { registerPressureDocuments, launch, browser, server, errors, capture } from './browser-fixture.mjs';
const docs=[1,5,10,20].map((size,i)=>['/qa/history-'+size+'.md',('Block'+i+'\n\n'+'Quality notes for the lake. A lengthy paragraph to measure history retention in each open document.\n\n'.repeat(220000)).slice(0,size*1024*1024)]);
registerPressureDocuments(docs);
const paths=docs.map(d=>d[0]);
const page=await launch({initialPaths:paths,pressurePaths:paths,language:'en-US'});
page.setDefaultTimeout(65000);
const engine=browser.browserType().name();
const cd=engine==='chromium'?await page.context().newCDPSession(page):null;
const mem=async label=>{if(cd){await cd.send('HeapProfiler.collectGarbage');console.log(label,(await cd.send('Runtime.getHeapUsage')).usedSize/1048576)}};
const editor=page.locator('.cm-content[contenteditable=true]');
const tab=async i=>{await page.getByRole('tab').nth(i).click();await page.locator('.app-mode-switch button').nth(2).click();await page.waitForFunction(i=>document.querySelector('.cm-content')?.innerText.includes('Block'+i),i);await editor.focus()};
try{
for(let i=0;i<4;++i){
 await tab(i);await page.keyboard.press('Control+Home');await page.keyboard.press('Shift+ArrowRight');
 const start=performance.now();
 for(let k=0;k<25;++k)await page.keyboard.press('ControlOrMeta+b');
 await page.waitForFunction(i=>document.querySelector('.cm-content').innerText.includes('**B**lock'+i),i,{timeout:10000});
 console.log(i,'25 standalone format actions',performance.now()-start);
}
await mem('with 100 history steps');
await capture(page,engine+'-history');
for(let i=0;i<4;++i){
 await page.getByRole('tab').nth(i).click();
 await page.waitForFunction(i=>document.querySelector('.cm-content')?.innerText.includes('**B**lock'+i),i);
 await editor.focus();
 const start=performance.now();
 for(let k=0;k<25;++k){await page.keyboard.press('ControlOrMeta+z');assert((await editor.innerText()).includes((k%2?'**B**lock':'Block')+i))}
 console.log(i,'25 individual undos verified',performance.now()-start);
}
await mem('after 100 undos');
console.log('done',errors);
assert.deepEqual(errors,[]);
}finally{await browser.close();await server.close()}
