/**
 * 提示条。
 *
 * 三条并列，严重程度递减，各自独立：
 *
 * | 提示 | 触发 | 语气 |
 * |---|---|---|
 * | 保存被拦下 | 文件是 GBK/Big5 等传统编码，或无法无损还原 | 警示 —— 用户需要知道并做决定 |
 * | 出错 | IPC 失败、文件读不到 | 错误 —— 可关闭 |
 * | 完成 | 另存为 UTF-8 成功之类 | 中性 —— 可关闭 |
 *
 * 这里有个刻意的取舍：**"保存被拦下"绝不是错误**。它是文件层正常工作、
 * 守住了红线的表现。所以它用警示色而不是错误色，而且**不可关闭** ——
 * 它是这个文档当前的真实状态，不是一次性的通知。
 */

import { useAppStore } from '../app/store.ts';
import { IconCheck, IconClose, IconWarning } from './icons.tsx';

export function Banners() {
  const document = useAppStore((state) => state.document);
  const error = useAppStore((state) => state.error);
  const notice = useAppStore((state) => state.notice);
  const dismissError = useAppStore((state) => state.dismissError);
  const dismissNotice = useAppStore((state) => state.dismissNotice);
  const convertToUtf8 = useAppStore((state) => state.convertToUtf8);

  const blocked = document?.saveBlocked ?? null;

  if (!blocked && !error && !notice) {
    return null;
  }

  return (
    <div className="app-banners">
      {blocked ? (
        <div className="app-banner" data-tone="warning" role="status">
          <IconWarning />
          <div className="app-banner-body">
            <strong className="app-banner-title">自动保存已关闭</strong>
            <p className="app-banner-text">
              {blocked.detected
                ? `探测到这个文件的编码是 ${blocked.detected}，属于统计猜测的结果。`
                : '这个文件无法被无损还原，直接写回会永久丢掉原始字节。'}
              保存时仍会逐字节原样写回、绝不改写；要换成干净的 UTF-8，请另存为新文件。
            </p>
          </div>
          <button type="button" className="app-button" onClick={() => void convertToUtf8()}>
            另存为 UTF-8
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="app-banner" data-tone="danger" role="alert">
          <IconWarning />
          <div className="app-banner-body">
            <strong className="app-banner-title">{error.code}</strong>
            {/* message 是给开发者看的诊断信息（会被贴进 issue），不是界面文案。
                所以用等宽、次要的颜色呈现，并在样式上标出"这段可以整段复制"。 */}
            <p className="app-banner-text app-banner-diagnostic">{error.message}</p>
            {error.path ? <p className="app-banner-path">{error.path}</p> : null}
          </div>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismissError}
            aria-label="关闭"
          >
            <IconClose />
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="app-banner" data-tone="success" role="status">
          <IconCheck />
          <div className="app-banner-body">
            <p className="app-banner-text">{notice}</p>
          </div>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismissNotice}
            aria-label="关闭"
          >
            <IconClose />
          </button>
        </div>
      ) : null}
    </div>
  );
}
