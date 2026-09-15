/**
 * Worker 熔断器 —— **纯状态机**，时间由调用方显式传入。
 *
 * ## 为什么单独成模块，而不是塞在池里
 *
 * 池要碰 `Worker`、定时器、消息通道；熔断只看两件事：**最近连续失败了几次**、
 * **现在几点了**。把它拆出来之后，"什么时候该停止信任 Worker"这条判断可以在裸
 * Node 里逐条断言，而池那边只剩"照着 `allow()` 的回答走"。
 *
 * 时间**不读** `Date.now()`，一律由调用方传 `now`：否则测"退避到点之后要恢复"
 * 就得真的等，而那种测试最后一定会被写成 `sleep(5000)` —— 又慢又不可靠。
 *
 * ## 三个状态
 *
 * ```text
 *            连续失败 ≥ threshold
 *   closed ─────────────────────────▶ open
 *      ▲                               │ 冷却到期（且退避已过）
 *      │ 探测成功                       ▼
 *      └───────────────────────── half-open
 *              探测失败 ──▶ open（退避翻倍，有上限）
 * ```
 *
 * ## 四条静默失效，每条都有断言
 *
 * 1. **连续失败≠累计失败。** 累计的话，一篇文档里偶发的几次失败会慢慢攒够阈值，
 *    于是"从来没连挂过"的 Worker 被熔断 —— 而症状只是"某天开始高亮没了"。
 *    所以成功必须**清零**，而且只在 `half-open` 探测成功时才回到 `closed`。
 * 2. **`open` 期间一个都不放行。** 放行就是"熔断了但还在打" —— 白等一轮超时。
 * 3. **`half-open` 只放一个探测。** 放多个 = 惊群：半开那一刻积压的任务全砸过去，
 *    全挂之后退回 `open`，等于把一次抖动放大成一次雪崩。
 * 4. **退避必须有上限。** 翻倍而没有天花板，跑够久之后 `cooldownMs` 会大到
 *    "这台机器这辈子不会再恢复" —— 与"熔断"这个设计的目的正好相反。
 */

/** 熔断器的三个状态。 */
export type CircuitState = 'closed' | 'open' | 'half-open';

/** 熔断器配置。 */
export interface CircuitOptions {
  /**
   * 连续失败几次之后熔断。必须 ≥ 1 的整数 —— `0` 会让第一次调用**之前**就是
   * `open`（谁都没失败过就被熔断），所以是非法值。
   */
  readonly threshold?: number;
  /** 首次熔断后的冷却时长（ms）。到期进 `half-open` 放一个探测。默认 5000。 */
  readonly cooldownMs?: number;
  /**
   * 退避倍率：`half-open` 探测再失败时冷却翻几倍。默认 2。
   * 必须 > 1 —— `1` 是"不退避"，小于 1 会让冷却**越等越短**（比不退避更糟）。
   */
  readonly backoffFactor?: number;
  /** 冷却的上限（ms）。默认 60000。达到上限不再增长，见头注第 4 条。 */
  readonly maxCooldownMs?: number;
}

/** 熔断器的外部视图（诊断 / 状态栏标记）。 */
export interface CircuitSnapshot {
  readonly state: CircuitState;
  /** 当前连续失败次数。 */
  readonly consecutiveFailures: number;
  /** 当前冷却时长（ms）—— `open` 时才有意义，诊断用。 */
  readonly cooldownMs: number;
  /**
   * 还要多久才有资格进 `half-open`；已经可以了就是 0。
   *
   * 注意：**`0` 不等于"下一个请求一定会被放行"** —— `half-open` 一次只放一个，
   * 那个名额可能已经被占掉了。要问"这一个能不能走"请用 `allow()`。
   */
  readonly remainingCooldownMs: number;
}

/** 熔断器。 */
export interface CircuitBreaker {
  /**
   * 此刻允不允许把一个任务交给 Worker。
   *
   * ⚠️ **有副作用**：在 `open` 且冷却已过时会转成 `half-open` 并**占掉那一个探测名额**
   * （后续调用在本次探测收尾前都会得到 `false`）。这是刻意的 —— 把"判断"与
   * "领取探测名额"合成一个动作，调用方就不可能出现"问了 allow 但忘了记账"。
   */
  allow(now: number): boolean;
  /**
   * 上报成功：清零连续失败、回到 `closed`、冷却复位。
   *
   * ⚠️ **`open` 期间调用它什么都不做**（只剩余波会在这时到达，见实现里的注释）。
   *
   * **不收 `now`**：恢复是"清空"，不需要知道时刻（`fail` 才需要 —— 它要记下
   * 熔断的时刻来算冷却）。签名上体现这个差别，调用方就不会以为这里也要传时钟。
   */
  succeed(): void;
  /** 上报失败：累计连续失败，必要时熔断 / 加深退避。 */
  fail(now: number): void;
  /** 当前状态快照。**无副作用**（不会转 `half-open`、不占名额）。 */
  snapshot(now: number): CircuitSnapshot;
  /** 人工复位（配置变更 / 用户手动重试）。 */
  reset(): void;
}

const DEFAULT_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 5000;
const DEFAULT_BACKOFF_FACTOR = 2;
const DEFAULT_MAX_COOLDOWN_MS = 60_000;

