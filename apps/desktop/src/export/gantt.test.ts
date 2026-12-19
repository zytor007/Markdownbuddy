import assert from 'node:assert/strict';
import test from 'node:test';
import { ganttSource } from './gantt.ts';

test('reserve a taller row for every explicit line, independent of viewport', () => {
  const source = 'gantt\nsection Spring\n清晨<br/>Dawn :a, 2026-01-02, 3d';
  const output = ganttSource(source);
  assert.match(output, /"useWidth":640/);
  assert.match(output, /"barHeight":44/);
  assert.match(output, /axisFormat %m-%d/);
  assert.ok(output.endsWith(source.slice(5)));
});
test('explicit scale, date format and authored diagram settings survive export', () => {
  const source = '---\nconfig:\n  gantt:\n    barHeight: 42\n---\ngantt\n axisFormat %H:%M\n Task :a, 2026-01-02, 3d';
  assert.equal(ganttSource(source), source);
});
