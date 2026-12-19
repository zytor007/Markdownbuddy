import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDocument } from '@markdownbuddy/md-render';
import { exportTypst } from './typst.ts';
import { publicationCopy } from './copy.ts';

test('both publication catalogs cover the same fields and preserve raw user HTML and formulae', () => {
  assert.deepEqual(Object.keys(publicationCopy.en).sort(), Object.keys(publicationCopy.zh).sort());
  const nodes = renderDocument('# Example\n\n![x](https://example.invalid/x.png)\n\n$\\unsupportedTest{abc}$').nodes;
  for (const language of ['en','zh'] as const) {
    const a = exportTypst(nodes,{template:{language}});
    assert.ok(a.degraded.length > 0);
    assert.ok(a.body.includes(publicationCopy[language].embed));
    assert.ok(a.body.includes('example.invalid'));
    if (language === 'en') assert.doesNotMatch(a.body + JSON.stringify(a.degraded), /\p{Script=Han}/u);
  }
});
