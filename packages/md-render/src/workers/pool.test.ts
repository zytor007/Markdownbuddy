/**
 * Worker 池的测试。
 *
 * 池这一层存在的全部理由是**"送不出去的时候别把请求丢了"**，所以下面的用例按
 * `pool.ts` 头注那八条静默失效逐条钉：崩溃时在途全部有着落 / 看门狗真杀 Worker /
 * 熔断期间不排队 / 一次崩溃只记一次失败 / dispose 就地收尾 / 主线程回包要转发 /
 * 半开探测必须落在 Worker 上 / 崩了要把池补回来。
 *
 * 时间全部由用例**手推**（`advance`），没有一处真的等；Worker 与主线程两条通道都是
 * 替身，所以这一套跑在裸 Node 里。
 *
 * ⚠️ 时间相关的断言一律**写死毫秒数**（4999 / 1 / 5000），不引用 `POOL_WATCHDOG_MS` ——
 * 引用常量的话，"把常量从 5000 改成 100"这一类错误不会有任何断言变红。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { HighlightResult } from '../code/highlight.ts';
import type {
  HighlightRequest,
  HighlightResponse,
  HighlightTransport,
} from '../code/worker-protocol.ts';
import type { CircuitOptions } from './circuit.ts';
import {
  createWorkerPool,
  MAX_POOL_SIZE,
  POOL_WATCHDOG_MS,
  resolvePoolSize,
  type PoolOptions,
  type PoolWorker,
  type WorkerPool,
} from './pool.ts';

// ---------------------------------------------------------------------------
// 替身与手动时钟
// ---------------------------------------------------------------------------

/** 一条合法、不降级的高亮结果。 */
function okResult(source: string): HighlightResult {
  return {
    language: 'rust',
    degraded: false,
    degradedReason: null,
    tokens: [{ text: source, scope: 'keyword' }],
  };
}

interface FakeWorker extends PoolWorker {
  /** 这只 Worker 收到过的请求（按顺序）。 */
  readonly posted: HighlightRequest[];
  /** `terminate()` 被调了几次。 */
  readonly terminations: number;
  /** 当前挂在**回包**通道上的处理器个数（"重复订阅"的探测器）。 */
  handlerCount(): number;
  /** 当前挂在**错误**通道上的处理器个数。 */
  errorHandlerCount(): number;
  /** 回一条成功的包。 */
  replyOk(id: number): void;
  /** 回一条错误包。 */
  replyError(id: number, message: string): void;
  /** 投递一条任意回包（畸形 / 重复投递用）。 */
  reply(response: HighlightResponse): void;
  /** 模拟 Worker **级**错误（`onerror`）—— 拿不到 id，只能整只死亡。 */
  emitError(message: string): void;
  /** 让下一次 `post` 抛错（模拟通道已经关了）。 */
  failNextPost(message: string): void;
}

function makeFakeWorker(): FakeWorker {
  const posted: HighlightRequest[] = [];
  const responseHandlers: ((response: HighlightResponse) => void)[] = [];
  const errorHandlers: ((message: string) => void)[] = [];
  let terminations = 0;
  let nextPostError: string | null = null;

  const deliver = (response: HighlightResponse): void => {
    for (const handler of [...responseHandlers]) {
      handler(response);
    }
  };

  return {
    posted,
    get terminations() {
      return terminations;
    },
    post(request) {
      if (nextPostError !== null) {
        const message = nextPostError;
        nextPostError = null;
        throw new Error(message);
      }
      posted.push(request);
    },
    subscribe(handler) {
      responseHandlers.push(handler);
      return () => {
        const index = responseHandlers.indexOf(handler);
        if (index >= 0) {
          responseHandlers.splice(index, 1);
        }
      };
    },
    terminate() {
      terminations += 1;
    },
    onError(handler) {
      errorHandlers.push(handler);
      return () => {
        const index = errorHandlers.indexOf(handler);
        if (index >= 0) {
          errorHandlers.splice(index, 1);
        }
      };
    },
    handlerCount: () => responseHandlers.length,
    errorHandlerCount: () => errorHandlers.length,
    reply: deliver,
    replyOk(id) {
      const source = posted.find((request) => request.id === id)?.source ?? '';
      deliver({ kind: 'highlight:ok', id, result: okResult(source) });
    },
    replyError(id, message) {
      deliver({ kind: 'highlight:error', id, message });
    },
    emitError(message) {
      for (const handler of [...errorHandlers]) {
        handler(message);
      }
    },
    failNextPost(message) {
      nextPostError = message;
    },
  };
}

