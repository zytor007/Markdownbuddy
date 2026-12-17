import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EditorSelection, EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { editorBaseExtensions } from './editorExtensions.ts';
import { runEditorCommand } from './actions.ts';

function editor(doc: string, pairs: [number, number][]) {
  let state = EditorState.create({ doc, extensions: editorBaseExtensions(),
    selection: EditorSelection.create(pairs.map(([a,b]) => EditorSelection.range(a,b)), pairs.length - 1) });
  return { get state() { return state; }, focus() {}, dispatch(spec: import('@codemirror/state').TransactionSpec) {
    state = 'state' in spec ? (spec as import('@codemirror/state').Transaction).state : state.update(spec).state;
  } } as unknown as EditorView;
}
test('backward and forward ranges format in one undo group with the main range preserved', () => {
  const view = editor('甲，乙\nEnglish', [[1,0],[4,11]]);
  assert.equal(view.state.selection.ranges.length, 2);
  assert.ok(runEditorCommand(view,'bold'));
  assert.equal(view.state.doc.toString(), '**甲**，乙\n**English**');
  assert.equal(view.state.selection.mainIndex, 1);
  assert.equal(view.state.selection.ranges[0]?.head, 2);
  runEditorCommand(view,'undo');
  assert.equal(view.state.doc.toString(), '甲，乙\nEnglish');
  runEditorCommand(view,'redo');
  assert.equal(view.state.doc.toString(), '**甲**，乙\n**English**');
});
test('overlapping line changes and IME composition leave every selection untouched', () => {
  const view = editor('alpha beta', [[0,1],[6,7]]);
  assert.equal(runEditorCommand(view,'heading1'), false);
  Object.assign(view,{composing:true});
  assert.equal(runEditorCommand(view,'bold'), false);
  assert.equal(view.state.doc.toString(),'alpha beta');
});
test('nested lists retain indentation and task marks, number each depth independently', () => {
  const doc = '- [x] one\n  - 甲\n  - 乙\n- [ ] two';
  const view = editor(doc, [[0,doc.length]]);
  runEditorCommand(view,'numberedList');
  assert.equal(view.state.doc.toString(),'1. [x] one\n  1. 甲\n  2. 乙\n2. [ ] two');
});
test('bulk list transforms refuse YAML, code and display math boundaries', () => {
  for (const doc of ['---\nkey: 1\n---\nbody','段落\n~~~js\nlet y\n~~~','$$\nx=1\n$$']) {
    const view = editor(doc,[[0,doc.length]]);
    assert.equal(runEditorCommand(view,'bulletList'),false);
    assert.equal(view.state.doc.toString(),doc);
  }
});

test('formatting never changes a read-only view', () => {
  const state = EditorState.create({doc:'read only', extensions: [EditorState.readOnly.of(true)]});
  const view = {state, dispatch: () => assert.fail('read-only edit')} as unknown as EditorView;
  for (const command of ['bold', 'undo', 'redo'] as const) assert.equal(runEditorCommand(view, command), false);
});
