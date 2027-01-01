/**
 * 表格的**界面层**：把已经算好的决定落到真实 DOM 上。这是 `md-render` 的
 * **第七条 DOM 边界**（前六条见 `blocks.ts` 的文件头）。
 *
 * ## 它只做"写"，一个判据都不重算
 *
 * | 这件事 | 谁决定的 |
 * |---|---|
 * | 这一列是不是数字列、该怎么对齐 | `table/columns.ts` 的 `columnAlignments()` |
 * | 排完序 / 筛完 / 藏完列之后是什么样 | `table/view.ts` 的 `applyView()` |
 * | 藏了列之后第 i 格是源码第几列 | `table/visibility.ts` 的 `projectTable()` |
 * | 菜单里有哪几列、给哪种控件、摘要在说什么 | `table/menu.ts` |
 * | 这一列有多宽、要不要横滚 | `table/plan.ts` 的 `tablePlan()`（**尚未接线**，见下） |
 *
 * 本模块把它们写成属性与节点顺序。所有判据都留在纯数据层，于是"表头跟着数字列
 * 右对齐"这类事在裸 Node 里就能验 —— 这一层只负责"写在哪个元素上"。
 *
 * ## 一次读骨架，多次写
 *
 * `readSkeleton()` 读一次（行、格子、插入容器），之后每次重画都用同一份骨架。
 * 这不是为了省几个 DOM 读，而是**正确性**问题，两个理由：
 *
 * 1. 行是靠 `TableRow.index`（原始行号）映射回 DOM 的，而"第 j 行"只有相对于
 *    **文档顺序**才有意义。若每次重画都重新按当前 DOM 顺序读一遍行，第一次排序
 *    之后 `body[j]` 就不再是"原始第 j 行"了 —— 第二次排序会把行搬到错误的位置，
 *    而屏幕上只是"顺序有点怪"。
 * 2. **筛选会把行移出 DOM**（`paintRows`），**藏列会把格子移出 DOM**
 *    （`paintProjection`）。移出去的节点必须还能被放回来 —— 骨架就是那份清单，
 *    它攥着全部行与全部格子的引用。现场重新读 DOM 的话，被藏起来的那些
 *    **再也找不回来**（列一藏就再也放不出来了）。
 *
 * 所以骨架是**快照**：`paintOrder` 靠它把行搬回去，`paintProjection` 靠它把格子
 * 放回来。
 *
 * ## 只碰传进来的元素
 *
 * 与 `code/chrome.ts` / `image/figure.ts` 同一条纪律：建节点走
 * `el.ownerDocument`，不读全局 `document`，不用 `querySelector`。所以它在替身
 * DOM（`fake-dom.ts`）上跑得起来，而那一层能验的恰好是**最容易写错**的几件事：
 * 属性写在哪个元素上、行序是不是真的换了、监听有没有摘干净。
 *
 * ## 写在这份 DOM 上的属性
 *
 * * `data-align` —— 整列（**含表头**）的对齐。名字的真源在 `table/model.ts`
 *   的 `ALIGN_ATTR`，`app.css` 按它挂样式。
 * * `data-table-label` —— 表体单元格上的**列标签**（表头那一格的文字）。窄屏
 *   卡片降级靠它给每个格子一个小标题（`content: attr(data-table-label)`）。
 *   表头那一格是空的（或整张表没表头）时**不写这个属性** —— 与代码块的
 *   "没写语言就没有标签元素"同一条立场：多一个空属性就多一个 CSS 分支。
 * * `data-row` / `data-column` —— 每一格的**源码坐标**（T9c 第五批）。行号是
 *   `TableRow.index`（表头 0、表体从 1 起，**不是数组下标**），列号是这一格在
 *   **源码**里第几列（藏了列之后它就不是 DOM 里第几个了 —— 最安静的一类事故）。
 *   口径与 `md-editor` 的 `cellAt` 一字不差 —— 这条属性存在的全部意义就是
 *   "读表单边能把点击翻译成源码位置"。详见 `paintCoordinates`。
 * * `data-table-sort` —— 表头里那个可点按钮，**属性值是列号**。列号写进属性
 *   是为了让 DOM 自己说清楚"这个按钮管哪一列"（排查时不用去翻闭包）。
 * * `aria-sort` —— 写在 `th` 上（它才是 `columnheader`）。三态循环回到"不排序"
 *   时写 `none` 而不是删掉属性：`aria-sort="none"` 是 ARIA 规定的取值，而
 *   "删属性"要多一条 `removeAttribute` 分支 —— 多一个分支就多一条没人守的路。
 *   **只有建了排序按钮才写**（判据在装具那一层），没建按钮的表一个都不写。
 * * **交互条**（T10b）—— `caption[data-table-toolbar]` 上的整组：
 *   `data-table-menu-toggle`（展开按钮 + `aria-expanded` + `aria-controls`）、
 *   `data-table-summary`（"已筛选：显示 12 / 20 行"那一行，没事就带 `hidden`）、
 *   `data-table-menu`（面板，`hidden` 表示收起）以及面板里每一列的
 *   `data-table-menu-column` / `data-table-visible` / `data-table-filter` /
 *   `data-table-op` / `data-table-value`。名字都在这份文件里导出，`app.css`
 *   与 `app.test.ts` 消费同一份常量。
 * * **复制那一组**（T10b，面板里最后一段）—— `data-table-copy-group` 里三颗
 *   `<button>`，各自带 `data-table-copy-format`（格式，不变）与 `data-table-copy`
 *   （状态，点一下就变）。两枚属性为什么分开见 `TABLE_COPY_ATTR` 的注。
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
 * ## 交互条为什么是一行 `<caption>`
 *
 * 三个候选落法都比过：
 *
 * * **塞进 `th`** —— 表头会因此变高，而"表头高度"是 `estimateHeight` 里的一项
 *   契约（`blocks.ts` 的表插件那条注）；更要紧的是**藏起来的列连控件一起消失**，
 *   用户再也没有入口把它放回来。
 * * **插到表格前面的兄弟节点** —— 那个位置归虚拟化（`virtual.ts` 的宿主里只有
 *   块与占位块），多一个孩子就是往别人的账本里塞东西。
 * * **`caption`** ✅ —— 它是表格自己的第一个孩子，不参与列模型（不影响列宽、
 *   不影响 `nth-child`），虚拟化看不见它，而且收起状态下只有一个按钮。
 *
 * ⚠️ 它**确实**改变了这一块的高度（多一行），所以 `blocks.ts` 的表插件把
 * `metrics.tableMenuHeight` 加进了 `estimateHeight` —— 与代码块的头部条同一个
 * 处境、同一个理由（估算漏一项，一堆表的 spacer 就会差出一屏）。
 *
 * ## 没注入回调就**不建**那一件控件
 *
 * 与"没剪贴板就不出复制按钮"同一条立场（`blocks.ts` 的 `clipboard` 那条注）：
 * 缺了筛选与列显隐，表格本身仍是一个完整正确的形态。而建一个点了不动的控件，
 * 是把"这条链路没接"伪装成"这个表坏了"。三件回调都没注入时**整条交互条都不建**
 * （一个只有收起按钮的空工具条就是噪音）。
 *
 * ## 复制出去的是**文件里那张表**
 *
 * 排序 / 筛选 / 列显隐**一个都不影响**复制的内容：复制的是 `serializeTable(model)`
 * 的结果，而那个 `model` 是**原始**模型 —— 于是"复制 Markdown"粘到别处得到的
 * 是一张合法的 GFM 表格，"复制 TSV"得到的是文件里那几行几列。
 *
 * 这条口径照抄代码块的"**复制给的是全文**，与折叠状态无关"（`fold.ts` 的
 * `copyText()`）。理由是同一个：复制是**把内容带走**，不是"把屏幕截下来"。
 * 用户排了序是想看清某几行，不是为了在别处得到一份**顺序不同、少了两列**、
 * 而且再也没法还原的数据 —— 那种内容一旦粘进别的东西里，就成了一份**新的**
 * 事实，谁也不知道它跟文件哪一份对应。
 *
 * ⚠️ 代价要说清楚：**用户没法用复制来导出"我筛出来的那几行"**。那件事需要
 * 另一个入口（导出当前视图），而它**还没有做** —— 属于 `docs/04` 的待办，
 * 不是这里的取舍。今天把两种语义混在一颗按钮上（"按视图状态决定复制什么"）
 * 是最坏的一种：同一颗按钮在不同的操作之后给出**不同的东西**，而按钮上
 * 写不出这件事。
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

import { ARIA_EXPANDED_ATTR } from '../code/chrome.ts';
import {
  COPY_DONE,
  COPY_FAILED,
  COPY_IDLE,
  COPY_KEYS,
  COPY_RESET_MS,
  type ClipboardWriter,
  type CopyState,
} from '../copy.ts';
import { MESSAGE_KEYS, message, requireTranslator, type Translator } from '../i18n.ts';
import { columnAlignments } from './columns.ts';
import { type Filter } from './filter.ts';
import {
  columnHeaderText,
  COMPARE_OP_ITEMS,
  DEFAULT_COMPARE_OP,
  hiddenSortColumn,
  MENU_KEYS,
  copyButtons,
  filterFromCompare,
  filterFromQuery,
  isCompareOp,
  menuColumns,
  noticeFor,
} from './menu.ts';
import { ALIGN_ATTR, type Align, type TableModel } from './model.ts';
import { serializeTable } from './serialize.ts';
import { type SortState } from './sort.ts';
import { applyView, type TableView } from './view.ts';
import { isColumnVisible } from './visibility.ts';
import { readingColumnSize } from './width.ts';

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
 * * `data-column` = 这一格在**源码**里第几列（0 起）。⚠️ 藏了列之后它就是
 *   `projection.sourceColumns[j]`，**不是** DOM 里第几个格子 —— 这一条是本项目
 *   最安静的一类事故（"点一格定位到旁边那一列"）。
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

// ── 交互条的属性（T10b） ──────────────────────────────────────────────────

/** 交互条所在的 `caption`。 */
export const TABLE_TOOLBAR_ATTR = 'data-table-toolbar';
/** 展开按钮。属性值是空的，`aria-expanded` 说的是收着还是开着。 */
export const TABLE_MENU_TOGGLE_ATTR = 'data-table-menu-toggle';
/** 面板容器。带 `hidden` 属性 = 收起。 */
export const TABLE_MENU_ATTR = 'data-table-menu';
/** 面板里"一列一组"的那个容器，**属性值是源码列号**。 */
export const TABLE_MENU_COLUMN_ATTR = 'data-table-menu-column';
/** 列显隐复选框，**属性值是源码列号**。 */
export const TABLE_VISIBLE_ATTR = 'data-table-visible';
/** 文本筛选输入框（"包含"），**属性值是源码列号**。 */
export const TABLE_FILTER_ATTR = 'data-table-filter';
/** 数字比较的比较符下拉框，**属性值是源码列号**。 */
export const TABLE_OP_ATTR = 'data-table-op';
/** 数字比较的数值输入框，**属性值是源码列号**。 */
export const TABLE_VALUE_ATTR = 'data-table-value';
/** 摘要文字（"已筛选：显示 12 / 20 行"）。没事时带 `hidden`。 */
export const TABLE_SUMMARY_ATTR = 'data-table-summary';
/** 复制按钮那一组（面板里最后一段）。**没注入剪贴板时整组不存在**。 */
export const TABLE_COPY_GROUP_ATTR = 'data-table-copy-group';