interface FakeFallback extends HighlightTransport {
  readonly posted: HighlightRequest[];
  /** 当前挂在主线程回包通道上的处理器个数（池只许接一次）。 */
  handlerCount(): number;
  reply(response: HighlightResponse): void;
  replyOk(id: number): void;
}

function makeFallback(options: { readonly postThrows?: boolean } = {}): FakeFallback {
  const posted: HighlightRequest[] = [];
  const handlers: ((response: HighlightResponse) => void)[] = [];

  const deliver = (response: HighlightResponse): void => {
    for (const handler of [...handlers]) {
      handler(response);
    }
  };

  return {
    posted,
    post(request) {
      if (options.postThrows === true) {
        throw new Error('主线程通道也关了');
      }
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
    handlerCount: () => handlers.length,
    reply: deliver,
    replyOk(id) {
      deliver({ kind: 'highlight:ok', id, result: okResult('x') });
    },
  };
}

interface ManualClock {
  now(): number;
  set(value: number): void;
}

interface ManualTimers {
  readonly setTimeoutFn: typeof setTimeout;
  readonly clearTimeoutFn: typeof clearTimeout;
  /** 当前还没触发的定时器个数。 */
  pending(): number;
  /** 已经被清掉的句柄（按顺序）。 */
  readonly cancelled: readonly number[];
  /** 排进来过的等待时长（按顺序）—— 用来钉"看门狗是多少毫秒"。 */
  readonly waits: readonly number[];
  /** 推进时钟 `ms`，途中按到点顺序触发定时器（同一时刻按排入顺序）。 */
  advance(ms: number): void;
}

function makeTimers(clock: ManualClock): ManualTimers {
  let nextId = 1;
  const scheduled = new Map<number, { at: number; run: () => void }>();
  const cancelled: number[] = [];
  const waits: number[] = [];

  const setTimeoutFn = ((run: () => void, ms: number) => {
    const id = nextId;
    nextId += 1;
    waits.push(ms);
    scheduled.set(id, { at: clock.now() + ms, run });
    return id;
  }) as unknown as typeof setTimeout;

  const clearTimeoutFn = ((handle: unknown) => {
    const id = handle as number;
    cancelled.push(id);
    scheduled.delete(id);
  }) as unknown as typeof clearTimeout;

  return {
    setTimeoutFn,
    clearTimeoutFn,
    cancelled,
    waits,
    pending: () => scheduled.size,
    advance(ms) {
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
        // 时钟跟着走到触发点：熔断器那边的 `fail(now())` 才会记到正确的时刻。
        clock.set(entry.at);
        entry.run();
      }
      clock.set(target);
    },
  };
}

interface HarnessConfig {
  readonly size?: number;
  readonly hardwareConcurrency?: number;
  readonly watchdogMs?: number;
  readonly circuit?: CircuitOptions;
  readonly spawn?: 'ok' | 'null' | 'throw';
  readonly fallbackPostThrows?: boolean;
}

interface Harness {
  readonly pool: WorkerPool;
  /** 池造出来过的 Worker（被杀掉的仍然留在数组里，按造出顺序）。 */
  readonly workers: FakeWorker[];
  readonly fallback: FakeFallback;
  /** 池发给订阅者的全部回包。 */
  readonly received: HighlightResponse[];
  readonly clock: ManualClock;
  readonly timers: ManualTimers;
  spawnCalls(): number;
  advance(ms: number): void;
  /** 第 `index` 只造出来的 Worker。 */
  workerAt(index: number): FakeWorker;
  /** 收过 `id` 这条请求的那只 Worker。 */
  workerFor(id: number): FakeWorker;
  /** 发一条请求（`id` 就是第一个参数，source 由它拼出来）。 */
  post(id: number): void;
}

