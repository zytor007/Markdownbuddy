/**
 * 视口优先调度 —— "这一块离视口还有多远"的**唯一**来源。
 *
 * ## 它解决什么
 *
 * 虚拟化（`virtual.ts`）回答的是"哪几块在 DOM 里"：窗口之外一个节点都不建。
 * 但"在 DOM 里"与"该不该现在就把引擎叫起来"是**两个问题**：
 *
 * * 窗口比视口大（上下各留一段 buffer），所以有一批块**在 DOM 里但看不见**；
 * * 引擎（mermaid / KaTeX / 图片解码）启动一次很贵，而用户可能只是飞快地滚过去。
 *
 * 于是重块（`registry.isHeavy`）进窗口时**先只建节点**（那就是骨架），等
 * 这一层说"它离视口不到 200px 了"再叫引擎。
 *
 * ## 为什么用 `IntersectionObserver` 而不是自己算
 *
 * 自己算要拿块的 `getBoundingClientRect().top` 与容器滚动位置比 —— 那是**每帧
 * 每块一次**布局读，正好把虚拟化省下来的钱又花回去；而且它只能在主线程上算。
 * `IntersectionObserver` 由浏览器在合成器那边算好再回调，滚动时几乎不要钱。
 *
 * ## 为什么提前 200px
 *
 * 引擎是异步的（mermaid 要跑一次布局）。等块**真的进入视口**才启动，用户会看到
 * 一段骨架在眼前变成图 —— 也就是"图渲染得慢"。提前 200px 大约等于一次正常滚动
 * 的 1–2 帧到几百毫秒，刚好够引擎跑起来。
 *
 * ## 一次就够：命中即退订
 *
 * 挂上之后"离视口多远"就不再有任何用处（块已经渲染好了）。继续观察的代价是
 * 滚动时不断收到回调，而回调里除了 `pending` 查表什么都不做 —— 那是纯浪费。
 * 所以命中之后立刻 `unobserve`，并把它从登记表里删掉。
 *
 * ## 交回 `null` 而不是抛
 *
 * 裸 Node 里没有 `IntersectionObserver`（`pnpm test` 就在那里跑），老 WebView 也
 * 可能没有。没有它就退回**今天的行为**（重块进窗口就立刻挂）—— 那是一个能用的
 * 降级，不是错误。所以工厂交回 `null`，调用方据此走那条路。
 */

/** 提前多少像素就算"接近视口"。§4.2 / T8 交接提示词写的就是这个数。 */
export const PROXIMITY_MARGIN_PX = 200;

/** `IntersectionObserver` 回调收到的条目里我们真正读的那两项。 */
export interface ProximityEntry {
  readonly target: Element;
  readonly isIntersecting: boolean;
}

/** 构造器的形状（只到我们用到的那一层）。 */
export interface ProximityObserverLike {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

/** 构造器。 */
export interface ProximityObserverCtor {
  new (
    callback: (entries: readonly ProximityEntry[]) => void,
    options?: {
      readonly root?: Element | null;
      readonly rootMargin?: string;
      readonly threshold?: number;
    },
  ): ProximityObserverLike;
}

/** 观察器。`virtual.ts` 只认识这三个方法。 */
export interface ProximityWatcher {
  /**
   * 盯住这个元素：它进入"提前 `marginPx`"的范围时叫**一次** `onNear`，然后自动退订。
   *
   * 同一个元素重复 `watch` 只算最后一次（后给的 `onNear` 覆盖前面的）—— 与
   * `IntersectionObserver.observe` 对同一目标重复调用只生效一次同一条口径。
   */
  watch(element: Element, onNear: () => void): void;
  /** 撤掉这个元素的观察。**元素被拆掉时一定要调**（见文件头）。 */
  unwatch(element: Element): void;
  /** 全部撤掉。控制器 `destroy()` 时调。 */
  disconnect(): void;
}

/**
 * 造一个观察器。环境里没有 `IntersectionObserver` 时交回 `null`。
 *
 * @param root 滚动容器。`rootMargin` 是相对它算的 —— 传 `null`（视口）会让
 *   "提前 200px"变成"相对浏览器窗口"，而正文容器有自己的内边距与滚动位置，
 *   两者不是一回事。
 * @param marginPx 提前多少像素。必须是非负有限数：坏值会被拼进 `rootMargin`
 *   字符串（`"NaNpx 0px"`），而浏览器对它的反应是**抛 `SyntaxError`** ——
 *   一个从渲染路径里抛出来的异常，排查起来跟这个数毫无关系。
 */
export function createProximityWatcher(
  root: Element,
  marginPx: number = PROXIMITY_MARGIN_PX,
): ProximityWatcher | null {
  if (!Number.isFinite(marginPx) || marginPx < 0) {
    throw new RangeError(
      `"接近视口"的提前量必须是非负有限数，拿到 ${String(marginPx)}。` +
        `（坏值会被拼进 rootMargin，而浏览器对它的反应是抛 SyntaxError —— ` +
        `异常从渲染路径里冒出来，跟这个数看不出关系。）`,
    );
  }

  const Ctor = (globalThis as { IntersectionObserver?: ProximityObserverCtor })
    .IntersectionObserver;
  if (typeof Ctor !== 'function') {
    return null;
  }

  /** 元素 → 它"接近"时要做什么。命中即从这里删掉（见文件头"一次就够"）。 */
  const pending = new Map<Element, () => void>();

  const observer = new Ctor(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue;
        }
        const target = entry.target;
        const onNear = pending.get(target);
        if (onNear === undefined) {
          // 已经被退订了（块拆掉了，或者上一次回调已经处理过它）。
          continue;
        }
        // 先删再叫：`onNear` 里可能同步挂载、也可能同步把这块拆掉 —— 两种都会
        // 回来碰这张表，而"表里还有它"会让第二次回调重复触发同一块。
        pending.delete(target);
        observer.unobserve(target);
        onNear();
      }
    },
    // `rootMargin` 的顺序是 上 右 下 左。左右留 0：正文是竖着滚的，
    // 横向提前只会让窄窗口里所有块一次性全部命中。
    { root, rootMargin: `${marginPx}px 0px`, threshold: 0 },
  );

  return {
    watch(element, onNear) {
      pending.set(element, onNear);
      observer.observe(element);
    },
    unwatch(element) {
      pending.delete(element);
      observer.unobserve(element);
    },
    disconnect() {
      pending.clear();
      observer.disconnect();
    },
  };
}
