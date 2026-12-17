import assert from 'node:assert/strict';
import { launch, capture, browser, server, errors } from './browser-fixture.mjs';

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
  await page.mouse.move(870,510);
  const scroller = page.locator('.app-doc-scroll');
  const top = await scroller.evaluate(el=>el.scrollTop);
  await page.mouse.wheel(0,540);
  await page.waitForFunction(y=>document.querySelector('.app-doc-scroll').scrollTop>y,top);
  assert.deepEqual(errors,[]);
} catch (error) {
  await capture(page,engine+'-anchor-failure');
  throw error;
} finally { await browser.close(); await server.close(); }
