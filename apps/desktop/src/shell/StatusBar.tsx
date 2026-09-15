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
 */

import { useSyncExternalStore } from 'react';

import { useAppStore } from '../app/store.ts';
import { formatBytes, formatPercent } from '../app/format.ts';
import { HIGHLIGHT } from '../reading/highlight.ts';

export function StatusBar() {
  const document = useAppStore((state) => state.document);
  const progress = useAppStore((state) => state.progress);
  // ⚠️ `getSnapshot` 必须是**引用稳定**的：`HIGHLIGHT.status()` 返回的是缓存过的
  // 快照对象，没变化时两次调用给同一个引用 —— 否则 React 会认为它一直在变，
  // 于是**无限重渲染**（而这是不会报错的那种挂法，只是风扇会响）。
  const highlight = useSyncExternalStore(HIGHLIGHT.subscribe, HIGHLIGHT.status);

  if (!document) {
    return (
      <footer className="app-statusbar">
        <span className="app-status-muted">没有打开的文档</span>
      </footer>
    );
  }

  const legacy = document.encoding.kind === 'legacy';

  return (
    <footer className="app-statusbar">
      <span className="app-status-item app-status-path" title={document.path}>
        {document.fileName}
      </span>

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
            `代码高亮暂时走主线程（原因：${highlight.degradedReason ?? '未知'}）。` +
            `内容完全正常，只是大段代码会稍慢。点一下可以再试一次 Worker。`
          }
        >
          已降级为主线程高亮 · 重试
        </button>
      ) : null}

      {document.lineEndings.mixed ? (
        <span className="app-status-item" title="文件里混用了多种行尾。保存时会逐行原样写回，不会被统一。">
          混合行尾
        </span>
      ) : null}

      <span className="app-status-item" title="行尾符">
        {document.lineEndings.label}
      </span>

      <span
        className="app-status-item"
        data-tone={legacy ? 'warning' : undefined}
        title={
          legacy
            ? `探测到的编码是 ${document.encoding.label}。这是统计猜测的结果，因此自动保存已关闭。`
            : '文件编码'
        }
      >
        {document.encoding.label}
        {document.encoding.hasBom ? ' ·BOM' : ''}
      </span>

      <span className="app-status-item">{formatBytes(document.byteLen)}</span>

      <span className="app-status-item" title="阅读进度">
        {formatPercent(progress)}
      </span>
    </footer>
  );
}
