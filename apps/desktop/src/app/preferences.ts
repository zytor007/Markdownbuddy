/**
 * 阅读偏好：主题、字号、版式、**界面语言**。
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
 * 版式、正文字体和阅读间距是本机偏好，仅保存在 localStorage。
 *
 * ## 为什么主题是"跟随系统"而不是亮/暗二选一
 *
 * 令牌层已经把这一档做出来了：`<html>` 上**没有** `data-mb-theme` 时，CSS 用
 * `@media (prefers-color-scheme: dark) :root:where(:not([data-mb-theme]))` 跟着
 * 系统走；贴了属性才覆盖。所以"跟随系统"不需要监听媒体查询、不需要 JS 参与，
 * 只要**不写属性**。这也是默认值。
 */
import {
  DEFAULT_LANGUAGE,
  detectLanguage,
  normalizeLanguage,
  setLanguage,
  t,
  type LanguageChoice,
} from '../locales/i18n.ts';
import { MESSAGE_KEYS, type MessageKey } from '@markdownbuddy/md-render';

/** 主题档位。 */
export type ThemeChoice = 'system' | 'light' | 'dark';

/** 文档版式。M0 只落两档骨架，M4 补齐四种（§5.3）。 */
export type LayoutChoice = 'technical' | 'paper';

/**
 * 编辑态三档（`docs/02` §9 M3）：阅读 / 编辑 / 源码。
 *
 * ## 为什么它是**全局**一档，而不是"每份文档记住自己那一档"
 *
 * 按文档记更贴近 Obsidian 的手感，代价是要多一张 `path → mode` 的表，
 * 还要处理"文档被删/改名之后那条记录怎么办"。而**全局**这一档是**向前兼容**的：
 * 将来真想加"按文档覆盖"时是增量的 —— 没有记录就退回全局值，持久化格式不用动。
 * 反过来（先按文档记、再想退回全局）要写迁移。
 *
 * ## 为什么它必须在 localStorage 镜像里（`readCachedPreferences`）
 *
 * 理由比主题更硬。主题进缓存是为了**不闪一下白**；三态进缓存是为了**别白挂一次正文**：
 * `bootstrap` 是异步的（要过 IPC 读会话），在那之前 store 用的是缓存里的值。
 * 缓存里要是没有这一档，第一次渲染永远按"阅读"来 —— 于是"上次在用编辑态"的用户
 * 每次启动都会先**解析并挂载一整份文档**（`renderDocument` + `DocumentBody`），
 * 一帧之后才切成编辑器。那不是闪一下，那是白干一次全文档解析。
 */
export type ViewMode = 'read' | 'edit' | 'source';

export const READING_FONTS = ['auto', 'sans', 'serif'] as const;
export type ReadingFont = typeof READING_FONTS[number];
export const READING_SPACING = ['compact', 'normal', 'relaxed'] as const;
export type ReadingSpacing = typeof READING_SPACING[number];

/** 一组阅读偏好。 */
export interface Preferences {
  readonly theme: ThemeChoice;
  readonly fontScale: number;
  readonly layout: LayoutChoice;
  readonly readingFont: ReadingFont;
  readonly readingSpacing: ReadingSpacing;
  readonly mode: ViewMode;
  /**
   * 界面语言。
   *
   * ⚠️ 它住在这里（而不是住在 `locales/` 里），因为**它是一份会落盘的偏好**：
   * 与主题 / 版式 / 三态并排，走同一条三层持久化（会话文件权威 → `bootstrap` 写回 →
   * localStorage 镜像防闪，工作约定 11）。`locales/languages.ts` 只管"有哪几门"，
   * 不管"用户选了哪门" —— 那两件事分成两个文件，是因为前者是常量、后者是状态。
   */
  readonly language: LanguageChoice;
  /**
   * 用户自己加的网盘同步目录（T12e）。
   *
   * 与别的偏好不同，它**不是**"界面长什么样"，而是喂给 Rust 判定规则的一条
   * 输入：命中这些目录（或它们的子目录）的路径会被降级为轮询。
   * 所以它既要落盘（换台机器/重启之后还得算同一件事），也要能被
   * `watch_set` 每一次都带上。
   *
   * 内置识别表在 `crates` 那一侧（`sync.rs`），这里只装**用户加的那些**。
   */
  readonly syncDirs: readonly string[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  fontScale: 1,
  layout: 'technical',
  readingFont: 'auto',
  readingSpacing: 'normal',
  // 默认阅读态 —— 这个产品首先是一个阅读器。
  mode: 'read',
  // ⚠️ 这一格**几乎不会被用到**：它只在"谁都没说"时兜底，而"会话没说"那一路走的是
  // `detectLanguage(navigator.language)`（见 `store.ts` 的 `bootstrap`）。
  // 留着它是因为 `Preferences` 的每一格都必须有值 —— 不是因为它是一份产品默认。
  // ~ `Preferences` ~ ~ ~
  language: DEFAULT_LANGUAGE,
  // 空数组，不是 `undefined`：这个字段会一路传到 Rust 的 `Vec<String>`，
  // 而"没设"与"空清单"在那边是同一件事 —— 在前端分两种写法只会多一种状态。
  syncDirs: [],
};

/** 主题档位，用于在工具栏里循环切换。 */
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];

