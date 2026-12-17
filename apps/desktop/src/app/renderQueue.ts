import { deferSearch } from './findSession.ts';
import type { FindHit } from '../shell/find.ts';
import { findResultsOf } from './findIndex.ts';
import { moveBlockIndex } from './reparse.ts';
import { renderOf } from './renderedDocument.ts';
import type { AppState } from './store.ts';

// ── 编辑态重解析的去抖 ────────────────────────────────────────────────────

/**
 * 编辑态重解析的去抖窗口。
 *
 * 打字时正文每个字符都会变，而"正文节点 + 大纲"要重算一整篇。1MB / 2 万行的
 * 文档解析一次是几百毫秒量级 —— 每个字符都算一遍，编辑器会明显卡顿。
 *
 * ⚠️ 这个定时器**不是为了省事**，它是一条功能通路：切回阅读态时正文面板
 * 读的就是 `rendered`。没有它，用户在编辑态打的字在阅读态**根本不出现**
 * （正文面板拿的是打开时解析的那一份）；有它但不去抖，就是打字卡顿。
 *
 * 导出理由与 `VIEW_SAVE_DELAY_MS` 相同：测试要能**只接管这两只**定时器。
 */
export const RENDER_DELAY_MS = 250;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

export function runRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  renderTimer = null;

  // 文档可能在窗口还没到点时就没了（今天没有"关闭文档"这条路径，
  // 但 `runRender` 也会被 `flushRender` 直接从 `setMode` 里叫起来）。
  const { document, rendered } = get();
  // A fast undo can return to the exact rendered revision before the timer fires.
  if (document === null || rendered?.text === document.text) {
    return;
  }

  const next = renderOf(document, rendered);
  const state = get();
  const hadSpot = state.findSpot !== null;
  const moved = moveSpot(state.findSpot, next.reuse.sources);
  function relocate() {
    const at = moved === null ? -1 : indexOfHit(moved, state.findQuery, next.blockTexts);
    if (moved && at >= 0) return { findSpot: moved, findIndex: at };
    return hadSpot ? { findSpot: null, findIndex: 0 } : { findSpot: null };
  }
  const finding = state.findOpen && deferSearch(get, next, state.findQuery, () => {
    set({ finding: false, ...relocate() });
  });
  const spotPatch = finding ? { findSpot: null } : relocate();

  set({
    // ⚠️ 把上一份传下去：这是增量唯一的输入。传 `null` 会退回全量（正确但更贵），
    // 所以这里**不许**写成 `renderOf(document)` 省事 —— 那样 `reuse.kind` 永远是
    // `fresh`，而"一个都没复用"与"复用对了"在结果上分不出来（判据会红）。
    rendered: next,
    finding,
    // ⚠️ **块号跟着 `rendered` 一起换坐标系**，所以那个装块号的字段要一起处理。
    // 留着一个没跟过去的旧块号，症状是"编辑完切回阅读态，某个块上亮着一段不属于
    // 它的高亮"—— 旧块号在新文档里仍然是一个合法下标，所以它画得出，只是画在了
    // 没人要的位置上。
    //
    // 第八批起**先试着平移**（`moveBlockIndex`：旧块号 → 新块号）。认得回来就留着，
    // 认不回来（那一块被改到了 / 被删了 / 被合并了）才清掉。
    // ⚠️ 旧口径是**一律清掉**，症状是"编辑一个字，查找高亮就没了" —— 而用户眼睛
    // 还盯着那一处，查找栏还写着"第 3 / 共 12 处"。
    //
    // ⚠️ `start` / `end` 不用动：它们是**块内**码点下标，而"认得回来"的前提是
    // 那一块的字节一个字没变 ⇒ 可见文字也没变 ⇒ 区间仍然落在同一个词上。
    //
    // 用户自己打的那个查询词（`findQuery`）**不清**：它是用户的输入，不是坐标。
    ...spotPatch,
    pendingFindTarget: null,
  });
}

/**
 * 这一处命中在新结果表里是**第几处**（0 基）；不在表里交 `-1`。
 *
 * ⚠️ 用"块号 + 块内区间"三样全等来认，而不是"块号相同就算"。同一个块里可能
 * 有两处命中（`'甲甲'` 查 `'甲'`），只比块号会把当前这一处挪到**块里另一处**上。
 */
function indexOfHit(
  hit: FindHit,
  query: string,
  blockTexts: readonly string[],
): number {
  return findResultsOf(query, blockTexts).hits.findIndex(
    (candidate) =>
      candidate.block === hit.block &&
      candidate.start === hit.start &&
      candidate.end === hit.end,
  );
}

/**
 * 把当前这一处查找命中搬到新坐标系。**认不回来就交 `null`**（清掉）。
 *
 * 抽出来是因为它有两个"看起来能省"的错法，而两个都**不报错**：
 *
 * * **拿 `findIndex` 重算**（`findResultsOf(query, 新 blockTexts)[findIndex]`）：
 *   正文一改，命中总数就变了，"第 3 处"于是指向**另一个词**。用户盯的是那一块，
 *   不是"第 3 处"。
 * * **只搬块号、不查那一块还在不在**：块号是合法的，画出来的是**别人的文字**。
 */
function moveSpot(
  spot: FindHit | null,
  sources: readonly (number | null)[],
): FindHit | null {
  if (spot === null) {
    return null;
  }
  const at = moveBlockIndex(spot.block, sources);
  return at === null ? null : { block: at, start: spot.start, end: spot.end };
}

export function scheduleRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  if (renderTimer !== null) {
    clearTimeout(renderTimer);
  }

  renderTimer = setTimeout(() => {
    runRender(get, set);
  }, RENDER_DELAY_MS);
}

/**
 * 把还没到点的那次重解析**立刻**做完。
 *
 * 调用点只有一处：`setMode` 里"目标是阅读态"那一支。理由很具体 ——
 * 去抖窗口是 250ms，而"打完字马上按 `Mod+E` 回阅读"完全落在窗口里。
 * 不补这一次，正文面板会先挂上**上一版**的渲染树，250ms 后才换成新的：
 * 用户看到自己刚打的字消失了一下又出现。
 */
export function flushRender(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
): void {
  if (renderTimer === null) {
    return;
  }

  clearTimeout(renderTimer);
  runRender(get, set);
}
