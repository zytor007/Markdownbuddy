/**
 * 高亮接线的测试 —— **真 Worker 那一段接对了没有**。
 *
 * ## 这一层要防的失效，全都是"不报错"的那一类
 *
 * `md-render` 那边已经把池 / 熔断 / 客户端逐条钉住了（T7a，47 条）。这里问的是
 * 完全不同的问题：**应用层有没有把一条真通道接上**。四件事各自都可能静默出错：
 *
 * * `spawn` 的两种"造不出来"没处理（环境没有 `Worker` / `new Worker` 抛错）
 *   ⇒ 应用**起不来**，而不是降级；
 * * `PoolWorker` 的四个方法接漏一个 ⇒ Worker 崩了池不知道（要等 5s 看门狗）；
 * * 回包派发不按快照 ⇒ 回调里退订会漏掉后面的订阅者（某几块代码永远不高亮）；
 * * `status()` 每次返回新对象 ⇒ `useSyncExternalStore` 会**无限重渲染**。
 *
 * ## 假 Worker 是真的"跑了一遍 Worker 侧入口"
 *
 * 下面那只假 Worker 不是"记下 post 就完事"：它在构造时调用**真的**
 * `installHighlightWorker(inner, PRISM)`，`postMessage` 会把消息投给那个入口，
 * 回包再从 `postMessage` 回到主线程。于是这一条链路是完整的：
 *
 * ```text
 * client → pool → wrapWorker → 假 Worker → installHighlightWorker → PRISM
 *        ← deliver ← 订阅者    ← postMessage ← respondToHighlight ←
 * ```
 *
 * 唯一被替身顶掉的是"浏览器怎么在两条线程间搬消息"。真实 worker 的**异步**回复
 * 在池自己的测试里覆盖（`workers/pool.test.ts` 用替身控时序）；这里用
 * `queueMicrotask` 保持异步形态。
 *
 * `Worker` 全局是**注入**的（临时挂到 `globalThis`），因为 Node 里没有它 ——
 * 而"没有它"恰好也是生产上的一条真分支（老 WebView / 测试环境），
 * 所以那条分支反过来要按**默认值**去验（见「Node 里 spawn 应当返回 null」）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkCoverage,
  type HighlightRegistry,
  type HighlightResponse,
  type HighlightResult,
  type HighlightWorkerScope,
  installHighlightWorker,
} from '@markdownbuddy/md-render';

import { createHighlightRuntime, createWorkerSpawn, HIGHLIGHT, wrapWorker } from './highlight.ts';
import { PRISM } from './prism.ts';

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

/** 一个只记流水的最小 `Worker` 替身（`wrapWorker` 用到的那四个方法）。 */
interface WorkerStub {
  readonly asWorker: Worker;
  /** 从"Worker 侧"投一个事件给主线程的监听器。 */
  emit(type: string, event: unknown): void;
  /** 主线程在某个事件类型上挂了几只监听。 */
  count(type: string): number;
  readonly posted: unknown[];
  terminations(): number;
}

