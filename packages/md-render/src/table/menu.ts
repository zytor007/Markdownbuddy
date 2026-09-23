/**
 * 表格交互条（"表格操作"）的**判据层**。一个 DOM 类型都不出现。
 *
 * ## 它回答什么
 *
 * `paint.ts` 那一层只该做"建节点、写属性、装监听"，所以它需要有人在**建之前**
 * 就回答这几件事：菜单里有哪几列、每一列叫什么、这一列该给哪种筛选控件、
 * 输入框里的文字翻成哪条 `Filter`、有哪些复制按钮以及每颗按钮上写什么、
 * 以及那条摘要该写什么。
 *
 * 这些判断**都不能写在 paint 里**：paint 只能用替身 DOM 测，而"数字列该给不小于"、
 * "空输入框算不算一条条件"这类事在替身里测起来既绕又不真。搬到这里，它们就是
 * 普通的纯函数断言。
 *
 * ## 四条载荷性的口径
 *
 * 1. **数字列给"比较"、其余给"包含"**（`predicateFor`）。判据是列类型
 *    （`columns.ts` 的 `columnKinds`，与右对齐、排序共用同一份解析），所以不会
 *    出现"这列按数值排、却只能按文本筛"这种半对。
 * 2. ⚠️ **空输入框交回 `null`，而不是一条恒真的条件**。"没有条件"与"有一条
 *    永远成立的条件"在结果上等价，但在**别的地方**不等价：`filter.ts` 的早退
 *    按"有没有生效的条件"走，塞一条恒真的进去等于让表格每次都重建一遍模型；
 *    更要紧的是**摘要**（"已筛选"）会因此虚报。
 * 3. ⚠️ **解析不出来的数字交回 `null`（= 这一条不生效），不是"筛掉全部"**。
 *    这是 `filter.ts` 文件头那张表的界面侧对应物：`abc` 让表格空掉是**看不见**的
 *    错法，而"输入框里有字、表格没变"是看得见的。
 * 4. ⚠️ **复制按钮的清单与文案由格式表派生**（`copyButtons()`），而复制出去的是
 *    **文件里那张表**、与排序 / 筛选 / 列显隐**无关**。取舍的完整论证在
 *    `paint.ts` 的 `buildTableMenu` 那条注里（一句话版：口径照抄代码块的
 *    "复制给的是**全文**，与折叠状态无关"）。
 *
 * ## 摘要为什么要在这里算
 *
 * "已筛选：显示 12 / 20 行"这句话是**用户唯一能知道"为什么少了行"的地方**
 * （见 `view.ts` 的 `viewSummary`）。它的三段（筛选 / 藏列 / 排序）来自三个不同的
 * 事实，而**"什么都没改就不显示"**这条判据只有把它们放在一起才写得出 ——
 * 拆到界面里就得在三个地方各判一次"要不要显示那一行"。
 */

import { MESSAGE_KEYS, message, type Message, type MessageKey } from '../i18n.ts';
import { columnKinds, type ColumnKind } from './columns.ts';
import { COMPARE_OPS, type CompareOp, type Filter } from './filter.ts';
import { type TableModel } from './model.ts';
import { numericValue } from './number.ts';
import { EXPORT_FORMATS, type ExportFormat } from './serialize.ts';
import { isColumnVisible } from './visibility.ts';
import { viewSummary, type TableView, type ViewSummary } from './view.ts';

/**
 * 交互条上的文案**键**。真源在这里（`paint.ts` 只渲染），字在应用层的语言表里
 * （`apps/desktop/src/locales/zh-CN.ts`）—— 渲染核心一个中文字面量都不留（T12d）。
 */
