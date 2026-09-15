/**
 * 组装层的测试。
 *
 * 核心只有一条：**看门狗必须比客户端超时先醒**。倒过来的症状是"界面照常、那几块代码
 * 永远保持纯文本"（结果被收尾后的客户端丢弃），而且只在 Worker 真的卡住时出现 ——
 * 所以它必须有一条断言，而不是一句注释。
 *
 * 时间全部手推；Worker 与主线程两条通道都是替身；**两只定时器共用同一个注入点**，
 * 这正是"谁先醒"能被断言出来的前提（`compose.ts` 里为此把同一组 `setTimeoutFn` /
 * `clearTimeoutFn` 传给池与客户端）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { HighlightResult } from '../code/highlight.ts';
import type {
  HighlightRequest,
  HighlightResponse,
  HighlightTransport,
} from '../code/worker-protocol.ts';
import {
  CLIENT_TIMEOUT_MARGIN_MS,
  createPooledHighlight,
  resolveClientTimeoutMs,
} from './compose.ts';
import { POOL_WATCHDOG_MS, type PoolOptions, type PoolWorker } from './pool.ts';

// ---------------------------------------------------------------------------
// 替身（比 pool.test.ts 里那一套更小：这里只用得到"收下请求、回不回包"）
// ---------------------------------------------------------------------------

function okResult(source: string): HighlightResult {
  return {
    language: 'rust',
    degraded: false,
    degradedReason: null,
    tokens: [{ text: source, scope: 'keyword' }],
  };
}

interface FakeWorker extends PoolWorker {
  readonly posted: HighlightRequest[];
  readonly terminations: number;
  replyOk(id: number): void;
}

interface FakeFallback extends HighlightTransport {
  readonly posted: HighlightRequest[];
  replyOk(id: number): void;
}

interface ManualClock {
  now(): number;
  set(value: number): void;
}

function makeScheduler(clock: ManualClock) {
  let nextId = 1;
  const scheduled = new Map<number, { at: number; run: () => void }>();

  const setTimeoutFn = ((run: () => void, ms: number) => {
    const id = nextId;
    nextId += 1;
    scheduled.set(id, { at: clock.now() + ms, run });
    return id;
  }) as unknown as typeof setTimeout;

  const clearTimeoutFn = ((handle: unknown) => {
    scheduled.delete(handle as number);
  }) as unknown as typeof clearTimeout;

  return {
    setTimeoutFn,
    clearTimeoutFn,
    pending: () => scheduled.size,
    /** 推进时钟，按到点顺序触发（时钟跟随到触发点，熔断器那边才算得对）。 */
    advance(ms: number) {
      const target = clock.now() + ms;
      for (;;) {
        let pickId: number | null = null;
        let pickAt = Number.POSITIVE_INFINITY;
        for (const [id, entry] of scheduled) {
          if (entry.at <= target && entry.at < pickAt) {
            pickId = id;
            pickAt = entry.at;
          }
        }
        if (pickId === null) {
          break;
        }
        const entry = scheduled.get(pickId);
        scheduled.delete(pickId);
        if (entry === undefined) {
          break;
        }
        clock.set(entry.at);
        entry.run();
      }
      clock.set(target);
    },
  };
}

interface Setup {
  readonly highlight: ReturnType<typeof createPooledHighlight>;
  readonly workers: FakeWorker[];
  readonly fallback: FakeFallback;
  /** 注入的时钟上还剩几只定时器没醒。**"谁先醒"全靠它断言。** */
  timers(): number;
  advance(ms: number): void;
}

