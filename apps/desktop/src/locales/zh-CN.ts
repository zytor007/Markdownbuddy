/**
 * `zh-CN` 语言表 —— **应用层唯一的中文文案真源**（T12d 起的口径）。
 *
 * ## 为什么语言表在外壳，不在渲染核心
 *
 * 渲染核心只产出 `{ key, params }`（见 `md-render` 的 `i18n.ts`）：带一张语言表会把
 * "当前语言"这份全局状态拖进那个包，于是同一棵渲染树在不同语言下产出不同的结果，
 * `spec` 门禁与往返校验的口径当场说不清。所以**键在渲染核心、字在这里**。
 *
 * ## 三条口径
 *
 * 1. **类型就是穷尽性**：表声明为 `Record<MessageKey | GraphNoteKey, string>` ——
 *    少一个键**编译错**。这一条比运行时门禁更早、也更硬（`pnpm check` 就会红）。
 *    运行时那条门禁（`locales.test.ts`）守的是另一件事：**两份语言表的键集合相同**
 *    （T12d2 加 `en-US` 时才有第二份可比）。
 * 2. **查不到键就交回键本身**（不是空串、也不抛错）：屏幕上出现 `code.fold.more`
 *    这样的串，一眼看得出漏翻、还能直接 grep；空串在界面上是"这里本来就没字"，
 *    抛错会把一次漏翻升级成一次崩溃。这条有判据钉着。
 * 3. **占位符查不到参数时原样留着**（`{count}` 就显示成 `{count}`）—— 同上，
 *    宁可露出一个没替换的占位符，也不要静默变成一个空字符串。
 *
 * ## 与渲染核心那两张登记表的关系
 *
 * 渲染核心有两张键登记表：`MESSAGE_KEYS`（代码块装具 + 表格交互条，T12d 新增）与
 * `GRAPH_NOTE_KEYS`（图块降级小字，T8 就有）。**两张都在这张表里** —— 图块那六个键
 * 原先写在 `reading/graph.ts` 的 `NOTE_TEXT` 里，T12d 搬到这里，于是"界面上的中文"
 * 只有这一处可查（此前散在两处，加英文表时必然漏掉一处）。
 */

import {
  GRAPH_NOTE_KEYS,
  MESSAGE_KEYS,
  type GraphNoteKey,
  type Message,
  type MessageKey,
  type Translator,
} from '@markdownbuddy/md-render';

/**
 * 占位符的写法：`{名字}`。
 *
 * ⚠️ 参数名只允许 `[a-zA-Z0-9_]`，与键的命名同源。**不允许嵌套**、也没有默认值语法 ——
 * 这两样都会把"翻译"变成"写一个小模板引擎"，而这里要的只是替换。
 */
const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g;

/**
 * 把模板里的 `{名字}` 换成参数值。
 *
 * 查不到的参数**原样留着**（见文件头第 3 条）：`{count}` 挂在界面上是可 grep 的缺口，
 * 而空串不是。
 */
export function formatMessage(
  template: string,
  params: Readonly<Record<string, string>>,
): string {
  return template.replace(PLACEHOLDER, (whole, name: string) => params[name] ?? whole);
}

/**
 * 中文文案表。**键集合 = 渲染核心两张登记表的并集**（类型保证）。
 *
 * ⚠️ 改这里的**值**就是改用户看到的字，所以每一条都有判据钉着它**不是空串**
 * （§4.5：降级了却没有文案 = 一片空白，明令禁止）。
 */
