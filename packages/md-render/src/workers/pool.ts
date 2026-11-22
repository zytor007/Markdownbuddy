/**
 * Worker 池 —— 把若干只 Worker 当成**一条** `HighlightTransport` 来用。
 *
 * ## 这一层的位置
 *
 * ```text
 * createHighlightClient(pool.transport)      ← 单请求：id 认领 / 超时 / 畸形回包
 *                 │
 *          WorkerPool（本文件）                ← 池：选 Worker / 看门狗 / 崩溃路由 / 熔断
 *                 │
 *      PoolWorker[]（应用层 spawn）  fallback（主线程）
 * ```
 *
 * 分成这两层是刻意的：**id 认领只有一处实现**（`worker-protocol.ts`），池这边完全不碰
 * "这个回包是哪一条请求的"；池只回答"这条请求该送去哪儿、什么时候算它没救了"。
 * 池自己也**不建** Worker —— `spawn` 由应用层注入，测试给替身。
 *
 * ## 降级铁律（方案 §4.6）
 *
 * > Worker 崩溃必须 100% 降级回主线程执行。宁可慢，不能白屏。
 *
 * 所以 `fallback` 是**必填**的，而且池里每一条"送不出去"的路径都指向它：
 * 熔断 / 没有存活 Worker / 池大小为 0 / Worker 崩溃 / 看门狗到点 / `post` 抛错。
 * 没有一条路径会**丢掉**请求 —— 丢一条就是那个 Promise 永远不 resolve。
 *
 * ## 八条静默失效，每条都有断言
 *
 * 1. **Worker 崩溃时它在途的请求必须全部有着落。** 只处理"最后那一条"是错的写法，
 *    症状是文档里某几块代码**永远停在源码**（其余都正常），没报错。
 * 2. **看门狗到点要真的杀 Worker。** 方案写的是"单任务超过 5s 直接杀 Worker 转主线程"
 *    —— 只降级那一条、把 Worker 留着，它会继续吃掉后面所有任务（每一条都等 5s）。
 * 3. **熔断期间新请求直接走主线程，不排队。** 排队 = 界面停住等一个已知坏掉的通道。
 * 4. **失败按"Worker 死亡"记一次，不按请求记。** 一次崩溃带 20 条在途，按请求记会
 *    20 次失败 —— 阈值再小也一次就打穿，退避直接顶到上限。
 * 5. **`dispose` 时在途请求就地收尾。** 漏了就是永不 resolve 的 Promise。
 * 6. **主线程那条路的回包也要转发。** 池是"一条 transport"，降级出去的请求如果它的
 *    回包没人转给订阅者，客户端就只能等自己的超时 —— 界面照常、只是白等一轮。
 * 7. **半开探测必须落在某只 Worker 上。** 池空时若一律按"没 Worker ⇒ 走主线程"处理，
 *    那唯一一个探测名额就**没人上报结果** —— 熔断器永远停在 `half-open`：既不恢复
 *    也不放行，池子也永远补不回来（见下面"谁来决定重建"一节）。
 * 8. **崩溃之后要把池补回来。** 只降级不重建的话，一次崩溃就让整个会话永久跑在主线程上
 *    —— 方案要的是"退一步可用"，不是"退一步就再也回不去"。
 *
 * ## 一个刻意不做的东西：队列
 *
 * 池里**没有任务队列**，也没有"每个 Worker 最多几个在途"的上限。理由是
 * `postMessage` 本身不阻塞，真 Worker 内部自己就有消息队列 —— 池再加一层队列只会
 * 引入"排队中的请求在 Worker 死掉时怎么办"这一整类新状态。负载均衡靠
 * **选在途最少的 Worker**（并列时取下标最小的那个，保证可测）。
 *
 * ⚠️ 代价要写在这里：如果某个 Worker 因为积压而普遍超过看门狗，会被误判成"死了"。
 * 4 只 Worker 平均分摊、看门狗 5s，正常文档够用；真出现这种情况的正确修法是
 * 调大 `watchdogMs`，**不是**把看门狗去掉。
 *
 * ## 谁来决定重建（头注第 7 / 8 条）
 *
 * "池被打空"恰恰是熔断最典型的前置状态（崩溃正是触发熔断的原因），所以下面这件事
 * **不是边角情形，是主路径**：池空了，还得有人把通道重建起来，否则一次崩溃就等于
 * 这个会话永久降级。承担这个决定的是熔断器 —— 它的冷却就是"什么时候可以再试"的时钟：
 *
 * ```text
 * 池空 + 熔断说"还不行"   → 走主线程，**不消耗**探测名额，安静等冷却
 * 池空 + 熔断说"可以试了" → 这一次请求**就是探测** ⇒ 用它驱动 `refill()`
 *                        → 补出来的 Worker 接住这条请求
 *                        → 回包 / 报错 / 看门狗 三条路都能给熔断器上报结果
 * ```
 *
 * 最后一步是全部意义所在：**领走探测名额的那条请求，永远写在某只 Worker 的账上。**
 * 少了这条不变式，一次崩溃之后熔断器会卡在 `half-open` 再也出不来 —— 不恢复、
 * 不放行、池子也不补，而且**没有任何报错**。
 */

