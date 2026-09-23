/**
 * 语言表的门禁。
 *
 * ## 这一层守的是什么
 *
 * T12d 之后，"界面上的字"只有一处可查（`locales/zh-CN.ts`）。这一层守四条
 * **错了不报错**的口径：
 *
 * 1. **表里不能有空的文案**。§4.5 明令禁止"降级了却没有文案"的形态 ——
 *    空串在界面上就是一片空白，而它是合法字符串，类型检查抓不到。
 * 2. **渲染核心登记的每个键都必须能查到**。类型层已经保证了（表的类型是
 *    `Record<MessageKey | GraphNoteKey, string>`，少一个键编译错），但类型在运行时
 *    就没了 —— 这一条是**运行时的那个兜底**，也是 T12d2 加 `en-US` 之后
 *    "两份表键集合相同"那条门禁的样板。
 * 3. **查不到键时交回键本身**（不是空串、也不抛错）。漏翻要**看得见、可 grep**。
 * 4. **占位符要么被替换、要么原样留着** —— 不许静默变成空串。
 *
 * ⚠️ 这一层**不测**"文案翻得好不好"（那要人眼），只测"有没有、是不是空的、
 * 缺的时候露不露得出来"。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GRAPH_NOTE_KEYS, MESSAGE_KEYS } from '@markdownbuddy/md-render';

import { formatMessage, translate, ZH_CN } from './zh-CN.ts';

/** 渲染核心登记的全部键（两张表并起来 —— 图块那张按失败原因穷举，单独在 fallback.ts 里）。 */
const ALL_REGISTERED_KEYS: readonly string[] = [
  ...Object.values(MESSAGE_KEYS),
  ...Object.values(GRAPH_NOTE_KEYS),
];

test('夹具自检：键登记表不是空的，而且确实来自渲染核心', () => {
  // 少了这一条，下面那些"每个键都能查到"的断言在**表被掏空**时也会过。
  assert.ok(ALL_REGISTERED_KEYS.length >= 20, `只登记了 ${String(ALL_REGISTERED_KEYS.length)} 个键`);
  assert.ok(ALL_REGISTERED_KEYS.includes('copy.idle'), '键的名字变了？');
  assert.ok(ALL_REGISTERED_KEYS.includes('graph.note.engineThrew'), '图块那张表没并进来？');
});

test('渲染核心登记的**每一个**键都能在 zh-CN 表里查到', () => {
  const missing = ALL_REGISTERED_KEYS.filter((key) => ZH_CN[key as keyof typeof ZH_CN] === undefined);
  assert.deepEqual(missing, [], `这些键漏翻了：\n  ${missing.join('\n  ')}`);
});

test('⚠️ 表里的文案**一个都不许是空串**（空串在界面上就是一片空白）', () => {
  const blank = Object.entries(ZH_CN)
    .filter(([, value]) => value.trim() === '')
    .map(([key]) => key);
  assert.deepEqual(blank, [], `这些键的文案是空的：\n  ${blank.join('\n  ')}`);
});

test('⚠️ 查不到的键交回**键本身**（漏翻要看得见、可 grep）', () => {
  // 空串会让"这里本来就没字"与"漏翻了"分不开；抛错会把一次漏翻升级成一次崩溃。
  assert.equal(translate({ key: 'not.a.key.atAll', params: {} }), 'not.a.key.atAll');
});

test('占位符按参数替换', () => {
  assert.equal(
    translate({ key: MESSAGE_KEYS.codeFoldMore, params: { count: '70' } }),
    '展开全部（还有 70 行）',
  );
  assert.equal(
    translate({ key: MESSAGE_KEYS.tableSummaryFiltered, params: { shown: '2', total: '4' } }),
    '已筛选：显示 2 / 4 行',
  );
  // 参数里的正则元字符不许被当成模式（`replace` 的替换串里 `$` 有特殊含义）。
  assert.equal(
    translate({ key: MESSAGE_KEYS.tableSummaryHiddenColumns, params: { count: '$&' } }),
    '已隐藏 $& 列',
  );
});

test('⚠️ 占位符的参数**缺了**就原样留着（不许静默变成空串）', () => {
  assert.equal(translate({ key: MESSAGE_KEYS.codeFoldMore, params: {} }), '展开全部（还有 {count} 行）');
  // 多给的参数无害（表里没那个占位符就用不上）。
  assert.equal(
    translate({ key: MESSAGE_KEYS.copyIdle, params: { count: '3' } }),
    '复制',
  );
});

test('`formatMessage`：同一个占位符出现两次也要全换掉', () => {
  assert.equal(formatMessage('{a} 与 {b} 与 {a}', { a: '甲', b: '乙' }), '甲 与 乙 与 甲');
});

