/**
 * `shell/diff.ts` 的测试。
 *
 * ## 这一层为什么值得写这么细
 *
 * diff 的每一种错法**都不报错**，只是让用户看到一份错的改动说明 ——
 * 而用户看它的场景恰恰是"我不确定 AI 到底改了什么"。错的说明比没有说明更糟。
 *
 * 逐条钉住的东西：
 *
 * | 判据 | 写错的症状 |
 * |---|---|
 * | 公共前后缀的裁剪边界 | `"a"` 与 `"aa"` 会被算成"只多一行"（数重了） |
 * | `change` 段里 del 在 add 之前 | 同一处改动在视觉上被切成两半 |
 * | `coarse` 如实上报 | 整篇重写被显示成一份看起来正常的 diff |
 * | 末尾换行算一行 | `"a"` 与 `"a\n"` 被判成相同，而它们的字节不同 |
 *
 * ## 关于"降级"那条用例
 *
 * 它刻意造出**刚好超过**阈值的输入（2001 × 2001 行）。降级路径一旦不走，
 * 那份输入会去跑 400 万格的 DP —— 用例会变慢，但**不会失败**。
 * 所以断言里同时钉了 `coarse` 与"没有走 DP 的痕迹"（hunks 只有一段）。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { diffLines, type DiffHunk, type LineDiff } from './diff.ts';

/** 把差异压成"每段一行摘要"，便于一眼看出形状。 */
function shapeOf(diff: LineDiff): string[] {
  return diff.hunks.map((hunk: DiffHunk) =>
    hunk.kind === 'equal'
      ? `= ${hunk.lines.map((line) => line.text).join('|')}`
      : `~ ${hunk.lines.map((line) => `${line.kind === 'del' ? '-' : '+'}${line.text}`).join('|')}`,
  );
}

// ---------------------------------------------------------------------------
// 没有差异
// ---------------------------------------------------------------------------

test('两份相同的文本 —— identical，且没有任何改动段', () => {
  const diff = diffLines('a\nb\nc', 'a\nb\nc');

  assert.equal(diff.identical, true);
  assert.equal(diff.coarse, false);
  assert.deepEqual(diff.stat, { added: 0, removed: 0 });
  assert.equal(
    diff.hunks.some((hunk) => hunk.kind === 'change'),
    false,
  );
});

test('两份空文本也算相同 —— 空文件是常态，不该被当成"改过"', () => {
  const diff = diffLines('', '');

  assert.equal(diff.identical, true);
  assert.deepEqual(diff.stat, { added: 0, removed: 0 });
});

// ---------------------------------------------------------------------------
// 纯增 / 纯删
// ---------------------------------------------------------------------------

test('从空到有内容 —— 全是新增，一行都不删', () => {
  const diff = diffLines('', 'a\nb');

  assert.equal(diff.identical, false);
  assert.deepEqual(diff.stat, { added: 2, removed: 0 });
  assert.deepEqual(shapeOf(diff), ['~ +a|+b']);
});

test('从有内容到空 —— 全是删除', () => {
  const diff = diffLines('a\nb', '');

  assert.deepEqual(diff.stat, { added: 0, removed: 2 });
  assert.deepEqual(shapeOf(diff), ['~ -a|-b']);
});

test('末尾追加一行 —— 前面那段仍然是上下文', () => {
  const diff = diffLines('a\nb', 'a\nb\nc');

  assert.deepEqual(shapeOf(diff), ['= a|b', '~ +c']);
  assert.deepEqual(diff.stat, { added: 1, removed: 0 });
});

// ---------------------------------------------------------------------------
// 中间改动
// ---------------------------------------------------------------------------

test('中间改一行 —— 一对减号加号，两侧是上下文', () => {
  const diff = diffLines('a\nb\nc', 'a\nx\nc');

  assert.deepEqual(shapeOf(diff), ['= a', '~ -b|+x', '= c']);
  assert.deepEqual(diff.stat, { added: 1, removed: 1 });
});

test('中间删一行 —— 改动段里只有减号', () => {
  const diff = diffLines('a\nb\nc', 'a\nc');

  assert.deepEqual(shapeOf(diff), ['= a', '~ -b', '= c']);
  assert.deepEqual(diff.stat, { added: 0, removed: 1 });
});

test('改动段里永远是先减后加 —— 不许交错', () => {
  // 这一份输入会让朴素的 LCS 回溯产出 `del, add, del, add`。
  const diff = diffLines('a\nb\nc\nd', 'a\nx\ny\nd');

  assert.deepEqual(shapeOf(diff), ['= a', '~ -b|-c|+x|+y', '= d']);
});

test('两行互换 —— LCS 的平局要按"先删后加"解开', () => {
  // `a\nb` 与 `b\na` 的最长公共子序列长度是 1，而它有**两条**同样长的路：
  // 留下 `a`（删 b、末尾加 b）或留下 `b`（删 a、开头加 a）。
  //
  // 回溯在长度相等时选哪一边，决定了用户看到的是"b 挪到了后面"还是
  // "a 挪到了前面" —— 两份都对，但平局必须有一个**定死的方向**，
  // 否则同一份改动在两个版本之间会翻个面。
  const diff = diffLines('a\nb', 'b\na');

  assert.deepEqual(shapeOf(diff), ['~ -a', '= b', '~ +a']);
});

test('两处相隔的改动 —— 被中间的上下文切成两个改动段', () => {
  const diff = diffLines('1\n2\n3\n4\n5', '1\nX\n3\n4\nY');

  assert.deepEqual(shapeOf(diff), ['= 1', '~ -2|+X', '= 3|4', '~ -5|+Y']);
});

