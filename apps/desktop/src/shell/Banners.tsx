import { formatCount } from '../app/format.ts';
/**
 * 提示条。
 *
 * 四条并列，各自独立：
 *
 * | 提示 | 触发 | 语气 |
 * |---|---|---|
 * | 保存被拦下 | 文件是 GBK/Big5 等传统编码，或无法无损还原 | 警示 —— 用户需要知道并做决定 |
 * | 出错 | IPC 失败、文件读不到 | 错误 —— 可关闭 |
 * | 磁盘上的改动 | 别人（多半是 AI）改了用户正打开着的文件 | 中性 —— 需要用户做决定 |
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
 *
 * ## 磁盘上的改动（T9e）
 *
 * ⚠️ 这一条的按钮**不是**这里判的。给不给「接受」由 `shell/external.ts` 的
 * `promptFor` 说了算 —— 有未保存改动时它交回 `acceptLabel: null`，于是这一行
 * 渲染出来就少一个按钮。**别在这里写条件**：本批最要紧的一条决策就是它，
 * 而它的失败方式是"用户点了一下，自己刚写的一段没了"，且不报错。
 *
 * 那一条的按钮最多三个：查看差异 / 接受磁盘上的版本 / 拒绝。
 * 「丢弃本地改动，接受磁盘版本」那个更重的动作**只在差异视图里**出现
 *（`DiffView.tsx`），因为那时候用户已经看见了会丢什么。
 */

