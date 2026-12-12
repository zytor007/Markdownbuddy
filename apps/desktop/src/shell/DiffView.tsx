/**
 * 差异视图 —— 外部变更横幅上「查看差异」展开的那一层（T9e）。
 *
 * ## 为什么是一层浮层，而不是横幅里展开一段
 *
 * 差异要读**行**。横幅是外壳里的一条细带（`--mb-text-xs`、没有等宽字），
 * 把它撑开成一块能读代码的区域，等于让一条提示条兼职成一个阅读面板 ——
 * 而横幅那一行的排版（图标 / 正文 / 按钮三段横排）根本撑不住。
 *
 * 与命令面板、设置面板同一个形状：铺满视口的遮罩 + 一块面板。层级见 `app.css`
 * 的层级阶梯（它比 Viewer 高、比命令面板低 —— 面板是用户最后按下的那一下）。
 *
 * ## 这一层只做渲染
 *
 * 四件事全在别处，因为它们的错法在组件里验不了（本仓没有 `.test.tsx`）：
 *
 * | 判断 | 住在哪 |
 * |---|---|
 * | 这一行是加 / 减 / 上下文 | `shell/diff.ts` 的 `diffLines` |
 * | 屏幕上画哪几行（裁上下文 + 总数上限） | 同文件的 `collapseUnchanged` |
 * | 加减号是哪个方向 | 同文件的 `directionNote()`（方向由 `diffLines` 的调用方定） |
 * | 该不该给「丢弃本地改动」那个按钮 | `shell/external.ts` 的 `promptFor` |
 *
 * ⚠️ **组件不许自己判"要不要给接受按钮"** —— 那是本批最要紧的一条决策
 * （有未保存改动时给接受 = 一键丢数据）。它只读 `prompt.forceAccept`。
 *
 * ## 行号与滚动
 *
 * 刻意**不显示行号**：一份 diff 的两侧行号是两套数（磁盘上第几行 / 手上第几行），
 * 而这里的正文是统一格式（`-` 与 `+` 混排），一个数字列说不清是哪个。
 * 与其给一个含糊的数字，不如不给 —— 用户要的是"改了什么"，不是"在第几行"。
 */

import { useEffect, useRef } from 'react';