function makeHarness(config: HarnessConfig = {}): Harness {
  let time = 0;
  const clock: ManualClock = {
    now: () => time,
    set: (value) => {
      time = value;
    },
  };
  const timers = makeTimers(clock);

  const workers: FakeWorker[] = [];
  const fallback = makeFallback(config.fallbackPostThrows === true ? { postThrows: true } : {});
  const received: HighlightResponse[] = [];
  let spawnCalls = 0;

  // `exactOptionalPropertyTypes` 下不能给可选字段塞 `undefined`，所以按需展开。
  const options: PoolOptions = {
    spawn: () => {
      spawnCalls += 1;
      if (config.spawn === 'null') {
        return null;
      }
      if (config.spawn === 'throw') {
        throw new Error('CSP 拦下了 Worker 脚本');
      }
      const worker = makeFakeWorker();
      workers.push(worker);
      return worker;
    },
    fallback,
    nowFn: clock.now,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    ...(config.size === undefined ? {} : { size: config.size }),
    ...(config.watchdogMs === undefined ? {} : { watchdogMs: config.watchdogMs }),
    ...(config.circuit === undefined ? {} : { circuit: config.circuit }),
  };

  const pool = createWorkerPool(options, config.hardwareConcurrency);
  pool.transport.subscribe((response) => {
    received.push(response);
  });

  function workerAt(index: number): FakeWorker {
    const found = workers[index];
    assert.ok(found !== undefined, `第 ${index} 只 Worker 还没造出来`);
    return found;
  }

  return {
    pool,
    workers,
    fallback,
    received,
    clock,
    timers,
    spawnCalls: () => spawnCalls,
    advance: (ms) => {
      timers.advance(ms);
    },
    workerAt,
    workerFor(id) {
      const found = workers.find((worker) => worker.posted.some((request) => request.id === id));
      assert.ok(found !== undefined, `没有 Worker 收到过 id=${id} 的请求`);
      return found;
    },
    post(id) {
      pool.transport.post({ kind: 'highlight', id, language: 'rust', source: `s${id}` });
    },
  };
}

// ---------------------------------------------------------------------------
// 常量与池大小
// ---------------------------------------------------------------------------

test('看门狗与池上限的常量值写死一次（后面所有用例都不再引用它们）', () => {
  assert.equal(POOL_WATCHDOG_MS, 5000, '方案 §4.6：单任务超过 5s 直接杀 Worker');
  assert.equal(MAX_POOL_SIZE, 4, '方案 §4.6：min(4, hardwareConcurrency)');
});