import type {
  HighlightRequest,
  HighlightResponse,
  HighlightTransport,
} from '../code/worker-protocol.ts';
import {
  createCircuitBreaker,
  type CircuitBreaker,
  type CircuitOptions,
  type CircuitSnapshot,
} from './circuit.ts';

/**
 * 单任务看门狗（ms）—— 方案 §4.6 的"单任务超过 5s 直接杀 Worker 转主线程"。
 *
 * ⚠️ **必须小于客户端自己的 `timeoutMs`**。反过来的话客户端会先降级成纯文本，
 * 主线程补回来的真高亮结果因为 id 已收尾而被**丢弃** —— 界面照常、只是永远不高亮。
 * 这个顺序由 `compose.ts` 在组装时强制，别在这里放宽。
 */
export const POOL_WATCHDOG_MS = 5000;

/** 池大小的上限（方案 §4.6：`min(4, hardwareConcurrency)`）。 */
export const MAX_POOL_SIZE = 4;

/**
 * 看门狗时长的守卫：有限且 > 0；否则回落 `POOL_WATCHDOG_MS`。
 *
 * ⚠️ **导出**它（而不是让组装层照着 `watchdogMs` 自己再算一遍）是为了"只能一份真源"：
 * `compose.ts` 要用**实际生效的**看门狗去算客户端超时。各算一遍的话，
 * 配置里写了个非法值时两边会算出不同的顺序 —— 而那正是"永远不高亮"的成因。
 */
export function resolveWatchdogMs(value?: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return POOL_WATCHDOG_MS;
  }
  return value;
}

/**
 * 由 `navigator.hardwareConcurrency` 定池大小。
 *
 * 拿不到（`undefined`）或拿到非法值（`0` / 负数 / 非整数）时回落 **1** ——
 * 这一侧是"不知道就别猜"：在一台可能是单核的机器上开 4 只 Worker 是净损失，
 * 而少开只是慢一点（慢有主线程兜着）。
 */
export function resolvePoolSize(hardwareConcurrency?: number): number {
  if (
    hardwareConcurrency === undefined ||
    !Number.isInteger(hardwareConcurrency) ||
    hardwareConcurrency < 1
  ) {
    return 1;
  }
  return Math.min(MAX_POOL_SIZE, hardwareConcurrency);
}

/** 池里一只 Worker 的接缝。应用层给真的（`new Worker(...)`），测试给替身。 */
export interface PoolWorker extends HighlightTransport {
  /**
   * 杀掉这只 Worker。**必须幂等**：看门狗与崩溃通知可能先后到达同一条路径。
   */
  terminate(): void;
  /**
   * 订阅 Worker **级**错误（`onerror` / `onmessageerror`）。
   *
   * 与"某一条请求失败"是两件事：这里报的是"这只 Worker 整个不可用了"，
   * 它拿不到 `id`，所以只能按"整只死亡"处理（见头注第 1 条）。返回取消订阅函数。
   */
  onError(handler: (message: string) => void): () => void;
}

