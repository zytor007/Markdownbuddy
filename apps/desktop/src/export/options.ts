/**
 * 导出面板里**每种格式露出哪几个选项**（T11f）。
 *
 * ## 它修的是什么
 *
 * T11f 让导出的 HTML 跟着版式走，`service.ts` 也确实把 `layout` 传下去了 ——
 * 但 `ExportDialog.tsx` 里的版式选择器包在 `format === 'typst' || format === 'pdf'`
 * 里，而面板的默认格式是 HTML。结果是"功能接通了、用户永远选不到"：HTML 永远按
 * 默认版式导出，**不报错**。
 *
 * 那个条件写在 JSX 里，没有任何判据能碰到它（`.tsx` 在裸 Node 里不跑）。
 * 所以把"哪种格式读哪个选项"抽成这张表，判据钉在 `options.test.ts`，
 * 面板只负责照表显示。
 *
 * ## 这张表必须与 `service.ts` 的读法一致
 *
 * * **版式**：三种格式都读（HTML 走 `exportCssFor`，Typst / PDF 走 `typstSource`；
 *   PDF 快档的打印路也吃版式 —— Print CSS 就是 `exportCssFor` 出的）。
 * * **模板档位**：只有 Typst / PDF 读 —— 封面、页眉、目录是分页产物的事，HTML
 *   那条路根本不看 `tier`。露出一个不起作用的选项，比藏起一个起作用的选项更糟：
 *   用户会以为"精档"的 HTML 和"好档"的不一样。
 * * **档位候选**（`tiersFor`）：Typst 只露好 / 精（快档没有 Typst 前导）；
 *   PDF 三档全露（快档走浏览器打印，见 `route.ts`）。候选从 `TEMPLATE_TIERS`
 *   派生，不在这里手抄第二份。
 */

import { TEMPLATE_TIERS, type TemplateTier } from '@markdownbuddy/md-export';

import type { ExportFormat } from '../ipc/types.ts';

/** 一种格式在面板上露出的选项。 */
export interface ExportFormatOptions {
  /** 版式选择器（技术文档 / 研报 / 论文 / 信纸）。 */
  readonly layout: boolean;
  /** 模板档位选择器（好 / 精 / 快，候选因格式而异，见 `tiersFor`）。 */
  readonly tier: boolean;
}

/** 三种格式各自读哪几个选项。键由 `ExportFormat` 逼着穷尽。 */
export const EXPORT_FORMAT_OPTIONS: Readonly<Record<ExportFormat, ExportFormatOptions>> = {
  html: { layout: true, tier: false },
  typst: { layout: true, tier: true },
  pdf: { layout: true, tier: true },
};

/** 面板照这个函数决定显示哪几个选择器。 */
export function exportOptionsFor(format: ExportFormat): ExportFormatOptions {
  return EXPORT_FORMAT_OPTIONS[format];
}

/** 快档排在两档之后 —— 这个顺序就是面板下拉的显示顺序（`docs/02` §4.7：好 / 精 / 快）。 */
const PDF_TIERS: readonly TemplateTier[] = [...TEMPLATE_TIERS, 'fast'];

/** 一种格式的档位候选。空数组 = 不露档位选择器（与 `exportOptionsFor` 的表一致）。 */
export function tiersFor(format: ExportFormat): readonly TemplateTier[] {
  if (format === 'html') {
    return [];
  }
  if (format === 'typst') {
    return TEMPLATE_TIERS;
  }
  return PDF_TIERS;
}
