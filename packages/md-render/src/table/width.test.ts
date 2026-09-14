/**
 * 列宽的测试。
 *
 * 这个文件的重点是**"稳定"**，不是"算得准"。算得准（自然宽度、CJK 计两倍）是
 * 一两行代码的事；会出事的是"同一张表在两次渲染里给出不同的宽度"，而它不报错、
 * 只在用户滚动时表现为整张表在抖。
 *
 * 抖动的两个根因各有一条用例：
 *
 * * **依赖行序** —— 把表体逆序，宽度必须逐项不变（`宽度与行序无关`）
 * * **依赖可用宽度** —— 改 `availableCh`，宽度必须逐项不变（在 `plan.test.ts` 里，
 *   因为它要经过那层接缝才能证明"没有别的路径把可用宽度喂进来"）
 *
 * 还有一条容易写错的：**表头要算进列宽**（它是要显示的文字），
 * 而 `columns.ts` 里表头恰恰**不能**算进列类型判定（它是标签）。同一样东西两处相反，
 * 所以两边各有断言，防的是"顺手复制了另一个模块的写法"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitBlocks } from '../block.ts';
import { element, text } from '../node.ts';
import { renderDocument } from '../render.ts';
import { readTable, readTableNode, type TableModel } from './model.ts';
import {
  columnWidths,
  MAX_COLUMN_CH,
  MIN_COLUMN_CH,
  naturalColumnWidths,
  totalWidth,
} from './width.ts';

// ---------------------------------------------------------------------------
// 造表的小工具
// ---------------------------------------------------------------------------

function cells(values: readonly string[], tag: 'th' | 'td') {
  return values.map((value) => element(tag, {}, [text(value)]));
}

/** 手造一张表（表头 + 表体），用于精确控制文字宽度。 */
function table(header: readonly string[], body: readonly (readonly string[])[]): TableModel {
  const node = element('table', {}, [
    element('thead', {}, [element('tr', {}, cells(header, 'th'))]),
    element('tbody', {}, body.map((row) => element('tr', {}, cells(row, 'td')))),
  ]);
  const model = readTableNode(node);
  assert.ok(model !== null, '前置：手造的表应该能读出模型');
  return model;
}

/** 从真实 Markdown 读出模型。 */
function tableFrom(markdown: string): TableModel {
  const [block] = splitBlocks(renderDocument(markdown).nodes);
  assert.ok(block !== undefined);
  const model = readTable(block);
  assert.ok(model !== null, '前置：这段 Markdown 应该渲染出一张表');
  return model;
}

// ---------------------------------------------------------------------------
// 自然宽度
// ---------------------------------------------------------------------------

test('自然宽度 = 整列最宽的那一格，表头也算', () => {
  // 表头 `名称`（2）比表体都窄 → 自然宽度来自表体。
  const narrowHeader = table(['名称', '数量'], [['一二三四五', '1']]);
  assert.deepEqual(naturalColumnWidths(narrowHeader), [5, 2]);

  // 反过来：表头**最长**。若把表头漏掉，这里会得 0.5 而不是 9 —— 表头会被截断。
  const wideHeader = table(['这是一个很长的表头', 'b'], [['1', '2']]);
  assert.deepEqual(naturalColumnWidths(wideHeader), [9, 0.5]);
});

test('全宽字算 1、ASCII 算 0.5（与 visualWidth 同口径）', () => {
  const model = table(['a'], [['中文'], ['abcd'], ['ab']]);
  // '中文' = 2，'abcd' = 2，'ab' = 1 → 最宽 2
  assert.deepEqual(naturalColumnWidths(model), [2]);
});

test('空单元格不加宽；整列全空时自然宽度是 0', () => {
  const model = table([''], [[''], ['']]);
  assert.deepEqual(naturalColumnWidths(model), [0]);
});

// ---------------------------------------------------------------------------
// 夹取
// ---------------------------------------------------------------------------

