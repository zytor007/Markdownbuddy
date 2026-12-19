import test from 'node:test';
import assert from 'node:assert/strict';
import { pageStarts } from './folios.ts';

test('use the full sheet, keep the last short lead intact and avoid empty trailing pages', () => {
  assert.deepEqual(pageStarts([20, 60, 20, 81, 20, 80], 100), [0, 3, 4]);
  assert.deepEqual(pageStarts([100], 100), [0]);
  assert.deepEqual(pageStarts([1.75, 8.25, 0.5], 10), [0, 2]);
});

test('never truncate content or number unknown fragments', () => {
  for (const items of [[101], [5, NaN], [Infinity], [], [-1]]) assert.equal(pageStarts(items, 100), null);
  assert.equal(pageStarts([1], 0), null);
});
