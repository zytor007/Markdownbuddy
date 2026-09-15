/**
 * Worker 协议与降级客户端的测试。
 *
 * 两条红线在这里被钉住：
 * 1. **任何失败都收敛到本地降级**（抛错 / 超时 / 畸形回包 / 错误回包 / 通道挂了）
 *    —— 不许留下永不 resolve 的 Promise，也不许让异常冒到 UI。
 * 2. **回包按 id 认领**。id 对不上就丢弃 —— 否则会把别的块的代码渲染到这一块上，
 *    而外观上完全正常。
 *
 * ## T7b 补上的另外两面，也在这里（同一个协议的三个面）
 *
 * 文件末尾那一段测的是 `installHighlightWorker`（Worker 侧入口）与
 * `createDirectTransport`（主线程就地算）。它们放在这个文件里的理由是
 * **最有价值的一条断言只有把三面拼起来才写得出来**：把客户端送出的请求
 * 真的喂给 Worker 侧入口、再把回包真的喂回客户端的订阅者 —— 三面对
 * `kind` / `id` 的口径必须字面一致，错一个的症状是"高亮永远不发生、也没有报错"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkCoverage, type CodeToken, createHighlightRegistry, plainTokens } from './highlight.ts';
import { PLAIN_TEXT } from './language.ts';
import {
  createDirectTransport,
  createHighlightClient,
  installHighlightWorker,
  type HighlightRequest,
  type HighlightResponse,
  type HighlightTransport,
  type HighlightWorkerScope,
  respondToHighlight,
} from './worker-protocol.ts';

function keywordTokenizer(source: string): readonly CodeToken[] {
  return source.split(/(const)/).filter((part) => part !== '').map((part) => ({
    text: part,
    scope: part === 'const' ? 'keyword' : null,
  }));
}

const registry = createHighlightRegistry([['rust', keywordTokenizer]]);

/** 一个可手动投递回包的替身传输。 */
interface FakeTransport extends HighlightTransport {
  readonly posted: HighlightRequest[];
  reply(response: HighlightResponse): void;
  replyRaw(value: unknown): void;
  readonly unsubscribed: boolean;
  handlerCount(): number;
}

function makeTransport(options: { postThrows?: boolean } = {}): FakeTransport {
  const posted: HighlightRequest[] = [];
  let handlers: ((response: HighlightResponse) => void)[] = [];
  let unsubscribed = false;

  return {
    posted,
    post(request) {
      if (options.postThrows === true) {
        throw new Error('Worker 已经被 kill');
      }
      posted.push(request);
    },
    subscribe(handler) {
      handlers.push(handler);
      return () => {
        unsubscribed = true;
        handlers = [];
      };
    },
    reply(response) {
      for (const handler of [...handlers]) {
        handler(response);
      }
    },
    replyRaw(value) {
      for (const handler of [...handlers]) {
        (handler as (raw: unknown) => void)(value);
      }
    },
    get unsubscribed() {
      return unsubscribed;
    },
    handlerCount() {
      return handlers.length;
    },
  };
}

// ---------------------------------------------------------------------------
// Worker 侧：respondToHighlight 永不抛
// ---------------------------------------------------------------------------

test('正常请求回一个带上原 id 的成功包', () => {
  const response = respondToHighlight({ kind: 'highlight', id: 7, language: 'rust', source: 'const a = 1;' }, registry);

  assert.equal(response.kind, 'highlight:ok');
  assert.equal(response.id, 7);
  assert.equal(response.kind === 'highlight:ok' ? response.result.degraded : null, false);
});

test('未知语言在 Worker 侧也是成功的纯文本结果（不是错误）', () => {
  const response = respondToHighlight({ kind: 'highlight', id: 1, language: 'brainfuck', source: 'x' }, registry);

  assert.equal(response.kind, 'highlight:ok');
  if (response.kind === 'highlight:ok') {
    assert.equal(response.result.degraded, true);
    assert.equal(response.result.language, 'brainfuck');
  }
});