import { externalPromptOf, useAppStore } from '../app/store.ts';
import {
  coarseNote,
  collapseUnchanged,
  diffLines,
  directionNote,
  SKIP_KIND,
  skipLabel,
} from './diff.ts';
import { forceAcceptLabel } from './external.ts';
import { activeElementOf, focusStack, restoreFocus } from './focus.ts';
import { IconClose } from './icons.tsx';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
export function DiffView() {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const external = useAppStore((state) => state.external);
  const document = useAppStore((state) => state.document);
  const acceptExternal = useAppStore((state) => state.acceptExternal);
  const dismissExternal = useAppStore((state) => state.dismissExternal);
  const toggleDiff = useAppStore((state) => state.toggleDiff);

  // ⚠️ 按**路径**核对，与 `acceptExternal` 里那道守卫同一个理由：这一层画的是
  // "手上这份 vs 磁盘那份"，而两份都可能在这期间换掉。对不上的时候宁可什么都不
  // 画 —— 画一份错位的对照比不画更糟（用户会照着一份假的差异做决定）。
  const visible = !(
    external === null ||
    !external.diffOpen ||
    document === null ||
    document.path !== external.path
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!visible) {
      if (dialog?.open) {
        dialog.close();
      }
      // ⚠️ 这一句在 `dialog?.open` 判断的**外面**：「这一层记过账」与「dialog 是不是
      // 开着」是两件事。塞进那个 `if` 里的话，一旦出现"记了账而 dialog 已经合上"
      // （`showModal()` 抛了、或别的路径把它关了），这一层就**永远弹不掉** ——
      // 它会一直占着栈顶，之后关掉任何别的浮层时焦点都被它挡着。
      restoreFocus(focusStack.dismiss('diff'));
      return;
    }
    if (dialog === null) {
      return;
    }
    if (!dialog.open) {
      // ⚠️ 顺序：**先 `capture` 再 `showModal()`**。`showModal()` 会把焦点搬进
      // dialog 内部，之后再读 `activeElement` 读到的就不是"打开它的那个元素"了。
      focusStack.capture('diff', activeElementOf(globalThis.document));
      dialog.showModal();
    }
    requestAnimationFrame(() => {
      if (dialogRef.current?.open) {
        initialFocusRef.current?.focus({ preventScroll: true });
      }
    });
  }, [document?.path, external?.path, visible]);

  // App 在关闭状态下卸载原生 dialog；卸载时仍要关闭节点并清理焦点栈。
  useEffect(() => () => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    }
    restoreFocus(focusStack.dismiss('diff'));
  }, []);

  const prompt = externalPromptOf(external);
  // 方向**只有一个**：`before` 是手上这份，`after` 是磁盘上那份。
  // 反过来写的话屏幕上每个加减号的含义都翻过来，而两边都"看起来像一份 diff"。
  const diff = visible && document !== null && external !== null
    ? diffLines(document.text, external.snapshot.text)
    : null;
  const rows = diff === null ? [] : collapseUnchanged(diff);

  return (
    <dialog
      id="app-diff-dialog"
      ref={dialogRef}
      className="app-diff-backdrop"
      aria-modal="true"
      aria-labelledby="app-diff-title"
      onCancel={(event) => {
        event.preventDefault();
        toggleDiff();
      }}
    >
      {diff === null ? null : (
        <div className="app-diff-dialog">
          <div className="app-diff-head">
            <h2 id="app-diff-title" className="app-diff-title">{t(MESSAGE_KEYS.diffTitle)}</h2>
            <span className="app-diff-stat">
              +{diff.stat.added} −{diff.stat.removed}
            </span>
            <button
              ref={initialFocusRef}
              type="button"
              className="app-button app-button--icon"
              onClick={toggleDiff}
              aria-label={t(MESSAGE_KEYS.diffClose)}
            >
              <IconClose />
            </button>
          </div>

          <p className="app-diff-note">{directionNote()}</p>
          {/* 降级那一句必须出现：屏幕上那份"整块替换"不是真实的改动形状，
              不说一句的话，用户会以为 AI 把整篇重写了一遍。 */}
          {diff.coarse ? <p className="app-diff-note">{coarseNote()}</p> : null}

          <div className="app-diff-body">
            {rows.map((row, index) => (
              // ⚠️ 下标当 key：这一列是**只读的、一次算完的**，没有重排、没有
              // 内部状态。用内容当 key 反而会在两份内容相同的行之间串位。
              <div key={index} className="app-diff-line" data-kind={row.kind}>
                {row.kind === SKIP_KIND ? skipLabel(row.hidden) : row.text}
              </div>
            ))}
          </div>

          <div className="app-diff-actions">
            {/* ⚠️ 这个按钮**只在 `forceAccept` 时出现**，也就是只在"本地有未保存
                改动"那一档。它的文案是 `forceAcceptLabel()` —— 那句以"丢弃"开头、
                带"本地"二字的长句。横幅上刻意没有这个入口，差异视图里才有，
                而且必须把代价写在按钮上。 */}
            {prompt?.forceAccept && external ? (
              <button type="button" className="app-button" onClick={() => acceptExternal(external)}>
                {forceAcceptLabel()}
              </button>
            ) : null}
            {/* 收起差异视图，**不**处理这次变更 —— 横幅还在，用户随时能回来。
                它与「拒绝」是两件事：那是丢掉这次变更，这是先不看了。 */}
            <button type="button" className="app-button" onClick={toggleDiff}>
              {t(MESSAGE_KEYS.diffCollapse)}
            </button>
            <button type="button" className="app-button" onClick={dismissExternal}>
              {t(MESSAGE_KEYS.diffReject)}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
