/**
 * T9c 第六批 · **坐标通道 ②**：阅读态点中的那一格，翻译成源码侧的坐标。
 *
 * ## 这条通道的三段（本文件是中间那一段）
 *
 * | 段 | 在哪 | 是什么 |
 * |---|---|---|
 * | ① 写坐标 | `md-render/table/paint.ts`（第五批） | 每格 `data-row` / `data-column`；`RenderedDocument.tableStarts` 给顶层表的源码起点 |
 * | ② **翻译** | 本文件 + `reading/table/click.ts` | DOM 上的那一格 → `{ tableStart, ref }` |
 * | ③ 消费 | `editor/tableReveal.ts` + `EditorPane` | `{ tableStart, ref }` → 源码区间 → 选中 + 滚动 |
 *
 * 本文件只放**纯数据**那一半（零 DOM），所以每条判据都能在裸 Node 里断言。
 * 碰 DOM 的那一半在 `reading/table/click.ts`。
 *
 * ## ⚠️ 载荷为什么是 `tableStart` 而不是"第几张表"
 *
 * 因为"第几张表"要**两侧各数一次表**，而两套解析器（markdown-it 与 lezer）
 * 在表格上**已经被证伪**同口径（CRLF 文档下 lezer 不认表、markdown-it 认 ——
 * 见 `docs/04` §3 T9c 第五批）。按下标对齐的症状是"光标跳到**另一张表**上"，
 * 而且不报错。
 *
 * 于是载荷里带的是**源码偏移**（`tableStarts[i]` 的值）—— 一个可序列化的事实，
 * 由 markdown-it 自己那一遍解析产出，编辑态拿它去 lezer 树里问"哪张表在这一行"。
 * 下标只在**阅读态内部**用一次（DOM 里数第几张顶层表），两侧从不交换下标。
 *
 * ## ⚠️ 解析必须是**严格**的（`Number('')` 是 0）
 *
 * `data-row` / `data-column` 是 DOM 属性，也就是**字符串**。用 `Number()` 或
 * `parseInt()` 直接转有两个静默陷阱：
 *
 * * `Number('')` / `Number(' ')` 都是 **`0`** —— 属性被写成空串时会被当成"第 0 行第 0 格"，
 *   也就是**表头第一格**：用户点了一格，切过去光标停在另一格上，不报错。
 * * `parseInt('1.5')` 是 **`1`**、`parseInt('2abc')` 是 **`2`** —— 半个数就够它猜。
 *
 * 所以这里先过一道 `^\d+$`，认不出来一律交回 `null`（"这一格算不出来"），
 * 由上层如实放弃 —— 而不是猜一个格子出来。
 */

import { type CellRef } from '@markdownbuddy/md-editor';

/**
 * 用户在阅读态点中的那一格。
 *
 * 两个字段各自回答一件事：**哪张表**（源码偏移）与**表里的哪一格**（行号 + 列号）。
 * 合起来才是"源码里那一段"。
 */
export interface CellSelection {
  /**
   * 表的第一行在源码里的起点 —— `RenderedDocument.tableStarts` 里的那一项。
   *
   * ⚠️ 它是**行首**，不是表的第一个字符：顶层表缩进 1–3 个空格时两者差着那点缩进。
   * 所以编辑态那边查表用的是"起点落在这一行里"（`md-editor` 的 `tableOnLine`），
   * 不是"偏移正好等于 `Table.from`"。差这一点的症状是**点了什么都不发生** ——
   * 见 `tableOnLine` 的头注（那里有实测数据）。
   */
  readonly tableStart: number;
  /** 表里的哪一格。`row` 是 `TableRow.index`（表头 0、表体从 1 起），`column` 从 0 起。 */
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

/**
 * 第 `index` 张**顶层**表在源码里的起点。没有这一张就交回 `null`。
 *
 * ## 为什么要有这个函数（而不是让调用方直接 `tableStarts[index]`）
 *
 * 因为"下标 → 偏移"是这条通道的**全部假设**，它值得一个名字、一段理由和几条用例。
 * 假设是：阅读态 DOM 里第 `i` 个**顶层** `<table>`，就是 `tableStarts[i]` 那张。
 * 两边都出自**同一次 markdown-it 解析**（一个在 token 流上、一个在它渲染出的
 * DOM 上），所以这不是"跨解析器对齐"，是同一份结论的两种读法。
 *
 * 越界交回 `null` 而不是 `undefined`：调用方判"没有"的写法应当只有一种。
 */
export function tableStartOf(index: number, tableStarts: readonly number[]): number | null {
  return tableStarts[index] ?? null;
}

/**
 * 把"DOM 上数出来的第几张顶层表 + 两个坐标属性"收成一次点击的结论。
 *
 * 三个条件缺一不可，任一条不成立就交回 `null`（调用方什么都不做 —— 点了没反应
 * 比"点中了别的地方"安全得多）：
 *
 * 1. `index !== null` —— 被点的那一格在**顶层**表里（嵌套在引用块 / 列表项里的表
 *    不在 `tableStarts` 里，收了它就会让下标错位）；
 * 2. 两个坐标属性都解析得出来；
 * 3. `tableStarts` 里真的有这一张。
 *
 * 单独抽成一个函数是为了让"缺一不可"这条规则只有**一处**实现、一组用例 ——
 * 拆成两处调用的话，"顺序反了"（先取 `tableStarts` 再解析坐标）在断言里
 * 长得一模一样。
 */
export function cellSelectionFrom(
  index: number | null,
  row: string | null,
  column: string | null,
  tableStarts: readonly number[],
): CellSelection | null {
  if (index === null) {
    return null;
  }

  const ref = cellRefFrom(row, column);
  if (ref === null) {
    return null;
  }

  const tableStart = tableStartOf(index, tableStarts);
  return tableStart === null ? null : { tableStart, ref };
}
