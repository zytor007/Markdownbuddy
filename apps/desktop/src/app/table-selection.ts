/** 阅读态表格单元格在当前文档中的位置。 */
import type { CellRef, SourceRange } from '@markdownbuddy/md-editor';

export interface CellSelection {
  /** 顶层表格在已解析正文里的完整源码区间。 */
  readonly table: SourceRange;
  readonly ref: CellRef;
}

/** 非负整数的十进制写法。见文件头注那段"解析必须严格"。 */
const COORDINATE = /^\d+$/;

/**
 * 一个坐标属性 → 数字。`null` / 空串 / 小数 / 负数 / 十六进制 / 夹带字母一律 `null`。
 *
 * ⚠️ 交回 `null` 而**不是** `0`：`0` 是一个合法的坐标（表头第一格），
 * 拿它当"解析失败"的哨兵就等于把"认不出来"变成"点中了表头第一格"。
 */
export function cellCoordFrom(text: string | null): number | null {
  return text !== null && COORDINATE.test(text) ? Number(text) : null;
}

/** 两个坐标属性 → 一格。任一个认不出来就整格放弃。 */
export function cellRefFrom(row: string | null, column: string | null): CellRef | null {
  const parsedRow = cellCoordFrom(row);
  const parsedColumn = cellCoordFrom(column);
  return parsedRow === null || parsedColumn === null
    ? null
    : { row: parsedRow, column: parsedColumn };
}
