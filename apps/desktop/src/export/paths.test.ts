import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nativePathToFileUrl, resolveLocalPath } from './paths.ts';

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