function makeWorkerStub(): WorkerStub {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const posted: unknown[] = [];
  let terminations = 0;

  const stub = {
    addEventListener(type: string, handler: (event: unknown) => void) {
      let set = listeners.get(type);
      if (set === undefined) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(handler);
    },
    postMessage(request: unknown) {
      posted.push(request);
    },
    terminate() {
      terminations += 1;
    },
  };

  return {
    asWorker: stub as unknown as Worker,
    emit(type, event) {
      for (const handler of [...(listeners.get(type) ?? [])]) {
        handler(event);
      }
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
    posted,
    terminations() {
      return terminations;
    },
  };
}

/** 假 Worker 实例上测试要用到的面。 */
interface FakeWorkerInstance {
  readonly url: string;
  readonly options: unknown;
  readonly workerToMain: HighlightResponse[];
  readonly mainToWorker: unknown[];
  terminations(): number;
  asWorker(): Worker;
  /** 从"Worker 侧"投一个事件给主线程（`error` / `messageerror`）。 */
  emit(type: string, event: unknown): void;
}

/**
 * 造一个"行为像真的"的 Worker 构造器：**它真的装上 Worker 侧入口**。
 *
 * `created` 按构造顺序累计，于是"池补了几只"这种断言也写得出来。
 * `echo` 用来复现"Worker 卡住不回包"（默认回）：崩掉/卡住这两条路是池最难
 * 验的部分，而它们在真机上恰恰是最常见的。
 */
function makeWorkerCtor(
  registry: HighlightRegistry,
  options: { readonly echo?: () => boolean } = {},
): {
  readonly ctor: typeof Worker;
  readonly created: FakeWorkerInstance[];
} {
  const created: FakeWorkerInstance[] = [];
  const echo = options.echo ?? (() => true);

  class FakeWorker {
    readonly url: string;
    readonly options: unknown;
    readonly workerToMain: HighlightResponse[] = [];
    readonly mainToWorker: unknown[] = [];
    private terminations = 0;
    private innerHandler: ((event: { readonly data: unknown }) => void) | null = null;
    private readonly mainListeners = new Map<string, Set<(event: unknown) => void>>();

    constructor(url: string | URL, options?: unknown) {
      this.url = String(url);
      this.options = options;

      // ⚠️ 这一句与 `highlight.worker.ts` 里那一句**等价** —— 于是"入口文件接错注册表"
      // 与"注册表本身有问题"这两件事在本文件里是被分开验的。
      const inner: HighlightWorkerScope = {
        postMessage: (response) => {
          this.workerToMain.push(response);
          this.dispatch('message', { data: response });
        },
        addEventListener: (_type, handler) => {
          this.innerHandler = handler;
        },
      };
      installHighlightWorker(inner, registry);

      const instance: FakeWorkerInstance = {
        url: this.url,
        options: this.options,
        workerToMain: this.workerToMain,
        mainToWorker: this.mainToWorker,
        terminations: () => this.terminations,
        asWorker: () => this as unknown as Worker,
        emit: (type, event) => {
          this.dispatch(type, event);
        },
      };
      created.push(instance);
    }

    addEventListener(type: string, handler: (event: unknown) => void): void {
      let set = this.mainListeners.get(type);
      if (set === undefined) {
        set = new Set();
        this.mainListeners.set(type, set);
      }
      set.add(handler);
    }

    /** 主线程 → Worker。真 Worker 是异步回复的，这里用一次 microtask 保持形态。 */
    postMessage(request: unknown): void {
      this.mainToWorker.push(request);
      const handler = this.innerHandler;
      if (handler === null) {
        throw new Error('夹具自检：Worker 侧入口没装上');
      }
      // ⚠️ `echo()` 在**派发那一刻**才求值：测试可以先发请求、再把它切成"不回包"，
      // 这正是"Worker 卡住/崩掉"在真机上的时序（请求已经进去了）。
      queueMicrotask(() => {
        if (echo()) {
          handler({ data: request });
        }
      });
    }

    terminate(): void {
      this.terminations += 1;
    }

    private dispatch(type: string, event: unknown): void {
      for (const handler of [...(this.mainListeners.get(type) ?? [])]) {
        handler(event);
      }
    }
  }

  return { ctor: FakeWorker as unknown as typeof Worker, created };
}

/** 临时把 `Worker` 挂到全局上跑一段，跑完恢复原样。 */
function withWorkerGlobal<T>(value: typeof Worker, body: () => T): T {
  // ⚠️ 目标类型要显式写成 `typeof Worker | undefined`：`exactOptionalPropertyTypes`
  // 下"可选的 `Worker?: typeof Worker`"**不含** `undefined`，恢复现场那句会编译不过。
  const target = globalThis as { Worker?: typeof Worker | undefined };
  const had = Object.prototype.hasOwnProperty.call(target, 'Worker');
  const previous = target.Worker;
  target.Worker = value;

  try {
    return body();
  } finally {
    if (had) {
      target.Worker = previous;
    } else {
      delete target.Worker;
    }
  }
}

const WHOLE_SOURCE = 'const a = 1; // 中文\n';
const WORKER_URL = new URL('./highlight.worker.ts', import.meta.url);

// ---------------------------------------------------------------------------
// wrapWorker：四个方法各接一位
// ---------------------------------------------------------------------------

test('wrapWorker 把 post / terminate 原样转发（不加工、不缓存状态）', () => {
  const stub = makeWorkerStub();
  const worker = wrapWorker(stub.asWorker);

  const request = { kind: 'highlight', id: 1, language: 'js', source: 'x' } as const;
  worker.post(request);

  assert.deepEqual(stub.posted, [request], 'pool 已经把请求造好了，这里不该再包一层');

  worker.terminate();
  // 连调两次都应当转发：真 `Worker.terminate()` 本身就是幂等的，
  // 在这里"缓存终止状态"只会让"到底杀了没有"多一层要维护的判断。
  worker.terminate();
  assert.equal(stub.terminations(), 2);
});

test('回包发给全部订阅者，退订之后不再收 —— 而且**只往真 Worker 上挂一只监听**', () => {
  const stub = makeWorkerStub();
  const worker = wrapWorker(stub.asWorker);
  const first: HighlightResponse[] = [];
  const second: HighlightResponse[] = [];

  const offFirst = worker.subscribe((response) => {
    first.push(response);
  });
  worker.subscribe((response) => {
    second.push(response);
  });

  assert.equal(
    stub.count('message'),
    1,
    '不管多少人订阅，往真 Worker 上只挂一只监听 —— 每人挂一只的话，拆块时漏摘一只就是一条泄漏',
  );

  const response = { kind: 'highlight:error', id: 3, message: '炸了' } as const;
  stub.emit('message', { data: response });

  assert.deepEqual(first, [response]);
  assert.deepEqual(second, [response]);

  offFirst();
  stub.emit('message', { data: response });
  assert.equal(first.length, 1, '退订之后不该再收');
  assert.equal(second.length, 2, '退订只摘自己那一个');
});

test('派发用**快照**：回调里摘掉别人，也摘不掉这一轮', () => {
  const stub = makeWorkerStub();
  const worker = wrapWorker(stub.asWorker);
  const seen: string[] = [];
  let offSecond: (() => void) | null = null;

  worker.subscribe(() => {
    seen.push('first');
    // 第一条回调里就把第二条摘掉。`Set` 的活遍历会因此**漏掉**第二条，
    // 而"这一轮装了几个就发几个"是更简单也更可预测的契约。
    offSecond?.();
  });
  offSecond = worker.subscribe(() => {
    seen.push('second');
  });

  stub.emit('message', { data: { kind: 'highlight:error', id: 1, message: 'x' } });
  assert.deepEqual(seen, ['first', 'second']);

  // 下一轮才生效 —— 上一条真的卸掉了，不是"什么都没做"。
  stub.emit('message', { data: { kind: 'highlight:error', id: 2, message: 'x' } });
  assert.deepEqual(seen, ['first', 'second', 'first']);
});

test('错误派发也用**快照**：回调里摘掉别人，也摘不掉这一轮', () => {
  // 与上面那条同一条理由，但走的是 `onError` 这条路 —— 而它**更**要紧：
  // 池的 `killWorker` 第一件事就是在错误回调里摘订阅（"这只死了，别再给我发"）。
  // 于是"活遍历一个正在被删的 `Set`"在这里是**常规**时序，不是边角情况：
  // 漏掉还没访问到的那个订阅者 = 那一层永远不知道这只 Worker 死了。
  const stub = makeWorkerStub();
  const worker = wrapWorker(stub.asWorker);
  const messages: string[] = [];
  let offSecond: (() => void) | null = null;

  worker.onError(() => {
    messages.push('first');
    offSecond?.();
  });
  offSecond = worker.onError(() => {
    messages.push('second');
  });

  stub.emit('error', { message: '崩了' });
  assert.deepEqual(messages, ['first', 'second'], '这一轮装了两个就发两个');

  stub.emit('error', { message: '又崩了' });
  assert.deepEqual(messages, ['first', 'second', 'first'], '下一轮才生效');
});

test('Worker 级错误：error 与 messageerror 都当"整只死亡"上报', () => {
  const stub = makeWorkerStub();
  const worker = wrapWorker(stub.asWorker);
  const messages: string[] = [];
  const off = worker.onError((message) => {
    messages.push(message);
  });

  stub.emit('error', { message: '未捕获的异常' });
  // 空 message 要有兜底文案：`pool.ts` 会把这条串进 `degradedReason` 与日志，
  // 空串在那里表现为"降级了，但不知道为什么"。
  stub.emit('error', { message: '' });
  stub.emit('messageerror', {});

  assert.deepEqual(messages, [
    '未捕获的异常',
    '（Worker 报了错，但事件里没有 message）',
    '回包无法结构化克隆（messageerror）',
  ]);

  off();
  stub.emit('error', { message: '又来一次' });
  assert.equal(messages.length, 3, '退订之后不该再收');
});

// ---------------------------------------------------------------------------
// createWorkerSpawn：两种"造不出来"都是合法的一侧
// ---------------------------------------------------------------------------

test('Node 里（没有 Worker 全局）spawn 返回 null —— 这是**默认值**的那条分支', () => {
  // 前置自检：本用例只有在"环境真的没有 Worker"时才有意义。
  assert.equal(typeof (globalThis as { Worker?: unknown }).Worker, 'undefined');

  assert.equal(createWorkerSpawn()(), null);
});

test('有 Worker 时 spawn 造出真通道：URL 指向 worker 入口、type=module、消息真的能通', async () => {
  const fake = makeWorkerCtor(PRISM);

  const worker = withWorkerGlobal(fake.ctor, () => createWorkerSpawn()());

  assert.ok(worker !== null, '有 Worker 就该造得出来');
  const instance = fake.created[0];
  assert.ok(instance !== undefined, '前置自检：应当构造出一只 Worker');
  assert.equal(
    fileURLToPath(new URL(instance.url)),
    fileURLToPath(WORKER_URL),
    'URL 必须指向 worker 入口 —— 指错的话 Worker 起不来，表现是"代码块永远没有颜色"',
  );
  assert.deepEqual(instance.options, { type: 'module' });

  const responses: HighlightResponse[] = [];
  worker.subscribe((response) => {
    responses.push(response);
  });
  worker.post({ kind: 'highlight', id: 5, language: 'js', source: WHOLE_SOURCE });

  // 异步回复：等一轮 microtask（真 Worker 也是异步的）。
  await new Promise<void>((resolve) => {
    queueMicrotask(resolve);
  });

  assert.equal(responses.length, 1);
  const response = responses[0];
  assert.ok(response !== undefined && response.kind === 'highlight:ok');
  assert.equal(response.id, 5);
  assert.equal(response.result.degraded, false, 'Worker 侧真的用 PRISM 算了一遍');
});

test('new Worker 抛错（脚本 404 / CSP）也返回 null，不往上冒', () => {
  const throwing = function Throwing(): never {
    throw new Error('CSP 拒绝');
  } as unknown as typeof Worker;

  const worker = withWorkerGlobal(throwing, () => createWorkerSpawn()());
  assert.equal(worker, null, '抛出去的话应用直接起不来 —— 这条路径必须降级');
});

// ---------------------------------------------------------------------------
// createHighlightRuntime：状态快照与两条路径
// ---------------------------------------------------------------------------

test('按需模式在第一个代码块到达时建立并复用 Worker 池', async () => {
  const fake = makeWorkerCtor(PRISM);
  const runtime = createHighlightRuntime({
    deferWorkers: true,
    hardwareConcurrency: 2,
    spawn: () => wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })),
  });
  const initial = runtime.status();
  assert.deepEqual(initial, { degraded: false, degradedReason: null });
  assert.equal(fake.created.length, 0);
  const off = runtime.subscribe(() => assert.fail('没有降级状态变化'));
  assert.equal(fake.created.length, 0);
  const results = await Promise.all([
    runtime.highlight('js', WHOLE_SOURCE),
    runtime.highlight('js', WHOLE_SOURCE),
  ]);
  assert.equal(fake.created.length, 2);
  for (const result of results) assert.deepEqual(result, PRISM.highlight(WHOLE_SOURCE, 'js'));
  assert.equal(runtime.status(), initial);
  off();
  runtime.dispose();
});

