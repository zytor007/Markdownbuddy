/**
 * 表格模型：把 `table` 块读成**纯数据**的行列结构。
 *
 * ## 为什么不让组件直接读渲染树
 *
 * 渲染树的形状（`table > thead > tr > th[data-align]`）是 `render.ts` 的实现细节，
 * 而表格组件需要的是"第 2 行第 3 列是什么、这一列右对齐吗"。让组件自己去翻树：
 *
 * * 组件就得知道 `thead` / `tbody` / `data-align` 这些约定，改一处要改两处；
 * * 列宽算法、排序、复制 TSV 三件事会各自写一套"怎么取单元格"，然后分叉；
 * * 全都只能靠肉眼看界面验证。
 *
 * 所以树只在这里被读一次，之后一律用模型。
 *
 * ## 模型是**纯数据**，而且与树**不共享引用**
 *
 * 这一点关系到一条红线：**排序筛选绝不落盘**。排序要重排行，而重排只能发生
 * 在模型上。如果模型的 `rows` 数组和树里的 `children` 是同一个数组，
 * 一次排序就会把渲染树也改了 —— 而渲染树是重新渲染的唯一依据，
 * 于是"改一下排序就把文档改了"。
 *
 * 所以 `readTable()` 每次都**新建**数组与对象。测试里直接对返回的数组做
 * 破坏性操作，再读一次确认树没被影响。
 */

import { type Block, blockTag } from '../block.ts';
import { type ElementNode, flattenText, isElement, type RenderNode } from '../node.ts';

/** 单元格的对齐。`null` = 没写（后续由列的类型决定）。 */
export type Align = 'left' | 'center' | 'right';

/**
 * 对齐属性名。**真源在这里**，三处用它：`render.ts` 写（来自分隔行的
 * `style="text-align:…"`）、本模块读、`table/paint.ts` 写（整列判定出来的对齐）。
 *
 * 收成一处是因为它有第四个消费者：`app.css` 的 `:is(th, td)[data-align='right']`
 * —— 改名字会让那一整段样式**静默失效**（表格还能看，只是数字列不再右对齐、
 * 表头与数据格错位）。跨包契约的值要钉住，这是本项目一贯的做法
 * （`apps/desktop/src/styles/app.test.ts` 拿这个常量去断言 CSS）。
 */
export const ALIGN_ATTR = 'data-align';

/** 一个单元格。 */
export interface TableCell {
  /** **可见文字**（`flattenText()` 的结果，不含 Markdown 标记）。 */
  readonly text: string;
  /** 写在分隔行里的对齐（`data-align`）。没写是 `null`。 */
  readonly align: Align | null;
}

/** 一行。 */
export interface TableRow {
  /** 行号（表头行是 0，表体从 1 开始）。排序后这个值**不再表示位置**。 */
  readonly index: number;
  readonly cells: readonly TableCell[];
}

/** 一张表。 */
export interface TableModel {
  /** 表头行。GFM 语法保证有；手造的树里可能没有。 */
  readonly header: TableRow | null;
  /** 表体行，按文档顺序。 */
  readonly body: readonly TableRow[];
  /**
   * 列数 = **所有行里最宽的哪一行**。
   *
   * 用最大值而不是表头的长度：GFM 保证矩形，但手造的树可能参差。
   * 用表头长度会让多出来的列**凭空消失**（正是本项目最忌讳的那类事故）。
   */
  readonly columnCount: number;
}

const KNOWN_ALIGNMENTS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

/** 读 `data-align`。认不出的值（或没写）返回 `null`。 */
function readAlign(attrs: Readonly<Record<string, string>>): Align | null {
  const raw = attrs[ALIGN_ATTR];
  return raw !== undefined && KNOWN_ALIGNMENTS.has(raw) ? (raw as Align) : null;
}

/**
 * 从一个块里读出表格模型。**不是 `table` 块就返回 `null`**。
 *
 * 返回 `null` 而不是硬凑：调用方（注册表解析出的 `table` 插件）只会用在真的
 * 匹配上的块上，所以 `null` 在今天不可达 —— 真出现了说明登记表与这里不一致。
 */
