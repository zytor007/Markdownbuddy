/**
 * 增量解析的位置映射（`incremental/change.ts`）—— T14 ② 的第一块，2026-10-27。
 *
 * ## 这一层只回答"位置"，不回答"树"
 *
 * 判据刻意**不去断言**"这块的树变没变" —— 那不是这一层能知道的
 * （`block-isolation.test.ts` 实测：412 块里 22 块的切片渲染与全文不同，
 * 而它们的字节一个字都没变）。这里断的是三件位置上的事：
 * **哪些旧块的字节被碰过**、**每个区间挪到哪了**、**有没有块看不见的改动**。
 *
 * ## 为什么"洞"要单独一条判据，而且是最长的一条
 *
 * 段落之间的**空行不属于任何块**（实测：`甲\n\n见 [k]\n` 的区间是
 * `[{0,2},{3,9}]`，中间的 `\n` 谁也不管）。而**加一条链接引用定义最常写的地方
 * 正是那个空行**。于是最常见的一类编辑，`touched` 是**空的**，而下一个段落的
 * 链接真的变了。
 *
 * 那条用例（"洞里的改动没碰到任何块，而下一个块的树真的变了"）是本文件的
 * **脑子**：它同时钉住三件事 —— ①`touched` 空 ≠ 没事；②未触碰块的**字节逐字
 * 相同**（所以"比对文字"这种缓存校验抓不住它）；③`hole` 这一列不是装饰。
 *
 * ## 一条实测前提，不是推理
 *
 * "链接引用定义**不能打断段落**"（`甲\n[k]: http://b\n乙` 是一个段落）——
 * 这条决定了"块内的编辑造不出定义"，于是定义只可能出现在**块边界**上，
 * 于是 `hole` 才是有意义的报警口径。它是 markdown-it 的实测行为，
 * 不是 CommonMark 读出来的信心，所以单独一条判据钉着。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BlockRange } from '../block.ts';
import { renderHtml } from '../html.ts';
import { renderDocument } from '../render.ts';
import { mapChange, shiftPosition, SourceChangeError } from './change.ts';

/** 一份 Markdown 的顶层块区间（与 `Block.range` 同一列，同一个来源）。 */
function ranges(markdown: string): readonly (BlockRange | null)[] {
  return renderDocument(markdown).blockRanges;
}

// ── 入参守卫 ────────────────────────────────────────────────────────────

test('⚠️ 入参不合法当场抛，不静默夹取', () => {
  // 夹取会把"上游算错了"压成静默 —— 而这个项目里静默的偏移错位，
  // 症状是"点这个块、跳到另一个块"，没有任何报错。
  assert.throws(
    () => shiftPosition(0, { from: 5, to: 2, insertedLength: 0 }),
    { name: 'SourceChangeError', message: /from \(5\) 不能大于 to \(2\)/ },
  );
  assert.throws(
    () => mapChange([], { from: -1, to: 0, insertedLength: 0 }),
    { name: 'SourceChangeError', message: /from 必须是非负整数/ },
  );
  assert.throws(
    () => mapChange([], { from: 0, to: 0, insertedLength: 1.5 }),
    { name: 'SourceChangeError', message: /insertedLength 必须是非负整数/ },
  );
  assert.throws(
    () => shiftPosition(0.5, { from: 0, to: 0, insertedLength: 1 }),
    { name: 'SourceChangeError', message: /位置必须是非负整数/ },
  );
  assert.ok(new SourceChangeError('x') instanceof Error);
});

// ── shiftPosition：三分支 ───────────────────────────────────────────────

test('shiftPosition：之前不动 / 区间内是 null / 之后整体平移', () => {
  const change = { from: 10, to: 12, insertedLength: 5 }; // delta = +3
  assert.equal(shiftPosition(9, change), 9, '变更点之前的位置不该动');
  assert.equal(shiftPosition(10, change), null, '被替换掉的那个字没了 —— 不是钳到边界');
  assert.equal(shiftPosition(11, change), null);
  assert.equal(shiftPosition(12, change), 15, '`to` 是半开区间的右端点，属于"后面"');
  assert.equal(shiftPosition(100, change), 103);
});

test('shiftPosition：纯插入时插入点上的偏移**跟着内容走**（不是"光标别动"）', () => {
  const change = { from: 10, to: 10, insertedLength: 4 };
  assert.equal(shiftPosition(9, change), 9);
  assert.equal(
    shiftPosition(10, change),
    14,
    '旧位置 10 上原本那个字被推到插入文本**之后** —— 这是内容的语义',
  );
  assert.equal(shiftPosition(11, change), 15);
});

test('⚠️ 偏移是 UTF-16 码元，不是字节：一个 emoji 就差 2', () => {
  const markdown = '😀😀\n\n正文\n';
  const [first] = ranges(markdown);
  assert.ok(first !== null && first !== undefined);
  // 用 slice 断言而不是断言数字：按字节算的实现会给出 8，而 slice 出来会多一个 `\n`。
  assert.equal(markdown.slice(first.from, first.to), '😀😀\n');
  assert.equal(markdown.length, 9, '码元口径：两个 emoji 是 4，不是 8');
  assert.equal(
    Buffer.byteLength(markdown, 'utf8'),
    17,
    '字节口径差 8（每个 emoji 4 字节 vs 2 码元）—— 用错了就整体错位',
  );
});

