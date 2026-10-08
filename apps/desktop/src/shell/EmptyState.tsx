/**
 * 空状态：没有打开任何文档时显示的内容。
 *
 * 这是应用的第一印象，所以它不是一块"这里什么都没有"的占位，而是一个
 * 有主张的起点：一行说明自己在做什么，一个大按钮，然后是最近开过的文件。
 *
 * 最近文件放在这里而不是塞进菜单，是因为"继续读昨天那篇"是最高频的第二个动作。
 */

import { useAppStore } from '../app/store.ts';
import { IconOpen, IconSample } from './icons.tsx';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useT } from '../locales/useT.ts';
export function EmptyState() {
  const t = useT();
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const openSample = useAppStore((state) => state.openSample);
  const session = useAppStore((state) => state.session);
  const openPath = useAppStore((state) => state.openPath);
  const forgetRecent = useAppStore((state) => state.forgetRecent);

  const recent = session?.recent ?? [];

  return (
    <div className="app-empty">
      <div className="app-empty-inner">
        <h1 className="app-empty-title">MarkdownBuddy</h1>
        <p className="app-empty-tagline">
          {t(MESSAGE_KEYS.emptyTagline)}
          <br />
          {t(MESSAGE_KEYS.emptyPitch)}
        </p>

        <div className="app-empty-actions">
          <button type="button" className="app-button app-button--primary" onClick={() => void openViaDialog()}>
            <IconOpen size={18} />
            {t(MESSAGE_KEYS.emptyOpen)}
          </button>
          <button type="button" className="app-button" onClick={() => void openSample()}>
            <IconSample size={18} />
            {t(MESSAGE_KEYS.emptySample)}
          </button>
        </div>

        <p className="app-empty-hint">{t(MESSAGE_KEYS.emptyDropHint)}</p>

        {recent.length > 0 ? (
          <section className="app-recent" aria-label={t(MESSAGE_KEYS.recentTitle)}>
            <h2 className="app-recent-title">{t(MESSAGE_KEYS.recentTitle)}</h2>
            <ul className="app-recent-list">
              {recent.map((entry) => (
                <li className="app-recent-item" key={entry.path}>
                  <button
                    type="button"
                    className="app-recent-open"
                    title={entry.path}
                    onClick={() => void openPath(entry.path)}
                  >
                    <span className="app-recent-name">{entry.fileName}</span>
                    <span className="app-recent-dir">{entry.path}</span>
                  </button>
                  <button
                    type="button"
                    className="app-recent-forget"
                    aria-label={t(MESSAGE_KEYS.recentRemove, { name: entry.fileName })}
                    title={t(MESSAGE_KEYS.recentRemoveTitle)}
                    onClick={() => void forgetRecent(entry.path)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