export function readTable(block: Block): TableModel | null {
  if (blockTag(block) !== 'table') {
    return null;
  }
  const node = block.node;
  if (!isElement(node)) {
    return null;
  }

  const headerRows = collectRows(findChild(node, 'thead'));
  const bodyRows = collectRows(findChild(node, 'tbody'));

  // 没有 thead/tbody 的形态（手造树，或将来别的渲染路径）：把直接挂在 table 下的
  // `tr` 按"第一个是表头"处理。GFM 语法下走不到这里。
  const looseRows = headerRows.length === 0 && bodyRows.length === 0 ? collectRows(node) : [];

  const headerSource = headerRows[0] ?? looseRows[0] ?? null;
  const bodySource = headerRows.length > 0 || bodyRows.length > 0 ? bodyRows : looseRows.slice(1);

  const header = headerSource === null ? null : toRow(headerSource, 0);
  const body = bodySource.map((row, offset) => toRow(row, offset + 1));

  const columnCount = Math.max(
    0,
    ...(header === null ? [] : [header.cells.length]),
    ...body.map((row) => row.cells.length),
  );

  return { header, body, columnCount };
}

/** 找直接子元素里指定标签的第一个。 */
function findChild(node: ElementNode, tag: string): ElementNode | null {
  for (const child of node.children) {
    if (isElement(child) && child.tag === tag) {
      return child;
    }
  }
  return null;
}

/** 收集一个容器（`thead` / `tbody` / `table`）下的 `tr`。 */
function collectRows(container: ElementNode | null): readonly ElementNode[] {
  if (container === null) {
    return [];
  }
  return container.children.filter((child): child is ElementNode => isElement(child) && child.tag === 'tr');
}

/** 把 `tr` 转成行。`th` 与 `td` 一视同仁 —— 表头只是**位置**，不是标签。 */
function toRow(row: ElementNode, index: number): TableRow {
  const cells: TableCell[] = [];

  for (const child of row.children) {
    if (!isElement(child) || (child.tag !== 'td' && child.tag !== 'th')) {
      continue;
    }
    cells.push({ text: flattenText([child]), align: readAlign(child.attrs) });
  }

  return { index, cells };
}

/** 一行里第 `column` 列的单元格。越界返回 `null`（参差不齐的行要用到）。 */
export function cellAt(row: TableRow, column: number): TableCell | null {
  return row.cells[column] ?? null;
}

/** 一列的全部单元格文字，按"表头在前、表体在后"的顺序。 */
export function columnTexts(table: TableModel, column: number): readonly string[] {
  const texts: string[] = [];
  if (table.header !== null) {
    const cell = cellAt(table.header, column);
    if (cell !== null) {
      texts.push(cell.text);
    }
  }
  for (const row of table.body) {
    const cell = cellAt(row, column);
    if (cell !== null) {
      texts.push(cell.text);
    }
  }
  return texts;
}

/**
 * 一列**数据**格子的文字（**不含表头**）。
 *
 * 列类型判定必须用这个而不是 `columnTexts()`。原因是一个会静默失效的坑：
 * GFM 表格的表头是 `数量` 这类**标签**，把它算进"这一列是不是数字"里，
 * 每一列都会因为表头是文本而判成 `text` —— 于是"数字列自动右对齐"
 * **在真实文档里永远不会生效**，而手造的、没表头的测试树里却完全正常。
 * 两种测试都绿，功能没上线。表头是标签，不是数据。
 */
export function columnBodyTexts(table: TableModel, column: number): readonly string[] {
  const texts: string[] = [];
  for (const row of table.body) {
    const cell = cellAt(row, column);
    if (cell !== null) {
      texts.push(cell.text);
    }
  }
  return texts;
}

/** 表格所有单元格的文字，按行优先顺序 —— 测试里核对"排序没丢内容"用。 */
export function allCellTexts(table: TableModel): readonly string[] {
  const texts: string[] = [];
  for (const row of table.header === null ? [] : [table.header]) {
    texts.push(...row.cells.map((cell) => cell.text));
  }
  for (const row of table.body) {
    texts.push(...row.cells.map((cell) => cell.text));
  }
  return texts;
}

/** 便利：模型里的行数（不含表头）。 */
export function rowCount(table: TableModel): number {
  return table.body.length;
}

/** 便利：把节点直接当表格读（测试与将来的别的来源用）。 */
export function readTableNode(node: RenderNode): TableModel | null {
  // 手搭的块没有源码位置 —— range: null 表示【不知道】，不是【从 0 开始】。
  return readTable({ id: 'table', index: 0, node, range: null });
}
