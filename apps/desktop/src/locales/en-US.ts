/**
 * `en-US` 语言表 —— 英文界面的文案真源。
 *
 * ## 与 `zh-CN.ts` 是**一对**
 *
 * 两张表的**键集合必须完全一样**，占位符名字也必须一样。三道在守：
 *
 * * **类型**：两张表都声明成 `Record<MessageKey | GraphNoteKey, string>` ⇒ 少一个键编译错；
 * * `locales.test.ts`：运行时兜底，也是"漏了哪个键"能报出名字的地方；
 * * `tools/check-locale-keys.mjs`：两表**对拍**（缺与多都红），并把 `{name}` 集合逐条比。
 *
 * ⚠️ 占位符名字写错（`{count}` 写成 `{n}`）**不会报错**，只是替换不上、屏幕上直接
 * 露出 `{count}` —— 这正是第三条门禁要扫的东西。
 *
 * ## 语气（T12d2 与用户确认的第 3 条：界面文案由人定调）
 *
 * 中文原文里有"展开全部（还有 N 行）"这种口语化表达，直译会别扭。英文这一栏的口径是
 * **短、动词开头、不用句号**（按钮与菜单项），整句提示才用句子。
 * 长度要盯着：外壳是一行工具栏，英文比中文长 —— 真机上的换行与截断观感
 * 记在 `docs/04` §2.3（外部受阻项），**不在这里假装验过**。
 *
 * ## 细节
 *
 * * 引号用排版引号（`“”` / `’`），与中文表用 `「」` 同一个理由：它们是**文案的一部分**，
 *   不是 ASCII 妥协。
 * * 数词与列名走 `{占位符}`，与中文表逐条对齐 —— 数字的本地化写法由应用层决定
 *   （§8.4），渲染核心与这张表都只出模板。
 */

import {
  GRAPH_NOTE_KEYS,
  MESSAGE_KEYS,
  type GraphNoteKey,
  type Message,
  type MessageKey,
} from '@markdownbuddy/md-render';

import { translateWith } from './message.ts';

