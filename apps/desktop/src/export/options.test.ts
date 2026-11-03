/**
 * 导出面板"每种格式露出哪几个选项"的判据（T11f）。
 *
 * 钉三件事：
 *
 * 1. **HTML 露出版式**：这是本文件存在的理由 —— 之前版式选择器只在 Typst / PDF
 *    下出现，而面板默认是 HTML，T11f 接通的那条路用户永远选不到。
 * 2. **HTML 不露模板档位**：`service.ts` 的 HTML 那条路不读 `tier`，露出来就是
 *    一个不起作用的选项。
 * 3. **面板真的照表显示**：`ExportDialog.tsx` 里不许再出现按格式字面量写死的
 *    条件 —— 那正是上次出错的写法。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { EXPORT_FORMAT_OPTIONS, exportOptionsFor } from './options.ts';

const FORMATS = ['html', 'typst', 'pdf'] as const;

test('三种格式都露出版式（HTML 也跟着版式走，T11f）', () => {
  for (const format of FORMATS) {
    assert.equal(exportOptionsFor(format).layout, true, `${format} 没露出版式选择器`);
  }
});

test('模板档位只在分页产物（Typst / PDF）露出', () => {
  assert.equal(exportOptionsFor('html').tier, false, 'HTML 不读 tier，露出来就是一个不起作用的选项');
  assert.equal(exportOptionsFor('typst').tier, true);
  assert.equal(exportOptionsFor('pdf').tier, true);
});

test('表的键与 `ExportFormat` 一一对应（多一个少一个都算）', () => {
  assert.deepEqual(Object.keys(EXPORT_FORMAT_OPTIONS).sort(), [...FORMATS].sort());
});

test('⚠️ 面板照表显示，不再按格式字面量写死条件', () => {
  const source = readFileSync(new URL('../shell/ExportDialog.tsx', import.meta.url), 'utf8');
  assert.match(source, /exportOptionsFor\(format\)/, 'ExportDialog.tsx 没有调用 exportOptionsFor');
  // 锚到"守卫紧跟着那个选择器的 <label>"：只写 `formatOptions.tier ?` 的话，外层容器的
  // `formatOptions.layout || formatOptions.tier ? (` 也匹配，删掉内层守卫照样绿。
  assert.match(
    source,
    /\{formatOptions\.layout \? \(\s*<label[^>]*>\s*<span[^>]*>\{t\(MESSAGE_KEYS\.exportLayout\)\}/,
    '版式选择器没挂在 formatOptions.layout 上',
  );
  assert.match(
    source,
    /\{formatOptions\.tier \? \(\s*<label[^>]*>\s*<span[^>]*>\{t\(MESSAGE_KEYS\.exportTier\)\}/,
    '档位选择器没挂在 formatOptions.tier 上',
  );
  // 上次出错的就是这一句：版式选择器包在它里面，HTML 下永远看不到。
  assert.doesNotMatch(source, /format === 'typst' \|\| format === 'pdf'/, '又按格式字面量写死了选项的显隐');
});
