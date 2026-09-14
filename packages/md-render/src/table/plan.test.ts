/**
 * `tablePlan()` 的测试 —— 从**真表格**一路走到界面需要的全部东西。
 *
 * 这个文件里最要紧的一条是 **`availableCh` 变化时列宽必须逐项不变**。
 * 它守的是"禁止每次渲染抖动"这条验收：抖动的两个根因里，"宽度依赖可用宽度"
 * 是最常见也最隐蔽的一个（写成"总宽超了就按比例压缩各列"就中招了）——
 * 后果是拖窗口时整张表的列宽跟着变，宽表还会被挤成竖排。
 *
 * 之所以要经过那层接缝来测，是因为**光看签名不够**：
 * `columnWidths()` 里确实没有可用宽度参数，但只要有人把它从 `tablePlan()`
 * 那层传下去（或者在此处做一次"适配"），签名就挡不住。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { readTable, readTableNode, type TableModel } from './model.ts';
import { tablePlan } from './plan.ts';
import { columnWidths, MAX_COLUMN_CH, MIN_COLUMN_CH } from './width.ts';

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function tableFrom(markdown: string): TableModel {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);
  const model = readTable(block);
  assert.ok(model !== null, '前置：这段 Markdown 应该渲染出一张表');
  return model;
}

/** 一张有点体量的表：两列，其中一列偏宽。 */
const SAMPLE = ['| 名称 | 说明 |', '| :--- | --- |', '| 苹果 | 一种水果 |', '| 香蕉 | 一种热带水果 |'].join(
  '\n',
);

const widthsOf = (plan: { widths: readonly { ch: number }[] }) => plan.widths.map((width) => width.ch);

// ---------------------------------------------------------------------------
// 红线：可用宽度不许影响列宽
// ---------------------------------------------------------------------------

test('改 availableCh，列宽逐项不变（禁止抖动）', () => {
  const model = tableFrom(SAMPLE);

  const narrow = tablePlan(model, { availableCh: 5 });
  const wide = tablePlan(model, { availableCh: 500 });

  assert.deepEqual(widthsOf(narrow), widthsOf(wide), '列宽不许随容器宽度变');
  assert.deepEqual(narrow.widths, wide.widths, '连 natural 字段也要一样');

  // 而且列宽必须真的算过 —— 否则"两边都是空数组"也能通过。
  assert.equal(narrow.widths.length, 2);
  assert.ok(widthsOf(narrow).every((ch) => ch > 0));
});

