/**
 * T9c 第四批：表格导航的**决策层**测试（`resolveTab`）+ 键位注册的**结构**断言。
 *
 * ## 为什么这一层能在裸 Node 里测
 *
 * 与 `livePreview.test.ts` 同一个路子：`new EditorView` 造不出来（`document is
 * not defined`），但 `EditorState` / `syntaxTree` / `keymap` facet 全都能。
 * 而本模块的**全部决策**都在 `resolveTab` 这个纯函数里 —— 键位那条壳
 * （`tabCommand`）只有"`resolveTab` 说什么就派发什么"五行，它错了的症状是
 * "按键没反应"（看得见），不是"跳错了一格"（静默）。
 *
 * ## 每条断言都带**反向**那一半
 *
 * "交回一个 `range`"本身没有牙：`{from: 0, to: 0}` 也能满足它。所以每条
 * "选中了某一格"的断言都要求 `source.slice(range)` **正好**是那一格的文字
 * —— 判据钉在**源码字节**上，与 `table.test.ts` 同一个立场。
 *
 * ## ⚠️ 出表那个偏移是这批最容易写错的一位
 *
 * `Table.to` 正好落在最后一行的 `\n` 上（`table.test.ts` 里有一条前提钉着它），
 * 所以"出表"取 `range.to + 1`。差这一位的症状是**用户接着打字把表写坏** ——
 * 而它不报错。本文件里那条"出表后落点不属于任何格"的断言就是为它写的。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { defaultKeymap } from '@codemirror/commands';
import { markdownKeymap } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { keymap, type KeyBinding } from '@codemirror/view';

import {
  cellAt,
  cellAtOffset,
  readTableCells,
  tableAt,
  type CellRef,
  type TableCells,
} from '@markdownbuddy/md-editor';

import { createEditorSession, initialStateFor } from './session.ts';
import { resolveTab, tableNavigation, type TabDirection, type TabTarget } from './tableNavigation.ts';
import { docState, stubPort, treeOf } from './test-doc.ts';

const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';

/** 走生产那条装配路径（`initialStateFor` + 编辑档）问一次"Tab 该落到哪儿"。 */
function tabAt(source: string, offset: number, direction: TabDirection): TabTarget {
  return resolveTab({
    root: treeOf(source),
    offset,
    direction,
    docLength: docState(source).doc.length,
  });
}

/** 断言"这一跳选中了源码里这一段"。 */
function assertPicked(target: TabTarget, source: string, expected: string, why: string): void {
  assert.equal(target.kind, 'cell', `${why}：应当是"选中一格"，实际是 ${target.kind}`);
  if (target.kind !== 'cell') {
    return;
  }
  assert.equal(
    source.slice(target.range.from, target.range.to),
    expected,
    `${why}：选中范围取出来的不是那一格（${JSON.stringify(target.range)}）`,
  );
}

/** 断言"这一跳出表了"，并把落点交回给调用方接着钉。 */
function assertLeft(target: TabTarget, why: string): number {
  assert.equal(target.kind, 'leave', `${why}：应当是"出表"，实际是 ${target.kind}`);
  return target.kind === 'leave' ? target.offset : -999;
}

/** 读出一张表的格（前置不成立时抛，不给"空表"蒙混过关的机会）。 */
function cellsOf(source: string): TableCells {
  const table = tableAt(treeOf(source), 0);
  assert.notEqual(table, null, `前置：${JSON.stringify(source)} 里没有解析出表格`);
  const cells = table === null ? null : readTableCells(table);
  assert.notEqual(cells, null, '前置：readTableCells 交回 null');
  if (cells === null) {
    throw new Error('unreachable');
  }
  return cells;
}

/** 一行一格：把"某一格的源码文本"取出来（顺带证明坐标真的是那一格）。 */
function textOfCell(cells: TableCells, source: string, ref: CellRef, why: string): string {
  const lookup = cellAt(cells, ref);
  assert.equal(lookup.kind, 'cell', `${why}：${JSON.stringify(ref)} 应当是真格，实际 ${lookup.kind}`);
  return lookup.kind === 'cell' ? source.slice(lookup.range.from, lookup.range.to) : '';
}

