import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nativePathToFileUrl, resolveLocalPath, resolveLocalUrl, typstImagePath } from './paths.ts';

test('local export references stay inside the document directory', () => {
  const source = '/workspace/docs/guide.md';
  assert.equal(resolveLocalPath('assets/diagram.png', source), '/workspace/docs/assets/diagram.png');
  assert.equal(resolveLocalPath('../private.png', source), null);
  assert.equal(resolveLocalPath('https://example.com/image.png', source), null);
  assert.equal(resolveLocalPath('#section', source), null);
});

test('relative links may resolve outside the source directory without becoming external URLs', () => {
  const source = '/workspace/docs/guide.md';
  assert.equal(
    resolveLocalPath('../README.md', source, { withinSourceDirectory: false }),
    '/workspace/README.md',
  );
  assert.equal(resolveLocalPath('file:///tmp/other.md', source, { withinSourceDirectory: false }), null);
});

test('native paths become file URLs with encoded characters', () => {
  assert.equal(nativePathToFileUrl('/tmp/a b.md')?.href, 'file:///tmp/a%20b.md');
  assert.equal(nativePathToFileUrl('C:\\Notes\\a b.md')?.href, 'file:///C:/Notes/a%20b.md');
  assert.equal(nativePathToFileUrl('relative.md'), null);
});

test('export keeps literal filename punctuation separate from link queries and fragments', () => {
  const source = '/workspace/notes #1/100% done/guide?.md';
  assert.equal(resolveLocalUrl('related.md?view=1#summary', source)?.href,
    'file:///workspace/notes%20%231/100%25%20done/related.md?view=1#summary');
  assert.equal(resolveLocalPath('images/figure%232.svg', source),
    '/workspace/notes #1/100% done/images/figure#2.svg');
  assert.equal(nativePathToFileUrl('C:\\Notes\\50% #1.md')?.href, 'file:///C:/Notes/50%25%20%231.md');
});

test('editable Typst sources reference local images from the exported project root', () => {
  const image = '/work/Notes/figures/Test #1.svg';
  assert.equal(typstImagePath(image, '/work/Notes/read.typ'), 'figures/Test #1.svg');
  assert.equal(typstImagePath(image, '/work/review.typ'), 'Notes/figures/Test #1.svg');
  assert.equal(typstImagePath(image, '/work/Notes-copy/read.typ'), null);
  assert.equal(typstImagePath('C:\\Notes\\图.png', 'c:\\notes\\read.typ'), '图.png');
});
