/**
 * 渲染核心的**文案词汇**：键、参数，以及"谁来翻"这三件事。
 *
 * ## 为什么渲染核心不能自己带语言表
 *
 * `md-render` 的两条硬约束：**零运行时依赖**（`dependencies` 是空的）与
 * **纯可序列化**（产物是数据，不是 DOM）。带一张语言表会把两件东西一起拖进来：
 * 一份随语言变化的全局状态（当前语言），以及"查表"这个动作 —— 于是同一棵渲染树
 * 在不同语言下会产出不同的结果，`spec` 门禁与往返校验的口径当场就说不清了。
 *
 * 所以分工是：**渲染核心只产出 `{ key, params }`（纯数据，与语言无关），
 * 应用层注入 `t` 去查表**。这与 `onSort` / `onCopy` / `openViewer` / `lightbox`
 * 那几处注入同款。
 *
 * ## 先例：图块早在 T8 就这么做了
 *
 * `graph/fallback.ts` 的 `note` 是 `{ key, params }`，`GraphTranslator` 由应用层注入。
 * 那个文件头里写着理由（"没有理由再造一处同样的债"）。本模块把那件事**一般化**：
 * 代码块装具、表格交互条、图块的键**都在这里登记**，于是"渲染核心一共有几处文案"
 * 变成了一个**可枚举**的问题（工作约定 19：共几处要由脚本复算，别手数）。
 *
 * ⚠️ 图块的键**留在 `graph/fallback.ts`**（那份表按"失败原因"穷举，与那边
 * `GRAPH_FAILURE_REASONS` 的 `satisfies` 咬在一起），本模块只收**另外两处**。
 * 两条登记表都导出，穷举门禁把两张表并起来查 —— 见 `MESSAGE_KEYS` 的注。
 *
 * ## 键的命名
 *
 * `<域>.<物>.<事>`：`code.copy` / `code.fold.more` / `table.menu.toggle` /
 * `table.summary.filtered`。域与文件名对齐，于是"这个键该在哪个文件里被用掉"
 * 一眼可见。参数名写在键旁边的注里 —— 应用层的语言表要照着填。
 */

/**
 * 一条待翻译的文案：**键 + 参数**。
 *
 * `params` 的值类型收成 `string`（不是 `string | number`）：占位符最终都要拼进
 * 一个字符串里，而"把数字格式化成本地写法"是**应用层**的事（§8.4：数字 / 日期
 * 走 `Intl`，不手写）。渲染核心给的是**事实**（`count: '70'`），怎么念由应用决定。
 */
export interface Message {
  readonly key: string;
  readonly params: Readonly<Record<string, string>>;
}

/**
 * 把 `{ key, params }` 翻成人话。
 *
 * ⚠️ 实现**必须**在查不到键时**交回键本身**（而不是空串、也不是抛错）：
 * 屏幕上出现 `code.fold.more` 这样的串，一眼看得出漏翻、还能直接 grep；
 * 空串在界面上是"这里本来就没字"，抛错会把一次漏翻升级成一次崩溃。
 * 这条口径写在应用层那张表上（`apps/desktop/src/locales/zh-CN.ts`），
 * 并有判据钉着（`apps/desktop/src/locales/locales.test.ts`）。
 */
export interface Translator {
  (message: Message): string;
}

/**
 * 取翻译器；**没注入就点名报错**。
 *
 * 红线 14 的口径：**"链路没接"与"渲染失败"是两种状态**。没注入 `t` 时如果
 * 悄悄用一个空串顶上，界面上就是一颗**没有字的按钮** —— 看起来像"样式没写完"，
 * 而真因在装配层（`makeBuiltinPlugins` 少给了一项）。所以这里当场炸，并且
 * 把**是谁**需要的文案说清楚。
 *
 * 与 `registry.mount()` 那条"没有 mounter 就点名报错"同款 —— 那一条也是
 * "宁可炸在装配层，也不要挂出一块看起来正常的东西"。
 */
export function requireTranslator(
  translate: Translator | undefined,
  who: string,
): Translator {
  if (translate === undefined) {
    throw new Error(
      `${who} 需要文案，但没有注入 \`translate\` —— 渲染核心不出字符串，` +
        '只出 `{ key, params }`（见 md-render 的 i18n.ts）。' +
        '应用层装配插件表时把 `translate` 一起给进来（没有它就只能画出一颗没有字的按钮）。',
    );
  }
  return translate;
}

/**
 * 渲染核心的文案键登记表（**代码块装具 + 表格交互条**）。
 *
 * 为什么是一张**运行时对象**而不是只写成联合类型：类型在运行时就没了，于是
 * "语言表漏了一个键"这件事只能靠肉眼看。有了这张表，门禁可以**穷举**每一个键
 * 去查语言表（工作约定 19）。
 *
 * ⚠️ 图块那六个键在 `GRAPH_NOTE_KEYS`（`graph/fallback.ts`）—— 它们按失败原因
 * 穷举，与那边的 `satisfies` 咬在一起，搬过来会把那条链子拆散。
 * 语言表的穷举门禁把**两张表并起来**查。
 */
