/**
 * 表格筛选。**纯函数**：返回新的 `TableModel`，**永不改输入**。
 *
 * ## 与"排序筛选绝不落盘"的关系
 *
 * 与 `sort.ts` 同一条红线（`model.ts` 的文件头写了理由）：筛选只可能改**这一次
 * 渲染**用的模型，而模型是从渲染树新造出来的 ⇒ 文件里永远是一张普通 GFM 表格。
 *
 * 另一条同样重要：**筛选不重编号**。`TableRow.index` 是原始行号，是映射回 DOM 的
 * 唯一钥匙（`paint.ts` 的 `paintOrder` 靠它把行搬回原处）。筛掉几行之后它必须保持
 * 原值 —— 重编号的症状是"筛完再排序，行被搬到别的行上去"，而屏幕上只是"顺序有点
 * 怪"，不报错。所以这里只 `filter`，一行都不新建。
 *
 * ## 只做两种谓词，别贪多
 *
 * 文本包含与数字比较。理由是这两种覆盖了表格筛选的绝大多数用法，而**每一种都要
 * 有语料**（本仓的纪律：一条判据写在几支里，就要有每一支的语料）。多一种谓词就多
 * 一批"写错了不报错"的分支 —— 例如"包含"要不要折叠大小写、"比较"遇到非数值格算
 * 不算命中，每一条都得单独定。
 *
 * ## 三种"坏输入"一律判成**这一条不生效**
 *
 * | 坏输入 | 判成 | 为什么不是"筛掉全部" |
 * |---|---|---|
 * | 列号越界 / 非整数 | 不生效 | 越界会让每一格都读成空 ⇒ 全部行被筛掉 ⇒ **表格空了**，而用户看不出原因（与 `sortRows` 的越界口径一致） |
 * | 比较值非有限（`NaN` / `±Infinity`） | 不生效 | `NaN > x` 恒假 ⇒ 同上。非有限值一律挡在入口（前端状态层五条） |
 * | 条件数组为空 | 原样返回 | 与 `sortRows(null)` 对称：取消筛选不需要重建 |
 *
 * "不生效"是**看得见**的（行还在，用户会去改输入）；"筛掉全部"是**看不见**的
 * （表格空了，没人知道是那一格输入有问题）。
 *
 * ## "包含"折叠大小写，用 `toLowerCase()` 而不是 `toLocaleLowerCase()`
 *
 * 用户打 `apple` 期望匹配 `Apple`，所以折叠。但**不能用 locale 版**：`toLocaleLowerCase`
 * 的结果依赖运行环境的 ICU 数据（土耳其语的 `I` 会变成 `ı`），于是"同一份文档在
 * 两台机器上筛出不同的行"。`toLowerCase()` 是**确定**的，与 `sort.ts` 选码点比较
 * 是同一个立场：结果不许依赖环境。
 *
 * ⚠️ 注意这与排序的"码点比较"不冲突：排序要的是**全序**（必须确定），筛选要的是
 * **匹配**（体验优先）。两者都确定，只是确定的规则不同。
 *
 * ## 数字比较用 `numericValue()` —— 与排序、列类型共用同一份解析
 *
 * 于是不会出现"右对齐了、按数值排了，但筛选按字符串比"这种半对。非数值格
 * （`N/A` / 空 / `v1.2`）在数字比较下**不匹配** —— 不是"当 0 比"。当成 0 会让
 * `> -1` 把一列 `N/A` 全选上，而用户以为那些格子有数值。
 */

import { cellAt, type TableModel } from './model.ts';
import { numericValue } from './number.ts';

/**
 * 比较谓词。**这张表是真源**：`CompareOp` 从它派生，测试遍历它生成语料。
 *
 * 派生而不是手写联合类型，是为了让"加一种比较"只改一处 —— 而测试那条
 * "每一个 op 都有一条语料"的表级不变量会自动覆盖新加的（与 `DIFF_ROW_KINDS`
 * 同款）。⚠️ 但**期望值仍要另写死一份**（工作约定 18）：测试里的期望表不许由
 * 本常量算出来，否则断言与实现一起动，怎么改都绿。
 */
export const COMPARE_OPS = ['gt', 'ge', 'lt', 'le', 'eq', 'ne'] as const;

/** 一种数字比较。 */
export type CompareOp = (typeof COMPARE_OPS)[number];

/**
 * 每个 op 的判据。`Record` 的键必须齐全 ⇒ **加一个 op 忘加实现是类型错误**
 * （本仓没有 `noImplicitReturns`，`switch` 漏 case 是**不会**报错的，所以这里
 * 用映射表而不是 `switch`）。
 */
