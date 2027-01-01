/**
 * 列宽：**纯函数**，而且**与视口无关**。
 *
 * ## 为什么"稳定"是个硬要求
 *
 * 列宽一旦参与"看一眼就重算"，就会出现**抖动**：滚动时列宽跳一下、窗口大小变一下
 * 文字重排一下、虚拟化把某些行移出视口后宽度又变 —— 用户看到的是整张表在抖。
 *
 * 抖动的根因只有两个，这里各断一条：
 *
 * 1. **宽度依赖"当前可见的行"。** 若只按视口里的行算自然宽度，滚动就会改宽度。
 *    → 本模块只接受 `TableModel`（全表），**没有任何"视口 / 可见行"参数**，
 *      未来也不许加；测试里用"任意改变行序，宽度必须逐项不变"把这条钉住。
 * 2. **宽度依赖可用宽度。** 常见写法是"总宽超了就按比例压缩各列"。那会让
 *    窗口宽度变化直接改列宽 —— 而且把宽表挤成竖排。
 *    → `columnWidths()` **不接受可用宽度**；宽表由外层横向滚动，
 *      所以 `tablePlan()` 里 `availableCh` 变化时 `widths` 必须逐项不变（有断言）。
 *
 * ## 单位是"全角字符宽"
 *
 * 与 `visualWidth()` 同口径：**全宽字 = 1，其余 = 0.5**，即一个单位 = 一个汉字的宽度
 * = 两个 ASCII 字符。所以 `ch: 3` 是"三个汉字宽"，不是"三个字符宽" ——
 * 后面那几个常量都按这个口径读。
 *
 * 复用 `visualWidth()` 而不是另写一份：两份口径迟早分叉，而分叉的症状是
 * "有的列宽了半格"——没人会去查代码。
 *
 * ## ⚠️ 表头**要**算进列宽（和列类型判定**正好相反**）
 *
 * `columns.ts` 里表头是**标签**，判列类型时必须排除，否则数字列判定永不生效。
 * 这里表头是**要显示的文字**，少算了会让表头被截断。
 * 同一样东西在两处取相反的规则 —— 所以两处各有断言，别顺手复制另一个模块的写法。
 */

import { visualWidth } from '../block.ts';
import { cellAt, type TableModel } from './model.ts';

/** 一列的宽度。单位是**全角字符宽**（与 `visualWidth()` 同口径，1 = 一个汉字宽）。 */
export interface ColumnWidth {
  readonly column: number;
  /** 内容自然宽度（未夹）。 */
  readonly natural: number;
  /** 最终宽度 = `natural` 夹到 `[min, max]`。`ch !== natural` 说明被夹过。 */
  readonly ch: number;
}

/** 一列至少这么宽（3 = 三个汉字宽）。再窄连两个汉字都放不下，表头会变成一列单字。 */
export const MIN_COLUMN_CH = 3;

/**
 * 一列至多这么宽（24 = 二十四个汉字宽 ≈ 48 个 ASCII 字符）。
 *
 * 超过就换行/截断。这个数不是随手定的：24 个汉字已经接近正文的阅读宽度上限
 * （再宽，眼睛从行尾回到行首要横跳），而超出它的列通常是"长描述"而不是"数据" ——
 * 让它换行比让它把表撑出屏幕好。
 */
export const MAX_COLUMN_CH = 24;

/** 列宽的上下限。 */
export interface ColumnWidthOptions {
  readonly min?: number;
  readonly max?: number;
}

/**
 * 每列的自然宽度：**全表**（表头 + 表体）里最宽的那一格。
 *
 * 空格的宽度照算（`visualWidth('') === 0`），空单元格不加宽 ——
 * 这没问题：全空的一列自然宽度是 0，会被夹到 `min`。
 */
export function naturalColumnWidths(table: TableModel): readonly number[] {
  const widths: number[] = [];

  for (let column = 0; column < table.columnCount; column += 1) {
    let widest = 0;

    // 表头**要**算（见文件头）。顺序不影响结果 —— 取的是 max。
    if (table.header !== null) {
      widest = Math.max(widest, visualWidth(cellAt(table.header, column)?.text ?? ''));
    }
    for (const row of table.body) {
      widest = Math.max(widest, visualWidth(cellAt(row, column)?.text ?? ''));
    }

    widths.push(widest);
  }

  return widths;
}

/**
 * 每一列的宽度。**纯函数**：同一个表 → 同一组数，且与行序、视口、时间都无关。
 *
 * `min > max` 时以 `min` 为准（`max` 提到 `min`）—— 否则夹取的上界比下界还低，
 * 结果会取决于先夹哪一边，同一份输入可能给出两个答案。规矩要有定义，
 * 否则那种输入的行为是随机的。
 */
export function columnWidths(table: TableModel, options: ColumnWidthOptions = {}): readonly ColumnWidth[] {
  const rawMin = options.min ?? MIN_COLUMN_CH;
  const rawMax = options.max ?? MAX_COLUMN_CH;

  // 非有限值挡在入口：`Math.min(1, Math.max(0, NaN))` 还是 `NaN`，
  // 一个 NaN 宽度会让整列的计算样式变成 `NaNch`（浏览器直接丢弃该声明 → 列宽回归默认）。
  const min = Number.isFinite(rawMin) ? Math.max(0, rawMin) : MIN_COLUMN_CH;
  const max = Math.max(min, Number.isFinite(rawMax) ? rawMax : MAX_COLUMN_CH);

  return naturalColumnWidths(table).map((natural, column) => ({
    column,
    natural,
    ch: Math.min(max, Math.max(min, natural)),
  }));
}

/** 各列宽度之和（全角字符数）。宽表判定与"要不要横向滚动"用。 */
export function totalWidth(widths: readonly ColumnWidth[]): number {
  let total = 0;
  for (const width of widths) {
    total += width.ch;
  }
  return total;
}

// A short label column should remain compact when only an occasional entry
// needs to wrap. Count width buckets on the original rows, including the
// header as a lower bound. No sorting or per-cell allocation is required.
export function readingColumnSize(table: TableModel, column: number) {
  const header = visualWidth(table.header?.cells[column]?.text ?? '');
  let small = 0, label = 0, short = 0, medium = 0;
  for (const row of table.body) {
    const text = row.cells[column]?.text ?? '';
    // Even supplementary characters occupy at least 1/4 em per UTF-16 unit.
    if (text.length > 112) continue;
    const width = visualWidth(text);
    if (width <= 3) small++;
    if (width <= 6) label++;
    if (width <= 10) short++;
    if (width <= 28) medium++;
  }
  const required = Math.ceil(table.body.length * .75);
  if (header <= 3 && small >= required) return 'small';
  if (header <= 6 && label >= required) return 'label';
  if (header <= 10 && short >= required) return 'short';
  if (header <= 28 && medium >= required) return 'medium';
  return 'text';
}
