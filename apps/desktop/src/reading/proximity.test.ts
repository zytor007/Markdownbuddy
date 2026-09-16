/**
 * 视口优先调度的测试 —— 守的是"**重块什么时候才叫引擎**"。
 *
 * ## 这一层的坏法全是静默的
 *
 * | 坏了哪一处 | 界面上长什么样 |
 * |---|---|
 * | 命中之后没退订 | 滚动时不断收到回调；元素拆了还被强引用着（只增不减的泄漏） |
 * | 没退订就拆了块 | 回调把一个**已经游离**的节点挂上引擎，渲染完也回不到屏幕上 |
 * | `isIntersecting: false` 也当命中 | 块一进窗口就挂 —— 等于没做视口优先 |
 * | 没有观察器时抛异常 | 裸 Node / 老 WebView 里文档直接打不开 |
 * | 坏 `marginPx` 拼进 `rootMargin` | 浏览器抛 `SyntaxError`，而异常跟那个数看不出关系 |
 *
 * ## 为什么这一层的"元素"是普通对象
 *
 * `proximity.ts` 一个 DOM API 都不读（它只把元素当**身份**用：`observe` 进去、
 * 回调里比相等）。用替身元素反而会引入一堆与本案无关的字段。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createProximityWatcher,
  PROXIMITY_MARGIN_PX,
  type ProximityEntry,
  type ProximityObserverCtor,
  type ProximityWatcher,
} from './proximity.ts';
import { removeGlobal, stubGlobal } from './test-globals.ts';

/** 一个"元素"。见文件头：这一层不读任何 DOM API。 */
function element(name: string): Element {
  return { name } as unknown as Element;
}

/** 桩观察器实例上测试要读的东西。 */
interface FakeObserverInstance {
  readonly options: { readonly root?: Element | null; readonly rootMargin?: string } | undefined;
  /** 当前被观察的元素。 */
  readonly observed: Set<Element>;
  /** `unobserve` 收到过的元素，按顺序（可能重复）。 */
  readonly unobserved: Element[];
  readonly disconnected: boolean;
  /** 报告"这些元素进入范围了"。 */
  enter(...targets: readonly Element[]): void;
  /** 报告"这些元素离开了"。 */
  leave(...targets: readonly Element[]): void;
}

interface FakeObserverFixture {
  readonly restore: () => void;
  /** 建过的实例，按顺序。 */
  readonly created: FakeObserverInstance[];
}

/** 装一个可驱动的 `IntersectionObserver` 桩。 */
function installObserver(): FakeObserverFixture {
  const created: FakeObserverInstance[] = [];

  /**
   * 每个实例的内部状态。
   *
   * 存成一个局部对象、由类方法与测试句柄**共用引用**，而不是让句柄去读
   * `this.xxx`：对象字面量里的取值器拿到的 `this` 是**它自己**，不是类实例 ——
   * 写成 `get disconnected() { return this.state.disconnected; }` 会在
   * "实例上没有 state" 时以 `undefined` 崩掉（这里踩过一次）。
   */
  interface FakeState {
    observed: Set<Element>;
    unobserved: Element[];
    disconnected: boolean;
  }

  class Fake {
    readonly state: FakeState;

    constructor(
      callback: (entries: readonly ProximityEntry[]) => void,
      options?: { readonly root?: Element | null; readonly rootMargin?: string },
    ) {
      const state: FakeState = {
        observed: new Set<Element>(),
        unobserved: [],
        disconnected: false,
      };
      this.state = state;

      created.push({
        options,
        observed: state.observed,
        unobserved: state.unobserved,
        get disconnected(): boolean {
          return state.disconnected;
        },
        enter: (...targets) => {
          callback(targets.map((target) => ({ target, isIntersecting: true })));
        },
        leave: (...targets) => {
          callback(targets.map((target) => ({ target, isIntersecting: false })));
        },
      });
    }

    observe(target: Element): void {
      this.state.observed.add(target);
    }

    unobserve(target: Element): void {
      this.state.observed.delete(target);
      this.state.unobserved.push(target);
    }

    disconnect(): void {
      this.state.observed.clear();
      this.state.disconnected = true;
    }
  }

  const stub = stubGlobal('IntersectionObserver', Fake as unknown as ProximityObserverCtor);
  return { restore: stub.restore, created };
}

/** 造一个观察器（并断言真的造出来了）。 */
function watcherOf(created: readonly FakeObserverInstance[], root: Element): {
  readonly watcher: ProximityWatcher;
  readonly instance: FakeObserverInstance;
} {
  const watcher = createProximityWatcher(root);
  assert.notEqual(watcher, null, '前置没造出来：观察器是 null');
  const instance = created[0];
  assert.notEqual(instance, undefined, '前置没造出来：没有实例');
  return { watcher: watcher as ProximityWatcher, instance: instance as FakeObserverInstance };
}

// ---------------------------------------------------------------------------
// 夹具自检
// ---------------------------------------------------------------------------

