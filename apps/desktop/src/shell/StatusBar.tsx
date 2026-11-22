/**
 * 底部状态栏。
 *
 * 这一条是整个应用里**唯一**把文件层的判断摆到用户面前的地方，所以它值得
 * 认真做：
 *
 * * 编码不是 UTF-8 → 一个警示标记。用户必须知道"自动保存已关闭"，
 *   否则他会以为自己在别的编辑器里改了就能存。
 * * 行尾是混合的 → 一个温和的提示。绝不用红色 —— 混合行尾**不是错误**，
 *   是文件现状；很多文件天生如此（比如刚合并过分支）。
 * * 右侧常驻编码名与行尾符。这两个值平时不该占据注意力，但需要时应当伸手可及，
 *   而不是藏在某个菜单里。
 *
 * 刻意**不做**的事：不提供"统一行尾"的一键按钮。那属于用户主动的格式转换
 * （`md-fs` 有 `convert_line_endings`），放在 M3 的编辑态里更合适 ——
 * 阅读态里放一个会重写整个文件的按钮，太容易被误点。
 *
 * ## 高亮降级徽标（T7b）
 *
 * 代码高亮跑在 Worker 池里，池有熔断与看门狗；任何一条失败路径都**降级回主线程**
 * （方案 §4.6：宁可慢，不能白屏）。于是"现在走的是主线程"是一个用户**应该知道**
 * 的状态：它不是错误，但它解释了两件事 —— 为什么大段代码会让滚动略钝，
 * 以及为什么值得点一下"重试"。
 *
 * 徽标本身就是一个按钮：点它 = `revive()`（复位熔断、把池补满）。
 * 这比"只显示不给动作"好，因为能看到这个徽标的人恰好就是想修它的人。
 * 它也是 `revive` 在生产上的**唯一**调用者 —— 没有它，那个方法就只有测试在走。
 *
 * ## 保存状态（T9b）
 *
 * 编辑态**没有自动保存**，落盘只有一条路：按保存键。于是"现在有没有没写进去的
 * 改动"必须一直在屏幕上 —— 否则用户唯一的判据就是"我记得刚才按过没有"。
 *
 * ⚠️ 徽标显示什么**不是**从 `dirty` 一个布尔量推出来的，而是
 * `savedText`（上一次真的写进磁盘的那一份）与 `document.text` 的比较结果
 * （`app/save.ts` 的 `isDirty`）。这一条差别在"保存请求还在飞、用户又打了一个字"
 * 时看得见：那一刻磁盘上是旧的一份，屏幕上是新的一份，徽标照旧写着"未保存"。
 * 用布尔量维护的话，保存成功那一下会把它清掉 —— 而那最后一个字从来没进过磁盘。
 *
 * 阅读态只在**有未保存内容**时才显示这个徽标：这个产品首先是一个阅读器，
 * 而"已保存"在阅读时不是信息，是一行噪音。
 *
 * ## 定位失败（T9c 第八批）
 *
 * 用户在阅读态点了表格里的一格、切到编辑态，而那一格**源码里没有位置**
 * （markdown-it 会把比表头窄的行补齐，补出来的格没有源码坐标）—— 这时光标
 * 不会动，用户看到的是"档切了，光标在别处"。
 *
 * 为什么这句话在**状态栏**而不是横幅：一次点击定位失败配不上一条横幅
 * （`tableReveal.ts` 头注那条立场不变），但它也**不能不说** —— 用户点的是
 * 一个**看得见的格子**，"点了没反应"会被读成"这个功能坏了"。
 *
 * ⚠️ 显示条件里带 `isEditorMode(mode)`：`store.revealMiss` 切回阅读态时**不清**
 * （用户可能来回切档），但这句话说的是编辑态的事，摆到阅读态上就是错的。
 * 它也不可关闭 —— 与"混合行尾"同一类：**文档的现状**，不是一次性通知；
 * 下一次点格子会把它覆盖掉。
 */

import { useSyncExternalStore } from 'react';