test('两份表**逐键**都能被 `translate` 查到（不是"表里有、查不到"）', () => {
  // 上一条测的是 `ZH_CN` 这个对象，这一条测的是**真正被界面调用的那条路**
  // （`translate` 里那次按字符串查表）—— 两者分叉的症状是"表里明明有、
  // 界面上却显示键名"，而它不报错。
  const unreachable = ALL_REGISTERED_KEYS.filter((key) => translate({ key, params: {} }) === key);
  assert.deepEqual(unreachable, [], `这些键查不到（界面会显示键名）：\n  ${unreachable.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// T12d：两条**从渲染核心搬过来**的判据
//
// 它们原本长在 `md-render` 的测试里（`table/menu.test.ts`），钉的是**字符串**的
// 性质。T12d 把字符串搬到了这张表，判据也只能跟着搬 —— 留在那边的话，
// 它们会退化成"两个键都是字符串"这种恒真的废话。
// ---------------------------------------------------------------------------

test('⚠️ 复制按钮的空闲态文案都以同一个词根开头（反馈态会**整颗换字**）', () => {
  // 为什么这条要紧：点一下之后按钮上的字整个换成"已复制"/"复制失败"，
  // 所以空闲态必须以同一个动词开头。写成"导出 TSV"的话，点一下的字会从
  // "导出"跳到"复制" —— 一句话里换了主语，而这是只在界面上才看得出来的事。
  const idle = ZH_CN[MESSAGE_KEYS.copyIdle];
  // 工作约定 18：值**另写死一次**（只比 `ZH_CN[...]` 的话，改字一条都不红）。
  assert.equal(idle, '复制', '前置：空闲态的词根');

  for (const key of [
    MESSAGE_KEYS.tableCopyTsv,
    MESSAGE_KEYS.tableCopyCsv,
    MESSAGE_KEYS.tableCopyMarkdown,
  ]) {
    const label = ZH_CN[key];
    assert.ok(label.startsWith(idle), `「${label}」应当以「${idle}」开头`);
  }
});

test('摘要三段用分隔符连起来（连接这件事在界面层，不在渲染核心）', () => {
  // 渲染核心只交回**三段**（`noticeFor` 的 `Message[]`），连接由界面做 ——
  // 因为分隔符本身也是界面文案（不同语言的分隔习惯不一样）。
  // 这一条钉的就是"连起来长什么样"，它是那次搬迁带走的那条判据。
  const parts = [
    { key: MESSAGE_KEYS.tableSummaryFiltered, params: { shown: '3', total: '4' } },
    { key: MESSAGE_KEYS.tableSummaryHiddenColumns, params: { count: '1' } },
    { key: MESSAGE_KEYS.tableSummarySortedHidden, params: { label: '量' } },
  ];
  const separator = ZH_CN[MESSAGE_KEYS.tableSummarySeparator];

  assert.equal(
    parts.map(translate).join(separator),
    '已筛选：显示 3 / 4 行 · 已隐藏 1 列 · 已按「量」排序（该列已隐藏）',
  );
  // 单段时**不该**多出一个分隔符（连接一个元素的数组在 JS 里本来就没有分隔符，
  // 但这条断言是给"将来谁把 join 换成手写拼接"准备的）。
  assert.equal(parts.slice(0, 1).map(translate).join(separator), '已筛选：显示 3 / 4 行');
});

test('六个比较符的文案逐字写死（符号给眼睛、汉字给读屏）', () => {
  // 这条是从 `md-render` 的 `menu.test.ts` 搬过来的（T12d）：那边现在只断言**键**，
  // 而"这条键是什么字"只能在这里钉。符号是快速识别用的，汉字是屏幕阅读器用的
  // —— 只写 `>` 时读屏大多念不出有意义的东西。
  assert.deepEqual(
    [
      MESSAGE_KEYS.tableOpGt,
      MESSAGE_KEYS.tableOpGe,
      MESSAGE_KEYS.tableOpLt,
      MESSAGE_KEYS.tableOpLe,
      MESSAGE_KEYS.tableOpEq,
      MESSAGE_KEYS.tableOpNe,
    ].map((key) => ZH_CN[key]),
    ['大于 >', '不小于 ≥', '小于 <', '不大于 ≤', '等于 =', '不等于 ≠'],
  );
});

test('空表头的列名兜底文案在表里（"第 N 列"，1 基）', () => {
  // 表头没字时菜单里显示的就是它 —— 没有它的话，复选框与输入框就没有可读名字。
  assert.equal(
    translate({ key: MESSAGE_KEYS.tableMenuColumnFallback, params: { index: '2' } }),
    '第 2 列',
  );
});