test('resolvePoolSize：拿不到就回落 1，超过 4 就夹到 4', () => {
  assert.equal(resolvePoolSize(), 1, '无参（拿不到 hardwareConcurrency）回落 1');
  assert.equal(resolvePoolSize(undefined), 1);

  for (const value of [0, -1, -8, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(resolvePoolSize(value), 1, `${String(value)} 应当回落 1，而不是夹到别处`);
  }

  assert.equal(resolvePoolSize(1), 1);
  assert.equal(resolvePoolSize(2), 2);
  assert.equal(resolvePoolSize(4), 4);
  assert.equal(resolvePoolSize(5), 4, '5 应当夹到 4');
  assert.equal(resolvePoolSize(128), 4, '核多不等于开得多');
});

test('未给 size 时按 hardwareConcurrency 定池大小', () => {
  assert.equal(makeHarness({ hardwareConcurrency: 8 }).pool.status().size, 4);
  assert.equal(makeHarness({ hardwareConcurrency: 3 }).pool.status().size, 3);
  assert.equal(makeHarness({ hardwareConcurrency: 0 }).pool.status().size, 1, '报 0 的核数不可信');
});

test('非法的 size 回落 resolvePoolSize；`0` 是合法值（整池禁用）', () => {
  for (const size of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const harness = makeHarness({ size, hardwareConcurrency: 4 });
    assert.equal(harness.pool.status().size, 4, `size=${String(size)} 应当回落 resolvePoolSize(4)`);
  }

  assert.equal(makeHarness({ size: 99 }).pool.status().size, 4, '超过上限要夹住');

  const disabled = makeHarness({ size: 0 });
  assert.equal(disabled.pool.status().size, 0);
  assert.equal(disabled.workers.length, 0, '整池禁用 ⇒ 一只都不造');
});

// ---------------------------------------------------------------------------
// 派发与负载均衡
// ---------------------------------------------------------------------------

test('请求分给在途最少的那只 Worker；并列时取下标最小的（否则用例会飘）', () => {
  const harness = makeHarness({ size: 2 });
  assert.equal(harness.workers.length, 2, '前置：池里应当有两只');

  for (const id of [1, 2, 3, 4]) {
    harness.post(id);
  }

  // 1 → w0（并列取小下标）；2 → w1；3 → 并列，取 w0；4 → w1。
  assert.deepEqual(
    harness.workerAt(0).posted.map((request) => request.id),
    [1, 3],
  );
  assert.deepEqual(
    harness.workerAt(1).posted.map((request) => request.id),
    [2, 4],
  );
  assert.equal(harness.pool.status().inflight, 4);
});

test('`size: 0`：全部走主线程，而且**不算降级**（那是配置，不是故障）', () => {
  const harness = makeHarness({ size: 0 });
  assert.equal(harness.fallback.handlerCount(), 1, '池要在构造时接上主线程那条回包通道');

  harness.post(1);

  assert.deepEqual(harness.fallback.posted.map((request) => request.id), [1], '必须立刻走主线程');
  assert.equal(harness.received.length, 0, '还没回包');

  harness.fallback.replyOk(1);

  assert.deepEqual(
    harness.received.map((response) => response.id),
    [1],
    '主线程的回包也要转发给订阅者（否则客户端只能等自己的超时）',
  );
  assert.equal(harness.pool.status().inflight, 0);
  assert.equal(harness.pool.status().degraded, false, '整池禁用是配置选择，不该报成降级');
  assert.equal(harness.pool.status().degradedReason, null);
});

// ---------------------------------------------------------------------------
// 崩溃：在途请求必须**全部**有着落
// ---------------------------------------------------------------------------

test('Worker 崩溃时它在途的请求全部转主线程（漏一条 = 那块代码永远停在源码）', () => {
  const harness = makeHarness({ size: 1 });
  const worker = harness.workerAt(0);

  for (const id of [1, 2, 3]) {
    harness.post(id);
  }
  assert.equal(worker.posted.length, 3, '前置：三条都在同一只 Worker 上');
  assert.equal(harness.pool.status().inflight, 3);
  assert.equal(harness.timers.pending(), 3, '前置：每条一个看门狗');

  worker.emitError('词法器崩了');

  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2, 3],
    '三条都要在别处有着落 —— 只处理最后一条的话，另外两块永远不高亮而且不报错',
  );
  assert.equal(harness.timers.pending(), 0, '转走之后看门狗必须清掉');
  assert.equal(harness.pool.status().inflight, 3, '它们还在等主线程回包');

  for (const id of [1, 2, 3]) {
    harness.fallback.replyOk(id);
  }

  assert.equal(harness.pool.status().inflight, 0);
  assert.deepEqual(
    harness.received.map((response) => response.id),
    [1, 2, 3],
    '每条都要真的收到回包（有去有回，不是"送出去就算了"）',
  );
});

