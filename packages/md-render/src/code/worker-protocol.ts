/**
 * 高亮 Worker 的**协议 + 客户端**。纯数据 + 可注入的传输，因此能在裸 Node 里测。
 *
 * ## 这条红线在 T2 就要立起来，不能等到 M2 的 Worker 池
 *
 * 实施方案 §4.4 / §6.4 写死了一条：**Worker 崩溃必须 100% 降级回主线程**，
 * 不许存在"Worker 挂了就白屏"的路径。这条在 M2 会以"池 + 熔断"的形态
 * 再出现一次，但**高亮是第一个真的会进 Worker 的活儿** —— 所以契约现在定：
 * 任何失败（抛错 / 超时 / 回包畸形 / 回包是错误态 / Worker 根本没起来）
 * 都收敛到同一条出路：**本地降级成纯文本**，界面照常可用。
 *
 * ## 一个特别容易写错、而且错了很难发现的点：**id 对不上要丢掉**
 *
 * 请求带 `id`，回包带 `id`。如果客户端不校验 `id`，会发生什么？
 * 用户滚动文档，块 A 的高亮请求还挂着，块 B 的请求先回来了 —— 于是
 * **块 B 的代码被渲染到了块 A 的位置**。这在外观上完全正常（语法也是对的），
 * 只有肉眼比对才能发现。所以：回包 id 与待决请求 id 不一致时**丢弃**、
 * 不许 resolve。这一条单独有断言（见 `worker-protocol.test.ts`）。
 *
 * ## 协议的**两侧**都在这个文件里（T7b 补上的那一侧）
 *
 * ```text
 * 主线程                                        Worker 侧
 * ┌──────────────────────────────┐   postMessage   ┌───────────────────────────┐
 * │ createHighlightClient        │ ──────────────► │ installHighlightWorker    │
 * │   （id 认领 / 超时 / 降级）    │ ◄────────────── │   → respondToHighlight    │
 * └──────────────────────────────┘                 └───────────────────────────┘
 *              ▲ 同一条传输也可以是 createDirectTransport（主线程就地算）
 * ```
 *
 * 三件事都收在这里，是因为**它们是同一个协议的三面**：只要有一面的
 * `kind` / `id` 口径与另外两面不一致，症状就是"高亮永远不发生，也没有报错"。
 * 分成几个文件之后，"改协议只改了一处"这件事就没人守着了。
 *
 * ⚠️ 与 `mount.ts`（全包唯一碰 DOM 的模块）不同，这两侧**都不读全局**：
 * 作用域（`postMessage` / `addEventListener` 的宿主）一律**由参数传进来**。
 * 于是"纯数据层不碰平台"这条性质仍然成立，且两侧都能在裸 Node 里用替身测。
 */

import {
  type HighlightResult,
  type HighlightRegistry,
  plainResult,
} from './highlight.ts';

/** 请求：主线程 → Worker。 */
export interface HighlightRequest {
  readonly kind: 'highlight';
  /** 关联 id。回包必须原样带回。 */
  readonly id: number;
  readonly language: string;
  readonly source: string;
}

/** 成功回包：Worker → 主线程。 */
export interface HighlightOk {
  readonly kind: 'highlight:ok';
  readonly id: number;
  readonly result: HighlightResult;
}

/** 失败回包。**Worker 内部也不许往外面抛**，失败要变成这条消息。 */
export interface HighlightError {
  readonly kind: 'highlight:error';
  readonly id: number;
  readonly message: string;
}

export type HighlightResponse = HighlightOk | HighlightError;