export const ZH_CN: Readonly<Record<MessageKey | GraphNoteKey, string>> = {
  // ── 复制按钮那三个词（代码块与表格共用，`copy.ts` 是唯一真源）────────────
  [MESSAGE_KEYS.copyIdle]: '复制',
  [MESSAGE_KEYS.copyDone]: '已复制',
  [MESSAGE_KEYS.copyFailed]: '复制失败',

  // ── 代码块装具（折叠条）────────────────────────────────────────────────
  [MESSAGE_KEYS.codeFoldMore]: '展开全部（还有 {count} 行）',
  [MESSAGE_KEYS.codeFoldLess]: '收起',

  // ── 表格交互条 ────────────────────────────────────────────────────────
  [MESSAGE_KEYS.tableMenuToggle]: '表格操作',
  [MESSAGE_KEYS.tableMenuVisibility]: '显示 {column}',
  [MESSAGE_KEYS.tableMenuFilter]: '筛选 {column}',
  [MESSAGE_KEYS.tableMenuQueryPlaceholder]: '关键字',
  [MESSAGE_KEYS.tableMenuValuePlaceholder]: '数值',
  [MESSAGE_KEYS.tableMenuCompare]: '比较 {column}',
  [MESSAGE_KEYS.tableMenuColumnFallback]: '第 {index} 列',
  // 符号是**快速识别**用的，汉字是**屏幕阅读器**用的 —— 只写 `>` 时读屏大多念不出
  // 有意义的东西（这条理由原来写在 `menu.ts` 的 `COMPARE_OP_LABELS` 上，T12d 搬来）。
  [MESSAGE_KEYS.tableOpGt]: '大于 >',
  [MESSAGE_KEYS.tableOpGe]: '不小于 ≥',
  [MESSAGE_KEYS.tableOpLt]: '小于 <',
  [MESSAGE_KEYS.tableOpLe]: '不大于 ≤',
  [MESSAGE_KEYS.tableOpEq]: '等于 =',
  [MESSAGE_KEYS.tableOpNe]: '不等于 ≠',
  [MESSAGE_KEYS.tableCopyTsv]: '复制 TSV',
  [MESSAGE_KEYS.tableCopyCsv]: '复制 CSV',
  [MESSAGE_KEYS.tableCopyMarkdown]: '复制 Markdown',

  // ── 表格摘要条 ────────────────────────────────────────────────────────
  [MESSAGE_KEYS.tableSummaryFiltered]: '已筛选：显示 {shown} / {total} 行',
  [MESSAGE_KEYS.tableSummaryHiddenColumns]: '已隐藏 {count} 列',
  [MESSAGE_KEYS.tableSummarySortedHidden]: '已按「{label}」排序（该列已隐藏）',
  [MESSAGE_KEYS.tableSummarySeparator]: ' · ',

  // ── 图块降级小字（T8 起就在，T12d 搬到这张表里）────────────────────────
  [GRAPH_NOTE_KEYS['bad-config']]: '图画不出来（图表配置读不出来），已显示源码',
  [GRAPH_NOTE_KEYS['empty-output']]: '图画不出来（引擎交回了空白），已显示源码',
  [GRAPH_NOTE_KEYS['engine-missing']]: '图画不出来（没有可用的渲染引擎），已显示源码',
  [GRAPH_NOTE_KEYS['engine-threw']]: '图画不出来（引擎报错），已显示源码',
  [GRAPH_NOTE_KEYS['error-marker']]: '图画不出来（源码里有语法错误），已显示源码',
  [GRAPH_NOTE_KEYS['not-svg']]: '图画不出来（引擎交回的不是图形），已显示源码',
};

/** 按 `{ key, params }` 查表并替换占位符。查不到键 → **交回键本身**。 */
export function translate(message: Message): string {
  // 键的类型在渲染核心是联合类型，但 `Translator` 收的是 `string`（第三方键也能进来）
  // ⇒ 这里按字符串查一次；查不到就走"交回键本身"那条路。
  const template = (ZH_CN as Readonly<Record<string, string | undefined>>)[message.key];
  if (template === undefined) {
    return message.key;
  }
  return formatMessage(template, message.params);
}

/**
 * 给渲染核心用的翻译器。
 *
 * ⚠️ 它与 `graph/fallback.ts` 的 `GraphNote` 是**同一个形状**（`{ key, params }`），
 * 所以同一只 `translate` 既能喂代码块装具 / 表格交互条，也能喂图块的 `translate` ——
 * 这正是当初把图块那套做成 `{ key, params }` 的用意（见那个文件头）。
 */
export const t: Translator = translate;
