/**
 * 坐标通道 ③ 的**决策层**测试（T9c 第六批）：`resolveReveal`。
 *
 * ## 为什么这一层能在裸 Node 里测
 *
 * 与 `tableNavigation.test.ts` 同一个路子：`new EditorView` 造不出来
 * （`document is not defined`），但 `EditorState` / `doc.lineAt` / `syntaxTree`
 * 全都能。而本模块的**全部决策**都在 `resolveReveal` 里 —— `EditorPane` 里
 * 那条壳只有"把偏移换成行范围、问一次、派发出去"五行，它错了的症状是
 * "点了没反应"（看得见），不是"跳到另一格上"（静默）。
 *
 * ## 每条断言都带**反向**那一半
 *
 * "交回一个 `range`"本身没有牙：`{from: 0, to: 0}` 也能满足它。所以每条
 * "选中了某一格"的断言都要求 `source.slice(range)` **正好**是那一格的文字
 * —— 判据钉在**源码字节**上（与 `table.test.ts` / `tableNavigation.test.ts`
 * 同一个立场）。
 *
 * ## ⚠️ 行范围走的是**真的** `doc.lineAt`
 *
 * `md-editor` 的 `table.test.ts` 用手算的行范围测那个查表函数；这里补的是
 * **两侧同口径**：生产那条路用的是 CM 的 `Text.lineAt`，所以这里也用它。
 * 手算一份的话，"CM 的行切分与我的不一样"这类分叉永远看不见。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type CellRef } from '@markdownbuddy/md-editor';

import { docState, treeOf } from './test-doc.ts';
import {
  resolveReveal,
  revealInDocument,
  revealMissCopy,
  revealOutcome,
  type RevealMiss,
  type RevealTarget,
} from './tableReveal.ts';

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const BASIC = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
const INDENTED = '  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n';
const AFTER_PARAGRAPH = '一段话。\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n';
const TWO_TABLES = '| a |\n| --- |\n| 1 |\n\n中间。\n\n| x |\n| --- |\n| 9 |\n';
const RAGGED = '| a | b | c |\n| --- | --- | --- |\n| 1 |\n';
const QUOTED = '> | a | b |\n> | --- | --- |\n';

/** 第 `line` 行（0 起）的行首偏移 —— `RenderedDocument.tableStarts` 里存的就是它。 */
function lineStart(source: string, line: number): number {
  let offset = 0;
  for (let step = 0; step < line; step += 1) {
    offset = source.indexOf('\n', offset) + 1;
  }
  return offset;
}

/**
 * 走**生产那条入口**问一次定位结论。
 *
 * 夹取那两行是照抄 `EditorPane` 里那条壳的 —— 它不在这里的话，"越界偏移"
 * 这一路就永远验不到（`doc.lineAt` 越界是抛，不是交回 `null`）。
 */
function revealAt(source: string, tableStart: number, ref: CellRef): RevealTarget {
  const doc = docState(source).doc;
  const at = Math.min(Math.max(tableStart, 0), doc.length);
  const line = doc.lineAt(at);
  return resolveReveal({
    root: treeOf(source),
    line: { from: line.from, to: line.to },
    ref,
  });
}

/** 断言"选中了源码里这一段"。 */
function assertPicked(target: RevealTarget, source: string, expected: string, why: string): void {
  const actual = target.kind === 'cell' ? 'cell' : `miss/${target.reason}`;
  assert.equal(target.kind, 'cell', `${why}：应当是"选中一格"，实际是 ${actual}`);
  if (target.kind !== 'cell') {
    return;
  }
  assert.equal(
    source.slice(target.range.from, target.range.to),
    expected,
    `${why}：选中范围取出来的不是那一格（${JSON.stringify(target.range)}）`,
  );
}

/** 断言"这一下没得选"，并把原因一并钉住（四种原因是四件事）。 */
function assertMiss(target: RevealTarget, reason: RevealMiss, why: string): void {
  const actual = target.kind === 'cell' ? `cell ${JSON.stringify(target.range)}` : `miss/${target.reason}`;
  assert.equal(target.kind, 'miss', `${why}：应当是"没得选"，实际是 ${actual}`);
  assert.equal(target.kind === 'miss' ? target.reason : null, reason, `${why}：原因不对`);
}

