/**
 * 高亮链路的**应用层接线** —— 把"真 Worker 池 + 主线程降级"接成一个能用的东西。
 *
 * ```text
 * createHighlightRuntime()
 *   ├── spawn    createWorkerSpawn()      真 new Worker（造不出来就返回 null）
 *   ├── fallback createDirectTransport(PRISM)  主线程就地算（同步、真高亮）
 *   └── 池 + 客户端   md-render 的 createPooledHighlight（T7a，判据全在那边）
 * ```
 *
 * ## 这一层只剩四件事要做，每件都可能静默出错
 *
 * 1. **`spawn` 的两种"造不出来"**：环境没有 `Worker`（Node / 老 WebView）、
 *    `new Worker` 抛错（脚本 404 / CSP）。两条都是**合法的一侧** —— 返回 `null`，
 *    池把活交给 `fallback`，界面照旧。写成"抛出去"的话，症状是应用直接起不来。
 * 2. **`PoolWorker` 的四个方法要接对**（`post` / `subscribe` / `onError` / `terminate`）：
 *    漏掉 `onError` = Worker 崩了池不知道（只有等到看门狗 5s 才发现）；
 *    漏掉 `terminate` = 看门狗"杀了"一个还在跑的 Worker，池越补越多。
 * 3. **回包要**快照**遍历订阅者**：订阅者在回调里退订是合法动作（池的 `settle`
 *    会连锁到这里），直接 `for…of` 一个正在被改的 `Set` 会漏掉后面的订阅者 ——
 *    症状是"某几块代码永远不高亮"，而没有任何报错。
 * 4. **状态快照的引用必须稳定**：`useSyncExternalStore` 要求 `getSnapshot()`
 *    在"没变"时返回**同一个对象**。池的 `status()` 每次都造一个新对象，
 *    直接把它当快照交给 React 会**无限重渲染**（React 会一直认为它变了）。
 *    所以这里把它收成 `HighlightStatus` 并**缓存**，只在真正变化时换引用。
 *
 * ## 什么时候采样，以及一个**已知**的不同步窗口
 *
 * 采样点只有三个：一条高亮走完、`revive()`、`dispose()`。
 *
 * ⚠️ 于是"Worker 在**没有请求在途**时自己崩掉"这件事，状态栏要等到下一次高亮才
 * 反映出来。影响是**标记晚一拍出现**，不影响功能：那条通道坏了之后池会把活交给
 * 主线程，界面照旧；而"熔断打开"（连续失败 3 次）必然由请求驱动，那几条请求
 * 各自都会采样一次。要让标记严格实时，得让池在状态变化时回调 —— 那是给
 * `workers/` 加一层订阅，属于 T7a 那三层的接口变更，不在这一批里。
 *
 * ## 池是**模块级单例**，而且故意是**饿汉式**的
 *
 * 与 `MATH`（`math.ts`）同一个理由：注册表/池每次调用都新建一份，而渲染路径上
 * 每一帧都可能问到它 —— 挂在模块级常量上是零分配的那条路。
 *
 * 代价写清楚：import 这个模块就会真的建 4 只 Worker（各自装一份 Prism）。
 * 桌面端从磁盘加载、不走网络，这点成本小于一次 IPC；而"接线错了要在启动时炸"
 * 这条（见下）要求池必须先于第一条请求存在。
 * 若将来首屏预算吃紧，改法是"打开文档且有代码块时才建池"，代价是
 * `status()` / `revive()` 要能表达"还没开始"这个状态。
 *
 * ## `dispose` 的生产调用者是 HMR，不是用户
 *
 * 应用运行期间这个池**活到进程结束**。但开发时每次热更新都会重新求值本模块 ——
 * 不拆旧的池就会**每次编辑泄漏 4 只 Worker**（它们的 `onmessage` 还挂着，
 * 只是没人再发消息）。所以文件末尾挂了 `import.meta.hot?.dispose`。
 */

import {
  createDirectTransport,
  createPooledHighlight,
  type HighlightResponse,
  type HighlightResult,
  type HighlightSource,
  type HighlightTransport,
  type PoolWorker,
} from '@markdownbuddy/md-render';

import { PRISM } from './prism.ts';

/**
 * 状态栏要的那两个数。
 *
 * ## 为什么**不含** `size` / `live` / `inflight`
 *
 * 这三个字段只在 `pool.status()` 里即时读得到，而界面根本不显示它们。
 * 放进这份"给界面的快照"会带来一个具体的麻烦：快照是**缓存**的（理由见下），
 * 于是每一个字段都要参与"变没变"的比较 —— 而 `size` 一份运行时内恒定、
 * `live` 与 `inflight` 变来变去。留下的结果是：多出若干条**没有任何用例能区分**的
 * 比较分支（它们既不会更正确，也没人能证明它们必要）。
 * 需要诊断时读 `pool.status()`，那是另一条路。
 */
