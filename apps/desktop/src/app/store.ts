/**
 * 应用状态。
 *
 * ## 为什么把"渲染树"也放进 store
 *
 * 大纲侧栏要标题、正文要节点。如果两边各自解析一次，就会得到两份锚点 ——
 * 而锚点必须一致（Slugger 的重名编号依赖遍历顺序），否则"点大纲跳转"会跳错。
 * 所以**一次解析、两处消费**：`openPath` 里解析一次，`rendered` 同时喂给两者。
 *
 * ## M0 的已知取舍
 *
 * 解析发生在主线程。实施方案 §4.1 把解析安排在 Worker 里，但 Worker 池是 M2 的
 * 交付物（`workers/`）。M0 先用主线程 + 实测；1MB / 2 万行的首屏预算（300ms）
 * 在这个规模上通常够用。这条取舍是**已知的、有主的**，不是忘了。
 */

import { renderDocument, type Heading, type RenderNode } from '@markdownbuddy/md-render';
import { create } from 'zustand';

import {
  assetUrl,
  initialDocument,
  MarkdownBuddyError,
  openDocument,
  pickDocument,
  pickSaveTarget,
  saveAsUtf8,
  sessionForget,
  sessionLoad,
  sessionRemember,
  sessionSaveView,
  toError,
} from '../ipc/index.ts';
import type { DocumentSnapshot, SessionData } from '../ipc/types.ts';
import {
  applyPreferences,
  cachePreferences,
  clampFontScale,
  DEFAULT_PREFERENCES,
  FONT_SCALE_STEP,
  type LayoutChoice,
  normalizePreferences,
  type Preferences,
  readCachedPreferences,
  type ThemeChoice,
} from './preferences.ts';

/** 一次解析的产物：正文节点 + 大纲。 */
interface RenderedDocument {
  readonly nodes: readonly RenderNode[];
  readonly headings: readonly Heading[];
}

/** 加载状态。 */
export type Status = 'idle' | 'loading' | 'ready' | 'error';

interface AppState {
  status: Status;
  document: DocumentSnapshot | null;
  rendered: RenderedDocument | null;
  session: SessionData | null;
  error: MarkdownBuddyError | null;
  notice: string | null;

  preferences: Preferences;
  outlineOpen: boolean;

  /** 阅读进度，0–1。 */
  progress: number;
  /** 当前所在章节的标题锚点。 */
  activeHeading: string | null;
  /**
   * 待恢复的滚动位置。
   *
   * 由"打开文档"写入、由正文组件消费一次后清空 —— 因为滚动恢复必须等正文
   * 真的挂载完才能做，而 store 这边不知道 DOM 什么时候就绪。
   */
  pendingScrollRestore: number | null;

  bootstrap: () => Promise<void>;
  openPath: (path: string) => Promise<void>;
  openViaDialog: () => Promise<void>;
  convertToUtf8: () => Promise<void>;
  forgetRecent: (path: string) => Promise<void>;

  setTheme: (theme: ThemeChoice) => void;
  cycleTheme: () => void;
  setLayout: (layout: LayoutChoice) => void;
  adjustFontScale: (delta: number) => void;
  setFontScale: (scale: number) => void;
  resetFontScale: () => void;
  toggleOutline: () => void;

  setProgress: (ratio: number) => void;
  setActiveHeading: (id: string | null) => void;
  consumeScrollRestore: () => void;

  dismissError: () => void;
  dismissNotice: () => void;
}

/**
 * 视图设置的落盘去抖。
 *
 * 滚动时进度每秒会变几十次，每次都写一次 IPC + 落盘既浪费又会让会话文件频繁
 * 重写。拖到停手之后再写一次就够了 —— 这里存的是"上次看到哪儿"，
 * 差最后半秒的滚动位置没有任何影响。
 *
 * 导出是为了让测试能**只接管这一只定时器**：测试里不能去动全局 `setTimeout`
 * （那会连 `node:test` 自己的超时机制一起接管），所以它需要一个能和别的定时器
 * 区分开的时长。
 */
export const VIEW_SAVE_DELAY_MS = 600;
let viewSaveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleViewSave(get: () => AppState): void {
  if (viewSaveTimer !== null) {
    clearTimeout(viewSaveTimer);
  }

  viewSaveTimer = setTimeout(() => {
    viewSaveTimer = null;
    const { document, preferences, progress } = get();

    // 失败不提示：视图设置写不进去不值得打断阅读。
    void sessionSaveView(document?.path ?? '', {
      theme: preferences.theme === 'system' ? null : preferences.theme,
      fontScale: preferences.fontScale,
      scrollRatio: progress,
    }).catch(() => undefined);
  }, VIEW_SAVE_DELAY_MS);
}

/** 应用并缓存一组偏好。 */
function commitPreferences(
  set: (partial: Partial<AppState>) => void,
  preferences: Preferences,
): void {
  applyPreferences(preferences);
  cachePreferences(preferences);
  set({ preferences });
}

