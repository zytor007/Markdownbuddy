import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, Text } from '@codemirror/state';
import { createSplicer, editorSource, rememberSource } from './textMirror.ts';
import type { EditorView } from '@codemirror/view';

test('multi-range inverse and same-length replacements cannot reuse unrelated source', () => {
  const splice = createSplicer();
  let before = Text.of(['水湖'.repeat(40000)]);
  let text = before.toString();
  for (const ranges of [
    [{ from: 0, insert: '**' }, { from: 2, insert: '**' }],
    [{ from: 0, to: 2 }, { from: 4, to: 6 }],
    [{ from: 3, to: 5, insert: '🌙' }],
    [{ from: 3, to: 5, insert: '风声' }],
    [{ from: 3, to: 5, insert: '🌙' }],
  ]) {
    const change = ChangeSet.of(ranges, before.length);
    const after = change.apply(before);
    text = splice(before, after, text, change);
    assert.equal(text, after.toString());
    before = after;
  }
});
test('view source follows document identity through same-length external changes', () => {
  const state = { doc: Text.of(['水']) };
  const view = { state } as unknown as EditorView;
  rememberSource(view, '水');
  state.doc = Text.of(['湖']);
  assert.equal(editorSource(view), '湖');
});
