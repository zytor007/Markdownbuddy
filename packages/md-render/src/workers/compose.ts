/**
 * 组装层 —— 把"池"与"客户端"接成一个可以直接用的高亮入口。
 *
 * ## 这个文件存在的唯一理由：**顺序**
 *
 * 池有一个看门狗（`POOL_WATCHDOG_MS`，5s），客户端有一个超时（默认 3s）。这两个数
 * 不只是"都得有"，它们**必须满足一个不等关系**：
 *
 * ```text
 * 看门狗  <  客户端超时
 * ```
 *
 * 反过来的症状非常隐蔽，值得写下来：
 *
 * ```text
 * 客户端先超时 → 它把这条请求收尾成纯文本，并从 pending 里划掉
 *              → 池子的看门狗随后才醒，把 Worker 杀掉、把请求转主线程
 *              → 主线程算出**真结果**、回包也到了客户端
 *              → 但那个 id 早已收尾 ⇒ 回包按 id 认领时被**丢弃**
 * 结果：界面一切正常、不报错，只是那几块代码**永远**保持纯文本。
 * ```
 *
 * 而且它是**间歇性**的：只在 Worker 真的卡住时出现。所以不能靠"我们记得这个顺序"——
 * 它必须由代码强制。做法是**不让调用方传客户端的超时**：超时由
 * `resolveClientTimeoutMs(生效的看门狗)` 算出来，而"生效的看门狗"用的就是
 * `pool.ts` 里那个守卫（`resolveWatchdogMs`），两边不可能算出不同的顺序。
 *
 * ## 另一件必须一起做的事：**两只定时器要共用同一个注入点**
 *
 * 看门狗与客户端超时都排定时器。测试要能验证"谁先醒"，就得让两者走同一个时钟 ——
 * 所以 `setTimeoutFn` / `clearTimeoutFn` 会**同时**传给池与客户端。生产上两者都是
 * 全局 `setTimeout`，无差别；测试上差别就是"能不能把这条顺序断言出来"。
 */

import {
  createHighlightClient,
  type HighlightClient,
} from '../code/worker-protocol.ts';
import {
  createWorkerPool,
  resolveWatchdogMs,
  type PoolOptions,
  type PoolStatus,
  type WorkerPool,
} from './pool.ts';

/**
 * 客户端超时相对看门狗的余量（ms）。
 *
 * 取 1s 是"够宽松"而不是"够紧"：这条余量只用来兜住**主线程自己也卡住**这种兜底情形，
 * 所以它大一点没有代价（真的走到那一步时用户已经等了 5s 了）。取小了反而危险 ——
 * 主线程高亮一大段代码 + 一次 GC 抖动就可能顶到边界，于是又回到上面那个"结果被丢弃"。
 */
export const CLIENT_TIMEOUT_MARGIN_MS = 1000;

/**
 * 由**生效的**看门狗时长算出客户端超时。恒满足 `结果 > 看门狗`。
 *
 * 传 `undefined`（或非法值）时按 `POOL_WATCHDOG_MS` 算 —— 走的是与池**同一个**守卫，
 * 所以"配置写错"也不会把两者的顺序搞反。
 */
export function resolveClientTimeoutMs(watchdogMs?: number): number {
  return resolveWatchdogMs(watchdogMs) + CLIENT_TIMEOUT_MARGIN_MS;
}

/** 组装好的高亮入口。 */
export interface PooledHighlight {
  readonly client: HighlightClient;
  readonly pool: WorkerPool;
  /** 客户端**实际**用的超时（诊断 / 状态栏；恒大于看门狗）。 */
  readonly clientTimeoutMs: number;
  /** 池的状态（"已降级为主线程高亮"这类标记的来源）。 */
  status(): PoolStatus;
  /** 拆掉两层：先池、后客户端（顺序与理由见实现处注释）。 */
  dispose(): void;
}

/**
 * 建一个"池 + 客户端"的高亮入口。
 *
 * 参数就是 `PoolOptions`（**只有一份真源**，这里不再定义一套平行配置）。
 * `hardwareConcurrency` 只在 `size` 未给时用得上。
 */
export function createPooledHighlight(
  options: PoolOptions,
  hardwareConcurrency?: number,
): PooledHighlight {
  const clientTimeoutMs = resolveClientTimeoutMs(options.watchdogMs);

  const pool = createWorkerPool(options, hardwareConcurrency);

  const client = createHighlightClient(pool.transport, {
    timeoutMs: clientTimeoutMs,
    // 与池共用同一个注入点 —— 否则"看门狗先于客户端超时"这条顺序在测试里没法验。
    ...(options.setTimeoutFn === undefined ? {} : { setTimeoutFn: options.setTimeoutFn }),
    ...(options.clearTimeoutFn === undefined ? {} : { clearTimeoutFn: options.clearTimeoutFn }),
  });

  let disposed = false;

  return {
    client,
    pool,
    clientTimeoutMs,
    status: () => pool.status(),
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      // 顺序：**先池、后客户端**。
      //
      // 池先收尾的话，在途请求会拿到一条带上下文的错误包（`pool-disposed`），
      // 而客户端此刻还订阅着 —— 于是那几条 Promise 的降级原因写的是"池被拆了"，
      // 而不是笼统的"客户端被拆了"。反过来先拆客户端的话，池随后收尾时投出的错误包
      // 就没有人认领了（无害，只是诊断信息更差）。
      pool.dispose();
      client.dispose();
    },
  };
}
