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
import {
  normalizeVisibility,
  projectTable,
  toggleColumnVisibility,
  type ColumnProjection,
  type ColumnVisibility,
} from './visibility.ts';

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

// ── 界面动作 → 新视图（T10b） ─────────────────────────────────────────────
//
// 界面（`menu.ts` 的控件 + `paint.ts` 的监听）只做两件事：把一次点击/一次输入
// **翻译**成下面三个函数之一，再把交回的视图交给 `applyView()`。判断全在纯数据里，
// 于是"点第二列的复选框藏了第三列"这类错法在裸 Node 里就能钉住。
//
// 三个函数都**返回新对象、永不改输入**（与 `sort.ts` / `filter.ts` /
// `visibility.ts` 同款）。唯一的例外是"这次动作被拒绝"——那时返回的是**同一个
// 引用**（与 `toggleColumnVisibility` 的契约一致），因此判据可以写
// `assert.equal(next, before)` 而不是"内容相等"（内容相等在"切换一个已经可见的
// 列"时也会成立，那正是突变验证里逃逸过的形状）。

/** 换排序。`sort === null` 就是"回到文档顺序"。 */
export function withSort(view: TableView, sort: SortState | null): TableView {
  return { sort, filters: view.filters, visibility: view.visibility };
}

/**
 * 换某一列的筛选：`filter === null` 表示"这一列不筛"（把那条条件**删掉**）。
 *
 * 一个列同时只能有一条条件 —— 这是刻意的：界面上那一列只有一个输入框，
 * 允许同列多条的话，"清空输入框"就不知道该删哪一条，于是取消筛选会静默删错。
 *
 * 替换时**保持其余条件的相对顺序**（筛选之间是 AND，顺序不影响结果，但顺序影响
 * 断言的可读性 —— 而"顺序不该变"这件事写下来比事后猜便宜）。
 */
export function withColumnFilter(view: TableView, column: number, filter: Filter | null): TableView {
  if (filter !== null && filter.column !== column) {
    // 传进来的条件不是这一列的 = 调用方把列号搞错了。当场炸而不是"按参数里的
    // 列号存起来"：那种宽容会让"点第三列的输入框筛了第二列"变成一条**不报错**
    // 的错法，而屏幕上只是"筛出来的行不对"。
    throw new Error(
      `withColumnFilter 收到的条件属于第 ${String(filter.column)} 列，而参数说的是第 ` +
        `${String(column)} 列 —— 两者必须一致。`,
    );
  }

  const filters: Filter[] = [];
  for (const existing of view.filters) {
    if (existing.column !== column) {
      filters.push(existing);
    }
  }
  if (filter !== null) {
    filters.push(filter);
  }

  return { sort: view.sort, filters, visibility: view.visibility };
}

/**
 * 切换某一列的显隐。**"最后一列"会被拒绝**（返回同一个引用）—— 判据在
 * `visibility.ts` 里只写了一次，这里只是把视图的那一格换掉。
 *
 * ⚠️ 参数里有 `columnCount`，而且进来先**归一化**一次，这一步是**承重**的：
 * 初始视图的 `visibility` 是空数组（`EMPTY_VIEW`），而 `toggleColumnVisibility`
 * 对"列号不小于数组长度"一律**原样返回**（那是它自己的越界口径）。不归一化的话，
 * 用户点的第一个复选框会被静默拒绝 —— 界面上就是"勾选框点不动"，而
 * `projectTable` 那边照旧把空数组当成"全部可见"，于是渲染完全正常。
 */
export function withToggledColumn(
  view: TableView,
  column: number,
  columnCount: number,
): TableView {
  const before = normalizeVisibility(view.visibility, columnCount);
  const visibility = toggleColumnVisibility(before, column);
  if (visibility === before) {
    return view;
  }
  return { sort: view.sort, filters: view.filters, visibility };
}