/**
 * 按行主序枚举全部格 —— **独立于 `nextCell` 的一份**，两者对账才有意义。
 *
 * 与 `table.test.ts` 里那份同源（口径必须一致，否则两边会各绿各的），
 * 但**不共用代码**：跨包共用一个夹具会掩盖"这一层与那一层的口径分叉"。
 */
function refsOf(cells: TableCells): CellRef[] {
  const rows = [cells.header, ...cells.body];
  const refs: CellRef[] = [];
  rows.forEach((row, index) => {
    for (let column = 0; column < row.cells.length; column += 1) {
      refs.push({ row: index, column });
    }
  });
  return refs;
}

// ---------------------------------------------------------------------------
// 键位注册（结构）
// ---------------------------------------------------------------------------

test('⚠️ 前提：上游两张键表里**都没有 Tab**（我们的绑定今天是唯一的）', () => {
  // 这条钉的是 `tableNavigation()` 里那个 `Prec.high` 的**前提**。
  // 今天它与"不包 `Prec`"等价（没人跟我们抢 Tab）；哪天上游或我们自己往那两张表里
  // 加了 Tab，优先级就要重新想一遍 —— 那时先红的是这一条，而不是靠"谁写在前面"碰运气。
  const looksLikeTab = /tab/i;
  for (const [name, table] of [
    ['defaultKeymap', defaultKeymap],
    ['markdownKeymap', markdownKeymap],
  ] as const) {
    for (const binding of table) {
      const spec = binding.key ?? binding.mac ?? '';
      assert.equal(
        looksLikeTab.test(spec),
        false,
        `${name} 里出现了 \`${spec}\` —— 与我们抢 Tab 了，\`Prec.high\` 的前提不再成立`,
      );
    }
  }
});

test('⚠️ 编辑态的 `Tab` 正是我们那两条；源码态**一条都没有**', () => {  // 四条断言各自守一件事：
  //   (a) `tableNavigation()` 只绑两条（多绑一条就是顺手改了别的键）；
  //   (b) 编辑态确实装了（没装 ⇒ 表格里按 Tab 什么都不做）；
  //   (c) 装的就是 `tableNavigation()` 交回的那两个 `run`（**函数同一** ——
  //       "有两条 Tab"这种弱断言，别的扩展也能满足它）；
  //   (d) 源码态一条都没有（"源码档一个字都不藏"包括不藏键位行为）。
  const ours = EditorState.create({ doc: 'x', extensions: [tableNavigation()] })
    .facet(keymap)
    .flat()
    .filter((binding) => binding.key === 'Tab' || binding.key === 'Shift-Tab');
  assert.equal(ours.length, 2, `tableNavigation() 应当只绑 Tab / Shift-Tab，实际 ${ours.length} 条`);

  const tabBindings = (state: EditorState): readonly KeyBinding[] =>
    state
      .facet(keymap)
      .flat()
      .filter((binding) => binding.key === 'Tab' || binding.key === 'Shift-Tab');

  const edit = docState(TABLE);
  assert.deepEqual(
    tabBindings(edit)
      .map((binding) => binding.key)
      .sort(),
    ['Shift-Tab', 'Tab'],
    '编辑态没装上表格导航',
  );
  const editRuns = tabBindings(edit).map((binding) => binding.run);
  for (const binding of ours) {
    assert.ok(
      editRuns.includes(binding.run),
      `${String(binding.key)} 的 run 不是 tableNavigation() 交回的那个函数 —— 编辑态装的是别人绑的 Tab`,
    );
  }

  const source = initialStateFor(createEditorSession({ port: stubPort() }), {
    text: TABLE,
    mode: 'source',
  });
  assert.equal(tabBindings(source).length, 0, '源码态不该有表格导航（它属于编辑档那一段）');
});