export const MESSAGE_KEYS = {
  // ── 复制按钮那三个词（`copy.ts` 的公共词汇：代码块与表格两处共用）────────
  /**
   * 复制按钮：空闲态。
   *
   * ⚠️ 域是 `copy.` 而**不是** `code.`：这三个词是代码块装具与表格交互条**共用**的
   * （`copy.ts` 是它们唯一的真源）。挂在 `code.` 下面会让"表格的复制按钮为什么
   * 用了一个 code 的键"变成一个每次读代码都要重新解释一遍的问题。
   */
  copyIdle: 'copy.idle',
  cmFind: 'editor.phrase.find',
  cmReplaceLabel: 'editor.phrase.replaceLabel',
  cmNext: 'editor.phrase.next',
  cmPrevious: 'editor.phrase.previous',
  cmAll: 'editor.phrase.all',
  cmCase: 'editor.phrase.case',
  cmRegexp: 'editor.phrase.regexp',
  cmWord: 'editor.phrase.word',
  cmReplace: 'editor.phrase.replace',
  cmReplaceAll: 'editor.phrase.replaceAll',
  cmClose: 'editor.phrase.close',
  cmMatch: 'editor.phrase.match',
  cmLine: 'editor.phrase.line',
  cmReplaced: 'editor.phrase.replaced',
  cmReplacedLine: 'editor.phrase.replacedLine',
  cmGoToLine: 'editor.phrase.goToLine',
  cmGo: 'editor.phrase.go',
  cmControl: 'editor.phrase.control',
  brandName: 'brand.name',
  sampleFolio: 'sample.folio',
  fileMarkdown: 'file.markdown',
  fileUtf8: 'file.utf8',
  printPage: 'print.page',

  /** 复制按钮：写成功。 */
  copyDone: 'copy.done',
  /** 复制按钮：写失败（权限 / 非安全上下文 / 宿主没实现）。 */
  copyFailed: 'copy.failed',
  /** 折叠条：还有多少行没显示。参数 `{ count }`。 */
  codeFoldMore: 'code.fold.more',
  /** 折叠条：收起。 */
  codeFoldLess: 'code.fold.less',

  // ── 表格交互条（`table/menu.ts`）──────────────────────────────────────
  /** 展开按钮的文字，也是面板那一组的无障碍名。 */
  tableMenuToggle: 'table.menu.toggle',
  /** 列显隐复选框的可见文字前缀。参数 `{ column }`。 */
  tableMenuVisibility: 'table.menu.visibility',
  /** 文本筛选输入的可见文字前缀。参数 `{ column }`。 */
  tableMenuFilter: 'table.menu.filter',
  /** 文本筛选输入框的占位符。 */
  tableMenuQueryPlaceholder: 'table.menu.queryPlaceholder',
  /** 数字比较的输入框占位符。 */
  tableMenuValuePlaceholder: 'table.menu.valuePlaceholder',
  /** 数字比较符下拉框的可见文字前缀。参数 `{ column }`。 */
  tableMenuCompare: 'table.menu.compare',
  /**
   * 表头没有文字时，菜单里那一列叫什么。参数 `{ index }`（**1 基**，给人看的）。
   *
   * ⚠️ 这一条在 T12d 之前是硬编码在 `menu.ts` 的 `columnLabel()` 里的 ——
   * 一个没有名字的复选框/输入框，读屏只能念"复选框"三个字。
   */
  tableMenuColumnFallback: 'table.menu.columnFallback',
  /** 比较符下拉框：大于。 */
  tableOpGt: 'table.op.gt',
  /** 比较符下拉框：不小于。 */
  tableOpGe: 'table.op.ge',
  /** 比较符下拉框：小于。 */
  tableOpLt: 'table.op.lt',
  /** 比较符下拉框：不大于。 */
  tableOpLe: 'table.op.le',
  /** 比较符下拉框：等于。 */
  tableOpEq: 'table.op.eq',
  /** 比较符下拉框：不等于。 */
  tableOpNe: 'table.op.ne',
  /** 复制按钮：TSV。 */
  tableCopyTsv: 'table.copy.tsv',
  /** 复制按钮：CSV。 */
  tableCopyCsv: 'table.copy.csv',
  /** 复制按钮：Markdown。 */
  tableCopyMarkdown: 'table.copy.markdown',
  /** 交互条"生成图表"按钮（T10d）：把选中列转成 echarts 围栏插到表格后。 */
  tableChart: 'table.chart',

  // ── 表格摘要条（`table/menu.ts` 的 `noticeFor`）────────────────────────
  /** 筛掉了行。参数 `{ shown }` / `{ total }`。 */
  tableSummaryFiltered: 'table.summary.filtered',
  /** 藏了几列。参数 `{ count }`。 */
  tableSummaryHiddenColumns: 'table.summary.hiddenColumns',
  /** 排的那一列被藏了。参数 `{ label }`。 */
  tableSummarySortedHidden: 'table.summary.sortedHidden',
  /** 摘要三段之间的分隔符。 */
  tableSummarySeparator: 'table.summary.separator',
  // ── 偏好与设置（`app/preferences.ts`、`shell/Settings.tsx`、`shell/Toolbar.tsx`、`shell/ModeSwitch.tsx`）──
  /** 设置面板里那一格的标题。取值本身不进表：语言名按惯例写它自己的语言（见 `locales/languages.ts` 的 `LANGUAGE_ENDONYMS`）。 */
  prefsLanguage: 'prefs.language',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsThemeSystem: 'prefs.theme.system',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsThemeLight: 'prefs.theme.light',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsThemeDark: 'prefs.theme.dark',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsLayoutTechnical: 'prefs.layout.technical',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsLayoutPaper: 'prefs.layout.paper',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsModeRead: 'prefs.mode.read',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsModeEdit: 'prefs.mode.edit',
  /** T12d 之前是 `app/preferences.ts` 里的 `*_LABELS` 字面量：T12d2 把它们改成了"存键 + 取值走函数"（详见那个文件里 `THEME_LABEL_KEYS` 的头注）。 */
  prefsModeSource: 'prefs.mode.source',
  settingsTitle: 'settings.title',
  settingsClose: 'settings.close',
  settingsTheme: 'settings.theme',
  settingsLayout: 'settings.layout',
  settingsReadingFont: 'settings.readingFont',
  fontByLayout: 'readingFont.auto',
  fontSans: 'readingFont.sans',
  fontSerif: 'readingFont.serif',
  settingsReadingSpacing: 'settings.readingSpacing',
  spacingCompact: 'readingSpacing.compact',
  spacingNormal: 'readingSpacing.normal',
  spacingRelaxed: 'readingSpacing.relaxed',
  readingPreview: 'settings.readingPreview',
  settingsFontScale: 'settings.fontScale',
  settingsReset: 'settings.reset',
  settingsRecheckFont: 'settings.recheckFont',
  modeSwitchGroup: 'mode.group',
  /** 档位按钮的 `title`：**名字 + 键位提示**。括号在中文里是全角、在英文里是半角，所以它是文案而不是拼接 —— 两边各写一次。 */
  modeTitleWithHint: 'mode.titleWithHint',
  toolbarOutlineJump: 'toolbar.outline.jump',
  toolbarSave: 'toolbar.save',
  toolbarExportShort: 'toolbar.export.short',
  toolbarOpen: 'toolbar.open',
  toolbarOpenInNewTab: 'toolbar.openInNewTab',
  toolbarOpenInNewTabHint: 'toolbar.openInNewTab.hint',
  toolbarTabLimit: 'toolbar.tabLimit',
  toolbarPalette: 'toolbar.palette',
  toolbarPaletteHint: 'toolbar.palette.hint',
  /** Narrow-window toolbar menu. */
  toolbarMoreActions: 'toolbar.moreActions',
  toolbarOutlineHide: 'toolbar.outline.hide',
  toolbarOutlineShow: 'toolbar.outline.show',
  toolbarOutlineUnavailable: 'toolbar.outline.unavailable',
  toolbarFontSize: 'toolbar.fontSize',
  toolbarFontSmaller: 'toolbar.fontSmaller',
  toolbarFontReset: 'toolbar.fontReset',
  toolbarFontLarger: 'toolbar.fontLarger',
  toolbarSettings: 'toolbar.settings',
  toolbarExport: 'toolbar.export',

  // ── 桌面导出 ─────────────────────────────────────────────────────────
  exportTitle: 'export.title',
  exportUnsaved: 'export.unsaved',
  exportFormat: 'export.format',
  exportHtml: 'export.html',
  exportHtmlHint: 'export.html.hint',
  exportTypst: 'export.typst',
  exportTypstHint: 'export.typst.hint',
  exportPdf: 'export.pdf',
  exportPdfUnavailable: 'export.pdf.unavailable',
  exportImportPack: 'export.pdf.importPack',
  exportPackReady: 'export.pdf.packReady',
  exportPackFailed: 'export.pdf.packFailed',
  exportPackChecking: 'export.pdf.packChecking',
  exportPdfHint: 'export.pdf.hint',
  exportLayout: 'export.layout',
  exportLayoutTechnical: 'export.layout.technical',
  exportLayoutReport: 'export.layout.report',
  exportLayoutPaper: 'export.layout.paper',
  exportLayoutLetter: 'export.layout.letter',
  exportTier: 'export.tier',
  exportTierGood: 'export.tier.good',
  exportTierFine: 'export.tier.fine',
  exportTierFast: 'export.tier.fast',
  exportPrintHint: 'export.print.hint',
  exportPrintStart: 'export.print.start',
  exportPrintRequested: 'export.print.requested',
  exportPrintFallback: 'export.print.fallback',
  exportStart: 'export.start',
  exportCancel: 'export.cancel',
  exportClose: 'export.close',
  exportPhasePrepare: 'export.phase.prepare',
  exportPhaseRender: 'export.phase.render',
  exportPhaseAssets: 'export.phase.assets',
  exportPhaseWrite: 'export.phase.write',
  exportFailed: 'export.failed',
  exportCancelled: 'export.cancelled',
  exportCancelling: 'export.cancelling',
  exportComplete: 'export.complete',
  exportOpenFile: 'export.openFile',
  exportRevealFile: 'export.revealFile',
  exportAgain: 'export.again',
  exportDegraded: 'export.degraded',
  exportMissingAssets: 'export.missingAssets',
  exportBytes: 'export.bytes',

  // ── 导出报告（P1-06：结果 / 影响 / 动作三行，技术详情另放一层）─────────
  //
  // 这一组把"报告里给用户看的那一层"从"内部诊断字段"里拆出来。原先
  // `ExportDialog.tsx` 的 `reportItems()` 直接把 `${kind}: ${detail}` 与
  // `${src} (${where}: ${reason})` 拼出来 ⇒ 屏幕上会出现 `body: not-found`
  // 这种只有写代码的人看得懂的串。
  //
  // 拆法：**每一条报告的键由三件事决定，各查各的表**（见
  // `apps/desktop/src/export/report.ts`）——
  // 结果按 `DegradedKind` / `MissingAsset.reason` 查，
  // 影响按种类或 `where` 查，动作按**严重度**查。三张表各自穷尽。
  //
  // ⚠️ `missing` **不是**"出错了"的同义词：只带 woff2 的产物里，每个
  // `@font-face` 都会留下 `where: 'css'` 的 `not-data-uri`（见 `md-export` 的
  // `html.ts` 文件头），那是**预期**的。故严重度里有一档 `skipped`。
  /** 报告条目：严重度徽标 —— 降级（内容没丢，换了形态）。 */
  exportReportSeverityDegraded: 'export.report.severity.degraded',
  /** 报告条目：严重度徽标 —— 跳过（本来就不打算进产物的东西）。 */
  exportReportSeveritySkipped: 'export.report.severity.skipped',
  /** 报告条目：严重度徽标 —— 失败（产物里那一处真的缺了）。 */
  exportReportSeverityFailed: 'export.report.severity.failed',
  /** 报告条目：降级那一档的"动作"那一行。 */
  exportReportActionDegraded: 'export.report.action.degraded',
  /** 报告条目：跳过那一档的"动作"那一行。 */
  exportReportActionSkipped: 'export.report.action.skipped',
  /** 报告条目：失败那一档的"动作"那一行。 */
  exportReportActionFailed: 'export.report.action.failed',
  /** 可展开区域的小标题：技术详情（`kind` / `detail` / `src` 这些字段只在这里出现）。 */
  exportReportTechnical: 'export.report.technical',
  /** 同一档、同一句话的报告合并成一行后，这一行说的是几处。参数 `{ count }`。 */
  exportReportCount: 'export.report.count',
  /** 结果：公式没能排版。 */
  exportReportDegradedMathResult: 'export.report.degraded.math.result',
  /** 影响：公式那一处显示成什么。 */
  exportReportDegradedMathImpact: 'export.report.degraded.math.impact',
  /** 结果：原始 HTML 没有解析。 */
  exportReportDegradedHtmlResult: 'export.report.degraded.html.result',
  /** 影响：原始 HTML 那一处显示成什么。 */
  exportReportDegradedHtmlImpact: 'export.report.degraded.html.impact',
  /** 结果：图表没有绘制。 */
  exportReportDegradedGraphResult: 'export.report.degraded.graph.result',
  /** 影响：图表那一处显示成什么。 */
  exportReportDegradedGraphImpact: 'export.report.degraded.graph.impact',
  /** 结果：图片没能嵌入。 */
  exportReportDegradedImageResult: 'export.report.degraded.image.result',
  /** 影响：图片那一处显示成什么。 */
  exportReportDegradedImageImpact: 'export.report.degraded.image.impact',
  /** 结果：脚注引用找不到定义。 */
  exportReportDegradedFootnoteResult: 'export.report.degraded.footnote.result',
  /** 影响：那个脚注标记显示成什么。 */
  exportReportDegradedFootnoteImpact: 'export.report.degraded.footnote.impact',
  /** 结果：有脚注定义没有任何引用。 */
  exportReportDegradedUnreferencedFootnoteResult: 'export.report.degraded.unreferenced-footnote.result',
  /** 影响：那些没被引用的定义去了哪里。 */
  exportReportDegradedUnreferencedFootnoteImpact: 'export.report.degraded.unreferenced-footnote.impact',
  /** 结果：这一处引用没有可用的读取通道。 */
  exportReportMissingNoResolverResult: 'export.report.missing.no-resolver.result',
  /** 结果：这一处引用的文件没找到。 */
  exportReportMissingNotFoundResult: 'export.report.missing.not-found.result',
  /** 结果：读到的内容不是能直接嵌进去的形式。 */
  exportReportMissingNotDataUriResult: 'export.report.missing.not-data-uri.result',
  /** 结果：`@import` 引的样式表没有被内联。 */
  exportReportMissingImportResult: 'export.report.missing.import.result',
  /** 影响：缺在正文里。 */
  exportReportMissingImpactBody: 'export.report.missing.impact.body',
  /** 影响：缺在样式里。 */
  exportReportMissingImpactCss: 'export.report.missing.impact.css',

  // ── 命令与面板 / 差异 / 查找 / 状态栏 / 空状态 / 存盘 / 图形查看器（T12d2）──
  commandCreate: 'command.create',
  newFileName: 'document.untitled',
  fileExists: 'document.fileExists',
  operationFailed: 'banner.operationFailed',
  errorDetails: 'banner.errorDetails',
  closeDiscard: 'document.closeDiscard',
  closeKeep: 'document.closeKeep',
  closeSave: 'document.closeSave',
  closeCopy: 'document.closeCopy',
  commandOpen: 'command.open',
  commandSave: 'command.save',
  commandNewTab: 'command.newTab',
  commandCloseTab: 'command.closeTab',
  commandFind: 'command.find',
  /**
   * 插入一条行内批注（`Mod+Shift+R`）。
   *
   * ⚠️ 标题写"**插入批注**"而不是"添加注释"：源码里写下去的是一条 HTML 注释，
   * 而"注释"在程序员眼里还有"代码注释"的意思 —— 那个联想在这里恰好是**错的**
   * （批注不许落进代码里，`md-editor` 的守卫表专门挡着）。
   */
  commandInsertAnnotation: 'command.insertAnnotation',
  commandToggleOutline: 'command.toggleOutline',
  commandZoomIn: 'command.zoomIn',
  commandZoomOut: 'command.zoomOut',
  commandResetZoom: 'command.resetZoom',
  commandNextMode: 'command.nextMode',
  commandPrevMode: 'command.prevMode',
  diffSkipLabel: 'diff.skipLabel',
  diffCoarseNote: 'diff.coarseNote',
  diffDirectionNote: 'diff.directionNote',
  diffTitle: 'diff.title',
  diffClose: 'diff.close',
  diffCollapse: 'diff.collapse',
  diffReject: 'diff.reject',
  findNoResults: 'find.noResults',
  findCount: 'find.count',
  findLabel: 'find.label',
  findPlaceholder: 'find.placeholder',
  findPrev: 'find.prev',
  findPrevHint: 'find.prevHint',
  findNext: 'find.next',
  findNextHint: 'find.nextHint',
  findClose: 'find.close',
  findCloseHint: 'find.closeHint',
  findEmptyHint: 'find.emptyHint',
  findLimitNote: 'find.limitNote',
  findResults: 'find.results',
  externalChangedNote: 'external.changedNote',
  externalAcceptLabel: 'external.acceptLabel',
  externalDirtyNote: 'external.dirtyNote',
  externalForceAcceptLabel: 'external.forceAcceptLabel',
  outlineTitle: 'outline.title',
  outlineFilter: 'outline.filter',
  outlineEmpty: 'outline.empty',
  progressLabel: 'progress.label',
  paletteTitle: 'palette.title',
  paletteSearch: 'palette.search',
  paletteSearchPlaceholder: 'palette.searchPlaceholder',
  paletteEmpty: 'palette.empty',
  paletteList: 'palette.list',
  emptyTagline: 'empty.tagline',
  emptyHint: 'empty.hint',
  emptyOpen: 'empty.open',
  emptySample: 'empty.sample',
  emptySampleTitle: 'empty.sampleTitle',
  emptySampleCaption: 'empty.sampleCaption',
  emptyRestoring: 'empty.restoring',
  emptyOpening: 'empty.opening',
  recentEmpty: 'recent.empty',
  recentTitle: 'recent.title',
  startSampleLabel: 'start.sampleLabel',
  startCreate: 'start.create',
  startLocalTitle: 'start.localTitle',
  startLocalNote: 'start.localNote',
  startDemoSceneLabel: 'start.demoSceneLabel',
  startDemoHint: 'start.demoHint',
  trialRecoveryAvailable: 'start.trialRecoveryAvailable',
  trialRecoveryHint: 'start.trialRecoveryHint',
  trialStorageFailed: 'start.trialStorageFailed',
  startDemoPreview: 'start.demoPreview',
  startDemoEditor: 'start.demoEditor',
  startDemoReset: 'start.demoReset',
  startDemoUndo: 'start.demoUndo',
  saveFailed: 'app.saveFailed',
  retrySave: 'app.retrySave',
  retryOpen: 'app.retryOpen',
  quitTrial: 'app.quitTrial',
  discardTrial: 'app.discardTrial',
  trialName: 'app.trialName',
  saveAs: 'app.saveAs',
  editCell: 'app.editCell',
  expandTrial: 'app.expandTrial',
  collapseTrial: 'app.collapseTrial',
  continueNote: 'app.continueNote',
  trialSplit: 'app.trialSplit',
  exportStatic: 'app.exportStatic',
  exportCode: 'app.exportCode',
  exportAssetsHint: 'app.exportAssetsHint',
  exportMathHint: 'app.exportMathHint',
  exportGraphSource: 'app.exportGraphSource',
  exportUnavailable: 'app.exportUnavailable',
  startDemoSave: 'start.demoSave',
  startDemoTable: 'start.demoTable',
  startDemoChart: 'start.demoChart',
  startDemoViews: 'start.demoViews',
  startDemoEditCell: 'start.demoEditCell',
  startDemoChartHint: 'start.demoChartHint',
  startDemoTableHint: 'start.demoTableHint',
  startDemoEmpty: 'start.demoEmpty',
  startSearch: 'start.search',
  startSearchPlaceholder: 'start.searchPlaceholder',
  startSearchEmpty: 'start.searchEmpty',
  startDropHint: 'start.dropHint',
  editorFormatting: 'editor.formatting',
  editorFormatHint: 'editor.formatHint',
  editorBold: 'editor.bold',
  editorItalic: 'editor.italic',
  editorInlineCode: 'editor.inlineCode',
  editorLink: 'editor.link',
  editorHeading1: 'editor.heading1',
  editorHeading2: 'editor.heading2',
  editorHeading3: 'editor.heading3',
  editorBulletList: 'editor.bulletList',
  editorNumberedList: 'editor.numberedList',
  editorQuote: 'editor.quote',
  editorDivider: 'editor.divider',
  editorUndo: 'editor.undo',
  editorRedo: 'editor.redo',
  recentRemove: 'recent.remove',
  recentRemoveTitle: 'recent.removeTitle',
  statusNoDocument: 'status.noDocument',
  statusSavingHint: 'status.savingHint',
  statusDirtyHint: 'status.dirtyHint',
  statusCleanHint: 'status.cleanHint',
  statusSaving: 'status.saving',
  statusDirty: 'status.dirty',
  statusSaved: 'status.saved',
  statusHighlightDegraded: 'status.highlightDegraded',
  statusUnknownReason: 'status.unknownReason',
  statusHighlightRetryHint: 'status.highlightRetryHint',
  statusHighlightRetry: 'status.highlightRetry',
  statusMixedEolHint: 'status.mixedEolHint',
  statusMixedEol: 'status.mixedEol',
  statusEol: 'status.eol',
  statusEncodingGuessed: 'status.encodingGuessed',
  statusEncoding: 'status.encoding',
  statusProgress: 'status.progress',
  tabStripLabel: 'tab.stripLabel',
  tabUnsavedMark: 'tab.unsavedMark',
  tabClose: 'tab.close',
  tabCloseHint: 'tab.closeHint',
  tabNewTab: 'tab.newTab',
  tabNewTabHint: 'tab.newTabHint',
  bannerAutosaveOff: 'banner.autosaveOff',
  bannerEncodingGuessed: 'banner.encodingGuessed',
  bannerLossy: 'banner.lossy',
  bannerLossyHint: 'banner.lossyHint',
  draftVersions: 'recovery.draftVersions',
  draftCompare: 'recovery.draftCompare',
  draftSource: 'recovery.draftSource',
  draftOlder: 'recovery.draftOlder',
  draftNew: 'recovery.draftNew',
  draftBefore: 'recovery.draftBefore',
  draftAfter: 'recovery.draftAfter',
  draftQuota: 'recovery.draftQuota',
  draftUncertain: 'recovery.draftUncertain',
  sampleViewTools: 'recovery.sampleViewTools',
  rowAfter: 'table.rowAfter',
  columnAfter: 'table.columnAfter',
  removeRow: 'table.removeRow',
  removeColumn: 'table.removeColumn',
  tableOptions: 'table.tableOptions',
  tableBlocked: 'table.tableBlocked',
  sampleViewHint: 'recovery.sampleViewHint',
  sampleViewFilter: 'recovery.sampleViewFilter',
  sampleViewReset: 'recovery.sampleViewReset',
  copyOpened: 'recovery.copyOpened',
  draftAvailable: 'draft.available',
  draftHint: 'draft.hint',
  draftDiskChanged: 'draft.diskChanged',
  draftRestore: 'draft.restore',
  draftDiscard: 'draft.discard',
  draftUnavailable: 'draft.unavailable',
  bannerSaveAsUtf8: 'banner.saveAsUtf8',
  bannerChangedOnDisk: 'banner.changedOnDisk',
  bannerViewDiff: 'banner.viewDiff',
  bannerReject: 'banner.reject',
  bannerClose: 'banner.close',
  saveVolume: 'save.volume',
  saveDisplaced: 'save.displaced',
  saveChangedOnDisk: 'save.changedOnDisk',
  saveReadFailed: 'save.readFailed',
  saveWriteFailed: 'save.writeFailed',
  saveCopySource: 'save.copySource',
  saveShortWrite: 'save.shortWrite',
  saveLossyPrefix: 'save.lossyPrefix',
  saveUnknownEncoding: 'save.unknownEncoding',
  saveLossySuffix: 'save.lossySuffix',
  saveNotRoundTrippable: 'save.notRoundTrippable',
  noticeTabLimit: 'notice.tabLimit',
  noticeUnsavedOpen: 'notice.unsavedOpen',
  noticeTooManyTabs: 'notice.tooManyTabs',
  noticeUnsavedClose: 'notice.unsavedClose',
  appCloseTitle: 'app.close.title',
  appCloseDescription: 'app.close.description',
  appCloseSaveAndExit: 'app.close.saveAndExit',
  appCloseKeepDraftsAndExit: 'app.close.keepDraftsAndExit',
  appCloseContinue: 'app.close.continue',
  appCloseFailure: 'app.close.failure',
  noticeSavedAsUtf8: 'notice.savedAsUtf8',
  viewerOpen: 'viewer.open',
  viewerContent: 'viewer.content',
  viewerClose: 'viewer.close',
  viewerFit: 'viewer.fit',
  viewerActual: 'viewer.actual',
  viewerZoomIn: 'viewer.zoomIn',
  viewerZoomOut: 'viewer.zoomOut',
  viewerFullscreen: 'viewer.fullscreen',
  viewerExportFailed: 'viewer.exportFailed',
  viewerExportPng: 'viewer.exportPng',
  viewerExportSvg: 'viewer.exportSvg',
  viewerCopySource: 'viewer.copySource',
  revealNoCellLabel: 'reveal.noCell.label',
  revealNoCellDetail: 'reveal.noCell.detail',

  // ── 行内批注（`Mod+Shift+R`）──────────────────────────────────────────
  //
  // 这一组是**失败时说的话**：批注插进去了就什么都不用说（用户立刻会看到
  // 那两个定界符，而且占位内容已经被选中，一打字就替换掉了）。
  //
  // 分工与 `reveal.*` 那两条**完全一样**：`label` 是状态栏上那一小段（宽度是
  // 硬约束），`detail` 是 `title` 里的完整解释。⚠️ 没有 `out-of-range` 的文案 ——
  // 那条构造上到不了（见 `editor/annotation-placement.ts` 的 `AnnotationMiss` 表）。
  /** 批注失败：当前是阅读态。 */
  annotationReadModeLabel: 'annotation.readMode.label',
  annotationReadModeDetail: 'annotation.readMode.detail',
  /** 批注失败：没有选中任何文字（**最常见的一种**）。 */
  annotationEmptyLabel: 'annotation.empty.label',
  annotationEmptyDetail: 'annotation.empty.detail',
  /** 批注失败：选中的是空白。 */
  annotationBlankLabel: 'annotation.blank.label',
  annotationBlankDetail: 'annotation.blank.detail',
  /** 批注失败：选区跨行。 */
  annotationMultilineLabel: 'annotation.multiline.label',
  annotationMultilineDetail: 'annotation.multiline.detail',
  /** 批注失败：这一行上找不到不改渲染的落点（围栏里 / 整行表格分隔行）。 */
  annotationNoSpotLabel: 'annotation.noSpot.label',
  annotationNoSpotDetail: 'annotation.noSpot.detail',
  /**
   * 批注的**占位内容** —— `Mod+Shift+R` 插进去之后被选中、用户一打字就替换掉
   * 的那几个字。
   *
   * ⚠️ 它会被写进**用户的文档**（不是界面上的字），所以它必须：① 非空白
   * （`buildAnnotation` 会拒）② 不含 `-->`（会把注释当场拆掉）。两条都有用例。
   * 本地化它是刻意的：一份英文文档里留一个中文词，比留一个英文词更像出错。
   */
  annotationPlaceholder: 'annotation.placeholder',

  // 环境探测（T12e）：中文字体缺失的横幅 + 轮询降级的可见状态。
  //
  // 这一组与上面任何一组都不同：它们的**触发条件**来自 Rust 侧的环境探测
  // （`crates` 那一侧的 `fonts.rs` / `sync.rs`），而不是文档内容或用户操作。
  // 但归宿不变 —— 用户可见文案一律在这里登记，外壳里一个中文字面量都不留。
  /** 缺中文字体横幅的标题 */
  bannerFontMissing: 'banner.fontMissing',
  /** 缺中文字体横幅的正文 */
  bannerFontMissingBody: 'banner.fontMissing.body',
  /** 安装命令那一段的小标题（`{count}` 条发行版命令） */
  bannerFontInstallHint: 'banner.fontMissing.installHint',
  /** 状态栏：这个目录是轮询模式（`{count}` 条） */
  statusPolling: 'status.polling',
  /** 状态栏轮询项的 `title`（`{paths}` 是被轮询的路径清单） */
  statusPollingHint: 'status.polling.hint',
  /** 状态栏轮询项的 `title` 追加句：内置识别已被环境变量关掉 */
  statusPollingBuiltinOff: 'status.polling.builtinOff',
  /** 设置项：中文字体状态那一行的标签 */
  settingsFontStatus: 'settings.fontStatus',
  /** 设置项：中文字体状态 —— 有 */
  settingsFontAvailable: 'settings.font.available',
  /** 设置项：中文字体状态 —— 没有 */
  settingsFontMissing: 'settings.font.missing',
  /** 设置项：中文字体状态 —— 说不清（`{reason}` 是原因码） */
  settingsFontUnknown: 'settings.font.unknown',
  /** 设置项：中文字体状态 —— 本平台不做这项检测 */
  settingsFontUnsupported: 'settings.font.unsupported',
  /** 设置项：自定义网盘同步目录的标签 */
  settingsSyncDirs: 'settings.syncDirs',
  /** 设置项：自定义网盘同步目录的说明 */
  settingsSyncDirsHint: 'settings.syncDirs.hint',
  /** 设置项：自定义网盘同步目录输入框的占位符 */
  settingsSyncDirsPlaceholder: 'settings.syncDirs.placeholder',
  /** 设置项：应用内更新区域标题 */
  settingsUpdates: 'settings.updates',
  /** 设置项：检查更新按钮 */
  settingsCheckUpdates: 'settings.updates.check',
  /** 设置项：正在检查更新 */
  settingsCheckingUpdates: 'settings.updates.checking',
  /** 设置项：当前已经是最新版本 */
  settingsNoUpdates: 'settings.updates.none',
  /** 设置项：发现新版本（`{version}` 是清单声明的版本） */
  settingsUpdateAvailable: 'settings.updates.available',
  /** 设置项：安装已发现的更新 */
  settingsInstallUpdate: 'settings.updates.install',
  /** 设置项：正在安装验签通过的更新 */
  settingsInstallingUpdate: 'settings.updates.installing',
  /** 设置项：更新已安装，等待重启 */
  settingsUpdateInstalled: 'settings.updates.installed',
  /** 设置项：安装后重启应用 */
  settingsRestartAfterUpdate: 'settings.updates.restart',
  settingsUpdateUnsaved: 'settings.updates.unsaved',
  /** 设置项：更新检查或安装失败（`{reason}` 是错误摘要） */
  settingsUpdateError: 'settings.updates.error',
  /** 设置项：浏览器预览没有桌面 updater 能力 */
  settingsUpdaterUnavailable: 'settings.updates.unavailable',
  updateAuto: 'settings.updates.auto',
  updateSchedule: 'settings.updates.schedule',
  updateLast: 'settings.updates.last',
  updateStorage: 'settings.updates.storage',
  updatePublished: 'settings.updates.published',
  updateUndated: 'settings.updates.undated',
  updateNotes: 'settings.updates.notes',
  updateNotesLabel: 'settings.updates.notesLabel',
  updateReview: 'settings.updates.review',
  updateDismiss: 'settings.updates.dismiss',
  updateHint: 'settings.updates.hint',
  updateDownloading: 'settings.updates.downloading',
  updateProgress: 'settings.updates.progress',
  updateReady: 'settings.updates.ready',
  updateConfirm: 'settings.updates.confirm',
  updateCancel: 'settings.updates.cancel',
  updateCancelled: 'settings.updates.cancelled',
  updateWindows: 'settings.updates.windows',
  updateRestartLater: 'settings.updates.restartLater',
  updateRestarting: 'settings.updates.restarting',
  updateOffline: 'settings.updates.offline',
  updateNetwork: 'settings.updates.network',
  updateTimeout: 'settings.updates.timeout',
  updateProxy: 'settings.updates.proxy',
  updateManifest: 'settings.updates.manifest',
  updateSignature: 'settings.updates.signature',
  updateVersion: 'settings.updates.version',
  updateDowngrade: 'settings.updates.downgrade',
  updateUnsupported: 'settings.updates.unsupported',
  updateArchitecture: 'settings.updates.architecture',
  updateMissing: 'settings.updates.missing',
  updateInstallError: 'settings.updates.installError',
  updateRestartError: 'settings.updates.restartError',
  updateNotesError: 'settings.updates.notesError',
  updateVersionLabel: 'settings.updates.versionLabel',

} as const;

/** 本模块登记的键的取值类型。 */
export type MessageKey = (typeof MESSAGE_KEYS)[keyof typeof MESSAGE_KEYS];

/** 造一条文案。参数可选 —— 大部分键不带参数。 */
export function message(
  key: MessageKey,
  params: Readonly<Record<string, string>> = {},
): Message {
  return { key, params };
}
