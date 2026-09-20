/**
 * 定时器替身 —— **只给测试用**，与 `fake-dom.ts` 同一个身份（不在运行时链路上，
 * 也不从 `index.ts` 导出）。
 *
 * ## 它为什么要单独一个文件
 *
 * "点一下复制，两秒后反馈复位"这件事**两处**都有：代码块的头部条
 * （`code/chrome.ts`）与表格交互条里的三颗复制按钮（`table/paint.ts`）。
 * 两处的用例都得把那只定时器接管过来，而接管的手法**不是随手包一层
 * `setTimeout` 那么简单** —— 下面四个坑每一个都会让用例**静默地**失真。
 * 写两份，就是等着其中一份落后于另一份。
 *
 * ## 四个坑（都是这个文件存在的理由）
 *
 * 1. ⚠️ **只接管自己那一只。** 判据是"时长等于传进来的 `ms`"。整体替换
 *    `setTimeout` 会把 `node:test` 自己的超时机制一起吞掉 —— 表现是"所有用例
 *    都不再超时"，而这不是任何一条用例看得出来的。
 * 2. ⚠️ **必须卸下。** 装着的时候全文件所有同 `ms` 的 `setTimeout` 都会进
 *    `pending`。不还回去的话，后面每条用例都往里塞，而 `pending.size` 那种
 *    断言会拿到 3 而不是 1（`code/chrome.test.ts` 真的踩到过这个）。
 * 3. ⚠️ **`clearTimeout` 也得跟着接管。** 只接管 `setTimeout` 的话，被测代码
 *    取消掉的定时器**还留在 `pending` 里**，`fire()` 会把它当"待到点"跑一遍 ——
 *    于是"取消掉了没有"这件事**测不出来**（断言恒真）。
 * 4. ⚠️ **`fire()` 要真的取消底层定时器**再调回调，否则真定时器 2 秒后还会
 *    再跑一次：那一次发生在**别的用例里**，去改别的用例的按钮。
 *
 * ## 真等 `ms` 行不行
 *
 * 不行，两个理由：每条用例慢 `ms`；更要紧的是**上一条用例遗留的定时器会飘到
 * 下一条里**（`node:test` 的用例是并发的，飘过去的回调会去改别的用例的元素）。
 */

/** 一只被接管的定时器。 */
export interface HarnessedTimer {
  readonly id: number;
  /** 立刻到点：先取消底层那只，再调回调。 */
  run(): void;
}

/** 一次接管。 */
export interface TimerHarness {
  /** 还没到点、也没被取消的定时器。`pending.size` 用来断言"接管了几只"。 */
  readonly pending: ReadonlyMap<number, HarnessedTimer>;
  /** 让 `pending` 里的全部立刻到点。 */
  fire(): void;
  /** 卸下替身。**用例结束前必须调**（见文件头第 2 条）。 */
  restore(): void;
}

/** 替身发出去的 id 序号。模块级：id 只在"同一次接管"里要唯一，但撞上也没坏处。 */
let timerSeq = 0;

/**
 * 接管**时长等于 `ms`** 的那一类 `setTimeout`，返回句柄。
 *
 * 其余调用（`ms` 不等于 `ms` 的、`handler` 不是函数的）原样交给真定时器 ——
 * `node:test` 的超时、`flush()` 用的 `setTimeout(resolve, 0)` 都走那条。
 */
export function installTimerHarness(ms: number): TimerHarness {
  const realSetTimeout = globalThis.setTimeout.bind(globalThis);
  const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

  const timers = new Map<number, HarnessedTimer>();

  Reflect.set(globalThis, 'setTimeout', (handler: () => void, delay?: number) => {
    if (delay !== ms || typeof handler !== 'function') {
      return realSetTimeout(handler, delay);
    }
    const id = (timerSeq += 1);
    const real = realSetTimeout(() => {
      timers.delete(id);
      handler();
    }, delay);
    timers.set(id, {
      id,
      run() {
        // 见文件头第 4 条：不取消底层那只，它 2 秒后还会再跑一次。
        realClearTimeout(real);
        timers.delete(id);
        handler();
      },
    });
    return id;
  });

  Reflect.set(globalThis, 'clearTimeout', (id: unknown) => {
    // 见文件头第 3 条：不认自己发出去的 id，`fire()` 就会把已取消的也跑一遍。
    if (typeof id === 'number' && timers.has(id)) {
      timers.delete(id);
      realClearTimeout(id);
      return;
    }
    realClearTimeout(id as ReturnType<typeof setTimeout>);
  });

  return {
    pending: timers,
    fire() {
      for (const timer of [...timers.values()]) {
        timer.run();
      }
    },
    restore() {
      Reflect.set(globalThis, 'setTimeout', realSetTimeout);
      Reflect.set(globalThis, 'clearTimeout', realClearTimeout);
      timers.clear();
    },
  };
}