test('崩溃的 Worker 被摘掉（不再接活）并补一只上来', () => {
  const harness = makeHarness({ size: 2 });
  const first = harness.workerAt(0);

  harness.post(1);
  assert.equal(first.posted.length, 1, '前置：第一条落在第一只上');

  first.emitError('崩了');

  assert.equal(first.terminations, 1, '崩溃要 terminate，不能留着继续吃掉后面的任务');
  assert.equal(first.handlerCount(), 0, '崩溃后必须退订回包通道');
  assert.equal(first.errorHandlerCount(), 0, '崩溃后必须退订错误通道');
  assert.equal(harness.workers.length, 3, '崩一只补一只（补的那只在数组末尾）');
  assert.equal(harness.pool.status().live, 2);

  harness.post(2);

  assert.equal(first.posted.length, 1, '死掉的 Worker 不许再收到新活');
  assert.equal(harness.workerFor(2).posted.at(-1)?.id, 2);
});

test('`post` 抛错（通道已关）按**整只死亡**处理：同 Worker 的其他在途一起有着落', () => {
  const harness = makeHarness({ size: 1 });
  const worker = harness.workerAt(0);

  harness.post(1);
  assert.equal(worker.posted.length, 1, '前置：第 1 条已经派出去了');

  worker.failNextPost('通道已关闭');
  harness.post(2);

  assert.equal(worker.terminations, 1);
  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2],
    '第 1 条也要一起交代 —— 只降级抛错的那一条等于丢了一条',
  );
  assert.equal(harness.timers.pending(), 0);
});

test('同一条回包被 Worker 送两次：池原样转发（丢弃是客户端按 id 认领的事）', () => {
  const harness = makeHarness({ size: 1 });
  const worker = harness.workerAt(0);

  harness.post(1);
  worker.replyOk(1);
  worker.replyOk(1);

  assert.equal(harness.received.length, 2, '池不做第二遍判断 —— 这也是"重复订阅"能被看见的地方');
  assert.equal(harness.pool.status().inflight, 0, '第一次就收尾了，第二次不许把账搞乱');
});

// ---------------------------------------------------------------------------
// 看门狗
// ---------------------------------------------------------------------------

test('看门狗到点**杀** Worker（不是只降级那一条），同 Worker 的在途全部转主线程', () => {
  const harness = makeHarness({ size: 1 });
  const worker = harness.workerAt(0);

  harness.post(1);
  harness.post(2);
  assert.equal(worker.posted.length, 2, '前置：两条都在同一只上');
  assert.deepEqual(harness.timers.waits, [5000, 5000], '默认看门狗是 5s（方案 §4.6）');

  harness.advance(4999);
  assert.equal(worker.terminations, 0, '差 1ms 不许动手');
  assert.equal(harness.fallback.posted.length, 0);

  harness.advance(1);

  assert.equal(worker.terminations, 1, '到点必须真的 terminate');
  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2],
    '杀 Worker 时它在途的其他请求也要交代',
  );
  assert.equal(harness.timers.pending(), 0);
  assert.equal(harness.pool.status().live, 1, '补了一只上来，通道没退化');
});

test('非法的 watchdogMs 一律回落 5000（**含 Infinity** —— 那是"关掉看门狗"的写法）', () => {
  for (const watchdogMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const harness = makeHarness({ size: 1, watchdogMs });
    const worker = harness.workerAt(0);

    harness.post(1);
    harness.advance(4999);
    assert.equal(worker.terminations, 0, `watchdogMs=${String(watchdogMs)}：4999ms 时不该动手`);

    harness.advance(1);
    assert.equal(worker.terminations, 1, `watchdogMs=${String(watchdogMs)} 应当回落成 5000`);
  }
});

test('回包到达时清掉自己的看门狗（漏清 = 一个迟到的定时器把好好的 Worker 杀了）', () => {
  const harness = makeHarness({ size: 1 });
  const worker = harness.workerAt(0);

  harness.post(1);
  assert.equal(harness.timers.pending(), 1);

  worker.replyOk(1);

  assert.equal(harness.timers.pending(), 0, '收尾必须清定时器');
  harness.advance(60_000);
  assert.equal(worker.terminations, 0, '回包之后看门狗不该再动手');
  assert.equal(harness.fallback.posted.length, 0);
});

