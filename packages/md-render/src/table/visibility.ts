/**
 * 列显隐。**纯函数**：返回新的结构，**永不改输入**。
 *
 * ## 落法是**整列从渲染树里移除**，不是 CSS `display: none`
 *
 * 这是本模块存在的主要理由。用 `display: none` 藏一列，DOM 里那一列**还在**，
 * 于是有两处列号同时存在而且不一致：
 *
 * * `data-align` / `data-column` / `data-table-label` 里的列号是**源码列号**；
 * * `nth-child` / `:nth-of-type` / 列宽这类"按位置"的规则数的是**视觉位置**。
 *
 * 两者一分叉，症状是"右对齐跑到了旁边那一列""点第 3 格定位到第 4 格"，而**没有
 * 任何报错**。整列移除之后新列号**就是**新位置，两边天然一致。
 *
 * ⚠️ 本模块只做**纯数据那一半**（算出"只剩可见列的模型"与列号映射）。真的去
 * 删 DOM 节点是接线那一批的事（`paint.ts` 的骨架要跟着改），**没有假装做完**。
 *
 * ## ⚠️ 投影必须带上"源码列号映射"，否则点格定位会静默错列
 *
 * `paint.ts` 写的 `data-column` 是**源码坐标**（T9c 第五批：它存在的全部意义就是
 * "点一格能翻译回源码位置"）。而整列移除之后，DOM 里第 i 个格子的源码列号**不再
 * 是 i** —— 隐藏第 0 列之后，剩下的第 0 个格子是源码第 1 列。
 *
 * 所以 `projectTable()` 交回的不只是模型，还有 `sourceColumns`：第 i 个可见列在
 * 源码里是第几列。DOM 侧写 `data-column` / `aria-sort` 时**必须**用它。不带的
 * 症状是"隐藏一列之后，点一格定位到旁边那一列"，而且屏幕上什么都看不出来。
 *
 * ## "只有显式的 `false` 才算隐藏"
 *
 * 可见性数组可能来自会话文件（JSON 恢复），那里什么都可能有。判据选**安全侧**：
 * 除了字面的 `false`，其余（`undefined` / 缺位 / 任何别的值）一律**按可见**处理。
 * 理由是两种错法的代价不对称 —— 多显示一列只是没藏住，静默藏掉一列会让用户以为
 * 文档里没有那一列。
 *
 * ## 至少留一列（两处，但各管一件事）
 *
 * * `toggleColumnVisibility()` **拒绝**把最后一列也藏起来 —— 用户点那个复选框时
 *   界面不该响应（UI 上把最后一列的复选框置灰是自然的）。
 * * `normalizeVisibility()` 在"一个可见列都不剩"时**兜底保留第一列** —— 它管的是
 *   坏输入（会话恢复），不是用户动作。
 *
 * 两条判据各按**自己的函数**走（直接调、断言返回值），所以不构成"互相兜底、
 * 于是各自都没判据"（T9e 第二批的教训）。
 */

import { type TableCell, type TableModel, type TableRow } from './model.ts';

/**
 * 列可见性，**按原列号**，`true` = 可见。
 *
 * 长度应当等于 `columnCount`（由 `normalizeVisibility` 保证）。用"每列一个布尔"
 * 而不是"隐藏了哪几列"的列表，是因为前者与 `TableRow.cells` 一样**按位置**定义 ——
 * 列号在本模块与 `view.ts` 里始终指"原始第几列"，只有这一种口径。
 */
export type ColumnVisibility = readonly boolean[];

/** 全部可见。 */
export function allColumnsVisible(columnCount: number): ColumnVisibility {
  return normalizeVisibility([], columnCount);
}

/**
 * 把任意的可见性数组对齐到 `columnCount` 列。
 *
 * * 短了 → 补 `true`（**新列默认可见**：文档被改多了一列时，它不该凭空消失）
 * * 长了 → 截断
 * * 非 `false` 的一切 → 可见（见文件头"只有显式的 `false` 才算隐藏"）
 * * 一个可见列都不剩 → 把第一列置回可见（见文件头"至少留一列"）
 */
export function normalizeVisibility(raw: ColumnVisibility, columnCount: number): ColumnVisibility {
  const size = Number.isFinite(columnCount) ? Math.max(0, Math.trunc(columnCount)) : 0;

  const out: boolean[] = [];
  for (let column = 0; column < size; column += 1) {
    out.push(raw[column] !== false);
  }

  if (size > 0 && out.every((visible) => !visible)) {
    out[0] = true;
  }

  return out;
}

