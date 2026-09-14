/**
 * `tablePlan()` —— 从渲染树形状一路走到界面需要的全部东西。
 *
 * 与 `code/plan.ts` 同款：这是"渲染树形状"与"React 组件"之间**唯一的接缝**，
 * 所以它同时负责两件事：
 *
 * 1. **把树的形状收在这里。** 组件不需要知道 `thead` / `tbody` / `data-align`
 *    这些约定，也不需要自己去翻树。
 * 2. **把"不许抖动"这条纪律变成结构上的事实。** `availableCh`（可用宽度）
 *    只喂给 `scrolls` 一个判断，**绝不参与列宽计算** —— 见 `width.ts` 的文件头。
 *    只要没人往 `columnWidths()` 里塞可用宽度，列宽就不会随窗口大小变。
 *    （测试里有一条：改 `availableCh`，`widths` 必须逐项不变。）
 *
 * 注意 `scrolls` 与 `widths` 的**性质不同**：`scrolls` 本来就该随窗口变，
 * 它只是"要不要横向滚动"的开关；`widths` 是稳定量。把这两者混在一起算，
 * 就是"每次渲染抖动"的来源。
 */

import { type ColumnKind, columnAlignments, columnKinds } from './columns.ts';
import { type Align, type TableModel } from './model.ts';
import { type SortState, sortRows } from './sort.ts';
import { type ColumnWidth, columnWidths, totalWidth } from './width.ts';

/** 界面渲染一张表需要的全部数据。**纯可序列化**。 */
export interface TablePlan {
  /** 排序**之后**的模型。没排序时就是原模型。 */
  readonly model: TableModel;
  /** 每一列的类型（数字 / 文本 / 空）。 */
  readonly kinds: readonly ColumnKind[];
  /** 每一列最终的对齐（显式优先，否则数字列右对齐）。 */
  readonly alignments: readonly Align[];
  /** 每一列的宽度。**只由模型决定**，与 `availableCh` 无关。 */
  readonly widths: readonly ColumnWidth[];
  /** 各列宽度之和（全角字符数，1 = 一个汉字宽）。 */
  readonly totalCh: number;
  /** 总宽超过可用宽度 → 表格容器横向滚动（**不压缩列宽**）。 */
  readonly scrolls: boolean;
  /** 当前的排序状态。`null` = 文档顺序。 */
  readonly sort: SortState | null;
}

/** `tablePlan()` 的输入。 */
export interface TablePlanOptions {
  /** 当前排序状态。省略或 `null` = 文档顺序。 */
  readonly sort?: SortState | null;
  /** 容器可用宽度，单位全角字符数（与 `ColumnWidth.ch` 同口径，1 = 一个汉字宽）。 */
  readonly availableCh: number;
  /** 列宽下界，见 `MIN_COLUMN_CH`。 */
  readonly minCh?: number;
  /** 列宽上界，见 `MAX_COLUMN_CH`。 */
  readonly maxCh?: number;
}

/**
 * 整理一张表的渲染计划。
 *
 * 列宽从**排序后**的模型算 —— 这不影响结果（宽度取的是 max，与行序无关），
 * 好处是只有一份模型在流转，视图不会拿着两个版本。
 */
export function tablePlan(table: TableModel, options: TablePlanOptions): TablePlan {
  const model = sortRows(table, options.sort ?? null);

  // `exactOptionalPropertyTypes: true` 下不能直接传 `{ min: undefined }`，
  // 所以只把**真的给了值**的那一侧传下去（否则等于显式声明"用 undefined 当上下界"）。
  const widthOptions: { min?: number; max?: number } = {};
  if (options.minCh !== undefined) {
    widthOptions.min = options.minCh;
  }
  if (options.maxCh !== undefined) {
    widthOptions.max = options.maxCh;
  }

  const widths = columnWidths(model, widthOptions);
  const totalCh = totalWidth(widths);

  // ⚠️ 只有 `NaN` 是**有害**的非有限值：`totalCh > NaN` 恒为 `false`，
  // 于是一个"未知的可用宽度"会被静默当成"放得下" —— 右边几列被裁掉，
  // 而屏幕上没有任何提示（本项目最忌讳的那类事故）。
  // `+Infinity` 不需要特殊处理：它本来就该解释成"放得下"，而且比较天然成立。
  const scrolls = Number.isNaN(options.availableCh) ? true : totalCh > options.availableCh;

  return {
    model,
    kinds: columnKinds(model),
    alignments: columnAlignments(model),
    widths,
    totalCh,
    scrolls,
    sort: options.sort ?? null,
  };
}
