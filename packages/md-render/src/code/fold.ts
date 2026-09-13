/**
 * 长代码块的折叠策略。**纯函数**，不碰 DOM、不碰状态。
 *
 * ## 为什么单独抽出来
 *
 * "超过 30 行就折叠"这句话里有三个能写错的地方，而且**都不会报错**：
 *
 * 1. **阈值两侧写反**（`>=` 写成 `>`）。症状是 30 行的块也带折叠按钮，
 *    或者 31 行的不带 —— 单看某一个块都"说得过去"，要并排看才发现。
 * 2. **计入/隐藏对不上账**（把"隐藏行数"算成 `totalLines`，或忘了减阈值）。
 *    症状是展开按钮上写着"还有 30 行"，点开只多出 1 行。
 * 3. **可见 + 隐藏 ≠ 总数**。折叠是**视图**，一个字符都不许丢 ——
 *    本项目的红线是"内容不许凭空消失"，折叠把行藏起来是最容易越界的地方。
 *
 * 所以这里的三条不变量都有断言守着：
 * 阈值是**严格大于**、`visible + hidden === total`、且任何入参都产不出坏账本。
 *
 * ## 与"复制"的关系
 *
 * 折叠**只影响渲染**。`copyText` 永远返回**全文** —— 用户看到的是一屏，
 * 拿到的是整个代码块。这条单独有断言（见 `fold.test.ts`），因为
 * "复制了可见部分"是个只在折叠状态下才复现的坑。
 */

import { lineCount } from '../block.ts';

/**
 * 超过这个行数才折叠。
 *
 * 30 是一屏的量级（按正文行高 28px、视口 800px 算约 28 行）——
 * 比一屏略多的块折起来，正好是"再多一点就得滚动"的位置。
 * 改这个数只改这里；测试里的边界断言会跟着一起改。
 */
export const FOLD_THRESHOLD = 30;

/** 折叠后的视图账本。 */
export interface FoldPlan {
  /** 总行数。 */
  readonly totalLines: number;
  /** 当前可见的行数。 */
  readonly visibleLines: number;
  /** 被藏起来的行数。`visibleLines + hiddenLines === totalLines` 恒成立。 */
  readonly hiddenLines: number;
  /** 这个块**够长到需要**折叠。与当前展没展开无关。 */
  readonly foldable: boolean;
  /** 当前是否处于折叠（收起）状态。 */
  readonly collapsed: boolean;
}

/** 把任意入参收敛成"非负整数"—— 坏值一律当 0，绝不让它漏进账本。 */
function safeLineCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * 算出这个块的折叠账本。
 *
 * `foldable` 的判据是 **`totalLines > FOLD_THRESHOLD`（严格大于）**：
 * 恰好 30 行**不折**，31 行才折。这条在验收里点名过，别改成 `>=`。
 *
 * @param totalLines 总行数。非有限值 / 负数 / 小数都按 0 收敛（防御性：
 *   调用方算错时宁可"不折叠"，也不要产出一个 `NaN` 行数的按钮文案）。
 * @param options.expanded 用户是否手动展开过。
 */
export function foldPlan(totalLines: number, options: { expanded?: boolean } = {}): FoldPlan {
  const total = safeLineCount(totalLines);
  const foldable = total > FOLD_THRESHOLD;
  // 不折叠的块没有"收起"状态可言：它不需要按钮，也就没有展开/收起之分。
  const collapsed = foldable && options.expanded !== true;
  const visibleLines = collapsed ? FOLD_THRESHOLD : total;

  return {
    totalLines: total,
    visibleLines,
    hiddenLines: total - visibleLines,
    foldable,
    collapsed,
  };
}

/** 直接从代码文本算账本。行数走 `lineCount` 这个单一真源。 */
export function foldPlanFor(text: string, options: { expanded?: boolean } = {}): FoldPlan {
  return foldPlan(lineCount(text), options);
}

/**
 * 复制时给到剪贴板的文本 —— **永远是全文**，与折叠状态无关。
 *
 * 单独成一个函数而不是"调用方自己用 `source`"，是为了让"复制了可见部分"
 * 这个坑有一个明确的正确写法可以对着写断言。
 */
export function copyText(source: string): string {
  return source;
}
