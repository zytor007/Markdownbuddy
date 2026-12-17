import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeTable, type TableCommand } from './tableCommands.ts';

const input = 'Title\n\n| A | B | C |\n| --- | ---: | --- |\n| a\\|b | 41 | *ok* |\n| c | 42 | -- |\n\nTail';
function edit(source: string, command: TableCommand) {
  const change = changeTable(source, source.indexOf('41'), command);
  assert.ok(change);
  return source.slice(0, change.from) + change.insert + source.slice(change.to);
}
test('table commands preserve escapes, alignment, suffix and unchanged bytes', () => {
  assert.match(edit(input, 'rowAfter'), /\*ok\* \|\n\|   \|   \|   \|\n\| c/);
  assert.match(edit(input, 'columnAfter'), /\| ---: \| --- \| --- \|/);
  assert.equal(edit(input, 'removeRow'), input.replace('| a\\|b | 41 | *ok* |\n',''));
  assert.equal(edit(input, 'removeColumn'), 'Title\n\n| A | C |\n| --- | --- |\n| a\\|b | *ok* |\n| c | -- |\n\nTail');
  const chart = edit(input, 'tableChart');
  assert.ok(chart.startsWith(input.split('\n\nTail')[0]!));
  assert.ok(chart.includes('echarts') && chart.includes('41') && chart.endsWith('\n\nTail'));
});
test('do not alter a fenced example, ragged table or last data row', () => {
  for (const source of ['~~~\n'+input+'\n~~~',input.replace('| 42 | -- |','| 42 |'),input.replace('| c | 42 | -- |\n','')]) {
    assert.equal(changeTable(source, source.indexOf('41'), 'removeRow'), null);
  }
});
