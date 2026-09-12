/**
 * 阅读偏好：主题、字号、版式。
 *
 * ## 两份存储，各管一件事
 *
 * * **会话文件**（Rust 侧 `session.json`）是权威。它跨设备可读、能被用户手工检查，
 *   并且和"最近文件"放在一起。
 * * **localStorage** 是**首屏缓存**。原因很具体：会话文件要走异步 IPC 才能读到，
 *   而主题必须在**第一次绘制之前**就贴到 `<html>` 上，否则用户会看到一次
 *   白闪（选了暗色而系统是亮色时尤其明显）。
 *
 * 所以启动顺序是：同步读缓存 → 立刻套用 → 再异步读会话 → 以会话为准覆盖一次。
 * localStorage 里的值永远是可以丢的 —— 丢了只是回到一次闪烁，不会丢设置。
 *
 * ## 为什么主题是"跟随系统"而不是亮/暗二选一
 *
 * 令牌层已经把这一档做出来了：`<html>` 上**没有** `data-mb-theme` 时，CSS 用
 * `@media (prefers-color-scheme: dark) :root:where(:not([data-mb-theme]))` 跟着
 * 系统走；贴了属性才覆盖。所以"跟随系统"不需要监听媒体查询、不需要 JS 参与，
 * 只要**不写属性**。这也是默认值。
 */

/** 主题档位。 */
export type ThemeChoice = 'system' | 'light' | 'dark';

/** 文档版式。M0 只落两档骨架，M4 补齐四种（§5.3）。 */
export type LayoutChoice = 'technical' | 'paper';

/** 一组阅读偏好。 */
export interface Preferences {
  readonly theme: ThemeChoice;
  readonly fontScale: number;
  readonly layout: LayoutChoice;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  fontScale: 1,
  layout: 'technical',
};

/** 主题档位，用于在工具栏里循环切换。 */
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

export const THEME_LABELS: Readonly<Record<ThemeChoice, string>> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

export const LAYOUT_CHOICES: readonly LayoutChoice[] = ['technical', 'paper'];

export const LAYOUT_LABELS: Readonly<Record<LayoutChoice, string>> = {
  technical: '技术文档',
  paper: '信纸',
};

/** 字号缩放的上下限与步长。 */
export const FONT_SCALE_MIN = 0.875;
export const FONT_SCALE_MAX = 1.5;
export const FONT_SCALE_STEP = 0.0625;

const STORAGE_KEY = 'markdownbuddy.preferences';

/** 把任意输入夹成一个合法的偏好对象。坏数据一律退回默认值。 */
export function normalizePreferences(input: unknown): Preferences {
  if (typeof input !== 'object' || input === null) {
    return DEFAULT_PREFERENCES;
  }

  const raw = input as Partial<Record<keyof Preferences, unknown>>;

  const theme = THEME_CHOICES.find((choice) => choice === raw.theme) ?? DEFAULT_PREFERENCES.theme;
  const layout = LAYOUT_CHOICES.find((choice) => choice === raw.layout) ?? DEFAULT_PREFERENCES.layout;

  const scale = typeof raw.fontScale === 'number' && Number.isFinite(raw.fontScale)
    ? clampFontScale(raw.fontScale)
    : DEFAULT_PREFERENCES.fontScale;

  return { theme, fontScale: scale, layout };
}

/** 夹到允许区间。 */
export function clampFontScale(value: number): number {
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, value));
}

/**
 * 同步读取首屏缓存。
 *
 * 读写 localStorage 都可能抛（隐私模式、配额），所以两边都包起来 ——
 * 一份偏好设置没有理由让应用起不来。
 */
export function readCachedPreferences(): Preferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? DEFAULT_PREFERENCES : normalizePreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

/** 写入首屏缓存。 */
export function cachePreferences(preferences: Preferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // 缓存写不进去只意味着下次启动会闪一下，不值得打扰用户。
  }
}

/**
 * 把偏好落到 DOM 上。
 *
 * 三件事：
 * * `data-mb-theme` —— **`system` 时必须删掉属性**，而不是写 `system`。
 *   令牌层的跟随系统逻辑靠的是"属性不存在"，写个 `data-mb-theme="system"`
 *   会让选择器 `:not([data-mb-theme])` 全部落空，主题卡在浅色。
 * * `data-mb-layout` —— 版式覆盖的挂载点（§5.3：版式 = 一组令牌覆盖，不是四套 CSS）
 * * `--app-doc-scale` —— 正文字号倍数。只作用于文档区域，不动界面外壳：
 *   用户放大正文是为了读得舒服，不该连带把工具栏也放大。
 */
export function applyPreferences(preferences: Preferences): void {
  const root = document.documentElement;

  if (preferences.theme === 'system') {
    root.removeAttribute('data-mb-theme');
  } else {
    root.setAttribute('data-mb-theme', preferences.theme);
  }

  root.setAttribute('data-mb-layout', preferences.layout);
  root.style.setProperty('--app-doc-scale', String(preferences.fontScale));
}