const COMPARISONS: Readonly<Record<CompareOp, (left: number, right: number) => boolean>> = {
  gt: (left, right) => left > right,
  ge: (left, right) => left >= right,
  lt: (left, right) => left < right,
  le: (left, right) => left <= right,
  eq: (left, right) => left === right,
  ne: (left, right) => left !== right,
};

/**
 * 一个筛选条件。
 *
 * `column` 一律是**原表列号**（不是"筛完之后第几列"）。这条口径与
 * `table/view.ts` 里那几个状态一致：视图状态里的列号永远指原始列，
 * 只有最后投影到渲染时才会变成新列号 —— 否则"隐藏一列"会让排序/筛选指到别的列上。
 */
export type Filter =
  /** 文本包含。`query` 为空串时恒真（`includes('')` 是 `true`）—— 也就是"没在筛"。 */
  | { readonly kind: 'contains'; readonly column: number; readonly query: string }
  /** 数字比较。`value` 非有限时这一条不生效（见文件头）。 */
  | { readonly kind: 'compare'; readonly column: number; readonly op: CompareOp; readonly value: number };

/**
 * 这一格的文字**匹配**这条条件吗。
 *
 * ⚠️ 前提：`filter` 是**生效**的（列号合法、比较值有限）。守卫在 `isActiveFilter`
 * 里，**只此一处** —— 两处都判会互相兜底，于是两边各自都没有判据（T9e 第二批的
 * 教训）。所以这里对 `NaN` 之类的输入给的是"无意义但不会崩"的结果，而不是一个
 * 被守护过的答案。
 *
 * 单独导出有两个用处：① 让"谓词语义"有个可独立测的产物（不必造整张表）；
 * ② 视图将来要"把命中的那几个字标出来"时，问的就是这一格匹配不匹配。
 */
export function matchesFilter(text: string, filter: Filter): boolean {
  if (filter.kind === 'contains') {
    return text.toLowerCase().includes(filter.query.toLowerCase());
  }

  const value = numericValue(text);
  if (value === null) {
    return false;
  }
  return COMPARISONS[filter.op](value, filter.value);
}

/**
 * 这条条件**能不能生效**：列号得真的落在表里，比较值得是有限数。
 *
 * 判据是完整的（不只"形状合法"），所以它拿 `columnCount` 当参数。导出它是因为
 * 视图需要一个"这条条件现在有效吗"的回答（例如给无效的输入框一个标记）——
 * 而那个回答必须与筛选实际用的那一份**是同一份**，否则界面上说"有效"、筛选
 * 却跳过了它。
 */
export function isActiveFilter(filter: Filter, columnCount: number): boolean {
  if (!Number.isInteger(filter.column) || filter.column < 0 || filter.column >= columnCount) {
    return false;
  }
  if (filter.kind === 'compare' && !Number.isFinite(filter.value)) {
    return false;
  }
  return true;
}

/**
 * 按条件筛出表体行，返回**新的模型**。表头与列数原样带过去。
 *
 * * 没有一条条件生效（**含"条件数组为空"这一种**）→ 原样返回。取消筛选不需要
 *   重建，与 `sortRows(null)` 对称。⚠️ 这是一道早退，不是两道 —— 见 `filterRows`
 * * 多条生效 → **全部满足才留下**（AND）。多列筛选是"缩小范围"，不是"并集"
 *
 * 行上的 `index` **原样带过去**（见文件头"筛选不重编号"）。
 */
export function filterRows(table: TableModel, filters: readonly Filter[]): TableModel {
  // ⚠️ 这里**只有一道**早退。原来写了两道（`filters.length === 0` 与
  // `active.length === 0`），而它们在"空数组"这个输入上给出**同一个结果** ——
  // 突变验证里"删掉第一道"**逃逸**了（第二道把它兜住了）：两道守卫在返回值上
  // 完全等价，于是各自都没有判据。⇒ 按"没有判据的守卫不该存在"删掉第一道，
  // 它既没有可断言的差异，也不省什么（`[].filter(...)` 是免费的）。
  const active = filters.filter((filter) => isActiveFilter(filter, table.columnCount));
  if (active.length === 0) {
    return table;
  }

  const body = table.body.filter((row) =>
    active.every((filter) => matchesFilter(cellAt(row, filter.column)?.text ?? '', filter)),
  );

  return {
    header: table.header,
    body,
    columnCount: table.columnCount,
  };
}
