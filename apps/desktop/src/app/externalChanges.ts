import type { DocumentSnapshot } from '../ipc/types.ts';
import { classifyChange, promptFor, type ChangePrompt, type ChangeVerdict } from '../shell/external.ts';
import { CHANGED_ON_DISK_CODE } from './save.ts';
import type { AppState } from './store.ts';

// ── 外部变更（T9e）──────────────────────────────────────────────────────

/**
 * 一次待用户处理的磁盘变更。
 *
 * ⚠️ 装的是**整份快照**，不只是正文。理由是"接受"那一步要拿它当下一份
 * `document`：快照里的 `byteLen` / `modifiedMs` / `contentHash` 是刚读回来的磁盘事实，也就是
 * 下一次保存要比的并发令牌。只存正文的话，用户接受完磁盘版本、接着一保存就撞上
 * "文件被别的程序改过了" —— 而那个提示此时毫无道理。
 */
export interface ExternalChange {
  readonly path: string;
  readonly snapshot: DocumentSnapshot;
  readonly verdict: ChangeVerdict;
  /**
   * 差异视图开着没有。
   *
   * ⚠️ 它**不**是"要不要弹横幅"（那是 `promptFor(verdict).show`）。两件事分开
   * 是因为它们的寿命不同：横幅活到用户处理掉这次变更为止，而差异视图是用户
   * 按一下「查看差异」才展开的一层，随时可以收起。
   */
  readonly diffOpen: boolean;
}

/**
 * 这次变更在界面上表现成什么。`null` = 没有待处理的变更。
 *
 * ⚠️ **派生**，不是存进状态的第二个字段：`promptFor` 是 `verdict` 的纯函数，
 * 存两份的话它们迟早会分叉，而分叉的症状是"横幅上的按钮与它说的话对不上"。
 * 组件一律走这里，**不许自己判"要不要给接受按钮"**（见 `shell/external.ts`）。
 */
export function externalPromptOf(external: ExternalChange | null): ChangePrompt | null {
  return external === null ? null : promptFor(external.verdict);
}

/**
 * 后台标签的磁盘变更 —— 只记路径，不进 store。
 *
 * ## 为什么后台标签要单独记一笔
 *
 * 判定要用的三个文本里有两个（`localText` / `savedText`）只有**活动**文档才有：
 * 其余标签的正文住在 `tabStash` 里（模块级的 `Map`，见那里的注）。所以一条
 * "后台标签的文件被改了"的通知在收到的那一刻**判定不了**。
 *
 * 而它必须被记下来。不记的话：AI 改了某个后台标签的文件，用户切过去看到的是
 * 离开时那份内容，而屏幕上**没有任何东西**提示它已经在磁盘上被改过 ——
 * 他会以为这就是文件现在的样子。
 *
 * ## 为什么键是路径、以及什么时候被清
 *
 * 路径就是标签的身份（同 `tabStash`）。清除有四处：切到它（走一次判定）、
 * 它被关掉、它被重新读盘（`loadDocument` 读的就是磁盘，不陈旧了），
 * 以及一次运行的开始（`bootstrap`）。
 */
export const staleTabs = new Set<string>();
export const externalReads = new Map<string, symbol>();

// 磁盘通知、继续编辑和撤销都要用同一组版本判定。正文一致时只更新磁盘元数据。
export function reconcileExternal(
  state: AppState,
  document: DocumentSnapshot,
  snapshot: DocumentSnapshot,
): Partial<AppState> {
  const verdict = classifyChange({
    diskText: snapshot.text,
    savedText: state.savedText,
    localText: document.text,
  });
  if (verdict === 'same' || verdict === 'converged') {
    return {
      document: { ...snapshot, text: document.text },
      savedText: snapshot.text,
      external: null,
      ...(verdict === 'converged' && state.error?.code === CHANGED_ON_DISK_CODE ? { error: null } : {}),
    };
  }

  return {
    document,
    external: {
      path: document.path,
      snapshot,
      verdict,
      diffOpen: state.external?.path === document.path && state.external.diffOpen,
    },
  };
}
