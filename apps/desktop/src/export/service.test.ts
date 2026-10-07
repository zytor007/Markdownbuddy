import assert from 'node:assert/strict';
import { test } from 'node:test';

import { yieldToUi } from './yield.ts';

test('导出等待在 WebView 不派发 requestAnimationFrame 时仍会让出控制权', async () => {
  await yieldToUi(() => 0);
  assert.ok(true);
});
