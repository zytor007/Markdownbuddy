/**
 * 导出路由的**决策层**（快档那批）。
 *
 * ## 为什么单独一层
 *
 * 「PDF + 快档」不走 Typst 编译，走浏览器打印（Print CSS → 系统打印对话框，
 * 用户可另存为 PDF）。这条路由判断如果面板写一份、`service.ts` 写一份，
 * 两份就会分叉 —— T11f 的教训正是"面板按格式字面量写死条件，功能接通了
 * 用户永远选不到"。面板据此显示选项，并将同一份计划交给导出服务。
 *
 * ## 类型上的保证
 *
 * `typst` 路由携带的档位是 `TypstTier`（好 / 精）—— `fast` 在**类型上**
 * 就到不了 `typstSource`，不需要运行时断言去拦。`service.ts` 拿到
 * `plan.tier` 直接传下去即可。
 *
 * 纯数据进出：不吃全局状态、不碰文件系统、没有副作用。
 */

import { DEFAULT_TIER, type TemplateTier, type TypstTier } from '@markdownbuddy/md-export';

import type { ExportFormat } from '../ipc/types.ts';

/** 一次导出该走哪条路。判别联合，消费方按 `kind` 收窄。 */
export type ExportPlan =
  | { readonly kind: 'html' }
  | { readonly kind: 'print' }
  | { readonly kind: 'typst'; readonly tier: TypstTier; readonly pdf: boolean };

/** 系统打印窗口自己管理保存位置。只有应用写出的文件才有目标路径。 */
export type ExportTarget =
  | { readonly kind: 'print' }
  | (Exclude<ExportPlan, { kind: 'print' }> & { readonly outputPath: string });

export async function selectExportTarget(
  plan: ExportPlan,
  pickPath: () => Promise<string | null>,
): Promise<ExportTarget | null> {
  if (plan.kind === 'print') {
    return plan;
  }
  const outputPath = await pickPath();
  return outputPath === null ? null : { ...plan, outputPath };
}

/**
 * 由（格式，档位）定路由。
 *
 * * HTML：不看档位，直接出单文件 HTML。
 * * PDF + 快：浏览器打印 —— 快档存在的理由（`docs/02` §4.7）。
 * * PDF + 好/精：Typst 编译出 PDF。
 * * Typst + 好/精：出 `.typ` 源码。
 * * Typst + 快：面板给不出这个组合（`tiersFor('typst')` 不含快）；真到了
 *   就落回好档 —— 决策层是全函数，不抛异常，好档本来就是默认档。
 */
export function planExport(format: ExportFormat, tier: TemplateTier): ExportPlan {
  if (format === 'html') {
    return { kind: 'html' };
  }
  if (format === 'pdf' && tier === 'fast') {
    return { kind: 'print' };
  }
  const typstTier: TypstTier = tier === 'fast' ? DEFAULT_TIER : tier;
  return { kind: 'typst', tier: typstTier, pdf: format === 'pdf' };
}