/**
 * Worker 侧的处理函数：请求进、回包出。
 *
 * **永不抛错** —— Worker 里抛出的异常只能靠 `onerror` 捞，那条路拿不到 `id`，
 * 于是主线程无法知道"是哪一块"失败了，只能整体降级。把它变成一条带上 `id`
 * 的错误回包，粒度才落得下去。
 *
 * 参数先落到 `unknown` 再做运行时校验：这不是多余的 —— Worker 边界另一侧
 * 过来的东西**在类型系统里是不受约束的**（`postMessage` 传什么都有可能）。
 * 若直接把参数标成 `HighlightRequest`，`kind !== 'highlight'` 那条分支会被
 * TypeScript 判为不可达、把参数收窄成 `never`，校验就静默失效了。
 */
export function respondToHighlight(
  request: HighlightRequest,
  registry: HighlightRegistry,
): HighlightResponse {
  const raw: unknown = request;

  try {
    if (raw === null || typeof raw !== 'object' || (raw as { kind?: unknown }).kind !== 'highlight') {
      // 形状都不对，连 id 都取不到。回一个 id 为 -1 的错误包让主线程能收尾。
      return { kind: 'highlight:error', id: -1, message: '请求形状不对（不是 highlight 请求）' };
    }

    const valid = raw as HighlightRequest;
    const result = registry.highlight(valid.source, valid.language);
    return { kind: 'highlight:ok', id: valid.id, result };
  } catch (error) {
    // `registry.highlight` 自己承诺不抛；这里是最后一道保险（比如 registry 是假对象）。
    const message = error instanceof Error ? error.message : String(error);
    return { kind: 'highlight:error', id: readId(raw), message };
  }
}

/** 尽力从任意值里取出 id；取不到就给 -1。 */
function readId(raw: unknown): number {
  if (raw !== null && typeof raw === 'object') {
    const candidate = (raw as { id?: unknown }).id;
    if (typeof candidate === 'number') {
      return candidate;
    }
  }
  return -1;
}

/** 传输层：把请求送出去、把回包拿回来。Worker 由应用层注入（便于测试换成替身）。 */
export interface HighlightTransport {
  post(request: HighlightRequest): void;
  /** 订阅回包。返回取消订阅函数。 */
  subscribe(handler: (response: HighlightResponse) => void): () => void;
}

/** 高亮客户端。 */
export interface HighlightClient {
  /**
   * 请求高亮。**永不 reject** —— 失败一律降级为纯文本。
   */
  highlight(language: string, source: string): Promise<HighlightResult>;
  /** 当前挂起的请求数（用于测试与"退出前等干净"）。 */
  pending(): number;
  /** 拆掉订阅、清掉定时器。虚拟化会频繁建/拆，漏一个就是一条泄漏。 */
  dispose(): void;
}

/** 客户端配置。 */
export interface HighlightClientOptions {
  /** 超时（ms）。到点没回包就本地降级。默认 3000。 */
  readonly timeoutMs?: number;
  /** 注入时钟（测试用）。只接管**本模块自己**那个定时器。 */
  readonly setTimeoutFn?: typeof setTimeout;
  readonly clearTimeoutFn?: typeof clearTimeout;
}

const DEFAULT_TIMEOUT_MS = 3000;

interface Pending {
  readonly language: string;
  readonly source: string;
  resolve(result: HighlightResult): void;
  readonly timer: unknown;
}

/**
 * 建一个高亮客户端。
 *
 * 每一次失败都收敛到 `plainResult(language, source, <原因>)` —— 于是上层
 * （UI / 上报）能区分"本来就该是纯文本"与"高亮挂了"，而不是只看到一个
 * 长得一样的纯文本结果。
 */
