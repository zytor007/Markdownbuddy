/**
 * 三态切换器（阅读 / 编辑 / 源码）。
 *
 * ## 为什么它在工具栏上，而不是在设置面板里
 *
 * 主题、版式、字号是**一次定好、长期不动**的偏好，所以它们在设置面板里。
 * 三态不是：读一段、改两个字、再看看源码，这个循环在一次会话里会走很多遍。
 * 藏进面板等于每次都要"点开、选、关掉"三步。
 *
 * ## 键位提示从 `SHORTCUTS` 派生，不写死
 *
 * 每个档位的 `title` 里那句键位是 `resolveAccelerator(currentPlatform(), SHORTCUTS[name])`
 * 渲染出来的 —— 而 `name` 来自 `shortcutForMode`（`editor/modes.ts`）。
 * 三处（判定 / 显示 / 界面上的标签）说的是同一件事。
 *
 * 写死 `'⌘E'` 的症状很具体：Windows 用户看到的是 macOS 的键位，
 * 而提示里那串字**按下去什么都不会发生**，且没有任何报错。
 *
 * ## 没有文档时**不禁用**（与字号控件同一个立场）
 *
 * 空窗口的示例与打开的文件使用同一项模式偏好。
 */

import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { VIEW_MODE_CHOICES, viewModeLabel } from '../app/preferences.ts';
import { useAppStore } from '../app/store.ts';
import { shortcutForMode } from '../editor/modes.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
import { IconEdit, IconRead, IconSource } from './icons.tsx';

const modeIcons = { read: IconRead, edit: IconEdit, source: IconSource };

export function ModeSwitch() {
  const t = useT();
  const mode = useAppStore((state) => state.preferences.mode);
  const setMode = useAppStore((state) => state.setMode);
  const platform = currentPlatform();

  return (
    <div className="app-segmented app-mode-switch" role="group" aria-label={t(MESSAGE_KEYS.modeSwitchGroup)}>
      {VIEW_MODE_CHOICES.map((choice) => {
        const shortcut = shortcutForMode(choice);
        const hint = shortcut === null ? null : resolveAccelerator(platform, SHORTCUTS[shortcut]);
        const label = viewModeLabel(choice);
        const Icon = modeIcons[choice];

        return (
          <button
            key={choice}
            type="button"
            className="app-segmented-item"
            // 选中态只由 `aria-pressed` 表达 —— 样式从同一个事实派生（`app.css`
            // 里那条 `[aria-pressed='true']`），不会出现"类名说选中、无障碍说没选中"。
            aria-pressed={choice === mode}
            onClick={() => {
              setMode(choice);
            }}
            title={hint === null ? label : t(MESSAGE_KEYS.modeTitleWithHint, { label: label, hint: hint })}
          >
            <Icon />{label}
          </button>
        );
      })}
    </div>
  );
}
