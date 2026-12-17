import assert from 'node:assert/strict';
import { browser, capture, errors, launch, server } from './browser-fixture.mjs';

const engine = browser.browserType().name();
const text = Array.from({length:1024}, (_,i) =>
  '## Field ' + (i+1) + ' · 水岸记录\n\n' + '岸边的树梢，晚风吹过湖面。'.repeat(18) +
  (i===511 ? '\n\n$$\na^2 + b^2 = c^2\n$$\n\n~~~js\n' + 'console.log(42);\n'.repeat(30) + '~~~\n' : '')
).join('\n\n');
const page = await launch({text,initialPaths:['/workspace/anchors.md']});
const mode = index => page.locator('.app-mode-switch button').nth(index).click();
const delta = () => page.evaluate(() => {
  const root = document.querySelector('.app-doc-scroll');
  const node = [...root.querySelectorAll('h2')].find(item=>item.textContent.includes('Field 512 '));
  return node ? Math.round(node.getBoundingClientRect().top-root.getBoundingClientRect().top) : null;
});
try {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('.app-outline-list[data-windowed]').waitFor();
  const filter = page.locator('.app-outline input');
  await filter.focus();
  await filter.press('ArrowDown');
  for(const [key,index] of [['End',1023],['Home',0],['ArrowDown',1],['End',1023]]) {
    await page.keyboard.press(key);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.index),String(index));
  }
  await page.keyboard.press('Enter');
  await page.locator('.app-prose h2').filter({hasText:'Field 1024 '}).waitFor();
  await filter.fill('Field 512 ');
  await page.locator('.app-outline-item').filter({hasText:'Field 512 '}).click();
  await filter.press('Escape');
  await page.locator('.app-outline-item[aria-current]').filter({hasText:'Field 512 '}).waitFor();
  await page.waitForTimeout(450);
  const first = await delta();
  assert.notEqual(first,null);
  await capture(page,engine+'-anchor-512');
  await mode(2);
  const line = page.locator('.cm-line').filter({hasText:'Field 512 '});
  await line.waitFor();
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' revised');
  await mode(0);
  await page.locator('.app-prose h2').filter({hasText:'revised'}).waitFor();
  await page.waitForTimeout(400);
  const changed = await delta();
  await page.setViewportSize({width:1440,height:900});
  await page.waitForTimeout(450);
  const resized = await delta();
  console.log(JSON.stringify({engine,first,changed,resized,sourceReturn:changed-first,resize:resized-changed}));
  assert.notEqual(changed,null);
  assert.notEqual(resized,null);
  assert.ok(Math.abs(changed)<page.viewportSize().height && Math.abs(resized)<page.viewportSize().height);
  await capture(page,engine+'-anchor-rename');
  const evidence=[];
  for(const insert of [true,false]){
    await mode(2); await line.waitFor();await line.click();
    await page.keyboard.press('Home');
    if(insert)await page.keyboard.insertText('Preface line\n\n');
    else {await page.keyboard.press('Shift+ArrowUp');await page.keyboard.press('Shift+ArrowUp');await page.keyboard.press('Backspace')}
    await line.waitFor();await line.click();
    await page.keyboard.press('Home');await page.keyboard.press('Shift+End');
    const selected=await page.evaluate(()=>window.getSelection()?.toString());
    assert.match(selected,/Field 512/);
    await mode(1);await mode(0);await page.waitForTimeout(600);
    const px=await delta();
    evidence.push({insert,selected,px,drift:px-first});
    await capture(page,engine+'-'+(insert?'insert':'remove'));
    assert.notEqual(px,null); assert.ok(Math.abs(px-first)<=3);
  }
  console.log(JSON.stringify(evidence));
  await mode(2);await line.waitFor();await line.click();await page.keyboard.press('End');
  await page.keyboard.insertText(' II');await mode(0);
  await page.locator('.app-prose h2').filter({hasText:'revised II'}).waitFor();
  await page.waitForTimeout(100);
  const atMedia=await delta();
  // Add an intrinsic height after the virtual window has mounted. No request leaves the test.
  const result=await page.evaluate(async()=>{
    const heading=[...document.querySelectorAll('.app-prose h2')].find(n=>n.textContent.includes("Field 512 "));
    const image=new Image();
    image.alt='QA measured delayed block';
    image.style.display='block';
    const preceding=heading.parentElement.classList.contains('app-prose')?heading.previousElementSibling:heading.parentElement.previousElementSibling;
    if(!preceding)return false;
    preceding.appendChild(image);
    await new Promise(r=>setTimeout(r,170));
    image.src="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="360" height="182"><rect width="360" height="182" fill="#4d8388"/></svg>');
    await image.decode();
    return image.getBoundingClientRect().height;
  });
  await page.waitForTimeout(550);
  const afterMedia=await delta();
  console.log({atMedia,result,afterMedia,drift:afterMedia-atMedia});
  await capture(page,engine+'-after-media');
  await page.locator('button[aria-controls="app-settings-dialog"]').first().click();
  const dialog=page.locator('#app-settings-dialog[open]');
  await dialog.waitFor();
  await dialog.locator('.app-range').press('End');
  const zoom=await dialog.locator('.app-range').inputValue();
  await page.waitForTimeout(300);
  const atZoom=await delta();
  const controls=dialog.locator('fieldset').filter({has:page.locator('.app-range')});
  const lastSet=controls.locator('xpath=preceding-sibling::fieldset[1]');
  const option=lastSet.locator('button[aria-pressed="false"]').first();
  const layout=await option.innerText();
  await option.click();await page.keyboard.press('Escape');
  await page.waitForTimeout(650);
  const atLayout=await delta();
  console.log({zoom,atZoom,layout,atLayout,zoomDrift:atZoom-afterMedia,layoutDrift:atLayout-atZoom});
  await capture(page,engine+'-after-zoom-layout');
  assert.ok(result>=150);
  for(const v of [afterMedia,atZoom,atLayout]) assert.ok(v!==null && Math.abs(v-first)<=3);
  await page.mouse.move(870,510);
  const scroller = page.locator('.app-doc-scroll');
  const top = await scroller.evaluate(el=>el.scrollTop);
  await page.mouse.wheel(0,540);
  await page.waitForFunction(y=>document.querySelector('.app-doc-scroll').scrollTop>y,top);
  await page.waitForTimeout(350);
  assert.ok(await scroller.evaluate(el=>el.scrollTop)>top, 'manual scroll releases heading lock');
  assert.deepEqual(errors,[]);
} catch (error) {
  await capture(page,engine+'-anchor-failure');
  throw error;
} finally { await browser.close(); await server.close(); }