// ---------------------------------------------------------------------------
// 命中
// ---------------------------------------------------------------------------

test('基本：表头 / 表体的每一格都精确对上源码那一段', () => {
  // ⚠️ `row` 是 `TableRow.index`（**表头 0、表体从 1 起**），不是数组下标 ——
  // 所以这张"表头 + 1 行表体"的表里，合法的行号只有 0 与 1。
  assertPicked(revealAt(BASIC, 0, { row: 0, column: 0 }), BASIC, 'a', '表头第 1 格');
  assertPicked(revealAt(BASIC, 0, { row: 0, column: 1 }), BASIC, 'b', '表头第 2 格');
  assertPicked(revealAt(BASIC, 0, { row: 1, column: 0 }), BASIC, '1', '表体第 1 行第 1 格');
  assertPicked(revealAt(BASIC, 0, { row: 1, column: 1 }), BASIC, '2', '表体第 1 行第 2 格');
});

test('⚠️ 缩进 1–3 空格的顶层表必须命中 —— 这是 `tableAt(行首)` 抓不住的那一类', () => {
  // 端到端把探针抓到的那条静默故障钉住：`tableStarts` 给的是**行首**（0），
  // 而 lezer 的 `Table.from` 在缩进之后（2）。喂给 `tableAt` 会交回 `null`。
  assertPicked(revealAt(INDENTED, 0, { row: 1, column: 0 }), INDENTED, '1', '2 空格缩进的表');

  for (const pad of [1, 3]) {
    const source = `${' '.repeat(pad)}| a | b |\n${' '.repeat(pad)}| --- | --- |\n${' '.repeat(pad)}| 1 | 2 |\n`;
    assertPicked(revealAt(source, 0, { row: 1, column: 1 }), source, '2', `${pad} 空格缩进的表`);
  }
});

test('表不在第一行时：行首偏移要按那一行算（拿 0 去问是问不到的）', () => {
  const start = lineStart(AFTER_PARAGRAPH, 2);
  assert.notEqual(start, 0, '前提：这张表不在第一行 —— 不然这条用例什么都验不出来');

  assertPicked(revealAt(AFTER_PARAGRAPH, start, { row: 1, column: 0 }), AFTER_PARAGRAPH, '1', '前有段落的表');
  // 反向：拿 0（第一行那一行）去问，那一行上没有表。
  assertMiss(revealAt(AFTER_PARAGRAPH, 0, { row: 1, column: 0 }), 'no-table', '偏移指错了行');
});

test('⚠️ 两张顶层表各归各的：拿第 1 张的行 + 第 2 张的坐标，命中的仍是第 1 张', () => {
  const first = lineStart(TWO_TABLES, 0);
  const second = lineStart(TWO_TABLES, 6);
  assert.notEqual(first, second, '前提：两张表在两行上');

  assertPicked(revealAt(TWO_TABLES, first, { row: 1, column: 0 }), TWO_TABLES, '1', '第 1 张');
  assertPicked(revealAt(TWO_TABLES, second, { row: 1, column: 0 }), TWO_TABLES, '9', '第 2 张');
});

// ---------------------------------------------------------------------------
// 四种"没得选"
// ---------------------------------------------------------------------------

test('⚠️ `no-table`：这一行上没有顶层表（坐标过期了 / 点在嵌套表里）', () => {
  // 中间那个空行。
  assertMiss(revealAt(TWO_TABLES, lineStart(TWO_TABLES, 3), { row: 0, column: 0 }), 'no-table', '空行');
  // 引用块里的表**不是**顶层表：它在 `tableStarts` 的账上根本不存在。
  assertMiss(revealAt(QUOTED, 0, { row: 1, column: 0 }), 'no-table', '嵌套表');
});

