/**
 * 顶部工具栏。
 *
 * 刻意保持很窄：一个阅读器的主要视觉应当是正文。这里只放七组东西 ——
 * 打开、**在新标签中打开**、**命令面板**、大纲开关、**三态切换**、字号、设置。
 *
 * ⚠️ "打开"与"在新标签中打开"并排是刻意的，见下面那个按钮上的注释 ——
 * 它们做的事不一样，而只留一个的话另一种意图只能靠 `Mod+T` 撞见。
 *
 * 字号控件在空窗口下依然可用：用户在还没打开文件时就调字号是有意义的，
 * 而且这个偏好会被记下来（`session_save_view` 的 `path` 传空串走的就是这条路）。
 * 三态切换同理，理由写在 `ModeSwitch.tsx` 的头注里。
 *
 * ## ⚠️ 编辑态下大纲开关是**灰的**，而这不是偷懒
 *
 * 编辑态的正文由 CodeMirror 渲染，里面**没有**标题的 `id` 锚点。大纲里那一项
 * 点下去会走 `reading/scroll.ts` 的两条路：① `getElementById` 查不到；
 * ② 交给定位器 —— 而定位器是 `DocumentBody` 在挂载时注册的，编辑态下它是
 * `null`。于是**点了什么都不发生，也没有任何报错**。
 *
 * 所以 `App.tsx` 在编辑态用 `data-mode` 把侧栏整个藏起来（CSS，见 `app.css`），
 * 而这个开关跟着一起禁用 —— 留着一个"按下去没反应"的按钮比没有按钮更糟。
 * 偏好本身（`outlineOpen`）不动，切回阅读态时用户原来的选择还在。
 */

import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { useAppStore } from '../app/store.ts';
import { FONT_SCALE_MAX, FONT_SCALE_MIN } from '../app/preferences.ts';
import { isEditorMode } from '../editor/modes.ts';
import { IconExport, IconMinus, IconNewTab, IconOpen, IconOutline, IconPlus, IconSearch, IconSliders } from './icons.tsx';
import { ModeSwitch } from './ModeSwitch.tsx';
import { MAX_TABS } from './tabs.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
interface ToolbarProps {
  readonly settingsOpen: boolean;
  readonly onToggleSettings: () => void;
  readonly onExport: () => void;
  /** 打开命令面板。**面板的鼠标入口** —— 没有它，那个功能只能靠 `Mod+K` 撞见。 */
  readonly onOpenPalette: () => void;
}

