/**
 * 表格排序。**纯函数**：返回新的 `TableModel`，**永不改输入**。
 *
 * 这与一条红线直接相关：**排序筛选绝不落盘**。排序只能重排模型里的行；
 * 模型本身也是从渲染树新造出来的（见 `model.ts`），所以"点一下表头"最远只能
 * 影响到这一次渲染，文件里永远是一张普通 GFM 表格。
 *
 * ## 四条被判错都"不报错"的规则
 *
 * 1. **数字按数值比，其余按码点比。** 一条规则按整列的类型走是不够的：
 *    一列里混了 `10` 和 `N/A` 时整列是文本列，若全按字符串比，
 *    `'10' < '9'`（码点）→ 排序结果看起来就是坏的。所以**按格**判，
 *    两边都能解析成数就按数值比。这也让"混了占位符的数字列"排得对。
 *    再加一条**排名**（数在前、非数在后），否则比较器不满足传递性 ——
 *    见 `compareValues()` 的混合列排序，这条是"结果不许依赖引擎"的一部分。
 * 2. **空值永远排最后，不随方向翻转。** 天真的写法是"降序就把整段反向"，
 *    于是空值跑到最前面。空值是"没有"，不是"最小"。
 * 3. **并列必须保持文档顺序（稳定），降序时也不能反。** 同样地，
 *    "降序整段反向"会把并列的行倒过来。浏览器里 `Array.prototype.sort`
 *    今天确实是稳定的，但**实现不许依赖引擎**，所以并列一律以原始位置兜底。
 * 4. **列号越界 = 不排序。** 越界会让每一格都读成"空"，
 *    于是所有行并列、排出一个看起来像乱序的排列。
 *
 * ## 字符串比较用码点，不用 `localeCompare`
 *
 * 码点比较是**完全确定**的：同一份输入在任何机器、任何 ICU 数据下结果相同。
 * 代价是中文不按拼音、英文大写在小写前。列宽那条"禁止抖动"的纪律同样适用于
 * 排序结果 —— 换成一个隐式的 locale 排序会让结果依赖运行环境。
 * 将来要拼音序，就**显式**引入一个固定 locale 的 collator 并配用例，
 * 而不是让 `localeCompare()` 的默认行为悄悄决定。
 */

import { cellAt, type TableModel, type TableRow } from './model.ts';
import { classifyCell } from './number.ts';

/** 排序方向。 */
export type SortDirection = 'asc' | 'desc';

/** 排在哪一列、往哪个方向排。 */
export interface SortState {
  readonly column: number;
  readonly direction: SortDirection;
}

/**
 * 一个单元格的排序依据。
 *
 * `numeric` 是 `null` 表示"不是数值"。**判定共用 `classifyCell()`** ——
 * 与"列要不要右对齐"共用同一份解析，所以不会出现"右对齐了但按字符串排"这种半对。
 */
export interface SortKey {
  readonly blank: boolean;
  readonly numeric: number | null;
  readonly text: string;
}

type SortValue = number | string | null;

interface Entry {
  readonly row: TableRow;
  readonly position: number;
  readonly value: SortValue;
}

// Reversing a sort reuses the parsed keys. A new or filtered table gets
// its own keys, and switching columns replaces the previous set.
const lastColumn = new WeakMap<TableModel, { column: number; entries: readonly Entry[] }>();

function entriesFor(table: TableModel, column: number): Entry[] {
  const cached = lastColumn.get(table);
  if (cached?.column === column) return cached.entries.slice();
  const entries = table.body.map((row, position) => ({
    row,
    position,
    value: sortValue(cellAt(row, column)?.text ?? ''),
  }));
  lastColumn.set(table, { column, entries });
  return entries.slice();
}

/** Keep the original text for string comparison, and parse each numeric cell once. */
function sortValue(text: string): SortValue {
  const cell = classifyCell(text);
  if (cell.kind === 'number') return cell.value;
  return cell.kind === 'blank' ? null : cell.text;
}

