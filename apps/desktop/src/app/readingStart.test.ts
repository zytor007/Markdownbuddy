import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flattenText, renderDocument } from '@markdownbuddy/md-render';
import { openingBlocks } from './readingStart.ts';

test('opening paragraphs match the full parser, including emphasis and escaped markup', () => {
  const markdown = '## Notes\n\nA **bold** introduction &amp; detail\n\n- first\n- second\n\nunfinished';
  const opening = openingBlocks(markdown);
  assert.equal(opening.length, 3);
  assert.deepEqual(opening, renderDocument(markdown).nodes.slice(0, 3));
});

test('opening text stops before remote media, link references and widgets', () => {
  for (const content of [
    '![picture](https://example.org/picture.jpg)', '[future][id]', '[link](https://example.org)',
    '~~~js\nconst a = 1;\n~~~', '|a|b|\n|---|---|\n|x|y|',
  ]) {
    const opening = openingBlocks('# Notes\n\n' + content + '\n\nTrailing text\n\n');
    assert.equal(flattenText(opening), 'Notes');
  }
});

test('a long first paragraph is never truncated and preview work is bounded', () => {
  assert.deepEqual(openingBlocks('a'.repeat(9000) + '\n\n'), []);
  assert.equal(openingBlocks('hello\n\n'.repeat(10000)).length, 16);
});