test('自然宽度低于下界 → 抬到下界；高于上界 → 压到上界', () => {
  const short = table(['a'], [['1']]);

  const [raised] = columnWidths(short);
  assert.ok(raised !== undefined);
  assert.equal(raised.natural, 0.5, '自然宽度是 0.5');
  assert.equal(raised.ch, MIN_COLUMN_CH, '被抬到下界');

  // 上界这一侧要**显式给 min**：只给 `max: 4` 的话，默认下界 3 会把上界提到 3，
  // 那就测不到"压到上界"了（见下一条用例）。
  const long = table(['a'], [['一二三四五六七八九十']]);
  const [capped] = columnWidths(long, { min: 1, max: 4 });
  assert.ok(capped !== undefined);
  assert.equal(capped.natural, 10, 'natural 保留真实值');
  assert.equal(capped.ch, 4, '被压到上界');
});

test('只给 max 时，默认下界会把上界提到下界（不是"压到 max"）', () => {
  // 这是 `min > max` 那条规则的直接后果，容易被误以为是 bug。
  // 单独钉住它，免得下次有人"修"成 `Math.min(max, natural)` 而没人发现。
  const [width] = columnWidths(table(['a'], [['1']]), { max: 1 });
  assert.ok(width !== undefined);
  assert.equal(width.ch, MIN_COLUMN_CH, 'max=1 被下界 3 提上去了');
});

test('被夹过的列能从 natural !== ch 看出来', () => {
  const clamped = table(['a'], [['一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十']]);
  const [width] = columnWidths(clamped);
  assert.ok(width !== undefined);
  assert.equal(width.natural, 30);
  assert.ok(width.ch < width.natural, '这一列应该被压过');
  assert.equal(width.ch, MAX_COLUMN_CH);
});

test('未被夹过的列 natural === ch', () => {
  const model = table(['四个汉字'], [['三个字']]);
  const [width] = columnWidths(model);
  assert.ok(width !== undefined);
  assert.equal(width.natural, 4, '`四个汉字` = 4，比表体宽');
  assert.equal(width.ch, 4);
});

test('min > max 时以 min 为准，而且结果确定（不是"看先夹哪边"）', () => {
  const model = table(['a'], [['非常非常非常非常长的一列内容']]);

  const first = columnWidths(model, { min: 10, max: 4 });
  const second = columnWidths(model, { min: 10, max: 4 });

  assert.deepEqual(first, second, '同一份输入必须给出同一份输出');
  assert.equal(first[0]?.ch, 10, 'max 被提到 min，所以结果就是 min');
});

test('非有限的 min/max 回落到默认值，不产生 NaN 宽度', () => {
  const model = table(['a'], [['1']]);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const variants = [
      columnWidths(model, { min: bad }),
      columnWidths(model, { max: bad }),
      columnWidths(model, { min: bad, max: bad }),
    ];
    for (const widths of variants) {
      for (const width of widths) {
        assert.ok(Number.isFinite(width.ch), `min/max 传 ${bad} 也不能产生非有限宽度`);
      }
    }
  }

  // 具体口径：只传一个坏值时，**另一侧保持默认**。
  assert.equal(columnWidths(model, { min: Number.NaN })[0]?.ch, MIN_COLUMN_CH);
  assert.equal(columnWidths(model, { min: Number.NEGATIVE_INFINITY })[0]?.ch, MIN_COLUMN_CH);
  assert.equal(columnWidths(model, { max: Number.NaN })[0]?.ch, MIN_COLUMN_CH, '上界回落 24，仍被默认下界抬起');
});

test('非有限的上界回落到默认上界 —— 不是"不夹"，也不是 0', () => {
  // 这一条是"声明 vs 实现"的对照：文件头说非有限值一律挡在入口（回落默认），
  // 而不是"无限就不夹"。两种写法在自然宽度小于默认上界时**结果相同**，
  // 所以必须找一列比默认上界还宽的才分得开。
  const long = table(['a'], [['一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十']]);

  assert.equal(naturalColumnWidths(long)[0], 30, '前置：这一列自然宽度是 30，超过默认上界 24');
  assert.equal(
    columnWidths(long, { max: Number.POSITIVE_INFINITY })[0]?.ch,
    MAX_COLUMN_CH,
    '非有限上界 → 回落默认上界 24',
  );
  assert.equal(columnWidths(long, { max: 100 })[0]?.ch, 30, '正向对照：真的放宽上界就不夹');
});

test('负的下界抬到 0', () => {
  const empty = table([''], [['']]);

  assert.equal(columnWidths(empty, { min: -5 })[0]?.ch, 0);

  // 只抬下界是不够的：`min` 与 `max` **同时**为负时，`Math.max(min, max)` 会把
  // 上界保成 `-5`，于是 `Math.min(max, ...)` 给出**负宽度** ——
  // CSS 里 `width: -5ch` 是非法声明会被整条丢弃，列宽静默回归默认。
  assert.equal(columnWidths(empty, { min: -5, max: -5 })[0]?.ch, 0);
});

