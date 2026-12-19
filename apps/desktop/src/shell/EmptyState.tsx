import { formatCount } from '../app/format.ts';
import { useTrials } from '../app/trials.ts';
import { useRef, useState } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { useAppStore } from '../app/store.ts';
import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { useT } from '../locales/useT.ts';
import { IconClose, IconLocal, IconOpen, IconPlus, IconSample, IconSearch } from './icons.tsx';
import { SampleNotebook } from './SampleNotebook.tsx';
import '../styles/start.css';

function FileRail() {
  const t = useT();
  const platform = currentPlatform();
  const language = useAppStore(state => state.preferences.language);
  const recent = useAppStore(state => state.session?.recent);
  const openViaDialog = useAppStore(state => state.openViaDialog);
  const createDocument = useAppStore(state => state.createDocument);
  const openPath = useAppStore(state => state.openPath);
  const forgetRecent = useAppStore(state => state.forgetRecent);
  const openButton = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase(language);
  const matches = (recent ?? []).filter(entry =>
    !query || [entry.fileName, entry.path].some(value => value.toLocaleLowerCase(language).includes(query)),
  );
  const dateFormat = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
  const openRecent = (path: string) => {
    setSearch('');
    void openPath(path);
  };

  return (
    <aside className="start-rail">
      <div className="start-actions">
        <button ref={openButton} type="button" className="app-button app-button--primary"
          aria-label={t(MESSAGE_KEYS.emptyOpen)}
          aria-keyshortcuts={platform === 'macos' ? 'Meta+o' : 'Control+o'}
          onClick={() => void openViaDialog()}>
          <IconOpen size={20} />{t(MESSAGE_KEYS.emptyOpen)}
          <kbd>{resolveAccelerator(platform, SHORTCUTS.openDocument)}</kbd>
        </button>
        <button type="button" className="app-button" aria-label={t(MESSAGE_KEYS.commandCreate)}
          aria-keyshortcuts={platform === 'macos' ? 'Meta+n' : 'Control+n'}
          onClick={() => void createDocument()}>
          <IconPlus size={20} />{t(MESSAGE_KEYS.startCreate)}
          <kbd>{resolveAccelerator(platform, SHORTCUTS.createDocument)}</kbd>
        </button>
      </div>
      <section className="start-recent" aria-labelledby="start-recent-heading">
        <div className="start-recent-head">
          <h2 id="start-recent-heading">
            {t(MESSAGE_KEYS.recentTitle)}
            {recent?.length ? <span>{formatCount(matches.length)}</span> : null}
          </h2>
          {recent?.length ? (
            <label className="start-recent-search">
              <IconSearch size={16} />
              <input type="search" aria-label={t(MESSAGE_KEYS.startSearch)}
                placeholder={t(MESSAGE_KEYS.startSearchPlaceholder)}
                value={search}
                onChange={event => setSearch(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Enter' && matches[0]) {
                    event.preventDefault();
                    openRecent(matches[0].path);
                  }
                  if (event.key === 'Escape') setSearch('');
                  if (event.key === 'ArrowDown') {
                    const first = event.currentTarget.closest('section')?.querySelector<HTMLButtonElement>('.app-recent-open');
                    if (first) {
                      event.preventDefault();
                      first.focus();
                    }
                  }
                }} />
            </label>
          ) : null}
        </div>
        {matches.length ? (
          <ul>
            {matches.map((entry, index) => {
              const opened = new Date(entry.openedAt);
              const folder = entry.path.slice(0, -entry.fileName.length).replace(/[/\\]$/, '');
              return (
                <li key={entry.path}>
                  <button type="button" data-continue={!query && !index || undefined} className="app-recent-open" title={entry.path}
                    onClick={() => openRecent(entry.path)}
                    onKeyDown={event => {
                      const row = event.currentTarget.closest('li');
                      if (!row || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
                      event.preventDefault();
                      const next = event.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
                      if (!next && event.key === 'ArrowUp') row.closest('section')?.querySelector('input')?.focus();
                      next?.querySelector<HTMLButtonElement>('.app-recent-open')?.focus();
                    }}>
                    <span className="start-file-icon"><IconSample size={21} /></span>
                    <span className="start-file-detail">
                      <strong>{entry.fileName}</strong>
                      <span><bdi dir="auto">{folder || entry.path}</bdi></span>
                    </span>
                    {!query && !index ? <small className="start-continue">{t(MESSAGE_KEYS.continueNote)}</small> : Number.isFinite(opened.getTime()) ?
                      <time dateTime={opened.toISOString()} title={opened.toLocaleDateString(language)}>
                        {dateFormat.format(opened)}
                      </time> : null}
                  </button>
                  <button type="button" className="start-forget"
                    aria-label={t(MESSAGE_KEYS.recentRemove, { name: entry.path })}
                    title={t(MESSAGE_KEYS.recentRemoveTitle)}
                    onClick={event => {
                      const row = event.currentTarget.closest('li');
                      const next = row?.nextElementSibling ?? row?.previousElementSibling;
                      const nextButton = next?.querySelector<HTMLButtonElement>('.app-recent-open') ?? openButton.current;
                      // WebKit may dispatch a pointer click without focusing
                      // the button. Transfer focus before its row disappears.
                      nextButton?.focus();
                      void forgetRecent(entry.path);
                    }}>
                    <IconClose size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : recent?.length ? (
          <p className="start-empty-match" role="status">{t(MESSAGE_KEYS.startSearchEmpty)}</p>
        ) : (
          <div className="start-no-recent">
            <IconOpen size={26} />
            <strong>{t(MESSAGE_KEYS.recentEmpty)}</strong>
            <span>{t(MESSAGE_KEYS.startDropHint)}</span>
          </div>
        )}
      </section>
      <div className="start-local-note">
        <IconLocal size={18} />
        <span><strong>{t(MESSAGE_KEYS.startLocalTitle)}</strong><small>{t(MESSAGE_KEYS.startLocalNote)}</small></span>
      </div>
    </aside>
  );
}

export function EmptyState({ waitingForPanes = false }: { waitingForPanes?: boolean }) {
  const t = useT();
  const returning = useAppStore(state => !!state.session?.recent.length);
  const [expanded, setExpanded] = useState(false);
  const mode = useAppStore(state => state.preferences.mode);
  const status = useAppStore(state => state.status);
  const language = useAppStore(state => state.preferences.language);

  const changed = useTrials(state => !!state.drafts[language]?.dirty || !!state.drafts[language]?.availableRecovery);
  const collapsed = returning && !expanded && !changed && mode === 'read';
  if (status === 'starting' || status === 'loading' || waitingForPanes) {
    return (
      <div className="start-loading" role="status">
        <IconSample size={22} />
        {t(status === 'starting' ? MESSAGE_KEYS.emptyRestoring : MESSAGE_KEYS.emptyOpening)}
      </div>
    );
  }

  return (
    <div className="start-page" data-returning={returning} data-collapsed={collapsed}>
      <FileRail />
      {returning && !changed && mode === 'read' && (
        <button type="button" className="start-expand" aria-expanded={!collapsed}
          aria-controls="trial-notebook" onClick={() => setExpanded(!expanded)}>
          <IconSample size={18} />
          <span>{t(collapsed ? MESSAGE_KEYS.expandTrial : MESSAGE_KEYS.collapseTrial)}</span>
          <span aria-hidden="true">{collapsed ? '＋' : '−'}</span>
        </button>
      )}
      <SampleNotebook language={language} />
    </div>
  );
}
