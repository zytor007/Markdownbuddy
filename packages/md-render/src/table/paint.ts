/**
 * 表格的**界面层**：把已经算好的决定落到真实 DOM 上。这是 `md-render` 的
 * **第七条 DOM 边界**（前六条见 `blocks.ts` 的文件头）。
 *
 * ## 它只做"写"，一个判据都不重算
 *
 * | 这件事 | 谁决定的 |
 * |---|---|
 * | 这一列是不是数字列、该怎么对齐 | `table/columns.ts` 的 `columnAlignments()` |
 * | 排完序的行是什么顺序 | `table/sort.ts` 的 `sortRows()` |
 * | 这一列有多宽、要不要横滚 | `table/plan.ts` 的 `tablePlan()`（**尚未接线**，见下） |
 *
 * 本模块把它们写成属性与节点顺序。所有判据都留在纯数据层，于是"表头跟着数字列
 * 右对齐"这类事在裸 Node 里就能验 —— 这一层只负责"写在哪个元素上"。
 *
 * ## 一次读骨架，多次写
 *
 * `readSkeleton()` 读一次（行、格子、插入容器），之后每次重画都用同一份骨架。
 * 这不是为了省几个 DOM 读，而是**正确性**问题：行是靠 `TableRow.index`
 * （原始行号）映射回 DOM 的，而"第 j 行"只有相对于**文档顺序**才有意义。
 * 若每次重画都重新按当前 DOM 顺序读一遍行，第一次排序之后 `body[j]` 就不再是
 * "原始第 j 行"了 —— 第二次排序会把行搬到错误的位置，而且屏幕上只是"顺序有点
 * 怪"，不会报错。骨架是**快照**，所以映射永远成立。
 *
 * ## 只碰传进来的元素
 *
 * 与 `code/chrome.ts` / `image/figure.ts` 同一条纪律：建节点走
 * `el.ownerDocument`，不读全局 `document`，不用 `querySelector`。所以它在替身
 * DOM（`fake-dom.ts`）上跑得起来，而那一层能验的恰好是**最容易写错**的几件事：
 * 属性写在哪个元素上、行序是不是真的换了、监听有没有摘干净。
 *
 * ## 写在这份 DOM 上的六个属性
 *
 * * `data-align` —— 整列（**含表头**）的对齐。名字的真源在 `table/model.ts`
 *   的 `ALIGN_ATTR`，`app.css` 按它挂样式。
 * * `data-table-label` —— 表体单元格上的**列标签**（表头那一格的文字）。窄屏
 *   卡片降级靠它给每个格子一个小标题（`content: attr(data-table-label)`）。
 *   表头那一格是空的（或整张表没表头）时**不写这个属性** —— 与代码块的
 *   "没写语言就没有标签元素"同一条立场：多一个空属性就多一个 CSS 分支。
 * * `data-row` / `data-column` —— 每一格的**源码坐标**（T9c 第五批）。行号是
 *   `TableRow.index`（表头 0、表体从 1 起，**不是数组下标**），列号是这一格在
 *   本行里第几个。口径与 `md-editor` 的 `cellAt` 一字不差 —— 这条属性存在的
 *   全部意义就是"读表单边能把点击翻译成源码位置"。详见 `paintCoordinates`。
 * * `data-table-sort` —— 表头里那个可点按钮，**属性值是列号**。列号写进属性
 *   是为了让 DOM 自己说清楚"这个按钮管哪一列"（排查时不用去翻闭包）。
 * * `aria-sort` —— 写在 `th` 上（它才是 `columnheader`）。三态循环回到"不排序"
 *   时写 `none` 而不是删掉属性：`aria-sort="none"` 是 ARIA 规定的取值，而
 *   "删属性"要多一条 `removeAttribute` 分支 —— 多一个分支就多一条没人守的路。
 *   **只有建了排序按钮才写**（判据在装具那一层），没建按钮的表一个都不写。
 *
 * 前四个由 `paintTable` 写（**内容**：模型长什么样就画成什么样），第五个由
 * `buildTableChrome` 的 `apply` 写（**控件状态**：这张表有没有排序装具）——
 * 两者都从 `apply` 一起落，所以"排序之后只换了行序、忘了换 `aria-sort`"这个
 * 漏步骤在类型上不成立。
 *
 * ## 表头为什么必须是真的 `<button>`
 *
 * §6.3 要求"全部交互可键盘完成（含表格排序）"。用真按钮，Tab / Enter / Space、
 * 焦点环全由浏览器给；写成 `<th onclick>` 就得自己接 `keydown`、自己画焦点环。
 *
 * 代价是**表头原有的内容要搬进按钮里**，而这一步有个只在真机上出错的写法：
 * `for (const child of th.children)` —— `children` 在真 DOM 上**只有元素**，
 * 表头里的文字节点会被丢掉。`| 数量 |` 这种表头的整格内容就是一个文字节点，
 * 于是"表头文字没了"。所以用 `firstChild` 逐个搬（替身里 `children` 含文本
 * 节点，那种写法在替身上反而是对的 —— 又一条"测试绿、真机错"的坑）。
 *
 * ## 没注入 `onSort` 就**不建**排序按钮
 *
 * 与"没剪贴板就不出复制按钮"同一条立场（`blocks.ts` 的 `clipboard` 那条注）：
 * 缺了排序，表格本身仍是一个完整正确的形态。而建一个点了不动的按钮，是把
 * "这条链路没接"伪装成"这个表头坏了"。
 *
 * ## 还没做的：列宽与横向滚动
 *
 * §4.4 的 L0 还要"列宽预测量 + min/max 约束"与"宽表横向滚动 + 右缘渐隐"。
 * 那两件事要 `tablePlan()` 的 `availableCh`（容器可用宽度），而它**只能从真机
 * 量**；更要紧的是它与 sticky 表头**在 CSS 上互斥**：横向滚动容器一旦存在，
 * 它就成了表头 `position: sticky` 的最近滚动祖先，表头于是粘不住文档滚动
 * （详见 `app.css` 表格那一段）。这是个要在真机上看着定的取舍，本批**没有**
 * 假装定了它 —— `tablePlan()` 因此仍然只有测试在调，属于"契约先落、消费者后到"
 * （与 `isHeavy`、`chart` 同款，见 `docs/04` §2.3）。
 */