export const MENU_KEYS = {
  /**
   * 展开按钮的文字。
   *
   * ⚠️ 面板里装的是三件事（筛选 / 列显隐 / 复制），所以这里**不能**只写"筛选项"：
   * 按钮文字与 `aria-label` 都按"能包住三件"来写 —— 用户（与读屏）先看见入口，
   * 再看见里面有什么，入口说得太窄就是一次误导。
   */
  toggle: MESSAGE_KEYS.tableMenuToggle,
  /** 面板这一组的无障碍名（`role="group"` 的 `aria-label`）。与 `toggle` 同一句。 */
  panelLabel: MESSAGE_KEYS.tableMenuToggle,
  /** 列显隐复选框的可见文字。参数 `{ column }`。 */
  visibility: MESSAGE_KEYS.tableMenuVisibility,
  /** 文本筛选输入的可见文字。参数 `{ column }`。 */
  filter: MESSAGE_KEYS.tableMenuFilter,
  /** 文本筛选输入框的占位符。 */
  queryPlaceholder: MESSAGE_KEYS.tableMenuQueryPlaceholder,
  /**
   * 数字比较的输入框占位符。
   *
   * ⚠️ T12d 把原先这里的 `compare: '比较 '` **删掉了** —— 它一个消费者都没有
   * （比较那一支的可见文字是"筛选「列名」"，比较符本身显示在下拉框里）。
   * 死条目留着的话，加语言表时会多翻一条永远不出现在界面上的字，
   * 而 T12d2 那条"两份表键集合必须相同"的门禁还会把它当成漏翻。
   */
  valuePlaceholder: MESSAGE_KEYS.tableMenuValuePlaceholder,
} as const;

/**
 * 格式 → 复制按钮上的文案**键**。
 *
 * 用 `Record<ExportFormat, …>` 而不是 `switch`：本仓没开 `noImplicitReturns`，
 * `switch` 漏一个 `case` **不会**报错；而这里加一种导出格式忘了加按钮文案
 * 是**类型错误**（与 `filter.ts` 的比较符表、`serialize.ts` 的 `SERIALIZERS` 同款）。
 *
 * ⚠️ T12d 之前这里是"复制 TSV"这样的**中文串**，而 `copy.ts` 的
 * `COPY_TEXT[COPY_IDLE]` 是"复制" —— 两者共享同一个词根，有一条用例钉着这件事。
 * 现在两边都是键，于是那条"词根一致"的判据**搬到了应用层**
 * （`locales.test.ts`：`table.copy.tsv` 的值必须以 `code.copy` 的值为前缀）——
 * 字符串不在这里了，判据也不能留在这里。
 */
export const COPY_FORMAT_KEYS: Readonly<Record<ExportFormat, MessageKey>> = {
  tsv: MESSAGE_KEYS.tableCopyTsv,
  csv: MESSAGE_KEYS.tableCopyCsv,
  markdown: MESSAGE_KEYS.tableCopyMarkdown,
};

/** 复制按钮的一项：这一颗复制成什么格式、上面写哪条文案。 */
export interface CopyButton {
  readonly format: ExportFormat;
  /** 空闲态的文案键（成功 / 失败态换掉它，见 `copy.ts` 的 `COPY_KEYS`）。 */
  readonly key: MessageKey;
}

/**
 * 复制按钮的清单，顺序**跟 `EXPORT_FORMATS`**（那是格式表的真源）。
 *
 * 顺序不是随手定的：TSV 排第一是因为"粘进表格软件"最常用，而它是**格式表自己的
 * 顺序** —— 在别处再写一遍顺序，加一种格式时迟早两处不一致。
 */
export function copyButtons(): readonly CopyButton[] {
  return EXPORT_FORMATS.map((format) => ({ format, key: COPY_FORMAT_KEYS[format] }));
}

/**
 * 这一列给哪种筛选控件。
 *
 * 数字列给"比较"、其余给"包含"—— 与 `filter.ts` 只做两种谓词那一刀切在同一条线上。
 */
export type Predicate = 'contains' | 'compare';

/** 见 `Predicate`。 */
export function predicateFor(kind: ColumnKind): Predicate {
  return kind === 'number' ? 'compare' : 'contains';
}

/**
 * 这一列的**表头文字**（trim 过）。空表头、没有表头行 ⇒ `null`。
 *
 * ⚠️ T12d 之前这个函数叫 `columnLabel`，返回的是"回退到 `第 N 列` 之后的名字"——
 * 于是那句中文落在了渲染核心里。现在它只回答**事实**（这一列有没有自己的名字），
 * "没有名字时怎么称呼它"由界面拿 `table.menu.columnFallback` 那条键去翻。
 *
 * 那条键的存在理由没变：一个没有名字的复选框和一个没有名字的输入框，屏幕阅读器
 * 只能念"复选框"三个字，用户根本不知道自己在改哪一列 —— 所以界面**必须**兜底，
 * 只是那个句子归语言表管。
 */