// ---------------------------------------------------------------------------
// 熔断
// ---------------------------------------------------------------------------

test('连续 3 次 Worker 死亡 → 熔断；期间新请求**立刻**走主线程，不排队也不补位', () => {
  const harness = makeHarness({ size: 3, circuit: { threshold: 3, cooldownMs: 5000 } });

  for (const id of [1, 2, 3]) {
    harness.post(id);
    harness.workerFor(id).emitError('崩了');
  }

  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.ok(harness.pool.status().live > 0, '前置：熔断时池里还有活着的 Worker');
  const spawnCalls = harness.spawnCalls();

  harness.post(4);

  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2, 3, 4],
    '第 4 条必须**立刻**降级 —— 排队等于界面停住等一个已知坏掉的通道',
  );
  assert.equal(harness.pool.status().inflight, 4, '它在等主线程回包，不是"排在那儿"');
  assert.equal(harness.spawnCalls(), spawnCalls, '熔断期间不补位（补了也是立刻被打崩）');
  assert.equal(harness.pool.status().degraded, true);
  assert.equal(harness.pool.status().degradedReason, 'circuit-open');
});

test('Worker 自己回错误包：那一条照样转发（客户端降级成纯文本），也给熔断器记一次失败', () => {
  // 与"整只死亡"是两回事：Worker 还活着、还能报出是**哪一条**失败了。
  // 但都属于"这条通道不可信"，所以同样要计分 —— 漏了的话，一个反复报错的 Worker
  // 会被熔断器当成健康的，每一条请求都白等一轮。
  const harness = makeHarness({ size: 1, circuit: { threshold: 1, cooldownMs: 1000 } });
  const worker = harness.workerAt(0);

  harness.post(1);
  worker.replyError(1, '词法器炸了');

  assert.equal(harness.pool.status().circuit.consecutiveFailures, 1, 'Worker 报错也要计分');
  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.equal(harness.fallback.posted.length, 0, 'Worker 自己回得上话时不该走主线程');
  assert.deepEqual(
    harness.received.map((response) => `${response.kind}:${response.id}`),
    ['highlight:error:1'],
    '错误包要原样转发给客户端（它负责降级）',
  );
  assert.equal(harness.pool.status().inflight, 0, '错误包也算收尾');
});

test('一次崩溃带 20 条在途，只记**一次**失败（按请求记会一次打穿阈值）', () => {
  const harness = makeHarness({ size: 1, circuit: { threshold: 3, cooldownMs: 5000 } });

  for (let id = 1; id <= 20; id += 1) {
    harness.post(id);
  }
  assert.equal(harness.workerAt(0).posted.length, 20, '前置：20 条都在同一只上');

  harness.workerAt(0).emitError('崩了');

  assert.equal(harness.pool.status().circuit.consecutiveFailures, 1, '死亡是 1 次事故，不是 20 次');
  assert.equal(harness.pool.status().circuit.state, 'closed', '20 条在途不该把阈值直接打穿');
  assert.equal(harness.pool.status().circuit.cooldownMs, 5000, '退避也不该被余波加深');
  assert.equal(harness.fallback.posted.length, 20, '但 20 条都要有着落');
});

