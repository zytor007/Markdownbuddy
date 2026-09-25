/**
 * 阅读设置面板。
 *
 * M0 只放三组：主题、版式、字号。三者都是**纯 CSS 变量覆盖**：
 *
 * * 主题 → `<html data-mb-theme>`
 * * 版式 → `<html data-mb-layout>`
 * * 字号 → `<html> --app-doc-scale`
 *
 * 没有一条走 JS 重排。这是 §5.3 那条"版式 = 一组令牌覆盖，不是四套 CSS"
 * 的直接体现 —— 加一档版式只需要加一段 CSS 变量覆盖，不需要动这个组件。
 *
 * 版式这里只有两档（技术文档 / 信纸），是 M0 的骨架；四种版式（§5.3）
 * 排在 M4。
 */

import { useAppStore } from '../app/store.ts';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  LAYOUT_CHOICES,
  THEME_CHOICES,
  layoutLabel,
  themeLabel,
} from '../app/preferences.ts';
import { IconClose } from './icons.tsx';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { LANGUAGES, LANGUAGE_ENDONYMS } from '../locales/i18n.ts';
import { useT } from '../locales/useT.ts';
interface SettingsProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function Settings({ open, onClose }: SettingsProps) {
  const t = useT();
  const theme = useAppStore((state) => state.preferences.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const layout = useAppStore((state) => state.preferences.layout);
  const setLayout = useAppStore((state) => state.setLayout);
  const fontScale = useAppStore((state) => state.preferences.fontScale);
  const setFontScale = useAppStore((state) => state.setFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const language = useAppStore((state) => state.preferences.language);
  const setLanguage = useAppStore((state) => state.setLanguage);

  if (!open) {
    return null;
  }

  return (
    <div className="app-settings" role="dialog" aria-label={t(MESSAGE_KEYS.settingsTitle)}>
      <div className="app-settings-head">
        <h2 className="app-settings-title">{t(MESSAGE_KEYS.settingsTitle)}</h2>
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
            step={2}
            value={Math.round(fontScale * 100)}
            aria-label={t(MESSAGE_KEYS.settingsFontScale)}
            onChange={(event) => setFontScale(Number(event.currentTarget.value) / 100)}
          />
          <span className="app-settings-value">{Math.round(fontScale * 100)}%</span>
          <button type="button" className="app-button" onClick={resetFontScale}>
            {t(MESSAGE_KEYS.settingsReset)}
          </button>
        </div>
      </fieldset>
    </div>
  );
}