test('畸形请求回一个 id 为 -1 的错误包，而不是抛出去', () => {
  // Worker 里抛出的异常只能靠 onerror 捞，而那条路拿不到 id ——
  // 于是主线程无从知道"是哪一块"失败，只能整体降级。所以要变成带 id 的回包。
  const badInputs: readonly unknown[] = [null, undefined, 'nope', 42, {}, { kind: '别的' }];

  for (const bad of badInputs) {
    let response: HighlightResponse | undefined;
    assert.doesNotThrow(() => {
      response = respondToHighlight(bad as HighlightRequest, registry);
    }, `${JSON.stringify(bad)} 不该抛`);
    assert.equal(response?.kind, 'highlight:error', `${JSON.stringify(bad)} 应当回错误包`);
    assert.equal(response?.id, -1);
  }
});

test('注册表自己抛错时也变成错误包（带上原 id）', () => {
  const broken = {
    highlight() {
      throw new Error('registry 内部炸了');
    },
  } as unknown as Parameters<typeof respondToHighlight>[1];

  const response = respondToHighlight({ kind: 'highlight', id: 5, language: 'rust', source: 'x' }, broken);

  assert.equal(response.kind, 'highlight:error');
  assert.equal(response.id, 5);
  assert.match(response.kind === 'highlight:error' ? response.message : '', /registry 内部炸了/);
});

test('注册表抛错且请求又取不到 id 时，错误包回 id = -1', () => {
  // 这条用例是突变验证补出来的：`readId` 的兜底分支（读不到 id 就给 -1）
  // 只在这条路径上才走得到 ——
  //   * 形状完全不对的请求在形状守卫处就返回了，压根到不了 readId；
  //   * 带正常 id 的请求走到 readId 也能读到 id。
  // 于是"kind 合法但缺 id" + "注册表抛错" 是它唯一的入口。
  // 少了这条，把 readId 的 `-1` 改成 `0` 不会有任何断言变红。
  const broken = {
    highlight() {
      throw new Error('炸了');
    },
  } as unknown as Parameters<typeof respondToHighlight>[1];

  const response = respondToHighlight(
    { kind: 'highlight', language: 'rust', source: 'x' } as HighlightRequest,
    broken,
  );

  assert.equal(response.kind, 'highlight:error');
  assert.equal(response.id, -1, '取不到 id 时必须回 -1，而不是 0 或 undefined');

  // 也不能是 NaN / undefined 这类"看起来像数字"的值。
  if (response.kind === 'highlight:error') {
    assert.ok(Number.isInteger(response.id));
  }
});

// ---------------------------------------------------------------------------
// 客户端：正常路径
// ---------------------------------------------------------------------------

test('正常路径：请求带自增 id，回包按 id 认领', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const pending = client.highlight('rust', 'const a = 1;');
  assert.equal(transport.posted.length, 1);
  assert.equal(transport.posted[0]?.id, 1);
  assert.equal(transport.posted[0]?.kind, 'highlight');

  transport.reply({ kind: 'highlight:ok', id: 1, result: registry.highlight('const a = 1;', 'rust') });
  const result = await pending;

  assert.equal(result.degraded, false);
  assert.equal(result.language, 'rust');
  assert.equal(
    result.tokens.map((token) => token.text).join(''),
    'const a = 1;',
    '正常路径也必须逐字符还原源码',
  );
  assert.equal(client.pending(), 0);
});

test('请求 id 逐个递增，不重复', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const first = client.highlight('rust', 'a');
  const second = client.highlight('rust', 'b');

  assert.equal(transport.posted[0]?.id, 1);
  assert.equal(transport.posted[1]?.id, 2);
  assert.equal(client.pending(), 2);

  transport.reply({ kind: 'highlight:ok', id: 2, result: registry.highlight('b', 'rust') });
  transport.reply({ kind: 'highlight:ok', id: 1, result: registry.highlight('a', 'rust') });

  assert.equal((await second).tokens.map((token) => token.text).join(''), 'b');
  assert.equal((await first).tokens.map((token) => token.text).join(''), 'a');
});