function setupPooled(config: {
  size?: number;
  watchdogMs?: number;
  spawn?: 'ok' | 'null';
}): Setup {
  let time = 0;
  const clock: ManualClock = {
    now: () => time,
    set: (value) => {
      time = value;
    },
  };
  const scheduler = makeScheduler(clock);

  const workers: FakeWorker[] = [];
  const fallbackPosted: HighlightRequest[] = [];
  let fallbackHandlers: ((response: HighlightResponse) => void)[] = [];

  const fallback: FakeFallback = {
    posted: fallbackPosted,
    post(request) {
      fallbackPosted.push(request);
    },
    subscribe(handler) {
      fallbackHandlers.push(handler);
      return () => {
        const index = fallbackHandlers.indexOf(handler);
        if (index >= 0) {
          fallbackHandlers.splice(index, 1);
        }
      };
    },
    replyOk(id) {
      const source = fallbackPosted.find((request) => request.id === id)?.source ?? '';
      for (const handler of [...fallbackHandlers]) {
        handler({ kind: 'highlight:ok', id, result: okResult(source) });
      }
    },
  };

  const options: PoolOptions = {
    spawn: () => {
      if (config.spawn === 'null') {
        return null;
      }
      const posted: HighlightRequest[] = [];
      const handlers: ((response: HighlightResponse) => void)[] = [];
      let terminations = 0;
      const worker: FakeWorker = {
        posted,
        get terminations() {
          return terminations;
        },
        post(request) {
          posted.push(request);
        },
        subscribe(handler) {
          handlers.push(handler);
          return () => {
            const index = handlers.indexOf(handler);
            if (index >= 0) {
              handlers.splice(index, 1);
            }
          };
        },
        terminate() {
          terminations += 1;
        },
        onError() {
          return () => {};
        },
        replyOk(id) {
          const source = posted.find((request) => request.id === id)?.source ?? '';
          for (const handler of [...handlers]) {
            handler({ kind: 'highlight:ok', id, result: okResult(source) });
          }
        },
      };
      workers.push(worker);
      return worker;
    },
    fallback,
    nowFn: clock.now,
    setTimeoutFn: scheduler.setTimeoutFn,
    clearTimeoutFn: scheduler.clearTimeoutFn,
    ...(config.size === undefined ? {} : { size: config.size }),
    ...(config.watchdogMs === undefined ? {} : { watchdogMs: config.watchdogMs }),
  };

  return {
    highlight: createPooledHighlight(options),
    workers,
    fallback,
    timers: () => scheduler.pending(),
    advance: (ms) => {
      scheduler.advance(ms);
    },
  };
}

// ---------------------------------------------------------------------------
// 顺序：这是这个文件存在的理由
// ---------------------------------------------------------------------------

test('客户端超时恒大于看门狗（常量值写死一次）', () => {
  assert.equal(POOL_WATCHDOG_MS, 5000);
  assert.equal(CLIENT_TIMEOUT_MARGIN_MS, 1000);
  assert.equal(resolveClientTimeoutMs(), 6000, '默认：5000 + 1000');
  assert.equal(resolveClientTimeoutMs(1000), 2000);

  // 非法值走的是与池**同一个**守卫 —— 两边不许算出不同的顺序。
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    assert.equal(
      resolveClientTimeoutMs(bad),
      6000,
      `watchdogMs=${String(bad)} 应当按默认 5000 算，而不是按它自己`,
    );
  }
});

test('看门狗先醒：Worker 卡住时主线程补回来的**真结果**还能用上', async () => {
  // 这一条就是"顺序反了会怎样"的断言。反过来的话客户端会先在 t=6000 收尾成纯文本，
  // 主线程的真结果在 t=5000 之后才回来 —— 但那时 id 已被划掉，回包被**丢弃**。
  const setup = setupPooled({ size: 1 });

  const pending = setup.highlight.client.highlight('rust', 'const a = 1;');
  const worker = setup.workers[0];
  assert.ok(worker !== undefined);
  assert.equal(worker.posted.length, 1, '前置：请求派给了 Worker');
  assert.equal(setup.highlight.clientTimeoutMs, 6000);
  assert.ok(setup.highlight.clientTimeoutMs > POOL_WATCHDOG_MS);
  assert.equal(
    setup.timers(),
    2,
    '一条请求排**两**只定时器：池的看门狗 + 客户端的兜底超时，且两只都走注入的时钟 —— ' +
      '否则"谁先醒"在测试里根本不可验（只会让用例悄悄变慢）',
  );

  // Worker 卡住不回包。推进到看门狗，但**不到**客户端超时。
  setup.advance(5000);

  assert.equal(worker.terminations, 1, '看门狗到点必须杀 Worker');
  assert.equal(setup.timers(), 1, '客户端的兜底超时不该在 5000 就醒（顺序反了这里会是 0）');
  assert.deepEqual(
    setup.fallback.posted.map((request) => request.id),
    [1],
    '转主线程',
  );

  setup.fallback.replyOk(1);

  const result = await pending;
  assert.equal(result.degraded, false, '主线程补回来的真结果必须用上（顺序反了这里会是纯文本）');
  assert.equal(result.degradedReason, null);
  assert.equal(
    result.tokens.map((token) => token.text).join(''),
    'const a = 1;',
    '内容逐字符不丢',
  );
});