import { columnAlignments } from './columns.ts';
import { ALIGN_ATTR, type Align, type TableModel } from './model.ts';
import { type SortState } from './sort.ts';

// ── 属性（`app.css` 与外壳按这些名字挂样式 / 写断言） ──────────────────────

/** 表头里那个可点的排序按钮。**属性值是列号**。 */
export const TABLE_SORT_ATTR = 'data-table-sort';

/** 表体单元格上的列标签（表头那一格的文字）。空标签不写这个属性。 */
export const TABLE_LABEL_ATTR = 'data-table-label';

/**
 * 单元格的**源码坐标**：`data-row` / `data-column`。T9c 第五批加的。
 *
 * 值的口径与 `md-editor` 的 `cellAt` 完全一致：
 *
 * * `data-row` = `TableRow.index` —— **表头是 0、表体从 1 起**，指"源码里第几行"，
 *   **不是**数组下标。排序之后数组顺序会变、它不变，这正是"排序绝不落盘"
 *   那条红线在界面上的前提（`paintOrder` 也是靠它把行映射回 DOM 的）。
 * * `data-column` = 这一格在本行里是第几格（0 起）。
 *
 * 于是"用户点了哪一格"变成一个**可序列化的事实**，而不是只能靠闭包传的
 * 坐标 —— 阅读态要点一格定位回编辑态时，跨越的是"阅读面板 → store → 编辑面板"
 * 三段互不相识的代码，中间只塞得下 DOM 属性这种东西。
 */
export const ROW_ATTR = 'data-row';
/** 见 `ROW_ATTR`。 */
export const COLUMN_ATTR = 'data-column';

/** `aria-sort`。写在 `th` 上。 */
export const ARIA_SORT_ATTR = 'aria-sort';
/** 升序。 */
export const SORT_ASCENDING = 'ascending';
/** 降序。 */
export const SORT_DESCENDING = 'descending';
/** 没排序 —— ARIA 规定的取值，见文件头。 */
export const SORT_NONE = 'none';