test('⚠️ `no-cell`：阅读态有这一格、源码里没有它的位置（表体比表头窄，那几列是补空出来的）', () => {
  // 第 1 列在源码里有（`1`），第 2 列是 markdown-it 补空出来的。
  assertPicked(revealAt(RAGGED, 0, { row: 1, column: 0 }), RAGGED, '1', '前置：窄行第 1 列有位置');
  assertMiss(revealAt(RAGGED, 0, { row: 1, column: 1 }), 'no-cell', '窄行第 2 列');
});

test('⚠️ `out-of-range`：**行**号本身不成立（越界、负数、小数）', () => {
  assertMiss(revealAt(BASIC, 0, { row: 9, column: 0 }), 'out-of-range', '行越界');
  assertMiss(revealAt(BASIC, 0, { row: -1, column: 0 }), 'out-of-range', '负行号');
  assertMiss(revealAt(BASIC, 0, { row: 0.5, column: 0 }), 'out-of-range', '小数行号');
  assertMiss(revealAt(BASIC, 0, { row: 0, column: -1 }), 'out-of-range', '负列号');
});

test('⚠️ 列号太大落的是 `no-cell` 而**不是** `out-of-range`（`cellAt` 只认源码一侧）', () => {
  // `cellAt` 拿不到"阅读态这一行有多宽"这件事（那是 markdown-it 的补空结论），
  // 所以它只能回答"源码里第 9 格在不在"。这一条把那条边界钉住 ——
  // 哪天有人把两种 kind 合并，这里先红。
  assertMiss(revealAt(BASIC, 0, { row: 1, column: 9 }), 'no-cell', '列号超过源码里的格数');
});

test('⚠️ 越界偏移不许把 `doc.lineAt` 弄抛（夹取那两行是壳的全部职责）', () => {
  // 两个方向各来一次：比文末还远、以及负数。`lineAt` 越界是**抛**，
  // 而这里抛出去会一路穿到 React 的 effect 里。
  assert.doesNotThrow(() => revealAt(BASIC, BASIC.length + 999, { row: 0, column: 0 }));
  assert.doesNotThrow(() => revealAt(BASIC, -999, { row: 0, column: 0 }));
  // 反向：夹取之后落在"文末那一行"上，而那一行是空行 ⇒ `no-table`。
  assertMiss(revealAt(BASIC, BASIC.length + 999, { row: 0, column: 0 }), 'no-table', '夹到文末');
});

// ---------------------------------------------------------------------------
// 文案（第八批）
// ---------------------------------------------------------------------------

test('⚠️ 结论投影：成功交 `null`、失败交那一种 `reason` —— 接线的全部内容', () => {
  // 这一条守的是 `EditorPane` 里那一行（现在只剩 `revealOutcome(target)`）。
  // 它错了的症状是"定位明明成功了，状态栏却挂着上一次的失败"（或者反过来），
  // 而那种错**只在真机上、且要连点两次才看得出来**。
  assert.equal(
    revealOutcome({ kind: 'cell', range: { from: 3, to: 4 } }),
    null,
    '成功必须是 `null` —— 交别的就等于"成功也报了一次失败"',
  );

  const ALL: readonly RevealMiss[] = ['no-table', 'no-cells', 'no-cell', 'out-of-range'];
  for (const reason of ALL) {
    assert.equal(
      revealOutcome({ kind: 'miss', reason }),
      reason,
      `\`${reason}\` 要原样交出去（不许归并、不许换一种）`,
    );
  }
});

test('⚠️ 四种 `miss` 里**只有** `no-cell` 有文案 —— 另外三种在构造上到不了', () => {
  // 这里写死全集而不是从 `RevealMiss` 推导：`RevealMiss` 加成员时**这条会漏**，
  // 而漏掉的表现就是"新那种静默通过"。所以注释里点名 —— 加成员时回来改这里。
  const ALL: readonly RevealMiss[] = ['no-table', 'no-cells', 'no-cell', 'out-of-range'];

  for (const reason of ALL) {
    const copy = revealMissCopy(reason);
    if (reason === 'no-cell') {
      assert.notEqual(copy, null, '`no-cell` 是**用户点得出来**的那一种（见文件头），必须有话说');
    } else {
      assert.equal(
        copy,
        null,
        `\`${reason}\` 构造上到不了 ⇒ 不许有文案（有文案 = 假装它会出现，下一个人会照它写界面）`,
      );
    }
  }
});