test('⚠️ 表格里的 `Tab` 压过一个**默认优先级**的 Tab 绑定（`Prec.high` 的机器判据）', () => {
  // ⚠️ 这条是 `Prec.high` 唯一的**行为**判据。
  //
  // 今天上游两张键表都没有 Tab（上一条用例钉着），所以 `Prec.high` / `Prec.low` /
  // 不包 `Prec` **三者等价** —— 光看现状是证不出这个选择的。证法是**造一个竞争绑定**：
  // 往 `extra` 里塞一条默认优先级的 Tab，然后问"facet 里谁在前"。
  //
  // 这不是为了测试硬造的场景：`indentWithTab`（按 Tab 缩进）或"Tab 缩进列表项"
  // 是 markdown 编辑器里**迟早会有人加**的东西，而它们在表格里都是错的 affordance
  // —— 用户想"往右一格"，得到的却是"这一行缩进了"。
  //
  // ⚠️ 这个判据的**边界**要说清：它证明 `Prec.high` 压得过**默认优先级**（0），
  // 压不过也不该压过别的 `Prec.high`。把 `Prec.high` 改成"不包 `Prec`"这一突变
  // 它**抓不到**（那时靠的是"我们写在 `extra` 前面"这个数组位置 —— 正是
  // `editorExtensions.ts` 里那条关于"位置运气"的注释警告的东西）。
  let competitorRan = false;
  const edit = docState(TABLE, [
    keymap.of([
      {
        key: 'Tab',
        run: (): boolean => {
          competitorRan = true;
          return true;
        },
      },
    ]),
  ]);

  const tabs = edit
    .facet(keymap)
    .flat()
    .filter((binding) => binding.key === 'Tab' || binding.key === 'Shift-Tab');
  assert.equal(tabs.length, 3, `编辑态该有 3 条 Tab（我们两条 + 竞争一条），实际 ${tabs.length}`);

  const first = tabs[0];
  assert.notEqual(first, undefined, '前置：至少有第一条 Tab');
  if (first === undefined) {
    return;
  }
  // ⚠️ 判据必须是**函数身份**，不能只比 `key === 'Tab'`：竞争绑定那条的 key 也是
  // `Tab`，只比 key 的话 `Prec.low` 这一突变照样绿（这正是突变验证第一轮抓出来的
  // 那个"没牙的断言"）。要问的是"**排在第一条的是不是我们的那一条**"。
  const ourRunSet = new Set(
    EditorState.create({ doc: TABLE, extensions: [tableNavigation()] })
      .facet(keymap)
      .flat()
      .map((binding) => binding.run),
  );
  assert.ok(
    ourRunSet.has(first.run),
    'facet 里第一条 Tab 不是我们的那两条之一（`Prec.high` 是不是被改成 `Prec.low` 或不包了？）',
  );
  assert.equal(
    competitorRan,
    false,
    '前置：这里只是**读 facet 顺序**，谁都不该真的跑过 —— 这条用例不该执行任何绑定',
  );

  // 反向：竞争那条**确实在** facet 里（否则上面那句"我们的在前"可能只是因为
  // 竞争绑定根本没装进去 —— 那样这条用例什么都没证明）。
  //
  // ⚠️ 比的是 `run` 的**函数身份**，不是 binding 对象：`keymap.of(specs)` 里的
  // spec 是每次调用新造的对象字面量，两次 `tableNavigation()` 的 binding 对象不同
  // 但 `run` 是同一个模块级单例（`tabCommand` 那段注里的第 1 条理由）。
  assert.equal(ourRunSet.size, 2, '前置：我们那两条的 run 应当是两个不同的函数');
  assert.equal(
    tabs.filter((binding) => !ourRunSet.has(binding.run)).length,
    1,
    '竞争绑定必须真的装进了 facet（否则这条用例是假绿）',
  );
});