// ---------------------------------------------------------------------------
// 客户端：id 不匹配必须丢弃（核心）
// ---------------------------------------------------------------------------

test('id 不匹配的回包被丢弃，不许拿去 resolve 别的请求', async () => {
  // 若这里"将就着 resolve 最早那条"，块 B 的代码就会被渲染到块 A 的位置 ——
  // 外观上完全正常，只有肉眼比对才能发现。
  const transport = makeTransport();
  const client = createHighlightClient(transport, { timeoutMs: 50 });

  const pending = client.highlight('rust', 'const a = 1;');
  transport.reply({ kind: 'highlight:ok', id: 999, result: registry.highlight('别的内容', 'rust') });

  assert.equal(client.pending(), 1, 'id 对不上时请求必须仍然挂起');

  transport.reply({ kind: 'highlight:ok', id: 1, result: registry.highlight('const a = 1;', 'rust') });
  const result = await pending;

  assert.equal(result.tokens.map((token) => token.text).join(''), 'const a = 1;');
});

test('没有 id / id 不是数字的回包被忽略', () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport, { timeoutMs: 50 });

  void client.highlight('rust', 'a');
  transport.replyRaw(null);
  transport.replyRaw('nope');
  transport.replyRaw({ kind: 'highlight:ok', id: '1' });
  transport.replyRaw({ kind: 'highlight:ok' });

  assert.equal(client.pending(), 1);
});

// ---------------------------------------------------------------------------
// 客户端：所有失败都降级
// ---------------------------------------------------------------------------

test('超时降级为纯文本', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport, { timeoutMs: 5 });

  const result = await client.highlight('rust', 'const a = 1;');

  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'timeout');
  assert.deepEqual(result.tokens, plainTokens('const a = 1;'));
  assert.equal(client.pending(), 0, '超时后不许留下挂起请求');
});

test('post 抛错（Worker 被 kill）立刻降级', async () => {
  const transport = makeTransport({ postThrows: true });
  const client = createHighlightClient(transport);

  const result = await client.highlight('rust', 'const a = 1;');

  assert.equal(result.degraded, true);
  assert.match(String(result.degradedReason), /transport-threw/);
  assert.match(String(result.degradedReason), /Worker 已经被 kill/);
  assert.equal(client.pending(), 0);
});

test('错误回包降级，且理由里带着 Worker 给的消息', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const pending = client.highlight('rust', 'a');
  transport.reply({ kind: 'highlight:error', id: 1, message: '词法器炸了' });
  const result = await pending;

  assert.equal(result.degraded, true);
  assert.match(String(result.degradedReason), /worker-error/);
  assert.match(String(result.degradedReason), /词法器炸了/);
  assert.deepEqual(result.tokens, plainTokens('a'));
});

test('畸形回包降级（不许把 undefined.tokens 交给渲染层）', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const malformed: readonly unknown[] = [
    { kind: 'highlight:ok', id: 1 },
    { kind: 'highlight:ok', id: 1, result: null },
    { kind: 'highlight:ok', id: 1, result: {} },
    { kind: 'highlight:ok', id: 1, result: { language: 'rust', tokens: 'nope' } },
    { kind: 'highlight:ok', id: 1, result: { tokens: [] } },
  ];

  for (const response of malformed) {
    const pending = client.highlight('rust', 'a');
    const id = transport.posted.at(-1)?.id ?? 0;
    transport.replyRaw({ ...(response as object), id });
    const result = await pending;

    assert.equal(result.degraded, true, `${JSON.stringify(response)} 应当降级`);
    assert.deepEqual(result.tokens, plainTokens('a'));
  }
});

test('无法识别的回包 kind 也降级', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const pending = client.highlight('rust', 'a');
  transport.replyRaw({ kind: '完全没见过', id: 1 });
  const result = await pending;

  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'unknown-response');
});

