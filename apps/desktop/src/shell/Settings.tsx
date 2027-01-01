import { formatPercent } from '../app/format.ts';
import { useEffect, useRef, useState } from 'react';

import { useAppStore } from '../app/store.ts';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  LAYOUT_CHOICES,
  READING_FONTS,
  READING_SPACING,
  MAX_SYNC_DIRS,
  THEME_CHOICES,
  layoutLabel,
  normalizeSyncDirs,
  themeLabel,
} from '../app/preferences.ts';
import { fontStatusMessage } from './environment.ts';
import { activeElementOf, focusStack, restoreFocus } from './focus.ts';
import { IconClose } from './icons.tsx';
import { UpdaterControl } from './UpdaterControl.tsx';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { LANGUAGES, LANGUAGE_ENDONYMS } from '../locales/i18n.ts';
import { useT } from '../locales/useT.ts';
import './document-dialogs.css';

const fontLabels = { auto: MESSAGE_KEYS.fontByLayout, sans: MESSAGE_KEYS.fontSans, serif: MESSAGE_KEYS.fontSerif };
const spacingLabels = { compact: MESSAGE_KEYS.spacingCompact, normal: MESSAGE_KEYS.spacingNormal, relaxed: MESSAGE_KEYS.spacingRelaxed };

interface SettingsProps {
  readonly open: boolean;
  readonly focusUpdates: boolean;
  readonly onClose: () => void;
}

