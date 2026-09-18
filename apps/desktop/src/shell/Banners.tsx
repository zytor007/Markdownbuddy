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
 *
 * ## 错误横幅上的三段文字（T9b）
 *
 * | 位置 | 内容 | 给谁看 |
 * |---|---|---|
 * | 标题 | `error.code` | 机器可读的稳定契约 —— 用户报问题时要念的就是它 |
 * | 第一段 | `saveFailureMessage(error)` 的**人话** | 用户 |
 * | 第二段（等宽） | `error.message` | 开发者。英文诊断，会被整段贴进 issue |
 *
 * ⚠️ 人话那一段**按 `code` 查表**（`app/save.ts`），绝不解析 `message`。
 * 表里没有那个码时这一段不渲染 —— 界面上只剩码与诊断。难看，但那正是
 * "这里缺一条文案"的可见信号；塞一句兜底文案会把这件事盖住。
 */

import { useAppStore } from '../app/store.ts';
import { saveFailureMessage } from '../app/save.ts';
import { IconCheck, IconClose, IconWarning } from './icons.tsx';

export function Banners() {
  const document = useAppStore((state) => state.document);
  const error = useAppStore((state) => state.error);
  const notice = useAppStore((state) => state.notice);
  const dismissError = useAppStore((state) => state.dismissError);
  const dismissNotice = useAppStore((state) => state.dismissNotice);
  const convertToUtf8 = useAppStore((state) => state.convertToUtf8);

  const blocked = document?.saveBlocked ?? null;
  // 按码查人话。`error` 为空时不必查 —— 也不该查（查了就等于给"没有错误"
  // 编一句话出来）。
  const explained = error === null ? null : saveFailureMessage(error);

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
            {explained === null ? null : <p className="app-banner-text">{explained}</p>}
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