// ---------------------------------------------------------------------------
// 稳定：与行序无关
// ---------------------------------------------------------------------------

test('列宽与行序无关（把表体逆序，宽度逐项不变）', () => {
  // 这条守的是抖动的一个根因：只要宽度依赖"哪几行"参与计算，
  // 虚拟化把行移出视口就会让列宽跳。
  const forward = table(
    ['名称', '数量'],
    [
      ['甲', '1'],
      ['乙乙乙乙', '22'],
      ['丙', '333'],
    ],
  );

  const reversed: TableModel = {
    header: forward.header,
    body: [...forward.body].reverse(),
    columnCount: forward.columnCount,
  };

  assert.deepEqual(naturalColumnWidths(reversed), naturalColumnWidths(forward));
  assert.deepEqual(columnWidths(reversed), columnWidths(forward));
  assert.notDeepEqual(
    forward.body.map((row) => row.cells[0]?.text),
    reversed.body.map((row) => row.cells[0]?.text),
    '前置：逆序真的生效了（否则本用例是空转的）',
  );
});

test('纯函数：同输入两次调用内容相同，且返回的是新数组', () => {
  const model = table(['名称'], [['甲']]);

  const a = columnWidths(model);
  const b = columnWidths(model);

  assert.deepEqual(a, b);
  assert.notEqual(a, b, '每次调用都要新建数组，不共享可变状态');
  assert.notEqual(a[0], b[0], '元素也是新的');
});

test('改返回的数组不影响下一次调用（没有模块级缓存）', () => {
  const model = table(['名称'], [['甲']]);

  const first = columnWidths(model) as unknown as { ch: number }[];
  first.push({ ch: 999 });
  if (first[0] !== undefined) {
    first[0].ch = 999;
  }

  const second = columnWidths(model);
  assert.equal(second.length, 1, '第二次调用不受上一次的破坏性改动影响');
  assert.equal(second[0]?.ch, MIN_COLUMN_CH);
});

// ---------------------------------------------------------------------------
// 真实渲染 + totalWidth
// ---------------------------------------------------------------------------

test('从真实的 GFM 表格算出宽度', () => {
  const model = tableFrom(['| 名称 | 数量 |', '| :--- | ---: |', '| 苹果 | 1,024 |'].join('\n'));

  const widths = columnWidths(model);
  assert.equal(widths.length, 2);

  const [name, count] = widths;
  assert.ok(name !== undefined && count !== undefined);
  assert.equal(name.natural, Math.max(2, 2), '`名称` 与 `苹果` 都是 2');
  assert.equal(count.natural, Math.max(2, 2.5), '`数量` = 2，`1,024` = 2.5');

  assert.deepEqual(
    widths.map((width) => width.column),
    [0, 1],
    'column 字段是列号',
  );
});

test('totalWidth 是各列之和；空宽数组是 0', () => {
  const widths = columnWidths(table(['名称', '数量'], [['苹果', '1']]));
  assert.equal(totalWidth(widths), widths.reduce((sum, width) => sum + width.ch, 0));
  assert.equal(totalWidth([]), 0);
});

test('空表：没有列就没有宽度', () => {
  // 手造一张真的空的表（`table([], [])` 的表头行里一格都没有）。
  // 真实 GFM 语法造不出零列的表，所以这条只能手造。
  assert.deepEqual(columnWidths(table([], [])), []);
  assert.deepEqual(naturalColumnWidths(table([], [])), []);
});

test('只有表头、没有表体的表仍然有宽度', () => {
  // 与上一条配对：`| a |` + `| --- |` 渲染出来是 1 列表格（有列、无数据格），
  // 别把它和"零列"混成一件事 —— 混了就会让只有表头的表宽度全丢。
  const model = tableFrom(['| a |', '| --- |'].join('\n'));

  assert.equal(model.columnCount, 1);
  assert.equal(model.body.length, 0);
  assert.deepEqual(naturalColumnWidths(model), [0.5]);
  assert.equal(columnWidths(model)[0]?.ch, MIN_COLUMN_CH);
});
