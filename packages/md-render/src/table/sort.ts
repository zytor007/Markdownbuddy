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
 *    详见 `compareKeys()` 里那段反例，这条是"结果不许依赖引擎"的一部分。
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
import { numericValue } from './number.ts';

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
 * `numeric` 是 `null` 表示"不是数值"。**判定用的就是 `numericValue()`** ——
 * 与"列要不要右对齐"共用同一份解析，所以不会出现"右对齐了但按字符串排"这种半对。
 */
export interface SortKey {
  readonly blank: boolean;
  readonly numeric: number | null;
  readonly text: string;
}

/** 一个待排的行（装饰-排序-去装饰，见 `sortRows`）。 */
interface Entry {
  readonly row: TableRow;
  /** 在文档里的原始位置 —— 并列时的兜底，也是"稳定"的唯一依据。 */
  readonly position: number;
  readonly key: SortKey;
}

/** 从一格的**可见文字**造排序键。 */
function keyOfText(text: string): SortKey {
  return {
    blank: text.trim() === '',
    numeric: numericValue(text),
    text,
  };
}

function keyOf(row: TableRow, column: number): SortKey {
  return keyOfText(cellAt(row, column)?.text ?? '');
}

/**
 * 一列的排序依据，按文档顺序一行一个。
 *
 * 单独导出有两个用处：① 让"每行只解析一次"这件事有个具名的、可断言的产物；
 * ② 视图要判断"这一列能不能按数字排"（例如表头显示排序箭头）时不必自己再解析。
 */
export function columnSortKeys(table: TableModel, column: number): readonly SortKey[] {
  return table.body.map((row) => keyOf(row, column));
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
  const a = keyOfText(left);
  const b = keyOfText(right);

  if (a.blank !== b.blank) {
    return a.blank ? 1 : -1;
  }

  return compareKeys(a, b);
}

/**
 * 按 (排名, 值) 的字典序比两个键。返回负数 / 0 / 正数。
 *
 * 三种情形的排名：空 = 最后、数字 = 最前、文本 = 中间。
 * 同一个排名内比自己的那个量。**这种"先分排名再比值"的写法才是全序** ——
 * 见下面那段关于传递性的注释。
 */
function compareKeys(a: SortKey, b: SortKey): number {
  // 空就是空：`'   '` 与 `'\t'` 是同一个意思，比它们的空白字符码点毫无意义。
  // 判成并列后由原始位置兜底，所以仍然确定，而且"空值多少不影响先后"更合直觉。
  if (a.blank && b.blank) {
    return 0;
  }

  const aNumeric = a.numeric !== null;
  const bNumeric = b.numeric !== null;

  // ⚠️ 一边是数、一边不是时，**必须**有一个明确的先后，不能落到字符串比较上。
  //
  // 否则比较器会**不满足传递性**，排序结果就依赖引擎内部实现（同一份输入在不同
  // V8 版本里可能排出不同顺序）。反例（把"数字"和"看起来像数字的文本"混在一列）：
  //
  //     `'2'` vs `'10'` → 两边都是数 → 按数值：`'2' < '10'`
  //     `'10'` vs `'1a'` → 落到字符串 → `'10' < '1a'`
  //     `'1a'` vs `'2'` → 落到字符串 → `'1a' < '2'`
  //
  //   → `'2' < '10' < '1a' < '2'`，成环。`Array.prototype.sort` 拿到这种比较器
  //   时结果是实现定义的 —— 而"排出来的顺序取决于引擎"正是本项目最忌讳的那类
  //   "不报错但结果不对"。
  //
  // 加一条排名（数在前、非数在后）后，(排名, 值) 的字典序是个**全序**：
  // 同排名内比自己的那个量，跨排名比排名。这也符合直觉 ——
  // 一列里混着 `9` / `10` / `N/A` 时，用户期望两个数按大小排在一起。
  if (aNumeric !== bNumeric) {
    return aNumeric ? -1 : 1;
  }

  if (aNumeric && bNumeric) {
    const left = a.numeric as number;
    const right = b.numeric as number;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  // 都不是数 → 码点比较（见文件头）。`<` / `>` 就是码点序，不经过 locale。
  return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
}

/**
 * 两个条目比大小。
 *
 * 结构刻意分成三段，因为三段的"要不要看方向"不一样：
 * 空值段**不看**方向（永远在后），数值段**看**方向，并列兜底也**不看**方向。
 * 写成"先算一个基准值再统一取反"是最容易把后两条写错的写法 ——
 * 统一取反会让空值跑到最前、并列倒序。
 */
function compareEntries(a: Entry, b: Entry, direction: SortDirection): number {
  if (a.key.blank !== b.key.blank) {
    return a.key.blank ? 1 : -1;
  }

  const base = compareKeys(a.key, b.key);
  if (base !== 0) {
    return direction === 'desc' ? -base : base;
  }

  return a.position - b.position;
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

  // 装饰-排序-去装饰：每行只解析一次。把 `numericValue()` 塞进比较函数会在
  // O(n log n) 次比较里重复解析同一格（1000 行约两万次而非一千次），
  // 而 `numericValue()` 每次要跑两条正则。
  const entries: Entry[] = table.body.map((row, position) => ({
    row,
    position,
    key: keyOf(row, sort.column),
  }));

  entries.sort((a, b) => compareEntries(a, b, sort.direction));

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
