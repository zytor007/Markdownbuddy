/**
 * 表格 → 图表的**纯数据层**（T10d，M4-a 的 L2"选中列生成图表"）。
 *
 * ## 这一层是什么（以及不是什么）
 *
 * 把"一张表 + 当前列显隐 + 图表类型"翻译成一份 **ECharts option**（纯 JSON 形状），
 * 外加把它包成 ` ```echarts ` 围栏的源码串。它**不** import echarts、**不**碰 DOM、
 * **不**写盘 —— 与 `table/` 其余模块同一条口径（红线：渲染核心零运行时依赖）。
 * 真渲染交给已有的图块管线（`graph/echarts.ts` 的 SSR 适配器），落盘插入交给界面接线批。
 *
 * ## 三个开工前与用户确认过的决策（下一批不需要再问）
 *
 * 1. **选列口径 = 复用列显隐**：可见列即图表列，不新增一套选列状态。
 *    **首个可见列作类目轴（X）**，其余可见列里**数值列**作系列（Y）。
 * 2. **落盘形态 = 插入 ` ```echarts ` 围栏**（生成图表是独立的显式动作，不受
 *    "排序/筛选绝不落盘"那条红线约束 —— 那条只管视图操作）。本层只产出围栏串，
 *    插到源码哪个位置是接线批的事。
 * 3. **本批终点 = 纯数据层 + SVG 判据**；界面接线（按钮/面板）另立一批。
 *
 * ## 为什么系列只收数值列
 *
 * 复用 `columns.ts` 的 `detectColumnKind`（只看表体、空单元格不参与判定）——
 * 与数字右对齐用的是**同一份**列类型判定，不另写一套"什么算数字"。
 * 文本列进 series 只会画出一堆 NaN/空图元，还不如明确排除。
 *
 * ## 为什么空单元格给 `null` 而不是 0
 *
 * `null` 在 ECharts 里是"这个点没有数据"（折线断开 / 柱状留空），0 是"有一个值为零的点"。
 * 把空表画成 0 会凭空造出一个不存在的谷值，误导读图的人。判定与取值都用
 * `number.ts` 的 `numericValue`（排序用的就是它）， blank → null。
 */

import { columnKinds } from './columns.ts';
import { columnBodyTexts, type TableModel } from './model.ts';
import { numericValue } from './number.ts';
import { projectTable, type ColumnVisibility } from './visibility.ts';

/** 图表类型。docs/02 §4.4 L2 写的是"柱状/折线"两种。 */
export type ChartType = 'bar' | 'line';

/** 两种类型的清单（穷尽性判据用）。 */
export const CHART_TYPES: readonly ChartType[] = ['bar', 'line'];

/** 生成失败的原因。判别联合，调用方按 reason 查文案（不解析 detail）。 */
export type ChartFailureReason =
  /** 表体没有行，画不出任何点。 */
  | 'no-rows'
  /** 除类目轴外没有数值列，没有可画的系列。 */
  | 'no-numeric-series';

/** 一条系列：名字取表头，data 与表体行一一对应（空单元格为 null）。 */
export interface ChartSeries {
  readonly name: string;
  readonly type: ChartType;
  readonly data: readonly (number | null)[];
}

/** 交给 ECharts 的 option（纯 JSON 形状，可直接 JSON.stringify 进围栏）。 */
export interface TableChartOption {
  readonly xAxis: { readonly type: 'category'; readonly data: readonly string[] };
  readonly yAxis: { readonly type: 'value' };
  readonly series: readonly ChartSeries[];
}

/** 成功：option + 可见列→源码列的映射（接线/审计要知道喂的是哪几列）。 */
export interface TableChartSuccess {
  readonly ok: true;
  readonly option: TableChartOption;
  readonly sourceColumns: readonly number[];
}

/** 失败：reason + 一句排查线索（不是界面文案）。 */
export interface TableChartFailure {
  readonly ok: false;
  readonly reason: ChartFailureReason;
  readonly detail: string;
}