/** 英文文案表。**键集合 = 渲染核心两张登记表的并集**（类型保证）。 */
export const EN_US: Readonly<Record<MessageKey | GraphNoteKey, string>> = {
  // ── 复制按钮那三个词（代码块与表格共用）─────────────────────────────────
  [MESSAGE_KEYS.copyIdle]: 'Copy',
  [MESSAGE_KEYS.copyDone]: 'Copied',
  [MESSAGE_KEYS.copyFailed]: 'Copy failed',

  // ── 代码块装具（折叠条）────────────────────────────────────────────────
  [MESSAGE_KEYS.codeFoldMore]: 'Show all ({count} more lines)',
  [MESSAGE_KEYS.codeFoldLess]: 'Collapse',

  // ── 表格交互条 ─────────────────────────────────────────────────────────
  [MESSAGE_KEYS.tableMenuToggle]: 'Table actions',
  [MESSAGE_KEYS.tableMenuVisibility]: 'Show {column}',
  [MESSAGE_KEYS.tableMenuFilter]: 'Filter {column}',
  [MESSAGE_KEYS.tableMenuQueryPlaceholder]: 'Keyword',
  [MESSAGE_KEYS.tableMenuValuePlaceholder]: 'Value',
  [MESSAGE_KEYS.tableMenuCompare]: 'Compare {column}',
  [MESSAGE_KEYS.tableMenuColumnFallback]: 'Column {index}',
  // 符号给眼睛、文字给读屏 —— 与中文表同一条理由。
  [MESSAGE_KEYS.tableOpGt]: 'Greater than >',
  [MESSAGE_KEYS.tableOpGe]: 'Not less than ≥',
  [MESSAGE_KEYS.tableOpLt]: 'Less than <',
  [MESSAGE_KEYS.tableOpLe]: 'Not greater than ≤',
  [MESSAGE_KEYS.tableOpEq]: 'Equal to =',
  [MESSAGE_KEYS.tableOpNe]: 'Not equal to ≠',
  [MESSAGE_KEYS.tableCopyTsv]: 'Copy TSV',
  [MESSAGE_KEYS.tableCopyCsv]: 'Copy CSV',
  [MESSAGE_KEYS.tableCopyMarkdown]: 'Copy Markdown',
  [MESSAGE_KEYS.tableChart]: 'Create chart',

  // ── 表格摘要条 ─────────────────────────────────────────────────────────
  [MESSAGE_KEYS.tableSummaryFiltered]: 'Filtered: showing {shown} of {total} rows',
  [MESSAGE_KEYS.tableSummaryHiddenColumns]: '{count} columns hidden',
  [MESSAGE_KEYS.tableSummarySortedHidden]: 'Sorted by “{label}” (that column is hidden)',
  [MESSAGE_KEYS.tableSummarySeparator]: ' · ',

  // ── 图块降级小字（T8 起就在，T12d 搬进表里）──────────────────────────────
  [GRAPH_NOTE_KEYS['bad-config']]: 'Couldn’t draw this diagram (the config could not be read) — showing source',
  [GRAPH_NOTE_KEYS['empty-output']]: 'Couldn’t draw this diagram (the engine returned nothing) — showing source',
  [GRAPH_NOTE_KEYS['engine-missing']]: 'Couldn’t draw this diagram (no rendering engine available) — showing source',
  [GRAPH_NOTE_KEYS['engine-threw']]: 'Couldn’t draw this diagram (the engine threw an error) — showing source',
  [GRAPH_NOTE_KEYS['error-marker']]: 'Couldn’t draw this diagram (syntax error in the source) — showing source',
  [GRAPH_NOTE_KEYS['not-svg']]: 'Couldn’t draw this diagram (the engine did not return a graphic) — showing source',
  [MESSAGE_KEYS.prefsLanguage]: 'Language',
  [MESSAGE_KEYS.prefsThemeSystem]: 'Follow system',
  [MESSAGE_KEYS.prefsThemeLight]: 'Light',
  [MESSAGE_KEYS.prefsThemeDark]: 'Dark',
  [MESSAGE_KEYS.prefsLayoutTechnical]: 'Technical',
  [MESSAGE_KEYS.prefsLayoutPaper]: 'Paper',
  [MESSAGE_KEYS.prefsModeRead]: 'Read',
  [MESSAGE_KEYS.prefsModeEdit]: 'Edit',
  [MESSAGE_KEYS.prefsModeSource]: 'Source',
  [MESSAGE_KEYS.settingsTitle]: 'Reading settings',
  [MESSAGE_KEYS.settingsClose]: 'Close settings',
  [MESSAGE_KEYS.settingsTheme]: 'Theme',
  [MESSAGE_KEYS.settingsLayout]: 'Layout',
  [MESSAGE_KEYS.settingsFontScale]: 'Text size',
  [MESSAGE_KEYS.settingsReset]: 'Reset',
  [MESSAGE_KEYS.modeSwitchGroup]: 'View mode',
  [MESSAGE_KEYS.modeTitleWithHint]: '{label} ({hint})',
  [MESSAGE_KEYS.toolbarOpen]: 'Open',
  [MESSAGE_KEYS.toolbarOpenInNewTab]: 'Open file in a new tab',
  [MESSAGE_KEYS.toolbarOpenInNewTabHint]: 'Open file in a new tab ({hint})',
  [MESSAGE_KEYS.toolbarTabLimit]: 'At most {count} tabs at once — close a few first',
  [MESSAGE_KEYS.toolbarPalette]: 'Command palette',
  [MESSAGE_KEYS.toolbarPaletteHint]: 'Command palette ({hint})',
  [MESSAGE_KEYS.toolbarOutlineHide]: 'Hide outline',
  [MESSAGE_KEYS.toolbarOutlineShow]: 'Show outline',
  [MESSAGE_KEYS.toolbarOutlineUnavailable]: 'Outline is unavailable while editing — the text has no heading anchors, so clicking would do nothing',
  [MESSAGE_KEYS.toolbarFontSize]: 'Text size',
  [MESSAGE_KEYS.toolbarFontSmaller]: 'Decrease text size',
  [MESSAGE_KEYS.toolbarFontReset]: 'Click to reset to 100%',
  [MESSAGE_KEYS.toolbarFontLarger]: 'Increase text size',
  [MESSAGE_KEYS.toolbarSettings]: 'Reading settings',
  [MESSAGE_KEYS.toolbarExport]: 'Export document',
  [MESSAGE_KEYS.exportTitle]: 'Export document',
  [MESSAGE_KEYS.exportFormat]: 'Format',
  [MESSAGE_KEYS.exportHtml]: 'HTML',
  [MESSAGE_KEYS.exportTypst]: 'Typst source',
  [MESSAGE_KEYS.exportPdf]: 'PDF',
  [MESSAGE_KEYS.exportPdfUnavailable]: 'The PDF compiler is not connected yet; export Typst source instead',
  [MESSAGE_KEYS.exportPdfHint]: 'First use downloads and verifies Typst. If the download fails, the system print dialog opens.',
  [MESSAGE_KEYS.exportLayout]: 'Layout',
  [MESSAGE_KEYS.exportLayoutTechnical]: 'Technical',
  [MESSAGE_KEYS.exportLayoutReport]: 'Report',
  [MESSAGE_KEYS.exportLayoutPaper]: 'Paper',
  [MESSAGE_KEYS.exportLayoutLetter]: 'Letter',
  [MESSAGE_KEYS.exportTier]: 'Template tier',
  [MESSAGE_KEYS.exportTierGood]: 'Good',
  [MESSAGE_KEYS.exportTierFine]: 'Fine',
  [MESSAGE_KEYS.exportTierFast]: 'Fast',
  [MESSAGE_KEYS.exportPrintHint]: 'Preview the document in the system print dialog and choose Save as PDF.',
  [MESSAGE_KEYS.exportPrintStart]: 'Open print dialog',
  [MESSAGE_KEYS.exportPrintRequested]: 'Sent to the system print dialog',
  [MESSAGE_KEYS.exportPrintFallback]: 'The Typst download failed. Choose where to save your PDF in the system print dialog.',
  [MESSAGE_KEYS.exportStart]: 'Choose location and export',
  [MESSAGE_KEYS.exportCancel]: 'Cancel export',
  [MESSAGE_KEYS.exportClose]: 'Close export panel',
  [MESSAGE_KEYS.exportPhasePrepare]: 'Preparing content',
  [MESSAGE_KEYS.exportPhaseRender]: 'Rendering document',
  [MESSAGE_KEYS.exportPhaseAssets]: 'Processing assets',
  [MESSAGE_KEYS.exportPhaseWrite]: 'Writing file',
  [MESSAGE_KEYS.exportFailed]: 'Export failed',
  [MESSAGE_KEYS.exportCancelled]: 'Export cancelled',
  [MESSAGE_KEYS.exportComplete]: 'Export complete',
  [MESSAGE_KEYS.exportOpenFile]: 'Open file',
  [MESSAGE_KEYS.exportRevealFile]: 'Show in folder',
  [MESSAGE_KEYS.exportAgain]: 'Export again',
  [MESSAGE_KEYS.exportDegraded]: 'Compatibility details',
  [MESSAGE_KEYS.exportMissingAssets]: 'Assets that could not be embedded',
  [MESSAGE_KEYS.exportBytes]: '{bytes} bytes',
  // ── 导出报告（P1-06）─────────────────────────────────────────────────────
  // 与中文表逐条对齐：结果 / 影响 / 动作三行，一行都不许出现内部字段名。
  [MESSAGE_KEYS.exportReportSeverityDegraded]: 'Degraded',
  [MESSAGE_KEYS.exportReportSeveritySkipped]: 'Skipped',
  [MESSAGE_KEYS.exportReportSeverityFailed]: 'Failed',
  [MESSAGE_KEYS.exportReportActionDegraded]: 'Nothing was lost — that part just looks different. Keep the exported file if that works for you.',
  [MESSAGE_KEYS.exportReportActionSkipped]: 'These were never meant to go into the output (only one font format is bundled, for example). No action needed.',
  [MESSAGE_KEYS.exportReportActionFailed]: 'That spot will be empty in the output. Fix it, then export again.',
  [MESSAGE_KEYS.exportReportTechnical]: 'Technical details',
  [MESSAGE_KEYS.exportReportCount]: '{count} places',
  [MESSAGE_KEYS.exportReportDegradedMathResult]: 'A formula could not be typeset',
  [MESSAGE_KEYS.exportReportDegradedMathImpact]: 'That spot shows the formula source instead; it is never dropped silently.',
  [MESSAGE_KEYS.exportReportDegradedHtmlResult]: 'Raw HTML was not parsed',
  [MESSAGE_KEYS.exportReportDegradedHtmlImpact]: 'That spot is shown as source text.',
  [MESSAGE_KEYS.exportReportDegradedGraphResult]: 'A diagram was not drawn',
  [MESSAGE_KEYS.exportReportDegradedGraphImpact]: 'That spot keeps the Markdown source; it does not turn into blank space.',
  [MESSAGE_KEYS.exportReportDegradedImageResult]: 'An image could not be embedded',
  [MESSAGE_KEYS.exportReportDegradedImageImpact]: 'That spot shows a placeholder note.',
  [MESSAGE_KEYS.exportReportDegradedFootnoteResult]: 'A footnote reference has no matching definition',
  [MESSAGE_KEYS.exportReportDegradedFootnoteImpact]: 'That marker turns into a plain superscript number and no longer links.',
  [MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteResult]: 'A footnote definition is never referenced',
  [MESSAGE_KEYS.exportReportDegradedUnreferencedFootnoteImpact]: 'The definition is appended at the end; numbering in the body is unaffected.',
  [MESSAGE_KEYS.exportReportMissingNoResolverResult]: 'A referenced asset had no reader available',
  [MESSAGE_KEYS.exportReportMissingNotFoundResult]: 'A referenced file was not found',
  [MESSAGE_KEYS.exportReportMissingNotDataUriResult]: 'An asset was read in a form that cannot be embedded directly',
  [MESSAGE_KEYS.exportReportMissingImportResult]: 'A stylesheet pulled in with @import was not inlined',
  [MESSAGE_KEYS.exportReportMissingImpactBody]: 'Opening the exported file will show that spot in the body with content missing.',
  [MESSAGE_KEYS.exportReportMissingImpactCss]: 'That reference was removed from the styles, so the layout may lose a little of its finish.',
  [MESSAGE_KEYS.commandOpen]: 'Open file…',
  [MESSAGE_KEYS.commandSave]: 'Save to disk',
  [MESSAGE_KEYS.commandNewTab]: 'Open file in a new tab…',
  [MESSAGE_KEYS.commandCloseTab]: 'Close current tab',
  [MESSAGE_KEYS.commandFind]: 'Find in document…',
  [MESSAGE_KEYS.commandInsertAnnotation]: 'Insert inline annotation',
  [MESSAGE_KEYS.commandToggleOutline]: 'Toggle outline sidebar',
  [MESSAGE_KEYS.commandZoomIn]: 'Increase text size',
  [MESSAGE_KEYS.commandZoomOut]: 'Decrease text size',
  [MESSAGE_KEYS.commandResetZoom]: 'Reset text size to 100%',
  [MESSAGE_KEYS.commandNextMode]: 'Next mode (read → edit → source)',
  [MESSAGE_KEYS.commandPrevMode]: 'Previous mode (read → source → edit)',
  [MESSAGE_KEYS.diffSkipLabel]: '… {count} lines skipped',
  [MESSAGE_KEYS.diffCoarseNote]: 'The change is too large to compare line by line — showing the whole replacement instead.',
  [MESSAGE_KEYS.diffDirectionNote]: '− is the copy in your editor, + is the copy on disk.',
  [MESSAGE_KEYS.diffTitle]: 'Changes on disk',
  [MESSAGE_KEYS.diffClose]: 'Close the diff',
  [MESSAGE_KEYS.diffCollapse]: 'Collapse',
  [MESSAGE_KEYS.diffReject]: 'Reject this change',
  [MESSAGE_KEYS.findNoResults]: 'No matches',
  [MESSAGE_KEYS.findCount]: '{index} of {total}',
  [MESSAGE_KEYS.findLabel]: 'Find in document',
  [MESSAGE_KEYS.findPlaceholder]: 'Find in document…',
  [MESSAGE_KEYS.findPrev]: 'Previous match',
  [MESSAGE_KEYS.findPrevHint]: 'Previous match (Shift+Enter)',
  [MESSAGE_KEYS.findNext]: 'Next match',
  [MESSAGE_KEYS.findNextHint]: 'Next match (Enter)',
  [MESSAGE_KEYS.findClose]: 'Close find',
  [MESSAGE_KEYS.findCloseHint]: 'Close find (Esc)',
  [MESSAGE_KEYS.findEmptyHint]: 'Type to search',
  [MESSAGE_KEYS.findLimitNote]: 'Only the first {limit} matches are listed',
  [MESSAGE_KEYS.findResults]: 'Search results',
  [MESSAGE_KEYS.externalChangedNote]: 'The version on disk differs from the one you have. Accepting replaces the current text with the disk version.',
  [MESSAGE_KEYS.externalAcceptLabel]: 'Take the disk version',
  [MESSAGE_KEYS.externalDirtyNote]: 'You have unsaved changes — accepting would discard them, so accepting is not offered here. Look at the diff first, then decide.',
  [MESSAGE_KEYS.externalForceAcceptLabel]: 'Discard local changes and take the disk version',
  [MESSAGE_KEYS.outlineTitle]: 'Outline',
  [MESSAGE_KEYS.outlineEmpty]: 'This document has no headings.',
  [MESSAGE_KEYS.progressLabel]: 'Reading progress',
  [MESSAGE_KEYS.paletteTitle]: 'Command palette',
  [MESSAGE_KEYS.paletteSearch]: 'Search commands',
  [MESSAGE_KEYS.paletteSearchPlaceholder]: 'Search commands…',
  [MESSAGE_KEYS.paletteEmpty]: 'No matching commands',
  [MESSAGE_KEYS.paletteList]: 'Commands',
  [MESSAGE_KEYS.emptyTagline]: 'Markdown, with the typography layer it was missing.',
  [MESSAGE_KEYS.emptyPitch]: 'Tables and diagrams are first-class citizens, and the original file is never rewritten — not one byte.',
  [MESSAGE_KEYS.emptyOpen]: 'Open a Markdown file',
  [MESSAGE_KEYS.emptySample]: 'View sample',
  [MESSAGE_KEYS.emptyDropHint]: 'You can also drag a file straight into the window',
  [MESSAGE_KEYS.recentTitle]: 'Recently opened',
  [MESSAGE_KEYS.recentRemove]: 'Remove {name} from recently opened',
  [MESSAGE_KEYS.recentRemoveTitle]: 'Remove from the list (the file itself is not deleted)',
  [MESSAGE_KEYS.statusNoDocument]: 'No document open',
  [MESSAGE_KEYS.statusSavingHint]: 'Writing the text back to disk.',
  [MESSAGE_KEYS.statusDirtyHint]: 'The text has changes that are not on disk yet. Press the save shortcut to write them (there is no autosave).',
  [MESSAGE_KEYS.statusCleanHint]: 'The contents on disk match what you see here.',
  [MESSAGE_KEYS.statusSaving]: 'Saving…',
  [MESSAGE_KEYS.statusDirty]: 'Unsaved',
  [MESSAGE_KEYS.statusSaved]: 'Saved',
  [MESSAGE_KEYS.statusHighlightDegraded]: 'Syntax highlighting is on the main thread for now (reason: {reason}).',
  [MESSAGE_KEYS.statusUnknownReason]: 'unknown',
  [MESSAGE_KEYS.statusHighlightRetryHint]: 'Everything is fine — large blocks of code are just a little slower. Click to try the worker again.',
  [MESSAGE_KEYS.statusHighlightRetry]: 'Fell back to main-thread highlighting · Retry',
  [MESSAGE_KEYS.statusMixedEolHint]: 'This file mixes line endings. Saving writes every line back exactly as it is; they are not normalised.',
  [MESSAGE_KEYS.statusMixedEol]: 'Mixed endings',
  [MESSAGE_KEYS.statusEol]: 'Line endings',
  [MESSAGE_KEYS.statusEncodingGuessed]: 'The detected encoding is {encoding}. That is a statistical guess, so autosave is off.',
  [MESSAGE_KEYS.statusEncoding]: 'File encoding',
  [MESSAGE_KEYS.statusProgress]: 'Reading progress',
  [MESSAGE_KEYS.tabStripLabel]: 'Open files',
  [MESSAGE_KEYS.tabUnsavedMark]: '(unsaved changes)',
  [MESSAGE_KEYS.tabClose]: 'Close {name}',
  [MESSAGE_KEYS.tabCloseHint]: 'Close {name} ({hint})',
  [MESSAGE_KEYS.tabNewTab]: 'Open file in a new tab',
  [MESSAGE_KEYS.tabNewTabHint]: 'Open file in a new tab ({hint})',
  [MESSAGE_KEYS.bannerAutosaveOff]: 'Autosave is off',
  [MESSAGE_KEYS.bannerEncodingGuessed]: 'This file was detected as {encoding}, which is a statistical guess.',
  [MESSAGE_KEYS.bannerLossy]: 'This file cannot be round-tripped losslessly; writing it back would permanently lose the original bytes.',
  [MESSAGE_KEYS.bannerLossyHint]: 'Saving still writes every byte back exactly as it is and never rewrites it; to get clean UTF-8, save as a new file.',
  [MESSAGE_KEYS.draftAvailable]: 'Unsaved draft available',
  [MESSAGE_KEYS.draftHint]: 'Restore the draft to the editor. Save when you are ready to write it to the file.',
  [MESSAGE_KEYS.draftDiskChanged]: 'The file on disk has changed. Saving a restored draft will replace its current contents.',
  [MESSAGE_KEYS.draftRestore]: 'Restore draft',
  [MESSAGE_KEYS.draftDiscard]: 'Discard draft',
  [MESSAGE_KEYS.draftUnavailable]: 'Local recovery storage is unavailable. Save your edits to the file.',
  [MESSAGE_KEYS.bannerSaveAsUtf8]: 'Save as UTF-8',
  [MESSAGE_KEYS.bannerChangedOnDisk]: '“{name}” was changed on disk',
  [MESSAGE_KEYS.bannerViewDiff]: 'View the diff',
  [MESSAGE_KEYS.bannerReject]: 'Reject this change',
  [MESSAGE_KEYS.bannerClose]: 'Dismiss',
  [MESSAGE_KEYS.saveChangedOnDisk]: 'This file was changed somewhere else. To avoid overwriting those changes, the save did not run — please reopen the file.',
  [MESSAGE_KEYS.saveReadFailed]: 'The file is no longer where it was (it may have been moved or deleted).',
  [MESSAGE_KEYS.saveWriteFailed]: 'Could not write to disk: the disk may be full, or another program may be holding the file.',
  [MESSAGE_KEYS.saveShortWrite]: 'The bytes written did not match what was expected, so the save was stopped. The file may be in a partial state — open it and check.',
  [MESSAGE_KEYS.saveLossyPrefix]: 'This file is not UTF-8 (detected as {encoding}), which is a statistical guess,',
  [MESSAGE_KEYS.saveUnknownEncoding]: 'an unknown encoding',
  [MESSAGE_KEYS.saveLossySuffix]: 'so writing it back needs you to confirm the encoding first.',
  [MESSAGE_KEYS.saveNotRoundTrippable]: 'This file cannot be round-tripped losslessly, and writing it back would permanently lose the original bytes — you need to confirm first.',
  [MESSAGE_KEYS.noticeTabLimit]: 'Tab limit reached ({count}) — opened in the current tab',
  [MESSAGE_KEYS.noticeUnsavedOpen]: '“{name}” has unsaved changes — save it before opening another file',
  [MESSAGE_KEYS.noticeTooManyTabs]: 'At most {count} tabs can be open at once — close a few before opening a new one',
  [MESSAGE_KEYS.noticeUnsavedClose]: '“{name}” has unsaved changes — save it before closing it',
  [MESSAGE_KEYS.noticeSavedAsUtf8]: 'Saved as UTF-8: {path} (the original file is untouched)',
  [MESSAGE_KEYS.viewerOpen]: 'Enlarge',
  [MESSAGE_KEYS.viewerContent]: 'Diagram',
  [MESSAGE_KEYS.viewerClose]: 'Close',
  [MESSAGE_KEYS.viewerFit]: 'Fit to window',
  [MESSAGE_KEYS.viewerActual]: 'Actual size',
  [MESSAGE_KEYS.viewerZoomIn]: 'Zoom in',
  [MESSAGE_KEYS.viewerZoomOut]: 'Zoom out',
  [MESSAGE_KEYS.viewerFullscreen]: 'Fullscreen',
  [MESSAGE_KEYS.viewerExportFailed]: 'Could not save the diagram. Check the destination and try again.',
  [MESSAGE_KEYS.viewerExportPng]: 'Export PNG 2x',
  [MESSAGE_KEYS.viewerExportSvg]: 'Export SVG',
  [MESSAGE_KEYS.viewerCopySource]: 'Copy source',
  [MESSAGE_KEYS.revealNoCellLabel]: 'This cell has no position in the source',
  [MESSAGE_KEYS.revealNoCellDetail]: 'When reading, rows narrower than the header are padded out to the header\'s column count, and the padded cells have no counterpart in the source — you clicked exactly such a cell, so the cursor cannot land there. This is not a fault: add the missing pipe to this row in the source and it becomes editable.',
  // Inline annotations (only the failures need words — a successful insert says nothing)
  [MESSAGE_KEYS.annotationReadModeLabel]: 'Annotations are inserted in edit mode',
  [MESSAGE_KEYS.annotationReadModeDetail]:
    'In read mode you select the text as it is laid out, while an annotation is written into the source as an HTML comment — there is no one-to-one position between the two (source markers and stripped comments all push the same visible text to different offsets). Switch to edit mode, select the text to annotate, and press again.',
  [MESSAGE_KEYS.annotationEmptyLabel]: 'Select the text to annotate first',
  [MESSAGE_KEYS.annotationEmptyDetail]:
    'An annotation hangs off the text you select, so that text has to be selected. Leaving the cursor somewhere is not enough — the annotation would have no anchor and would end up attached to unrelated text the next time you edit nearby.',
  [MESSAGE_KEYS.annotationBlankLabel]: 'The selection is blank',
  [MESSAGE_KEYS.annotationBlankDetail]:
    'An annotation has to hang off text that has content. This selection holds nothing but whitespace (spaces, tabs or a newline), so the annotation would not follow any text.',
  [MESSAGE_KEYS.annotationMultilineLabel]: 'Annotations cannot span lines',
  [MESSAGE_KEYS.annotationMultilineDetail]:
    'The anchor of an annotation is line-level: one annotation hangs off one line. A selection that spans lines (one containing a newline) would anchor to a whole block, and editing any one of those lines would shift the annotation. Annotate one line at a time.',
  [MESSAGE_KEYS.annotationNoSpotLabel]: 'No place for an annotation on this line',
  [MESSAGE_KEYS.annotationNoSpotDetail]:
    'In the source an annotation is an HTML comment, and inserting it takes part in parsing. On this line, every position from the end of the selection to the end of the line changes the rendering when the comment goes in (a comment inside a fenced code block gets drawn as code content, a table delimiter row gets broken, and so on) — so this is an honest "it does not fit". Move the selection into body text and try again.',
  [MESSAGE_KEYS.annotationPlaceholder]: 'note',
  // Environment probing (T12e)
  [MESSAGE_KEYS.bannerFontMissing]: 'No usable Chinese font on this system',
  [MESSAGE_KEYS.bannerFontMissingBody]:
    'Chinese text may render as boxes. Install a CJK font (Noto Sans CJK, Source Han Sans, ...) and reopen this document.',
  [MESSAGE_KEYS.bannerFontInstallHint]:
    'Pick the line for your distribution - the app never runs it for you and never asks for elevation:',
  [MESSAGE_KEYS.statusPolling]: 'Polling {count}',
  [MESSAGE_KEYS.statusPollingHint]:
    'These files live in a cloud-sync directory, where file watching misses events, so they fall back to polling on a timer:\n{paths}',
  [MESSAGE_KEYS.statusPollingBuiltinOff]:
    '(built-in detection is switched off by the MARKDOWNBUDDY_SYNC_DIRS environment variable)',
  [MESSAGE_KEYS.settingsFontStatus]: 'Chinese fonts',
  [MESSAGE_KEYS.settingsFontAvailable]: 'A usable Chinese font is available',
  [MESSAGE_KEYS.settingsFontMissing]: 'No usable Chinese font - Chinese may render as boxes',
  [MESSAGE_KEYS.settingsFontUnknown]: 'Cannot tell - the font probe did not complete ({reason})',
  [MESSAGE_KEYS.settingsFontUnsupported]: 'Not checked on this platform',
  [MESSAGE_KEYS.settingsSyncDirs]: 'Extra cloud-sync directories',
  [MESSAGE_KEYS.settingsSyncDirsHint]:
    'One per line. These directories (and everything under them) are treated as cloud-sync directories and fall back to polling. Built-in detection already covers OneDrive, Dropbox, Google Drive, iCloud, Nutstore and other common services - this list only adds what it does not recognise.',
  [MESSAGE_KEYS.settingsSyncDirsPlaceholder]: 'One directory per line, e.g. /home/me/MyCloud',
  [MESSAGE_KEYS.settingsUpdates]: 'Application updates',
  [MESSAGE_KEYS.settingsCheckUpdates]: 'Check for updates',
  [MESSAGE_KEYS.settingsCheckingUpdates]: 'Checking for updates…',
  [MESSAGE_KEYS.settingsNoUpdates]: 'You are up to date',
  [MESSAGE_KEYS.settingsUpdateAvailable]: 'Version {version} is available',
  [MESSAGE_KEYS.settingsInstallUpdate]: 'Download and install',
  [MESSAGE_KEYS.settingsInstallingUpdate]: 'Downloading and installing…',
  [MESSAGE_KEYS.settingsUpdateInstalled]: 'Update installed; restart to finish',
  [MESSAGE_KEYS.settingsRestartAfterUpdate]: 'Restart application',
  [MESSAGE_KEYS.settingsUpdateError]: 'Update failed: {reason}',
  [MESSAGE_KEYS.settingsUpdaterUnavailable]: 'Updates are available in the desktop app',

};

/**
 * 英文查表器。与 `zh-CN.ts` 的 `translate` 同一个形状、同一条口径（查不到交回键本身）。
 *
 * ⚠️ 它**不是**"当前语言的查表器" —— 那个在 `i18n.ts`（`t`）。
 */
export function translate(message: Message): string {
  return translateWith(EN_US, message);
}