test('池被打空 + 熔断 open：冷却到点后**探测驱动重建**，而不是卡死在 half-open', () => {
  const harness = makeHarness({ size: 1, circuit: { threshold: 3, cooldownMs: 5000 } });

  // 三次崩溃：前两次各自补位，第三次熔断挡住补位 ⇒ 池是空的。
  for (const id of [1, 2, 3]) {
    harness.post(id);
    harness.workerFor(id).emitError('崩了');
  }
  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.equal(harness.pool.status().live, 0, '前置：熔断把补位挡住了，池真的空了');
  const spawnCalls = harness.spawnCalls();

  harness.post(4);

  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2, 3, 4],
    '冷却还没到：安静地走主线程',
  );
  assert.equal(harness.pool.status().circuit.state, 'open', '**不许**消耗那次探测名额');
  assert.equal(harness.spawnCalls(), spawnCalls, '不许偷偷重试 spawn');

  harness.advance(5000);
  harness.post(5);

  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 2, 3, 4],
    '第 5 条**不该**降级 —— 它就是那次探测，必须落在 Worker 上',
  );
  assert.equal(harness.pool.status().circuit.state, 'half-open', '第 5 条领走了唯一一个探测名额');
  assert.equal(harness.spawnCalls(), spawnCalls + 1, '探测驱动了重建');
  assert.equal(harness.pool.status().live, 1);

  const probe = harness.workerFor(5);
  probe.replyOk(5);

  assert.equal(
    harness.pool.status().circuit.state,
    'closed',
    '探测成功 ⇒ 通道恢复。没有这条路径的话，一次崩溃之后熔断器永远出不来（不报错）',
  );
  assert.equal(harness.pool.status().degraded, false);
});

test('status：`half-open` 不算降级（那是一个探测在飞）；半开只放一个', () => {
  const harness = makeHarness({ size: 1, circuit: { threshold: 1, cooldownMs: 1000 } });

  harness.post(1);
  harness.workerFor(1).emitError('崩了');

  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.equal(harness.pool.status().degraded, true);
  assert.equal(harness.pool.status().degradedReason, 'circuit-open');

  harness.advance(1000);
  harness.post(2);

  assert.equal(harness.pool.status().circuit.state, 'half-open');
  assert.equal(harness.pool.status().live, 1);
  assert.equal(harness.pool.status().degraded, false, '探测正在飞，不是降级');
  assert.equal(harness.pool.status().degradedReason, null);

  harness.post(3);

  assert.deepEqual(
    harness.fallback.posted.map((request) => request.id),
    [1, 3],
    '半开只放一个探测，后面的一律走主线程',
  );
  assert.equal(harness.pool.status().circuit.state, 'half-open');
});

// ---------------------------------------------------------------------------
// spawn 造不出来
// ---------------------------------------------------------------------------

test('spawn 造不出 Worker：全部走主线程，且不反复重试 spawn', () => {
  const harness = makeHarness({ size: 4, spawn: 'null' });

  assert.equal(harness.spawnCalls(), 1, 'fill 失败一次就停手（不试满 4 次）');

  harness.post(1);

  assert.equal(harness.spawnCalls(), 1, '每来一条请求都重试一次 spawn 等于每来一条都抛一次');
  assert.deepEqual(harness.fallback.posted.map((request) => request.id), [1]);
  assert.equal(harness.pool.status().degraded, true);
  assert.equal(
    harness.pool.status().degradedReason,
    'spawn-failed',
    '原因要说"造不出来"，不是笼统的"没有可用 Worker"',
  );

  // 造不出通道本身也是通道故障 —— 记满阈值之后熔断，停止无谓的重试。
  harness.post(2);
  harness.post(3);

  assert.equal(harness.pool.status().circuit.consecutiveFailures, 3);
  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.equal(harness.pool.status().degradedReason, 'circuit-open', '熔断打开之后原因以熔断为准');

  harness.post(4);
  assert.deepEqual(harness.fallback.posted.map((request) => request.id), [1, 2, 3, 4]);
});

test('spawn 抛错（CSP / 脚本 404）等同造不出来，不许冒泡给调用方', () => {
  const harness = makeHarness({ size: 2, spawn: 'throw' });

  assert.doesNotThrow(() => {
    harness.post(1);
  });
  assert.deepEqual(harness.fallback.posted.map((request) => request.id), [1]);
  assert.equal(harness.pool.status().degradedReason, 'spawn-failed');
});

// ---------------------------------------------------------------------------
// dispose / revive
// ---------------------------------------------------------------------------

