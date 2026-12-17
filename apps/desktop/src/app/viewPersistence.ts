import { sessionSaveView } from '../ipc/index.ts';
import type { ViewUpdate } from '../ipc/types.ts';
import { applyPreferences, cachePreferences, type Preferences } from './preferences.ts';
import type { AppState } from './store.ts';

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

/**
 * 组装一次视图更新的载荷。
 *
 * ⚠️ 两条落盘路径（去抖的与立刻的）**共用**这一份 —— 各写一份必然分叉，
 * 而分叉的症状是"某一条路径少带了一个字段"：某个设置只在**某几种**操作下才记得住。
 */
function viewUpdateOf(state: AppState): ViewUpdate {
  return {
    // 契约：跟随系统 = **没有值**（`null`），不是字符串 `'system'`。
    theme: state.preferences.theme === 'system' ? null : state.preferences.theme,
    fontScale: state.preferences.fontScale,
    mode: state.preferences.mode,
    // ⚠️ 与 `mode` 同一档：**每一档都有值**，没有"清空"这种状态。
    language: state.preferences.language,
    scrollRatio: state.progress,
    // 用户自定义的同步目录也落盘（T12e）。它是**偏好**、与滚动位置不同，
    // 所以不跟着 `scheduleViewSave` 那 600ms 去抖 —— 见 `setSyncDirs`。
    syncDirs: state.preferences.syncDirs,
  };
}

export function scheduleViewSave(get: () => AppState): void {
  if (viewSaveTimer !== null) {
    clearTimeout(viewSaveTimer);
  }

  viewSaveTimer = setTimeout(() => {
    viewSaveTimer = null;
    const { document } = get();

    // 失败不提示：视图设置写不进去不值得打断阅读。
    void sessionSaveView(document?.path ?? '', viewUpdateOf(get())).catch(() => undefined);
  }, VIEW_SAVE_DELAY_MS);
}

/**
 * 立刻落盘，不等去抖。
 *
 * ⚠️ 只有**单次刻意动作**才走这条路，今天只有 `setMode`。
 *
 * 去抖存在的理由是"滚动时进度每秒会变几十次"（见 `VIEW_SAVE_DELAY_MS` 的注释）。
 * 切三态不是那种事件：用户点一下、然后可能马上就关窗口。走 600ms 去抖意味着
 * "切到编辑态、立刻退出"会**丢掉这一档** —— 下次启动又回到阅读态，
 * 而用户只会觉得"这个按钮有时候不灵"。
 */
export function saveViewNow(get: () => AppState): void {
  if (viewSaveTimer !== null) {
    // 待发的那次已经冗余了：它的载荷正是我们现在要发的这一份（同一个 `viewUpdateOf`）。
    clearTimeout(viewSaveTimer);
    viewSaveTimer = null;
  }

  const { document } = get();
  void sessionSaveView(document?.path ?? '', viewUpdateOf(get())).catch(() => undefined);
}

/** 应用并缓存一组偏好。 */
export function commitPreferences(
  set: (partial: Partial<AppState>) => void,
  preferences: Preferences,
): void {
  applyPreferences(preferences);
  cachePreferences(preferences);
  set({ preferences });
}

export function flushViewSave(get: () => AppState): void {
  if (viewSaveTimer !== null && get().document) saveViewNow(get);
}