/** 池的配置。 */
export interface PoolOptions {
  /**
   * 造一只 Worker。返回 `null` 表示造不出来（环境不支持 / 被 CSP 拦）——
   * 那是**合法的一侧**，池会把活交给 `fallback`，不是错误。
   */
  readonly spawn: () => PoolWorker | null;
  /** 目标大小。默认 `resolvePoolSize()`。`0` 是**合法**的（"整池禁用"，全走主线程）。 */
  readonly size?: number;
  /** 首次派发或显式重试时才建池。默认在构造时建立。 */
  readonly deferWorkers?: boolean;
  /**
   * 主线程执行路径。**必填** —— 少了它就是"Worker 挂了就白屏"（方案 §4.6 明令禁止）。
   */
  readonly fallback: HighlightTransport;
  /**
   * 看门狗（ms）。默认 `POOL_WATCHDOG_MS`（5000）。
   *
   * ⚠️ 非法值（含 `Infinity`）一律回落默认 —— **不提供"关掉看门狗"这个选项**：
   * 关掉之后一只卡死的 Worker 会把后面的任务全堵在上面，那正是方案禁止的形态。
   */
  readonly watchdogMs?: number;
  readonly circuit?: CircuitOptions;
  /** 注入时钟（熔断器用）。默认 `Date.now`。 */
  readonly nowFn?: () => number;
  /** 注入定时器（测试用）。只接管**本模块自己**那几只。 */
  readonly setTimeoutFn?: typeof setTimeout;
  readonly clearTimeoutFn?: typeof clearTimeout;
}

/** 池的状态（"状态栏静默标记"的接缝）。 */
export interface PoolStatus {
  /** 目标大小。 */
  readonly size: number;
  /** 当前存活的 Worker 数。 */
  readonly live: number;
  /** 还等着回包的请求数（Worker 与主线程两条路都算）。 */
  readonly inflight: number;
  readonly circuit: CircuitSnapshot;
  /**
   * 此刻 Worker 通道**不可用** —— 界面据此显示"已降级为主线程高亮"。
   *
   * 判据是"熔断打开"或"一只存活的 Worker 都没有（而目标大小 > 0）"。
   * `half-open` **不算**降级：那是一个探测正在飞。
   */
  readonly degraded: boolean;
  /** 降级原因（`degraded` 为假时是 `null`）。 */
  readonly degradedReason: string | null;
}

/** Worker 池。 */
export interface WorkerPool {
  /** 给 `createHighlightClient` 用的传输层。 */
  readonly transport: HighlightTransport;
  status(): PoolStatus;
  /**
   * 人工复活：复位熔断、把池补满。用户点"重试"时用。
   *
   * 存活的 Worker **不动**（它们是好的，重建等于白扔刚热起来的语法表）。
   */
  revive(): void;
  /** 拆掉全部：杀 Worker、清定时器、在途请求就地收尾。 */
  dispose(): void;
}

interface WorkerEntry {
  readonly worker: PoolWorker;
  /** 这只 Worker 上还在飞的请求 id。 */
  readonly inflight: Set<number>;
  /** 摘掉错误订阅 —— 死亡或 `dispose` 时调一次。 */
  unsubscribeError: () => void;
  /** 摘掉回包订阅 —— 同上。 */
  unsubscribeResponse: () => void;
  dead: boolean;
}

interface Pending {
  readonly id: number;
  readonly language: string;
  readonly source: string;
  /** 当前在哪只 Worker 上；`null` = 已经转主线程（或一开始就走了主线程）。 */
  worker: WorkerEntry | null;
  /** 看门狗的定时器；不在 Worker 上时是 `null`。 */
  timer: unknown;
}

/**
 * 池大小的守卫：合法的 `[0, MAX_POOL_SIZE]` 整数原样用，其余回落 `resolvePoolSize()`。
 *
 * `0` 是**合法**值（"整池禁用"）—— 与视口的 `buffer: 0` 同一立场：一个能明确表达的
 * 需求不该被当成非法输入吞掉。
 */