export type TableChartOutcome = TableChartSuccess | TableChartFailure;

const fail = (reason: ChartFailureReason, detail: string): TableChartFailure => ({
  ok: false,
  reason,
  detail,
});

/**
 * 把表投影到可见列，再翻译成 ECharts option。
 *
 * 首个可见列 = 类目轴；其余可见数值列 = 系列。失败返回判别联合，**不抛**
 * （"画不出图"是正常业务结论，不是调用方写错）。
 */
export function tableChartOption(
  table: TableModel,
  visibility: ColumnVisibility,
  type: ChartType = 'bar',
): TableChartOutcome {
  const { model, sourceColumns } = projectTable(table, visibility);

  // ⚠️ 不另设"没有可见列"一支：`normalizeVisibility` 有"至少留一列"兜底，
  // 投影后不可能一列不剩；真·零列表会落到下面 no-rows / no-numeric-series，
  // 多一支不可达的失败原因只会让调用方多查一个永远不出现的文案。
  if (model.body.length === 0) {
    return fail('no-rows', '表体没有行，画不出任何点');
  }

  const kinds = columnKinds(model);
  // 系列 = 除首列（类目轴）外的可见数值列。首列即便是数值也作类目轴（决策 1）。
  const seriesColumns: number[] = [];
  for (let column = 1; column < model.columnCount; column += 1) {
    if (kinds[column] === 'number') {
      seriesColumns.push(column);
    }
  }
  if (seriesColumns.length === 0) {
    return fail('no-numeric-series', '除类目轴外没有数值列，没有可画的系列');
  }

  const series: ChartSeries[] = seriesColumns.map((column) => ({
    name: model.header?.cells[column]?.text ?? `列 ${(sourceColumns[column] ?? column) + 1}`,
    type,
    data: model.body.map((row) => numericValue(row.cells[column]?.text ?? '')),
  }));

  return {
    ok: true,
    option: {
      xAxis: { type: 'category', data: columnBodyTexts(model, 0) },
      yAxis: { type: 'value' },
      series,
    },
    sourceColumns,
  };
}

/**
 * 把 option 包成 ` ```echarts ` 围栏源码（落盘插入用）。
 *
 * 语言标识用规范名 `echarts`（`graph/kind.ts` 的 GraphEngine 之一），于是插进去的
 * 围栏直接走已有图块管线渲染/导出，不需要第二套图表出口。JSON 用两空格缩进 ——
 * 围栏是给人看的源码，不是压缩产物。
 */
export function chartFenceSource(option: TableChartOption): string {
  return `\`\`\`echarts\n${JSON.stringify(option, null, 2)}\n\`\`\``;
}

/**
 * 把围栏插到表格块**之后**，交回新源码（落盘插入的纯数据一半）。
 *
 * `range` 是表格块的源码区间（`Block.range`，半开，`to` 指向表格后那一行的行首）。
 * 插入点在 `to`：**表格本身的字节一个不动**，前后缀原样保留，只在中间塞围栏。
 *
 * 分隔口径：围栏要**独立成块** —— 前面留一个空行、后面终止围栏行再留一个空行。
 * 已有空行就不重复加（`before` 以 `\n\n` 结尾 / `after` 以 `\n` 开头时少补），
 * 免得插一次图表多出三四行空白。区间不合法（越界 / 反序）交回 `null`，不静默插错地方。
 */
export function insertChartFence(
  source: string,
  range: { readonly from: number; readonly to: number },
  fence: string,
): string | null {
  const { from, to } = range;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > source.length) {
    return null;
  }
  const before = source.slice(0, to);
  const after = source.slice(to);
  const preSep =
    before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const postSep = after === '' ? '\n' : after.startsWith('\n') ? '\n' : '\n\n';
  return before + preSep + fence + postSep + after;
}