test('无穷多种 availableCh 都给出同一组列宽', () => {
  const model = tableFrom(SAMPLE);
  const baseline = widthsOf(tablePlan(model, { availableCh: 100 }));

  for (const availableCh of [0, 1, 12.5, 40, 1000, 1e9, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(
      widthsOf(tablePlan(model, { availableCh })),
      baseline,
      `availableCh=${String(availableCh)} 改了列宽`,
    );
  }
});

test('列宽与单独的 columnWidths() 一致（接缝没做二次加工）', () => {
  const model = tableFrom(SAMPLE);
  const plan = tablePlan(model, { availableCh: 40 });

  assert.deepEqual(plan.widths, columnWidths(model));
});

// ---------------------------------------------------------------------------
// scrolls：这件事**应该**随可用宽度变
// ---------------------------------------------------------------------------

test('总宽超过可用宽度 → 横向滚动', () => {
  const model = tableFrom(SAMPLE);
  const plan = tablePlan(model, { availableCh: 1 });

  assert.ok(plan.totalCh > 1);
  assert.equal(plan.scrolls, true);
});

test('可用宽度够 → 不滚动；刚好等于也不滚动', () => {
  const model = tableFrom(SAMPLE);
  const exact = tablePlan(model, { availableCh: tablePlan(model, { availableCh: 0 }).totalCh });

  assert.equal(exact.scrolls, false, '刚好放得下不算溢出（用 > 而不是 >=）');
  assert.equal(tablePlan(model, { availableCh: 1000 }).scrolls, false);
});

test('可用宽度不是有限数时按"要滚动"处理', () => {
  // 宁可让用户横向滚，也不要因为一个 NaN 静默走进"不需要滚动"的分支 ——
  // 那样右边几列会被裁掉，而屏幕上没有任何提示。
  const model = tableFrom(SAMPLE);

  assert.equal(tablePlan(model, { availableCh: Number.NaN }).scrolls, true);
  assert.equal(tablePlan(model, { availableCh: Number.POSITIVE_INFINITY }).scrolls, false, '无限宽放得下');
});

// ---------------------------------------------------------------------------
// 排序经过接缝
// ---------------------------------------------------------------------------

test('排序状态透传，且 model 已经是排好序的', () => {
  const model = tableFrom(['| 名称 | 数量 |', '| --- | --- |', '| 苹果 | 10 |', '| 香蕉 | 9 |'].join('\n'));

  const unsorted = tablePlan(model, { availableCh: 40 });
  assert.equal(unsorted.sort, null);
  assert.equal(unsorted.model, model, '没排序就不重建模型');
  assert.deepEqual(
    unsorted.model.body.map((row) => row.cells[0]?.text),
    ['苹果', '香蕉'],
  );

  const sorted = tablePlan(model, { availableCh: 40, sort: { column: 1, direction: 'asc' } });
  assert.deepEqual(sorted.sort, { column: 1, direction: 'asc' });
  assert.deepEqual(
    sorted.model.body.map((row) => row.cells[0]?.text),
    ['香蕉', '苹果'],
    '9 在 10 前面',
  );
});

test('排序不改输入模型，也不改列宽（列宽与行序无关）', () => {
  const model = tableFrom(SAMPLE);
  const before = JSON.stringify(model);

  const sorted = tablePlan(model, { availableCh: 40, sort: { column: 0, direction: 'desc' } });

  assert.equal(JSON.stringify(model), before, '输入模型必须逐字节不变');
  assert.deepEqual(widthsOf(sorted), widthsOf(tablePlan(model, { availableCh: 40 })));
});

// ---------------------------------------------------------------------------
// 列类型 / 对齐 / 上下界也经过接缝
// ---------------------------------------------------------------------------

test('kinds / alignments 都在 plan 上，且长度等于列数', () => {
  const model = tableFrom(['| 名称 | 数量 |', '| --- | --- |', '| 苹果 | 10 |'].join('\n'));
  const plan = tablePlan(model, { availableCh: 40 });

  assert.deepEqual(plan.kinds, ['text', 'number']);
  assert.deepEqual(plan.alignments, ['left', 'right']);
  assert.equal(plan.alignments.length, plan.widths.length);
});

test('minCh / maxCh 透传到列宽', () => {
  const model = tableFrom(SAMPLE);

  const plan = tablePlan(model, { availableCh: 40, minCh: 20, maxCh: 21 });
  for (const width of plan.widths) {
    assert.ok(width.ch >= 20 && width.ch <= 21, `宽度 ${width.ch} 越过了 [20,21]`);
  }
});

test('默认上下界就是那两条常量', () => {
  const narrow = readTableNode(
    element('table', {}, [
      element('thead', {}, [element('tr', {}, [element('th', {}, [text('a')])])]),
      element('tbody', {}, [element('tr', {}, [element('td', {}, [text('1')])])]),
    ]),
  );
  assert.ok(narrow !== null);

  const plan = tablePlan(narrow, { availableCh: 40 });
  assert.equal(plan.widths[0]?.ch, MIN_COLUMN_CH, '自然宽度 0.5 被抬到默认下界');

  const wide = tableFrom(['| a |', '| --- |', '| 一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十 |'].join('\n'));
  const widePlan = tablePlan(wide, { availableCh: 40 });
  assert.equal(widePlan.widths[0]?.ch, MAX_COLUMN_CH, '自然宽度 30 被压到默认上界');
});

test('空表的 plan 是自洽的', () => {
  const empty = readTableNode(element('table', {}, []));
  assert.ok(empty !== null);

  const plan = tablePlan(empty, { availableCh: 40 });
  assert.deepEqual(plan.widths, []);
  assert.equal(plan.totalCh, 0);
  assert.equal(plan.scrolls, false, '零宽放得下');
  assert.deepEqual(plan.kinds, []);
  assert.deepEqual(plan.alignments, []);
  assert.equal(plan.model, empty);
});

test('plan 是纯可序列化的（没有函数 / 循环引用）', () => {
  const plan = tablePlan(tableFrom(SAMPLE), { availableCh: 40 });
  const roundTripped = JSON.parse(JSON.stringify(plan));

  assert.equal(roundTripped.widths.length, 2);
  assert.equal(roundTripped.totalCh, plan.totalCh);
});