// ---------------------------------------------------------------------------
// `resolveTab`：不归我们管的时候
// ---------------------------------------------------------------------------

test('⚠️ 光标不在表里 ⇒ `pass`（不许顺手替用户决定编辑器外的事）', () => {
  const source = 'para\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntail\n';

  assert.deepEqual(tabAt(source, 0, 'forward'), { kind: 'pass' }, '普通段落里按 Tab 不该被接管');
  assert.deepEqual(tabAt(source, 2, 'forward'), { kind: 'pass' }, '段落末尾也不该');
  assert.deepEqual(
    tabAt(source, source.indexOf('tail'), 'forward'),
    { kind: 'pass' },
    '表**后面**的段落也不该（表前表后两边都要试）',
  );
});

test('⚠️ 光标在**分隔行**上、或在行的 `\\n` 上 ⇒ `pass`（那两处不属于任何格）', () => {
  const source = TABLE;
  const table = tableAt(treeOf(source), 0);
  assert.notEqual(table, null, '前置：源码里有一张表');
  if (table === null) {
    return;
  }

  // 分隔行：`| --- | --- |` 是 `Table` 的直接子节点、不在任何行里（`table.ts` 文件头第二条）。
  const delimiterAt = source.indexOf('---');
  assert.ok(delimiterAt > 0, '前置：语料里确实有分隔行');
  assert.deepEqual(
    tabAt(source, delimiterAt, 'forward'),
    { kind: 'pass' },
    '分隔行上按 Tab 不该跳（那儿没有"当前格"，也就无所谓"下一格"）',
  );

  // 行的 `\n`：行的判据是**半开** `[from, to)`，而 `row.to` 正好落在换行符上
  // ⇒ 这一位不属于任何行（`rowAt` 的注里写着）。
  const headerEnd = source.indexOf('\n');
  assert.equal(source[headerEnd], '\n', '前置：这一位确实是表头行那个换行');
  assert.deepEqual(
    tabAt(source, headerEnd, 'forward'),
    { kind: 'pass' },
    '表头行的 `\\n` 上按 Tab 不该跳（半开区间的后果）',
  );
});

// ---------------------------------------------------------------------------
// `resolveTab`：跳一格
// ---------------------------------------------------------------------------

test('⚠️ 行内往右：选中的是**下一格的内容**（不是光标、不是整行）', () => {
  const source = TABLE;

  assertPicked(tabAt(source, source.indexOf('a'), 'forward'), source, 'b', '表头第一格 → 第二格');
  assertPicked(tabAt(source, source.indexOf('1'), 'forward'), source, '2', '表体第一格 → 第二格');

  // ⚠️ 光标停在本行最后一格的内容**之后**（`offset === cell.to`）时，归属仍是**本格**
  // （`cellAtOffset` 那条"归左"）—— 于是 Tab 往右走**一格**，不是跳掉一格。
  // 这是"归左"这个取舍在导航上的**唯一**后果，所以在这里钉一条。
  const justAfterA = source.indexOf('a') + 1;
  assertPicked(
    tabAt(source, justAfterA, 'forward'),
    source,
    'b',
    '光标在 `a` 之后（offset === cell.to）时不该跳掉一格',
  );
});

test('⚠️ 行尾跨行：最后一格往右是**下一行第一格**', () => {
  const source = TABLE;
  assertPicked(tabAt(source, source.indexOf('b'), 'forward'), source, '1', '表头末格 → 表体首格');
});