// ── mapChange：碰到的范围 ───────────────────────────────────────────────

test('mapChange：块内的替换只碰那一块，后面的块整体平移', () => {
  const markdown = '甲\n\n乙\n\n丙\n';
  const before = ranges(markdown);
  assert.deepEqual(before, [{ from: 0, to: 2 }, { from: 3, to: 5 }, { from: 6, to: 8 }]);

  const map = mapChange(before, { from: 3, to: 4, insertedLength: 3 }); // delta = +2
  assert.deepEqual(map.touched, [1]);
  assert.deepEqual(map.unknown, []);
  assert.equal(map.delta, 2);
  assert.equal(map.hole, false);
  assert.deepEqual(map.shifted, [{ from: 0, to: 2 }, null, { from: 8, to: 10 }]);
  assert.equal(map.shifted[0], before[0], '没动的那一块原样返回，不新建对象');
});

test('mapChange：跨块的删除把中间几块一起碰到', () => {
  const before = ranges('甲\n\n乙\n\n丙\n');
  const map = mapChange(before, { from: 2, to: 7, insertedLength: 0 }); // delta = -5
  assert.deepEqual(map.touched, [1, 2], '两端都落在块里 ⇒ 两块都算碰到');
  assert.equal(map.delta, -5);
  assert.deepEqual(map.shifted, [{ from: 0, to: 2 }, null, null]);
});

test('⚠️ 零长插入正好落在块边界上 ⇒ **两侧**都算碰到', () => {
  // `# A\n正文\n` 的两个块紧挨着（[0,4) 与 [4,7)），中间没有洞。
  const before = ranges('# A\n正文\n');
  assert.deepEqual(before, [{ from: 0, to: 4 }, { from: 4, to: 7 }]);

  // 在 4 上插两行 —— 可能把标题后面那段劈成两段，也可能并成一段，
  // 这一层判断不了是哪一种 ⇒ 两边都报。漏报的代价是"树没跟着变"。
  const map = mapChange(before, { from: 4, to: 4, insertedLength: 2 });
  assert.deepEqual(map.touched, [0, 1]);
  assert.equal(map.hole, false);
});

test('零长插入落在块中间时只碰那一块', () => {
  const before = ranges('甲\n\n乙\n\n丙\n');
  const map = mapChange(before, { from: 4, to: 4, insertedLength: 1 });
  assert.deepEqual(map.touched, [1], '块 1 的区间是 [3,5)，4 在它里面');
});

test('文档开头 / 末尾的插入分别碰到第一块 / 最后一块', () => {
  const markdown = '甲\n\n乙\n';
  const before = ranges(markdown);
  assert.deepEqual(mapChange(before, { from: 0, to: 0, insertedLength: 2 }).touched, [0]);
  assert.deepEqual(
    mapChange(before, { from: markdown.length, to: markdown.length, insertedLength: 2 }).touched,
    [1],
  );
});

// ── 洞：本文件的脑子 ────────────────────────────────────────────────────

test('⚠️ 改动整个落在洞里 ⇒ touched 为空、hole 为真', () => {
  const before = ranges('甲\n\n见 [k]\n');
  assert.deepEqual(before, [{ from: 0, to: 2 }, { from: 3, to: 9 }]);

  // 把中间那个空行换掉：两侧的块一个都没被"碰到"。
  const map = mapChange(before, { from: 2, to: 3, insertedLength: 15 });
  assert.deepEqual(map.touched, [], '空行不属于任何块 —— 两侧都不 touched');
  assert.deepEqual(map.unknown, []);
  assert.equal(map.hole, true, '`hole` 就是为这件事存在的');
});

test('⚠️⚠️ 实测：洞里的改动没碰到任何块，而下一个块的**渲染树真的变了**', () => {
  const before = '甲\n\n见 [k]\n';
  const inserted = '\n[k]: http://b\n';
  const after = before.slice(0, 2) + inserted + before.slice(3);

  const map = mapChange(ranges(before), { from: 2, to: 3, insertedLength: inserted.length });
  assert.deepEqual(map.touched, []);
  assert.equal(map.hole, true);

  // ① 未触碰块的新区间是算得出来的，而且**切出来的字节与旧的一模一样**。
  const oldRange = ranges(before)[1];
  const newRange = map.shifted[1];
  assert.ok(oldRange !== null && oldRange !== undefined);
  assert.ok(newRange !== null && newRange !== undefined);
  assert.equal(after.slice(newRange.from, newRange.to), before.slice(oldRange.from, oldRange.to));

  // ② 而它的树变了：`[k]` 从字面文本变成了链接。
  //    ⇒ "比对文字"这种省事的缓存校验，在这一类改动上**永远是绿的**。
  assert.doesNotMatch(renderHtml(before), /<a /);
  assert.match(renderHtml(before), /见 \[k\]/);
  assert.match(renderHtml(after), /见 <a href="http:\/\/b"/);
});

