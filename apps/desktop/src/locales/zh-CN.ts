/**
 * `zh-CN` 语言表 —— **应用层的中文文案真源**（T12d 起的口径）。
 *
 * ## 为什么语言表在外壳，不在渲染核心
 *
 * 渲染核心只产出 `{ key, params }`（见 `md-render` 的 `i18n.ts`）：带一张语言表会把
 * "当前语言"这份全局状态拖进那个包，于是同一棵渲染树在不同语言下产出不同的结果，
 * `spec` 门禁与往返校验的口径当场说不清。所以**键在渲染核心、字在这里**。
 *
 * ## 三份文件的分工（T12d2 起）
 *
 * * `message.ts` —— 与语言无关的零件：占位符语法、替换、"按表查词"；
 * * 本文件与 `en-US.ts` —— 两张表。**键集合必须完全一样**，三道在守：类型
 *   （`Record<MessageKey | GraphNoteKey, string>`）· `locales.test.ts` ·
 *   `tools/check-locale-keys.mjs`（两表对拍，缺与多都红）；
 * * `i18n.ts` —— "当前是哪门语言"、检测、查表器 `t`；`useT.ts` 是它给 React 组件的那一层。
 *
 * ## 三条口径
 *
 * 1. **类型就是穷尽性**：表声明成 `Record<MessageKey | GraphNoteKey, string>` ——
 *    少一个键**编译错**。这一条比运行时门禁更早、也更硬（`pnpm check` 就会红）。
 * 2. **查不到键就交回键本身**（不是空串、也不抛错）：屏幕上出现 `code.fold.more`
 *    这样的串，一眼看得出漏翻、还能直接 grep；空串在界面上是"这里本来就没字"，
 *    抛错会把一次漏翻升级成一次崩溃。实现见 `message.ts`。
 * 3. **占位符查不到参数时原样留着**（`{count}` 就显示成 `{count}`），同上。
 *
 * ## 与渲染核心那两张登记表的关系
 *
 * 渲染核心有两张键登记表：`MESSAGE_KEYS`（T12d 新增；**T12d2 起把外壳的键也收进去**，
 * 于是"界面上有几处字"仍旧是一张可以穷举的表）与 `GRAPH_NOTE_KEYS`（图块降级小字，
 * 按失败原因穷举，T8 就有）。**两张都在这张表里** —— 图块那六个键原先写在
 * `reading/graph.ts` 的 `NOTE_TEXT` 里，T12d 搬到这里，于是"界面上的中文"
 * 只有这一处可查（此前散在两处，加英文表时必然漏掉一处）。
 *
 * ⚠️ 改这里的**值**就是改用户看到的字，所以每一条都有判据钉着它（`locales.test.ts`）。
 */

import {
  GRAPH_NOTE_KEYS,
  MESSAGE_KEYS,
  type GraphNoteKey,
  type Message,
  type MessageKey,
} from '@markdownbuddy/md-render';

import { formatMessage, translateWith } from './message.ts';

/**
 * 再导出一次 `formatMessage`。
 *
 * T12d 时它长在本文件里，用例与调用方都从这儿取。留着这条出口，是为了不让
 * "搬了个文件"变成"改一圈调用方"；但**实现只有 `message.ts` 那一份**
 * （工作约定：只能一份真源）。
 */