test('⚠️ 表尾往右 ⇒ **出表**，且落点是 `range.to + 1`（差一位用户就会把表写坏）', () => {
  const source = TABLE;
  const table = tableAt(treeOf(source), 0);
  assert.notEqual(table, null, '前置：源码里有一张表');
  if (table === null) {
    return;
  }

  // ⚠️ 先把那条**上游事实**钉在断言里：`Table.to` 就是最后一行那个 `\n`。
  // 它是"为什么必须 `+1`"的全部理由。`table.test.ts` 里也有一条，两处都钉是刻意的
  // —— 这里的断言**依赖**它，而跨包的依赖不能只靠对面一条用例。
  assert.equal(source[table.to], '\n', `前置变了：Table.to=${table.to} 处不是换行`);

  const offset = assertLeft(
    tabAt(source, source.lastIndexOf('2'), 'forward'),
    '表体末格往右',
  );
  assert.equal(offset, table.to + 1, '出表落点必须是下一行行首（`+1`），不是那个换行本身');
  assert.equal(offset, source.length, '（这张语料恰好以表收尾 ⇒ 落点就是文末）');

  // ⚠️ 再补一条**表后面还有内容**的语料。理由具体：上面那张表以表收尾，
  // 于是 `+1` 与 `+2` 都会被 `clampOffset` 夹到同一个落点（文末）——
  // **"跳过一整行"那个突变在那条语料上是看不出来的**。要看得见，就得让表后面
  // 真有东西可跳。
  const withTail = '| a | b |\n| --- | --- |\n| 1 | 2 |\n\ntail\n';
  const tailTable = tableAt(treeOf(withTail), 0);
  assert.notEqual(tailTable, null, '前置：语料里有表');
  if (tailTable === null) {
    return;
  }
  const tailOffset = assertLeft(tabAt(withTail, withTail.lastIndexOf('2'), 'forward'), '表后有内容时出表');
  assert.equal(tailOffset, tailTable.to + 1, '落点必须是**紧邻**的下一行行首（不是跳过一整行）');
  assert.equal(withTail[tailOffset], '\n', '这一位正好是表后那个空行的换行 ⇒ 光标在空行上');
  assert.equal(withTail[tailOffset + 1], 't', '再往后一位就进了 `tail` 那一行（所以 `+2` 会落错地方）');

  // ⚠️ **反向**：这一位必须**不属于任何格**。不然"出表"只是名义上的 ——
  // 用户接着打字仍然会被追加进表格最后一行（那正是要避免的那个静默故障）。
  const cells = cellsOf(source);
  assert.equal(cellAtOffset(cells, offset), null, '出表落点必须不属于任何格');
  assert.equal(source[offset] === '|', false, '落点也不该还是表格的竖线');
});

test('⚠️ 表头第一格往左 ⇒ **出表**，落点是 `range.from - 1`（上一行的行尾）', () => {
  const source = 'para\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  // ⚠️ 表的起点不是 0（前面有 `para`），所以**不能**用 `tableAt(tree, 0)` ——
  // 那是"偏移 0 落在哪张表里"，而 0 落在第一段里，答案必须是 `null`。
  const table = tableAt(treeOf(source), source.indexOf('|'));
  assert.notEqual(table, null, '前置：源码里有一张表');
  if (table === null) {
    return;
  }
  assert.notEqual(table.from, 0, '前置：表前面确实有内容，`-1` 才落得进文档');

  // ⚠️ 锚点必须是**表里**那个 `a`：`source.indexOf('a')` 会命中 `para` 里的那个
  // （`'para'` 的第 2 个字符），于是光标根本不在表里、`resolveTab` 正确地交回 `pass`
  // —— 那样这条用例红得毫无意义（而且很容易被误读成"往左出表坏了"）。
  const aAt = source.indexOf('| a |') + 2;
  assert.equal(source[aAt], 'a', '前置：这个锚点确实是表格第一格的 `a`');

  const offset = assertLeft(tabAt(source, aAt, 'backward'), '表头首格往左');
  assert.equal(offset, table.from - 1, '往左出表的落点是表首前一位');
  assert.equal(source[offset], '\n', '这一位正好是上一行那个换行 ⇒ 光标停在上一行行尾，可以接着打字');
});

