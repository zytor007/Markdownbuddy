/**
 * 列的类型判定与对齐决策。
 *
 * ## 判据：**全部非空单元格都得是数字**，才叫数字列
 *
 * 这不是"多数表决"。理由是两种错法的代价不对称：
 *
 * | 判法 | 一列 9 个数字 + 1 个 `N/A` | 评价 |
 * |---|---|---|
 * | 多数表决 | 判成数字列 → **右对齐**，那个 `N/A` 也跟着右对齐 | 看起来像排版坏了 |
 * | 全都要是 | 判成文本列 → 左对齐 | 只是没那么好看，**一眼看得出是保守选择** |
 *
 * 而且"多数"的阈值本身没法讲清楚（60%？90%？），任何阈值都会在某个真实表格上
 * 显得随便。全都要是则有一个能一句话说清的定义。
 *
 * ⚠️ 改这一条之前请先想清楚上面这张表；它不是"顺手放松一点"的地方。
 * 真要支持"数值列里混少量占位符"，正确做法是**让用户显式指定列类型**
 * （或认出一张显式的占位符表：`N/A` `-` `—` `–`），而不是放宽判定。
 *
 * ## 显式对齐永远最高优先
 *
 * 用户在分隔行里写了 `---:`，那是一条**指令**，不是建议。所以
 * `resolveAlignment()` 的顺序是：显式 → （数字列 ? 右 : 左）。
 */

import { columnBodyTexts, type Align, type TableModel } from './model.ts';
import { classifyCell } from './number.ts';

/** 列的类型。 */
export type ColumnKind =
  /** 非空单元格**全部**是明确的数值。 */
  | 'number'
  /** 其余（含"有数字也有别的"）。 */
  | 'text'
  /** 这一列全是空的。 */
  | 'blank';

/**
 * 判一列的类型。
 *
 * 空单元格**不参与**判定（`''` 不是"非数字"，是"没内容"）。
 * 全是空 → `blank`；否则要求每一个非空单元格都是数字。
 */
export function detectColumnKind(values: readonly string[]): ColumnKind {
  let sawValue = false;

  for (const value of values) {
    const classified = classifyCell(value);
    if (classified.kind === 'blank') {
      continue;
    }
    sawValue = true;
    if (classified.kind !== 'number') {
      return 'text';
    }
  }

  return sawValue ? 'number' : 'blank';
}

/**
 * 每一列的类型。
 *
 * ⚠️ 只看**表体**格子（`columnBodyTexts`），**不含表头** —— 表头是标签。
 * 把 `数量` 这种标签算进去，每一列都会是 `text`，数字右对齐会**永不生效**，
 * 而且手造的、没表头的测试树里一切正常（详见 `model.ts` 的注释）。
 */
export function columnKinds(table: TableModel): readonly ColumnKind[] {
  const kinds: ColumnKind[] = [];
  for (let column = 0; column < table.columnCount; column += 1) {
    kinds.push(detectColumnKind(columnBodyTexts(table, column)));
  }
  return kinds;
}

/**
 * 决定一列最终怎么对齐。
 *
 * @param explicit `data-align` 里写的。写了就以它为准 —— 用户的指令优先。
 * @param kind 列的类型。
 */
export function resolveAlignment(explicit: Align | null, kind: ColumnKind): Align {
  if (explicit !== null) {
    return explicit;
  }
  return kind === 'number' ? 'right' : 'left';
}

/**
 * 每一列写在哪里的对齐（来自 `data-align`）。
 *
 * 取**表头**那一格的；表头没有（或整张表没有表头）就顺着表体往下找第一个写了
 * 的。`render.ts` 会把整列的对齐写在每一个格子上（都来自分隔行），所以真实
 * 文档里"表头没有而表体有"不会出现 —— 但规则要有定义，否则那种手造输入的行为
 * 是随机的。测试里用手造的参差表把这条规则钉住。
 */
export function explicitAlignments(table: TableModel): readonly (Align | null)[] {
  const aligns: (Align | null)[] = [];

  for (let column = 0; column < table.columnCount; column += 1) {
    aligns.push(findExplicitAlign(table, column));
  }

  return aligns;
}

function findExplicitAlign(table: TableModel, column: number): Align | null {
  const headerCell = table.header?.cells[column];
  if (headerCell !== undefined && headerCell.align !== null) {
    return headerCell.align;
  }

  for (const row of table.body) {
    const cell = row.cells[column];
    if (cell !== undefined && cell.align !== null) {
      return cell.align;
    }
  }

  return null;
}

/** 每一列最终的对齐。 */
export function columnAlignments(table: TableModel): readonly Align[] {
  const kinds = columnKinds(table);
  const explicit = explicitAlignments(table);

  return kinds.map((kind, column) => resolveAlignment(explicit[column] ?? null, kind));
}
