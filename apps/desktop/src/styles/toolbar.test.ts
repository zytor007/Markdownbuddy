import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('./', import.meta.url);

test('application toolbar and formatting controls have one stylesheet, including breakpoints', () => {
  for (const file of readdirSync(dir).filter(name => name.endsWith('.css') && name !== 'toolbar.css')) {
    assert.doesNotMatch(readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
      /\.(?:app-toolbar|workspace-formatbar|workspace-overflow|app-mode-switch)\b/, file);
  }
  const css = readFileSync(new URL('toolbar.css', dir), 'utf8');
  for (const selector of ['.app-toolbar', '.workspace-formatbar', '.app-mode-switch', '.workspace-overflow', '@media']) {
    assert.ok(css.includes(selector));
  }
});

test('virtualized paper never draws a whole-document drop shadow on scroll', () => {
  for (const file of readdirSync(dir).filter(name => name.endsWith('.css'))) {
    const css = readFileSync(new URL(file, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /\.app-prose\s*\{[^}]*box-shadow:\s*(?!none)[^;}]*[0-9]/, file);
  }
});