test('`label` 短、`detail` 长，两个都是一行 —— 状态栏那一项的宽度是硬约束', () => {
  const copy = revealMissCopy('no-cell');
  assert.notEqual(copy, null);
  if (copy === null) {
    return;
  }

  assert.ok(!copy.label.includes('\n'), '`label` 不许换行（状态栏那一项是一行）');
  assert.ok(
    copy.label.length <= 16,
    `\`label\` 太长了（${copy.label.length} 字）—— 它旁边还挤着编码 / 行尾 / 字节数 / 进度`,
  );
  assert.ok(
    copy.detail.length > copy.label.length,
    '`detail` 要真的比 `label` 多说一些，不然 `title` 白挂',
  );
  assert.ok(!copy.detail.includes('\n'), '`detail` 进的是 `title` 属性，换行不会显示成换行');
});

test('⚠️ 文案要说清"源码里没有位置"和"怎么办"，且**不许说成故障**', () => {
  const copy = revealMissCopy('no-cell');
  assert.notEqual(copy, null);
  if (copy === null) {
    return;
  }

  // 现象：用户此刻正看着源码（编辑态），所以要把他看到的和"源码里没有"接上。
  //
  // ⚠️ 判据是 **`源码里没有`** 这个短语，不是 `/源码/` —— 后者**太松**：
  // `detail` 里"源码"出现两次（第一处说现象、第二处说怎么办），只把第一处
  // 换成"文件"时 `/源码/` 照样匹配 ⇒ 突变 A10 **逃逸**（第八批实测）。
  // 这是"判据太松"的又一例：能用**现象短语**钉住的，就不要只钉一个词。
  assert.match(copy.detail, /源码里没有/, '要点出"源码里没有位置"这个现象');
  // 出路：只告诉他"不能点"是不够的 —— 这句话的价值在于"怎么才能编辑它"。
  assert.match(copy.detail, /竖线/, '要给出怎么办（在这一行补上竖线）');
  // 语气：这是**文件现状**，不是错误。与 `StatusBar` 里"混合行尾绝不用红色"
  // 同一条立场 —— 而且用户此刻的第一猜测恰恰是"功能坏了"，所以要正面否掉它。
  assert.match(copy.detail, /不是故障/, '要点破"这不是故障"（用户此刻正这么猜）');
  assert.ok(!/失败|错误/.test(copy.label), '状态栏那一项不许写成"失败 / 错误"');
});

test('⚠️ `revealMissCopy` 查表：表里没有的交回 `null`，**不许**兜底一句通用文案', () => {
  // 兜底文案会把"这里缺一条文案"这个可见信号盖住 —— 与 `Banners.tsx` 头注里
  // 对 `saveFailureMessage` 的 `null` 说的是同一件事。
  // 故意喂一个联合之外的字符串（不硬转就测不到这条兜底）。
  assert.equal(revealMissCopy('brand_new_reason' as RevealMiss), null);
  assert.equal(revealMissCopy('' as RevealMiss), null);
});


test('首次进入源码态也能定位到初始解析视口以后的缩进表格', () => {
  const prefix = 'A paragraph.\n\n'.repeat(1200);
  const source = prefix + INDENTED;
  const { doc } = docState(source);
  const selection = { table: { from: prefix.length, to: doc.length }, ref: { row: 1, column: 1 } };
  const target = revealInDocument(doc, selection);
  assert.equal(target.kind, 'cell');
  if (target.kind === 'cell') {
    assert.deepEqual(target.range, { from: source.indexOf('2'), to: source.indexOf('2') + 1 });
  }
  assert.deepEqual(revealInDocument(doc, { ...selection, table: { from: doc.length, to: doc.length + 1 } }),
    { kind: 'miss', reason: 'no-table' });
});