export { formatMessage };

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
  [MESSAGE_KEYS.tableChart]: '生成图表',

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
  [MESSAGE_KEYS.prefsLanguage]: '语言',
  [MESSAGE_KEYS.prefsThemeSystem]: '跟随系统',
  [MESSAGE_KEYS.prefsThemeLight]: '浅色',
  [MESSAGE_KEYS.prefsThemeDark]: '深色',
  [MESSAGE_KEYS.prefsLayoutTechnical]: '技术文档',
  [MESSAGE_KEYS.prefsLayoutPaper]: '信纸',
  [MESSAGE_KEYS.prefsModeRead]: '阅读',
  [MESSAGE_KEYS.prefsModeEdit]: '编辑',
  [MESSAGE_KEYS.prefsModeSource]: '源码',
  [MESSAGE_KEYS.settingsTitle]: '阅读设置',
  [MESSAGE_KEYS.settingsClose]: '关闭设置',
  [MESSAGE_KEYS.settingsTheme]: '主题',
  [MESSAGE_KEYS.settingsLayout]: '版式',
  [MESSAGE_KEYS.settingsFontScale]: '正文字号',
  [MESSAGE_KEYS.settingsReset]: '复位',
  [MESSAGE_KEYS.settingsRecheckFont]: '重新检测',
  [MESSAGE_KEYS.modeSwitchGroup]: '阅读模式',
  [MESSAGE_KEYS.modeTitleWithHint]: '{label}（{hint}）',
  [MESSAGE_KEYS.toolbarOutlineJump]: '跳转到标题',
  [MESSAGE_KEYS.toolbarSave]: '保存',
  [MESSAGE_KEYS.toolbarExportShort]: '导出',
  [MESSAGE_KEYS.toolbarOpen]: '打开',
  [MESSAGE_KEYS.toolbarOpenInNewTab]: '在新标签中打开文件',
  [MESSAGE_KEYS.toolbarOpenInNewTabHint]: '在新标签中打开文件（{hint}）',
  [MESSAGE_KEYS.toolbarTabLimit]: '最多同时打开 {count} 个标签 —— 先关掉几个再开',
  [MESSAGE_KEYS.toolbarPalette]: '命令面板',
  [MESSAGE_KEYS.toolbarPaletteHint]: '命令面板（{hint}）',
  [MESSAGE_KEYS.toolbarOutlineHide]: '隐藏大纲',
  [MESSAGE_KEYS.toolbarOutlineShow]: '显示大纲',
  [MESSAGE_KEYS.toolbarOutlineUnavailable]: '切换到阅读模式即可使用大纲。',
  [MESSAGE_KEYS.toolbarFontSize]: '正文字号',
  [MESSAGE_KEYS.toolbarFontSmaller]: '减小字号',
  [MESSAGE_KEYS.toolbarFontReset]: '点击复位为 100%',
  [MESSAGE_KEYS.toolbarFontLarger]: '增大字号',
  [MESSAGE_KEYS.toolbarSettings]: '阅读设置',
  [MESSAGE_KEYS.toolbarExport]: '导出文档',
  [MESSAGE_KEYS.exportTitle]: '导出文档',
  [MESSAGE_KEYS.exportUnsaved]: '导出会包含未保存的修改。原文仍需单独保存。',
  [MESSAGE_KEYS.exportFormat]: '格式',
  [MESSAGE_KEYS.exportHtml]: 'HTML',
  [MESSAGE_KEYS.exportHtmlHint]: '将排版和本地图片打包进一个网页文件，方便离线阅读或分享。',
  [MESSAGE_KEYS.exportTypst]: 'Typst 源码',
  [MESSAGE_KEYS.exportTypstHint]: '生成可继续排版的 .typ 源文件。存入 Markdown 所在目录即可引用原有本地图片。',
  [MESSAGE_KEYS.exportPdf]: 'PDF',
  [MESSAGE_KEYS.exportPdfUnavailable]: 'PDF 编译后端尚未接入；当前可导出 Typst 源码',
  [MESSAGE_KEYS.exportPdfHint]: '首次使用会下载并校验 Typst。下载失败时将打开系统打印窗口。',
  [MESSAGE_KEYS.exportLayout]: '版式',
  [MESSAGE_KEYS.exportLayoutTechnical]: '技术文档',
  [MESSAGE_KEYS.exportLayoutReport]: '研报',
  [MESSAGE_KEYS.exportLayoutPaper]: '论文',
  [MESSAGE_KEYS.exportLayoutLetter]: '信纸',
  [MESSAGE_KEYS.exportTier]: '排版方式',
  [MESSAGE_KEYS.exportTierGood]: '仅正文',
  [MESSAGE_KEYS.exportTierFine]: '封面、目录与正文',
  [MESSAGE_KEYS.exportTierFast]: '系统打印',
  [MESSAGE_KEYS.exportPrintHint]: '可在系统打印窗口预览文档，并选择存储为 PDF。',
  [MESSAGE_KEYS.exportPrintStart]: '打开打印窗口',
  [MESSAGE_KEYS.exportPrintRequested]: '文档已交给系统打印窗口',
  [MESSAGE_KEYS.exportPrintFallback]: 'Typst 下载失败，已切换到系统打印。请在打印窗口选择 PDF 的保存位置。',
  [MESSAGE_KEYS.exportStart]: '选择位置并导出',
  [MESSAGE_KEYS.exportCancel]: '取消导出',
  [MESSAGE_KEYS.exportClose]: '关闭导出面板',
  [MESSAGE_KEYS.exportPhasePrepare]: '准备内容',
  [MESSAGE_KEYS.exportPhaseRender]: '渲染正文',
  [MESSAGE_KEYS.exportPhaseAssets]: '处理资源',
  [MESSAGE_KEYS.exportPhaseWrite]: '写入文件',
  [MESSAGE_KEYS.exportFailed]: '导出失败',
  [MESSAGE_KEYS.exportCancelled]: '导出已取消',
  [MESSAGE_KEYS.exportCancelling]: '正在取消导出……',
  [MESSAGE_KEYS.exportComplete]: '导出完成',
  [MESSAGE_KEYS.exportOpenFile]: '打开文件',
  [MESSAGE_KEYS.exportRevealFile]: '定位文件',
  [MESSAGE_KEYS.exportAgain]: '再次导出',
  [MESSAGE_KEYS.exportDegraded]: '降级与兼容说明',
  [MESSAGE_KEYS.exportMissingAssets]: '未能内联的资源',
  [MESSAGE_KEYS.exportBytes]: '{bytes} 字节',
  // ── 导出报告（P1-06）─────────────────────────────────────────────────────
  // 口径：**结果**说发生了什么、**影响**说用户会看到什么、**动作**说能做什么。
  // 三行里都不许出现 `kind` / `detail` / `src` / `where` / `reason` 这些内部字段
  // —— 它们只在"技术详情"那一层出现（`report.ts` 的 technical）。
  [MESSAGE_KEYS.exportReportSeverityDegraded]: '降级',
  [MESSAGE_KEYS.exportReportSeveritySkipped]: '跳过',
  [MESSAGE_KEYS.exportReportSeverityFailed]: '失败',
  [MESSAGE_KEYS.exportReportActionDegraded]: '内容没丢，只是换了形态；确认可以接受就可以直接使用导出的文件。',
  [MESSAGE_KEYS.exportReportActionSkipped]: '这些本来就不打算进产物（比如只打包一种字体格式），不需要处理。',
  [MESSAGE_KEYS.exportReportActionFailed]: '产物里对应的地方会是空的；修好之后再导出一次。',
  [MESSAGE_KEYS.exportReportTechnical]: '技术详情',
  [MESSAGE_KEYS.exportReportCount]: '共 {count} 处',
  [MESSAGE_KEYS.exportReportDegradedMathResult]: '有公式没能排版',
  [MESSAGE_KEYS.exportReportDegradedMathImpact]: '那一处显示为公式原文，不会被静默删掉。',
  [MESSAGE_KEYS.exportReportDegradedHtmlResult]: '有原始 HTML 没有解析',
  [MESSAGE_KEYS.exportReportDegradedHtmlImpact]: '那一处按源码文本显示。',
  [MESSAGE_KEYS.exportReportDegradedGraphResult]: '有图表没有绘制',
  [MESSAGE_KEYS.exportReportDegradedGraphImpact]: '那一处保留了 Markdown 源码，不会变成空白。',
  [MESSAGE_KEYS.exportReportDegradedImageResult]: '有图片没能嵌进去',
  [MESSAGE_KEYS.exportReportDegradedImageImpact]: '那一处显示为占位说明。',
  [MESSAGE_KEYS.exportReportDegradedFootnoteResult]: '有脚注引用找不到对应的定义',
  [MESSAGE_KEYS.exportReportDegradedFootnoteImpact]: '那个脚注标记退化成上标编号，点不开。',
  [MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteResult]: '有脚注定义没有任何引用',
  [MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteImpact]: '定义被追加到文末，正文里的脚注编号不受影响。',
  [MESSAGE_KEYS.exportReportMissingNoResolverResult]: '有引用的资源没有可用的读取通道',
  [MESSAGE_KEYS.exportReportMissingNotFoundResult]: '有引用的文件没找到',
  [MESSAGE_KEYS.exportReportMissingNotDataUriResult]: '有资源读到的内容不是能直接嵌进去的形式',
  [MESSAGE_KEYS.exportReportMissingImportResult]: '有 @import 引入的样式表没有内联',
  [MESSAGE_KEYS.exportReportMissingImpactBody]: '打开导出的文件时，正文里那一处会缺内容。',
  [MESSAGE_KEYS.exportReportMissingImpactCss]: '样式里那一处引用被删掉了，版式可能因此少一点效果。',
  [MESSAGE_KEYS.commandCreate]: '新建 Markdown 文件…',
  [MESSAGE_KEYS.newFileName]: '未命名.md',
  [MESSAGE_KEYS.fileExists]: '已有同名文件，请换一个文件名。',
  [MESSAGE_KEYS.operationFailed]: '操作未完成',
  [MESSAGE_KEYS.errorDetails]: '技术详情',
  [MESSAGE_KEYS.closeDiscard]: '放弃修改',
  [MESSAGE_KEYS.closeKeep]: '继续编辑',
  [MESSAGE_KEYS.closeSave]: '保存并关闭',
  [MESSAGE_KEYS.closeCopy]: '另存为 UTF-8 并关闭',
  [MESSAGE_KEYS.commandOpen]: '打开文件…',
  [MESSAGE_KEYS.commandSave]: '保存到磁盘',
  [MESSAGE_KEYS.commandNewTab]: '在新标签中打开文件…',
  [MESSAGE_KEYS.commandCloseTab]: '关闭当前标签页',
  [MESSAGE_KEYS.commandFind]: '在文档内查找…',
  [MESSAGE_KEYS.commandInsertAnnotation]: '插入行内批注',
  [MESSAGE_KEYS.commandToggleOutline]: '切换大纲侧栏',
  [MESSAGE_KEYS.commandZoomIn]: '增大正文字号',
  [MESSAGE_KEYS.commandZoomOut]: '减小正文字号',
  [MESSAGE_KEYS.commandResetZoom]: '字号复位为 100%',
  [MESSAGE_KEYS.commandNextMode]: '切到下一档（阅读 → 编辑 → 源码）',
  [MESSAGE_KEYS.commandPrevMode]: '切到上一档（阅读 → 源码 → 编辑）',
  [MESSAGE_KEYS.diffSkipLabel]: '⋯ 略过 {count} 行',
  [MESSAGE_KEYS.diffCoarseNote]: '改动太大，这里只显示整体替换（不是逐行对照）。',
  [MESSAGE_KEYS.diffDirectionNote]: '− 是你手上这份，+ 是磁盘上那份。',
  [MESSAGE_KEYS.diffTitle]: '磁盘上的改动',
  [MESSAGE_KEYS.diffClose]: '关闭差异',
  [MESSAGE_KEYS.diffCollapse]: '收起',
  [MESSAGE_KEYS.diffReject]: '拒绝这次变更',
  [MESSAGE_KEYS.findNoResults]: '没有找到',
  [MESSAGE_KEYS.findCount]: '第 {index} / 共 {total} 处',
  [MESSAGE_KEYS.findLabel]: '在文档内查找',
  [MESSAGE_KEYS.findPlaceholder]: '在文档内查找…',
  [MESSAGE_KEYS.findPrev]: '上一处',
  [MESSAGE_KEYS.findPrevHint]: '上一处（Shift+Enter）',
  [MESSAGE_KEYS.findNext]: '下一处',
  [MESSAGE_KEYS.findNextHint]: '下一处（Enter）',
  [MESSAGE_KEYS.findClose]: '关闭查找',
  [MESSAGE_KEYS.findCloseHint]: '关闭查找（Esc）',
  [MESSAGE_KEYS.findEmptyHint]: '输入以查找',
  [MESSAGE_KEYS.findLimitNote]: '只列出前 {limit} 处',
  [MESSAGE_KEYS.findResults]: '查找结果',
  [MESSAGE_KEYS.externalChangedNote]: '磁盘上的版本和你手上这份不一样。接受会用磁盘上的内容替换当前正文。',
  [MESSAGE_KEYS.externalAcceptLabel]: '接受磁盘上的版本',
  [MESSAGE_KEYS.externalDirtyNote]: '接受磁盘版本会丢弃未保存的改动。可先另存为 UTF-8 副本，再查看差异。',
  [MESSAGE_KEYS.externalForceAcceptLabel]: '丢弃本地改动，接受磁盘版本',
  [MESSAGE_KEYS.outlineTitle]: '大纲',
  [MESSAGE_KEYS.outlineFilter]: '筛选标题',
  [MESSAGE_KEYS.outlineEmpty]: '这篇文档没有标题。',
  [MESSAGE_KEYS.progressLabel]: '阅读进度',
  [MESSAGE_KEYS.paletteTitle]: '命令面板',
  [MESSAGE_KEYS.paletteSearch]: '搜索命令',
  [MESSAGE_KEYS.paletteSearchPlaceholder]: '搜索命令…',
  [MESSAGE_KEYS.paletteEmpty]: '没有匹配的命令',
  [MESSAGE_KEYS.paletteList]: '命令',
  [MESSAGE_KEYS.emptyTagline]: '文稿工作台',
  [MESSAGE_KEYS.emptyHint]: '拖入一份或多份 Markdown 文件，在不同标签中打开。',
  [MESSAGE_KEYS.emptyOpen]: '打开文件',
  [MESSAGE_KEYS.emptySample]: '查看样例',
  [MESSAGE_KEYS.emptySampleTitle]: '晨间观鸟手记',
  [MESSAGE_KEYS.emptySampleCaption]: '每站十分钟内的目击次数',
  [MESSAGE_KEYS.emptyRestoring]: '正在恢复工作区…',
  [MESSAGE_KEYS.emptyOpening]: '正在打开文稿…',
  [MESSAGE_KEYS.recentEmpty]: '暂无最近打开的文稿',
  [MESSAGE_KEYS.recentTitle]: '最近打开',
  [MESSAGE_KEYS.recentRemove]: '从最近打开中移除 {name}',
  [MESSAGE_KEYS.recentRemoveTitle]: '从最近打开中移除',
  [MESSAGE_KEYS.statusNoDocument]: '没有打开的文档',
  [MESSAGE_KEYS.statusSavingHint]: '正在把正文写回磁盘。',
  [MESSAGE_KEYS.statusDirtyHint]: '修改仅在编辑器中。选择「保存」写回原文件。',
  [MESSAGE_KEYS.statusCleanHint]: '磁盘上的内容与这里看到的一致。',
  [MESSAGE_KEYS.statusSaving]: '保存中…',
  [MESSAGE_KEYS.statusDirty]: '未保存',
  [MESSAGE_KEYS.statusSaved]: '已保存',
  [MESSAGE_KEYS.statusHighlightDegraded]: '代码高亮暂时走主线程（原因：{reason}）。',
  [MESSAGE_KEYS.statusUnknownReason]: '未知',
  [MESSAGE_KEYS.statusHighlightRetryHint]: '内容完全正常，只是大段代码会稍慢。点一下可以再试一次 Worker。',
  [MESSAGE_KEYS.statusHighlightRetry]: '已降级为主线程高亮 · 重试',
  [MESSAGE_KEYS.statusMixedEolHint]: '文件里混用了多种行尾。保存时会逐行原样写回，不会被统一。',
  [MESSAGE_KEYS.statusMixedEol]: '混合行尾',
  [MESSAGE_KEYS.statusEol]: '行尾符',
  [MESSAGE_KEYS.statusEncodingGuessed]: '检测到 {encoding} 编码。请将修改另存为 UTF-8 副本。',
  [MESSAGE_KEYS.statusEncoding]: '文件编码',
  [MESSAGE_KEYS.statusProgress]: '阅读进度',
  [MESSAGE_KEYS.tabStripLabel]: '打开的文件',
  [MESSAGE_KEYS.tabUnsavedMark]: '（有未保存的改动）',
  [MESSAGE_KEYS.tabClose]: '关闭 {name}',
  [MESSAGE_KEYS.tabCloseHint]: '关闭 {name}（{hint}）',
  [MESSAGE_KEYS.tabNewTab]: '在新标签中打开文件',
  [MESSAGE_KEYS.tabNewTabHint]: '在新标签中打开文件（{hint}）',
  [MESSAGE_KEYS.bannerAutosaveOff]: '请将修改另存为 UTF-8',
  [MESSAGE_KEYS.bannerEncodingGuessed]: '文件可能使用 {encoding} 编码。请先确认文字显示正确，原文件会保留。',
  [MESSAGE_KEYS.bannerLossy]: '这个文件无法被无损还原，直接写回会永久丢掉原始字节。',
  [MESSAGE_KEYS.bannerLossyHint]: '选择新的文件名可保留原文件。',
  [MESSAGE_KEYS.draftAvailable]: '发现未保存的草稿',
  [MESSAGE_KEYS.draftHint]: '可恢复到编辑器中，选择保存后才会写回文件。',
  [MESSAGE_KEYS.draftDiskChanged]: '磁盘文件已变更。恢复草稿后，保存会替换当前文件内容。',
  [MESSAGE_KEYS.draftRestore]: '恢复草稿',
  [MESSAGE_KEYS.draftDiscard]: '丢弃草稿',
  [MESSAGE_KEYS.draftUnavailable]: '无法保存或读取本机恢复草稿。请手动保存编辑。',
  [MESSAGE_KEYS.bannerSaveAsUtf8]: '另存为 UTF-8',
  [MESSAGE_KEYS.bannerChangedOnDisk]: '「{name}」在磁盘上被改过了',
  [MESSAGE_KEYS.bannerViewDiff]: '查看差异',
  [MESSAGE_KEYS.bannerReject]: '拒绝这次变更',
  [MESSAGE_KEYS.bannerClose]: '关闭',
  [MESSAGE_KEYS.saveChangedOnDisk]: '磁盘文件已变化，保存已暂停。请查看差异，或先另存副本。若内容一致，可重试保存。',
  [MESSAGE_KEYS.saveReadFailed]: '无法读取文件，请确认它仍在原位置且可以访问。',
  [MESSAGE_KEYS.saveCopySource]: '请选择其他文件名或保存位置。UTF-8 副本不能覆盖原文件。',
  [MESSAGE_KEYS.saveWriteFailed]: '无法写入文件。磁盘已满或文件正被其他程序占用。',
  [MESSAGE_KEYS.saveShortWrite]: '写进去的字节与预期不一致，已中止这次保存。文件可能停在中间状态，请打开它确认一下。',
  [MESSAGE_KEYS.saveLossyPrefix]: '检测到 {encoding} 编码。为保留原文件，',
  [MESSAGE_KEYS.saveUnknownEncoding]: '未知编码',
  [MESSAGE_KEYS.saveLossySuffix]: '请将当前修改另存为 UTF-8 文件。',
  [MESSAGE_KEYS.saveNotRoundTrippable]: '直接保存会丢失原始字节。请将当前修改另存为 UTF-8 文件。',
  [MESSAGE_KEYS.noticeTabLimit]: '标签已达上限（{count} 个）—— 已在当前标签里打开',
  [MESSAGE_KEYS.noticeUnsavedOpen]: '「{name}」还有未保存的改动 —— 先保存，再打开别的文件',
  [MESSAGE_KEYS.noticeTooManyTabs]: '已打开 {count} 个标签。请先关闭部分标签再打开其他文件。',
  [MESSAGE_KEYS.noticeUnsavedClose]: '关闭前要保存「{name}」的修改吗？',
  [MESSAGE_KEYS.appCloseTitle]: '退出 MarkdownBuddy？',
  [MESSAGE_KEYS.appCloseDescription]: '以下文稿仍有修改。保留草稿会将修改留在本机，原文件保持不变。',
  [MESSAGE_KEYS.appCloseSaveAndExit]: '保存并退出',
  [MESSAGE_KEYS.appCloseKeepDraftsAndExit]: '保留草稿并退出',
  [MESSAGE_KEYS.appCloseContinue]: '继续使用',
  [MESSAGE_KEYS.appCloseFailure]: '有文档未能保存或安全保留为草稿。窗口仍保持打开，你可以检查后重试。',
  [MESSAGE_KEYS.noticeSavedAsUtf8]: '已另存为 UTF-8：{path}（原始文件未改动）',
  [MESSAGE_KEYS.viewerOpen]: '放大查看',
  [MESSAGE_KEYS.viewerContent]: '图形',
  [MESSAGE_KEYS.viewerClose]: '关闭',
  [MESSAGE_KEYS.viewerFit]: '适应窗口',
  [MESSAGE_KEYS.viewerActual]: '原始大小',
  [MESSAGE_KEYS.viewerZoomIn]: '放大',
  [MESSAGE_KEYS.viewerZoomOut]: '缩小',
  [MESSAGE_KEYS.viewerFullscreen]: '全屏',
  [MESSAGE_KEYS.viewerExportFailed]: '图表未能保存。请检查保存位置后重试。',
  [MESSAGE_KEYS.viewerExportPng]: '导出 PNG 2x',
  [MESSAGE_KEYS.viewerExportSvg]: '导出 SVG',
  [MESSAGE_KEYS.viewerCopySource]: '复制源码',
  [MESSAGE_KEYS.revealNoCellLabel]: '这一格在源码里没有位置',
  [MESSAGE_KEYS.revealNoCellDetail]: '阅读时会把比表头窄的行补齐到表头列数，补出来的格在源码里没有对应位置 —— 你点的正是这样一格，所以光标落不过去。这不是故障：在这一行的源码里补上竖线，它就能编辑了。',
  // 行内批注（失败时说的话 —— 插进去了就什么都不用说）
  [MESSAGE_KEYS.annotationReadModeLabel]: '批注要在编辑态插入',
  [MESSAGE_KEYS.annotationReadModeDetail]:
    '阅读态里你选中的是排版之后的文字，而批注写进源码的是一条 HTML 注释 —— 两者之间没有一一对应的位置（源码里的标记、被剥掉的批注都会让同一段文字落在不同地方）。切到编辑态，选中要批注的文字再按一次。',
  [MESSAGE_KEYS.annotationEmptyLabel]: '先选中要批注的文字',
  [MESSAGE_KEYS.annotationEmptyDetail]:
    '批注挂在选中的那一段文字上，所以要先把它选出来。只把光标放在某处是不够的 —— 那样批注没有锚点，下次编辑别处时会挂到不相干的文字上。',
  [MESSAGE_KEYS.annotationBlankLabel]: '选中的是空白',
  [MESSAGE_KEYS.annotationBlankDetail]:
    '批注要挂在有内容的文字上。这一段选区里只有空白（空格、制表符或换行），挂上去之后批注不跟着任何文字。',
  [MESSAGE_KEYS.annotationMultilineLabel]: '批注不能跨行',
  [MESSAGE_KEYS.annotationMultilineDetail]:
    '批注的锚点是行级的：一条批注挂在一行上。跨行的选区（里面含换行）会让锚点落成一整段，改动其中一行时批注会跟着错位。一次批注一行。',
  [MESSAGE_KEYS.annotationNoSpotLabel]: '这一行上放不下批注',
  [MESSAGE_KEYS.annotationNoSpotDetail]:
    '批注在源码里是一条 HTML 注释，插进去会参与解析。这一行上从选区末尾到行尾，每个位置插进去都会改变渲染结果（围栏代码块里的注释会被当成代码内容画出来、表格的分隔行会被破坏……），所以如实说放不下。把选区移到正文里再试。',
  [MESSAGE_KEYS.annotationPlaceholder]: '批注',
  // 环境探测（T12e）
  [MESSAGE_KEYS.bannerFontMissing]: '系统里没有可用的中文字体',
  [MESSAGE_KEYS.bannerFontMissingBody]:
    '中文字体缺失，正文里的中文可能显示成方块。装一款中文字体（例如思源黑体 / Noto Sans CJK）之后重新打开本文档即可。',
  [MESSAGE_KEYS.bannerFontInstallHint]: '按你自己的发行版任选一条（应用不会替你执行，也不会提权）：',
  [MESSAGE_KEYS.statusPolling]: '轮询 {count}',
  [MESSAGE_KEYS.statusPollingHint]:
    '这些文件所在的目录是网盘同步目录，文件监听在那里会漏事件，所以降级成了定时轮询：\n{paths}',
  [MESSAGE_KEYS.statusPollingBuiltinOff]:
    '（内置识别已被环境变量 MARKDOWNBUDDY_SYNC_DIRS 关闭）',
  [MESSAGE_KEYS.settingsFontStatus]: '中文字体',
  [MESSAGE_KEYS.settingsFontAvailable]: '有可用中文字体',
  [MESSAGE_KEYS.settingsFontMissing]: '没有可用中文字体，中文可能显示成方块',
  [MESSAGE_KEYS.settingsFontUnknown]: '说不清 —— 字体检测没跑成（{reason}）',
  [MESSAGE_KEYS.settingsFontUnsupported]: '当前平台不做这项检测',
  [MESSAGE_KEYS.settingsSyncDirs]: '额外的网盘同步目录',
  [MESSAGE_KEYS.settingsSyncDirsHint]:
    '一行一个。这些目录（及其子目录）按网盘同步目录处理，文件监听降级为轮询。内置识别已覆盖 OneDrive、Dropbox、Google Drive、iCloud、坚果云等常见服务，这里只补它没认出来的。',
  [MESSAGE_KEYS.settingsSyncDirsPlaceholder]: '一行一个目录，例如 /home/me/我的云盘',
  [MESSAGE_KEYS.settingsUpdates]: '应用更新',
  [MESSAGE_KEYS.settingsCheckUpdates]: '检查更新',
  [MESSAGE_KEYS.settingsCheckingUpdates]: '正在检查更新……',
  [MESSAGE_KEYS.settingsNoUpdates]: '当前已是最新版本',
  [MESSAGE_KEYS.settingsUpdateAvailable]: '发现版本 {version}',
  [MESSAGE_KEYS.settingsInstallUpdate]: '下载并安装',
  [MESSAGE_KEYS.settingsInstallingUpdate]: '正在下载并安装……',
  [MESSAGE_KEYS.settingsUpdateInstalled]: '更新已安装，重启后生效',
  [MESSAGE_KEYS.settingsRestartAfterUpdate]: '重启应用',
  [MESSAGE_KEYS.settingsUpdateUnsaved]: '仍有未保存的文稿，安装和重启已暂停。',
  [MESSAGE_KEYS.settingsUpdateError]: '更新失败：{reason}',
  [MESSAGE_KEYS.settingsUpdaterUnavailable]: '请在桌面应用中检查更新',

};

/**
 * `zh-CN` 这一张表的查表器。
 *
 * ⚠️ 注意它**不是**"当前语言的查表器" —— 那个在 `i18n.ts`（`t`）。两者混用的话，
 * "切了语言但某处没变"会变成一个很难看出来的缺口。本函数只有两条路走：
 * 用例（直接验这张表），以及 `i18n.ts` 组装 `t` 时。
 */
export function translate(message: Message): string {
  return translateWith(ZH_CN, message);
}
