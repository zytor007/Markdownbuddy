import { editorActions, formatKeys, runEditorCommand } from '../editor/actions.ts';
import type { MarkdownFormat } from '../editor/formatting.ts';
import { EditorToolbar } from './EditorToolbar.tsx';
import { useLayoutEffect, useRef, useState } from 'react';
import { historyField } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, highlightActiveLine, lineNumbers } from '@codemirror/view';
import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import type { CellSelection } from '../app/table-selection.ts';
import { editorBaseExtensions, searchPhrasesFor } from '../editor/editorExtensions.ts';
import { revealInDocument } from '../editor/tableReveal.ts';
import { t } from '../locales/i18n.ts';
import type { LanguageChoice } from '../locales/languages.ts';

// Each localized notebook has a distinct draft. Save only the immutable
// history and selection, never a view or extensions closing over React.
export type NotebookMemory = Partial<Record<LanguageChoice, {
  doc: EditorState['doc'];
  selection: EditorState['selection'];
  history: unknown;
}>>;

interface Props {
  memory: NotebookMemory;
  language: LanguageChoice;
  text: string;
  onChange: (text: string) => void;
  selection: CellSelection | null;
  focusRequest: number;
}

// Loaded on the first edit. Keeping one view alive preserves history, scroll and
// the IME composition across source / split view / reading.
export default function SampleEditor({ memory, language, text, onChange, selection, focusRequest }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const initial = useRef(text);
  const [tools, setTools] = useState({ inTable: false, canUndo: false, canRedo: false, active: [] as MarkdownFormat[] });
  useLayoutEffect(() => {
    if (!host.current) return;
    const entry = memory[language];
    const saved = entry?.doc.toString() === initial.current ? entry : undefined;
    delete memory[language];
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: saved?.doc ?? initial.current,
        ...(saved ? { selection: saved.selection } : {}),
        extensions: [
          ...(saved ? [historyField.init(() => saved.history)] : []),
          formatKeys,
          ...editorBaseExtensions({ phrases: searchPhrasesFor(language) }),
          EditorView.contentAttributes.of({ 'aria-label': t(MESSAGE_KEYS.startDemoEditor), spellcheck: 'false' }),
          lineNumbers(), highlightActiveLine(),
          EditorView.updateListener.of(update => {
            if (update.docChanged || update.selectionSet) setTools(editorActions(update.state));
            if (update.docChanged) onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    editor.current = view;
    setTools(editorActions(view.state));
    return () => {
      const { doc, selection } = view.state;
      memory[language] = { doc, selection, history: view.state.field(historyField) };
      view.destroy();
      editor.current = null;
    };
  }, [language, memory, onChange]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || view.state.doc.toString() === text) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
  }, [text]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || !focusRequest) return;
    view.focus();
    if (!selection) return;
    const target = revealInDocument(view.state.doc, selection);
    if (target.kind === 'cell') {
      view.dispatch({
        selection: { anchor: target.range.from, head: target.range.to },
        effects: EditorView.scrollIntoView(target.range.from, { y: 'center' }),
      });
    }
  }, [selection, focusRequest]);

  return <>
    <EditorToolbar editor={editor} {...tools} onCommand={command => { if (editor.current) runEditorCommand(editor.current, command); }} />
    <div className="start-source-host" ref={host} />
  </>;
}
