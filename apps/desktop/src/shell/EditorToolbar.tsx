import { useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { runTableCommand, tableCommands } from '../editor/tableCommands.ts';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { currentPlatform } from '../app/accelerator.ts';
import type { ReactNode } from 'react';
import type { MarkdownEditorCommand, MarkdownFormat } from '../editor/formatting.ts';
import { useT } from '../locales/useT.ts';

const LABELS = {
  bold: MESSAGE_KEYS.editorBold,
  italic: MESSAGE_KEYS.editorItalic,
  inlineCode: MESSAGE_KEYS.editorInlineCode,
  link: MESSAGE_KEYS.editorLink,
  heading1: MESSAGE_KEYS.editorHeading1,
  heading2: MESSAGE_KEYS.editorHeading2,
  heading3: MESSAGE_KEYS.editorHeading3,
  bulletList: MESSAGE_KEYS.editorBulletList,
  numberedList: MESSAGE_KEYS.editorNumberedList,
  quote: MESSAGE_KEYS.editorQuote,
  divider: MESSAGE_KEYS.editorDivider,
} as const;

const TOOLS: readonly {
  readonly format: MarkdownFormat;
  readonly group: 'text' | 'heading' | 'block';
  readonly glyph: ReactNode;
}[] = [
  { format: 'bold', group: 'text', glyph: 'B' },
  { format: 'italic', group: 'text', glyph: 'I' },
  { format: 'inlineCode', group: 'text', glyph: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5M14 5l-4 14" /></> },
  { format: 'link', group: 'text', glyph: <><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19" /></> },
  { format: 'heading1', group: 'heading', glyph: 'H1' },
  { format: 'heading2', group: 'heading', glyph: 'H2' },
  { format: 'heading3', group: 'heading', glyph: 'H3' },
  { format: 'bulletList', group: 'block', glyph: <><circle cx="5" cy="7" r=".8" /><circle cx="5" cy="12" r=".8" /><circle cx="5" cy="17" r=".8" /><path d="M9 7h10M9 12h10M9 17h10" /></> },
  { format: 'numberedList', group: 'block', glyph: <><path d="M8 7h12M8 12h12M8 17h12" /><path d="M3.5 6h2v3h-2m0 2h2l-2 2h2m-2 2h2v3h-2" /></> },
  { format: 'quote', group: 'block', glyph: <><path d="M6 17c-.7-1.3-1-2.8-1-4.5C5 8.8 7.1 6.2 11 5l.7 2.1c-2.2.9-3.4 2.1-3.6 3.9H11V17H6Zm9 0c-.7-1.3-1-2.8-1-4.5 0-3.7 2.1-6.3 6-7.5l.7 2.1c-2.2.9-3.4 2.1-3.6 3.9H20V17h-5Z" /></> },
  { format: 'divider', group: 'block', glyph: <><path d="M3 12h18M6 6h12M6 18h12" /></> },
];

const TOOL_GROUPS = ['text', 'heading', 'block'] as const;

function EditorGlyph({ name, children }: { name: string; children: ReactNode }) {
  return <svg className="workspace-format-glyph" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" data-glyph={name}>{children}</svg>;
}

interface EditorToolbarProps {
  readonly editor: { readonly current: EditorView | null };
  readonly inTable: boolean;
  readonly active: readonly MarkdownFormat[];
  readonly onCommand: (command: MarkdownEditorCommand) => void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export function EditorToolbar({ editor, inTable, onCommand, canUndo, canRedo, active }: EditorToolbarProps) {
  const t = useT();
  const [blocked, setBlocked] = useState(false);
  const hint = (name: string) => {
    const key = new Map([['bold','B'], ['italic','I'], ['link','Shift+L'], ['inlineCode','`']]).get(name);
    return key ? ' · ' + (currentPlatform() === 'macos' ? '⌘' : 'Ctrl+') + key : '';
  };
  return (
    <div className="workspace-formatbar" role="group" aria-label={t(MESSAGE_KEYS.editorFormatting)}>
      <span className="workspace-formatbar-label">{t(MESSAGE_KEYS.editorFormatting)}</span>
      {inTable && <div className="workspace-table-actions">
        <select value="" aria-label={t(MESSAGE_KEYS.tableOptions)} onChange={event => {
          const command = tableCommands.find(key => key === event.currentTarget.value);
          if (command && editor.current) {
            const ok = runTableCommand(editor.current, command);
            setBlocked(!ok);
            if (!ok) editor.current.focus();
          }
        }}>
          <option disabled value="">{t(MESSAGE_KEYS.tableOptions)}</option>
          {tableCommands.map(key => <option key={key} value={key}>{t(MESSAGE_KEYS[key])}</option>)}
        </select>
        {blocked && <span role="status">{t(MESSAGE_KEYS.tableBlocked)}</span>}
      </div>}
      <div className="workspace-formatbar-tools">
        {TOOL_GROUPS.map(group => (
          <div key={group} className="workspace-formatbar-group" data-format-group={group}>
            {TOOLS.filter(tool => tool.group === group).map(({ format, glyph }, index) => (
              <button
                key={format}
                type="button"
                className="workspace-format-button"
                aria-pressed={format === 'divider' ? undefined : active.includes(format)}
                data-tool-group={group}
                data-group-start={index === 0 || undefined}
                aria-label={t(LABELS[format])}
                title={t(LABELS[format]) + hint(format)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => onCommand(format)}
              >
                {typeof glyph === 'string' ? <span className={format.startsWith('heading') ? 'workspace-format-heading' : 'workspace-format-letter'} aria-hidden="true">{glyph}</span> : (
                  <EditorGlyph name={format}>{glyph}</EditorGlyph>
                )}
              </button>
            ))}
          </div>
        ))}
      </div>
      <span className="workspace-formatbar-hint">{t(MESSAGE_KEYS.editorFormatHint)}</span>
      <div className="workspace-formatbar-history">
        <button type="button" className="workspace-format-button" aria-label={t(MESSAGE_KEYS.editorUndo)}
          disabled={!canUndo} title={t(MESSAGE_KEYS.editorUndo)} onMouseDown={event => event.preventDefault()}
          onClick={() => onCommand('undo')}><EditorGlyph name="undo"><path d="M9 13 4 8l5-5" /><path d="M4 8h10a6 6 0 0 1 0 12H9" /></EditorGlyph></button>
        <button type="button" className="workspace-format-button" aria-label={t(MESSAGE_KEYS.editorRedo)}
          disabled={!canRedo} title={t(MESSAGE_KEYS.editorRedo)} onMouseDown={event => event.preventDefault()}
          onClick={() => onCommand('redo')}><EditorGlyph name="redo"><path d="m15 13 5-5-5-5" /><path d="M20 8H10a6 6 0 0 0 0 12h5" /></EditorGlyph></button>
      </div>
    </div>
  );
}
