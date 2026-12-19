import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { makeTenMbDocument } from '../../../tests/perf/corpus.mjs';
import { launch, browser, capture, server, errors } from './browser-fixture.mjs';

const engine=browser.browserType().name();
const source=makeTenMbDocument();
const out=process.env.OUT;
const report={engine, bytes:Buffer.byteLength(source), lines:source.split('\n').length,
  sha256:createHash('sha256').update(source).digest('hex'),samples:[],runs:[]};
const save=()=>writeFile(out+'/'+engine+'.json',JSON.stringify(report,null,2));
const recent=[{path:'/workspace/synthetic.md',fileName:'synthetic.md',openedAt:Date.now()}];
let page;
try{
  assert.equal(report.lines,200000);
  for(let i=0;i<Number(process.env.RUNS||3);i++){
    page=await launch({text:source,startEmpty:true,recent});
    page.setDefaultTimeout(60000);
    await page.locator('.app-recent-open').evaluate(button=>{
      button.addEventListener('click',event=>{
        const start=performance.now();
        window.sample={trusted:event.isTrusted};
        function observe(){
          const first=document.querySelector('.app-doc-scroll .app-prose p');
          if(!window.sample.paragraph && first?.getBoundingClientRect().height>0){
            window.sample.paragraph=performance.now()-start;
          }
          const count=Number(document.querySelector('.app-outline-list')?.dataset.count)||document.querySelectorAll('.app-outline-item').length;
          if(count===10000&&window.sample.paragraph&&document.querySelector('.app-doc-scroll:not(.app-reading-start) .app-prose p')){
            window.sample.ready=performance.now()-start;
            window.sample.count=count;
          }else requestAnimationFrame(observe);
        }
        requestAnimationFrame(observe);
      },true);
    });
    await page.locator('.app-recent-open').click();
    await page.waitForFunction(()=>window.sample?.ready);
    const sample=await page.evaluate(()=>window.sample);
    assert.ok(sample.trusted&&sample.paragraph>0);
    report.samples.push(sample);
    console.log('first paragraph / complete outline',sample);
    await save();
    if(i+1<Number(process.env.RUNS||3))await page.close();
  }
  await page.waitForTimeout(700);
  await capture(page,engine+'-first');
  for(let j=0;j<Number(process.env.CYCLES||3);j++) for(const mode of ['wheel','jump']){
    const run=await page.evaluate(async mode=>{
      const root=document.querySelector('.app-doc-scroll:not(.app-reading-start)');
      const next=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      root.scrollTop=0;
      await next();
      let prev=await next();
      const times=[],write=[],positions=[];
      for(let frame=1;frame<=180;frame++){
        const t=performance.now();
        root.scrollTop=mode==='wheel'?root.scrollTop+32:(root.scrollHeight-root.clientHeight)*frame/180;
        positions.push(root.scrollTop);
        write.push(performance.now()-t);
        const now=await next();times.push(now-prev);prev=now;
      }
      return {mode,times,write,positions,top:root.scrollTop,count:root.querySelector('.app-prose').childElementCount};
    },mode);
    run.fps=1000*run.times.length/run.times.reduce((a,b)=>a+b);
    run.pass=run.fps>=55;
    report.runs.push(run);
    await save();
    console.log(j+1,mode,run.fps,Math.max(...run.times),run.top);
    assert.ok(run.top>1000&&run.count>2&&run.times.length===180);
    if(!run.pass)await capture(page,engine+'-slow-'+mode+'-'+(j+1));
  }
  await page.locator('.app-outline-item[data-index="9999"]').click();
  await page.waitForFunction(()=>document.querySelector('.app-outline [aria-current]')?.innerText.includes('10000')&&document.querySelector('.app-prose').innerText.slice(-240).includes('10000'));
  report.last=await page.locator('.app-prose').evaluate(el=>el.innerText.slice(-240));
  await capture(page,engine+'-end');
  await save();
  assert.deepEqual(errors,[]);
  assert.ok(report.runs.every(r=>r.pass),'at least one run below 55 fps');
}catch(error){
  report.error=String(error.stack);
  await save();
  if(page&&!page.isClosed())await capture(page,engine+'-reading-failure');
  throw error;
}finally{await browser.close();await server.close()}