/** "生成图表"按钮（T10d）。属性 presence 即"这颗是图表按钮"。 */
export const TABLE_CHART_ATTR = 'data-table-chart';
/**
 * 一颗复制按钮。**属性值是状态**（`copy.ts` 的 `COPY_IDLE` / `COPY_DONE` /
 * `COPY_FAILED`），不是格式 —— 格式在 `TABLE_COPY_FORMAT_ATTR` 上。
 *
 * 拆成两个属性而不是拼成一个（`tsv:idle`）：状态**会变**（点一下 → 2 秒后复位），
 * 格式**不会**。拼在一起的话每次状态变化都得把格式重算一遍再写回去，而"重算时
 * 把格式写错"是一个只会在第二次点击之后才看得见的错法。
 */
export const TABLE_COPY_ATTR = 'data-table-copy';
/** 这一颗按钮复制成什么格式（`serialize.ts` 的 `ExportFormat`）。 */
export const TABLE_COPY_FORMAT_ATTR = 'data-table-copy-format';

/** `hidden`。**收起状态只有这一种表达**（`aria-expanded` 说的是同一件事，但它是给读屏的）。 */
export const HIDDEN_ATTR = 'hidden';
/** `aria-controls` —— 展开按钮指向面板。 */
export const ARIA_CONTROLS_ATTR = 'aria-controls';
/** `aria-label`。 */
export const ARIA_LABEL_ATTR = 'aria-label';
/** `role`。 */
export const ROLE_ATTR = 'role';

/** 面板 `id` 的前缀（`aria-controls` 要一个 id，而同一页可以有很多张表）。 */
export const TABLE_MENU_ID_PREFIX = 'mb-table-menu-';

