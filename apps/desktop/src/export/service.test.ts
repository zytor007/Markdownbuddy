import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pdfTerminalOutcome } from './pdf-state.ts';
import { yieldToUi } from './yield.ts';

const status = (overrides: Partial<Parameters<typeof pdfTerminalOutcome>[0]> = {}) => ({
  done: false,
  phase: 'compiling' as const,
  outputPath: null,
  bytesWritten: null,
  ...overrides,
});

test('PDF 终态未完成时继续轮询', () => {
  assert.equal(pdfTerminalOutcome(status(), false), 'pending');
});

test('PDF 后端已完成时，即使前端已发取消请求也报告成功', () => {
  assert.equal(
    pdfTerminalOutcome(
      status({ done: true, phase: 'complete', outputPath: '/tmp/report.pdf', bytesWritten: 123 }),
      true,
    ),
    'complete',
  );
});

test('PDF 只有后端明确进入 cancelled 才报告取消', () => {
  assert.equal(pdfTerminalOutcome(status({ done: true, phase: 'cancelled' }), true), 'cancelled');
});

test('PDF 失败或不完整的 complete 状态不被误报为成功', () => {
  assert.equal(pdfTerminalOutcome(status({ done: true, phase: 'failed' }), false), 'failed');
  assert.equal(pdfTerminalOutcome(status({ done: true, phase: 'complete' }), false), 'failed');
});

test('导出等待在 WebView 不派发 requestAnimationFrame 时仍会让出控制权', async () => {
  await yieldToUi(() => 0);
  assert.ok(true);
});