/**
 * 一列的排序依据，按文档顺序一行一个。
 *
 * 单独导出有两个用处：① 让"每行只解析一次"这件事有个具名的、可断言的产物；
 * ② 视图要判断"这一列能不能按数字排"（例如表头显示排序箭头）时不必自己再解析。
 */
export function columnSortKeys(table: TableModel, column: number): readonly SortKey[] {
  return table.body.map((row) => {
    const text = cellAt(row, column)?.text ?? '';
    const value = sortValue(text);
    return { blank: value === null, numeric: typeof value === 'number' ? value : null, text };
  });
}

/**
 * 按格的比较规则比两个格子的文字。**这是个全序**（可导出、可独立测）：
 *
 * 1. 空值 > 非空（空值在后）
 * 2. 数字 < 非数字（数字组在前）
 * 3. 同组内：数字按数值、文本按码点
 *
 * 导出它是因为"比较器是不是全序"这件事**没法从排序结果反推** ——
 * 由结果本身推导出的顺序当然是全序（那是排序的定义），
 * 这种断言永远不会红。要让这条有牙，就必须直接对比较器做三方传递性检查。
 * 视图也可能需要它（例如"这一列已经有序了吗"）。
 */
export function compareCellText(left: string, right: string): number {
  return compareValues(sortValue(left), sortValue(right), 'asc');
}

/** Empty cells always come last. Direction only affects nonempty values. */
function compareValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;

  // Group numbers together so mixed values (e.g. '2', '10', '1a') stay transitive.
  let order: number;
  if (typeof a === 'number') {
    order = typeof b === 'string' || a < b ? -1 : 1;
  } else {
    order = typeof b === 'number' || a > b ? 1 : -1;
  }
  return direction === 'asc' ? order : -order;
}

/**
 * 按 `sort` 重排表体，返回**新的模型**。表头与列数原样带过去。
 *
 * * `sort === null` → 原样返回（模型本来就是文档顺序，取消排序不需要重建）
 * * 列号越界 / 非整数 → 原样返回（见文件头第 4 条）
 *
 * 行上的 `index` 是**原始行号**，重排后不再表示位置 —— 视图要靠它把行映射回
 * 文档位置（例如"跳到这一行"），所以这里不重编。
 */
export function sortRows(table: TableModel, sort: SortState | null): TableModel {
  if (sort === null) {
    return table;
  }
  if (!Number.isInteger(sort.column) || sort.column < 0 || sort.column >= table.columnCount) {
    return table;
  }

  // 装饰-排序-去装饰：每行只解析一次。把 `classifyCell()` 塞进比较函数会在
  // O(n log n) 次比较里重复解析同一格（1000 行约两万次而非一千次），
  // 数值分类还需要处理千分位与货币符号。
  const entries = entriesFor(table, sort.column);

  if (entries.every((entry): entry is Entry & { value: number } => typeof entry.value === 'number')) {
    const sign = sort.direction === 'asc' ? 1 : -1;
    entries.sort((a, b) => sign * (a.value - b.value) || a.position - b.position);
  } else {
    entries.sort((a, b) => compareValues(a.value, b.value, sort.direction) || a.position - b.position);
  }

  return {
    header: table.header,
    body: entries.map((entry) => entry.row),
    columnCount: table.columnCount,
  };
}

/**
 * 点一下第 `column` 列的表头，排序状态该变成什么。三态循环：无 → 升 → 降 → 无。
 *
 * 换一列时**从升序重新开始**，不继承上一列的方向 —— 继承是常见写法，
 * 但用户点了新的一列却看到降序，会以为"这列是反的"。
 *
 * @param current 当前的排序状态（`null` = 没排）
 * @param column 被点的那一列
 */
export function nextSortDirection(current: SortState | null, column: number): SortState | null {
  if (current === null || current.column !== column) {
    return { column, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { column, direction: 'desc' };
  }
  return null;
}
