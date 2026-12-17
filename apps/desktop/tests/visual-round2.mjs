import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createContext, launchInContext, browser, server, errors } from './browser-fixture.mjs';

const evidence = process.env.MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR;
if (!evidence) throw new Error('MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR is required');
await mkdir(evidence, { recursive: true });
const engine = browser.browserType().name();
const sizes = [[320, 640], [520, 420], [800, 600], [1120, 800], [1440, 900], [1920, 1080]];
const themes = ['light', 'dark'];
const languages = ['zh-CN', 'en-US'];
const slug = value => value.replace(/[^a-zA-Z0-9-]+/g, '-');

async function screenshot(page, name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const path = join(evidence, `${engine}-${name}.png`);
  await page.screenshot({ path, animations: 'disabled', fullPage: false });
  console.log(path);
}

async function clickToolbarAction(page, language, directSelector, overflowLabel) {
  const direct = page.locator(directSelector).first();
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }

  const overflow = page.locator('.workspace-overflow-toggle');
  await overflow.click();
  await page.getByRole('group', { name: language === 'zh-CN' ? '更多操作' : 'More actions' })
    .getByRole('button', { name: overflowLabel, exact: true }).click();
}

for (const language of languages) {
  for (const colorScheme of themes) {
    const context = await createContext({ language, colorScheme });
    try {
      const page = await launchInContext(context, { language, colorScheme, startEmpty: true });
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(150);
        await screenshot(page, `${slug(language)}-${colorScheme}-${width}x${height}-home`);
      }
      await page.setViewportSize({ width: 1120, height: 800 });
      await page.locator('.start-open-sample').click();
      await page.locator('.app-doc-scroll').waitFor();
      await screenshot(page, `${slug(language)}-${colorScheme}-1120x800-reading`);
      for (const [mode, name] of [[1, 'editing'], [2, 'source']]) {
        await page.locator('.app-mode-switch button').nth(mode).click();
        await page.locator('.cm-content .cm-line').first().waitFor();
        await screenshot(page, `${slug(language)}-${colorScheme}-1120x800-${name}`);
      }
      await clickToolbarAction(
        page,
        language,
        'button[aria-controls="app-settings-dialog"]',
        language === 'zh-CN' ? '阅读设置' : 'Reading settings',
      );
      await page.locator('#app-settings-dialog[open]').waitFor();
      await screenshot(page, `${slug(language)}-${colorScheme}-1120x800-settings`);
      await page.keyboard.press('Escape');
      await page.locator('#app-settings-dialog[open]').waitFor({ state: 'detached' });
      await page.locator('.app-mode-switch button').nth(0).click();
      await clickToolbarAction(
        page,
        language,
        '.workspace-export',
        language === 'zh-CN' ? '导出文档' : 'Export document',
      );
      await page.locator('#app-export-dialog[open]').waitFor();
      await screenshot(page, `${slug(language)}-${colorScheme}-1120x800-export`);
      await page.close();
    } finally {
      await context.close();
    }
  }
}

for (const colorScheme of themes) {
  const context = await createContext({ language: 'zh-CN', colorScheme, deviceScaleFactor: 2 });
  try {
    const page = await launchInContext(context, { language: 'zh-CN', colorScheme, startEmpty: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.start-page').waitFor();
    await screenshot(page, `zh-CN-${colorScheme}-1440x900-home-dpr2`);
    await page.locator('.start-open-sample').click();
    await page.locator('.app-doc-scroll').waitFor();
    await screenshot(page, `zh-CN-${colorScheme}-1440x900-reading-dpr2`);
    await page.close();
  } finally {
    await context.close();
  }
}
assert.deepEqual(errors, []);
await browser.close();
await server.close();
