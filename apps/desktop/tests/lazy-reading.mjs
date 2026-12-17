import assert from 'node:assert/strict';
import { launch, browser, server, errors } from './browser-fixture.mjs';

async function inspect(text, selector) {
  const page = await launch({text});
  await page.locator('.app-doc-scroll:not(.app-reading-start)').waitFor();
  if (selector) await page.locator(selector).first().waitFor();
  await page.waitForTimeout(350);
  const requests = await page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name.split('/').at(-1)));
  console.log(text, JSON.stringify(requests));
  assert(!requests.some(name => /^(EditorPane|editorExtensions|tableReveal)-/.test(name)));
  if (!selector) assert(!requests.some(name => /^(katex|mathjax)-/i.test(name)));
  if (selector === '.katex') assert(!requests.some(name => /^mathjax-/i.test(name)));
  await page.locator('.app-mode-switch button').nth(1).click();
  await page.locator('.cm-content').first().waitFor();
  await page.close();
}
try {
  await inspect('# North pier\n\nPlain article. `$x$`');
  await inspect('# Area\n\n$A=3^2$', '.katex');
  await inspect('# Physics\n\n$$\\dv{x}{t}$$', 'mjx-container');
  assert.deepEqual(errors, []);
} finally { await browser.close(); await server.close(); }
