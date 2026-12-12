import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import brandIcon from '../../src-tauri/icons/64x64.png';
import { currentPlatform, resolveAccelerator, SHORTCUTS } from '../app/accelerator.ts';
import { FONT_SCALE_MAX, FONT_SCALE_MIN } from '../app/preferences.ts';
import { isDirty } from '../app/save.ts';
import { useAppStore } from '../app/store.ts';
import { isEditorMode } from '../editor/modes.ts';
import { useT } from '../locales/useT.ts';
import { IconCommand, IconExport, IconMinus, IconNewTab, IconOpen, IconOutline, IconPlus, IconSave, IconSearch, IconSliders } from './icons.tsx';
import { ModeSwitch } from './ModeSwitch.tsx';
import { MAX_TABS } from './tabs.ts';
import '../styles/workspace.css';

interface ToolbarProps {
  readonly settingsOpen: boolean;
  readonly onToggleSettings: () => void;
  readonly onExport: () => void;
  readonly onFind: () => void;
  readonly onOpenPalette: () => void;
}

export function Toolbar({ settingsOpen, onToggleSettings, onExport, onFind, onOpenPalette }: ToolbarProps) {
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
  const hasDocument = useAppStore((state) => state.document !== null);
  const dirty = useAppStore((state) => state.document !== null && isDirty(state.document, state.savedText));
  const saving = useAppStore((state) => state.saving);
  const platform = currentPlatform();
  const paletteHint = resolveAccelerator(currentPlatform(), SHORTCUTS.openPalette);
  const newTabHint = resolveAccelerator(platform, SHORTCUTS.newTab);
  const outlineLabel = t(outlineOpen ? MESSAGE_KEYS.toolbarOutlineHide : MESSAGE_KEYS.toolbarOutlineShow);
  const zoom = String(Math.round(fontScale * 100)) + '%';
  const saveLabel = t(MESSAGE_KEYS.toolbarSave);

  return (
    <header className="app-toolbar">
      <div className="app-brand" aria-label="MarkdownBuddy">
        <img src={brandIcon} alt="" width="26" height="26" />
        <span>MarkdownBuddy</span>
      </div>

      <div className="app-toolbar-group workspace-files">
        <button
          type="button"
          className="app-button workspace-open"
          aria-label={t(MESSAGE_KEYS.toolbarOpen)}
          onClick={() => void openViaDialog()}
          title={t(MESSAGE_KEYS.modeTitleWithHint, { label: t(MESSAGE_KEYS.emptyOpen), hint: resolveAccelerator(platform, SHORTCUTS.openDocument) })}
        >
          <IconOpen />
          <span>{t(MESSAGE_KEYS.toolbarOpen)}</span>
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={() => void openInNewTab()}
          disabled={!canOpenNewTab}
          aria-label={t(MESSAGE_KEYS.toolbarOpenInNewTab)}
          title={canOpenNewTab ? t(MESSAGE_KEYS.toolbarOpenInNewTabHint, { hint: newTabHint }) : t(MESSAGE_KEYS.toolbarTabLimit, { count: String(MAX_TABS) })}
        >
          <IconNewTab />
        </button>
      </div>

      <ModeSwitch />

      <div className="app-toolbar-spacer" />

      <div className="app-toolbar-group workspace-document">
        {hasDocument && (isEditorMode(mode) || dirty || saving) ? (
          <button
            type="button"
            className="app-button workspace-save"
            onClick={() => void saveDocument()}
            disabled={!dirty || saving}
            aria-label={saveLabel}
            title={t(MESSAGE_KEYS.modeTitleWithHint, { label: saveLabel, hint: resolveAccelerator(platform, SHORTCUTS.saveDocument) })}
          >
            <IconSave />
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
              <IconSearch />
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
              <IconOutline />
            </button>
            <button
              type="button"
              className="app-button workspace-export"
              onClick={onExport}
              aria-controls="app-export-dialog"
              aria-label={t(MESSAGE_KEYS.toolbarExport)}
              title={t(MESSAGE_KEYS.toolbarExport)}
            >
              <IconExport />
              <span>{t(MESSAGE_KEYS.toolbarExportShort)}</span>
            </button>
          </>
        ) : null}
      </div>

      <div className="app-toolbar-group app-fontsize" role="group" aria-label={t(MESSAGE_KEYS.toolbarFontSize)}>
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
      </div>

      <div className="app-toolbar-group workspace-tools">
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onOpenPalette}
          aria-label={t(MESSAGE_KEYS.toolbarPalette)}
          title={t(MESSAGE_KEYS.toolbarPaletteHint, { hint: paletteHint })}
        >
          <IconCommand />
        </button>
        <button
          type="button"
          className="app-button app-button--icon"
          onClick={onToggleSettings}
          aria-expanded={settingsOpen}
          aria-controls="app-settings-dialog"
          aria-label={t(MESSAGE_KEYS.toolbarSettings)}
          title={t(MESSAGE_KEYS.toolbarSettings)}
        >
          <IconSliders />
        </button>
      </div>
    </header>
  );
}
