import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HighlightResponse } from '@markdownbuddy/md-render';

// node --test isolates each file. Load the entry only after creating a worker
// scope so Prism takes the same initialization path as in the desktop WebView.
test('高亮 Worker 在全新作用域只监听应用协议，逐字符返回代码和关键字', async () => {
  const handlers: ((event: MessageEvent) => void)[] = [];
  const posted: HighlightResponse[] = [];
  class WorkerGlobalScope {
    addEventListener(type: string, handler: (event: MessageEvent) => void) {
      if (type === 'message') handlers.push(handler);
    }
    postMessage(response: HighlightResponse) {
      posted.push(response);
    }
  }
  Object.assign(globalThis, { WorkerGlobalScope, self: new WorkerGlobalScope() });
  await import('./highlight.worker.ts');
  assert.equal(handlers.length, 1, '只应安装应用自己的结构化消息监听器');

  const source = 'const a = 1; // 中文\n';
  const data = { kind: 'highlight', id: 11, language: 'js', source };
  for (const handle of handlers) handle(new MessageEvent('message', { data }));
  assert.equal(posted.length, 1);
  const [response] = posted;
  assert.ok(response?.kind === 'highlight:ok');
  assert.equal(response.id, data.id);
  assert.equal(response.result.degraded, false);
  assert.ok(response.result.tokens.some(token => token.scope === 'keyword' && token.text === 'const'));
  assert.equal(response.result.tokens.map(token => token.text).join(''), source);
});
