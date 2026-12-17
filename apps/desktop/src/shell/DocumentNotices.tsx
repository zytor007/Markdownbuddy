import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useSyncExternalStore } from 'react';
import { useAppStore } from '../app/store.ts';
import { isEditorMode } from '../editor/modes.ts';
import { useT } from '../locales/useT.ts';
import { revealMissCopy } from '../editor/revealMessage.ts';
import { annotationMissCopy } from '../editor/annotation-placement.ts';
import { HIGHLIGHT } from '../reading/highlight.ts';

export default function DocumentNotices() {
  const t = useT();
  const mode = useAppStore(state => state.preferences.mode);
  const revealMiss = useAppStore((state) => state.revealMiss);
  const annotateMiss = useAppStore((state) => state.annotateMiss);
  // ⚠️ `getSnapshot` 必须是**引用稳定**的：`HIGHLIGHT.status()` 返回的是缓存过的
  // 快照对象，没变化时两次调用给同一个引用 —— 否则 React 会认为它一直在变，
  // 于是**无限重渲染**（而这是不会报错的那种挂法，只是风扇会响）。
  const highlight = useSyncExternalStore(HIGHLIGHT.subscribe, HIGHLIGHT.status);
  // 按 `reason` 查表；查不到（三种构造上到不了的）就是 `null` ⇒ 什么都不显示。
  // 与 `Banners.tsx` 里 `saveFailureMessage` 那个 `explained` 同一个模式：
  // **不许**在这里兜一句通用文案，那会把"这里缺一条文案"盖住。
  const missCopy = revealMiss === null ? null : revealMissCopy(revealMiss);
  // 行内批注（T11e 的接线批）。与上面**同一个模式**（按结论查表，查不到就不显示），
  // 但显示条件**不同** —— 见下面那一项的注。
  const annotateCopy = annotateMiss === null ? null : annotationMissCopy(annotateMiss);

  return (
    <>
      {isEditorMode(mode) && missCopy !== null ? (
        // `role="status"` 隐含 `aria-live="polite"`：屏幕阅读器会念出来。
        // 这条通道**本来就是无声的**（阅读态点一下格子没有任何视觉变化），
        // 所以它比普通提示更依赖这一句。
        <span className="app-status-item" role="status" title={missCopy.detail}>
          {missCopy.label}
        </span>
      ) : null}

      {annotateCopy !== null ? (
        // 行内批注（T11e 的接线批）。
        //
        // ⚠️ 与上面那一项**只差一个条件**：这里**不**判 `isEditorMode(mode)`。
        // 上面那句注释说"这句话说的是编辑态的事，摆到阅读态上就是错的"——
        // 而批注的六条理由里有一条恰恰相反：`read-mode` 说的**就是**"你在阅读态"。
        // 按当前档过滤会把最该说的那一句滤掉，用户按了键、屏幕上什么都没有 ——
        // 那正是本仓最不愿意留的一类毛病。
        //
        // 而"另一档的旧话留着"这件事由 `store.setMode` 挡着（切档即清），
        // 所以这里不需要再判一次档。
        <span className="app-status-item" role="status" title={annotateCopy.detail}>
          {annotateCopy.label}
        </span>
      ) : null}

      <span className="app-status-spacer" />

      {highlight.degraded ? (
        <button
          type="button"
          className="app-status-item app-status-action"
          data-tone="warning"
          onClick={() => {
            HIGHLIGHT.revive();
          }}
          title={
            t(MESSAGE_KEYS.statusHighlightDegraded, { reason: highlight.degradedReason ?? t(MESSAGE_KEYS.statusUnknownReason) }) +
            t(MESSAGE_KEYS.statusHighlightRetryHint)
          }
        >
          {t(MESSAGE_KEYS.statusHighlightRetry)}
        </button>
      ) : null}
    </>
  );
}
