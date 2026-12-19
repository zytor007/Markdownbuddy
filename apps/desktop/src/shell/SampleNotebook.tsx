import { formatCount } from '../app/format.ts';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  flattenText, isElement, MESSAGE_KEYS, nextSortDirection, renderDocument, renderInto, applyView, EMPTY_VIEW, filterFromQuery, withColumnFilter, withToggledColumn,
  type RenderNode, type SortState, type TableRow,
} from '@markdownbuddy/md-render';
import { DraftVersions } from './DraftVersions.tsx';
import { useTrials } from '../app/trials.ts';
import { clearOwnDraft, discardDraft, watchDrafts, saveTrialDraft, trialDraftPath, windowDraftOwner } from '../app/drafts.ts';
import { useAppStore } from '../app/store.ts';
import type { CellSelection } from '../app/table-selection.ts';
import type { LanguageChoice } from '../locales/languages.ts';
import { useT } from '../locales/useT.ts';
import { examples } from '../locales/examples.ts';
import birdMorning from './bird-morning.svg';
import {
  IconBars, IconEdit, IconGrid, IconLaunch, IconRestore, IconSample, IconSave, IconSource,
} from './icons.tsx';
import { notebookTable, sampleExcerpt } from './sampleNotes.ts';

import type { NotebookMemory } from './SampleEditor.tsx';

const SampleEditor = lazy(() => import('./SampleEditor.tsx'));

function Prose({ nodes }: { nodes: readonly RenderNode[] }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (body.current) renderInto(body.current, nodes);
  }, [nodes]);
  return <div ref={body} className="app-prose start-prose" />;
}

type Data = NonNullable<ReturnType<typeof notebookTable>>;
type DataView = 'table' | 'chart';