test('按需建池失败时完成高亮，显式重试恢复 Worker', async () => {
  const fake = makeWorkerCtor(PRISM);
  let attempts = 0;
  const runtime = createHighlightRuntime({
    deferWorkers: true,
    hardwareConcurrency: 1,
    spawn: () => ++attempts === 1 ? null : wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })),
  });
  const reports: boolean[] = [];
  runtime.subscribe(() => reports.push(runtime.status().degraded));
  assert.equal(attempts, 0);
  assert.deepEqual(await runtime.highlight('js', WHOLE_SOURCE), PRISM.highlight(WHOLE_SOURCE, 'js'));
  assert.deepEqual(runtime.status(), { degraded: true, degradedReason: 'spawn-failed' });
  await runtime.highlight('js', WHOLE_SOURCE);
  assert.equal(attempts, 1);
  runtime.revive();
  assert.equal(fake.created.length, 1);
  assert.deepEqual(reports, [true, false]);
  runtime.dispose();
});

test('尚未使用的池在拆除和拆除后的重试中均不会启动 Worker', () => {
  const runtime = createHighlightRuntime({
    deferWorkers: true,
    spawn: () => assert.fail('已拆除的池不应启动 Worker'),
  });
  runtime.dispose();
  runtime.revive();
  assert.equal(runtime.status().degraded, true);
});