test('dispose：在途就地收尾、Worker 全杀、定时器清空、之后再用回错误包', () => {
  const harness = makeHarness({ size: 2 });

  harness.post(1);
  harness.post(2);
  assert.equal(harness.timers.pending(), 2);

  harness.pool.dispose();

  assert.deepEqual(
    harness.received.map((response) => `${response.kind}:${response.id}`),
    ['highlight:error:1', 'highlight:error:2'],
    '两条都必须有个了结 —— 否则那两个 Promise 永远不 resolve',
  );
  assert.equal(harness.timers.pending(), 0, '看门狗要清掉');
  assert.equal(harness.pool.status().live, 0);
  assert.equal(harness.pool.status().inflight, 0);

  for (let index = 0; index < harness.workers.length; index += 1) {
    const worker = harness.workerAt(index);
    assert.equal(worker.terminations, 1, `第 ${index} 只 Worker 要被 terminate`);
    assert.equal(worker.handlerCount(), 0, `第 ${index} 只 Worker 的回包通道要退订`);
    assert.equal(worker.errorHandlerCount(), 0, `第 ${index} 只 Worker 的错误通道要退订`);
  }

  // dispose 之后再用：**必须立刻有着落**，不许留一个永不 resolve 的 Promise。
  //
  // 这里要重新订阅一次才看得见 —— `dispose` 会把原来的订阅者清掉（客户端通常同时也
  // 被拆了，但两边的顺序不保证）。所以这条问的是"池还愿不愿意答"，而不是"有没有人听"。
  const late: HighlightResponse[] = [];
  harness.pool.transport.subscribe((response) => {
    late.push(response);
  });
  harness.post(3);

  assert.deepEqual(
    late.map((response) => `${response.kind}:${response.id}`),
    ['highlight:error:3'],
  );
  assert.equal(late[0]?.kind === 'highlight:error' ? late[0].message : null, 'pool-disposed');

  assert.doesNotThrow(() => {
    harness.pool.dispose();
  }, '重复 dispose 必须安全');
});

test('dispose 之后主线程的迟到回包不再转发', () => {
  const harness = makeHarness({ size: 0 });

  harness.post(1);
  harness.pool.dispose();
  const before = harness.received.length;

  harness.fallback.replyOk(1);

  assert.equal(harness.received.length, before, '拆掉之后不该再有回包流出来');
});

test('revive：复位熔断、补满池子，但存活的 Worker **不动**（不重复订阅）', () => {
  const harness = makeHarness({ size: 2, circuit: { threshold: 1, cooldownMs: 10_000 } });
  const first = harness.workerAt(0);
  const second = harness.workerAt(1);

  assert.equal(first.handlerCount(), 1, '前置：每只 Worker 只被订阅一次');
  assert.equal(second.handlerCount(), 1);

  harness.post(1);
  first.emitError('崩了');
  assert.equal(harness.pool.status().circuit.state, 'open');
  assert.equal(harness.pool.status().live, 1, '前置：熔断挡住了补位');

  harness.pool.revive();

  assert.equal(harness.pool.status().circuit.state, 'closed');
  assert.equal(harness.pool.status().live, 2, '补满');
  assert.equal(harness.pool.status().degraded, false);
  assert.equal(harness.workers.length, 3, '只补了缺的那一只，存活的两只不动');
  assert.equal(second.handlerCount(), 1, '存活的 Worker 不许被重新订阅');

  harness.post(2);
  const target = harness.workerFor(2);
  harness.received.length = 0;
  target.replyOk(2);

  assert.equal(harness.received.length, 1, '重复订阅的症状就是同一条回包被投递两次');
});

test('revive 之后连池子都造不出来的环境会重新试一次 spawn', () => {
  // 用户点"重试"时环境可能真的变了（刚改了 CSP / 刚部署了 Worker 脚本）。
  const harness = makeHarness({ size: 2, spawn: 'null' });

  assert.equal(harness.spawnCalls(), 1);
  harness.pool.revive();
  assert.equal(harness.spawnCalls(), 2);
});