/** 建装具时要给的东西。 */
export interface TableChromeHooks {
  /**
   * 表头被点：参数是**点了哪一列**。
   *
   * 没注入就**不建排序按钮**（见文件头）。这一层不管"点了之后该变成什么" ——
   * 三态循环在 `sort.ts` 的 `nextSortDirection()`，重排在 `sortRows()`，
   * 由调用方（`blocks.ts` 的 table mounter）串起来。
   */
  readonly onSort?: (column: number) => void;
}

/** 表格装具的句柄。 */
export interface TableChromeHandle {
  /**
   * 把（可能已排序的）模型画到表上。挂载时调一次，之后每次排序再调。
   *
   * 模型是**唯一**输入：对齐从它算、行序从它读。所以"排序之后忘了重画对齐"
   * 这类漏步骤在类型上就不成立 —— 两者同一次调用一起落。
   */
  apply(model: TableModel, sort: SortState | null): void;
  /** 摘掉表头上所有监听。拆块时会调（虚拟化频繁拆块，留着就是一条泄漏）。 */
  destroy(): void;
}

/**
 * 表格 DOM 的**骨架**：一次读出来的行与格子。**是快照**，不是视图。
 *
 * 行号映射的正确性全靠它（见文件头"一次读骨架"）：`body[j]` 永远指"原始第
 * `j + 1` 行"那个元素，无论此刻它被排到了第几位。
 */
export interface TableSkeleton {
  /** 表头行。没表头（手造树）是 `null`。 */
  readonly header: Element | null;
  /** 表头格子，按文档顺序。没有表头就是空数组。 */
  readonly headerCells: readonly Element[];
  /** 表体行，**按文档顺序**。`TableRow.index - 1` 就指向这里。 */
  readonly body: readonly Element[];
  /** 每一行的格子，与 `body` 一一对应。 */
  readonly bodyCells: readonly (readonly Element[])[];
  /** 表体行该追加到哪里（`tbody`；松散形态是表本身）。 */
  readonly container: Element;
}

/** 元素节点的标签名（小写）。不是元素（替身里的文本 / 碎片节点）返回 `''`。 */
function tagOf(node: Element): string {
  // 替身里 `children` 是混合数组（它按规范同时装文本节点），而真 DOM 的
  // `children` 只有元素 —— 所以这一句在两个环境下都得写。取 `tagName` 之前
  // 先问类型，而不是 `instanceof`：替身节点是普通对象，`instanceof` 在替身上
  // 永远为假（`virtual.ts` 的 `measurable` 里记着同一个坑）。
  const tag = (node as { readonly tagName?: unknown }).tagName;
  return typeof tag === 'string' ? tag.toLowerCase() : '';
}

/** 直接子元素里第一个该标签的元素。 */
function childWithTag(parent: Element, tag: string): Element | null {
  for (const child of parent.children) {
    if (tagOf(child) === tag) {
      return child;
    }
  }
  return null;
}

/** 直接子元素里全部该标签的元素，按文档顺序。 */
function childrenWithTag(parent: Element, tag: string): Element[] {
  const found: Element[] = [];
  for (const child of parent.children) {
    if (tagOf(child) === tag) {
      found.push(child);
    }
  }
  return found;
}

/** 一行里的格子（`th` 与 `td` 一视同仁，按文档顺序）。 */
function cellsOf(row: Element): Element[] {
  const cells: Element[] = [];
  for (const child of row.children) {
    const tag = tagOf(child);
    if (tag === 'td' || tag === 'th') {
      cells.push(child);
    }
  }
  return cells;
}

/**
 * 读一次表格的骨架。
 *
 * ⚠️ **行与格子的取法必须与 `table/model.ts` 的 `readTable()` 逐字同构。**
 * 两处判据一分叉，症状是"对齐写到别的格子上了"或"排序把行搬到奇怪的位置" ——
 * 模型的行号要按**同一套规则**映射回 DOM 行，差一行就全错，而屏幕上看起来只是
 * "表头没对齐"。`paint.test.ts` 用手造的参差表与松散行钉住这一条。
 */