export interface HighlightStatus {
  /** 此刻 Worker 通道不可用 —— 界面据此显示"已降级为主线程高亮"。 */
  readonly degraded: boolean;
  /** 降级原因（`degraded` 为假时是 `null`）。**只用于诊断文案。** */
  readonly degradedReason: string | null;
}

/** 高亮链路。 */
export interface HighlightRuntime extends HighlightSource {
  /**
   * **最近一次采样**的状态快照。引用稳定：没变化时两次调用返回同一个对象
   * （`useSyncExternalStore` 的前提，见文件头第 4 条）。
   */
  status(): HighlightStatus;
  /** 状态**真的**变了才通知。返回取消订阅。 */
  subscribe(listener: () => void): () => void;
  /** 用户点"重试"：复位熔断、把池补满。 */
  revive(): void;
  /** 拆掉整个运行时。**生产上只有 HMR 会调**（见文件头末段）。 */
  dispose(): void;
}

export interface HighlightRuntimeOptions {
  /** 造一只 Worker。默认 `createWorkerSpawn()`。测试给替身。 */
  readonly spawn?: () => PoolWorker | null;
  /** 主线程那条路。默认 `createDirectTransport(PRISM)`。 */
  readonly fallback?: HighlightTransport;
  /** 看门狗（ms）。默认交给池（5000；客户端超时自动 = 看门狗 + 1000）。 */
  readonly watchdogMs?: number;
  /** 宿主核数。默认 `navigator.hardwareConcurrency`；拿不到时池回落 1。 */
  readonly hardwareConcurrency?: number;
  /** 注入时钟 / 定时器（测试用）。池与客户端共用同一组。 */
  readonly nowFn?: () => number;
  readonly setTimeoutFn?: typeof setTimeout;
  readonly clearTimeoutFn?: typeof clearTimeout;
}

/**
 * 把一只真 `Worker` 收成池要的 `PoolWorker`。
 *
 * 三处细节都是有意的：
 *
 * * **`post` 直接转发，不做任何加工。** 池已经把请求造好了；
 *   在这里"顺手再包一层"会让两条路径（Worker / 主线程）的消息形状分叉。
 * * **`error` 与 `messageerror` 都当"整只死亡"上报。** 它们拿不到 `id`，
 *   所以只能整只处理（`pool.ts` 头注第 1 条）。`messageerror` 意味着
 *   结构化克隆失败 —— 这只 Worker 之后收什么都是同样的下场。
 * * **退订函数只摘自己那一个监听**（而不是 `worker.close()` / `terminate()`）：
 *   摘订阅与杀 Worker 是**两件事**，`pool.ts` 把它们分开调（`terminate` 由池决定）。
 */
export function wrapWorker(worker: Worker): PoolWorker {
  const responses = new Set<(response: HighlightResponse) => void>();
  const errors = new Set<(message: string) => void>();

  const failAll = (message: string): void => {
    // 快照：订阅者在回调里退订是合法动作（池里 `killWorker` 的第一件事就是摘订阅）。
    for (const handler of [...errors]) {
      handler(message);
    }
  };

  worker.addEventListener('message', (event: MessageEvent) => {
    for (const handler of [...responses]) {
      handler(event.data as HighlightResponse);
    }
  });
  worker.addEventListener('error', (event: ErrorEvent) => {
    failAll(event.message === '' ? '（Worker 报了错，但事件里没有 message）' : event.message);
  });
  worker.addEventListener('messageerror', () => {
    failAll('回包无法结构化克隆（messageerror）');
  });

  return {
    post(request) {
      worker.postMessage(request);
    },
    subscribe(handler) {
      responses.add(handler);
      return () => {
        responses.delete(handler);
      };
    },
    onError(handler) {
      errors.add(handler);
      return () => {
        errors.delete(handler);
      };
    },
    terminate() {
      worker.terminate();
    },
  };
}

/**
 * 造真 Worker 的那条路。
 *
 * ⚠️ **顺序**：先判环境有没有 `Worker`，再 `try` 构造。两次都可能失败，
 * 而且都是**合法的一侧**（池会把活交给主线程），所以都返回 `null` 而不是抛。
 * 反过来写（把 `typeof Worker === 'undefined'` 放在 `try` 里）也行，
 * 但那样"环境不支持"会被当成"构造抛错"来处理 —— 两者在诊断上是要区分的，
 * 而池那边的 `status().degradedReason` 只报得出"spawn-failed"这一个说法，
 * 所以区分留在这里（返回值的语义完全相同，不额外发明错误码）。
 *
 * `new URL(…, import.meta.url)` + `{ type: 'module' }` 是 Vite 认的那一种写法：
 * 它会把 worker 单独打成一个 chunk，并替它处理 import。写成字符串路径的话
 * 打包基址（`base`）一变就静默 404 —— 而 404 在 Worker 里是一个 `error` 事件，
 * 表现就是"所有代码块都没有颜色"。
 */