test('整篇重写 —— 一段里全是减号再加号', () => {
  const diff = diffLines('a\nb', 'c\nd');

  assert.deepEqual(shapeOf(diff), ['~ -a|-b|+c|+d']);
  assert.deepEqual(diff.stat, { added: 2, removed: 2 });
});

// ---------------------------------------------------------------------------
// 末尾换行：如实算一行
// ---------------------------------------------------------------------------

test('末尾多一个换行 —— 算新增一个空行，不是"没变"', () => {
  const diff = diffLines('a', 'a\n');

  assert.equal(diff.identical, false);
  assert.deepEqual(shapeOf(diff), ['= a', '~ +']);
  assert.deepEqual(diff.stat, { added: 1, removed: 0 });
});

test('末尾少一个换行 —— 反过来算删掉一个空行', () => {
  const diff = diffLines('a\n', 'a');

  assert.deepEqual(shapeOf(diff), ['= a', '~ -']);
  assert.deepEqual(diff.stat, { added: 0, removed: 1 });
});

// ---------------------------------------------------------------------------
// 大文件：降级
// ---------------------------------------------------------------------------

/** 造一份 `count` 行的文本，每行都带 `tag` —— 两份不同 tag 的文本没有任何公共行。 */
function linesOf(count: number, tag: string): string {
  return Array.from({ length: count }, (_, index) => `${tag}${index}`).join('\n');
}

test('超过阈值就降级，并且如实上报 coarse', () => {
  // 2001 × 2001 = 4,004,001 > 4,000,000 —— 刚过阈值。
  const diff = diffLines(linesOf(2001, 'old'), linesOf(2001, 'new'));

  assert.equal(diff.coarse, true, '这一份输入必须走降级路径');
  assert.equal(diff.identical, false);
  assert.equal(diff.hunks.length, 1, '降级后只有一段 —— 没有任何行能被当成上下文');
  assert.deepEqual(diff.stat, { added: 2001, removed: 2001 });

  // 降级段里**先全部删、再全部加** —— 与精确路径同一条规矩。
  // 少了这几行，"降级分支把两个 map 的顺序写反"不会有任何用例变红
  // （`stat` 是从操作序列独立数的，与顺序无关）。
  const lines = diff.hunks[0]?.lines ?? [];
  assert.equal(lines.length, 4002);
  assert.equal(lines[0]?.kind, 'del');
  assert.equal(lines[2000]?.kind, 'del');
  assert.equal(lines[2001]?.kind, 'add');
  assert.equal(lines[4001]?.kind, 'add');
});

test('降级时仍然保留公共前后缀 —— 不是整篇都算改动', () => {
  const head = linesOf(10, 'head');
  const tail = linesOf(10, 'tail');
  // 中间那两段各自超过阈值，前后缀仍然该被剥掉。
  const before = `${head}\n${linesOf(2001, 'old')}\n${tail}`;
  const after = `${head}\n${linesOf(2001, 'new')}\n${tail}`;

  const diff = diffLines(before, after);

  assert.equal(diff.coarse, true);
  assert.deepEqual(shapeOf(diff).slice(0, 1), [`= ${head.split('\n').join('|')}`]);
  assert.deepEqual(shapeOf(diff).slice(-1), [`= ${tail.split('\n').join('|')}`]);
});

test('刚好达到阈值时不降级 —— 判据是"超过"而不是"达到"', () => {
  // 2000 × 2000 = 4,000,000，恰好等于上限。这一条钉的是那个比较符号，
  // 而它值得钉：写成 `>=` 会让"刚好能精确算完"的输入退化成整块替换，
  // 症状是"明明只改了几行，却显示整篇重写"。
  const diff = diffLines(linesOf(2000, 'old'), linesOf(2000, 'new'));

  assert.equal(diff.coarse, false);
  assert.equal(diff.hunks.length, 1);
});

test('纯追加不会因为文件大而降级 —— 一边为空时乘积是 0', () => {
  const before = linesOf(5000, 'a');
  const after = `${before}\n${linesOf(5000, 'b')}`;

  const diff = diffLines(before, after);

  assert.equal(diff.coarse, false);
  assert.deepEqual(diff.stat, { added: 5000, removed: 0 });
});

// ---------------------------------------------------------------------------
// 形状上的约定
// ---------------------------------------------------------------------------

test('相邻的上下文行合成一段，不是一行一段', () => {
  const diff = diffLines('a\nb\nc', 'a\nb\nX');

  assert.deepEqual(shapeOf(diff), ['= a|b', '~ -c|+X']);
});

test('stat 是整份差异的合计，不是某一段的', () => {
  const diff = diffLines('1\n2\n3\n4', '1\nX\n3\nY\nZ');

  assert.deepEqual(diff.stat, { added: 3, removed: 2 });
});

test('hunks 覆盖了两侧的每一行 —— 没有行会凭空消失', () => {
  const before = 'a\nb\nc\nd';
  const after = 'a\nX\nc\nd\ne';
  const diff = diffLines(before, after);

  const kept = diff.hunks
    .flatMap((hunk) => hunk.lines)
    .filter((line) => line.kind !== 'add')
    .map((line) => line.text);
  const produced = diff.hunks
    .flatMap((hunk) => hunk.lines)
    .filter((line) => line.kind !== 'del')
    .map((line) => line.text);

  assert.deepEqual(kept, before.split('\n'), '减号加上下文必须逐行还原出 before');
  assert.deepEqual(produced, after.split('\n'), '加号加上下文必须逐行还原出 after');
});