export function readSkeleton(table: Element): TableSkeleton {
  const thead = childWithTag(table, 'thead');
  const tbody = childWithTag(table, 'tbody');

  const headerRows = thead === null ? [] : childrenWithTag(thead, 'tr');
  const bodyRows = tbody === null ? [] : childrenWithTag(tbody, 'tr');

  let header: Element | null = headerRows[0] ?? null;
  let body: readonly Element[] = bodyRows;

  // 没有 thead/tbody 的形态：直接挂在 table 下的 `tr`，第一个当表头。
  // GFM 语法走不到这里（`render.ts` 一定产出 thead + tbody）。
  if (headerRows.length === 0 && bodyRows.length === 0) {
    const loose = childrenWithTag(table, 'tr');
    header = loose[0] ?? null;
    body = loose.slice(1);
  }

  return {
    header,
    headerCells: header === null ? [] : cellsOf(header),
    body,
    bodyCells: body.map((row) => cellsOf(row)),
    // 松散形态下追加到表上：表头行排在第一，顺序天然对。
    container: tbody ?? table,
  };
}

/**
 * 行序：把表体行排成模型给的顺序。
 *
 * 行靠 `TableRow.index`（**原始行号**）映射回 DOM。这不是凑出来的用法：
 * `sort.ts` 特意留着它并写明"视图要靠它把行映射回文档位置"。
 *
 * **只在顺序真的变了时才动 DOM。** 每次排序都无脑 append 一遍的话，1000 行的表
 * 要做 1000 次节点搬运（每一次都让布局失效），而"点第三次回到文档顺序"这一下
 * 本来一个字节都不用动。
 */
function paintOrder(skeleton: TableSkeleton, model: TableModel): void {
  const desired: Element[] = [];

  for (const row of model.body) {
    const element = skeleton.body[row.index - 1];
    if (element === undefined) {
      // 模型里有、DOM 里没有：两张表已经不是同一张了（判据分叉）。
      throw new Error(
        `表格模型的行号 ${String(row.index)} 在骨架里没有对应的 tr（表体只有 ` +
          `${String(skeleton.body.length)} 行）—— readTable() 与建树（mount.ts）` +
          '必须从同一棵树读出行，两处判据分叉了。',
      );
    }
    desired.push(element);
  }

  // ⚠️ 早退比的是**此刻 DOM 里的行序**，不是骨架快照。「要不要搬」问的是"现在
  // 的顺序是不是已经等于目标顺序"，而快照永远是**文档顺序**。拿快照比会漏掉
  // "desc 之后再解除排序"那一跳：那一跳的目标顺序恰好等于文档顺序 = 快照，于是
  // 被判成"没变"而跳过，行留在上一次排完的顺序上 —— 不报错，屏幕上只是"顺序有
  // 点怪"。（`paint.test.ts` 的"三态循环"那条钉的就是它。）
  //
  // 排掉表头那一行：松散形态下 `container` 就是 `table` 本身，表头也是它的 `tr`。
  const current = childrenWithTag(skeleton.container, 'tr').filter(
    (row) => row !== skeleton.header,
  );
  const unchanged =
    desired.length === current.length && desired.every((element, at) => element === current[at]);
  if (unchanged) {
    return;
  }

  // 顺序 append 就能得到目标顺序：每次 append 把节点**搬到末尾**，而搬的顺序
  // 就是目标顺序，于是末尾那一段始终是目标的已处理前缀（真 DOM 与替身都按
  // 规范"移动"节点，而不是复制）。
  for (const row of desired) {
    skeleton.container.append(row);
  }
}

/**
 * 整列对齐 + 表体单元格的列标签。
 *
 * **表头也要写对齐。** 只给数据格写，会得到"表头左对齐、数字右对齐"的错位观感
 * —— T3a 抓出的那个真 bug 正是这个观感（那边是判定把表头算进了列类型，这边是
 * 同一个错位换了个成因）。`app.css` 里 `:is(th, td)[data-align='right']` 那句
 * 是为"整列"写的，两条合起来才成立。
 *
 * 对齐取 `columnAlignments()` 的结果：作者显式写了 `---:` 就以他为准，数字列
 * 右对齐只是缺省。所以这里**不判**"是不是数字列"，那件事只有一个地方做。
 */
