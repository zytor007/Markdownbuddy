import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { renderDocument } from '@markdownbuddy/md-render';

import { notebookTable, observationData, sampleExcerpt } from './sampleNotes.ts';

for (const language of ['zh-CN', 'en-US']) {
  test(`示例节选保留 ${language} 的原始 Markdown 数据`, () => {
    const source = readFileSync(new URL(`../../samples/field-notes.${language}.md`, import.meta.url), 'utf8');
    const excerpt = sampleExcerpt(source);
    const data = observationData(renderDocument(excerpt));
    assert.ok(data);
    assert.deepEqual(data.counts, [4, 7, 3]);
    assert.ok(!excerpt.toLowerCase().includes('echarts'));
    assert.ok(excerpt.includes(language === 'zh-CN' ? '柳树林' : 'Willows'));

    const changed = excerpt.replace(
      /(^\| 07:10 \|[^\n]*\| )7( \|)/m,
      (_match, before: string, after: string) => `${before}11${after}`,
    );
    assert.notEqual(changed, excerpt);
    assert.deepEqual(observationData(renderDocument(changed))?.counts, [4, 11, 3]);
  });
}

test('表格正在输入无效数字时回退到普通 Markdown 渲染', () => {
  const source = readFileSync(new URL('../../samples/field-notes.zh-CN.md', import.meta.url), 'utf8');
  const excerpt = sampleExcerpt(source);
  const nonNumeric = excerpt.replace('| 07:10 | 柳树林 | 7 |', '| 07:10 | 柳树林 | maybe |');
  const negative = excerpt.replace('| 07:10 | 柳树林 | 7 |', '| 07:10 | 柳树林 | -1 |');

  assert.equal(observationData(renderDocument(nonNumeric)), null);
  assert.equal(observationData(renderDocument(negative)), null);
  assert.ok(renderDocument(nonNumeric).nodes.length > 0, '无效的图表数据仍保留普通文稿');
});

test('notebook columns accept signed values and distinguish missing values from zero', () => {
  const table = '| Name | Gain |\n|---|---|\n| A\\|B | -2 |\n| C | 0 |\n| D | |\n| E | 6 |';
  const model = notebookTable(renderDocument(table), table);
  assert.ok(model);
  assert.equal(model.table.body[0]?.cells[0]?.text, 'A|B');
  assert.equal(model.metric, 1);
  assert.deepEqual(model.counts, [-2, 0, null, 6]);
  assert.deepEqual(model.bar(1), {width: '25%', marginInlineStart: '0%'});
  assert.deepEqual(model.bar(4), {width: '75%', marginInlineStart: '25%'});
  assert.equal(model.origin, 25);
  const short = table.replace('| C | 0 |', '| C |');
  assert.equal(notebookTable(renderDocument(short), short), null);
  const prose = 'item | place\n---|---\nwater | lake';
  assert.equal(notebookTable(renderDocument(prose), prose)?.metric, -1);
});
