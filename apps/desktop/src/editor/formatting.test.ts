import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKDOWN_FORMATS, formatSelection } from './formatting.ts';

test('exposes every formatting action through the editor palette', () => {
  assert.deepEqual(MARKDOWN_FORMATS, [
    'bold', 'italic', 'inlineCode', 'link', 'heading1', 'heading2', 'heading3',
    'bulletList', 'numberedList', 'quote', 'divider',
  ]);
});

test('wraps a selection and leaves the new text selected', () => {
  const text = 'A clear sentence';
  const change = formatSelection(text, 2, 6, 'bold');
  assert.deepEqual(change, {
    from: 2, to: 6, insert: '**clea**', selectionFrom: 4, selectionTo: 8,
  });
  assert.equal(text.slice(0, change.from) + change.insert + text.slice(change.to), 'A **clea**r sentence');
});

test('inserts a localized-free Markdown link scaffold with the caret in its destination', () => {
  const change = formatSelection('start', 5, 5, 'link');
  assert.equal(change.insert, '[]()');
  assert.deepEqual([change.selectionFrom, change.selectionTo], [8, 8]);
});

test('toggles bold, italic, code and headings off without nesting markers', () => {
  const cases = [
    ['**word**', 2, 6, 'bold', 'word'],
    ['*word*', 1, 5, 'italic', 'word'],
    ['`word`', 1, 5, 'inlineCode', 'word'],
    ['**word**', 0, 8, 'bold', 'word'],
    ['***word***', 0, 10, 'italic', '**word**'],
  ] as const;
  for (const [text, from, to, format, expected] of cases) {
    const change = formatSelection(text, from, to, format);
    assert.equal(text.slice(0, change.from) + change.insert + text.slice(change.to), expected);
  }
  assert.equal(formatSelection('# Title', 3, 7, 'heading1').insert, 'Title');
  assert.equal(formatSelection('## Title', 3, 8, 'heading1').insert, '# Title');
});

test('replaces heading depth and switches existing list types', () => {
  assert.equal(formatSelection('## Title', 3, 8, 'heading1').insert, '# Title');
  assert.equal(formatSelection('- alpha', 0, 7, 'numberedList').insert, '1. alpha');
  assert.equal(formatSelection('1. alpha', 0, 8, 'bulletList').insert, '- alpha');
});

test('inserts rules after the selected paragraph and retains every word', () => {
  const text = 'A paragraph\nnext';
  const change = formatSelection(text, 0, 11, 'divider');
  assert.equal(text.slice(0, change.from) + change.insert + text.slice(change.to), 'A paragraph\n\n---\nnext');
  assert.equal(formatSelection('A paragraph', 2, 7, 'divider').insert, '\n\n---\n');
});

test('uses a stable line start and leaves an empty-line caret editable', () => {
  assert.deepEqual(
    [formatSelection('', 0, 0, 'bulletList').insert, formatSelection('alpha\nbeta', 6, 6, 'bulletList').insert],
    ['- ', '- beta'],
  );
  const change = formatSelection('hello', 2, 2, 'heading2');
  assert.deepEqual([change.selectionFrom, change.selectionTo], [5, 5]);
});

test('formats every selected list line and numbers rows in order', () => {
  assert.equal(
    formatSelection('alpha\nbeta', 0, 10, 'numberedList').insert,
    '1. alpha\n2. beta',
  );
});

test('keeps the next line out when a selection ends at its start', () => {
  assert.equal(formatSelection('alpha\nbeta', 0, 5, 'bulletList').insert, '- alpha');
  assert.equal(formatSelection('alpha\nbeta', 0, 6, 'bulletList').insert, '- alpha');
  assert.equal(formatSelection('alpha\nbeta', 0, 7, 'bulletList').insert, '- alpha\n- beta');
});

test('does not create a spurious list item for a final newline', () => {
  assert.equal(formatSelection('alpha\n', 0, 6, 'bulletList').insert, '- alpha');
  assert.equal(formatSelection('alpha\n', 0, 6, 'numberedList').insert, '1. alpha');
});

test('toggles an existing bullet list without deleting its copy', () => {
  assert.equal(
    formatSelection('- alpha\n- beta', 0, 14, 'bulletList').insert,
    'alpha\nbeta',
  );
});

test('applies Markdown headings to the first line while preserving the rest', () => {
  assert.equal(formatSelection('## Existing title\nbody', 4, 17, 'heading1').insert, '# Existing title');
});

test('supports a heading on an empty line and quotes multiple lines', () => {
  assert.equal(formatSelection('', 0, 0, 'heading2').insert, '## ');
  assert.equal(formatSelection('one\ntwo', 0, 7, 'quote').insert, '> one\n> two');
});



test('clamps selections beyond the document and handles reversed selections', () => {
  assert.equal(formatSelection('yes', 99, 2, 'italic').insert, '*s*');
});

test('mixed, escaped and adjacent delimiters remain literal content', () => {
  for (const text of ['*cost + tax`', '`不成对``', '`甲`，`乙`', '\\`标记`', '中文；`']) {
    const c = formatSelection(text, 0, text.length, 'inlineCode');
    assert.equal(c.insert.slice(c.selectionFrom, c.selectionTo), text);
    assert.equal(formatSelection(c.insert, c.selectionFrom, c.selectionTo, 'inlineCode').insert, text);
  }
  assert.equal(formatSelection('``a`b``', 0, 7, 'inlineCode').insert, 'a`b');
  assert.equal(formatSelection('`` `字` ``', 0, 9, 'inlineCode').insert, '`字`');
  for (const text of ['*甲\\*', '**甲*', '*甲* 和 *乙*', '*甲\n\n乙*']) {
    assert.equal(formatSelection(text, 0, text.length, 'italic').insert, '*' + text + '*');
  }
});

test('nested emphasis, links, Chinese punctuation, multi-line selections and escapes', () => {
  assert.equal(formatSelection('***字***', 0, 7, 'bold').insert, '*字*');
  assert.equal(formatSelection('**甲 *乙* 丙**', 0, 11, 'bold').insert, '甲 *乙* 丙');
  assert.equal(formatSelection('甲，乙。', 0, 4, 'link').insert, '[甲，乙。]()');
  assert.equal(formatSelection('> 原文\n> **乙**', 0, 12, 'quote').insert, '原文\n**乙**');
  assert.equal(formatSelection('\\# 字\n第二行', 0, 9, 'heading2').insert, '## \\# 字\n第二行');
  assert.equal(formatSelection('甲\n乙\n丙', 0, 4, 'numberedList').insert, '1. 甲\n2. 乙');
});

test('active toolbar states follow nested selections and line prefixes', async () => {
  const { activeFormats } = await import('./formatting.ts');
  assert.deepEqual(activeFormats('## ***标题***', 6, 8), ['bold', 'italic', 'heading2']);
  assert.deepEqual(activeFormats('> `原文`', 2, 6), ['inlineCode', 'quote']);
});
