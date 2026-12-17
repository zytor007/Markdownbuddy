import assert from 'node:assert/strict';
import { browser, capture, launch, server, errors } from './browser-fixture.mjs';

const engine=browser.browserType().name();
const mode = (p,index)=>p.locator('.app-mode-switch button').nth(index).click();
const parts=[
  ['paragraph', 'Shore paragraph unique. '+'Water along the shore. '.repeat(12)],
  ['code', '~~~js\n// Shore code unique\n' + 'let shore = 42;\n'.repeat(136)+'~~~'],
  ['table', '| Shore table unique | Region |\n| --- | --- |\n' + '| water | shore |\n'.repeat(30)],
];
try {
  for(const [kind,section] of parts) {
    const text=Array.from({length:580},(_,i)=>'## Lake '+(i+1)+'\n\n'+
      'A line measured in the wind. '.repeat(9)+(i===511?'\n\n'+section:'')).join('\n\n');
    const page=await launch({text,initialPaths:['/qa/block.md']});
    page.setDefaultTimeout(7000);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('.app-outline input').fill('Lake 512');
    await page.locator('.app-outline-item').filter({hasText:'Lake 512'}).first().click();
    await page.locator('.app-outline input').press('Escape');
    await page.waitForTimeout(380);
    await mode(page,2);
    const line=page.locator('.cm-line').filter({hasText:'Shore '+kind+' unique'}).first();
    await line.click({ position: {x:4,y:6} });
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    const selection=await page.evaluate(()=>getSelection().toString());
    assert.match(selection,/Shore/);
    await mode(page,0);
    const probe=()=>page.evaluate(()=>{
      const scroller=document.querySelector('.app-doc-scroll');
      const block=[...document.querySelectorAll('.app-prose > *')].find(node=>node.textContent.includes('Shore '));
      if(!block)return null;
      return { y:Math.round(block.getBoundingClientRect().top-scroller.getBoundingClientRect().top),
        margin:parseFloat(getComputedStyle(block).scrollMarginTop),tag:block.tagName,scroll:scroller.scrollTop };
    });
    await page.waitForTimeout(420);
    const first=await probe();
    assert(first);
    const image=await page.evaluate(async()=>{
      const block=[...document.querySelectorAll('.app-prose > *')].find(node=>node.textContent.includes('Shore '));
      const preceding=block.previousElementSibling;
      const img=new Image();
      img.alt='Delayed lake panorama';
      img.style.display='block';
      preceding.append(img);
      await new Promise(r=>setTimeout(r,130));
      const canvas=document.createElement('canvas');canvas.width=380;canvas.height=182;
      canvas.getContext('2d').fillRect(0,0,380,182);
      img.src=canvas.toDataURL('image/png');
      await img.decode();
      return { natural: img.naturalHeight, measured:img.getBoundingClientRect().height };
    });
    await page.waitForTimeout(420);
    const decoded=await probe();
    for(const width of [1220,1090,990,1250,1450,1370])await page.setViewportSize({width,height:850});
    await page.waitForTimeout(530);
    const resized=await probe();
    console.log(JSON.stringify({engine,kind,selected:selection.slice(0,36),first,image,decoded,resized}));
    await capture(page,engine+'-anchor-'+kind);
    assert.equal(image.natural,182);
    for(const offset of [first,decoded,resized])assert(offset && Math.abs(offset.y-offset.margin)<=3);
    const area=page.locator('.app-doc-scroll');
    await area.hover();
    await page.mouse.wheel(0,360);
    await page.waitForTimeout(420);
    assert(await area.evaluate(e=>e.scrollTop)>resized.scroll+100);
    await page.close();
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close();await server.close(); }