export function createWorkerSpawn(): () => PoolWorker | null {
  return () => {
    if (typeof Worker === 'undefined') {
      return null;
    }
    try {
      return wrapWorker(
        new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' }),
      );
    } catch {
      return null;
    }
  };
}

/** 宿主报的核数。拿不到就交给 `resolvePoolSize` 回落 1。 */
function hostHardwareConcurrency(): number | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.hardwareConcurrency;
}

/** 造一个高亮运行时。参数全是可注入的（测试用），生产走默认值。 */
export function createHighlightRuntime(options: HighlightRuntimeOptions = {}): HighlightRuntime {
  const pooled = createPooledHighlight(
    {
      spawn: options.spawn ?? createWorkerSpawn(),
      fallback: options.fallback ?? createDirectTransport(PRISM),
      ...(options.watchdogMs === undefined ? {} : { watchdogMs: options.watchdogMs }),
      ...(options.nowFn === undefined ? {} : { nowFn: options.nowFn }),
      ...(options.setTimeoutFn === undefined ? {} : { setTimeoutFn: options.setTimeoutFn }),
      ...(options.clearTimeoutFn === undefined ? {} : { clearTimeoutFn: options.clearTimeoutFn }),
    },
    options.hardwareConcurrency ?? hostHardwareConcurrency(),
  );

  const listeners = new Set<() => void>();

  /** 读一次池的即时状态，收成界面的形状。 */
  function readStatus(): HighlightStatus {
    const status = pooled.status();
    return { degraded: status.degraded, degradedReason: status.degradedReason };
  }

  /**
   * 快照"变没变"的判据：**只看 `degraded`**。
   *
   * 为什么不多比 `degradedReason`：`degraded` 为假时它恒为 `null`、为真时恒非空，
   * 所以"reason 变而 degraded 不变"只可能是**两种降级原因之间**切换
   * （熔断打开 ↔ 池空）。为那一处多写一条比较的代价是"多一条没有任何用例能
   * 区分它"的分支；收益只是一句诊断文案的新鲜度。
   *
   * ⚠️ 已知且**接受**的一处过期：上面那种切换发生时，`status().degradedReason`
   * 会停在旧原因上直到下一次真正改变 `degraded` 的采样。要最新原因就读
   * `pool.status()`。把它写在这里而不是悄悄留着，是因为"快照可能过期"
   * 与"快照永远新鲜"必须让人一眼看出是哪一个。
   */
  function sameStatus(a: HighlightStatus, b: HighlightStatus): boolean {
    return a.degraded === b.degraded;
  }

  // 先取一次：池在**构造时**就已经 `fill()` 过了，所以"一开始就没 Worker"
  // （环境不支持）在第一条请求之前就是已知状态 —— 状态栏因此可以一进来就显示
  // "已降级为主线程高亮"，而不是等用户滚到第一块代码。
  let snapshot = readStatus();

  function sample(): void {
    const next = readStatus();
    if (sameStatus(next, snapshot)) {
      return;
    }
    snapshot = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  return {
    async highlight(language, source): Promise<HighlightResult> {
      // 客户端承诺永不 reject，所以不需要 try/finally —— 但**采样必须在 await 之后**：
      // 这一条走完时 Worker 的存活与熔断状态可能刚刚变过。
      const result = await pooled.client.highlight(language, source);
      sample();
      return result;
    },

    status() {
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    revive() {
      pooled.pool.revive();
      // `revive()` 的效果是"现在立刻试一次"，所以状态要立刻反映出来 ——
      // 不采样的话那个徽标会一直挂到下一次高亮，用户会以为按钮没起作用。
      sample();
    },

    dispose() {
      // 先清订阅者：拆掉之后不该再有人收到通知（React 那边可能已经卸载了）。
      listeners.clear();
      pooled.dispose();
      // 但快照仍要更新 —— "拆完之后池是空的"是一个**诚实**的状态，
      // 让它停在旧快照上等于对一个已经不存在的东西撒谎。
      sample();
    },
  };
}

/**
 * 应用唯一的高亮运行时。
 *
 * `BLOCKS`（`blocks.ts`）把它的 `highlight` 注入给代码块插件；
 * `StatusBar` 读它的 `status()` / `subscribe()` 显示"已降级为主线程高亮"。
 * 两处用的是**同一个**实例 —— 于是"状态栏说降级了"与"代码走主线程"必然一致。
 */
export const HIGHLIGHT: HighlightRuntime = createHighlightRuntime();

// 开发时每次热更新都会重新求值本模块（`HIGHLIGHT` 随之重建）。
// 不拆旧池就是每次编辑泄漏 4 只 Worker，而它们的 Prism 解析开销也已经付过了。
// 生产构建里 `import.meta.hot` 是 `undefined`，这一段整体消失。
import.meta.hot?.dispose(() => {
  HIGHLIGHT.dispose();
});