export function createHighlightClient(
  transport: HighlightTransport,
  options: HighlightClientOptions = {},
): HighlightClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const scheduleTimeout = options.setTimeoutFn ?? setTimeout;
  const cancelTimeout = options.clearTimeoutFn ?? clearTimeout;

  const pending = new Map<number, Pending>();
  let nextId = 1;
  let disposed = false;

  /** 收尾一条待决请求：解绑、清定时器、resolve。 */
  function settle(id: number, result: HighlightResult): void {
    const entry = pending.get(id);
    if (entry === undefined) {
      return;
    }
    pending.delete(id);
    cancelTimeout(entry.timer as ReturnType<typeof setTimeout>);
    entry.resolve(result);
  }

  const unsubscribe = transport.subscribe((incoming) => {
    if (disposed) {
      return;
    }

    // 先把回包落到 `unknown` 视图再校验。理由与 `respondToHighlight` 里那段相同：
    // 直接按 `HighlightResponse` 处理的话，两个 `kind` 分支走完 TS 会把类型收窄成
    // `never`，于是"未知 kind"那条兜底分支在类型上成了死代码 —— 但它在运行时
    // **真的会被走到**（别的版本、别的 Worker、上游改过协议）。校验必须是运行时
    // 的，不能交给类型系统。
    const response = incoming as unknown as { kind?: unknown; id?: unknown; result?: unknown; message?: unknown };

    if (response === null || typeof response !== 'object') {
      return;
    }
    // ⚠️ 关键：**按 id 认领**。id 对不上就丢掉，绝不"那就给最早那条吧" ——
    // 那正是"块 B 的高亮渲染到块 A" 的成因（见头注）。
    const id = response.id;
    if (typeof id !== 'number') {
      return;
    }
    const entry = pending.get(id);
    if (entry === undefined) {
      return;
    }

    if (response.kind === 'highlight:ok') {
      const result = response.result as HighlightResult | undefined;
      // 回包形状也得校验：畸形回包若直接被 resolve，UI 会拿到 undefined.tokens，
      // 崩在渲染层 —— 而那里离故障源头已经很远了。
      if (
        result === null ||
        result === undefined ||
        typeof result !== 'object' ||
        !Array.isArray(result.tokens) ||
        typeof result.language !== 'string'
      ) {
        settle(id, plainResult(entry.language, entry.source, 'malformed-response'));
        return;
      }
      settle(id, result);
      return;
    }

    if (response.kind === 'highlight:error') {
      settle(id, plainResult(entry.language, entry.source, `worker-error: ${String(response.message)}`));
      return;
    }

    settle(id, plainResult(entry.language, entry.source, 'unknown-response'));
  });

  return {
    highlight(language, source) {
      if (disposed) {
        // dispose 之后还在用属于调用方的 bug；但也不许抛 —— 降级即可。
        return Promise.resolve(plainResult(language, source, 'client-disposed'));
      }

      return new Promise<HighlightResult>((resolve) => {
        const id = nextId;
        nextId += 1;

        const timer = scheduleTimeout(() => {
          settle(id, plainResult(language, source, 'timeout'));
        }, timeoutMs);

        pending.set(id, { language, source, resolve, timer });

        try {
          transport.post({ kind: 'highlight', id, language, source });
        } catch (error) {
          // post 抛错（Worker 已经被 kill、消息通道关闭）→ 立刻本地降级。
          const message = error instanceof Error ? error.message : String(error);
          settle(id, plainResult(language, source, `transport-threw: ${message}`));
        }
      });
    },
    pending() {
      return pending.size;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubscribe();
      // 挂起的请求全部就地降级 —— 不许留下永不 resolve 的 Promise
      // （那会让"等所有高亮完成"之类的逻辑永远等下去）。
      for (const [id, entry] of [...pending.entries()]) {
        settle(id, plainResult(entry.language, entry.source, 'client-disposed'));
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Worker 侧
// ---------------------------------------------------------------------------

/**
 * Worker 侧的作用域：只要 `postMessage` 与 `addEventListener('message', …)`。
 *
 * 刻意**不写成** `DedicatedWorkerGlobalScope`：那需要 `lib: ["WebWorker"]`，
 * 而这个包（以及应用层）都在 DOM lib 下编译，两者一起引会打架。结构类型让
 * "真的 worker 全局对象"与"测试里那个记流水的小对象"都能传进来。
 */
export interface HighlightWorkerScope {
  postMessage(message: HighlightResponse): void;
  addEventListener(type: 'message', handler: (event: { readonly data: unknown }) => void): void;
}

/**
 * 把 Worker 侧接起来：**来一条消息 → 算 → 回一条**。这就是"真 Worker 的入口"。
 *
 * 三件事值得写下来：
 *
 * 1. **`event.data` 原样喂给 `respondToHighlight`，这里不做任何校验。** 跨边界过来的
 *    东西在类型系统里不受约束，而校验**只有一处**（`respondToHighlight` 里那段
 *    `kind !== 'highlight'` 的运行时检查）。在这里再判一遍 = 多一个没人守着的实现，
 *    而且两份判据一旦分叉，表现是"某类请求静默没有回包"。
 * 2. **不给 `postMessage` 套 try。** `respondToHighlight` 承诺不抛，所以这里唯一可能
 *    抛的是 `postMessage` 本身（通道已关）。那种情况下没有任何补救动作可做，而
 *    "吞掉它"只会让主线程去等一个永远不会来的回包 —— 让它把 Worker 打挂、由
 *    `onError` 走整只降级，反而是有出路的那条路。
 * 3. **不返回退订函数。** Worker 的监听活到 Worker 结束，返回一个"什么都不做"的
 *    退订函数是**撒谎**（调用方会以为卸掉了）。真需要卸的时候给
 *    `HighlightWorkerScope` 加上 `removeEventListener` 再返回，别先占个位。
 */
export function installHighlightWorker(
  scope: HighlightWorkerScope,
  registry: HighlightRegistry,
): void {
  scope.addEventListener('message', (event: { readonly data: unknown }): void => {
    scope.postMessage(respondToHighlight(event.data as HighlightRequest, registry));
  });
}

// ---------------------------------------------------------------------------
// 主线程就地算的那条传输（降级目的地）
// ---------------------------------------------------------------------------

/**
 * 一条**同步**的传输：`post` 进来就地算完、就地投给订阅者。
 *
 * 这就是池的 `fallback`（"主线程执行路径"）在应用层的实现：Worker 通道不可用时，
 * 请求走它，于是**结果还是真的高亮**，不是纯文本。
 *
 * ## 为什么同步，而不是"排进 microtask"
 *
 * 异步投递会多出一拍，而那一拍是**纯风险**：客户端已经 `pending.set` 了这条请求，
 * 中间任何一次 `dispose` 都能让它降级成纯文本。同步投递让这条路径的语义最简单 ——
 * `post()` 返回时，那条 Promise 已经 settle 了。
 *
 * 这条性质有断言守着（`transport.post(req)` 之后**不 await** 就能看到订阅者被调过），
 * 因为它是"看不出来"的那一类：改成 `queueMicrotask` 之后所有用例照旧全绿，
 * 只有 `dispose` 与它抢跑时才会露出来。
 *
 * ⚠️ 代价写在这里：主线程高亮是**阻塞**的，一大段代码会卡住这一帧。这是降级路径
 * 应有的代价（方案 §4.6 要的是"宁可慢，不能白屏"），不是可以顺手优化的地方。
 */
export function createDirectTransport(registry: HighlightRegistry): HighlightTransport {
  const subscribers = new Set<(response: HighlightResponse) => void>();

  return {
    post(request) {
      const response = respondToHighlight(request, registry);
      // 快照再遍历：**这一轮装了几个就发几个**。回调里退订（自己或别人）都不改变
      // 本轮名单 —— `Set` 的活遍历会在"删掉还没访问到的那个"时静默少发一条，
      // 症状是"某几块代码永远不高亮"，而没有任何报错。
      for (const handler of [...subscribers]) {
        handler(response);
      }
    },
    subscribe(handler) {
      subscribers.add(handler);
      return () => {
        subscribers.delete(handler);
      };
    },
  };
}
