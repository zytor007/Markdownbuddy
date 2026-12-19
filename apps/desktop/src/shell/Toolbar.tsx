import { formatCount, formatPercent } from '../app/format.ts';
import { useEffect, useRef, useState } from 'react';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { FONT_SCALE_MAX, FONT_SCALE_MIN } from '../app/preferences.ts';
import { isDirty } from '../app/save.ts';
import { saveCurrentAs, useAppStore } from '../app/store.ts';
import { isEditorMode } from '../editor/modes.ts';
import { useT } from '../locales/useT.ts';
import { IconCommand, IconExport, IconMinus, IconMore, IconNewTab, IconOpen, IconOutline, IconPlus, IconSample, IconSave, IconSearch, IconSliders } from './icons.tsx';
import { ModeSwitch } from './ModeSwitch.tsx';
import { MAX_TABS } from './tabs.ts';
import '../styles/workspace.css';
import '../styles/toolbar.css';

interface ToolbarProps {
  readonly settingsOpen: boolean;
  readonly onToggleSettings: () => void;
  readonly onExport: () => void;
  readonly onFind: () => void;
  readonly onOpenPalette: () => void;
}

export function Toolbar({ settingsOpen, onToggleSettings, onExport, onFind, onOpenPalette }: ToolbarProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const t = useT();
  const openViaDialog = useAppStore((state) => state.openViaDialog);
  const openInNewTab = useAppStore((state) => state.openInNewTab);
  const saveDocument = useAppStore((state) => state.saveDocument);
  const canOpenNewTab = useAppStore((state) => state.tabs.length < MAX_TABS);
  const outlineOpen = useAppStore((state) => state.outlineOpen);
  const toggleOutline = useAppStore((state) => state.toggleOutline);
  const fontScale = useAppStore((state) => state.preferences.fontScale);
  const adjustFontScale = useAppStore((state) => state.adjustFontScale);
  const resetFontScale = useAppStore((state) => state.resetFontScale);
  const mode = useAppStore((state) => state.preferences.mode);
  const document = useAppStore((state) => state.document);
  const cell = useAppStore(state => state.pendingSelection);
  const saveAs = () => void saveCurrentAs();
  const hasDocument = document !== null;
  const dirty = useAppStore((state) => state.document !== null && isDirty(state.document, state.savedText));
  const saving = useAppStore((state) => state.saving);
  const platform = currentPlatform();
  const paletteHint = resolveAccelerator(currentPlatform(), SHORTCUTS.openPalette);
  const newTabHint = resolveAccelerator(platform, SHORTCUTS.newTab);
  const outlineLabel = t(outlineOpen ? MESSAGE_KEYS.toolbarOutlineHide : MESSAGE_KEYS.toolbarOutlineShow);
  const zoom = formatPercent(fontScale);
  const saveLabel = t(MESSAGE_KEYS.toolbarSave);

  useEffect(() => {
    if (!overflowOpen) return;

    const panel = overflowRef.current?.querySelector<HTMLElement>('.workspace-overflow-panel');
    panel?.querySelector<HTMLButtonElement>('button:enabled')?.focus();
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!overflowRef.current?.contains(event.target as Node)) setOverflowOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOverflowOpen(false);
      overflowButtonRef.current?.focus();
    };

    globalThis.document.addEventListener('pointerdown', closeOnOutsidePointer);
    globalThis.document.addEventListener('keydown', closeOnEscape);
    return () => {
      globalThis.document.removeEventListener('pointerdown', closeOnOutsidePointer);
      globalThis.document.removeEventListener('keydown', closeOnEscape);
    };
  }, [overflowOpen]);

  const runOverflowAction = (action: () => void) => {
    setOverflowOpen(false);
    overflowButtonRef.current?.focus();
    action();
  };

  return (
    <header className="app-toolbar" data-document={hasDocument ? 'true' : undefined}>
      <div className="app-brand" aria-label={t(MESSAGE_KEYS.brandName)}>
        <span>{t(MESSAGE_KEYS.brandName)}</span>
      </div>

      {hasDocument ? (
        <div className="app-toolbar-group workspace-files">
          <button
          type="button"
          className="app-button workspace-open"
          aria-label={t(MESSAGE_KEYS.toolbarOpen)}
          onClick={() => void openViaDialog()}
          title={t(MESSAGE_KEYS.modeTitleWithHint, { label: t(MESSAGE_KEYS.emptyOpen), hint: resolveAccelerator(platform, SHORTCUTS.openDocument) })}
          >
            <IconOpen size={18} />
            <span>{t(MESSAGE_KEYS.toolbarOpen)}</span>
          </button>
          <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => void openInNewTab()}
          disabled={!canOpenNewTab}
          aria-label={t(MESSAGE_KEYS.toolbarOpenInNewTab)}
          title={canOpenNewTab ? t(MESSAGE_KEYS.toolbarOpenInNewTabHint, { hint: newTabHint }) : t(MESSAGE_KEYS.toolbarTabLimit, { count: formatCount(MAX_TABS) })}
          >
            <IconNewTab size={18} />
          </button>
        </div>
      ) : <div className="app-toolbar-spacer" />}
      <ModeSwitch />

      {document ? (
        <>
          <div className="workspace-file-identity" title={document.path} dir="auto">
            <IconSample size={17} />
            <span>{document.fileName}</span>
          </div>
          <div className="app-toolbar-spacer" />
        </>
      ) : null}

      <div className="app-toolbar-group workspace-document">
        {cell && mode === 'read' && (
          <button type="button" className="app-button workspace-edit-cell"
            onClick={() => useAppStore.getState().setMode('edit')}>{t(MESSAGE_KEYS.editCell)}</button>
        )}
        {hasDocument && (isEditorMode(mode) || dirty || saving) ? (
          <button
            type="button"
            className="app-button workspace-save"
            onClick={() => void saveDocument()}
            disabled={!dirty || saving}
            aria-label={saveLabel}
            title={t(MESSAGE_KEYS.modeTitleWithHint, { label: saveLabel, hint: resolveAccelerator(platform, SHORTCUTS.saveDocument) })}
          >
            <IconSave size={18} />
            <span>{saving ? t(MESSAGE_KEYS.statusSaving) : saveLabel}</span>
          </button>
        ) : null}
        {hasDocument ? (
          <>
            <button
              type="button"
              className="app-button app-button--icon"
              onClick={onFind}
              aria-label={t(MESSAGE_KEYS.findLabel)}
              title={t(MESSAGE_KEYS.modeTitleWithHint, { label: t(MESSAGE_KEYS.findLabel), hint: resolveAccelerator(platform, SHORTCUTS.findInDocument) })}
            >
              <IconSearch size={18} />
            </button>
            <button
              type="button"
              className="app-button app-button--icon workspace-outline-toggle"
              onClick={toggleOutline}
              disabled={isEditorMode(mode)}
              aria-pressed={outlineOpen && !isEditorMode(mode)}
              aria-label={outlineLabel}
              title={isEditorMode(mode) ? t(MESSAGE_KEYS.toolbarOutlineUnavailable) : t(MESSAGE_KEYS.modeTitleWithHint, { label: outlineLabel, hint: resolveAccelerator(platform, SHORTCUTS.toggleOutline) })}
            >
              <IconOutline size={18} />
            </button>
            <button
              type="button"
              className="app-button workspace-export"
              onClick={event => { event.currentTarget.focus({ preventScroll: true }); onExport(); }}
              aria-controls="app-export-dialog"
              aria-label={t(MESSAGE_KEYS.toolbarExport)}
              title={t(MESSAGE_KEYS.toolbarExport)}
            >
              <IconExport size={18} />
              <span>{t(MESSAGE_KEYS.toolbarExportShort)}</span>
            </button>
          </>
        ) : null}
      </div>

      {hasDocument ? <div className="app-toolbar-group app-fontsize" role="group" aria-label={t(MESSAGE_KEYS.toolbarFontSize)}>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => adjustFontScale(-1)}
          disabled={fontScale <= FONT_SCALE_MIN}
          aria-label={t(MESSAGE_KEYS.toolbarFontSmaller)}
          title={t(MESSAGE_KEYS.toolbarFontSmaller)}
        >
          <IconMinus size={14} />
        </button>
        <button
          type="button"
          className="app-fontsize-value"
          onClick={resetFontScale}
          aria-label={zoom + ' · ' + t(MESSAGE_KEYS.toolbarFontReset)}
          title={t(MESSAGE_KEYS.toolbarFontReset)}
        >
          {zoom}
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => adjustFontScale(1)}
          disabled={fontScale >= FONT_SCALE_MAX}
          aria-label={t(MESSAGE_KEYS.toolbarFontLarger)}
          title={t(MESSAGE_KEYS.toolbarFontLarger)}
        >
          <IconPlus size={14} />
        </button>
      </div> : null}

      <div className="app-toolbar-group workspace-tools">
        <button
          type="button"
          className={hasDocument ? 'app-button app-button--icon' : 'app-button workspace-palette'}
          onClick={onOpenPalette}
          aria-label={t(MESSAGE_KEYS.toolbarPalette)}
          title={t(MESSAGE_KEYS.toolbarPaletteHint, { hint: paletteHint })}
        >
          <IconCommand size={18} />
          {!hasDocument ? <span className="workspace-palette-hint">{paletteHint}</span> : null}
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={event => { event.currentTarget.focus({ preventScroll: true }); onToggleSettings(); }}
          aria-expanded={settingsOpen}
          aria-controls="app-settings-dialog"
          aria-label={t(MESSAGE_KEYS.toolbarSettings)}
          title={t(MESSAGE_KEYS.toolbarSettings)}
        >
          <IconSliders size={18} />
        </button>
      </div>

      <div className="workspace-overflow" ref={overflowRef}>
        <button
          ref={overflowButtonRef}
          type="button"
          className="app-button app-button--icon workspace-overflow-toggle"
          aria-label={t(MESSAGE_KEYS.toolbarMoreActions)}
          aria-expanded={overflowOpen}
          aria-controls={overflowOpen ? 'workspace-overflow-panel' : undefined}
          title={t(MESSAGE_KEYS.toolbarMoreActions)}
          onClick={() => setOverflowOpen(value => !value)}
        >
          <IconMore size={18} />
        </button>
        {overflowOpen ? (
          <div onKeyDown={event => {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
            const index = buttons.indexOf(event.target as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
              (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
            buttons[next]?.focus();
          }} id="workspace-overflow-panel" className="workspace-overflow-panel" role="group" aria-label={t(MESSAGE_KEYS.toolbarMoreActions)}>
            <div className="workspace-overflow-group">
              <button type="button" className="workspace-overflow-action" onClick={() => runOverflowAction(() => void openViaDialog())}>
                <IconOpen size={17} /><span>{t(MESSAGE_KEYS.toolbarOpen)}</span>
              </button>
              <button type="button" className="workspace-overflow-action" disabled={!canOpenNewTab}
                title={canOpenNewTab ? t(MESSAGE_KEYS.toolbarOpenInNewTabHint, { hint: newTabHint }) : t(MESSAGE_KEYS.toolbarTabLimit, { count: formatCount(MAX_TABS) })}
                onClick={() => runOverflowAction(() => void openInNewTab())}>
                <IconNewTab size={17} /><span>{t(MESSAGE_KEYS.toolbarOpenInNewTab)}</span>
              </button>
            </div>
            {hasDocument ? (
              <>
                <div className="workspace-overflow-group">
                  <button type="button" className="workspace-overflow-action" onClick={() => runOverflowAction(saveAs)}>
                    <IconSave size={17} /><span>{t(MESSAGE_KEYS.saveAs)}</span><kbd>{resolveAccelerator(platform, SHORTCUTS.saveAs)}</kbd>
                  </button>
                  <button type="button" className="workspace-overflow-action" onClick={() => runOverflowAction(onFind)}>
                    <IconSearch size={17} /><span>{t(MESSAGE_KEYS.findLabel)}</span>
                  </button>
                  <button type="button" className="workspace-overflow-action" disabled={isEditorMode(mode)}
                    aria-pressed={outlineOpen && !isEditorMode(mode)}
                    title={isEditorMode(mode) ? t(MESSAGE_KEYS.toolbarOutlineUnavailable) : undefined}
                    onClick={() => runOverflowAction(toggleOutline)}>
                    <IconOutline size={17} /><span>{outlineLabel}</span>
                  </button>
                  <button type="button" className="workspace-overflow-action" onClick={() => runOverflowAction(onExport)}>
                    <IconExport size={17} /><span>{t(MESSAGE_KEYS.toolbarExport)}</span>
                  </button>
                </div>
                <div className="workspace-overflow-group workspace-overflow-zoom" role="group" aria-label={t(MESSAGE_KEYS.toolbarFontSize)}>
                  <button type="button" className="workspace-overflow-action" disabled={fontScale <= FONT_SCALE_MIN}
                    onClick={() => runOverflowAction(() => adjustFontScale(-1))}>
                    <IconMinus size={17} /><span>{t(MESSAGE_KEYS.toolbarFontSmaller)}</span>
                  </button>
                  <button type="button" className="workspace-overflow-action" aria-label={zoom + ' · ' + t(MESSAGE_KEYS.toolbarFontReset)}
                    title={t(MESSAGE_KEYS.toolbarFontReset)} onClick={() => runOverflowAction(resetFontScale)}>
                    <span className="workspace-overflow-zoom-value">{zoom}</span>
                  </button>
                  <button type="button" className="workspace-overflow-action" disabled={fontScale >= FONT_SCALE_MAX}
                    onClick={() => runOverflowAction(() => adjustFontScale(1))}>
                    <IconPlus size={17} /><span>{t(MESSAGE_KEYS.toolbarFontLarger)}</span>
                  </button>
                </div>
              </>
            ) : null}
            <div className="workspace-overflow-group">
              <button type="button" className="workspace-overflow-action" onClick={() => runOverflowAction(onOpenPalette)}>
                <IconCommand size={17} /><span>{t(MESSAGE_KEYS.toolbarPalette)}</span><kbd>{paletteHint}</kbd>
              </button>
              <button type="button" className="workspace-overflow-action" aria-expanded={settingsOpen}
                onClick={() => runOverflowAction(onToggleSettings)}>
                <IconSliders size={17} /><span>{t(MESSAGE_KEYS.toolbarSettings)}</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </header>
  );
}