test('实测前提：链接引用定义**不能打断段落** ⇒ 定义只可能出现在块边界上', () => {
  const markdown = '甲\n[k]: http://b\n乙\n\n见 [k]\n';
  // 中间那一行没被当成定义，而是段落里的一行 —— 于是 `http://b` 被自动链接。
  assert.match(renderHtml(markdown), /甲\n\[k\]: <a href="http:\/\/b"/);
  assert.equal(renderDocument(markdown).nodes.length, 2, '一个段落 + 一个段落');
  // ⇒ 块内的编辑造不出定义；定义只能写在**块与块之间**（洞）上。
  //   这就是 `hole` 必须是独立一列、而不是"touched 为空就没事"的原因。
});

// ── 三个"看起来没事" ────────────────────────────────────────────────────

test('真空操作（from === to 且不插东西）⇒ 唯一可以什么都不做的情形', () => {
  const before = ranges('甲\n\n乙\n');
  const map = mapChange(before, { from: 2, to: 2, insertedLength: 0 });
  assert.deepEqual(map.touched, []);
  assert.equal(map.hole, false, '没变就是没变 —— 这里才允许短路');
  assert.equal(map.delta, 0);
  assert.deepEqual(map.shifted, before);
  assert.equal(map.shifted[0], before[0], 'delta 为 0 时连对象都不新建');
});

test('⚠️ 等长替换：delta 是 0，但确实变了（不能拿 delta 当"有没有变"）', () => {
  const before = ranges('甲\n\n乙\n');
  const map = mapChange(before, { from: 3, to: 4, insertedLength: 1 });
  assert.equal(map.delta, 0);
  assert.deepEqual(map.touched, [1], '`乙` 换成一个同长的字 —— 位置没动，内容变了');
  assert.equal(map.hole, false);
});

test('⚠️ `range === null` 进 unknown：既不进 touched，也不猜一个区间', () => {
  const before = ranges('甲[^a]\n\n[^a]: 注\n');
  assert.deepEqual(before, [{ from: 0, to: 6 }, null], '脚注区的 map 是 null（拼出来的）');

  const map = mapChange(before, { from: 0, to: 1, insertedLength: 1 });
  assert.deepEqual(map.touched, [0]);
  assert.deepEqual(map.unknown, [1], '不知道 ≠ 没变 —— 单独一列，别并进 touched');
  assert.equal(map.shifted[1], null);
  assert.equal(map.hole, false, '有块被碰到时 hole 为假，哪怕还有块是 unknown');
});

test('整份文档没有块（只有定义 / 空文档）⇒ 任何改动都是 hole', () => {
  assert.deepEqual(ranges('[k]: http://a\n'), [], '只有定义时 blockRanges 是空数组');
  const map = mapChange([], { from: 5, to: 6, insertedLength: 1 });
  assert.deepEqual(map.touched, []);
  assert.deepEqual(map.unknown, []);
  assert.equal(map.hole, true, '一个块都没有，改动当然没人看得见');
});

test('⚠️ 洞里的改动 + 还有块区间未知 ⇒ `hole` 仍然为真（两件事分开报）', () => {
  const before = ranges('甲[^a]\n\n[^a]: 注\n');
  assert.deepEqual(before, [{ from: 0, to: 6 }, null]);

  // 改脚注定义里的那个字（下标 13 是 `注`）：块 0 的区间到 6 就结束了，碰不到；
  // 块 1（脚注区）的区间**未知**。
  const map = mapChange(before, { from: 13, to: 14, insertedLength: 1 });
  assert.deepEqual(map.touched, []);
  assert.deepEqual(map.unknown, [1]);
  assert.equal(
    map.hole,
    true,
    '`hole` 说的是"**已知区间**的块都没碰到" —— 写成"且 unknown 为空"的话，' +
      '脚注文档里改定义就既不报警、也不进 touched，彻底静默',
  );
});

// ── 契约：两处口径必须对得上 ────────────────────────────────────────────

test('契约：shifted 与入参等长、touched/unknown 升序无重复、且与 shiftPosition 一致', () => {
  const before = ranges('甲\n\n乙\n\n丙\n\n丁\n');
  const change = { from: 4, to: 7, insertedLength: 3 }; // delta = 0
  const map = mapChange(before, change);

  assert.equal(map.shifted.length, before.length);
  assert.deepEqual(map.touched, [...map.touched].sort((left, right) => left - right));
  assert.equal(new Set(map.touched).size, map.touched.length, 'touched 不许有重复');
  assert.deepEqual(map.unknown, []);

  // `shiftPosition` 与 `shifted` 是**同一件事的两种问法**（一个是单点、一个是整列）。
  // 两处各算一遍就会分叉，而分叉的症状是"锚点落在块外面一两个字符"，不报错。
  before.forEach((range, index) => {
    if (range === null || map.touched.includes(index)) return;
    assert.equal(
      shiftPosition(range.from, change),
      map.shifted[index]?.from,
      `第 ${index} 块的起点，两处算得不一样`,
    );
  });
});
