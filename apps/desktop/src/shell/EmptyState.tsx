/**
 * 空状态：没有打开任何文档时显示的内容。
 *
 * 这是应用的第一印象，所以它不是一块"这里什么都没有"的占位，而是一个
 * 有主张的起点：一行说明自己在做什么，一个大按钮，然后是最近开过的文件。
 *
 * 最近文件放在这里而不是塞进菜单，是因为"继续读昨天那篇"是最高频的第二个动作。
 */

import { useAppStore } from '../app/store.ts';
import { IconOpen } from './icons.tsx';

export function EmptyState() {
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const session = useAppStore((state) => state.session);
  const openPath = useAppStore((state) => state.openPath);
  const forgetRecent = useAppStore((state) => state.forgetRecent);

  const recent = session?.recent ?? [];

  return (
    <div className="app-empty">
      <div className="app-empty-inner">
        <h1 className="app-empty-title">MarkdownBuddy</h1>
        <p className="app-empty-tagline">
          把 Markdown 补上它们缺失的排版层。
          <br />
          表格与图表是一等公民，原始文件永远一个字节都不会被改写。
        </p>

        <button type="button" className="app-button app-button--primary" onClick={() => void openViaDialog()}>
          <IconOpen size={18} />
          打开 Markdown 文件
        </button>

        <p className="app-empty-hint">也可以把文件直接拖进窗口</p>

        {recent.length > 0 ? (
          <section className="app-recent" aria-label="最近打开">
            <h2 className="app-recent-title">最近打开</h2>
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
                    aria-label={`从最近打开中移除 ${entry.fileName}`}
                    title="从列表中移除（不会删除文件）"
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