test('客户端超时是兜底：主线程也卡住时才会走到它，且它比看门狗晚', async () => {
  const setup = setupPooled({ size: 1 });

  const pending = setup.highlight.client.highlight('rust', 'const a = 1;');
  assert.equal(setup.timers(), 2, '前置：两只定时器都在注入的时钟上');

  setup.advance(5000); // 看门狗：转主线程
  assert.equal(setup.timers(), 1, '兜底超时还没醒');
  setup.advance(999); // 5999：还没到客户端超时
  assert.equal(setup.highlight.client.pending(), 1, '差 1ms 还不该收尾');

  setup.advance(1); // 6000

  const result = await pending;
  assert.equal(result.degraded, true);
  assert.equal(result.degradedReason, 'timeout', '兜底路径的理由就是 timeout');
});

// ---------------------------------------------------------------------------
// 组装是否正确
// ---------------------------------------------------------------------------

test('正常路径：Worker 回包 → 客户端拿到真结果，池状态可用', async () => {
  const setup = setupPooled({ size: 2 });

  const pending = setup.highlight.client.highlight('rust', 'const a = 1;');
  const worker = setup.workers[0];
  assert.ok(worker !== undefined);
  worker.replyOk(1);

  const result = await pending;
  assert.equal(result.degraded, false);
  assert.equal(result.tokens.map((token) => token.text).join(''), 'const a = 1;');
  assert.equal(setup.highlight.status().size, 2);
  assert.equal(setup.highlight.status().live, 2);
  assert.equal(setup.highlight.status().inflight, 0, '回包之后池里不该还挂着请求');
  assert.equal(setup.highlight.status().degraded, false);
});

test('造不出 Worker（spawn 返回 null）时客户端照常工作，只是全部走主线程', async () => {
  const setup = setupPooled({ size: 2, spawn: 'null' });

  const pending = setup.highlight.client.highlight('rust', 'const a = 1;');

  assert.deepEqual(setup.fallback.posted.map((request) => request.id), [1]);
  assert.equal(setup.highlight.status().degraded, true);

  setup.fallback.replyOk(1);

  const result = await pending;
  assert.equal(result.degraded, false, '降级的只是"谁来算"，结果本身还是真的');
  assert.equal(result.tokens.map((token) => token.text).join(''), 'const a = 1;');
});

test('dispose：在途请求有着落、池被拆干净、重复调用安全', async () => {
  const setup = setupPooled({ size: 2 });

  const pending = setup.highlight.client.highlight('rust', 'const a = 1;');
  assert.equal(setup.highlight.status().inflight, 1);

  setup.highlight.dispose();

  for (const worker of setup.workers) {
    assert.equal(worker.terminations, 1, '每只 Worker 都要被 terminate');
  }
  assert.equal(setup.highlight.status().live, 0);
  assert.equal(setup.highlight.status().inflight, 0);
  assert.equal(setup.highlight.client.pending(), 0);

  assert.doesNotThrow(() => {
    setup.highlight.dispose();
  }, '重复 dispose 必须安全');

  const result = await pending;
  assert.equal(result.degraded, true, '拆掉时在途那一条必须就地收尾，不能永远挂着');
  assert.match(
    String(result.degradedReason),
    /pool-disposed/,
    '先池后客户端 ⇒ 降级原因说的是"池被拆了"，不是笼统的 client-disposed',
  );

  // 拆掉之后客户端自己也不许再发 —— 否则请求会跑到一个已经拆掉的池子上（那条错误包
  // 连订阅者都没有，Promise 永远不 resolve）。**故意不 await** 它：真出这个 bug 时
  // await 会把整套挂死（90s 后被外部杀掉），而"挂起数"这一个断言就够定位了。
  void setup.highlight.client.highlight('rust', 'const b = 2;');
  assert.equal(setup.highlight.client.pending(), 0, 'dispose 之后连挂起都不该有');
  assert.equal(setup.fallback.posted.length, 0, '池子也不该再收到新请求');
});