function resolveSize(value: number | undefined, hardwareConcurrency?: number): number {
  if (value === undefined) {
    return resolvePoolSize(hardwareConcurrency);
  }
  if (!Number.isInteger(value) || value < 0) {
    return resolvePoolSize(hardwareConcurrency);
  }
  return Math.min(MAX_POOL_SIZE, value);
}

/**
 * 建一个池。
 *
 * `hardwareConcurrency` 只在 `size` 未给时用得上（走 `resolvePoolSize`）。
 */
export function createWorkerPool(options: PoolOptions, hardwareConcurrency?: number): WorkerPool {
  const size = resolveSize(options.size, hardwareConcurrency);
  // 与 `compose.ts` 用**同一个**守卫算生效值：配置非法时两边必须落到同一个数上。
  const watchdogMs = resolveWatchdogMs(options.watchdogMs);
  const scheduleTimeout = options.setTimeoutFn ?? setTimeout;
  const cancelTimeout = options.clearTimeoutFn ?? clearTimeout;
  const now = (): number => (options.nowFn ?? Date.now)();

  const circuit: CircuitBreaker = createCircuitBreaker(options.circuit);

  const workers: WorkerEntry[] = [];
  const pending = new Map<number, Pending>();
  const subscribers = new Set<(response: HighlightResponse) => void>();

  let disposed = false;
  let attemptedSpawn = false;
  /** 最近一次"为什么走了主线程"，给 `status()` 用。 */
  let lastFallbackReason: string | null = null;
  /**
   * `spawn` 是不是**一次都没成功过**（环境不支持 / CSP 拦死）。
   *
   * 这一个标志的存在理由是省掉一整类无谓的失败：`fill()` 每次都从空池开始，
   * 没有它的话"造不出来的环境"会在**每一条请求**上重试一次 `spawn`（连带抛一次错）。
   * 它与"某只 Worker 死了"是两件事 —— 后者只减不补是 bug（头注第 8 条）。
   */
  let spawnFailed = false;

  /** 把一条回包发给订阅者（`worker-protocol` 那边会做 id 认领）。 */
  function deliver(response: HighlightResponse): void {
    for (const handler of [...subscribers]) {
      handler(response);
    }
  }

  /** 收尾一条请求：清看门狗、从池与 Worker 的账上划掉。**不**管电路计分。 */
  function settle(id: number): void {
    const entry = pending.get(id);
    if (entry === undefined) {
      return;
    }
    pending.delete(id);
    if (entry.timer !== null) {
      cancelTimeout(entry.timer as ReturnType<typeof setTimeout>);
      entry.timer = null;
    }
    entry.worker?.inflight.delete(id);
  }

  /**
   * 把一条请求交给主线程。
   *
   * 这是**唯一的**降级出口，`reason` 只用于诊断与状态栏。
   *
   * ⚠️ 这里**不动熔断器**。降级出去的请求在上面那条"领走探测名额的请求永远写在某只
   * Worker 账上"的契约之外 —— 主线程的成功完全不能证明 Worker 通道好了，拿它去
   * `succeed()` 只会让熔断器在通道依然坏着的时候回到 `closed`。所以能走到这里，
   * 就一定还没有人领过探测名额（见头注第 7 条的顺序）。
   */
  function routeToFallback(entry: Pending, reason: string): void {
    // 已经从 Worker 上撤下来了：关掉看门狗 —— 主线程这条路不需要它，
    // 客户端的 `timeoutMs` 才是那一条的兜底。
    if (entry.timer !== null) {
      cancelTimeout(entry.timer as ReturnType<typeof setTimeout>);
      entry.timer = null;
    }
    entry.worker?.inflight.delete(entry.id);
    entry.worker = null;

    if (reason !== 'pool-disabled') {
      lastFallbackReason = reason;
    }

    const request: HighlightRequest = {
      kind: 'highlight',
      id: entry.id,
      language: entry.language,
      source: entry.source,
    };
    try {
      options.fallback.post(request);
    } catch (error) {
      // 连主线程都送不出去（比如已经 dispose 了）。**不许留悬挂的 Promise** ——
      // 直接回一条错误包，客户端会立刻降级成纯文本。
      const message = error instanceof Error ? error.message : String(error);
      deliver({ kind: 'highlight:error', id: entry.id, message: `fallback-threw: ${message}` });
    }
  }

  /**
   * 一只 Worker 死了：摘掉它、**把它的在途请求全部转主线程**、给熔断器记一次失败。
   *
   * ⚠️ 头注第 1 条与第 4 条都在这个函数里：漏掉在途任何一条 = 那一块代码永远不高亮；
   * 按请求记失败 = 一次崩溃打穿阈值。
   */
  function killWorker(entry: WorkerEntry, reason: string): void {
    if (entry.dead) {
      // ⚠️ 诚实说明：**当前所有调用点都不会重入**（`onError` 的订阅在下面第一行就摘掉了，
      // 看门狗的定时器在 `settle` / `routeToFallback` 里清掉了，`post` 抛错只在派发那一刻
      // 可能发生，而那时 Worker 还活着）。留着它是**代价不对称**：重入一次 = 同一批在途
      // 请求被转两次 = 客户端收到两条错误包并互相覆盖；而守卫本身是一条分支。
      // 突变验证确认删掉它不会有断言变红 —— 所以这里不硬凑用例，只把事实写清楚。
      return;
    }
    entry.dead = true;
    entry.unsubscribeError();
    entry.unsubscribeResponse();

    const index = workers.indexOf(entry);
    if (index >= 0) {
      workers.splice(index, 1);
    }

    const orphans = [...entry.inflight];
    entry.inflight.clear();
    for (const id of orphans) {
      const target = pending.get(id);
      if (target !== undefined) {
        routeToFallback(target, reason);
      }
    }

    // 一次死亡记一次失败（不按在途请求数记）。
    circuit.fail(now());

    try {
      entry.worker.terminate();
    } catch {
      // terminate 抛错不影响已经做完的事：Worker 已经摘掉了。
    }

    // 头注第 8 条：崩一只补一只（熔断 open 时不补，见 `refill`）。
    refill();
  }

  /** 选在途最少的 Worker；并列取下标最小的（**确定性**，否则用例会飘）。 */
  function pickWorker(): WorkerEntry | null {
    let best: WorkerEntry | null = null;
    for (const entry of workers) {
      if (entry.dead) {
        continue;
      }
      if (best === null || entry.inflight.size < best.inflight.size) {
        best = entry;
      }
    }
    return best;
  }

  /**
   * 接上一只 Worker 的两条通道：**回包**（按 id 认领、给熔断器记分）与**错误**（整只死亡）。
   *
   * 回包与错误必须**在造出来的那一刻**接上，且只接一次 —— `revive()` 之后又走
   * `spawnWorker`，重复接会让同一条回包被投递两次（客户端那边表现成"随机某一块
   * 高亮结果被覆盖"）。
   */
  function attachWorker(entry: WorkerEntry): void {
    entry.unsubscribeError = entry.worker.onError((message) => {
      killWorker(entry, `worker-error: ${message}`);
    });

    entry.unsubscribeResponse = entry.worker.subscribe((response) => {
      if (entry.dead || disposed) {
        return;
      }
      const target = pending.get(response.id);
      if (target === undefined || target.worker !== entry) {
        // 不是这只 Worker 的活（已经转主线程 / 陈旧回包）。**仍然要转发** ——
        // 客户端靠 id 认领来丢弃它，池不做第二遍判断。
        deliver(response);
        return;
      }

      settle(response.id);
      if (response.kind === 'highlight:ok') {
        circuit.succeed();
      } else {
        // Worker 自己报的失败（拿得到 id）也算一次失败：它与"整只死亡"是两回事，
        // 但都说明这条通道不可信。
        circuit.fail(now());
      }
      deliver(response);
    });
  }

  /** 造一只 Worker 并接上两条通道。造不出来返回 `null`。 */
  function spawnWorker(): WorkerEntry | null {
    let worker: PoolWorker | null = null;
    try {
      worker = options.spawn();
    } catch {
      // `new Worker(...)` 会抛（脚本 404 / CSP / 环境不支持）。这是**降级的一侧**，
      // 不是错误：池会把活交给主线程。
      worker = null;
    }
    if (worker === null) {
      return null;
    }

    const entry: WorkerEntry = {
      worker,
      inflight: new Set<number>(),
      unsubscribeError: () => {},
      unsubscribeResponse: () => {},
      dead: false,
    };
    // ⚠️ 必须**原地**填两个退订函数并返回同一个对象：spread 出副本的话，
    // 错误回调闭包里那只 `entry` 与 `workers` 数组里那只不是同一个，
    // `workers.indexOf(entry)` 会返回 -1（Worker 摘不掉、越死越多）。
    attachWorker(entry);
    return entry;
  }

  /** 补满到目标大小。 */
  function fill(): void {
    attemptedSpawn = true;
    for (let index = workers.length; index < size; index += 1) {
      const entry = spawnWorker();
      if (entry === null) {
        // 造不出来就别再试了（`refill` 会看 `spawnFailed`）。
        spawnFailed = true;
        lastFallbackReason = 'spawn-failed';
        return;
      }
      workers.push(entry);
    }
    // 补满了 ⇒ 这个环境造得出来。清掉标志，让下次崩溃之后还能补。
    spawnFailed = false;
  }

  /**
   * 崩了之后补位。**两道闸门**，都不是可选的：
   *
   * * **熔断 `open` 时不补** —— 那正是"补了也立刻被打崩"的状态，补位只会变成
   *   `spawn` / `terminate` 的抖动循环，还把退避期该有的安静破坏掉。
   * * **`spawn` 从来没成功过时不补** —— 环境不支持就是一直不支持（见 `spawnFailed`）。
   *
   * 顺带说明它与派发路径里那次 `allow()` 为什么不打架：`allow()` 返回真时状态只会是
   * `closed` 或刚转成的 `half-open`，**绝不会是 `open`** —— 所以"先问熔断器、再 refill"
   * 这个顺序是自洽的：熔断说可以试，下面这一行就一定放行。
   */
  function refill(): void {
    if (disposed || size === 0 || spawnFailed || workers.length >= size) {
      return;
    }
    if (circuit.snapshot(now()).state === 'open') {
      return;
    }
    fill();
  }

  const transport: HighlightTransport = {
    post(request) {
      if (disposed) {
        // dispose 之后还在用属于调用方的 bug；但不许让 Promise 挂着 —— 回一条错误包。
        deliver({ kind: 'highlight:error', id: request.id, message: 'pool-disposed' });
        return;
      }

      const entry: Pending = {
        id: request.id,
        language: request.language,
        source: request.source,
        worker: null,
        timer: null,
      };
      pending.set(request.id, entry);

      if (size === 0) {
        routeToFallback(entry, 'pool-disabled');
        return;
      }

      let target = pickWorker();

      if (target !== null) {
        // 常规路径。熔断器说了算。`allow()` 有副作用（半开时会领走唯一那一个探测
        // 名额），所以**一条请求只问一次**，问到的答案就用在这一次派发上。
        //
        // `target` 已经存在 ⇒ 领走名额的这条请求**必定**写在 `target` 的账上，
        // 于是回包（`attachWorker`）/ 报错 / 看门狗（`killWorker`）三条路都有人上报。
        if (!circuit.allow(now())) {
          routeToFallback(entry, `circuit-${circuit.snapshot(now()).state}`);
          return;
        }
      } else {
        // 池被打空了（全都崩过，而 `killWorker` 的补位在 open 时被挡住）。
        //
        // ⚠️ 这一支**必须**先问熔断器 —— 不是顺序问题，是语义问题："要不要重建这条
        // 通道"正是熔断器在管的决定，而且它的冷却就是"什么时候可以再试"的那个时钟：
        //
        //   * 说不行（open 且冷却未到）→ 安静地走主线程，**不消耗**探测名额；
        //   * 说行（closed，或者 open 刚转成 half-open）→ 这一条**就是探测**
        //     ⇒ 探测必须用来驱动重建。若在这里就转主线程，探测走了主线程、
        //       没有任何人会向上报结果，熔断器**永远停在 half-open**：既不恢复
        //       也不放行，连池子也永远补不回来（头注第 7 条）。
        if (!circuit.allow(now())) {
          routeToFallback(entry, `circuit-${circuit.snapshot(now()).state}`);
          return;
        }

        refill();
        target = pickWorker();
        if (target === null) {
          // 熔断允许了、还是造不出 Worker（环境不支持 / CSP）。这是一次**通道故障**，
          // 不是"还没反应" —— 把刚才领走的那次探测交代掉，别让它挂在那儿。
          circuit.fail(now());
          // 诊断要说根因：`spawn` 造不出来时"没有可用 Worker"只是症状。
          routeToFallback(entry, spawnFailed ? 'spawn-failed' : 'no-live-worker');
          return;
        }
      }

      entry.worker = target;
      target.inflight.add(request.id);

      // 看门狗：到点**杀 Worker**（方案 §4.6），不只是降级这一条。
      entry.timer = scheduleTimeout(() => {
        entry.timer = null;
        const current = pending.get(request.id);
        if (current === undefined || current.worker !== target) {
          // 已经收尾 / 已经转走了 —— 这个定时器是陈旧的那一只。
          return;
        }
        killWorker(target, 'watchdog');
      }, watchdogMs);

      try {
        target.worker.post(request);
      } catch (error) {
        // 通道已经关了（Worker 被外部 kill / 结构化克隆失败）。整只按死亡处理：
        // 同 Worker 上其他在途请求也要一起有着落。
        const message = error instanceof Error ? error.message : String(error);
        killWorker(target, `post-threw: ${message}`);
      }
    },

    subscribe(handler) {
      subscribers.add(handler);
      return () => {
        subscribers.delete(handler);
      };
    },
  };

  // 主线程那条路的回包（头注第 6 条）。**必须接**：降级出去的请求如果回包没人转，
  // 客户端只能等自己的超时，而它算出来的真高亮结果最后会被自己丢掉。
  //
  // 这里也不上报熔断器（理由见 `routeToFallback`）。
  options.fallback.subscribe((response) => {
    if (disposed) {
      return;
    }
    settle(response.id);
    deliver(response);
  });

  if (!options.deferWorkers) {
    fill();
  }

  return {
    transport,

    status() {
      const snapshot = circuit.snapshot(now());
      const unavailable = size > 0 && workers.length === 0 && (attemptedSpawn || disposed);
      const degraded = snapshot.state === 'open' || unavailable;
      const reason = degraded
        ? snapshot.state === 'open'
          ? 'circuit-open'
          : (lastFallbackReason ?? 'no-live-worker')
        : null;
      return {
        size,
        live: workers.length,
        inflight: pending.size,
        circuit: snapshot,
        degraded,
        degradedReason: reason,
      };
    },

    revive() {
      if (disposed) {
        return;
      }
      circuit.reset();
      lastFallbackReason = null;
      // 用户点了"重试"⇒ 环境不支持这个判断也该重新问一次（他可能刚改了 CSP）。
      spawnFailed = false;
      // 存活的 Worker 不动（`fill` 只补到目标大小）。
      fill();
    },

    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;

      // 在途请求就地收尾（头注第 5 条）。用错误包而不是静默丢弃：客户端会立刻
      // 降级成纯文本，而不是等它自己的超时。
      for (const id of [...pending.keys()]) {
        settle(id);
        deliver({ kind: 'highlight:error', id, message: 'pool-disposed' });
      }

      subscribers.clear();

      for (const entry of workers) {
        entry.dead = true;
        entry.unsubscribeError();
        entry.unsubscribeResponse();
        try {
          entry.worker.terminate();
        } catch {
          // 同上：terminate 抛错不影响拆干净。
        }
      }
      workers.length = 0;
    },
  };
}