test('⚠️ 出表的落点要**夹取**：表在文首 / 表在文末没有收尾换行 / `docLength` 是 NaN', () => {
  // 三个边界：
  //  * 表是文档开头 ⇒ `range.from - 1` 是 `-1`，必须夹到 0（夹不到就是非法光标）；
  //  * 表是文末且**没有**收尾换行 ⇒ `range.to + 1` 超出 `doc.length`，必须夹回去；
  //  * `docLength` 不是有限数 ⇒ 不许把 `NaN` 放出去。
  //
  // ⚠️ 这一层**该**夹取，与 `md-editor` 里"坐标越界一律 `out-of-range`、不夹取"
  // 方向相反：夹取只影响"光标停在哪儿"、不改任何字节；**只有写操作才配得上"不夹取"**。
  const atStart = '| a |\n| --- |\n| 1 |\n';
  assert.equal(
    assertLeft(tabAt(atStart, atStart.indexOf('a'), 'backward'), '表在文首时往左'),
    0,
    '表在文首时往左出表必须夹到 0',
  );

  const noTrailingNewline = '| a |\n| --- |\n| 1 |';
  const state = docState(noTrailingNewline);
  const forward = resolveTab({
    root: treeOf(noTrailingNewline),
    offset: noTrailingNewline.lastIndexOf('1'),
    direction: 'forward',
    docLength: state.doc.length,
  });
  const offset = assertLeft(forward, '表尾（无收尾换行）往右');
  assert.equal(offset, state.doc.length, `落点必须夹进文档（实际 ${offset}，长度 ${state.doc.length}）`);
  assert.ok(offset <= state.doc.length, '落点绝不能超出文档长度 —— 那会是一个非法 selection');

  // 负的 `docLength` 同样是外来的非法输入：夹取之后落点必须是 0（不许出现负光标）。
  const negative = resolveTab({
    root: treeOf(atStart),
    offset: atStart.indexOf('a'),
    direction: 'backward',
    docLength: -5,
  });
  assert.equal(assertLeft(negative, '负 `docLength` 时'), 0, '负长度也要夹到 0');

  // ⚠️ 非有限值**挡在入口**（常驻规则：`Math.min(Math.max(NaN, 0), n)` 还是 `NaN`）。
  const weird = resolveTab({
    root: treeOf(atStart),
    offset: atStart.indexOf('a'),
    direction: 'backward',
    docLength: Number.NaN,
  });
  const weirdOffset = assertLeft(weird, '非法 `docLength` 时');
  assert.ok(Number.isFinite(weirdOffset), `落点必须是有限数，实际 ${String(weirdOffset)}`);
});

// ---------------------------------------------------------------------------
// 整条链子：一路走到底
// ---------------------------------------------------------------------------

test('⚠️ 从第一格一路 Tab 到出表：走过的格**正好**是全部格，不多不少', () => {
  // 这条是"链子"级判据：单看一格一跳都绿、连起来却漏一格或绕回表头的实现
  // （比如出表之后下一跳又命中同一张表）只有它会红。
  const source = '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n';
  const cells = cellsOf(source);
  const refs = refsOf(cells);
  assert.equal(refs.length, 6, `前置：这张表该有 6 格，实际 ${refs.length} 格`);
  const expected = refs.map((ref) => textOfCell(cells, source, ref, '枚举') );

  // 起点 = 第一格的内容开头。
  const first = refs[0];
  assert.notEqual(first, undefined, '前置：有第一格');
  if (first === undefined) {
    return;
  }
  const firstLookup = cellAt(cells, first);
  assert.equal(firstLookup.kind, 'cell', '前置：第一格是真格');
  if (firstLookup.kind !== 'cell') {
    return;
  }

  const walked: string[] = [];
  let offset = firstLookup.range.from;
  let leftTable = false;
  let steps = 0;
  for (; steps < 50; steps += 1) {
    const here = cellAtOffset(cells, offset);
    assert.notEqual(here, null, `第 ${steps} 步：落点 ${offset} 竟然不在任何格里`);
    if (here === null) {
      break;
    }
    walked.push(textOfCell(cells, source, here, `第 ${steps} 步`));

    const target = tabAt(source, offset, 'forward');
    if (target.kind === 'leave') {
      leftTable = true;
      break;
    }
    assert.equal(target.kind, 'cell', `第 ${steps} 步：应当跳到下一格，实际 ${target.kind}`);
    if (target.kind !== 'cell') {
      break;
    }
    offset = target.range.from;
  }

  assert.ok(steps < 50, '步数没收敛 —— 跳转绕回来了（Tab 在表里死循环）');
  assert.deepEqual(walked, expected, '一路 Tab 走过的格与"全部格"必须逐项相同');
  assert.equal(leftTable, true, '走完最后一格之后必须出表，而不是停在格上');
});