function paintColumns(
  skeleton: TableSkeleton,
  model: TableModel,
  alignments: readonly Align[],
): void {
  for (let column = 0; column < model.columnCount; column += 1) {
    const align = alignments[column];

    // 标签从**模型**取（表头那一格的文字），不从 DOM 取：表头里此刻已经塞了一个
    // 按钮，去读它的文字是多一层假设。而且模型里的文字与 `flattenText` 同一口径。
    // 空标签不写属性 —— 窄屏卡片的 `content: attr(…)` 会把它变成一个空行。
    const label = model.header?.cells[column]?.text ?? '';

    for (const cells of skeleton.bodyCells) {
      const cell = cells[column];
      if (cell === undefined) {
        continue;
      }
      if (align !== undefined) {
        cell.setAttribute(ALIGN_ATTR, align);
      }
      if (label !== '') {
        cell.setAttribute(TABLE_LABEL_ATTR, label);
      }
    }

    // 表头那一格也要写对齐（理由见上面那段）。它单独一段，是因为它不在
    // `bodyCells` 里 —— 曾经的对齐只写了这里、漏了数据格，一条断言当场抓到。
    const headerCell = skeleton.headerCells[column];
    if (headerCell !== undefined && align !== undefined) {
      headerCell.setAttribute(ALIGN_ATTR, align);
    }
  }
}

/**
 * 每个单元格的**源码坐标**（`data-row` / `data-column`）。
 *
 * ## 为什么单开一遍，而不塞进 `paintColumns`
 *
 * 那一边是**按列**走的（对齐与列标签都是"整列"的事），而坐标是每一格自己的。
 * 硬塞进去就得在外层那个列循环里再套一层"给每一行的第 j 格写行号"，两件
 * 互不相干的事纠缠在一起 —— 而这一遍只有 6 行。
 *
 * ## 行号取**骨架的下标 + 1**，不是"第几个 tr"
 *
 * 骨架的 `body[j]` 恒指"原始第 `j + 1` 行"（文件头"一次读骨架"），`paintOrder`
 * 也是按这个前提把行搬回去的。用**此刻 DOM 的顺序**数第几行就会得到
 * "排序之后行号跟着排序变" —— 那等于把源码坐标写成了一个视图量，
 * 于是"点第 2 行"在一张排过序的表上跳到别处，**不报错**。
 *
 * ## 表头是第 0 行
 *
 * 表头也是一格（`cellAt` 的 `row: 0` 就指它），点击表头同样应当能定位。
 * 不写的话症状是"点表头没反应"，而它看起来像"表头不可点"这种正常设计。
 *
 * 属性**每次重画都写一遍**（与对齐、列标签同一个节奏）：值不随排序变，
 * 写第二遍是幂等的，但省下它就要引入"谁负责首次写"这个第二个真源。
 */
function paintCoordinates(skeleton: TableSkeleton): void {
  for (let column = 0; column < skeleton.headerCells.length; column += 1) {
    const cell = skeleton.headerCells[column];
    if (cell === undefined) {
      continue;
    }
    cell.setAttribute(ROW_ATTR, '0');
    cell.setAttribute(COLUMN_ATTR, String(column));
  }

  for (let row = 0; row < skeleton.bodyCells.length; row += 1) {
    const cells = skeleton.bodyCells[row];
    if (cells === undefined) {
      continue;
    }
    for (let column = 0; column < cells.length; column += 1) {
      const cell = cells[column];
      if (cell === undefined) {
        continue;
      }
      cell.setAttribute(ROW_ATTR, String(row + 1));
      cell.setAttribute(COLUMN_ATTR, String(column));
    }
  }
}

/**
 * `aria-sort`：只有被排的那一列是升 / 降，其余（以及没排序时）是 `none`。
 *
 * **由 `buildTableChrome` 的 `apply` 调，不由 `paintTable` 调。** 判据是"这张表
 * 有没有排序按钮"，而只有装具那一层知道这件事（理由见 `paintTable` 的注）。
 * 没建按钮之前一个都不写 —— 属性缺席 = 这个表头没有排序这回事，与
 * `data-code-fold` 缺席 = 这个代码块没得折同一条立场。
 */