/**
 * 三组界面标签：**这里存键，字在语言表里**（`locales/zh-CN.ts` 与 `en-US.ts`）。
 *
 * ⚠️ 为什么不是 T12d 之前那种 `Record<ThemeChoice, string>` 的"直接存字"——
 * 三条理由，第一条是硬的：
 *
 * 1. **模块级的 `t(...)` 会在 import 那一刻就翻好**，于是切语言时它永远不会变。
 *    那是本批最典型的静默故障（"切了语言，有一部分没变"），而且它看起来完全正常：
 *    对话框照开、按钮照按、只有那几个词停在旧语言上。存键、取值走函数，
 *    就把"什么时候翻"交回给**渲染那一刻**。
 * 2. 键集中在这里，`Settings` 与 `ModeSwitch` 不必各自维护一张"哪一档对应哪个键"的表。
 * 3. `Record<ThemeChoice, MessageKey>` 这个类型 ⇒ **少一档编译错**（与语言表同一条手法）。
 *
 * `*_CHOICES` 与这三张键表是一一对应的，`preferences.test.ts` 有判据钉着。
 */
export const THEME_LABEL_KEYS: Readonly<Record<ThemeChoice, MessageKey>> = {
  system: MESSAGE_KEYS.prefsThemeSystem,
  light: MESSAGE_KEYS.prefsThemeLight,
  dark: MESSAGE_KEYS.prefsThemeDark,
};

/** 主题档位的人话。**在渲染时调用**（别在模块级调，理由见上）。 */
export function themeLabel(theme: ThemeChoice): string {
  return t(THEME_LABEL_KEYS[theme]);
}

export const LAYOUT_CHOICES: readonly LayoutChoice[] = ['technical', 'paper'];

/** 版式档位的键。 */
export const LAYOUT_LABEL_KEYS: Readonly<Record<LayoutChoice, MessageKey>> = {
  technical: MESSAGE_KEYS.prefsLayoutTechnical,
  paper: MESSAGE_KEYS.prefsLayoutPaper,
};

/** 版式档位的人话。 */
export function layoutLabel(layout: LayoutChoice): string {
  return t(LAYOUT_LABEL_KEYS[layout]);
}

/** 三态，用于工具栏上的三档切换。顺序即界面上的顺序（由浅到深）。 */
export const VIEW_MODE_CHOICES: readonly ViewMode[] = ['read', 'edit', 'source'];

/** 三态档位的键。 */
export const VIEW_MODE_LABEL_KEYS: Readonly<Record<ViewMode, MessageKey>> = {
  read: MESSAGE_KEYS.prefsModeRead,
  edit: MESSAGE_KEYS.prefsModeEdit,
  source: MESSAGE_KEYS.prefsModeSource,
};

/** 三态档位的人话。 */
export function viewModeLabel(mode: ViewMode): string {
  return t(VIEW_MODE_LABEL_KEYS[mode]);
}

/** 字号缩放的上下限与步长。 */
export const FONT_SCALE_MIN = 0.875;
export const FONT_SCALE_MAX = 1.5;
export const FONT_SCALE_STEP = 0.0625;

const STORAGE_KEY = 'markdownbuddy.preferences';

/**
 * 把一个来路不明的值收窄成三态之一；认不出来交回 `null`。
 *
 * ⚠️ 交回 `null` 而**不是**默认档，是这一对函数的全部要点：调用方要能区分
 * "会话里写着 `source`"与"会话里没有这一项 / 写着一段垃圾"。
 *
 * * `normalizePreferences` 拿到 `null` → 用 `DEFAULT_PREFERENCES.mode`；
 * * `bootstrap` 拿到 `null` → 用**首屏缓存**里那一档（见 `store.ts` 的注释）。
 *
 * 要是这里直接返回默认档，bootstrap 就没法区分"会话说阅读"与"会话没说"，
 * 于是旧会话（T9b 之前写下的、没有 `mode` 这一项）会把用户缓存的编辑态**重置**成阅读态
 * —— 正是 `layout` 那条坑的同一形状。
 */