test('迟到的回包（该请求已被超时收尾）不会产生第二次收尾', async () => {
  // 真实场景：Worker 卡了一下，超时先降级了，回包之后才到。
  // 这条路径也是"按 id 认领"要**双重**把关的理由：认领处按 id 查一次，
  // 收尾处（settle）再按 id 查一次。任何一处只按"最早那条"处理，
  // 迟到回包就会把别的请求给 resolve 掉。
  const transport = makeTransport();
  const client = createHighlightClient(transport, { timeoutMs: 5 });

  const result = await client.highlight('rust', 'a');
  assert.equal(result.degradedReason, 'timeout');

  assert.doesNotThrow(() => {
    transport.reply({ kind: 'highlight:ok', id: 1, result: registry.highlight('a', 'rust') });
  });
  assert.equal(client.pending(), 0, '迟到回包不该让已收尾的请求重新出现在挂起表里');
});

// ---------------------------------------------------------------------------
// dispose
// ---------------------------------------------------------------------------

test('dispose 把挂起请求就地降级（不许留下永不 resolve 的 Promise）', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const first = client.highlight('rust', 'a');
  const second = client.highlight('rust', 'b');
  assert.equal(client.pending(), 2);

  client.dispose();

  assert.equal(client.pending(), 0);
  assert.equal((await first).degradedReason, 'client-disposed');
  assert.equal((await second).degradedReason, 'client-disposed');
  assert.deepEqual((await first).tokens, plainTokens('a'));
});

test('dispose 会退订，且之后的回包不再被处理', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  void client.highlight('rust', 'a');
  client.dispose();

  assert.equal(transport.unsubscribed, true);
  assert.equal(transport.handlerCount(), 0);
  assert.doesNotThrow(() => transport.reply({ kind: 'highlight:error', id: 1, message: '迟到' }));
});

test('dispose 之后再用：降级而不是抛错（也不是永远挂着）', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);
  client.dispose();

  const result = await client.highlight('rust', 'a');

  assert.equal(result.degradedReason, 'client-disposed');
  assert.deepEqual(result.tokens, plainTokens('a'));
});

test('重复 dispose 是安全的（虚拟化会反复拆）', () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  client.dispose();
  assert.doesNotThrow(() => client.dispose());
});

// ---------------------------------------------------------------------------
// 定时器只接管自己那一只
// ---------------------------------------------------------------------------

test('回包到达时清掉自己的超时定时器（漏清就是一条泄漏）', async () => {
  const scheduled: unknown[] = [];
  const cancelled: unknown[] = [];
  const transport = makeTransport();
  const client = createHighlightClient(transport, {
    setTimeoutFn: ((handler: () => void, ms: number) => {
      const handle = { handler, ms };
      scheduled.push(handle);
      return handle;
    }) as unknown as typeof setTimeout,
    clearTimeoutFn: ((handle: unknown) => {
      cancelled.push(handle);
    }) as unknown as typeof clearTimeout,
  });

  const pending = client.highlight('rust', 'a');
  assert.equal(scheduled.length, 1, '应当只排了自己那一个定时器');

  transport.reply({ kind: 'highlight:ok', id: 1, result: registry.highlight('a', 'rust') });
  await pending;

  assert.equal(cancelled.length, 1, '回包后必须清掉定时器');
  assert.equal(cancelled[0], scheduled[0]);
});

test('dispose 也会清掉挂起请求的定时器', () => {
  const scheduled: unknown[] = [];
  const cancelled: unknown[] = [];
  const transport = makeTransport();
  const client = createHighlightClient(transport, {
    setTimeoutFn: ((handler: () => void, ms: number) => {
      const handle = { handler, ms };
      scheduled.push(handle);
      return handle;
    }) as unknown as typeof setTimeout,
    clearTimeoutFn: ((handle: unknown) => {
      cancelled.push(handle);
    }) as unknown as typeof clearTimeout,
  });

  void client.highlight('rust', 'a');
  client.dispose();

  assert.equal(cancelled.length, 1);
});

