/**
 * ⚠️ **切换 UI 语言不影响文档解析** —— 交接提示词点名的那一条。
 *
 * ## 它在防什么
 *
 * `table/number.ts` 里那套判断"这一格是不是数字"的手写正则，是**文档内容**的解析规则。
 * 一旦有人在里面用上 `Intl` / `toLocaleString` / `navigator.language`，"1,234.5" 这
 * 样的串会随界面语言被读成不同的数 —— 于是**同一篇文档、同一个表格，换个界面语言
 * 排序就变了**。§8.4 明令禁止把文档内容本地化，而这条症状极难看出来的原因有两个：
 *
 * 1. 它只在**同时**满足"某几格长得像数字"+"用户切过语言"时才出现；
 * 2. 它不报错、不抛异常 —— 只是顺序悄悄换了。
 *
 * ## 判据分三层，一层比一层直接
 *
 * 1. **整棵渲染树**：同一篇文档在两种语言下 `renderDocument` 出来的树必须**逐字节相同**
 *    （渲染核心本来就不该知道语言 —— 它只出 `{ key, params }`）。
 * 2. **单元格语义**：`classifyCell` / `numericValue` 对一整份"数字地狱"语料逐条给同一个答案。
 * 3. **排序结果**：同一张表在两种语言下排出来的**行顺序**一模一样。
 *
 * ⚠️ 语料里刻意混了**别的语言环境的写法**（德式 `1.234,5`、全角数字、阿拉伯-印度数字、
 * 带货币符号与百分号）：它们现在**都**不是数字（见 `number.ts` 的保守口径），
 * 这条断言钉的是"**这个判断不受界面语言影响**"，不是"它们该被认成数字"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  classifyCell,
  compareCellText,
  numericValue,
  renderDocument,
  sortRows,
  type TableModel,
} from '@markdownbuddy/md-render';

import { LANGUAGES, setLanguage, type LanguageChoice } from './i18n.ts';

/** 一篇带数字列表格的文档。 */
const DOC = [
  '# 报表',
  '',
  '| 项目 | 数量 | 金额 |',
  '| --- | ---: | ---: |',
  '| 甲 | 1,234 | ￥1,200.50 |',
  '| 乙 | 12 | -3.5 |',
  '| 丙 |  | 50% |',
  '| 丁 | 1.234,5 | abc |',
  '| 戊 | １２３ | 0 |',
  '',
  '正文里也有数字：1,234 与 12。',
  '',
].join('\n');

/** 同一张表的**手写**模型（不靠解析器造，免得夹具与实现一起动）。 */
const MODEL: TableModel = {
  header: {
    index: 0,
    cells: [
      { text: '项目', align: null },
      { text: '数量', align: 'right' },
      { text: '金额', align: 'right' },
    ],
  },
  body: [
    { index: 2, cells: [{ text: '甲', align: null }, { text: '1,234', align: 'right' }, { text: '￥1,200.50', align: 'right' }] },
    { index: 3, cells: [{ text: '乙', align: null }, { text: '12', align: 'right' }, { text: '-3.5', align: 'right' }] },
    { index: 4, cells: [{ text: '丙', align: null }, { text: '   ', align: 'right' }, { text: '50%', align: 'right' }] },
    { index: 5, cells: [{ text: '丁', align: null }, { text: '1.234,5', align: 'right' }, { text: 'abc', align: 'right' }] },
    { index: 6, cells: [{ text: '戊', align: null }, { text: '１２３', align: 'right' }, { text: '0', align: 'right' }] },
  ],
  columnCount: 3,
};

/** 数字地狱：能认的、不能认的、欠抽的，都在里面。 */
const CORPUS: readonly string[] = [
  '0', '1', '-1', '+1', '1.5', '-0.5', '.5', '1.', '007',
  '1,234', '12,345,678', '1,23', '1,2345',
  '￥1,200', '$1,200', '€1.200', '1,200 元',
  '50%', '-50%', '50 %',
  '１２３', '٤٢', '一', '千',
  '1.234,5', '1,234.5', '1 234', "1'234",
  '', '   ', '\t',
  'abc', '1a', 'a1', '1e3', 'Infinity', 'NaN', '-', '+', '--1',
  '0x10', '0b1', '١٢٣',
];

