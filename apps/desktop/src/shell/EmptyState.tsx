import { useRef } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { useAppStore } from '../app/store.ts';
import { useT } from '../locales/useT.ts';
import { IconClose, IconOpen, IconPlus, IconSample } from './icons.tsx';
import '../styles/start.css';

const sightings = [
  { time: '07:00', count: 4 },
  { time: '07:10', count: 7 },
  { time: '07:20', count: 3 },
];
const highestCount = Math.max(...sightings.map(({ count }) => count));

export function EmptyState({ waitingForPanes = false }: { waitingForPanes?: boolean }) {
  const t = useT();
  const status = useAppStore((state) => state.status);
  const language = useAppStore((state) => state.preferences.language);
  const recent = useAppStore((state) => state.session?.recent);
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const createDocument = useAppStore((state) => state.createDocument);
  const openSample = useAppStore((state) => state.openSample);
  const openPath = useAppStore((state) => state.openPath);
  const forgetRecent = useAppStore((state) => state.forgetRecent);
  const openButton = useRef<HTMLButtonElement>(null);

  if (status === 'starting' || status === 'loading' || waitingForPanes) {
    return (
      <div className="start-loading" role="status">
        <IconSample size={22} />
        {t(status === 'starting' ? MESSAGE_KEYS.emptyRestoring : MESSAGE_KEYS.emptyOpening)}
      </div>
    );
  }

  const dateFormat = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });

  return (
    <div className="start-page">
      <div className="start-sheet">
        <div className="start-intro">
          <section className="start-intro-text" aria-labelledby="start-heading">
            <h1 id="start-heading">{t(MESSAGE_KEYS.emptyTagline)}</h1>
            <p className="start-hint">{t(MESSAGE_KEYS.emptyHint)}</p>
            <div className="start-actions">
              <button ref={openButton} type="button" className="app-button app-button--primary" onClick={() => void openViaDialog()}>
                <IconOpen size={19} />{t(MESSAGE_KEYS.emptyOpen)}
              </button>
              <button type="button" className="app-button" onClick={() => void createDocument()}>
                <IconPlus size={17} />{t(MESSAGE_KEYS.commandCreate)}
              </button>
            </div>
          </section>

          <button type="button" className="start-sample" onClick={() => void openSample()}
            aria-labelledby="start-sample-action start-sample-title">
            <span className="start-sample-title" id="start-sample-title">{t(MESSAGE_KEYS.emptySampleTitle)}</span>
            <span className="start-sample-caption">{t(MESSAGE_KEYS.emptySampleCaption)}</span>
            <span className="start-chart" aria-hidden="true">
              {sightings.map(({ time, count }) => (
                <span className="start-observation" key={time}>
                  <span>{time}</span>
                  <span className="start-observation-bar" style={{ width: `${count / highestCount * 100}%` }} />
                  <span>{count}</span>
                </span>
              ))}
            </span>
            <span className="start-sample-link" id="start-sample-action">
              {t(MESSAGE_KEYS.emptySample)} <span aria-hidden="true">→</span>
            </span>
          </button>
        </div>

        <section className="start-recent" aria-labelledby="start-recent-heading">
          <h2 id="start-recent-heading">{t(MESSAGE_KEYS.recentTitle)}</h2>
          {recent?.length ? (
            <ul>
              {recent.map((entry) => {
                const opened = new Date(entry.openedAt);
                return (
                  <li key={entry.path}>
                    <button type="button" className="app-recent-open" title={entry.path} onClick={() => void openPath(entry.path)}>
                      <span className="start-file-icon"><IconSample size={20} /></span>
                      <span className="start-file-detail">
                        <strong>{entry.fileName}</strong>
                        <span dir="auto">{entry.path}</span>
                      </span>
                      {Number.isFinite(opened.getTime()) ? <time dateTime={opened.toISOString()}>{dateFormat.format(opened)}</time> : null}
                    </button>
                    <button type="button" className="start-forget"
                      aria-label={t(MESSAGE_KEYS.recentRemove, { name: entry.path })}
                      title={t(MESSAGE_KEYS.recentRemoveTitle)}
                      onClick={(event) => {
                        const row = event.currentTarget.closest('li');
                        const next = row?.nextElementSibling ?? row?.previousElementSibling;
                        const nextButton = next?.querySelector<HTMLButtonElement>('.app-recent-open') ?? openButton.current;
                        if (event.currentTarget === document.activeElement) nextButton?.focus();
                        void forgetRecent(entry.path);
                      }}>
                      <IconClose size={15} />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="start-no-recent"><IconOpen size={20} />{t(MESSAGE_KEYS.recentEmpty)}</p>
          )}
        </section>
      </div>
    </div>
  );
}
