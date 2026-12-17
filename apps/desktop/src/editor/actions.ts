import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection, Prec, type EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { activeFormats, formatSelection, type MarkdownEditorCommand } from './formatting.ts';

export function runEditorCommand(view: EditorView, command: MarkdownEditorCommand): boolean {
  if (view.composing || view.state.readOnly) return false;
  if (command === 'undo' || command === 'redo') {
    (command === 'undo' ? undo : redo)(view);
  } else {
    const state = view.state;
    const changes = [];
    const ranges = [];
    let offset = 0;
    let previousEnd = -1;
    for (const range of state.selection.ranges) {
      const { from, to } = range;
      // Delimiters and prefixes are local to the selected lines. Include the
      // adjacent breaks for divider spacing, without flattening the entire doc.
      const start = Math.max(0, state.doc.lineAt(from).from - 2);
      const end = Math.min(state.doc.length, state.doc.lineAt(to).to + 1);
      const text = state.sliceDoc(start, end);
      const selected = text.slice(from - start, to - start);
      if (/^(?: {0,3}(?:`{3,}|~{3,}|\$\$\s*$)|---\s*$)/m.test(selected)) return false;
      const change = formatSelection(text, from - start, to - start, command);
      const left = start + change.from;
      const right = start + change.to;
      if (left < previousEnd || (left === previousEnd && left === right)) return false;
      previousEnd = right;
      changes.push({ from: left, to: right, insert: change.insert });
      const a = start + offset + change.selectionFrom;
      const b = start + offset + change.selectionTo;
      ranges.push(range.anchor > range.head ? EditorSelection.range(b, a) : EditorSelection.range(a, b));
      offset += change.insert.length - (right - left);
    }
    view.dispatch({
      changes,
      selection: EditorSelection.create(ranges, state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: 'input.format',
      annotations: isolateHistory.of('full'),
    });
  }
  view.focus();
  return true;
}

export function editorActions(state: EditorState) {
  const { from, to } = state.selection.main;
  const start = state.doc.lineAt(from).from;
  const end = state.doc.lineAt(to).to;
  const active = activeFormats(state.sliceDoc(start, end), from - start, to - start);
  const inTable = state.doc.lineAt(from).text.trimStart().startsWith('|');
  return { inTable, canUndo: undoDepth(state) > 0, canRedo: redoDepth(state) > 0, active };
}

export const formatKeys = Prec.highest(keymap.of([
  { key: 'Mod-b', run: view => runEditorCommand(view, 'bold') },
  { key: 'Mod-i', run: view => runEditorCommand(view, 'italic') },
  { key: 'Mod-Shift-l', run: view => runEditorCommand(view, 'link') },
  { key: 'Mod-`', run: view => runEditorCommand(view, 'inlineCode') },
]));