/** `caption` 的 `role` —— 它是一组控件，不是"表格的标题"，所以不用 `caption` 的默认语义。 */
export const MENU_GROUP_ROLE = 'group';

/**
 * 面板 id 的序号。**模块级计数器**：同一个页面上每张表都要一个不同的 id，而
 * "这张表是第几张"在上层是不知道的（虚拟化会反复挂 / 拆块，且同一块可能被挂
 * 两次不同的位置）。计数器只增不减 ⇒ 永远不会撞上已经用过的 id。
 */
let menuSequence = 0;

function nextMenuId(): string {
  menuSequence += 1;
  return `${TABLE_MENU_ID_PREFIX}${String(menuSequence)}`;
}

/** 建装具时要给的东西。都可以不给：不给就是"这一块没有那一件控件"。 */
export interface TableChromeHooks {
  /** Expanding the caption changes the table height even with no filters. */
  readonly onMenuToggle?: () => void;
  /**
   * 表头被点：参数是**点了哪一列**（源码列号）。
   *
   * 没注入就**不建排序按钮**（见文件头）。这一层不管"点了之后该变成什么" ——
   * 三态循环在 `sort.ts` 的 `nextSortDirection()`，重排在 `sortRows()`，
   * 由调用方（`blocks.ts` 的 table mounter）串起来。
   */
  readonly onSort?: (column: number) => void;
  /**
   * 某一列的筛选条件变了：参数是**源码列号**与新的条件（`null` = 这一列不筛）。
   *
   * 这一层**不解析**输入框里的文字 —— `menu.ts` 的 `filterFromQuery` /
   * `filterFromCompare` 才是那件事的真源，这里是它们的调用点。
   */
  readonly onFilter?: (column: number, filter: Filter | null) => void;
  /** 某一列的显隐被切换：参数是**源码列号**。 */
  readonly onToggleColumn?: (column: number) => void;
  /**
   * "生成图表"被点（T10d）。**没注入就不建那颗按钮**。
   *
   * 这一层不管"点了之后插到哪 / 怎么落盘" —— 它只把点击交出去；算 option、包围栏、
   * 插源码、走保存，都在调用方（`blocks.ts` 的 table mounter + 应用 store）。
   */
  readonly onChart?: () => void;
  /**
   * 剪贴板写手。**没注入就不建复制按钮**（与 `code/chrome.ts` 的 `clipboard`
   * 同一条立场，见文件头）。
   *
   * 与上面三个回调的区别：它们回答"用户改了视图的哪一部分"，而这一个只回答
   * "把这段文字写出去" —— 复制**不改视图**，所以没有对应的 `onCopy`。
   * 复制的内容由这一层自己算（`serializeTable`，见文件头"复制出去的是文件里
   * 那张表"），不需要外面知道。
   */
  readonly clipboard?: ClipboardWriter;
  /**
   * 翻译器（T12d）。交互条上的文案（展开按钮 / 各列标签 / 占位符 / 复制按钮 /
   * 摘要）全是**键**，字由它去查（与 `code/chrome.ts` 同一套词汇）。
   *
   * ⚠️ 与 `clipboard` 一样是**按需点名**：四种注入一个都不给时（比如裸 Node 里
   * 单测骨架与排序按钮），这一层一个字符串都不需要 —— 那种调用不该被迫给 `t`。
   */
  readonly translate?: Translator;
}

/** 表格装具的句柄。 */
export interface TableChromeHandle {
  /**
   * 把（**原始**模型 + 视图状态）画到表上。挂载时调一次，之后每次交互再调。
   *
   * 参数是**原始模型**而不是"排好序的模型"：整条管线（筛 → 排 → 投影）只在
   * `applyView()` 里走一遍，这一层不参与判断。所以"排序之后忘了重画对齐"
   * 这类漏步骤在类型上就不成立。
   */
  apply(model: TableModel, view: TableView): void;
  /** 摘掉表头与面板上所有监听。拆块时会调（虚拟化频繁拆块，留着就是一条泄漏）。 */
  destroy(): void;
}

/**
 * 表格 DOM 的**骨架**：一次读出来的行与格子。**是快照**，不是视图。
 *
 * 行号映射的正确性全靠它（见文件头"一次读骨架"）：`body[j]` 永远指"原始第
 * `j + 1` 行"那个元素，无论此刻它被排到了第几位、也无论它此刻在不在 DOM 里。
 */
export interface TableSkeleton {
  /** 表头行。没表头（手造树）是 `null`。 */
  readonly header: Element | null;
  /** 表头格子，按文档顺序（**全部源码列**，含后来被藏起来的）。 */
  readonly headerCells: readonly Element[];
  /** 表体行，**按文档顺序**。`TableRow.index - 1` 就指向这里。 */
  readonly body: readonly Element[];
  /** 每一行的格子，与 `body` 一一对应。 */
  readonly bodyCells: readonly (readonly Element[])[];
  /** 表体行该追加到哪里（`tbody`；松散形态是表本身）。 */
  readonly container: Element;
}

/** 投影之后，DOM 里某一行的格子与它们**各自的源码列号**。 */
export interface PaintedRow {
  /** 这一行此刻该在 DOM 里的格子（只含可见列，按 DOM 顺序）。 */
  readonly cells: readonly Element[];
  /** 与 `cells` 一一对应的源码列号。**写 `data-column` 用的就是它**。 */
  readonly columns: readonly number[];
}

/**
 * 投影的结果：表头与表体各自的"格子 + 源码列号"。
 *
 * ⚠️ 表体与 `model.body` **一一对应**（下标同序），所以 `painted.body[at]` 的行号
 * 是 `model.body[at].index` —— 不是 `at + 1`。筛掉几行之后这两个数**不相等**，
 * 而混用它们正是"点第 3 行跳到第 5 行"的成因。
 */