test('池空时（没有 Worker）一进来就已降级，而高亮**仍然是真的**', async () => {
  // `hardwareConcurrency` 传 2 是为了让目标大小 > 0 —— 池大小为 0 时"没有 Worker"
  // 是**预期**而不是降级（`pool.ts` 的判据），下面那条 `degraded: true` 也就
  // 反过来证明了"目标大小确实大于 0"。
  const runtime = createHighlightRuntime({ hardwareConcurrency: 2 });

  // 饿汉式建池 ⇒ 第一条请求之前状态就是已知的：状态栏不用等用户滚到代码块。
  assert.deepEqual(runtime.status(), { degraded: true, degradedReason: 'spawn-failed' });

  const result = await runtime.highlight('js', WHOLE_SOURCE);

  // 这是整个 T7 的验收面：Worker 不可用 ⇒ 走主线程 ⇒ **结果还是真的高亮**，
  // 界面不白屏、也不降级成纯文本。
  assert.equal(result.degraded, false);
  // `js` 被归一化成 `javascript` —— 归一化发生在注册表里，与"界面显示什么"无关
  // （标签用围栏上写的原文，那由 `readCodeBlock().rawLanguage` 提供）。
  assert.equal(result.language, 'javascript');
  assert.deepEqual(checkCoverage(WHOLE_SOURCE, result.tokens), {
    ok: true,
    joined: WHOLE_SOURCE,
    reason: null,
  });

  runtime.dispose();
});