// ---------------------------------------------------------------------------
// 纯文本语言走完整链路也正常
// ---------------------------------------------------------------------------

test('显式纯文本的语言也能走完整链路（回包是降级的纯文本）', async () => {
  const transport = makeTransport();
  const client = createHighlightClient(transport);

  const pending = client.highlight(PLAIN_TEXT, 'const a = 1;');
  const request = transport.posted[0];
  assert.ok(request !== undefined);

  // 完整链路：Worker 侧处理 → 客户端按 id 认领。
  const response = respondToHighlight(request, registry);
  assert.equal(response.kind, 'highlight:ok');
  transport.reply(response);
  const result = await pending;

  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'plain-text');
  assert.equal(result.language, PLAIN_TEXT);
});

// ---------------------------------------------------------------------------
// Worker 侧入口：来一条消息 → 算 → 回一条
// ---------------------------------------------------------------------------

interface FakeScope extends HighlightWorkerScope {
  /** 装进来的监听器（`addEventListener('message', …)` 的那一个）。 */
  readonly handlers: ((event: { readonly data: unknown }) => void)[];
  /** `postMessage` 出去的回包，按序。 */
  readonly posted: HighlightResponse[];
  /** 从"另一侧"投一条消息进来。 */
  emit(data: unknown): void;
}

function makeScope(): FakeScope {
  const handlers: ((event: { readonly data: unknown }) => void)[] = [];
  const posted: HighlightResponse[] = [];

  return {
    handlers,
    posted,
    postMessage(message) {
      posted.push(message);
    },
    addEventListener(_type: 'message', handler: (event: { readonly data: unknown }) => void) {
      handlers.push(handler);
    },
    emit(data) {
      // 快照再遍历：真 Worker 的派发也是"这一轮装了几个就发几个"。
      for (const handler of [...handlers]) {
        handler({ data });
      }
    },
  };
}

test('Worker 侧入口把一条合法请求算成回包 —— kind 与 id 原样带回', () => {
  const scope = makeScope();
  installHighlightWorker(scope, registry);

  assert.equal(scope.handlers.length, 1, '前置自检：入口应当只装一个监听器');
  assert.equal(scope.posted.length, 0, '前置自检：装载本身不该发出任何消息');

  scope.emit({ kind: 'highlight', id: 7, language: 'rust', source: 'const a = 1;' });

  assert.equal(scope.posted.length, 1, '来一条就该回一条');
  const response = scope.posted[0];
  assert.ok(response !== undefined);
  // 两个 `kind` 字面量是**跨进程边界**的契约：一侧写错，另一侧只会安静地丢弃。
  assert.equal(response.kind, 'highlight:ok');
  assert.equal(response.id, 7);
  assert.equal(response.result.degraded, false);
  assert.deepEqual(
    response.result.tokens.map((token) => token.text).join(''),
    'const a = 1;',
  );
});

test('形状不对的消息也回一条（不许把异常抛出监听器）', () => {
  const scope = makeScope();
  installHighlightWorker(scope, registry);

  // 跨边界过来的东西在类型系统里不受约束：`postMessage` 传什么都有可能。
  // 这里抛出去的话，Worker 的 `onmessage` 会把异常变成 Worker 级错误，
  // 主线程于是只能整只降级 —— 而"是哪一块坏了"这条信息就丢了。
  assert.doesNotThrow(() => {
    scope.emit(null);
    scope.emit('这不是请求');
    scope.emit({ kind: '不是这个 kind', id: 9 });
  });

  assert.equal(scope.posted.length, 3, '三条都得有回包（否则主线程会一直等）');
  for (const response of scope.posted) {
    assert.equal(response.kind, 'highlight:error');
    // 连 id 都取不到时用 -1：主线程靠它至少能把这条请求收尾。
    assert.equal(response.id, -1);
  }
});

// ---------------------------------------------------------------------------
// 主线程就地算的那条传输
// ---------------------------------------------------------------------------