test('⚠️ Shift+Tab 是 Tab 的逆：从最后一格一路往回走到表头第一格', () => {
  const source = TABLE;
  const walked: string[] = [];
  let offset = source.lastIndexOf('2');
  let leftTable = false;

  for (let steps = 0; steps < 20; steps += 1) {
    const target = tabAt(source, offset, 'backward');
    if (target.kind === 'leave') {
      leftTable = true;
      break;
    }
    assert.equal(target.kind, 'cell', `往回走第 ${steps} 步应当选中一格，实际 ${target.kind}`);
    if (target.kind !== 'cell') {
      break;
    }
    walked.push(source.slice(target.range.from, target.range.to));
    offset = target.range.from;
  }

  assert.deepEqual(walked, ['1', 'b', 'a'], '往回走应当依次经过 1 → b → a');
  assert.equal(leftTable, true, '走到表头第一格之后再往左必须出表');
});

// ---------------------------------------------------------------------------
// 两种"空的格"
// ---------------------------------------------------------------------------

test('⚠️ 空格的格：选中范围是**空格**或**零宽**，绝不把竖线选进来', () => {
  // ⚠️ 两种空的格**不是同一种宽度**（`table.test.ts` 里有对照与实测的语法树）：
  //  * `| a |  | c |` 的第 1 格：两根竖线之间有两格空格 ⇒ 推导出的区间**宽两格**；
  //  * `| a || c |` 的第 1 格：两根竖线**相邻** ⇒ 推导出的区间**零宽**（`[5,5)`）。
  // 两者 lezer 都**不发** `TableCell` 节点（区间来自"相邻竖线之间"那段推导）。
  // 无论哪种，都不该让"选中一格"变成一个奇怪的选取（比如把竖线也选中了）——
  // 那样用户接着打字会**把表写坏**。
  const blank = '| a |  | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n';
  const blankTarget = tabAt(blank, blank.indexOf('a'), 'forward');
  assert.equal(blankTarget.kind, 'cell', '跳到全空格格');
  if (blankTarget.kind === 'cell') {
    const picked = blank.slice(blankTarget.range.from, blankTarget.range.to);
    assert.equal(picked.trim(), '', `选的必须是空格，实际 ${JSON.stringify(picked)}`);
    assert.equal(picked.includes('|'), false, '绝不能把竖线选进来');
  }

  const zero = '| a || c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n';
  const zeroTarget = tabAt(zero, zero.indexOf('a'), 'forward');
  assert.equal(zeroTarget.kind, 'cell', '跳到零宽格');
  if (zeroTarget.kind === 'cell') {
    assert.equal(zeroTarget.range.from, zeroTarget.range.to, '零宽格的选中范围该是零宽');
    assert.equal(zero[zeroTarget.range.from], '|', '前置：零宽格那个位置正好是第二根竖线');
  }
});

test('⚠️ 两张表互不干扰：在第二张表里按 Tab 不会跑到第一张表去', () => {
  const source = '| a |\n| --- |\n| 1 |\n\ntext\n\n| b |\n| --- |\n| 2 |\n';
  assertPicked(
    tabAt(source, source.lastIndexOf('2'), 'backward'),
    source,
    'b',
    '第二张表的表体格往左应当是它自己的表头格',
  );
});