export function columnHeaderText(table: TableModel, column: number): string | null {
  const text = table.header?.cells[column]?.text.trim() ?? '';
  return text === '' ? null : text;
}

/** 菜单里的一列。 */
export interface MenuColumn {
  /** **源码列号**（不是"第几个可见列"）。 */
  readonly column: number;
  /** 表头文字；空表头是 `null`（显示名由界面兜底，见 `columnHeaderText`）。 */
  readonly header: string | null;
  readonly kind: ColumnKind;
  readonly predicate: Predicate;
}

/**
 * 菜单里有哪些列 —— **全部源码列，含已经藏起来的那些**。
 *
 * ⚠️ 这一条是载荷性的：菜单若只列可见列，用户藏掉一列之后就**再也没有入口**
 * 把它放回来（界面上那列不存在了，复选框也跟着不存在）。所以菜单按
 * `table.columnCount` 走，而不是按投影之后的列数走。
 */
export function menuColumns(table: TableModel): readonly MenuColumn[] {
  const kinds = columnKinds(table);
  const columns: MenuColumn[] = [];

  for (let column = 0; column < table.columnCount; column += 1) {
    const raw = kinds[column];
    // 参差的行可能让某一列没有类型（`columnKinds` 按表头宽度给）—— 缺省按文本算：
    // 给一个"包含"输入框总比给一个没有控件的列强。
    const kind: ColumnKind = raw ?? 'text';
    columns.push({
      column,
      header: columnHeaderText(table, column),
      kind,
      predicate: predicateFor(kind),
    });
  }

  return columns;
}

/**
 * 六个比较符的**下拉文案**。`Record` 的键必须齐全 ⇒ 加一个 op 忘加文案是
 * **类型错误**（与 `filter.ts` 的 `COMPARISONS` 同一个手法）。
 *
 * 文案里带符号（`大于 >`）：符号是**快速识别**用的，汉字是**屏幕阅读器**用的 ——
 * 只写 `>` 时读屏大多念不出有意义的东西。
 */
export const COMPARE_OP_KEYS: Readonly<Record<CompareOp, MessageKey>> = {
  gt: MESSAGE_KEYS.tableOpGt,
  ge: MESSAGE_KEYS.tableOpGe,
  lt: MESSAGE_KEYS.tableOpLt,
  le: MESSAGE_KEYS.tableOpLe,
  eq: MESSAGE_KEYS.tableOpEq,
  ne: MESSAGE_KEYS.tableOpNe,
};

/** 下拉框里的选项，顺序**照抄** `COMPARE_OPS`（那张表是真源，不另排一遍）。 */
export const COMPARE_OP_ITEMS: readonly { readonly op: CompareOp; readonly key: MessageKey }[] =
  COMPARE_OPS.map((op) => ({ op, key: COMPARE_OP_KEYS[op] }));

/**
 * 下拉框的初始值。
 *
 * 选"不小于"而不是"大于"：数字列最常见的用法是"筛出不低于某个数的行"，
 * 而 `>` 会把**等于**那一行也筛掉 —— 用户得先被坑一次才知道要换。
 */
export const DEFAULT_COMPARE_OP: CompareOp = 'ge';

/**
 * 一个字符串是不是合法的比较符。
 *
 * 给**读 `<select>` 的值**用：那个值可能被 DOM 篡改、也可能来自别的版本写下的
 * 会话状态，认不出来时界面必须退回 `DEFAULT_COMPARE_OP`，而不是把
 * `undefined` 塞进 `Filter` 里 —— 后果是 `COMPARISONS[op]` 是 `undefined`，
 * 调用它直接抛，而抛点在**筛选**里（一个每帧都跑的地方）。
 */
export function isCompareOp(value: string): value is CompareOp {
  return (COMPARE_OPS as readonly string[]).includes(value);
}

/**
 * 文本筛选框里的文字 → 一条条件（或 `null` = 不筛）。
 *
 * ⚠️ 前后空白一律**剥掉**，剥完是空串就交回 `null`。理由有两种错法的可见性差：
 * 一个只有空格的输入框若按字面用，`includes('  ')` 会把**几乎所有行**筛掉，
 * 而用户以为自己什么都没输。剥掉空白之后的代价是"筛不出只有空格的内容"——
 * GFM 在解析阶段就把单元格前后空白 trim 了（`serialize.ts` 的往返断言记着这条），
 * 所以那种内容本来就不存在。
 */