export const useAppStore = create<AppState>()((set, get) => ({
  status: 'idle',
  document: null,
  rendered: null,
  session: null,
  error: null,
  notice: null,

  // 首屏先用缓存里的偏好，异步读到会话之后再覆盖。
  //
  // 这里必须是 `readCachedPreferences()` 而不是 `DEFAULT_PREFERENCES`：
  // `main.tsx` 在渲染之前已经按缓存把主题/版式贴到 `<html>` 上了，store 要是
  // 从默认值起步，工具栏就会显示"跟随系统"和 100% 字号，而页面已经是深色 125%
  // —— 一直错到 bootstrap 读完会话为止；会话读失败时它会一直错着。
  preferences: readCachedPreferences(),
  outlineOpen: true,

  progress: 0,
  activeHeading: null,
  pendingScrollRestore: null,

  async bootstrap() {
    set({ status: 'loading' });

    try {
      const session = await sessionLoad();
      const preferences = normalizePreferences({
        // 会话里 `theme: null` 表示"跟随系统"，正好和 ThemeChoice 的 'system' 对应。
        theme: session.view.theme ?? 'system',
        fontScale: session.view.fontScale ?? DEFAULT_PREFERENCES.fontScale,
        layout: get().preferences.layout,
      });

      // 会话是权威，覆盖缓存。
      commitPreferences(set, preferences);
      set({ session });

      // 命令行带的文件（Windows / Linux 双击 .md 走这里）。
      const fromArgv = await initialDocument();
      if (fromArgv) {
        await get().openPath(fromArgv.path);
        return;
      }

      // 没有命令行参数就看上次打开的是哪个，还在的话直接续上。
      const last = session.view.lastPath;
      if (last) {
        await get().openPath(last);
        return;
      }

      set({ status: 'idle' });
    } catch (reason) {
      set({ status: 'error', error: toError(reason) });
    }
  },

  async openPath(path) {
    set({ status: 'loading', error: null, notice: null });

    try {
      const snapshot = await openDocument(path);

      // 解析一次，正文与大纲共用 —— 两处分别解析会得到两份锚点编号。
      // 图片路径在这里就转成 asset 协议地址，渲染树里存的已经是可加载的 URL。
      const rendered = renderDocument(snapshot.text, {
        resolveImage: (src) => assetUrl(src, snapshot.directory),
      });

      const session = await sessionRemember(path);
      const lastPath = session.view.lastPath;
      const restored = lastPath === snapshot.path ? session.view.scrollRatio : null;

      set({
        status: 'ready',
        document: snapshot,
        rendered: { nodes: rendered.nodes, headings: rendered.headings },
        session,
        progress: 0,
        activeHeading: rendered.headings[0]?.id ?? null,
        pendingScrollRestore: typeof restored === 'number' ? restored : null,
      });
    } catch (reason) {
      set({ status: 'error', error: toError(reason) });
    }
  },

  async openViaDialog() {
    try {
      const picked = await pickDocument();
      if (picked) {
        await get().openPath(picked);
      }
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async convertToUtf8() {
    const current = get().document;
    if (!current) {
      return;
    }

    try {
      const target = await pickSaveTarget(current.path.replace(/(\.[^.]*)?$/, '-utf8$1'));
      if (!target) {
        return;
      }

      const report = await saveAsUtf8(current.path, target);
      // 转换后原文件一个字节都没动，所以这里不做"已保存"的暗示，只说事实：
      // 新文件在哪、用的是哪个编码。
      set({
        notice: `已另存为 UTF-8：${report.path}（原始文件未改动）`,
      });
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  async forgetRecent(path) {
    try {
      set({ session: await sessionForget(path) });
    } catch (reason) {
      set({ error: toError(reason) });
    }
  },

  setTheme(theme) {
    commitPreferences(set, { ...get().preferences, theme });
    scheduleViewSave(get);
  },

  cycleTheme() {
    const order: readonly ThemeChoice[] = ['system', 'light', 'dark'];
    const current = order.indexOf(get().preferences.theme);
    const next = order[(current + 1) % order.length] ?? 'system';
    get().setTheme(next);
  },

  setLayout(layout) {
    commitPreferences(set, { ...get().preferences, layout });
  },

  adjustFontScale(delta) {
    const scale = clampFontScale(get().preferences.fontScale + delta * FONT_SCALE_STEP);
    commitPreferences(set, { ...get().preferences, fontScale: scale });
    scheduleViewSave(get);
  },

  setFontScale(scale) {
    commitPreferences(set, { ...get().preferences, fontScale: clampFontScale(scale) });
    scheduleViewSave(get);
  },

  resetFontScale() {
    commitPreferences(set, { ...get().preferences, fontScale: 1 });
    scheduleViewSave(get);
  },

  toggleOutline() {
    set({ outlineOpen: !get().outlineOpen });
  },

  setProgress(ratio) {
    // 只认有限数。`Math.max(0, NaN)` 仍然是 NaN —— 它会一路传到状态栏显示成
    // "NaN%"，还会被写进会话。越界值照旧夹到 0–1，但"压根不是个数"整个忽略：
    // 给 NaN 找一个边界值是无意义的，那只是让它看起来像真的。
    // （Rust 侧 `apply_view_update` 对非有限值做同样的选择。）
    if (!Number.isFinite(ratio)) {
      return;
    }

    // 只在真的变了的时候写 store：滚动事件每秒触发几十次，无脑 set 会让
    // 整棵树反复重渲染。
    const next = Math.min(1, Math.max(0, ratio));
    if (Math.abs(next - get().progress) < 0.002) {
      return;
    }

    set({ progress: next });
    scheduleViewSave(get);
  },

  setActiveHeading(id) {
    if (get().activeHeading !== id) {
      set({ activeHeading: id });
    }
  },

  consumeScrollRestore() {
    set({ pendingScrollRestore: null });
  },

  dismissError() {
    set({ error: null });
  },

  dismissNotice() {
    set({ notice: null });
  },
}));