import { externalPromptOf, useAppStore } from '../app/store.ts';
import { fontNotice } from './environment.ts';
import { isDirty, saveFailureMessage } from '../app/save.ts';
import { IconCheck, IconClose, IconInfo, IconWarning } from './icons.tsx';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
export function Banners() {
  const t = useT();
  const document = useAppStore((state) => state.document);
  const error = useAppStore((state) => state.error);
  const dirty = useAppStore((state) => isDirty(state.document, state.savedText));
  const notice = useAppStore((state) => state.notice);
  const external = useAppStore((state) => state.external);
  const dismissError = useAppStore((state) => state.dismissError);
  const dismissNotice = useAppStore((state) => state.dismissNotice);
  const convertToUtf8 = useAppStore((state) => state.convertToUtf8);
  const toggleDiff = useAppStore((state) => state.toggleDiff);
  const acceptExternal = useAppStore((state) => state.acceptExternal);
  const dismissExternal = useAppStore((state) => state.dismissExternal);
  // 中文字体缺失（T12e）。`fontNotice` 只在 `verdict === 'missing'` 时
  // 给出东西 —— "说不清"不弹横幅，理由见 `shell/environment.ts` 头注。
  const font = useAppStore((state) => state.font);
  const fontNoticeDismissed = useAppStore((state) => state.fontNoticeDismissed);
  const dismissFontNotice = useAppStore((state) => state.dismissFontNotice);

  const blocked = document?.saveBlocked ?? null;
  // 按码查人话。`error` 为空时不必查 —— 也不该查（查了就等于给"没有错误"
  // 编一句话出来）。
  const explained = error && saveFailureMessage(error);
  // 判定 → 界面动作走纯数据那一份（见头注）。
  const change = externalPromptOf(external);
  const failed = useAppStore(state => state.tabs.find(tab => tab.path === state.document?.path)?.saveError);
  const saving = useAppStore(state => state.saving);
  const retry = dirty && !blocked && !!failed && failed === error && !change?.conflict;
  const offerCopy = retry || dirty && !blocked && !change?.conflict && error?.path === document?.path &&
    (error?.code === 'read_failed' || error?.code === 'write_failed');
  const fontBanner = fontNoticeDismissed ? null : fontNotice(font);

  if (!blocked && !error && !notice && change === null && fontBanner === null) {
    return null;
  }

  return (
    <div className="app-banners">
      {blocked ? (
        <div className="app-banner" data-tone="warning" role="status">
          <IconWarning />
          <div className="app-banner-body">
            <strong className="app-banner-title">{t(MESSAGE_KEYS.bannerAutosaveOff)}</strong>
            <p className="app-banner-text">
              {blocked.detected
                ? t(MESSAGE_KEYS.bannerEncodingGuessed, { encoding: blocked.detected })
                : t(MESSAGE_KEYS.bannerLossy)}
              {t(MESSAGE_KEYS.bannerLossyHint)}
            </p>
          </div>
          <button type="button" className="app-button" onClick={() => void convertToUtf8()}>
            {t(MESSAGE_KEYS.bannerSaveAsUtf8)}
          </button>
        </div>
      ) : null}

      {/* 磁盘上的改动（T9e）。⚠️ `external` 与 `document` 都对上了才画 ——
          `external.path` 就是用来核对这一点的（换文档那几条路都会清它，
          这里是第二道）。 */}
      {change !== null && external !== null && document?.path === external.path ? (
        <div className="app-banner" data-tone="notice" role="status">
          <IconInfo />
          <div className="app-banner-body">
            <strong className="app-banner-title">
              {t(MESSAGE_KEYS.bannerChangedOnDisk, { name: document.fileName })}
            </strong>
            <p className="app-banner-text">{change.note}</p>
          </div>
          <button
            type="button"
            className="app-button"
            onClick={toggleDiff}
            aria-expanded={external.diffOpen}
            aria-controls="app-diff-dialog"
          >
            {t(MESSAGE_KEYS.bannerViewDiff)}
          </button>
          {change.conflict && !blocked ? (
            <button type="button" className="app-button" onClick={() => void convertToUtf8()}>
              {t(MESSAGE_KEYS.bannerSaveAsUtf8)}
            </button>
          ) : null}
          {/* ⚠️ `acceptLabel` 为 `null` 时**什么都不渲染**（而不是渲染一个
              禁用的按钮）：禁用按钮会让人去猜"为什么点不动"，而这一档的理由
              已经写在上面那段正文里了。 */}
          {change.acceptLabel === null ? null : (
            <button type="button" className="app-button" onClick={() => acceptExternal(external)}>
              {change.acceptLabel}
            </button>
          )}
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismissExternal}
            aria-label={t(MESSAGE_KEYS.bannerReject)}
          >
            <IconClose />
          </button>
        </div>
      ) : null}

      {/* 中文字体缺失（T12e）。放在 `error` **之前**：它是一条环境提示，
          不是"刚才那件事失败了"，而用户对一条红色横幅的反应是"我是不是弄坏了什么"。
          用 `notice` 色调（信息性的蓝）而不是 `warning`：这不是文档问题。 */}
      {fontBanner === null ? null : (
        <div className="app-banner" data-tone="notice" role="status" data-testid="font-banner">
          <IconInfo />
          <div className="app-banner-body">
            <strong className="app-banner-title">{t(fontBanner.title)}</strong>
            <p className="app-banner-text">{t(fontBanner.body)}</p>
            {/* 安装命令只**展示**，应用永不代跑、更不提权（T12e 与用户确认过的档位）。
                `<code>` 里的文本可选可复制 —— 这就是"可复制"的落点，
                不必再接一套剪贴板 API（多一条只在真机上才走得到的路）。 */}
            {fontBanner.remedies.length === 0 ? null : (
              <>
                <p className="app-banner-text">
                  {t(MESSAGE_KEYS.bannerFontInstallHint, {
                    count: formatCount(fontBanner.remedies.length),
                  })}
                </p>
                <ul className="app-banner-commands">
                  {fontBanner.remedies.map((remedy) => (
                    <li key={remedy.command}>
                      <span className="app-banner-manager">{remedy.manager}</span>
                      <code className="app-banner-command">{remedy.command}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismissFontNotice}
            aria-label={t(MESSAGE_KEYS.bannerClose)}
          >
            <IconClose />
          </button>
        </div>
      )}

      {error ? (
        <div className="app-banner" data-tone="danger" role="alert">
          <IconWarning />
          <div className="app-banner-body">
            <strong className="app-banner-title">{explained ?? t(MESSAGE_KEYS.operationFailed)}</strong>
            {error.path ? <p className="app-banner-path">{error.path}</p> : null}
            <details className="app-banner-details">
              <summary>{t(MESSAGE_KEYS.errorDetails)}</summary>
              <p className="app-banner-text app-banner-diagnostic">{error.code} · {error.message}</p>
            </details>
          </div>
          {retry && error?.code !== 'displaced_file' && error?.code !== 'safe_publish_unavailable' && <button type="button" className="app-button" disabled={saving}
            onClick={() => void useAppStore.getState().saveDocument()}>{t(MESSAGE_KEYS.retrySave)}</button>}
          {offerCopy ? (
            <button type="button" className="app-button" onClick={() => void convertToUtf8()}>
              {t(MESSAGE_KEYS.bannerSaveAsUtf8)}
            </button>
          ) : null}
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={dismissError}
            aria-label={t(MESSAGE_KEYS.bannerClose)}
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
            aria-label={t(MESSAGE_KEYS.bannerClose)}
          >
            <IconClose />
          </button>
        </div>
      ) : null}
    </div>
  );
}
