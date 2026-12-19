import { editorSource } from './textMirror.ts';
import { isolateHistory } from '@codemirror/commands';
import { markdownLanguage } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';
import { chartFenceSource, insertChartFence, readTableNode, renderDocument, tableChartOption } from '@markdownbuddy/md-render';

export const tableCommands = ['rowAfter', 'columnAfter', 'tableChart', 'removeRow', 'removeColumn'] as const;
export type TableCommand = typeof tableCommands[number];

// Use Lezer to exclude code, quotes and incomplete tables. Only change the
// requested spans. Cell spelling, indentation, escapes and alignment survive.
export function changeTable(source: string, offset: number, command: TableCommand) {
  const tree = markdownLanguage.parser.parse(source);
  let node = tree.resolveInner(offset, -1);
  while (node.name !== 'Table' && node.parent) node = node.parent;
  if (node.name !== 'Table' || node.parent?.name !== 'Document') return null;
  const { from, to } = node;
  const original = source.slice(from, to);
  const lines = original.split('\n');
  const row = source.slice(from, offset).split('\n').length - 1;
  const line = lines[row];
  if (!line || lines.length < 3) return null;
  const rendered = renderDocument(original);
  const table = rendered.nodes[0] && readTableNode(rendered.nodes[0]);
  if (!table || rendered.nodes.length !== 1 || table.body.length !== lines.length - 2) return null;
  // Do not normalize ragged rows, omitted outer pipes or escaped delimiters.
  const markers = lines.map(text => {
    const result: number[] = [];
    for (let i = 0; i < text.length; ++i) {
      if (text[i] === '\\') ++i;
      else if (text[i] === '|') result.push(i);
    }
    return result;
  });
  if (markers.some((pipes, i) => pipes.length !== table.columnCount + 1 ||
      lines[i]!.slice(0, pipes[0]).trim() || lines[i]!.slice(pipes.at(-1)! + 1).trim())) return null;
  if (command === 'tableChart') {
    const chart = tableChartOption(table, []);
    if (!chart.ok) return null;
    const fence = chartFenceSource(chart.option);
    const end = source[to] === '\n' ? to + 1 : to;
    const next = insertChartFence(source, { from, to: end }, fence);
    if (!next) return null;
    const insert = next.slice(end, end + next.length - source.length);
    return { from: end, to: end, insert, anchor: end + insert.indexOf(fence) };
  }

  const x = offset - from - lines.slice(0, row).reduce((n, l) => n + l.length + 1, 0);
  const column = Math.min(table.columnCount - 1, Math.max(0, markers[row]!.filter(p => p < x).length - 1));
  let focusRow = row, focusColumn = column;
  if (command === 'rowAfter') {
    focusRow = Math.max(2, row + 1);
    lines.splice(focusRow, 0, '|' + '   |'.repeat(table.columnCount));
  } else if (command === 'removeRow') {
    if (row < 2 || lines.length === 3) return null;
    lines.splice(row, 1);
    focusRow = Math.min(row, lines.length - 1);
  } else {
    const add = command === 'columnAfter';
    if (!add && table.columnCount <= 1) return null;
    focusColumn = add ? column + 1 : Math.min(column, table.columnCount - 2);
    lines.forEach((text, i) => {
      const pipes = markers[i]!;
      const right = pipes[column + 1]! + 1;
      lines[i] = add ? text.slice(0, right) + (i === 1 ? ' --- |' : '   |') + text.slice(right)
        : text.slice(0, pipes[column]! + 1) + text.slice(right);
    });
  }
  const insert = lines.join('\n');
  const changed = renderDocument(insert);
  const model = changed.nodes[0] && readTableNode(changed.nodes[0]);
  if (!model || changed.nodes.length !== 1 || model.body.length !== lines.length - 2) return null;
  const start = lines.slice(0, focusRow).reduce((n, l) => n + l.length + 1, 0);
  const pipe = [...lines[focusRow]!.matchAll(/\\.|\|/g)].filter(m => m[0] === '|')[focusColumn];
  if (!pipe) return null;
  return { from, to, insert, anchor: from + start + pipe.index + 1 };
}

export function runTableCommand(view: EditorView, command: TableCommand) {
  const { state } = view;
  if (view.composing || state.readOnly || state.selection.ranges.length !== 1) return false;
  const { from, to } = state.selection.main;
  if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return false;
  const change = changeTable(editorSource(view), from, command);
  if (!change) return false;
  const { anchor, ...changes } = change;
  view.dispatch({ changes, selection: { anchor }, scrollIntoView: true,
    userEvent: 'input.table', annotations: isolateHistory.of('full') });
  view.focus();
  return true;
}