export function filterFromQuery(column: number, query: string): Filter | null {
  const trimmed = query.trim();
  return trimmed === '' ? null : { kind: 'contains', column, query: trimmed };
}

/**
 * 数字比较框里的文字 → 一条条件（或 `null` = 不生效）。
 *
 * 解析走 `numericValue()`（与排序、列类型同一份），于是 `1,024` / `¥12` / `12%`
 * 都认，而 `abc` / `1.2.3` / 空串一律交回 `null`。
 */
export function filterFromCompare(column: number, op: CompareOp, text: string): Filter | null {
  const value = numericValue(text);
  return value === null ? null : { kind: 'compare', column, op, value };
}

/**
 * "排的那一列被藏起来了"时交回**列号** —— 其余情况交回 `null`。
 *
 * 为什么单挑这一种：`aria-sort` 写在**表头那一格**上，而那一格被藏掉之后整张表
 * 上再没有一处能说明"现在这行序不是文档顺序"。用户会以为文件本来就长这样。
 * （排序**不会**因为藏列而失效 —— `view.ts` 的列号一律是源码列号，
 * 而这条说明是"它还在生效、只是那一列看不见"。）
 *
 * ⚠️ T12d 之前它交回的是**列名**（内部走 `columnLabel` 的兜底）⇒ 那句中文落在
 * 渲染核心里。现在它只回答"是哪一列"，名字由界面翻好再传进 `noticeFor`。
 * 只收 `view`：那两件事（排的是哪列、哪些列可见）都在视图里 —— 多收一个
 * `table` 就多一个用不上的参数（`tsc` 的 `noUnusedParameters` 会当场拦下）。
 */
export function hiddenSortColumn(view: TableView): number | null {
  const sort = view.sort;
  if (sort === null || isColumnVisible(view.visibility, sort.column)) {
    return null;
  }
  return sort.column;
}

/** 摘要那一段话要的输入。 */
export interface SummaryInput extends ViewSummary {
  /** 排的那一列被藏了时，那一列**叫什么**（界面翻好的名字）；其余情况 `null`。 */
  readonly hiddenSortName: string | null;
}

/**
 * 摘要的**三段**（`{ key, params }`）。**什么都没改时交回空数组**（= 那一行不显示）。
 *
 * 三段各自独立，由调用方用 `table.summary.separator` 连起来；全都不成立时一个字
 * 都没有 —— 一个永远显示"已筛选：显示 20 / 20 行"的提示条就是在制造噪音，
 * 用户会开始无视它，于是它在该出现的时候也看不见了。
 *
 * ⚠️ T12d 之前这个函数返回的是**拼好的中文串**（`'已筛选：显示 2 / 4 行 · …'`）。
 * 改成"交回三段、由界面连接"是必要的：分隔符本身也是界面文案（不同语言的
 * 分隔习惯不一样），把它钉死在渲染核心里等于把一处界面文案留在了错误的一层。
 * 代价是"拼起来长什么样"这条判据搬到了应用层（`locales.test.ts`）。
 */
export function summaryMessages(input: SummaryInput): readonly Message[] {
  const parts: Message[] = [];

  if (input.shown !== input.total) {
    parts.push(
      message(MESSAGE_KEYS.tableSummaryFiltered, {
        shown: String(input.shown),
        total: String(input.total),
      }),
    );
  }
  if (input.hiddenColumns > 0) {
    parts.push(
      message(MESSAGE_KEYS.tableSummaryHiddenColumns, { count: String(input.hiddenColumns) }),
    );
  }
  if (input.hiddenSortName !== null) {
    parts.push(
      message(MESSAGE_KEYS.tableSummarySortedHidden, { label: input.hiddenSortName }),
    );
  }

  return parts;
}

/**
 * 界面要显示的那一行摘要 —— 三个事实**一次算完**，交回**待翻译的三段**。
 *
 * `paint.ts` 只调这一个函数，于是不可能出现"摘要说没筛、而表格确实少了两行"
 * （那是两个各自算一遍的调用点迟早会分叉的样子）。
 */
export function noticeFor(
  table: TableModel,
  view: TableView,
  hiddenSortName: string | null,
): readonly Message[] {
  return summaryMessages({
    ...viewSummary(table, view),
    hiddenSortName,
  });
}