function paintSortState(skeleton: TableSkeleton, sort: SortState | null): void {
  for (let column = 0; column < skeleton.headerCells.length; column += 1) {
    const cell = skeleton.headerCells[column];
    if (cell === undefined) {
      continue;
    }
    const state =
      sort === null || sort.column !== column
        ? SORT_NONE
        : sort.direction === 'asc'
          ? SORT_ASCENDING
          : SORT_DESCENDING;
    cell.setAttribute(ARIA_SORT_ATTR, state);
  }
}

/**
 * 把模型画到骨架上：**行序 → 整列对齐 → 列标签 → 源码坐标**。
 *
 * 注意它**不画** `aria-sort`。那件事的判据是"这张表有没有排序按钮"，而不是
 * "模型长什么样" —— 混进来就得给这里再加一个"有没有装具"的形参，而那个事实
 * 在装具那一层手里是现成的（`buildTableChrome` 闭包里的 `onSort`）。漏掉这条
 * 分界的症状是"没注入 `onSort` 的表，每个表头都挂着 `aria-sort='none'`" ——
 * 屏幕阅读器于是报出一个并不存在的排序控件，而屏幕上什么异常都看不到。
 *
 * 单独导出（而不是只当 `buildTableChrome` 的内部函数）是因为它自己就能测：
 * 一行装具都不用建，喂一份骨架进去，断言那些属性与行的顺序。
 */
export function paintTable(skeleton: TableSkeleton, model: TableModel): void {
  paintOrder(skeleton, model);
  paintColumns(skeleton, model, columnAlignments(model));
  paintCoordinates(skeleton);
}

/**
 * 给一张表装上表头排序按钮，并交回一个"重画"句柄。
 *
 * 建装具（建按钮、搬表头内容、装监听）与**读骨架**都只做一次；之后每次排序都
 * 只调 `apply`。与 `buildCodeChrome` 同一个分工：`apply` 对应那边的 `paintFold`。
 */
export function buildTableChrome(table: Element, hooks: TableChromeHooks = {}): TableChromeHandle {
  const doc = table.ownerDocument;
  const skeleton = readSkeleton(table);

  /** 装了监听的按钮 —— `destroy` 要按这份名单逐个摘。 */
  const wired: { readonly button: Element; readonly listener: () => void }[] = [];

  const onSort = hooks.onSort;
  if (onSort !== undefined) {
    for (let column = 0; column < skeleton.headerCells.length; column += 1) {
      const cell = skeleton.headerCells[column];
      if (cell === undefined) {
        continue;
      }

      const button = doc.createElement('button');
      button.setAttribute('type', 'button');
      button.setAttribute(TABLE_SORT_ATTR, String(column));

      // 表头原有的内容搬进按钮（`firstChild` 逐个搬，理由见文件头）。
      while (cell.firstChild !== null) {
        button.append(cell.firstChild);
      }
      cell.append(button);

      const listener = (): void => {
        onSort(column);
      };
      button.addEventListener('click', listener);
      wired.push({ button, listener });
    }
  }

  return {
    apply(model, sort) {
      paintTable(skeleton, model);
      // `aria-sort` 只在**建了按钮**时写。这个判据从模型里推不出来，只有这一层
      // 手里有（`onSort` 就在闭包里）—— 所以它没放进 `paintTable`（见那边注）。
      if (onSort !== undefined) {
        paintSortState(skeleton, sort);
      }
    },
    destroy() {
      // 监听挂在表头按钮上，整张表被拆掉时那些按钮也跟着走了 —— 但**不能**靠
      // 这一点：`registry` 的契约是"destroy 必须清理干净"，而"跟着元素一起
      // 消失"只在元素真的被丢弃时成立。摘监听是这里唯一能做的实事，也就顺手让
      // "destroy 之后点表头不再有人响应"成为一条可断言的行为
      // （`doesNotThrow(() => x.destroy())` 那种空实现是没法验的）。
      for (const entry of wired) {
        entry.button.removeEventListener('click', entry.listener);
      }
      wired.length = 0;
    },
  };
}