/** 有限、≥ 1 的整数；否则 `fallback`。 */
function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return fallback;
  }
  return value;
}

/** 有限、> 0；否则 `fallback`。`0` 冷却等于"立刻进半开"，那是配置错误而不是意图。 */
function positiveMs(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

/**
 * 退避倍率的守卫：必须有限且 **> 1**。
 *
 * `1` 与 `< 1` 都回落到默认值。这里刻意**不**做"夹到 1"：夹取会让一个明显的
 * 配置错误（有人写了 `backoffFactor: 0.5`，以为"退避得更快"）静默变成"不退避"，
 * 而"不退避"这个症状要等到生产上雪崩才看得出来。
 */
function backoffGuard(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 1) {
    return fallback;
  }
  return value;
}

/**
 * 建一个熔断器。
 *
 * `now` 的单位是毫秒（任意单调时钟都行，只要调用方自己前后一致）。
 */
export function createCircuitBreaker(options: CircuitOptions = {}): CircuitBreaker {
  const threshold = positiveInt(options.threshold, DEFAULT_THRESHOLD);
  const baseCooldown = positiveMs(options.cooldownMs, DEFAULT_COOLDOWN_MS);
  const backoffFactor = backoffGuard(options.backoffFactor, DEFAULT_BACKOFF_FACTOR);
  const maxCooldown = positiveMs(options.maxCooldownMs, DEFAULT_MAX_COOLDOWN_MS);

  let state: CircuitState = 'closed';
  let failures = 0;
  /** 当前冷却时长。每次 `open` 时按退避增长，`succeed` / `reset` 时复位。 */
  let cooldown = baseCooldown;
  /** 进入 `open` 的时刻 —— "冷却到期"是相对它算的。 */
  let openedAt = 0;
  /**
   * `half-open` 的探测名额是否已被领走。
   *
   * 刻意的独立字段（而不是用 `failures` 兼职）：`allow()` 领名额、上报收尾时归还，
   * 两者必须能分开看，否则"问了 allow 但请求从没回来"会永远卡在半开。
   */
  let probeTaken = false;

  const remaining = (now: number): number => {
    if (state !== 'open') {
      return 0;
    }
    return Math.max(0, openedAt + cooldown - now);
  };

  /** 进入 `open`：记时刻、占住"暂无探测名额"。 */
  const openAt = (now: number): void => {
    state = 'open';
    openedAt = now;
    probeTaken = false;
  };

  return {
    allow(now) {
      if (state === 'closed') {
        return true;
      }
      if (state === 'open') {
        if (remaining(now) > 0) {
          return false;
        }
        // 冷却到期：转半开，并把**唯一**那个探测名额给这次调用。
        state = 'half-open';
        probeTaken = true;
        return true;
      }
      // half-open：名额已经被上一次 allow 领走，等它收尾。
      if (probeTaken) {
        return false;
      }
      probeTaken = true;
      return true;
    },

    succeed() {
      // ⚠️ **`open` 期间到达的成功一律忽略。** 那些成功来自"熔断之前就已经派出去"
      // 的请求 —— 是余波。让它们把熔断关掉的话，3 次超时刚熔断、紧接着一条陈旧
      // 回包到达，熔断就被撤销、又开始往一个已经坏掉的 Worker 上砸 —— 熔断器等于
      // 没有。只有 `closed`（清零失败计数）与 `half-open`（探测成功，恢复）两种
      // 状态才认这条成功。
      if (state === 'open') {
        return;
      }

      state = 'closed';
      failures = 0;
      // 冷却也复位：下一次熔断应当从**基础**冷却重新开始长。
      // 不复位的话，"熔断 → 恢复 → 过一会儿又熔断"会直接从一个很大的冷却起步。
      cooldown = baseCooldown;
      probeTaken = false;
    },

    fail(now) {
      failures += 1;

      if (state === 'half-open') {
        // 探测失败：退避加深，直接回 open（不经过 closed）。
        cooldown = Math.min(cooldown * backoffFactor, maxCooldown);
        openAt(now);
        return;
      }

      if (state === 'open') {
        // ⚠️ **已经在 open 里再报失败，什么都不做**（除了计数）。
        //
        // 那些失败来自"熔断之前就已经派出去"的请求 —— 它们是**同一场事故的余波**，
        // 不是新事故。两个错法都要避开：
        //   * 让 `cooldown` 再翻倍 ⇒ 一次崩溃带 20 条在途 = 退避 20 次，
        //     冷却瞬间顶到上限，"这台机器这辈子别恢复了"；
        //   * 把 `openedAt` 往后挪 ⇒ 恢复时刻被余波拖着走，事故越久恢复越晚。
        // 下面这些断言就是钉这两条的。
        return;
      }

      if (failures >= threshold) {
        cooldown = baseCooldown;
        openAt(now);
      }
    },

    snapshot(now) {
      return {
        state,
        consecutiveFailures: failures,
        // 报当前值而不是"open 时才算"：`closed` 时它等于基础冷却、`half-open` 时
        // 是被退避加深过的那一份 —— 诊断要看的就是这个数。
        cooldownMs: cooldown,
        remainingCooldownMs: remaining(now),
      };
    },

    reset() {
      state = 'closed';
      failures = 0;
      cooldown = baseCooldown;
      openedAt = 0;
      probeTaken = false;
    },
  };
}
