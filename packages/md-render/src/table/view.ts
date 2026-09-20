/**
 * 表格的**视图状态**：排序 + 筛选 + 列显隐，以及把它们施加到模型上的**唯一入口**。
 *
 * ## 为什么要有这个模块
 *
 * 三件事各自都是纯数据（`sort.ts` / `filter.ts` / `visibility.ts`），但**它们之间
 * 的顺序**是第四个决定 —— 而这个决定有两个落点就会分叉（T9e 的教训：判定只有一套，
 * 三条通路各写一遍，迟早只有一条被改对）。所以顺序在这里写死一次，别处只调
 * `applyView()`。
 *
 * ## 顺序：**筛选 → 排序 → 投影**，投影必须最后
 *
 * * **筛选与排序**：先筛后排 / 先排后筛在**并列项**上结果不同 —— 不过本仓的筛选
 *   （只 `filter`，保持相对顺序）与排序（并列一律以原始位置兜底）合起来让两者
 *   **等价**（`filter.test.ts` 有一条专门钉它）。等价归等价，顺序仍要写死一处：
 *   将来谁把筛选改成"按某列重排后再筛"，这处顺序就变成载荷性的了。
 * * **投影与另两件**：这个**不是**等价的。因为 `view` 里所有列号
 *   （`sort.column` / `filter.column` / `visibility` 的下标）一律是**源码列号**，
 *   一旦先投影，列号就整体左移 —— 隐藏第 0 列之后 `sort.column = 1` 会指到源码
 *   第 2 列上，于是"点表头排序"排的是旁边那一列，而屏幕上只是"顺序有点怪"。
 *
 * 所以：**判据全在源码列号上算完，最后才把列藏掉**。`view.test.ts` 有两条
 * "隐藏一列之后排序 / 筛选仍按源码列号生效"专门钉这一条。
 *
 * ## 视图状态可以序列化，但**绝不落盘**
 *
 * 三个字段都是纯数据（数字 / 字符串 / 数组），可以进会话文件（红线 3 的前提：
 * 视图状态与文档状态分家）。而它们影响的只有**这一次渲染**：`applyView()` 交回的
 * 是新模型，渲染树与磁盘上的字节一个都不动。
 */

import { filterRows, type Filter } from './filter.ts';
import { type TableModel } from './model.ts';
import { sortRows, type SortState } from './sort.ts';
import { projectTable, type ColumnProjection, type ColumnVisibility } from './visibility.ts';

/** 一张表的视图状态。三个字段的列号**一律是源码列号**（见文件头）。 */
export interface TableView {
  /** 排在哪一列、往哪个方向。`null` = 文档顺序。 */
  readonly sort: SortState | null;
  /** 逐列筛选条件，多条之间是 AND。 */
  readonly filters: readonly Filter[];
  /** 列可见性。长度不必等于列数 —— `projectTable` 会归一化。 */
  readonly visibility: ColumnVisibility;
}

/** 什么都不做的视图：不排序、不筛选、全列可见。 */
export const EMPTY_VIEW: TableView = { sort: null, filters: [], visibility: [] };

/**
 * 把视图施加到模型上，交回**只剩可见列的新模型**与列号映射。
 *
 * ⚠️ **三个函数的先后顺序就是这一段的全部内容**，不许重排（见文件头）。
 */
export function applyView(table: TableModel, view: TableView): ColumnProjection {
  const filtered = filterRows(table, view.filters);
  const sorted = sortRows(filtered, view.sort);
  return projectTable(sorted, view.visibility);
}

/** 视图的"账"：屏幕上还剩几行、藏了几列。UI 拿它写"已筛选，隐藏 N 行"。 */
export interface ViewSummary {
  /** 原表行数。 */
  readonly total: number;
  /** 这一份视图下屏幕上有的行数。 */
  readonly shown: number;
  /** 被藏起来的列数。 */
  readonly hiddenColumns: number;
}

/**
 * 三个数字，**都从管线结果推出来**（不是各自另算一遍）。
 *
 * ⚠️ `shown` 走完整管线（含投影）而不是"只筛一下"：投影今天不改行数，但那是一条
 * **不变量**而不是**定义** —— 多算一步，将来投影真的会改行数时这里不会静默错。
 */
export function viewSummary(table: TableModel, view: TableView): ViewSummary {
  const projection = applyView(table, view);
  return {
    total: table.body.length,
    shown: projection.model.body.length,
    hiddenColumns: table.columnCount - projection.model.columnCount,
  };
}
