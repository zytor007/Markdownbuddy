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
 */

import { useAppStore } from '../app/store.ts';
import { formatBytes, formatPercent } from '../app/format.ts';

export function StatusBar() {
  const document = useAppStore((state) => state.document);
  const progress = useAppStore((state) => state.progress);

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
