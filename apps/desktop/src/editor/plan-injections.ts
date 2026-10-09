/**
 * 装饰计划器的**注入面** —— 一份真源。
 *
 * ## 为什么要有这个文件（而不是在两个调用点各写一份）
 *
 * `planDecorations` 的输入里有几个字段是**应用层注入**的（`PlanInput` 里那几个
 * 可选函数）。今天生产里只有一个：`mathRanges`。它有**两个**调用点：
 *
 * | 调用点 | 谁 |
 * |---|---|
 * | 编辑态 | `editor/livePreview.ts` 的 `stepLivePreview` |
 * | 审计 / 矩阵 | `audit/observe.ts` 的 `observeSource` |
 *
 * 两处各写一份的话，分叉的症状**不是**报错，而是：**矩阵（以及 `docs/07`）说的
 * 编辑态行为与真机上的编辑态不是一回事**。一边改了口径、另一边没改，
 * 两边各自的用例还全绿 —— 那是"文档在撒谎"这一类里最难发现的一种，
 * 因为两份都是"测试通过"的合法实现。
 *
 * 所以注入面只留**一处**：这里。两个调用点都 `...PLAN_INJECTIONS`。
 * `audit/structures.test.ts` 有一条判据扫生产源码把这件事钉住
 * （`mathRanges:` 在生产里**恰好出现一次**，且那两个文件都必须用这个常量）。
 *
 * ## ⚠️ 为什么 `mathRanges` 复用 `md-render` 的 `findInlineMath`，不自己写一份
 *
 * `$` 的**边界判据**（`\$` / `$$` / 空白 / 数字 / 不跨行）在 `md-render` 的
 * `math/syntax.ts` 里只有一份（`scanInlineMathAt`），阅读态那条 markdown-it 规则
 * 与它派生出来的 `findInlineMath` 共用它。编辑态在这里另写一份，等于让同一段
 * 源码在两种模式里认出来的公式**不一样** —— 而症状是"某几个公式在阅读态画得出来、
 * 光标一点进去源码跟阅读态对不上"，没有任何报错。
 *
 * 所以分工是：**边界判据一份（`md-render`），结构判据一份（`md-editor` 的
 * `MATH_BLOCKED_NODES`：哪一段是代码 / 目的地 / 批注）**。这里只负责把前者接上。
 *
 * ## 今天**没有**注入的东西（写出来免得下一个人以为是漏了）
 *
 * * `classifyFence` —— 图表围栏在编辑态仍是代码块。那一条的接线面**已经齐了**，
 *   卡住的是"图块挂载发生在元素进文档**之前**"（`graph/paint.ts` 的
 *   `getBoundingClientRect()`），而那条路的症状本机验不了（起不了真实 WebView）。
 *   见 `audit/structures.ts` 的 `UNCOVERED_DECORATION_KINDS`。
 */

import { type PlanInput } from '@markdownbuddy/md-editor';
import { findInlineMath } from '@markdownbuddy/md-render';

/**
 * 计划器的注入面。**展开它**（`...PLAN_INJECTIONS`）而不是逐字段抄。
 *
 * 类型写成 `Pick<PlanInput, …>` 而不是一个字面量类型：`PlanInput` 是那份契约的
 * 真源，字段名或签名在那边改了，这里**当场**类型不过。
 */
export const PLAN_INJECTIONS: Pick<PlanInput, 'mathRanges'> = {
  mathRanges: findInlineMath,
};