/** 在某一门语言下把三层判据的结果都算出来。 */
function probe(language: LanguageChoice) {
  setLanguage(language);
  return {
    tree: JSON.stringify(renderDocument(DOC, { resolveImage: (src) => src })),
    cells: CORPUS.map((raw) => {
      const cell = classifyCell(raw);
      return `${raw}\u0000${cell.kind}\u0000${cell.kind === 'number' ? String(cell.value) : ''}`;
    }).join('\n'),
    numerics: CORPUS.map((raw) => String(numericValue(raw))).join(','),
    // 一个全序：逐对比较的符号（含反方向），这样"可比但方向反了"也会被抓住。
    order: CORPUS.map((a) =>
      CORPUS.map((b) => Math.sign(compareCellText(a, b))).join(''),
    ).join('\n'),
    sorted: JSON.stringify(
      sortRows(MODEL, { column: 1, direction: 'asc' }).body.map((row) => row.index),
    ),
    sortedDesc: JSON.stringify(
      sortRows(MODEL, { column: 1, direction: 'desc' }).body.map((row) => row.index),
    ),
    sortedText: JSON.stringify(
      sortRows(MODEL, { column: 2, direction: 'asc' }).body.map((row) => row.index),
    ),
  };
}

test('夹具自检：语料非空、覆盖三类语义，且两种语言都真的切过去了', () => {
  assert.ok(CORPUS.length >= 30, `语料太短（${String(CORPUS.length)} 条）—— 这条判据会变松`);
  const kinds = new Set(CORPUS.map((raw) => classifyCell(raw).kind));
  assert.deepEqual([...kinds].sort(), ['blank', 'number', 'text'], '三类语义都要有');

  const zh = probe('zh-CN');
  assert.equal(LANGUAGES.includes('zh-CN'), true);
  assert.equal(LANGUAGES.includes('en-US'), true);
  // 前提：整棵树非空 —— 空树之间"逐字节相同"是废话。
  assert.ok(zh.tree.length > 200, '渲染树太短了，先看看 DOC 是不是没渲染出来');
  // 前提：排序真的动过手（全同序的话，下面怎么比都绿）。
  assert.notEqual(zh.sorted, JSON.stringify(MODEL.body.map((row) => row.index)));
});

test('⚠️ 整棵渲染树在两种语言下逐字节相同（渲染核心不认识语言）', () => {
  const zh = probe('zh-CN').tree;
  const en = probe('en-US').tree;
  assert.equal(en, zh, '渲染树随界面语言变了 —— 文档内容被本地化了');
});

test('⚠️ `classifyCell` / `numericValue` 的答案不随界面语言变（手写正则没被 Intl 污染）', () => {
  const zh = probe('zh-CN');
  const en = probe('en-US');
  assert.equal(en.cells, zh.cells, '单元格语义随界面语言变了');
  assert.equal(en.numerics, zh.numerics, '数值解析随界面语言变了');
});

test('⚠️ `compareCellText` 的全序不随界面语言变（含反方向）', () => {
  const zh = probe('zh-CN');
  const en = probe('en-US');
  assert.equal(en.order, zh.order, '比较器随界面语言变了');
});

test('⚠️ 表格的排序结果不随界面语言变（数字列升序/降序、文本列）', () => {
  const zh = probe('zh-CN');
  const en = probe('en-US');
  assert.equal(en.sorted, zh.sorted, '数字列升序随界面语言变了');
  assert.equal(en.sortedDesc, zh.sortedDesc, '数字列降序随界面语言变了');
  assert.equal(en.sortedText, zh.sortedText, '文本列排序随界面语言变了');
});

test('⚠️ 反方向：把语言换回来，结果与第一次完全相同（不是"巧合地一样"）', () => {
  const first = probe('zh-CN');
  probe('en-US');
  const again = probe('zh-CN');
  assert.equal(again.tree, first.tree);
  assert.equal(again.sorted, first.sorted);
});

test('⚠️ 界面语言**确实**会影响界面文案（否则上面几条可能只是"语言根本没切"）', async () => {
  // 这条是上面所有断言的**前提校验**：如果 `setLanguage` 是个空操作，那"两门语言下
  // 解析结果相同"就是废话。拿一条界面文案来证明切换真的生效了。
  const { t } = await import('./i18n.ts');
  const { MESSAGE_KEYS } = await import('@markdownbuddy/md-render');
  setLanguage('zh-CN');
  const zh = t(MESSAGE_KEYS.copyIdle);
  setLanguage('en-US');
  const en = t(MESSAGE_KEYS.copyIdle);
  assert.notEqual(en, zh, '界面文案没跟着语言变 —— 上面几条判据全部恒真');
  setLanguage('zh-CN');
});
