/**
 * 媒体查询的**安全**读法（以及它的订阅版）。
 *
 * ## 为什么不能直接写 `window.matchMedia(...)`
 *
 * 这个模块有三个消费者，三处都跑在**可能没有 `window`** 的环境里：
 *
 * * `graph.ts` 判"跟随系统"时真实主题是亮还是暗（`prefers-color-scheme`）；
 * * `graph.ts` 订阅系统配色变化（同一个查询的 `change` 事件）；
 * * `graphViewer.ts` 判用户要不要"减少动态效果"（`prefers-reduced-motion`）。
 *
 * 而 `pnpm test` 是在**裸 Node** 里跑的（没有 `window`、没有 `matchMedia`）——
 * 直接写 `window.matchMedia(...)` 会以 `ReferenceError: window is not defined`
 * 炸在测试里，而那条路径在真机上**从来不会**走到，于是很容易被误判成"测试环境的问题"
 * 而不是"代码不该假设有 window"。
 *
 * 取不到就返回 `false`（= 不匹配），那是**安全的那一侧**：它意味着
 * "按普通主题渲染"与"播放过渡动画"，两者都是默认行为。
 *
 * ## 订阅那条为什么不抛
 *
 * `watchMediaQuery` 在**不支持订阅**的环境里交回 `null` 而不是抛：订阅失败只意味着
 * "系统配色变了图不会跟着重画"，而那是一档**可选**的增强（用户显式选了亮/暗时
 * 根本不需要它）。为一个增强把文档打开流程炸掉，代价远大于它修好的东西。
 */

/** `MediaQueryList` 里我们真正读的那几个成员。 */
interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: (event: MediaQueryEventLike) => void): void;
  removeEventListener(type: 'change', listener: (event: MediaQueryEventLike) => void): void;
}

/** `change` 事件里我们真正读的那一个成员。 */
interface MediaQueryEventLike {
  readonly matches: boolean;
}

/** `matchMedia` 的形状。 */
type MatchMediaLike = (query: string) => MediaQueryListLike;

/**
 * 取 `matchMedia`。取不到交回 `null`。
 *
 * 从 `globalThis` 上按可选成员取，而不是写 `window.xxx`：Node 里 `window` 是
 * 未声明的标识符（`ReferenceError`），而 `globalThis.window` 只是 `undefined`。
 */
function readMatchMedia(): MatchMediaLike | null {
  const media = (globalThis as { matchMedia?: MatchMediaLike }).matchMedia;
  return typeof media === 'function' ? media : null;
}

/** 有没有 `matchMedia` 且这一条查询是否匹配。取不到一律 `false`。 */
export function mediaQueryMatches(query: string): boolean {
  const media = readMatchMedia();
  if (media === null) {
    return false;
  }
  return media.call(globalThis, query).matches === true;
}

/**
 * 订阅一条媒体查询的变化，交回**退订函数**；环境不支持订阅时交回 `null`。
 *
 * 回调收到的是**新值**（`event.matches`），不是事件对象 —— 调用方要的是
 * "现在匹配不匹配"，而事件对象是 `matchMedia` 的实现细节。
 *
 * 退订**幂等**：React 的 effect 清理在某些路径上会跑到两次，而第二次调
 * `removeEventListener` 在真机上无害、在替身上也无害 —— 但"幂等"是契约的一部分，
 * 写在类型与注释里，免得调用方自己再加一层守卫。
 */
export function watchMediaQuery(
  query: string,
  onChange: (matches: boolean) => void,
): (() => void) | null {
  const media = readMatchMedia();
  if (media === null) {
    return null;
  }

  const list = media.call(globalThis, query);
  // 判 `typeof`：`matchMedia` 存在不代表它的产物支持订阅（老 WebView、测试里的
  // 最小桩）。不支持就交回 `null` —— **不**返回一个什么都没订上的退订函数，
  // 那会让调用方以为订阅成功了。
  if (typeof list.addEventListener !== 'function' || typeof list.removeEventListener !== 'function') {
    return null;
  }

  const handler = (event: MediaQueryEventLike): void => {
    onChange(event.matches);
  };
  list.addEventListener('change', handler);

  let stopped = false;
  return () => {
    if (stopped) {
      return;
    }
    stopped = true;
    list.removeEventListener('change', handler);
  };
}