import { useAppStore } from '../app/store.ts';
import type { WatchPlan } from '../ipc/types.ts';
import { formatBytes, formatPercent } from '../app/format.ts';
import { isDirty } from '../app/save.ts';
import { builtinOffNote, pollingHint, pollingLabel } from './environment.ts';
import { isEditorMode } from '../editor/modes.ts';
import { revealMissCopy } from '../editor/tableReveal.ts';
import { annotationMissCopy } from '../editor/annotation-placement.ts';
import { HIGHLIGHT } from '../reading/highlight.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
export function StatusBar() {
  const t = useT();
  const document = useAppStore((state) => state.document);
  const progress = useAppStore((state) => state.progress);
  const mode = useAppStore((state) => state.preferences.mode);
  const savedText = useAppStore((state) => state.savedText);
  const saving = useAppStore((state) => state.saving);
  const revealMiss = useAppStore((state) => state.revealMiss);
  const annotateMiss = useAppStore((state) => state.annotateMiss);
  // 轮询降级（T12e）。它**不依赖有没有文档**：没有打开任何文件时也可能
  // 已经同步过一轮监听，而那时 `document` 是 `null`（下面会提前 return）。
  const watchPlan = useAppStore((state) => state.watchPlan);
  // ⚠️ `getSnapshot` 必须是**引用稳定**的：`HIGHLIGHT.status()` 返回的是缓存过的
  // 快照对象，没变化时两次调用给同一个引用 —— 否则 React 会认为它一直在变，
  // 于是**无限重渲染**（而这是不会报错的那种挂法，只是风扇会响）。
  const highlight = useSyncExternalStore(HIGHLIGHT.subscribe, HIGHLIGHT.status);

  if (!document) {
    return (
      <footer className="app-statusbar">
        <span className="app-status-muted">{t(MESSAGE_KEYS.statusNoDocument)}</span>
        <PollingItem plan={watchPlan} />
      </footer>
    );
  }

  const legacy = document.encoding.kind === 'legacy';
  const dirty = isDirty(document, savedText);
  // 按 `reason` 查表；查不到（三种构造上到不了的）就是 `null` ⇒ 什么都不显示。
  // 与 `Banners.tsx` 里 `saveFailureMessage` 那个 `explained` 同一个模式：
  // **不许**在这里兜一句通用文案，那会把"这里缺一条文案"盖住。
  const missCopy = revealMiss === null ? null : revealMissCopy(revealMiss);
  // 行内批注（T11e 的接线批）。与上面**同一个模式**（按结论查表，查不到就不显示），
  // 但显示条件**不同** —— 见下面那一项的注。
  const annotateCopy = annotateMiss === null ? null : annotationMissCopy(annotateMiss);

  return (
    <footer className="app-statusbar">
      <span id="mb:current-file" className="app-status-item app-status-path" title={document.path}>
        {document.fileName}
      </span>

      {isEditorMode(mode) || dirty || saving ? (
        <span
          className="app-status-item"
          data-tone={dirty ? 'warning' : undefined}
          title={
            saving
              ? t(MESSAGE_KEYS.statusSavingHint)
              : dirty
                ? t(MESSAGE_KEYS.statusDirtyHint)
                : t(MESSAGE_KEYS.statusCleanHint)
          }
        >
          {saving ? t(MESSAGE_KEYS.statusSaving) : dirty ? t(MESSAGE_KEYS.statusDirty) : t(MESSAGE_KEYS.statusSaved)}
        </span>
      ) : null}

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

      {document.lineEndings.mixed ? (
        <span className="app-status-item" title={t(MESSAGE_KEYS.statusMixedEolHint)}>
          {t(MESSAGE_KEYS.statusMixedEol)}
        </span>
      ) : null}

      <span className="app-status-item" title={t(MESSAGE_KEYS.statusEol)}>
        {document.lineEndings.label}
      </span>

      <span
        className="app-status-item"
        data-tone={legacy ? 'warning' : undefined}
        title={
          legacy
            ? t(MESSAGE_KEYS.statusEncodingGuessed, { encoding: document.encoding.label })
            : t(MESSAGE_KEYS.statusEncoding)
        }
      >
        {document.encoding.label}
        {document.encoding.hasBom ? ' ·BOM' : ''}
      </span>

      <span className="app-status-item">{formatBytes(document.byteLen)}</span>

      <span className="app-status-item" title={t(MESSAGE_KEYS.statusProgress)}>
        {formatPercent(progress)}
      </span>

      <PollingItem plan={watchPlan} />
    </footer>
  );
}

/**
 * 「这些目录是轮询模式」那一项（T12e）。
 *
 * ## 为什么它是一条独立的小组件而不是内联
 *
 * 两处 `return`（有文档 / 没文档）都要画它。抽出来之后"两处都在画"这件事
 * 是**结构上**成立的 —— 内联两份的话，改了一处忘了另一处不会有任何症状。
 *
 * ## 为什么不是一条横幅
 *
 * 轮询是**持续状态**，不是事件。横幅关掉之后就没有任何地方能查了，
 * 而那正是"静默降级"的另一种长相。状态栏那一项只要还有路径在轮询就一直亮着，
 * 鼠标悬停能看到是哪些路径。
 */
function PollingItem({ plan }: { readonly plan: WatchPlan | null }) {
  const t = useT();
  const label = pollingLabel(plan);
  const hint = pollingHint(plan);
  const builtinOff = builtinOffNote(plan);

  // 两档都为空 ⇒ 没有路径降级 ⇒ 这一项不出现。
  // ⚠️ 这里判的是 `label`，不是 `plan !== null`：`watchSet` 每次标签变化都会
  // 被调用，一个"只要调过就亮"的实现会让状态栏永远挂着一句"轮询 0"。
  if (label === null || hint === null) {
    return null;
  }

  const title = builtinOff === null ? t(hint) : `${t(hint)}\n${t(builtinOff)}`;

  return (
    <span className="app-status-item" data-testid="polling-status" title={title}>
      {t(label)}
    </span>
  );
}