test('状态快照引用稳定；没变化不通知；revive 让池活过来时通知一次', async () => {
  const fake = makeWorkerCtor(PRISM);
  let ready = false;

  const runtime = createHighlightRuntime({
    spawn: () => (ready ? wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })) : null),
    hardwareConcurrency: 2,
  });

  const before = runtime.status();
  assert.equal(before.degraded, true, '前置自检：一开始应当是降级的');

  // ⚠️ 这条是 `useSyncExternalStore` 的前提：没变化时必须返回**同一个对象**。
  // 每次新造一个对象的话 React 会一直认为它变了 —— 于是**无限重渲染**，
  // 而这不会报任何错，只是风扇会响。
  assert.equal(runtime.status(), before, '没变化时两次调用必须给同一个引用');

  let notified = 0;
  const off = runtime.subscribe(() => {
    notified += 1;
  });

  // 走完一条高亮（会采样）——但状态没变，所以**不该**通知。
  await runtime.highlight('js', WHOLE_SOURCE);
  assert.equal(notified, 0, '状态没变就不该通知 —— 否则每来一条高亮就重渲染一次状态栏');
  assert.equal(runtime.status(), before);

  // 让 spawn 开始能造出来，然后点"重试"。
  ready = true;
  runtime.revive();

  assert.equal(notified, 1, 'revive 真的改变了状态 ⇒ 必须通知一次（否则用户以为按钮没反应）');
  const after = runtime.status();
  assert.notEqual(after, before, '状态变了就必须换引用');
  assert.deepEqual(after, { degraded: false, degradedReason: null });
  assert.equal(fake.created.length, 2, 'revive 把池补到了目标大小');

  // Worker 那条路现在真的在用了，而且结果与主线程**逐项相同**。
  const viaWorker = await runtime.highlight('js', WHOLE_SOURCE);
  assert.equal(notified, 1, '状态没再变，不该多通知');
  assert.deepEqual(viaWorker, PRISM.highlight(WHOLE_SOURCE, 'js'));

  off();
  runtime.dispose();
});

test('Worker 可用时：两条路径产出**同一份**结果（同一个 PRISM，不是两份实现）', async () => {
  const fake = makeWorkerCtor(PRISM);
  const runtime = createHighlightRuntime({
    spawn: () => wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })),
    hardwareConcurrency: 1,
  });

  assert.equal(runtime.status().degraded, false, 'Worker 造得出来就不该报降级');

  const viaWorker: HighlightResult = await runtime.highlight('python', 'def f(x):\n    return "中文"\n');

  assert.equal(viaWorker.degraded, false);
  // 这是"主线程与 Worker 共用同一个注册表"的可执行版本：改成两份实现之后，
  // 这条迟早会红（而症状原本是"刷新了一下高亮就变了"，极难复现）。
  assert.deepEqual(viaWorker, PRISM.highlight('def f(x):\n    return "中文"\n', 'python'));

  runtime.dispose();
});