export function normalizeViewMode(input: unknown): ViewMode | null {
  return VIEW_MODE_CHOICES.find((choice) => choice === input) ?? null;
}

/** 把任意输入夹成一个合法的偏好对象。坏数据一律退回默认值。 */
export function normalizePreferences(input: unknown): Preferences {
  if (typeof input !== 'object' || input === null) {
    return DEFAULT_PREFERENCES;
  }

  const raw = input as Partial<Record<keyof Preferences, unknown>>;

  const theme = THEME_CHOICES.find((choice) => choice === raw.theme) ?? DEFAULT_PREFERENCES.theme;
  const layout = LAYOUT_CHOICES.find((choice) => choice === raw.layout) ?? DEFAULT_PREFERENCES.layout;
  const mode = normalizeViewMode(raw.mode) ?? DEFAULT_PREFERENCES.mode;
  const language = normalizeLanguage(raw.language) ?? DEFAULT_PREFERENCES.language;

  const scale = typeof raw.fontScale === 'number' && Number.isFinite(raw.fontScale)
    ? clampFontScale(raw.fontScale)
    : DEFAULT_PREFERENCES.fontScale;

  return {
    theme,
    fontScale: scale,
    layout,
    readingFont: READING_FONTS.find(value => value === raw.readingFont) ?? DEFAULT_PREFERENCES.readingFont,
    readingSpacing: READING_SPACING.find(value => value === raw.readingSpacing) ?? DEFAULT_PREFERENCES.readingSpacing,
    mode,
    language,
    syncDirs: normalizeSyncDirs(raw.syncDirs),
  };
}

/**
 * 同步目录清单的条数上限。
 *
 * 与 Rust 侧 `session::MAX_SYNC_DIRS` **是同一个数，且必须一起改** ——
 * 两边都做上限是有意的：Rust 那一份挡的是手改过的 `session.json`
 * （判定循环在那边），TS 这一份挡的是输入框里粘进来的几千行
 * （每次按键都要重新规范化）。任何一边单独把关，另一边都会成为入口。
 */
export const MAX_SYNC_DIRS = 32;

/**
 * 把任意输入规范成一份干净的同步目录清单。
 *
 * 纯函数，与 `normalizeViewMode` / `normalizeLanguage` 同款 ——
 * 用例可以拿 `undefined`、字符串、`null`、超长数组直接喂它。
 *
 * 规则（与 Rust 的 `session::set_sync_dirs` 逐条对应）：
 *
 * * 非数组 ⇒ 空清单（**不**猜、**不**抛）
 * * 每项 trim；非字符串或 trim 后为空 ⇒ 丢掉
 * * 去重（保首个）
 * * 超过 [`MAX_SYNC_DIRS`] 截断（保前 N 个）
 *
 * ⚠️ 除了 trim，**不做**别的规范化：`~` 要不要展开、大小写要不要统一、
 * 反斜杠要不要换成正斜杠，都是 Rust 判定时的事（那边按**路径段**比较，
 * 天然对分隔符与大小写不敏感）。在这一层再动一次，只会多出第二份口径。
 */
export function normalizeSyncDirs(input: unknown): readonly string[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const item of input) {
    if (typeof item !== 'string') {
      continue;
    }

    const trimmed = item.trim();
    if (trimmed === '' || seen.has(trimmed)) {
      continue;
    }

    seen.add(trimmed);
    cleaned.push(trimmed);

    if (cleaned.length === MAX_SYNC_DIRS) {
      break;
    }
  }

  return cleaned;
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
  const raw = readCachedRaw();
  return raw === undefined ? DEFAULT_PREFERENCES : normalizePreferences(raw);
}

/**
 * 同步读出首屏缓存里的**语言**；**缓存没说就交回 `null`**。
 *
 * ⚠️ 它与 `readCachedPreferences()` 里那一格的区别，就是这枚 `null`：那里认不出来会退回
 * `DEFAULT_PREFERENCES.language`，于是"缓存没说"与"缓存说了 zh-CN"长得一模一样。
 * 而 `bootstrap` 必须分得清这两者：
 *
 * * 分不清的第一个后果：用户选了英文（缓存里有）、而会话写失败了
 *   —— 那他的英文界面会悄悄变回中文；
 * * 第二个后果：真正的首次启动（两边都没有）会被编一个默认值，
 *   而那一档该走检测。
 *
 * 这是 `normalizeViewMode` / `normalizeLanguage` 那条"认不出来就交回 `null`"的同一手法。
 */