test('夹具自检：桩真的装上了，构造参数带着滚动容器与 200px 提前量', () => {
  const observers = installObserver();
  try {
    const root = element('root');
    const { instance } = watcherOf(observers.created, root);

    assert.equal(instance.options?.root, root, '`root` 不是滚动容器 —— 提前量会相对浏览器窗口算');
    assert.equal(instance.options?.rootMargin, `${String(PROXIMITY_MARGIN_PX)}px 0px`);
  } finally {
    observers.restore();
  }
});

test('夹具自检：没装桩时交回 `null`（裸 Node 里就是这个状态）', () => {
  const removed = removeGlobal('IntersectionObserver');
  try {
    assert.equal(createProximityWatcher(element('root')), null);
  } finally {
    removed.restore();
  }
});

// ---------------------------------------------------------------------------
// 命中与退订
// ---------------------------------------------------------------------------

test('`watch` 之后元素进了观察集合', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');

    watcher.watch(block, () => undefined);

    assert.deepEqual([...instance.observed], [block]);
  } finally {
    observers.restore();
  }
});

test('命中时叫一次，并**自动退订**', () => {
  // 不退订的代价：滚动时不断收到回调，而回调里除了查表什么都不做 —— 纯浪费；
  // 更要紧的是观察器会**强引用**元素，拆掉的块就再也回收不了。
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');
    let calls = 0;
    watcher.watch(block, () => {
      calls += 1;
    });

    instance.enter(block);

    assert.equal(calls, 1);
    assert.deepEqual(instance.unobserved, [block], '命中之后没退订');
    assert.equal(instance.observed.has(block), false);
  } finally {
    observers.restore();
  }
});

test('命中之后**再报一次**不会重复叫（登记表里已经删掉它了）', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');
    let calls = 0;
    watcher.watch(block, () => {
      calls += 1;
    });

    instance.enter(block);
    instance.enter(block);

    assert.equal(calls, 1, '重复命中 —— 一块图会被挂两次（第二遍是在一个游离节点上）');
  } finally {
    observers.restore();
  }
});

test('`isIntersecting: false` 的条目不叫', () => {
  // 这一条写错的症状是"块一进窗口就挂" —— 等于没做视口优先，而且**全绿**。
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');
    let calls = 0;
    watcher.watch(block, () => {
      calls += 1;
    });

    instance.leave(block);

    assert.equal(calls, 0);
    assert.equal(instance.observed.has(block), true, '只是离开范围，不该退订');
  } finally {
    observers.restore();
  }
});

test('没 `watch` 过的元素被报进来：不叫，也不炸', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    let calls = 0;
    watcher.watch(element('block'), () => {
      calls += 1;
    });

    assert.doesNotThrow(() => {
      instance.enter(element('别的元素'));
    });
    assert.equal(calls, 0);
  } finally {
    observers.restore();
  }
});

test('`unwatch` 之后命中不叫（块被拆掉时走这条）', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');
    let calls = 0;
    watcher.watch(block, () => {
      calls += 1;
    });

    watcher.unwatch(block);
    instance.enter(block);

    assert.equal(calls, 0, '拆掉的块还会被挂载 —— 渲染完也回不到屏幕上');
    assert.deepEqual(instance.unobserved, [block]);
  } finally {
    observers.restore();
  }
});

test('同一个元素 `watch` 两次：只有最后一次的回调生效，且只叫一次', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    const block = element('block');
    const calls: string[] = [];

    watcher.watch(block, () => calls.push('旧'));
    watcher.watch(block, () => calls.push('新'));
    instance.enter(block);

    assert.deepEqual(calls, ['新']);
  } finally {
    observers.restore();
  }
});

test('`disconnect` 清空观察集合，并把观察器也断掉', () => {
  const observers = installObserver();
  try {
    const { watcher, instance } = watcherOf(observers.created, element('root'));
    watcher.watch(element('block'), () => undefined);

    watcher.disconnect();

    assert.equal(instance.disconnected, true, '没调 `observer.disconnect()` —— 那只观察器一直活着');
    assert.equal(instance.observed.size, 0);
  } finally {
    observers.restore();
  }
});

// ---------------------------------------------------------------------------
// 提前量
// ---------------------------------------------------------------------------

test('提前量可以换，且如实写进 `rootMargin`', () => {
  const observers = installObserver();
  try {
    const root = element('root');
    const watcher = createProximityWatcher(root, 600);
    assert.notEqual(watcher, null);

    assert.equal(observers.created[0]?.options?.rootMargin, '600px 0px');
  } finally {
    observers.restore();
  }
});

test('提前量是坏值时**抛**，与环境里有没有观察器无关', () => {
  // `"NaNpx 0px"` 不是一个合法的 `rootMargin`，浏览器对它的反应是抛 `SyntaxError`
  // —— 一个从渲染路径里冒出来的异常，而它跟"提前量传了个 NaN"看不出任何关系。
  // 所以在**这里**当场炸，报错信息里带上那个数。
  //
  // 而且校验排在读全局**之前**：坏参数是调用方的错，不该因为"这台机器没有
  // `IntersectionObserver`"就退化成"安静地交回 `null`"。
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.throws(
      () => createProximityWatcher(element('root'), bad),
      RangeError,
      `提前量 ${String(bad)} 应当被拒绝`,
    );
  }
});