export function Toolbar({ settingsOpen, onToggleSettings, onExport, onOpenPalette }: ToolbarProps) {
  const t = useT();
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const openInNewTab = useAppStore((state) => state.openInNewTab);
  const tabs = useAppStore((state) => state.tabs);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const fontScale = useAppStore((state) => state.preferences.fontScale);
  const adjustFontScale = useAppStore((state) => state.adjustFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const mode = useAppStore((state) => state.preferences.mode);
  const document = useAppStore((state) => state.document);
  const exportAvailable = document !== null;

  const outlineAvailable = !isEditorMode(mode);
  // 键位提示从 `SHORTCUTS` 派生，不写死 —— 与 `ModeSwitch` 同一条纪律：
  // 写死 `'⌘K'` 的症状是 Windows 用户看到 macOS 的键位，而那串字按下去
  // 什么都不会发生、也不报错。
  const paletteHint = resolveAccelerator(currentPlatform(), SHORTCUTS.openPalette);
  const newTabHint = resolveAccelerator(currentPlatform(), SHORTCUTS.newTab);

  // 到上限了就禁用（并说明为什么）。判据用 `tabs.length < MAX_TABS` 而**不是**
  // 问 store —— store 的 `openInNewTab` 到上限时会给一条提示，那是"能按但被拒绝"。
  // 两条路的分工：这里禁用的是**一个一定不会成功的动作**（用户按了只会白等一个
  // 对话框），而 store 那条兜的是别处（将来的拖拽、别的入口）。
  //
  // ⚠️ 两者**都**要有：只留禁用的话，将来多一个入口就漏一处；
  // 只留 store 那条的话，用户点了按钮、弹了对话框、选完文件才被告知"标签满了"。
  const canOpenNewTab = tabs.length < MAX_TABS;

  return (
    <header className="app-toolbar">
      <div className="app-toolbar-group">
        <span className="app-brand">MarkdownBuddy</span>
      </div>

      <div className="app-toolbar-group">
        <button type="button" className="app-button" onClick={() => void openViaDialog()}>
          <IconOpen />
          {t(MESSAGE_KEYS.toolbarOpen)}
        </button>

        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onExport}
          disabled={!exportAvailable}
          aria-controls="app-export-dialog"
          aria-label={t(MESSAGE_KEYS.toolbarExport)}
          title={t(MESSAGE_KEYS.toolbarExport)}
        >
          <IconExport />
        </button>

        {/* 在新标签里打开（T9d 第三批）。⚠️ 与"打开"并排放两个几乎同形的按钮
            是有意的：它们做的事**不一样**（换掉当前这份 vs 再开一个），而只留
            "打开"的话多标签只能靠 `Mod+T` 撞见。 */}
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => void openInNewTab()}
          disabled={!canOpenNewTab}
          aria-label={t(MESSAGE_KEYS.toolbarOpenInNewTab)}
          title={
            canOpenNewTab
              ? t(MESSAGE_KEYS.toolbarOpenInNewTabHint, { hint: newTabHint })
              : t(MESSAGE_KEYS.toolbarTabLimit, { count: String(MAX_TABS) })
          }
        >
          <IconNewTab />
        </button>

        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onOpenPalette}
          aria-label={t(MESSAGE_KEYS.toolbarPalette)}
          title={t(MESSAGE_KEYS.toolbarPaletteHint, { hint: paletteHint })}
        >
          <IconSearch />
        </button>

        <button
          type="button"
          className="app-button app-button--icon"
          onClick={toggleOutline}
          disabled={!outlineAvailable}
          aria-pressed={outlineOpen}
          aria-label={outlineOpen ? t(MESSAGE_KEYS.toolbarOutlineHide) : t(MESSAGE_KEYS.toolbarOutlineShow)}
          title={
            outlineAvailable
              ? outlineOpen
                ? t(MESSAGE_KEYS.toolbarOutlineHide)
                : t(MESSAGE_KEYS.toolbarOutlineShow)
              : t(MESSAGE_KEYS.toolbarOutlineUnavailable)
          }
        >
          <IconOutline />
        </button>
      </div>

      <ModeSwitch />

      <div className="app-toolbar-spacer" />

      <div className="app-toolbar-group app-fontsize" role="group" aria-label={t(MESSAGE_KEYS.toolbarFontSize)}>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => adjustFontScale(-1)}
          disabled={fontScale <= FONT_SCALE_MIN}
          aria-label={t(MESSAGE_KEYS.toolbarFontSmaller)}
          title={t(MESSAGE_KEYS.toolbarFontSmaller)}
        >
          <IconMinus />
        </button>

        <button
          type="button"
          className="app-fontsize-value"
          // 双击复位是这类控件的惯例；键盘用户另有重置入口（设置面板里），
          // 所以不依赖双击这一个手势。
          onDoubleClick={resetFontScale}
          onClick={resetFontScale}
          title={t(MESSAGE_KEYS.toolbarFontReset)}
        >
          {Math.round(fontScale * 100)}%
        </button>

        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => adjustFontScale(1)}
          disabled={fontScale >= FONT_SCALE_MAX}
          aria-label={t(MESSAGE_KEYS.toolbarFontLarger)}
          title={t(MESSAGE_KEYS.toolbarFontLarger)}
        >
          <IconPlus />
        </button>
      </div>

      <div className="app-toolbar-group">
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onToggleSettings}
          aria-expanded={settingsOpen}
          aria-controls="app-settings-dialog"
          aria-label={t(MESSAGE_KEYS.toolbarSettings)}
          title={t(MESSAGE_KEYS.toolbarSettings)}
        >
          <IconSliders />
        </button>
      </div>
    </header>
  );
}