export interface PaintedTable {
  readonly header: PaintedRow | null;
  readonly body: readonly PaintedRow[];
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
 * 表单控件那三个属性。
 *
 * ⚠️ **`value` / `checked` / `disabled` 是"property"而不是"attribute"** —— 用户
 * 在输入框里打字只改 property（`value` 属性还是老的），勾选框被点一下也只改
 * property。所以读写一律走这三个成员，**不许**用 `getAttribute('value')` 代替：
 * 那种写法在"用户刚改过"的时候读到的是**旧值**，而屏幕上什么都看不出来。
 *
 * 类型上走一次结构断言而不是 `instanceof HTMLInputElement`：替身节点是普通对象，
 * `instanceof` 在替身上永远为假（`virtual.ts` 的 `measurable` 记着同一个坑）。
 */
interface FieldElement extends Element {
  value: string;
  checked: boolean;
  disabled: boolean;
}

/** 见 `FieldElement`。 */
function field(element: Element): FieldElement {
  return element as FieldElement;
}

/** 把节点的文字换成 `text`。用 `replaceChildren` 而不是 `textContent`：与 `code/chrome.ts` 同一形态。 */
function setText(element: Element, text: string): void {
  element.replaceChildren(element.ownerDocument.createTextNode(text));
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
 * 行序 + **行集合**：把 DOM 的表体行弄成"正好是模型里那几行"。
 *
 * 行靠 `TableRow.index`（**原始行号**）映射回 DOM。这不是凑出来的用法：
 * `sort.ts` 特意留着它并写明"视图要靠它把行映射回文档位置"。
 *
 * ## 两件事，不是一件
 *
 * * **顺序**：排序换的是这个。
 * * **集合**：筛选换的是这个 —— 筛掉的行必须真的**离开 DOM**，否则它们还在屏幕上
 *   （`model.body` 里没有它们，而 `append` 不会把别人赶走）。这也是"整列移除"那条
 *   立场在行上的对应物：留在 DOM 里就得靠 `display: none` 遮，而遮住的那些行照样
 *   参与 `nth-child` 计数、照样被 `querySelectorAll` 找到。
 *
 * ## 只在真的变了时才动 DOM
 *
 * 每次重画都无脑 append 一遍的话，1000 行的表要做 1000 次节点搬运（每一次都让
 * 布局失效），而"筛出全部行"这种视图本来一个字节都不用动。
 *
 * ⚠️ 早退比的是**此刻 DOM 里的行序与行集合**，不是骨架快照。「要不要搬」问的是
 * "现在这样是不是已经是目标"，而快照永远是**文档顺序 + 全部行**。拿快照比会漏掉
 * "desc 之后再解除排序"那一跳：那一跳的目标顺序恰好等于文档顺序 = 快照，于是
 * 被判成"没变"而跳过，行留在上一次排完的顺序上 —— 不报错，屏幕上只是"顺序有点
 * 怪"。（`paint.test.ts` 的"三态循环"那条钉的就是它。）
 */
function paintRows(skeleton: TableSkeleton, model: TableModel): void {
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

  // 剩下的就是筛掉的那些：此刻它们排在 desired 那一段**前面**，摘掉即可。
  // ⚠️ 用 `skeleton.body`（全部原始行）而不是 `current` 当候选：`current` 是
  // 摘之前的现场快照，两次 `childrenWithTag` 之间节点已经被搬过 —— 拿它比对
  // 会在"搬了一半"的中间状态上判断。
  const kept = new Set(desired);
  for (const row of skeleton.body) {
    if (!kept.has(row)) {
      row.remove();
    }
  }
}

/**
 * 投影：把每一行的格子弄成"只含可见列"，并交回**格子 ↔ 源码列号**的对应。
 *
 * ## 为什么必须返回列号映射
 *
 * `data-column` 写的是**源码坐标**（T9c 第五批：它存在的全部意义就是"点一格能
 * 翻译回源码位置"）。而整列移除之后，DOM 里第 j 个格子的源码列号**不再是 j**
 * —— 藏掉第 0 列之后，剩下的第 0 个格子是源码第 1 列。不带的症状是"隐藏一列之后
 * 点一格定位到旁边那一列"，而屏幕上什么都看不出来。
 *
 * ## 为什么是"移出 DOM"而不是 `display: none`
 *
 * 后者会让"属性里的列号"与"视觉上的列号"两处同时存在且不一致（`nth-child` /
 * 列宽全错），而**不报错**。移出之后新列号**就是**新位置，两边天然一致 ——
 * 与 `visibility.ts` 文件头那条立场是同一件事，这里只是把它落到 DOM 上。
 *
 * ## 被移出去的格子还在骨架里
 *
 * 这是"放得回来"的全部机制：`replaceChildren(...可见的格子)` 把藏起来的那些摘
 * 下来，而它们仍然挂在 `skeleton.bodyCells` 上。下一次要显示时 `replaceChildren`
 * 会把它们**按顺序放回去**（同一个元素对象，监听与属性都还在）。
 *
 * ⚠️ 参差的行（手造树里有，GFM 语法下 markdown-it 一定补齐成矩形 —— 实测过）
 * 按"这一列在这一行里不存在"处理：那个位置直接没有格子。**行内不会因此错位**，
 * 因为模型那边（`projectTable` 的 `pick`）用的是同一条跳过规则。
 */
function paintProjectionRows(
  skeleton: TableSkeleton,
  bodyIndex: number,
  sourceColumns: readonly number[],
): PaintedRow {
  const cells: Element[] = [];
  const columns: number[] = [];

  const row = skeleton.body[bodyIndex];
  const rowCells = skeleton.bodyCells[bodyIndex] ?? [];
  if (row === undefined) {
    return { cells, columns };
  }

  for (const column of sourceColumns) {
    const cell = rowCells[column];
    if (cell === undefined) {
      continue;
    }
    cells.push(cell);
    columns.push(column);
  }

  applyCells(row, cells);
  return { cells, columns };
}

/** 把一行的格子弄成 `cells`（顺序与集合都对齐），**没变就不动 DOM**。 */
function applyCells(row: Element, cells: readonly Element[]): void {
  const current = cellsOf(row);
  const unchanged = current.length === cells.length && cells.every((cell, at) => cell === current[at]);
  if (unchanged) {
    return;
  }
  row.replaceChildren(...cells);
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
function paintColumns(model: TableModel, painted: PaintedTable, alignments: readonly Align[]): void {
  for (let column = 0; column < model.columnCount; column += 1) {
    const align = alignments[column];

    // 标签从**模型**取（表头那一格的文字），不从 DOM 取：表头里此刻已经塞了一个
    // 按钮，去读它的文字是多一层假设。而且模型里的文字与 `flattenText` 同一口径。
    // 空标签不写属性 —— 窄屏卡片的 `content: attr(…)` 会把它变成一个空行。
    const label = model.header?.cells[column]?.text ?? '';

    for (const row of painted.body) {
      const cell = row.cells[column];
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
    const headerCell = painted.header?.cells[column];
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
 * 互不相干的事纠缠在一起 —— 而这一遍只有十几行。
 *
 * ## 两个数都取自**模型**，不取自 DOM 位置
 *
 * * 行号 = `TableRow.index`（表头 0、表体从 1 起，**不是数组下标**）。
 *   用"此刻 DOM 里第几行"数会得到"排序之后行号跟着排序变" —— 那等于把源码坐标
 *   写成了一个视图量，于是"点第 2 行"在一张排过序的表上跳到别处，**不报错**。
 * * 列号 = `painted.columns[j]`（**源码列号**，见 `paintProjectionRows`）。
 *
 * ## 表头是第 0 行
 *
 * 表头也是一格（`cellAt` 的 `row: 0` 就指它），点击表头同样应当能定位。
 * 不写的话症状是"点表头没反应"，而它看起来像"表头不可点"这种正常设计。
 *
 * 属性**每次重画都写一遍**（与对齐、列标签同一个节奏）：值不随排序变，
 * 写第二遍是幂等的，但省下它就要引入"谁负责首次写"这个第二个真源。
 */
function paintCoordinates(model: TableModel, painted: PaintedTable): void {
  if (painted.header !== null) {
    writeCoordinates(painted.header, '0');
  }

  for (let at = 0; at < painted.body.length; at += 1) {
    const row = painted.body[at];
    const source = model.body[at];
    if (row === undefined || source === undefined) {
      continue;
    }
    writeCoordinates(row, String(source.index));
  }
}

/** 见 `paintCoordinates`。 */
function writeCoordinates(row: PaintedRow, rowIndex: string): void {
  for (let at = 0; at < row.cells.length; at += 1) {
    const cell = row.cells[at];
    const column = row.columns[at];
    if (cell === undefined || column === undefined) {
      continue;
    }
    cell.setAttribute(ROW_ATTR, rowIndex);
    cell.setAttribute(COLUMN_ATTR, String(column));
  }
}

/**
 * `aria-sort`：只有被排的那一列是升 / 降，其余（以及没排序时）是 `none`。
 *
 * **由 `buildTableChrome` 的 `apply` 调，不由 `paintTable` 调。** 判据是"这张表
 * 有没有排序按钮"，而只有装具那一层知道这件事（理由见 `paintTable` 的注）。
 * 没建按钮之前一个都不写 —— 属性缺席 = 这个表头没有排序这回事，与
 * `data-code-fold` 缺席 = 这个代码块没得折同一条立场。
 *
 * ⚠️ 只写**可见的**表头格。被排的那一列若正好被藏起来了，这张表上就一处
 * `aria-sort` 都没有 —— 那是**如实**的（那一格不在 DOM 里），而"行序不是文档
 * 顺序"这件事由摘要那一行补上（`menu.ts` 的 `hiddenSortLabel`）。
 */
function paintSortState(painted: PaintedTable, sort: SortState | null): void {
  const header = painted.header;
  if (header === null) {
    return;
  }

  for (let at = 0; at < header.cells.length; at += 1) {
    const cell = header.cells[at];
    const column = header.columns[at];
    if (cell === undefined || column === undefined) {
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
 * 把"投影之后的一张表"画到骨架上：
 * **列投影 → 行序与行集合 → 整列对齐与标签 → 源码坐标**。
 *
 * 注意它**不画** `aria-sort`。那件事的判据是"这张表有没有排序按钮"，而不是
 * "模型长什么样" —— 混进来就得给这里再加一个"有没有装具"的形参，而那个事实
 * 在装具那一层手里是现成的（`buildTableChrome` 闭包里的 `onSort`）。漏掉这条
 * 分界的症状是"没注入 `onSort` 的表，每个表头都挂着 `aria-sort='none'`" ——
 * 屏幕阅读器于是报出一个并不存在的排序控件，而屏幕上什么异常都看不到。
 *
 * 单独导出（而不是只当 `buildTableChrome` 的内部函数）是因为它自己就能测：
 * 一行装具都不用建，喂一份骨架进去，断言那些属性与行的顺序。
 *
 * ⚠️ `model` 必须是**投影之后**的模型（`applyView()` 交回的那个），而
 * `sourceColumns` 是它的列号映射。两者不配套的症状是"对齐与标签写到了旁边那一
 * 列上"—— 而屏幕上只是"表有点歪"。
 */
export function paintTable(
  skeleton: TableSkeleton,
  model: TableModel,
  sourceColumns: readonly number[],
): PaintedTable {
  const header: PaintedRow | null =
    skeleton.header === null
      ? null
      : projectHeader(skeleton, sourceColumns);

  const body = model.body.map((row) => paintProjectionRows(skeleton, row.index - 1, sourceColumns));
  const painted: PaintedTable = { header, body };

  paintRows(skeleton, model);
  paintColumns(model, painted, columnAlignments(model));
  paintCoordinates(model, painted);

  return painted;
}

/** 表头那一行也走一次投影（与表体同一条规则，只是它的行号恒为 0）。 */
function projectHeader(skeleton: TableSkeleton, sourceColumns: readonly number[]): PaintedRow {
  const row = skeleton.header;
  const cells: Element[] = [];
  const columns: number[] = [];

  if (row !== null) {
    for (const column of sourceColumns) {
      const cell = skeleton.headerCells[column];
      if (cell === undefined) {
        continue;
      }
      cells.push(cell);
      columns.push(column);
    }
    applyCells(row, cells);
  }

  return { cells, columns };
}

// ── 交互条（T10b） ────────────────────────────────────────────────────────

/** 面板里"一列一组"的控件们。没注入对应回调的那几项是 `null`（那一件控件不建）。 */
interface MenuControl {
  readonly column: number;
  readonly visible: Element | null;
  readonly query: Element | null;
  readonly op: Element | null;
  readonly value: Element | null;
}

/** 一次监听注册：`destroy` 要按这份名单逐个摘。 */
interface Wired {
  readonly element: Element;
  readonly type: string;
  readonly listener: () => void;
}

/** 交互条的句柄。只用来收尾。 */
interface MenuHandle {
  readonly toggle: Element;
  readonly summary: Element;
  readonly panel: Element;
  readonly controls: readonly MenuControl[];
  readonly wired: readonly Wired[];
  /**
   * 复制要用**权威**那一份模型（`apply` 每次带进来的那份），而点击发生在两次
   * `apply` 之间 —— 所以这里存一个可变格。用闭包里的建表模型也能跑（今天两者
   * 恒是同一个对象），但那样"再传一份模型进来"这件事就永远改不动这组按钮了。
   */
  readonly source: { model: TableModel };
  /** 要收的尾（清定时器 / 置取消位）。`destroy` 逐个调。 */
  readonly teardown: readonly (() => void)[];
  /**
   * 摘要那三段要用的查表器（T12d）。
   *
   * 摘要是**每次 `apply` 现算**的（行数、藏了几列都随视图变），所以它不能像按钮文案
   * 那样在建的时候一次翻好 —— 于是把 `t` 一起交给句柄，`paintMenu` 每次重画时再查。
   */
  readonly translate: Translator;
}

/**
 * 这一列**叫什么**：有表头文字就用它，没有就用兜底那条键（`第 N 列`，1 基）。
 *
 * 兜底**不能省**：没有名字的复选框与输入框，读屏只能念"复选框"三个字。
 * ⚠️ 名字先在这里翻好，再作为 `{ column }` 参数进外层那条键（`显示 {column}`）——
 * 两层消息嵌套是**有意**的：外层管"这个控件是干什么的"，内层管"它管的是哪一列"，
 * 两层各自可以独立改语言。
 *
 * 放成模块级函数是因为**两个地方**要用它：建交互条时（列标签）与每次重画时
 * （摘要里"排的那一列被藏了"）。两处各写一遍迟早分叉，而分叉的症状是
 * "菜单里叫第 2 列、摘要里叫别的"。
 */
function columnName(table: TableModel, column: number, t: Translator): string {
  return (
    columnHeaderText(table, column) ??
    t(message(MESSAGE_KEYS.tableMenuColumnFallback, { index: String(column + 1) }))
  );
}

/**
 * 建交互条：`caption` + 展开按钮 + 摘要 + 面板（列那几组 + 复制那一组）。
 *
 * **三件回调都没注入时返回 `null`**（整条都不建，见文件头）。
 */
function buildTableMenu(
  table: Element,
  model: TableModel,
  onFilter: ((column: number, filter: Filter | null) => void) | undefined,
  onToggleColumn: ((column: number) => void) | undefined,
  clipboard: ClipboardWriter | undefined,
  translate: Translator | undefined,
  onChart: (() => void) | undefined,
  onMenuToggle: (() => void) | undefined,
): MenuHandle | null {
  if (
    onFilter === undefined &&
    onToggleColumn === undefined &&
    clipboard === undefined &&
    onChart === undefined
  ) {
    return null;
  }

  // 文案查表器：这一层要写好几处键（展开按钮 / 面板名 / 各列标签 / 占位符 / 摘要）。
  // ⚠️ **走到这里就一定有文案要写**（上面那道闸已经保证至少有一件注入）⇒ 点名报错。
  const t = requireTranslator(translate, '表格交互条');

  /** 这一列叫什么（见模块级的 `columnName`）。 */
  const nameOf = (column: number): string => columnName(model, column, t);

  const doc = table.ownerDocument;
  const wired: Wired[] = [];
  const controls: MenuControl[] = [];
  const teardown: (() => void)[] = [];
  /** 见 `MenuHandle.source`。`paintMenu` 每次 `apply` 都会刷新它。 */
  const source = { model };

  /**
   * 装监听，并记进名单（`destroy` 按这份名单逐个摘）。
   *
   * ⚠️ **两件事必须一次做完。** 只 `push` 不 `addEventListener` 是一个**完全静默**
   * 的错法：交互条照建、属性照写、控件长得都对，只是点了什么都不发生 ——
   * 而 `destroy()` 还会"成功地"去摘一个从没装上的监听。`paint.test.ts` 的
   * "点展开按钮"/"筛选框打字"那几条钉的就是这条路（写这一批时真的漏了，
   * 是那几条用例把它拦下来的）。
   */
  const wire = (element: Element, type: string, listener: () => void): void => {
    element.addEventListener(type, listener);
    wired.push({ element, type, listener });
  };

  const caption = doc.createElement('caption');
  caption.setAttribute(TABLE_TOOLBAR_ATTR, '');

  const panelId = nextMenuId();

  const toggle = doc.createElement('button');
  toggle.setAttribute('type', 'button');
  toggle.setAttribute(TABLE_MENU_TOGGLE_ATTR, '');
  toggle.setAttribute(ARIA_CONTROLS_ATTR, panelId);
  toggle.setAttribute(ARIA_EXPANDED_ATTR, 'false');
  toggle.append(doc.createTextNode(t(message(MENU_KEYS.toggle))));

  // 摘要初始是空的、带着 `hidden`：一块什么都没改过的表不该在上面顶一行字。
  const summary = doc.createElement('span');
  summary.setAttribute(TABLE_SUMMARY_ATTR, '');
  summary.setAttribute(HIDDEN_ATTR, '');

  const panel = doc.createElement('div');
  panel.setAttribute(TABLE_MENU_ATTR, '');
  panel.setAttribute('id', panelId);
  panel.setAttribute(ROLE_ATTR, MENU_GROUP_ROLE);
  panel.setAttribute(ARIA_LABEL_ATTR, t(message(MENU_KEYS.panelLabel)));
  panel.setAttribute(HIDDEN_ATTR, '');

  // 收起 / 展开。状态记在闭包里而不是从 `hidden` 属性读回来：读回来的那份
  // 还得判断来源可不可信，而"只有这里改它"是现成的事实。
  let open = false;
  wire(toggle, 'click', () => {
    open = !open;
    if (open) {
      panel.removeAttribute(HIDDEN_ATTR);
    } else {
      panel.setAttribute(HIDDEN_ATTR, '');
    }
    toggle.setAttribute(ARIA_EXPANDED_ATTR, open ? 'true' : 'false');
    onMenuToggle?.();
  });

  // 列那几组。⚠️ **只在"有筛选或列显隐"时才建** —— 只注入剪贴板时（一种真实的
  // 用法：应用层给了剪贴板、还没接筛选）建出来的是一堆**空的** `div`，里面一个
  // 控件都没有。空盒子在屏幕上不可见，但它是"每列一个"地堆着的：一旦 CSS 给
  // 这一组加上边框或间距，面板里就会凭空多出几列空白。
  const columns =
    onFilter === undefined && onToggleColumn === undefined ? [] : menuColumns(model);

  for (const column of columns) {
    const group = doc.createElement('div');
    group.setAttribute(TABLE_MENU_COLUMN_ATTR, String(column.column));

    let visible: Element | null = null;
    if (onToggleColumn !== undefined) {
      const label = doc.createElement('label');
      const box = doc.createElement('input');
      box.setAttribute('type', 'checkbox');
      box.setAttribute(TABLE_VISIBLE_ATTR, String(column.column));
      box.checked = true;
      label.append(box);
      // 列名进 label 的**文字**（不是占位符、不是 title）：读屏念一个复选框时
      // 读的就是它，而"显示 " + 列名正好说清这一下按的是什么。
      label.append(
        doc.createTextNode(t(message(MENU_KEYS.visibility, { column: nameOf(column.column) }))),
      );
      group.append(label);
      visible = box;
      wire(box, 'change', () => onToggleColumn(column.column));
    }

    let query: Element | null = null;
    let op: Element | null = null;
    let value: Element | null = null;

    if (onFilter !== undefined) {
      const label = doc.createElement('label');
      const filterName = t(message(MENU_KEYS.filter, { column: nameOf(column.column) }));
      const filterLabel = doc.createElement('span');
      filterLabel.append(doc.createTextNode(filterName));
      label.append(filterLabel);

      if (column.predicate === 'compare') {
        op = doc.createElement('select');
        op.setAttribute(ARIA_LABEL_ATTR, t(message(MESSAGE_KEYS.tableMenuCompare, { column: nameOf(column.column) })));
        op.setAttribute(TABLE_OP_ATTR, String(column.column));
        for (const item of COMPARE_OP_ITEMS) {
          const option = doc.createElement('option');
          option.setAttribute('value', item.op);
          option.append(doc.createTextNode(t(message(item.key))));
          op.append(option);
        }
        field(op).value = DEFAULT_COMPARE_OP;

        value = doc.createElement('input');
        value.setAttribute('type', 'text');
        value.setAttribute(ARIA_LABEL_ATTR, filterName);
        // `text` 而不是 `number`：`number` 会**拒绝**非数字的输入（读回来的
        // `value` 是空串），于是"输入框里有字、表格没变"这条**看得见的**失败
        // 形态根本出现不了 —— 而它正是 `filter.ts` 选"不生效"而不是"筛掉全部"
        // 的理由（`docs/04` §3 T10a 第 4 条）。`inputmode` 只管移动端的键盘。
        value.setAttribute('inputmode', 'decimal');
        value.setAttribute(TABLE_VALUE_ATTR, String(column.column));
        value.setAttribute('placeholder', t(message(MENU_KEYS.valuePlaceholder)));
        label.append(op, value);
      } else {
        query = doc.createElement('input');
        query.setAttribute('type', 'search');
        query.setAttribute(TABLE_FILTER_ATTR, String(column.column));
        query.setAttribute('placeholder', t(message(MENU_KEYS.queryPlaceholder)));
        label.append(query);
      }

      group.append(label);
    }

    // ⚠️ 三个输入口的处理函数**只有一份**：比较是"比较符 + 数值"两个控件合起来
    // 才是一条条件，各写一遍就会出现"改了比较符但用的还是上一次的数值"。
    if (onFilter !== undefined) {
      const paired = { column: column.column, op, value };
      const emit = (): void => {
        if (paired.op !== null && paired.value !== null) {
          const raw = field(paired.op).value;
          const chosen = isCompareOp(raw) ? raw : DEFAULT_COMPARE_OP;
          onFilter(paired.column, filterFromCompare(paired.column, chosen, field(paired.value).value));
          return;
        }
        if (query !== null) {
          onFilter(paired.column, filterFromQuery(paired.column, field(query).value));
        }
      };

      if (query !== null) {
        wire(query, 'input', emit);
      }
      if (op !== null) {
        wire(op, 'change', emit);
      }
      if (value !== null) {
        wire(value, 'input', emit);
      }
    }

    panel.append(group);
    controls.push({ column: column.column, visible, query, op, value });
  }

  // 复制那一组。**排在列那几组之后**：列显隐与筛选是"改这张表怎么看"，
  // 复制是"把这张表带走" —— 一件作用于视图、一件作用于内容，混排会让人以为
  // 复制用的是上面刚设好的筛选（它不用，见文件头）。
  //
  // 三颗按钮各自的定时器与取消位是**每颗一份**（建在循环里），理由与
  // `code/chrome.ts` 的 `buildHead` 一字不差：挂在模块级或共用一份，
  // 症状是"点完 TSV 再点 CSV，先点的那颗反馈提前消失"。
  if (clipboard !== undefined) {
    const group = doc.createElement('div');
    group.setAttribute(TABLE_COPY_GROUP_ATTR, '');

    for (const item of copyButtons()) {
      const button = doc.createElement('button');
      button.setAttribute('type', 'button');
      button.setAttribute(TABLE_COPY_FORMAT_ATTR, item.format);
      button.setAttribute(TABLE_COPY_ATTR, COPY_IDLE);
      // 空闲态是**这一种格式**的文案（`table.copy.tsv` 等），反馈态与复位走共用的
      // 那三个键（`COPY_KEYS`）—— 与 T12d 之前**逐字一致**的行为，只是字改从语言表来。
      button.append(doc.createTextNode(t(message(item.key))));

      let resetTimer: ReturnType<typeof setTimeout> | null = null;
      let cancelled = false;

      const show = (state: CopyState): void => {
        if (cancelled) {
          return;
        }
        button.setAttribute(TABLE_COPY_ATTR, state);
        setText(button, t(message(COPY_KEYS[state])));
        if (resetTimer !== null) {
          clearTimeout(resetTimer);
        }
        resetTimer = setTimeout(() => {
          resetTimer = null;
          button.setAttribute(TABLE_COPY_ATTR, COPY_IDLE);
          setText(button, t(message(item.key)));
        }, COPY_RESET_MS);
      };

      wire(button, 'click', () => {
        // ⚠️ 读的是 `source.model`（`apply` 刷新过的那份），不是闭包里的建表模型。
        // 复制给的是**文件里那张表** —— 与筛选 / 排序 / 藏列无关（见文件头）。
        //
        // 两参 `then(ok, err)` 而不是 `.catch()`：后者会把 `ok` 抛出的异常也吸进
        // 失败分支，于是"复制明明成功了却显示复制失败"（与 `code/chrome.ts` 同款）。
        void clipboard.writeText(serializeTable(source.model, item.format)).then(
          () => {
            show(COPY_DONE);
          },
          () => {
            show(COPY_FAILED);
          },
        );
      });

      teardown.push(() => {
        cancelled = true;
        if (resetTimer !== null) {
          clearTimeout(resetTimer);
          resetTimer = null;
        }
      });

      group.append(button);
    }

    panel.append(group);
  }

  // 生成图表那颗（T10d）。排在复制组之后：复制是"把表带走"，图表是"把表变成另一种
  // 东西插回文档" —— 一件作用于内容、一件作用于文档，混排会误以为图表用的是筛选结果。
  if (onChart !== undefined) {
    const chartButton = doc.createElement('button');
    chartButton.setAttribute('type', 'button');
    chartButton.setAttribute(TABLE_CHART_ATTR, '');
    chartButton.append(doc.createTextNode(t(message(MESSAGE_KEYS.tableChart))));
    wire(chartButton, 'click', () => {
      onChart();
    });
    panel.append(chartButton);
  }

  caption.append(toggle, summary, panel);
  // `caption` 按规范该是表格的第一个孩子（浏览器对"位置不对的 caption"照样
  // 渲染成表题，但没必要留一个不规范的结构）。
  table.insertBefore(caption, table.firstChild);

  return { toggle, summary, panel, controls, wired, source, teardown, translate: t };
}

/**
 * 把视图的"账"写到交互条上。
 *
 * ⚠️ **筛选输入框与比较符下拉框一个字都不写**。它们**就是**那一列视图状态的
 * 草稿：用户打了一半的 `1.` 不是合法的数字条件（`null`，这一列不筛），而如果每次
 * 重画都把视图里那条"生效了的条件"写回输入框，用户打字的中间状态会被抹掉 ——
 * 表现为"打第二个字符时第一个字符自己没了"。视图里只放**生效的**条件，
 * 输入框里放**原始文字**，两者不必相同，这是刻意的分工。
 *
 * 复选框相反：它的状态**必须**写回去 —— 用户点一下之后，视图有可能**拒绝**
 * （"至少留一列"），那时界面得跟着退回去，否则屏幕上显示"这一列藏了"、
 * 而表格里那一列还在。
 *
 * 复制按钮同样一个字都不写：它的状态（`idle` / `done` / `failed`）**只由点击与
 * 那颗定时器推着走**，视图变化与它无关。这里只顺手把权威模型换新（`source`），
 * 让下一次点击复制的是**这一份**。
 */
function paintMenu(handle: MenuHandle, table: TableModel, view: TableView): void {
  // 换权威模型。放在这里而不是 `apply` 里单起一行：`paintMenu` 是"视图落地"
  // 这件事的**唯一**入口，跟着它走就不会出现"某次重画忘了刷新"。
  handle.source.model = table;

  let visibleCount = 0;
  for (let column = 0; column < table.columnCount; column += 1) {
    if (isColumnVisible(view.visibility, column)) {
      visibleCount += 1;
    }
  }

  for (const control of handle.controls) {
    if (control.visible === null) {
      continue;
    }
    const box = field(control.visible);
    const visible = isColumnVisible(view.visibility, control.column);
    box.checked = visible;
    // 只剩一列可见时那一列的复选框置灰：这一下按下去视图会拒绝（判据在
    // `visibility.ts` 的 `toggleColumnVisibility`），而"按了没反应"是一个
    // 用户没法区分"坏了"与"不允许"的状态 —— 先说清楚。
    box.disabled = visible && visibleCount === 1;
  }

  // 三段各自是一条键（T12d），分隔符本身也是界面文案 ⇒ 由这里查表后连接。
  // ⚠️ 空数组 = "什么都没改" ⇒ 那一行不显示（`hidden`），与 T12d 之前同一条口径：
  // 一个永远显示"已筛选：显示 20 / 20 行"的提示条会让人开始无视它。
  // 排的那一列被藏了没有？交回的是**列号**（事实），名字在这里翻（T12d）。
  const hiddenSort = hiddenSortColumn(view);
  const notice = noticeFor(
    table,
    view,
    hiddenSort === null ? null : columnName(table, hiddenSort, handle.translate),
  );
  const noticeText =
    notice.length === 0
      ? ''
      : notice.map((part) => handle.translate(part)).join(
          handle.translate(message(MESSAGE_KEYS.tableSummarySeparator)),
        );
  setText(handle.summary, noticeText);
  if (notice.length === 0) {
    handle.summary.setAttribute(HIDDEN_ATTR, '');
  } else {
    handle.summary.removeAttribute(HIDDEN_ATTR);
  }
}

/**
 * 给一张表装上表头排序按钮与交互条，并交回一个"重画"句柄。
 *
 * 建装具（建按钮、搬表头内容、装监听）与**读骨架**都只做一次；之后每次交互都
 * 只调 `apply`。与 `buildCodeChrome` 同一个分工：`apply` 对应那边的 `paintFold`。
 *
 * ⚠️ `model` 在**建的时候**就要（交互条的形状取决于有哪几列、哪几列是数字列），
 * 而 `apply` 还要再收一次：那一份才是**权威**的（建完到第一次 `apply` 之间不会有
 * 别的模型，但"同一个模型传两次"比"闭包里藏一份、外边再传一份"少一个真源）。
 */
export function buildTableChrome(
  table: Element,
  model: TableModel,
  hooks: TableChromeHooks = {},
): TableChromeHandle {
  const doc = table.ownerDocument;
  const skeleton = readSkeleton(table);
  // Keep the hint on the original header so sorting, filtering and
  // restoring a hidden column cannot change the inferred column widths.
  for (const [column, cell] of skeleton.headerCells.entries()) {
    cell.setAttribute('data-column-size', readingColumnSize(model, column));
  }

  /** 装了监听的按钮 —— `destroy` 要按这份名单逐个摘。 */
  const wired: Wired[] = [];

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
      wired.push({ element: button, type: 'click', listener });
    }
  }

  const menu = buildTableMenu(
    table,
    model,
    hooks.onFilter,
    hooks.onToggleColumn,
    hooks.clipboard,
    hooks.translate,
    hooks.onChart,
    hooks.onMenuToggle,
  );
  if (menu !== null) {
    wired.push(...menu.wired);
  }

  return {
    apply(model, view) {
      const projection = applyView(model, view);
      const painted = paintTable(skeleton, projection.model, projection.sourceColumns);

      // `aria-sort` 只在**建了按钮**时写。这个判据从模型里推不出来，只有这一层
      // 手里有（`onSort` 就在闭包里）—— 所以它没放进 `paintTable`（见那边注）。
      if (onSort !== undefined) {
        paintSortState(painted, view.sort);
      }
      if (menu !== null) {
        paintMenu(menu, model, view);
      }
    },
    destroy() {
      // 监听挂在表头按钮与交互条的控件上，整张表被拆掉时那些元素也跟着走了 ——
      // 但**不能**靠这一点：`registry` 的契约是"destroy 必须清理干净"，而"跟着
      // 元素一起消失"只在元素真的被丢弃时成立。摘监听是这里唯一能做的实事，
      // 也就顺手让"destroy 之后点表头不再有人响应"成为一条可断言的行为
      // （`doesNotThrow(() => x.destroy())` 那种空实现是没法验的）。
      for (const entry of wired) {
        entry.element.removeEventListener(entry.type, entry.listener);
      }
      wired.length = 0;

      // ⚠️ 定时器（复制反馈的复位）**不会**随着元素被丢弃而消失 —— `setTimeout`
      // 的回调攥着按钮的引用，会照常在 2 秒后往一个已经摘出文档的元素上写属性。
      // 而虚拟化复用下标：那时那个元素可能已经属于**另一块**表了。
      if (menu !== null) {
        for (const stop of menu.teardown) {
          stop();
        }
      }
    },
  };
}
