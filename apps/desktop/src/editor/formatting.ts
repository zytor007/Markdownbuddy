export const MARKDOWN_FORMATS = [
  'bold', 'italic', 'inlineCode', 'link', 'heading1', 'heading2', 'heading3',
  'bulletList', 'numberedList', 'quote', 'divider',
] as const;

export type MarkdownFormat = (typeof MARKDOWN_FORMATS)[number];
export type MarkdownEditorCommand = MarkdownFormat | 'undo' | 'redo';
export interface FormattingChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly selectionFrom: number;
  readonly selectionTo: number;
}

type InlineFormat = 'bold' | 'italic' | 'inlineCode';

function escaped(text: string, offset: number) {
  let count = 0;
  while (text[--offset] === '\\') count++;
  return count % 2 === 1;
}

// Only remove one unambiguous pair. Never guess across adjacent spans.
function unwrap(text: string, start: number, end: number, format: InlineFormat) {
  const code = format === 'inlineCode';
  const char = code ? '`' : '*';
  if (escaped(text, start) || text[start - 1] === char || text[end] === char) return null;
  let width = 0;
  while (start + width < end && text[start + width] === char) width++;
  if (!width || end - start <= width * 2) return null;
  const close = end - width;
  if (text[close - 1] === char || text.slice(close, end) !== char.repeat(width)) return null;
  const body = text.slice(start + width, close);
  if (/\n[ \t]*\n/.test(body)) return null;
  if (code) {
    for (const run of body.matchAll(/`+/g)) if (run[0].length === width) return null;
    return /^ [\s\S]* $/.test(body) && /[^ ]/.test(body) ? body.slice(1, -1) : body;
  }
  if (escaped(text, close) || /^\s|\s$/.test(body) || width > 3) return null;
  const remove = format === 'bold' ? 2 : 1;
  if (width < remove || (remove === 1 && width % 2 === 0)) return null;
  for (const run of body.matchAll(/\*+/g)) {
    if (run[0].length === width && !escaped(body, run.index)) return null;
  }
  return text.slice(start + remove, end - remove);
}

function wrapping(text: string, from: number, to: number, format: InlineFormat) {
  const code = format === 'inlineCode';
  const char = code ? '`' : '*';
  const pad = code && text[from - 1] === ' ' && text[to] === ' ' &&
    (text[from] === '`' || text[to - 1] === '`' || (text[from] === ' ' && text[to - 1] === ' ')) ? 1 : 0;
  let start = from - pad, end = to + pad;
  while (start > 0 && text[start - 1] === char && text[end] === char) { start--; end++; }
  const outside = unwrap(text, start, end, format);
  if (outside !== null) return { start, end, value: outside };
  const inside = unwrap(text, from, to, format);
  return inside === null ? null : { start: from, end: to, value: inside };
}

function inlineFormat(text: string, from: number, to: number, format: InlineFormat): FormattingChange {
  const selected = text.slice(from, to);
  const wrap = wrapping(text, from, to, format);
  if (wrap) {
    return { from: wrap.start, to: wrap.end, insert: wrap.value,
      selectionFrom: wrap.start, selectionTo: wrap.start + wrap.value.length };
  }
  let marker = format === 'bold' ? '**' : '*';
  if (format === 'inlineCode') {
    let length = 1;
    for (const match of selected.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
    marker = '`'.repeat(length);
  }
  const pad = format === 'inlineCode' && (/^`|`$/.test(selected) || /^ .+ $/.test(selected)) ? ' ' : '';
  const anchor = from + marker.length + pad.length;
  return {
    from, to, insert: marker + pad + selected + pad + marker,
    selectionFrom: anchor, selectionTo: anchor + selected.length,
  };
}

const PREFIXES = {
  heading1: '# ', heading2: '## ', heading3: '### ',
  bulletList: '- ', numberedList: '1. ', quote: '> ',
};
type LineFormat = keyof typeof PREFIXES;

function lineFormat(text: string, from: number, to: number, format: LineFormat): FormattingChange {
  const start = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  // Exclude the following line when the selection ends at column zero.
  const end = text.indexOf('\n', to > from ? to - 1 : to);
  const finish = end === -1 ? text.length : end;
  const lines = text.slice(start, finish).split('\n');
  const heading = format.startsWith('heading');
  const prefix = PREFIXES[format];
  const current = heading ? /^(#{1,6})(?:[ \t]+|$)/ : format === 'quote' ? /^> ?/ : /^(?:[-+*]|\d+[.)])[ \t]+/;
  const list = format === 'bulletList' || format === 'numberedList';
  const numbers = new Map<number, number>();
  const matches = (input: string) => {
    const line = list ? input.trimStart() : input;
    if (format === 'bulletList') return /^[-+*][ \t]+/.test(line);
    if (format === 'numberedList') return /^\d+[.)][ \t]+/.test(line);
    if (format === 'quote') return current.test(line);
    return line.match(current)?.[1] === prefix.trim();
  };
  const remove = heading ? matches(lines[0] ?? '') : lines.every(matches);
  let caret = from;
  const insert = lines.map((line, index) => {
    if (heading && index > 0) return line;
    if (list && !line.trim() && lines.length > 1) {
      numbers.clear();
      return line;
    }
    const indent = list ? line.match(/^[ \t]*/)?.[0] ?? '' : '';
    const content = line.slice(indent.length);
    const old = content.match(current)?.[0] ?? '';
    const depth = indent.replaceAll('\t', '    ').length;
    for (const key of numbers.keys()) if (key > depth) numbers.delete(key);
    const n = (numbers.get(depth) ?? 0) + 1;
    numbers.set(depth, n);
    const next = remove ? '' : format === 'numberedList' ? String(n) + '. ' : prefix;
    if (index === 0) caret = start + indent.length + next.length + Math.max(0, from - start - indent.length - old.length);
    return indent + next + content.slice(old.length);
  }).join('\n');
  return {
    from: start, to: finish, insert,
    selectionFrom: from === to ? caret : start,
    selectionTo: from === to ? caret : start + insert.length,
  };
}

export function formatSelection(
  text: string,
  selectionFrom: number,
  selectionTo: number,
  format: MarkdownFormat,
): FormattingChange {
  const from = Math.max(0, Math.min(text.length, Math.min(selectionFrom, selectionTo)));
  const to = Math.max(from, Math.min(text.length, Math.max(selectionFrom, selectionTo)));
  if (format === 'bold' || format === 'italic' || format === 'inlineCode') {
    return inlineFormat(text, from, to, format);
  }
  if (format === 'link') {
    const caret = from === to ? from + 3 : to + 3;
    return { from, to, insert: '[' + text.slice(from, to) + ']()', selectionFrom: caret, selectionTo: caret };
  }
  if (format === 'divider') {
    // Keep a selection intact, and place the rule after its paragraph so it
    // cannot turn the previous line into a Setext heading.
    const lineStart = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
    const nextBreak = text.indexOf('\n', to > from ? to - 1 : to);
    const lineEnd = nextBreak < 0 ? text.length : nextBreak;
    const start = Math.max(lineStart, lineEnd);
    const left = text.slice(0, start);
    const right = text.slice(start);
    const before = left.endsWith('\n\n') ? '' : left.endsWith('\n') ? '\n' : '\n\n';
    const after = right.startsWith('\n') ? '' : '\n';
    const insert = before + '---' + after;
    const caret = start + before.length + 3 + after.length;
    return { from: start, to: start, insert, selectionFrom: caret, selectionTo: caret };
  }

  return lineFormat(text, from, to, format);
}

export function activeFormats(text: string, from: number, to: number): MarkdownFormat[] {
  const result: MarkdownFormat[] = [];
  for (const kind of ['bold', 'italic', 'inlineCode'] as const) {
    if (wrapping(text, from, to, kind)) result.push(kind);
  }
  const line = text.slice(from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1);
  if (/^#{1,3}\s/.test(line)) result.push(('heading' + line.indexOf(' ')) as MarkdownFormat);
  if (/^>/.test(line)) result.push('quote');
  if (/^[-+*]\s/.test(line)) result.push('bulletList');
  if (/^\d+[.)]\s/.test(line)) result.push('numberedList');
  if (text[from - 1] === '[' && text.slice(to, to + 2) === '](') result.push('link');
  return result;
}
