/**
 * 手控的剪贴板替身 —— **只给测试用**，与 `fake-dom.ts` / `test-timers.ts`
 * 同一个身份（不在运行时链路上，也不从 `index.ts` 导出）。
 *
 * ## 为什么要"手控"
 *
 * 真的 `navigator.clipboard.writeText` 返回的 `Promise` **什么时候、以什么方式
 * 收尾**是用例控制的：复制按钮的两条降级路径（成功 → `已复制`、失败 → `复制失败`）
 * 必须在**同一时刻**都能被摆出来。用 `Promise.resolve()` 的话失败那一路根本
 * 造不出来，而"失败时界面什么都不说"正是这一批要防的错法。
 *
 * ## 为什么单独一个文件
 *
 * 两处都有复制按钮（`code/chrome.ts` 的头部条、`table/paint.ts` 的交互条），
 * 两处的用例都要这只替身 —— 而它的语义里有两条**很容易写歪**的地方：
 *
 * 1. ⚠️ **`written` 是"写出去的那些文本"，不是"最后一次"。** 三颗表格复制按钮
 *    共用一只替身时，只记最后一次就分不出"点了 TSV 却复制了 CSV"。
 * 2. ⚠️ **多次在途按 FIFO 收尾。** 连点两颗按钮会有两个 `Promise` 挂着，
 *    而 `settle()` 收的必须是**最早那一次** —— 顺序反了，断言就会拿第二颗的
 *    回调去验第一颗的按钮，看起来像"状态写错了"。
 */

/** 见文件头。 */
export interface ManualClipboard {
  writeText(text: string): Promise<void>;
  /** 每一次写出去的文本，按调用顺序。 */
  readonly written: readonly string[];
  /** 还没收尾的那几次。 */
  readonly pending: number;
  /** 让**最早**那次在途的写成功（`ok=true`）/ 失败。没有在途的就抛（前置自检）。 */
  settle(ok: boolean): void;
}

/**
 * 造一只。收尾顺序是 FIFO，见文件头。
 *
 * 默认分支**抛错**（工作约定 7）：`settle()` 在没人写剪贴板时被调用，是一条
 * 夹具自检失败 —— 静默通过的话，用例会在"回调根本没发生"的前提下变绿。
 */
export function manualClipboard(): ManualClipboard {
  const written: string[] = [];
  /** 在途的那些，FIFO。 */
  const inFlight: { readonly ok: () => void; readonly fail: (error: unknown) => void }[] = [];

  return {
    written,
    get pending() {
      return inFlight.length;
    },
    writeText(text) {
      written.push(text);
      return new Promise<void>((ok, fail) => {
        inFlight.push({ ok, fail });
      });
    },
    settle(ok) {
      const head = inFlight.shift();
      if (head === undefined) {
        throw new Error('前置自检失败：没有在途的剪贴板写入，settle 收的是谁？');
      }
      if (ok) {
        head.ok();
        return;
      }
      head.fail(new Error('没有剪贴板权限'));
    },
  };
}

/**
 * 让挂起的微任务跑完（复制反馈是异步回来的）。
 *
 * `setTimeout(…, 0)` 而不是 `queueMicrotask`：要的是"把微任务队列排空到当前
 * 这一轮结束"，而 `queueMicrotask` 只排一次 —— 复制那两条路是
 * `Promise.then(ok, err)` 里再写 DOM，一层不够。
 */
export async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}