function Observations({ data, heading, edit, view, onView, sort, onSort }: {
  data: Data;
  heading: string;
  edit: (cell: CellSelection) => void;
  view: DataView;
  onView: (view: DataView) => void;
  sort: SortState | null;
  onSort: (update: (current: SortState | null) => SortState | null) => void;
}) {
  const t = useT();
  const { table, range, metric, category, bar, origin } = data;
  const chart = view === 'chart' && metric >= 0;
  const track = origin ? { backgroundImage: 'linear-gradient(to right, transparent calc(' + origin +
    '% - 1px), currentColor calc(' + origin + '% - 1px), currentColor ' + origin + '%, transparent ' + origin + '%)' } : undefined;
  const [layout, setLayout] = useState(EMPTY_VIEW);
  const [column, setColumn] = useState(category);
  const [query, setQuery] = useState('');
  const projection = applyView(table, withColumnFilter({ ...layout, sort }, column, filterFromQuery(column, query)));
  const visible = (index: number) => projection.sourceColumns.includes(index);
  // Keep the original row/column coordinates through sorting and projection.
  const rows = projection.model.body.map(row => table.body[row.index - 1]!);
  const label = table.header?.cells[metric]?.text ?? table.header?.cells[0]?.text ?? '';
  const editLabel = (row: TableRow, index = metric) => t(MESSAGE_KEYS.startDemoEditCell, {
    column: table.header?.cells[index]?.text ?? '', label: row.cells[category]?.text ?? '', value: row.cells[index]?.text ?? '',
  });
  const select = (row: TableRow, column = metric) => edit({ table: range, ref: { row: row.index, column } });
  return (
    <section className="start-observations" aria-label={heading || label}>
      <div className="start-data-heading">
        {heading ? <h2>{heading}</h2> : <span />}
        <div className="start-data-switch" role="group" aria-label={t(MESSAGE_KEYS.startDemoViews)}>
          <button type="button" aria-pressed={!chart} onClick={() => onView('table')}>
            <IconGrid />{t(MESSAGE_KEYS.startDemoTable)}
          </button>
          <button type="button" disabled={metric < 0} aria-pressed={chart} onClick={() => onView('chart')}>
            <IconBars />{t(MESSAGE_KEYS.startDemoChart)}
          </button>
        </div>
      </div>
      <details className="start-view-tools">
        <summary>{t(MESSAGE_KEYS.sampleViewTools)} <span role="status">{formatCount(rows.length)} / {formatCount(table.body.length)}</span></summary>
        <div>
          <select aria-label={t(MESSAGE_KEYS.sampleViewTools)} value={column} onChange={e => setColumn(Number(e.target.value))}>
            {table.header?.cells.map((cell, i) => <option value={i} key={i}>{cell.text}</option>)}
          </select>
          <input type="search" aria-label={t(MESSAGE_KEYS.sampleViewFilter)} placeholder={t(MESSAGE_KEYS.sampleViewFilter)}
            value={query} onChange={e => setQuery(e.target.value)} />
          <button type="button" onClick={() => {
            setQuery(''); setColumn(category); setLayout(EMPTY_VIEW); onSort(() => null);
          }}>{t(MESSAGE_KEYS.sampleViewReset)}</button>
        </div>
        {!chart && <div>{table.header?.cells.map((cell, i) => (
          <label key={i}><input type="checkbox" checked={visible(i)}
            disabled={visible(i) && projection.sourceColumns.length === 1}
            onChange={() => setLayout(previous => withToggledColumn(previous, i, table.columnCount))} />{cell.text}</label>
        ))}</div>}
        <p>{t(MESSAGE_KEYS.sampleViewHint)}</p>
      </details>
      {!chart ? (
        <div className="start-table-wrap">
          <table className="start-records" data-generic={table.columnCount !== 4 || undefined}
            style={table.columnCount > 4 ? { minWidth: (table.columnCount * 7) + 'rem' } : undefined} aria-label={heading || label}>
            <thead><tr>
              {table.header?.cells.map((cell, i) => visible(i) && (
                <th key={i} scope="col" aria-sort={sort?.column === i
                  ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button type="button" onClick={() => onSort(current => nextSortDirection(current, i))}>
                    {cell.text}
                    <span aria-hidden="true">{sort?.column === i ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                  </button>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.index}>
                  {row.cells.map((cell, i) => visible(i) && (
                    <td key={i} data-label={table.header?.cells[i]?.text}>
                      {i === metric ? (
                        <button type="button" className="start-count" aria-label={editLabel(row)}
                          title={editLabel(row)} onClick={() => select(row)}>
                          <strong>{cell.text || '—'}</strong>
                          <span aria-hidden="true" style={track}><i style={bar(row.index)} /></span>
                        </button>
                      ) : <button type="button" className="start-edit-cell" aria-label={editLabel(row, i)}
                        title={editLabel(row, i)} onClick={() => select(row, i)}>{cell.text || '—'}</button>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="start-graph">
          <div className="start-graph-key">{label}</div>
          {rows.map(row => (
            <button key={row.index} type="button" className="start-bar"
              aria-label={editLabel(row)} title={editLabel(row)} onClick={() => select(row)}>
              <span>{metric === 2 ? row.cells[0]?.text : row.index}</span>
              <b>{row.cells[category]?.text}</b>
              <span className="start-track" style={track} aria-hidden="true">
                <i style={bar(row.index)} />
              </span>
              <strong>{row.cells[metric]?.text || '—'}</strong>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function SampleNotebook({ language }: { language: LanguageChoice }) {
  const t = useT();
  const mode = useAppStore(state => state.preferences.mode);
  const focus = useAppStore(state => state.editorFocusRequest);
  const setMode = useAppStore(state => state.setMode);
  const openSample = useAppStore(state => state.openSample);
  const saveTrial = useAppStore(state => state.saveTrial);
  const { drafts, update, busy } = useTrials();
  const [view, setView] = useState<DataView>('table');
  const [sort, setSort] = useState<SortState | null>(null);
  const [selection, setSelection] = useState<{ cell: CellSelection; request: number }>();
  const notebookMemory = useRef<NotebookMemory>({});
  const [editorMounted, setEditorMounted] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const original = useMemo(() => sampleExcerpt(examples[language]), [language]);
  const draft = drafts[language]?.value ?? original;
  const previous = drafts[language]?.previous;
  const changed = draft !== original;

  useEffect(() => {
    if (changed) return;
    return watchDrafts(trialDraftPath(language), original, versions => {
      const latest = useTrials.getState().drafts[language];
      if (latest?.dirty) return;
      const recovery = versions.find(copy => copy.revision === latest?.availableRecovery?.revision) ?? versions[0];
      if (recovery) {
        update(language, {
          ...(latest ?? { value: original, dirty: false }),
          versions, availableRecovery: recovery, storageError: false,
        });
      } else if (latest?.availableRecovery) {
        const { versions: _old, availableRecovery: _selected, ...rest } = latest;
        update(language, rest);
      }
    }, () => {
      const latest = useTrials.getState().drafts[language];
      if (!latest?.dirty) update(language, {
        ...(latest ?? { value: original, dirty: false }), storageError: true,
      });
    });
  }, [language, original, update]);

  const persistTrial = useCallback((value: string) => {
    void windowDraftOwner().then(owner => value === original
      ? clearOwnDraft(trialDraftPath(language), owner)
      : saveTrialDraft(language, value, owner)).then(() => {
        const latest = useTrials.getState().drafts[language];
        if (latest?.value === value && latest.storageError) update(language, { ...latest, storageError: false });
      }, () => {
        const latest = useTrials.getState().drafts[language];
        if (latest?.value === value) update(language, { ...latest, storageError: true });
      });
  }, [language, original, update]);

  const updateDraft = useCallback((value: string) => {
    const existing = useTrials.getState().drafts[language];
    if ((existing?.value ?? original) === value) return;
    const next = {
      ...(existing ?? { value: original, dirty: false }),
      value,
      dirty: value !== original,
      storageError: false,
    };
    delete next.availableRecovery;
    delete next.versions;
    update(language, next);
    persistTrial(value);
  }, [language, original, persistTrial, update]);
  const rendered = useMemo(() => renderDocument(draft), [draft]);
  const data = useMemo(() => notebookTable(rendered, draft), [rendered, draft]);
  const { nodes } = rendered;
  const first = nodes[0];
  const title = first && isElement(first) && first.tag === 'h1' ? flattenText([first]) : '';
  const section = data && nodes[data.index - 1];
  const heading = section && isElement(section) && section.tag === 'h2' ? flattenText([section]) : '';
  const bodyEnd = data ? data.index - (heading ? 1 : 0) : nodes.length;
  const editCell = (cell: CellSelection) => {
    setSelection({ cell, request: focus + 1 });
    setMode('edit');
  };
  const reset = () => {
    const existing = useTrials.getState().drafts[language] ?? { value: original, dirty: false };
    const value = previous === undefined ? original : previous;
    if (previous === undefined) {
      update(language, { ...existing, value, previous: draft, dirty: false, storageError: false });
    } else {
      const { previous: _previous, ...withoutPrevious } = existing;
      update(language, { ...withoutPrevious, value, dirty: value !== original, storageError: false });
    }
    persistTrial(value);
  };
  const save = () => void saveTrial(language);

  async function restoreRecovery(saveAs = false): Promise<void> {
    if (recoveryBusy) return;
    const current = useTrials.getState().drafts[language];
    const recovery = current?.availableRecovery;
    if (!recovery) return;
    setRecoveryBusy(true);
    const value = recovery.text;
    const { previous: _previous, ...withoutPrevious } = current;
    update(language, {
      ...withoutPrevious,
      value,
      dirty: value !== original,
      storageError: false,
    });
    if (!saveAs) setMode('edit');
    try {
      const owner = await windowDraftOwner();
      if (value === original) await clearOwnDraft(trialDraftPath(language), owner);
      else await saveTrialDraft(language, value, owner, recovery);
      const latest = useTrials.getState().drafts[language];
      if (latest?.availableRecovery?.revision === recovery.revision) {
        const { availableRecovery: _availableRecovery, versions: _versions, ...withoutRecovery } = latest;
        update(language, { ...withoutRecovery, storageError: false });
      }
      if (saveAs && useTrials.getState().drafts[language]?.value === value) await saveTrial(language);
    } catch {
      const latest = useTrials.getState().drafts[language];
      if (latest?.value === value) update(language, { ...latest, availableRecovery: recovery, storageError: true });
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function discardRecovery(): Promise<void> {
    if (recoveryBusy) return;
    const current = useTrials.getState().drafts[language];
    const recovery = current?.availableRecovery;
    if (!recovery) return;
    setRecoveryBusy(true);
    try {
      await discardDraft(recovery);
      const latest = useTrials.getState().drafts[language];
      if (latest?.availableRecovery?.revision === recovery.revision) {
        const { availableRecovery: _availableRecovery, versions: _versions, ...withoutRecovery } = latest;
        const versions = latest.versions?.filter(item => item.revision !== recovery.revision) ?? [];
        update(language, { ...withoutRecovery, storageError: false,
          ...(versions[0] ? { versions, availableRecovery: versions[0] } : {}) });
      }
    } catch {
      const latest = useTrials.getState().drafts[language];
      if (latest) update(language, { ...latest, storageError: true });
    } finally {
      setRecoveryBusy(false);
    }
  }
  const trial = drafts[language];
  useLayoutEffect(() => {
    if (mode !== 'read') setEditorMounted(true);
  }, [mode]);

  return (
    <section id="trial-notebook" className="start-notebook" data-view={mode} aria-label={t(MESSAGE_KEYS.startSampleLabel)}>
      <div className="start-notebook-inner">
        {drafts[language]?.availableRecovery ? (
          <div className="start-trial-recovery" role="status">
            <div className="start-trial-recovery-copy">
              <strong>{t(MESSAGE_KEYS.trialRecoveryAvailable)}</strong>
              <span>{t(MESSAGE_KEYS.trialRecoveryHint)}</span>
              {trial?.availableRecovery && <DraftVersions drafts={trial.versions ?? [trial.availableRecovery]}
                selected={trial.availableRecovery} saved={original} disabled={recoveryBusy || busy}
                onChoose={copy => update(language, { ...trial, availableRecovery: copy })} />}
            </div>
            <div className="start-trial-recovery-actions">
              <button type="button" className="app-button app-button--primary" disabled={recoveryBusy || busy}
                onClick={() => void restoreRecovery()}>{t(MESSAGE_KEYS.draftRestore)}</button>
              <button type="button" className="app-button" disabled={recoveryBusy || busy}
                onClick={() => void restoreRecovery(true)}>{t(MESSAGE_KEYS.startDemoSave)}</button>
              <button type="button" className="app-button" disabled={recoveryBusy || busy}
                onClick={() => void discardRecovery()}>{t(MESSAGE_KEYS.draftDiscard)}</button>
            </div>
          </div>
        ) : null}
        {drafts[language]?.storageError ? (
          <p className="start-trial-storage-error" role="alert">{t(MESSAGE_KEYS.trialStorageFailed)}</p>
        ) : null}
        <header className="start-notebook-header">
          <div className="start-sample-id">
            <IconSample size={17} />
            <span>{t(mode === 'edit' ? MESSAGE_KEYS.trialSplit : MESSAGE_KEYS.startSampleLabel)}</span>
            <small>field-notes.{language}.md</small>
          </div>
          {changed || previous !== undefined ? (
            <button type="button" className="start-reset" onClick={reset}>
              <IconRestore />{t(previous !== undefined ? MESSAGE_KEYS.startDemoUndo : MESSAGE_KEYS.startDemoReset)}
            </button>
          ) : null}
          {drafts[language]?.written && (
            <button type="button" className="start-reset" disabled={busy} onClick={() => void saveTrial(language, true)}>
              {t(MESSAGE_KEYS.retryOpen)}
            </button>
          )}
          {changed ? (
            <button type="button" disabled={busy} className="start-save-draft" onClick={save}>
              <IconSave />{t(MESSAGE_KEYS.startDemoSave)}
            </button>
          ) : (
            <button type="button" className="start-open-sample" onClick={() => void openSample()}>
              {t(MESSAGE_KEYS.emptySample)}<IconLaunch size={15} />
            </button>
          )}
        </header>

        <div className="start-demo-card">
          {editorMounted || mode !== 'read' ? (
            <div className="start-demo-code" hidden={mode === 'read'}>
              <div className="start-pane-label"><IconSource /> {t(MESSAGE_KEYS.fileMarkdown)} <small>{t(MESSAGE_KEYS.fileUtf8)}</small></div>
              <Suspense fallback={<div className="start-loading">{t(MESSAGE_KEYS.emptyOpening)}</div>}>
                <SampleEditor key={language} memory={notebookMemory.current} text={draft} language={language} onChange={updateDraft}
                  selection={selection?.request === focus ? selection.cell : null}
                  focusRequest={mode === 'read' ? 0 : focus} />
              </Suspense>
            </div>
          ) : null}

          {mode !== 'source' ? (
            <div className="start-demo-reading">
              {mode === 'edit' ? <div className="start-pane-label">{t(MESSAGE_KEYS.startDemoPreview)}</div> : null}
              <article className="start-article">
                {title ? (
                  <div className="start-cover">
                    <img className="start-heron" src={birdMorning} alt="" />
                    <div className="start-cover-copy">
                      <div className="start-folio" aria-hidden="true">{t(MESSAGE_KEYS.sampleFolio)} <span /> {formatCount(1, 2)}</div>
                      <h1>{title}</h1>
                      <div className="start-metadata">
                        <span>{t(MESSAGE_KEYS.startDemoSceneLabel)}</span>
                        <span>07:00 – 07:30</span>
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className="start-manuscript">
                  {!nodes.length ? <p className="start-empty-draft">{t(MESSAGE_KEYS.startDemoEmpty)}</p> : null}
                  <Prose nodes={nodes.slice(title ? 1 : 0, bodyEnd)} />
                  {data ? (
                    <>
                      <Observations key={language + ':' + data.table.columnCount} data={data} heading={heading} edit={editCell} view={view} onView={setView}
                        sort={sort} onSort={setSort} />
                      <Prose nodes={nodes.slice(data.index + 1)} />
                    </>
                  ) : null}
                </div>
              </article>
            </div>
          ) : null}
        </div>
        <footer className="start-demo-footer">
          <IconEdit size={15} />
          <span>{t(mode !== 'read' || changed || !data ? MESSAGE_KEYS.startDemoHint
            : view === 'chart' ? MESSAGE_KEYS.startDemoChartHint : MESSAGE_KEYS.startDemoTableHint)}</span>
          <span className="start-file-format">{t(MESSAGE_KEYS.fileMarkdown)}</span>
        </footer>
      </div>
    </section>
  );
}