test('主线程传输是**同步**交付的 —— post 返回时订阅者已经被调过', () => {
  const transport = createDirectTransport(registry);
  const seen: HighlightResponse[] = [];
  transport.subscribe((response) => {
    seen.push(response);
  });

  // 刻意**不** await、也不给 Promise 的机会：改成 `queueMicrotask` 之后
  // 下面这句立刻会变成 0，而在别处所有用例照旧全绿（只有 `dispose` 与它抢跑时
  // 才会露出来）。这条断言就是那种改动唯一的哨兵。
  transport.post({ kind: 'highlight', id: 1, language: 'rust', source: 'const a = 1;' });

  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.kind, 'highlight:ok');
  assert.equal(seen[0]?.id, 1);
});

test('主线程传输也会降级（未知语言不抛、不 reject），退订之后不再收', () => {
  const transport = createDirectTransport(registry);
  const seen: HighlightResponse[] = [];
  const unsubscribe = transport.subscribe((response) => {
    seen.push(response);
  });

  transport.post({ kind: 'highlight', id: 2, language: '没听说过的语言', source: 'x' });
  const first = seen[0];
  assert.ok(first !== undefined && first.kind === 'highlight:ok');
  assert.equal(first.result.degraded, true);
  assert.equal(first.result.degradedReason, 'no-tokenizer');
  // 语言标签**原样保留**：降级改的是 token，不是用户写的那个名字。
  assert.equal(first.result.language, '没听说过的语言');

  unsubscribe();
  transport.post({ kind: 'highlight', id: 3, language: 'rust', source: 'const' });
  assert.equal(seen.length, 1, '退订之后不该再收到');
});

test('主线程传输派发用**快照**：回调里摘掉别人，也摘不掉这一轮', () => {
  const transport = createDirectTransport(registry);
  const seen: string[] = [];
  let offSecond: (() => void) | null = null;

  transport.subscribe(() => {
    seen.push('first');
    offSecond?.();
  });
  offSecond = transport.subscribe(() => {
    seen.push('second');
  });

  transport.post({ kind: 'highlight', id: 4, language: 'rust', source: 'const' });
  assert.deepEqual(seen, ['first', 'second'], '这一轮装了两个就发两个');

  transport.post({ kind: 'highlight', id: 5, language: 'rust', source: 'const' });
  assert.deepEqual(seen, ['first', 'second', 'first'], '下一轮才生效');
});

// ---------------------------------------------------------------------------
// 三面拼起来：客户端 ↔ 传输 ↔ Worker 侧入口
// ---------------------------------------------------------------------------

test('三面拼接：客户端送出的请求喂进 Worker 侧入口，回包喂回来能按 id 认领', async () => {
  const scope = makeScope();
  installHighlightWorker(scope, registry);

  // 主线程 → Worker：走作用域的 `message` 事件。Worker → 主线程：走 `postMessage`。
  let deliver: ((response: HighlightResponse) => void) | null = null;
  const client = createHighlightClient({
    post(request) {
      scope.emit(request);
    },
    subscribe(handler) {
      deliver = handler;
      return () => {
        deliver = null;
      };
    },
  });

  const pending = client.highlight('rust', 'const a = 1;');

  const response = scope.posted[0];
  assert.ok(response !== undefined, '前置自检：Worker 侧必须真的回了一条');
  assert.ok(deliver !== null, '前置自检：客户端必须先订阅再发请求');
  (deliver as (value: HighlightResponse) => void)(response);

  const result = await pending;
  assert.equal(result.degraded, false, '正常路径不该降级');
  assert.equal(result.language, 'rust');
  // 内容一个字符都不能少 —— 这条同时把回包里的 token 形状也钉住了。
  assert.deepEqual(
    checkCoverage('const a = 1;', result.tokens),
    { ok: true, joined: 'const a = 1;', reason: null },
  );
  assert.equal(client.pending(), 0, '认领之后待决表必须清空');
});