export function readCachedLanguage(): LanguageChoice | null {
  const raw = readCachedRaw();
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return null;
  }
  return normalizeLanguage((raw as { language?: unknown }).language);
}

/**
 * 读并解析首屏缓存；**没有、坏了、读不了都交回 `undefined`**。
 *
 * 抽出来只为了让上面两个读取者共用**一次**解析（两处各写一遍
 * `JSON.parse` 的话，"缓存格式变了”这件事就有两个地方需要同时改）。
 */
function readCachedRaw(): unknown {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * 首屏那一份偏好：缓存里有什么用什么，**唯独语言那一格在缓存没说时走检测**。
 *
 * 为什么语言要特别对待：其余几格的默认值就是产品默认，"先按默认画一帧"
 * 没有代价；而语言的默认值是**中文** —— 英文用户会先看到一帧中文再跳成英文，
 * 而那正是首屏镜像要消灭的那类闪烁。
 *
 * ⚠️ `main.tsx`（贴到 `<html>` 上）与 `store` 的初始状态必须用**同一个**函数：
 * 两处各算一遍的话，"已经贴到 DOM 上的那一份"与"store 里的那一份"
 * 会在首屏就不一致（工作约定 11 那条铁律的前提）。
 */
export function readFirstPaintPreferences(): Preferences {
  const cached = readCachedPreferences();
  return { ...cached, language: readCachedLanguage() ?? detectLanguage(navigator.language) };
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
 * 把偏好落到 DOM **与全局状态**上。
 *
 * 四件事：
 * * `data-mb-theme` —— **`system` 时必须删掉属性**，而不是写 `system`。
 *   令牌层的跟随系统逻辑靠的是"属性不存在"，写个 `data-mb-theme="system"`
 *   会让选择器 `:not([data-mb-theme])` 全部落空，主题卡在浅色。
 * * `data-mb-layout` —— 版式覆盖的挂载点（§5.3：版式 = 一组令牌覆盖，不是四套 CSS）
 * * `--app-doc-scale` —— 正文字号倍数。只作用于文档区域，不动界面外壳：
 *   用户放大正文是为了读得舒服，不该连带把工具栏也放大。
 * * `lang` 与**当前语言** —— 见下面那一段。
 *
 * ## 为什么语言在这里落，而三态（`mode`）不在这里落
 *
 * 三态的 DOM 真源是 `App.tsx` 上的 `data-mode`（那个文件里讲了为什么），
 * 再往 `<html>` 上写一份就是造第二份真源。语言不一样，它有两个**必须**在这里做的理由：
 *
 * 1. `setLanguage(...)` —— 查表器（`locales/i18n.ts` 的 `t`）读的是那份模块级状态。
 *    这里是"偏好被应用"的唯一入口（`main.tsx` 首屏一次、`store.commitPreferences`
 *    每次变更一次），于是它同时就是**切语言的唯一入口**。放在别处的话，
 *    "哪条路会切语言"就散成了两三条，而漏掉任何一条的症状都是"有一部分没跟着变"。
 * 2. `<html lang="…">` —— 它是**无障碍**要的那个属性，不是样式：读屏按它挑发音。
 *    `index.html` 里写死着 `lang="zh-CN"`，界面切成英文后若不改它，英文正文会被
 *    用中文音库念出来 —— T12c 那六项无障碍刚收过口，这里不能漏。
 *    （它不构成"第二份真源"：属性由这份偏好派生，没有任何地方把它读回来做判断。）
 *
 * ⚠️ 主题与版式必须落在 React 挂载**之前**（否则闪一下白 / 闪一下窄版式），
 * 语言同理：首屏缓存那条路（`main.tsx`）会在渲染任何东西之前调本函数。
 */
export function applyPreferences(preferences: Preferences): void {
  const root = document.documentElement;

  if (preferences.theme === 'system') {
    root.removeAttribute('data-mb-theme');
  } else {
    root.setAttribute('data-mb-theme', preferences.theme);
  }

  root.setAttribute('data-mb-layout', preferences.layout);
  if (preferences.readingFont === 'auto') root.removeAttribute('data-mb-reading-font');
  else root.setAttribute('data-mb-reading-font', preferences.readingFont);
  if (preferences.readingSpacing === 'normal') root.removeAttribute('data-mb-reading-spacing');
  else root.setAttribute('data-mb-reading-spacing', preferences.readingSpacing);
  root.style.setProperty('--app-doc-scale', String(preferences.fontScale));

  // 先把查表器切过去，再写 `lang`：前者是"因"（后面所有取词都按它走），
  // 后者是给它配套的无障碍标注。
  setLanguage(preferences.language);
  root.lang = preferences.language;
}