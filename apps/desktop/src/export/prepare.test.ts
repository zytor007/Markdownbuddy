import assert from 'node:assert/strict';
import { test } from 'node:test';

import { htmlSourceDegradations, localImageReferences, exportNodes, typstSource } from './prepare.ts';

test('export preparation retains formulas, tables, code and chart source in one render tree', () => {
  const nodes = exportNodes([
    '# 中文标题',
    '',
    '公式 $x^2$',
    '',
    '| 名称 | 值 |',
    '| --- | ---: |',
    '| Alpha | 42 |',
    '',
    '```mermaid',
    'graph TD; A-->B',
    '```',
    '',
    '```echarts',
    '{"xAxis":{"type":"category"}}',
    '```',
    '',
    '![本地图](assets/diagram.png "图 1")',
    '',
    '```js',
    'console.log("ok")',
    '```',
  ].join('\n'));

  assert.ok(nodes.length >= 6);
  assert.deepEqual(localImageReferences(nodes), ['assets/diagram.png']);
  const degradations = htmlSourceDegradations(nodes);
  assert.equal(degradations.length, 2);
  assert.deepEqual(degradations.map((item) => item.kind), ['graph', 'graph']);
  assert.match(degradations[0]?.detail ?? '', /mermaid/);
  assert.match(degradations[1]?.detail ?? '', /echarts/);
});

test('Typst preparation resolves only explicitly available local images and records missing ones', () => {
  const nodes = exportNodes('![图](assets/diagram.png)\n\n![外部](https://example.com/x.png)');
  const prepared = typstSource(nodes, { layout: 'technical', tier: 'good', title: '中文' }, new Map([
    ['assets/diagram.png', '/workspace/docs/assets/diagram.png'],
  ]));

  assert.ok(prepared.source.includes('image("/workspace/docs/assets/diagram.png")'));
  assert.match(prepared.source, /图片无法读取/);
  assert.equal(prepared.degraded.filter((item) => item.kind === 'image').length, 1);
});

test('malformed Markdown remains exportable as a readable source tree', () => {
  assert.doesNotThrow(() => exportNodes('# 未闭合\n\n```js\nconst value = "中文"'));
});

test('preflight distinguishes diagrams, image paths and math from ordinary Markdown', async () => {
  const { exportInventory } = await import('./prepare.ts');
  assert.deepEqual(exportInventory(exportNodes('文字')), { graphs: [], images: [], formulas: 0 });
  const result = exportInventory(exportNodes('![缺图](missing.png)\n\n$x$\n\n```mermaid\ngraph LR;A-->B\n```'));
  assert.deepEqual(result, { graphs: ['mermaid'], images: ['missing.png'], formulas: 1 });
});

test('Typst embeds graphs by node identity, retains escaped source and leaves ordinary code alone', () => {
  const nodes = exportNodes('```mermaid\nflowchart LR\n A["湖畔"] --> B\n```\n\n```js\n42\n```');
  const first = nodes[0]!;
  const pictures = new Map([[first, '<svg xmlns="http://www.w3.org/2000/svg"><text>湖畔</text></svg>']]);
  const { source } = typstSource(nodes, { layout: 'paper', tier: 'good', title: 'note', pictures }, new Map());
  assert.ok(source.includes('image(bytes("<svg'));
  assert.ok(source.includes('A[\\"湖畔\\"] --> B'));
  assert.ok(source.includes('#raw("42"'));
  assert.ok(!source.includes('#raw("flowchart'));
});

test('missing graph bytes preserve the fenced code, with no remote or temporary dependency', () => {
  const nodes = exportNodes('> ```echarts\n> invalid\n> ```');
  const { source } = typstSource(nodes, { layout: 'technical', tier: 'good', title: '', pictures: new Map() }, new Map());
  assert.ok(source.includes('#raw("invalid"'));
  assert.ok(!source.includes('image(bytes('));
});
