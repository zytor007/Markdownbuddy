import type { ChangeSet, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// Only the current document of a live view owns a mirror. A WeakMap keyed
// by Text would keep strings alive as long as history kept a shared node.
const latest = new WeakMap<EditorView, { doc: Text; source: string }>();

export function rememberSource(view: EditorView, source: string) {
  const doc = view.state.doc;
  if (doc.length === source.length) latest.set(view, { doc, source });
}

export function editorSource(view: EditorView) {
  const value = latest.get(view);
  if (value?.doc === view.state.doc) return value.source;
  const source = view.state.doc.toString();
  rememberSource(view, source);
  return source;
}

// A single inverse, not a second undo stack. For repeated formatting/undo,
// compare every changed range in both coordinate spaces, including its text.
// The unchanged regions are identical by construction. Large deletions and
// pasted documents must never pin the previous document here.
type Range = readonly [number, number, number, number];
export function createSplicer() {
  let inverse: { source: string; doc: Text; ranges: Range[] } | undefined;
  return (before: Text, after: Text, source: string, changes: ChangeSet) => {
    const prior = inverse?.doc === before && inverse.source.length === after.length ? inverse : undefined;
    const ranges: Range[] = [];
    let matches = !!prior;
    let size = 0;
    changes.iterChanges((from, to, start, end, insert) => {
      const range = prior?.ranges[ranges.length];
      if (!range || range[0] !== start || range[1] !== end || range[2] !== from || range[3] !== to ||
          prior!.source.slice(start, end) !== insert.toString()) matches = false;
      size += (to - from) + (end - start);
      if (ranges.length <= 64) ranges.push([from, to, start, end]);
    });
    inverse = size <= 4096 && ranges.length <= 64 && source.length >= 65536
      ? { source, doc: after, ranges } : undefined;
    if (matches && prior && ranges.length === prior.ranges.length) return prior.source;
    return spliceText(source, changes);
  };
}

export function spliceText(text: string, changes: ChangeSet): string {
  let next = '', offset = 0;
  changes.iterChanges((from, to, _a, _b, insert) => {
    next += text.slice(offset, from) + insert.toString();
    offset = to;
  });
  return next + text.slice(offset);
}
