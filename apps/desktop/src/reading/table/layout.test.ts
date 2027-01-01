import assert from 'node:assert/strict';
import test from 'node:test';
import { blockText, renderDocument, splitBlocks } from '@markdownbuddy/md-render';
import { needsWidePage } from './layout.ts';

function wide(markdown: string) {
  const { nodes } = renderDocument(markdown);
  return needsWidePage(nodes, splitBlocks(nodes).map(blockText));
}

test('the reading sheet stays narrow for prose, fenced pipes and small tables', () => {
  assert.equal(wide('正文。'.repeat(400)), false);
  assert.equal(wide('~~~\n| A | B | C | D |\n~~~'), false);
  assert.equal(wide('| 系列 | 月份 | 数量 |\n|---|---|---|\n| L | 五月 | 12 |'), false);
});

test('wide and text-heavy tables set the measure even outside the initial viewport', () => {
  const intro = '段落。\n\n'.repeat(500);
  assert.equal(wide(intro + '| A | B | C | D |\n|---|---|---|---|\n|1|2|3|4|'), true);
  assert.equal(wide(intro + '| 日期 | 纪要 |\n|---|---|\n| 周三 | ' + '现场记录。'.repeat(22) + ' |'), true);
});