/**
 * 可见列的**源码列号**，升序。
 *
 * 纯读函数：它**不**做"至少留一列"的兜底（那是 `normalizeVisibility` 的事，只此
 * 一处）。所以喂它一个全 `false` 的数组会交回空数组 —— 这不是缺陷，是"这个函数
 * 只回答'哪些位置是可见的'"。
 */
export function visibleColumns(visibility: ColumnVisibility): readonly number[] {
  const columns: number[] = [];
  for (let column = 0; column < visibility.length; column += 1) {
    if (visibility[column] !== false) {
      columns.push(column);
    }
  }
  return columns;
}

/** 这一列可见吗。越界（或数组里没有这一位）按**可见**处理。 */
export function isColumnVisible(visibility: ColumnVisibility, column: number): boolean {
  return visibility[column] !== false;
}

/**
 * 切换一列，返回**新的数组**（永不改输入）。
 *
 * * 列号越界 / 非整数 → 原样返回（与 `sortRows` 的越界口径一致：坏输入不生效，
 *   而不是"把某一列藏起来"）
 * * 切换之后一个可见列都不剩 → **原样返回**（见文件头"至少留一列"）
 *
 * ⚠️ 两种"原样返回"都返回**同一个引用**，所以判据是 `assert.equal(next, before)`
 * 而不是"内容相等" —— 内容相等在"切换一个已经可见的列"时也会成立。
 */
export function toggleColumnVisibility(visibility: ColumnVisibility, column: number): ColumnVisibility {
  if (!Number.isInteger(column) || column < 0 || column >= visibility.length) {
    return visibility;
  }

  const next = visibility.map((visible, at) => (at === column ? visible === false : visible !== false));
  if (next.every((visible) => !visible)) {
    return visibility;
  }
  return next;
}

/**
 * 投影的结果：只剩可见列的模型 + 列号映射。
 *
 * `sourceColumns` 是**载荷性的**（见文件头）：DOM 侧写 `data-column` / `aria-sort`
 * 时必须用它，不能用 DOM 下标。
 */
export interface ColumnProjection {
  /** 只剩可见列的模型。**整列移除**：表头与每一行的对应格子一起去掉。 */
  readonly model: TableModel;
  /** 第 i 个可见列在**源码里**是第几列。 */
  readonly sourceColumns: readonly number[];
}

/**
 * 把表投影到可见列上。**整列移除**。
 *
 * 行上的 `index` 原样带过去（列变了，行号不变）。`columnCount` 变成可见列数 ——
 * 于是"模型长什么样"与"屏幕上几列"始终一致。
 *
 * 全部列都可见时原样返回同一个模型（与 `sortRows(null)` / `filterRows([])` 同一个
 * 早退口径：没在藏东西就不需要重建）。此时 `sourceColumns` 是恒等映射 `[0, 1, …]`。
 *
 * ⚠️ 参差不齐的行（手造树里可能有的）按"这一列在这一行里不存在"处理：那个位置
 * 直接没有格子。所以投影**可能让某一行的格子数少于 `columnCount`** —— 这是如实
 * 保留"参差"这个事实，不是 bug（`paint.ts` 早就有 `cells[column] === undefined`
 * 的守卫）。
 */
export function projectTable(table: TableModel, visibility: ColumnVisibility): ColumnProjection {
  const normalized = normalizeVisibility(visibility, table.columnCount);
  const sourceColumns = visibleColumns(normalized);

  if (sourceColumns.length === table.columnCount) {
    return { model: table, sourceColumns };
  }

  const pick = (cells: readonly TableCell[]): readonly TableCell[] => {
    const kept: TableCell[] = [];
    for (const column of sourceColumns) {
      const cell = cells[column];
      if (cell !== undefined) {
        kept.push(cell);
      }
    }
    return kept;
  };

  const projectRow = (row: TableRow): TableRow => ({ index: row.index, cells: pick(row.cells) });

  return {
    model: {
      header: table.header === null ? null : projectRow(table.header),
      body: table.body.map(projectRow),
      columnCount: sourceColumns.length,
    },
    sourceColumns,
  };
}
