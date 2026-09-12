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
  LAYOUT_LABELS,
  THEME_CHOICES,
  THEME_LABELS,
} from '../app/preferences.ts';
import { IconClose } from './icons.tsx';

interface SettingsProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function Settings({ open, onClose }: SettingsProps) {
  const theme = useAppStore((state) => state.preferences.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const layout = useAppStore((state) => state.preferences.layout);
  const setLayout = useAppStore((state) => state.setLayout);
  const fontScale = useAppStore((state) => state.preferences.fontScale);
  const setFontScale = useAppStore((state) => state.setFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);

  if (!open) {
    return null;
  }

  return (
    <div className="app-settings" role="dialog" aria-label="阅读设置">
      <div className="app-settings-head">
        <h2 className="app-settings-title">阅读设置</h2>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onClose}
          aria-label="关闭设置"
        >
          <IconClose />
        </button>
      </div>

      <fieldset className="app-field">
        <legend className="app-field-label">主题</legend>
        <div className="app-segmented">
          {THEME_CHOICES.map((choice) => (
            <button
              key={choice}
              type="button"
              className="app-segmented-item"
              aria-pressed={choice === theme}
              onClick={() => setTheme(choice)}
            >
              {THEME_LABELS[choice]}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="app-field">
        <legend className="app-field-label">版式</legend>
        <div className="app-segmented">
          {LAYOUT_CHOICES.map((choice) => (
            <button
              key={choice}
              type="button"
              className="app-segmented-item"
              aria-pressed={choice === layout}
              onClick={() => setLayout(choice)}
            >
              {LAYOUT_LABELS[choice]}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="app-field">
        <legend className="app-field-label">正文字号</legend>
        <div className="app-settings-row">
          <input
            className="app-range"
            type="range"
            min={FONT_SCALE_MIN * 100}
            max={FONT_SCALE_MAX * 100}
            step={2}
            value={Math.round(fontScale * 100)}
            aria-label="正文字号"
            onChange={(event) => setFontScale(Number(event.currentTarget.value) / 100)}
          />
          <span className="app-settings-value">{Math.round(fontScale * 100)}%</span>
          <button type="button" className="app-button" onClick={resetFontScale}>
            复位
          </button>
        </div>
      </fieldset>
    </div>
  );
}