export function Settings({ open, onClose, focusUpdates }: SettingsProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const theme = useAppStore((state) => state.preferences.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const layout = useAppStore((state) => state.preferences.layout);
  const setLayout = useAppStore((state) => state.setLayout);
  const readingFont = useAppStore(state => state.preferences.readingFont);
  const setReadingFont = useAppStore(state => state.setReadingFont);
  const readingSpacing = useAppStore(state => state.preferences.readingSpacing);
  const setReadingSpacing = useAppStore(state => state.setReadingSpacing);
  const fontScale = useAppStore((state) => state.preferences.fontScale);
  const setFontScale = useAppStore((state) => state.setFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const language = useAppStore((state) => state.preferences.language);
  const setLanguage = useAppStore((state) => state.setLanguage);
  // 环境探测（T12e）：字体状态那一行 + 自定义同步目录那个输入框。
  const font = useAppStore((state) => state.font);
  const probeFonts = useAppStore((state) => state.probeFonts);
  const syncDirs = useAppStore((state) => state.preferences.syncDirs);
  const setSyncDirs = useAppStore((state) => state.setSyncDirs);
  const [directoryDraft, setDirectoryDraft] = useState<string | null>(null);
  const [checkingFonts, setCheckingFonts] = useState(false);
  const status = fontStatusMessage(font);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }

    if (!open) {
      if (dialog.open) {
        dialog.close();
      }
      // 关掉时还焦点 —— 走 `shell/focus.ts`（五处浮层同一个实现）。
      // ⚠️ 这一句与 `dialog.open` 无关，「记了账」与「dialog 是不是开着」是两件事：
      // 塞进上面那个 `if` 里的话，"记了账而 dialog 已合上"会让这一层**永远弹不掉**，
      // 于是一直占着栈顶、之后关掉别的浮层时焦点都被它挡着（详见 `DiffView.tsx`）。
      restoreFocus(focusStack.dismiss('settings'));
      return;
    }

    if (!dialog.open) {
      // ⚠️ 顺序：**先 `capture` 再 `showModal()`**。后者会把焦点搬进面板内部，
      // 之后再读 `activeElement` 读到的就不是"打开它的那个元素"了。
      focusStack.capture('settings', activeElementOf(globalThis.document));
      dialog.showModal();
      if (focusUpdates) {
        const field = dialog.querySelector<HTMLElement>('.app-updater');
        field?.focus();
        field?.scrollIntoView({ block: 'nearest' });
      } else {
        initialFocusRef.current?.focus({ preventScroll: true });
      }
    }
  }, [open, focusUpdates]);

  // App 在关闭状态下卸载原生 dialog，避免 WKWebView 在启动时维护多个隐藏的
  // top-layer 节点；卸载也必须清掉焦点栈，不能把已经移除的 opener 留在栈顶。
  useEffect(() => () => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    restoreFocus(focusStack.dismiss('settings'));
  }, []);

  return (
    <dialog
      ref={dialogRef}
      id="app-settings-dialog"
      className="app-settings"
      aria-modal="true"
      aria-labelledby="app-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="app-settings-panel">
        <div className="app-settings-head">
          <h2 id="app-settings-title" className="app-settings-title">
            {t(MESSAGE_KEYS.settingsTitle)}
          </h2>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={onClose}
            aria-label={t(MESSAGE_KEYS.settingsClose)}
          >
            <IconClose />
          </button>
        </div>

        {/* 语言放在**最前面**：它不是"文档长什么样"，而是"这个界面说什么话" ——
            改它会把下面每一格的名字当场换掉（`useT()` 订阅了语言），所以它排在它们之前。 */}
        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.prefsLanguage)}</legend>
          <div className="app-segmented">
            {LANGUAGES.map((choice) => (
              <button
                key={choice}
                ref={choice === language ? initialFocusRef : undefined}
                type="button"
                className="app-segmented-item"
                aria-pressed={choice === language}
                onClick={() => setLanguage(choice)}
              >
                {/* ⚠️ 语言名写它**自己**的语言（简体中文 / English），**不走语言表** ——
                  理由见 `locales/languages.ts` 的 `LANGUAGE_ENDONYMS`：用英文界面时
                  中文那一项若显示 "Chinese"，用户反而找不到自己的语言。 */}
                {LANGUAGE_ENDONYMS[choice]}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsTheme)}</legend>
          <div className="app-segmented">
            {THEME_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                className="app-segmented-item"
                aria-pressed={choice === theme}
                onClick={() => setTheme(choice)}
              >
                {themeLabel(choice)}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsLayout)}</legend>
          <div className="app-segmented">
            {LAYOUT_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                className="app-segmented-item"
                aria-pressed={choice === layout}
                onClick={() => setLayout(choice)}
              >
                {layoutLabel(choice)}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsFontScale)}</legend>
          <div className="app-settings-row">
            <input
              className="app-range"
              type="range"
              min={FONT_SCALE_MIN * 100}
              max={FONT_SCALE_MAX * 100}
              step={FONT_SCALE_STEP * 100}
              value={fontScale * 100}
              aria-label={t(MESSAGE_KEYS.settingsFontScale)}
              aria-valuetext={formatPercent(fontScale)}
              onChange={(event) => setFontScale(Number(event.currentTarget.value) / 100)}
            />
            <span className="app-settings-value">{formatPercent(fontScale)}</span>
            <button type="button" className="app-button" onClick={resetFontScale}>
              {t(MESSAGE_KEYS.settingsReset)}
            </button>
          </div>
        </fieldset>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsReadingFont)}</legend>
          <div className="app-segmented">
            {READING_FONTS.map(choice => (
              <button key={choice} type="button" className="app-segmented-item"
                aria-pressed={readingFont === choice} onClick={() => setReadingFont(choice)}>
                {t(fontLabels[choice])}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsReadingSpacing)}</legend>
          <div className="app-segmented">
            {READING_SPACING.map(choice => (
              <button key={choice} type="button" className="app-segmented-item"
                aria-pressed={readingSpacing === choice} onClick={() => setReadingSpacing(choice)}>
                {t(spacingLabels[choice])}
              </button>
            ))}
          </div>
          <p className="app-reading-preview">{t(MESSAGE_KEYS.readingPreview)}</p>
        </fieldset>

        {/* 中文字体状态（T12e）。这一行是**四档都说**的那一处 ——
            横幅只说 `missing`，而这里连"说不清"和"这个平台不检测"都写出来。
            用户主动打开设置时问的是"现在到底什么情况"，那时候含糊是错的。 */}
        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsFontStatus)}</legend>
          <div className="app-settings-row">
            <span className="app-settings-value app-settings-status" data-testid="font-status" role="status" aria-busy={checkingFonts}>
              {/* 还没探过（`null`）时画一个破折号，而不是"说不清" ——
                那两件事不一样（见 `store.ts` 的 `AppState.font`）。 */}
              {status === null ? '\u2014' : t(status)}
            </span>
            <button
              type="button"
              className="app-button"
              // 重新检测：用户装完字体**不必重启应用**。
              disabled={checkingFonts}
              onClick={async () => {
                setCheckingFonts(true);
                try {
                  await probeFonts();
                } finally {
                  setCheckingFonts(false);
                }
              }}
            >
              {t(MESSAGE_KEYS.settingsRecheckFont)}
            </button>
          </div>
        </fieldset>

        {/* 额外的网盘同步目录（T12e）。做成 textarea 而不是"逐个添加"的列表：
            用户通常是从别处复制一串路径过来，一次粘贴比点十次加号更接近实际动作。 */}
        <fieldset className="app-field">
          <legend className="app-field-label">{t(MESSAGE_KEYS.settingsSyncDirs)}</legend>
          <textarea
            className="app-textarea"
            rows={3}
            spellCheck={false}
            aria-label={t(MESSAGE_KEYS.settingsSyncDirs)}
            placeholder={t(MESSAGE_KEYS.settingsSyncDirsPlaceholder)}
            aria-describedby="app-sync-dirs-hint"
            value={directoryDraft ?? syncDirs.join('\n')}
            // 上限与 Rust 侧 `session::MAX_SYNC_DIRS` 是同一个数（见 `MAX_SYNC_DIRS`）：
            // 在这里挡一道，用户就不会敲进第 33 行之后才发现它没生效。
            maxLength={MAX_SYNC_DIRS * 260}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              setDirectoryDraft(raw);
              const next = normalizeSyncDirs(raw.split('\n'));
              if (next.length !== syncDirs.length || next.some((dir, index) => dir !== syncDirs[index])) {
                setSyncDirs(next);
              }
            }}
            onBlur={() => setDirectoryDraft(null)}
          />
          <p id="app-sync-dirs-hint" className="app-field-hint">{t(MESSAGE_KEYS.settingsSyncDirsHint)}</p>
        </fieldset>

        <UpdaterControl onClose={onClose} />
      </div>
    </dialog>
  );
}