test('在途请求碰上 Worker 崩溃：那条高亮照样完成（走主线程），状态变降级并通知一次', async () => {
  let echo = true;
  let spawns = 0;
  const fake = makeWorkerCtor(PRISM, { echo: () => echo });

  const runtime = createHighlightRuntime({
    // 第一只能造出来，之后造不出来 —— 于是崩掉之后池**补不回来**，
    // `degraded` 才是真降级（补得回来时判据是"没有存活 Worker"，不成立）。
    spawn: () => {
      spawns += 1;
      return spawns === 1 ? wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })) : null;
    },
    hardwareConcurrency: 1,
  });

  assert.equal(runtime.status().degraded, false, '前置自检：一开始不该是降级');

  let notified = 0;
  const off = runtime.subscribe(() => {
    notified += 1;
  });

  const instance = fake.created[0];
  assert.ok(instance !== undefined, '前置自检：池应当造出一只 Worker');

  echo = false;
  const pending = runtime.highlight('js', WHOLE_SOURCE);
  // 请求是**同步**送出去的（客户端的 `post` 在建 Promise 的那个 tick 里就调了）。
  assert.equal(instance.mainToWorker.length, 1, '前置自检：请求应当已经进了 Worker');

  // Worker 报错 ⇒ 池按"整只死亡"处理：在途请求转主线程、杀掉这只、尝试补位。
  instance.emit('error', { message: 'Worker 崩了' });

  const result = await pending;
  assert.equal(result.degraded, false, '转主线程之后结果仍然是**真的**高亮，不是纯文本');
  assert.deepEqual(checkCoverage(WHOLE_SOURCE, result.tokens), {
    ok: true,
    joined: WHOLE_SOURCE,
    reason: null,
  });

  assert.equal(instance.terminations(), 1, '看门狗/错误路径必须真的把 Worker 杀掉');
  assert.equal(fake.created.length, 1, '补位失败 ⇒ 不该凭空多出一只');
  assert.equal(runtime.status().degraded, true, '没有存活 Worker ⇒ 状态栏必须显示降级');
  assert.equal(notified, 1, '状态从"不降级"变成"降级" ⇒ 正好通知一次');

  off();
  runtime.dispose();
});

test('dispose 之后不再通知订阅者，但 status 仍然是诚实的', () => {
  const runtime = createHighlightRuntime({ hardwareConcurrency: 2 });
  let notified = 0;
  runtime.subscribe(() => {
    notified += 1;
  });

  runtime.dispose();

  assert.equal(notified, 0);
  assert.deepEqual(runtime.status(), { degraded: true, degradedReason: 'spawn-failed' });
});

test('dispose 在采样**之前**就摘掉订阅者 —— "拆掉"这个动作本身不通知任何人', async () => {
  // ⚠️ 这条与上面那条是**两条不同的**判据，不能互相代替。
  //
  // 上面那条用的运行时"一进来就已经降级"（Node 里没有 Worker），于是 dispose 前后
  // 状态是**同一个** —— 无论订阅者摘得早还是晚都不会有人被通知，那条断言因此
  // 区分不出"先摘"与"后摘"。这里让 Worker 可用：dispose 会真的改变状态
  // （池空了 ⇒ 降级），两版实现当场分叉。
  const fake = makeWorkerCtor(PRISM);
  const runtime = createHighlightRuntime({
    spawn: () => wrapWorker(new fake.ctor(WORKER_URL, { type: 'module' })),
    hardwareConcurrency: 1,
  });

  assert.equal(runtime.status().degraded, false, '前置自检：有 Worker 时不该是降级');

  let notified = 0;
  runtime.subscribe(() => {
    notified += 1;
  });

  runtime.dispose();

  // 拆掉之后不该还有人收到通知 —— React 那边可能已经卸载了。
  assert.equal(notified, 0, 'dispose 里的采样不该把"我拆掉了"这句话说给已经卸载的订阅者听');
  // 但快照仍然要**诚实**：池空了就是降级（与上面那条同一个理由）。
  assert.equal(runtime.status().degraded, true, '拆完之后状态必须更新到"降级"');
});

test('生产单例 HIGHLIGHT 在缺少 Worker 的环境会立即报告降级', () => {
  assert.equal(typeof HIGHLIGHT.highlight, 'function');
  assert.equal(HIGHLIGHT.status().degraded, true, 'Node 里没有 Worker ⇒ 应当报降级');
});
