/**
 * 渲染核心的**文案词汇**本身的判据（T12d）。
 *
 * ## 这一层守什么
 *
 * 1. **键的取值逐字写死**（工作约定 18）。`MESSAGE_KEYS` 是渲染核心与语言表之间
 *    唯一的接口：键改个名字，应用层那张表就查不到 —— 而症状是**界面上显示键名**，
 *    不报错。别处的用例全是拿常量去比（`MESSAGE_KEYS.copyIdle` 对 `MESSAGE_KEYS.copyIdle`），
 *    改值一条都不红；所以这里把**整张表的值**写死一次。
 * 2. **`requireTranslator` 点名报错**（红线 14：链路没接 ≠ 渲染失败）。
 *    没有它，装配漏一项的后果是"画一颗没有字的按钮"—— 看起来像样式没写完。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MESSAGE_KEYS, message, requireTranslator, type Translator } from './i18n.ts';

test('⚠️ `MESSAGE_KEYS` 的**每一个取值**都逐字写死', () => {
  // 为什么非写死不可：这是渲染核心与应用层语言表之间的**接口**。键改了名字而没人
  // 发现的话，`t()` 查不到 ⇒ 界面上出现 `table.menu.toggle` 这样的串（看得见，
  // 但那是"漏翻"的样子，排查要从"是不是没翻译"绕一圈）。
  assert.deepEqual(MESSAGE_KEYS, {
    copyIdle: 'copy.idle',
    copyDone: 'copy.done',
    copyFailed: 'copy.failed',
    codeFoldMore: 'code.fold.more',
    codeFoldLess: 'code.fold.less',
    tableMenuToggle: 'table.menu.toggle',
    tableMenuVisibility: 'table.menu.visibility',
    tableMenuFilter: 'table.menu.filter',
    tableMenuQueryPlaceholder: 'table.menu.queryPlaceholder',
    tableMenuValuePlaceholder: 'table.menu.valuePlaceholder',
    tableMenuCompare: 'table.menu.compare',
    tableMenuColumnFallback: 'table.menu.columnFallback',
    tableOpGt: 'table.op.gt',
    tableOpGe: 'table.op.ge',
    tableOpLt: 'table.op.lt',
    tableOpLe: 'table.op.le',
    tableOpEq: 'table.op.eq',
    tableOpNe: 'table.op.ne',
    tableCopyTsv: 'table.copy.tsv',
    tableCopyCsv: 'table.copy.csv',
    tableCopyMarkdown: 'table.copy.markdown',
    tableSummaryFiltered: 'table.summary.filtered',
    tableSummaryHiddenColumns: 'table.summary.hiddenColumns',
    tableSummarySortedHidden: 'table.summary.sortedHidden',
    tableSummarySeparator: 'table.summary.separator',
  });
  // 域前缀不是洁癖：`copy.` 那三个词是**两处共用**的（代码块 + 表格），
  // 挂在 `code.` 下面会让域与用途对不上（T12d 特意搬过一次）。
  assert.equal(
    Object.values(MESSAGE_KEYS).length,
    new Set(Object.values(MESSAGE_KEYS)).size,
    '键的取值不许重复 —— 两条键指同一个串就说明有一条是多余的',
  );
});

test('`message()`：默认没有参数', () => {
  assert.deepEqual(message(MESSAGE_KEYS.copyIdle), { key: 'copy.idle', params: {} });
  assert.deepEqual(message(MESSAGE_KEYS.codeFoldMore, { count: '7' }), {
    key: 'code.fold.more',
    params: { count: '7' },
  });
});

test('`requireTranslator`：给了就**原样**交回（不包一层、不改行为）', () => {
  const mine: Translator = (m) => `«${m.key}»`;
  assert.equal(requireTranslator(mine, '谁')(message(MESSAGE_KEYS.copyIdle)), '«copy.idle»');
});

test('⚠️ `requireTranslator`：没给就**点名报错**，而且报错里说得清是谁要文案', () => {
  // 红线 14：**"链路没接"与"渲染失败"是两种状态**。悄悄用一个空串顶上的话，
  // 界面上是一颗没有字的按钮 —— 看起来像"样式没写完"，而真因在装配层。
  assert.throws(
    () => requireTranslator(undefined, '代码块的复制按钮'),
    /代码块的复制按钮/,
    '报错必须点出**是谁**要文案（否则一堆装具里不知道是哪一处漏了）',
  );
  assert.throws(() => requireTranslator(undefined, '表格交互条'), /表格交互条/);
  // 顺带钉住报错里给了出路（不然读的人只知道炸了、不知道去哪儿补）。
  assert.throws(() => requireTranslator(undefined, 'X'), /translate/);
});