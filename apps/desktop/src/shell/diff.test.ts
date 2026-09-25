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

import {
  coarseNote,
  collapseUnchanged,
  CONTEXT_LINES,
  DIFF_ROW_KINDS,
  diffLines,
  directionNote,
  MAX_VIEW_ROWS,
  SKIP_KIND,
  skipLabel,
  type DiffHunk,
  type DiffRow,
  type LineDiff,
} from './diff.ts';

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

// ---------------------------------------------------------------------------
// 差异视图的行（`collapseUnchanged`）
// ---------------------------------------------------------------------------
//
// 这一节钉的是"**屏幕上画哪几行**"。它的错法都不报错：裁多了用户找不到改动
// 落在哪一段里，裁少了（不裁）改动淹没在一万九千行无关正文里 —— 而两种情况下
// 那份 diff 的内容本身都是**对的**。
//
// 所以每条用例都写"改动行一行不少"这个反向约束，而不只断言略过数。

/** 把行列表压成"每行一行摘要"，便于一眼看出形状。 */
function rowsOf(diff: LineDiff, context?: number): string[] {
  const rows: readonly DiffRow[] = collapseUnchanged(diff, context);
  return rows.map((row) => {
    if (row.kind === SKIP_KIND) {
      return `⋯${String(row.hidden)}`;
    }
    const mark = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : '=';
    return `${mark}${row.text}`;
  });
}

/**
 * 这些行"代表"了多少行：画出来的各算一行，`skip` 算它略过的那些。
 *
 * 它是本节的**守恒量** —— 见那条不变量用例。
 */
function represented(rows: readonly DiffRow[]): number {
  return rows.reduce((sum, row) => (row.kind === SKIP_KIND ? sum + row.hidden : sum + 1), 0);
}

test('改动上方的公共正文只留末尾 CONTEXT_LINES 行，略过数如实', () => {
  // 公共前缀 7 行、无公共后缀 —— 走"这一段在开头"那一档。
  const diff = diffLines('a\nb\nc\nd\ne\nf\ng\nX', 'a\nb\nc\nd\ne\nf\ng\nY');

  assert.equal(CONTEXT_LINES, 3, '接口契约：每处改动上下各留 3 行（同 git diff 的默认值）');
  assert.deepEqual(rowsOf(diff), ['⋯4', '=e', '=f', '=g', '-X', '+Y']);
});

test('改动下方的公共正文只留开头 CONTEXT_LINES 行，略过数如实', () => {
  const diff = diffLines('X\na\nb\nc\nd\ne\nf\ng', 'Y\na\nb\nc\nd\ne\nf\ng');

  assert.deepEqual(rowsOf(diff), ['-X', '+Y', '=a', '=b', '=c', '⋯4']);
});

test('前后都有公共正文时，两头各裁一次（两条略过行，方向相反）', () => {
  const diff = diffLines('a\nb\nc\nd\ne\nX\nf\ng\nh\ni\nj', 'a\nb\nc\nd\ne\nY\nf\ng\nh\ni\nj');

  assert.deepEqual(rowsOf(diff), ['⋯2', '=c', '=d', '=e', '-X', '+Y', '=f', '=g', '=h', '⋯2']);
});

test('⚠️ 公共段短于两侧上下文之和时**不产生**略过行（不许虚报"略过 0 行"）', () => {
  // 三个位置各一条语料 —— `front` / `back` / `middle` 三条留法是**互斥**的，
  // 而"不虚报"这条判据写在每一支里：只喂一个位置就只能守住那一支
  //（突变验证实测：只喂开头那一支时，另外两支各自的那条 `hidden > 0` 摘掉
  // 都不会变红）。
  const cases: readonly (readonly [string, string, readonly string[]])[] = [
    // 公共**前缀**只有 2 行，而上下文要 3 行 —— 全留得下。
    ['a\nb\nX', 'a\nb\nY', ['=a', '=b', '-X', '+Y']],
    // 公共**后缀**同理。
    ['X\na\nb', 'Y\na\nb', ['-X', '+Y', '=a', '=b']],
    // 夹在两处改动**之间**的公共段只有 1 行。
    ['X\na\nY', 'P\na\nQ', ['-X', '+P', '=a', '-Y', '+Q']],
  ];

  for (const [before, after, expected] of cases) {
    const rows = rowsOf(diffLines(before, after));
    assert.deepEqual(rows, expected, JSON.stringify([before, after]));
    // 反向：屏幕上一个"⋯"都不该出现。判据写成 `hidden >= 0` 之类就会在这里
    // 吐一条 `⋯0`。
    assert.equal(
      rows.some((row) => row.startsWith('⋯')),
      false,
      `虚报了一条"略过 0 行"：${JSON.stringify([before, after])}`,
    );
  }
});

test('⚠️ 改动行一行不少 —— 裁剪只碰 equal 段', () => {
  // 裁多一行与裁少一行的症状完全不同（一个丢内容、一个不够省），
  // 所以这里对**改动本身**单独钉一次。
  const diff = diffLines('a\nb\nc\nd\ne\nX\nf\ng\nh\ni\nj', 'a\nb\nc\nd\ne\nY\nf\ng\nh\ni\nj');
  const rows = collapseUnchanged(diff);

  // `flatMap` 而不是 `filter`：类型收窄穿不过 `filter`，而这里要的正是
  // "只取改动行"那一支的 `text`。
  const changed = rows.flatMap((row) => (row.kind === 'del' || row.kind === 'add' ? [row.text] : []));
  assert.deepEqual(
    changed,
    ['X', 'Y'],
    '改动行被裁掉了 —— 屏幕上会看不到真正的改动',
  );

  const hidden = rows.reduce((sum, row) => (row.kind === SKIP_KIND ? sum + row.hidden : sum), 0);
  assert.equal(hidden, 4, '略过的行数必须等于两侧公共正文（5+5）减去保留的上下文（3+3）');
});

test('⚠️ 整份都没有改动时只留一条略过行（"既开头又结尾"不许算两遍）', () => {
  // 这份输入在界面上到不了（`same` / `converged` 不弹横幅），但这一层必须是
  // 全函数：把"开头"与"结尾"两条留法同时套上去，会吐出两条 `⋯` 且各自的
  // 略过数都是全部行数 —— 屏幕上看起来像"这份文件被跳过了两遍"。
  const diff = diffLines('a\nb\nc\nd\ne\nf\ng\nh', 'a\nb\nc\nd\ne\nf\ng\nh');
  assert.equal(diff.identical, true);

  const rows = rowsOf(diff);
  assert.deepEqual(rows, ['=a', '=b', '=c', '⋯2', '=f', '=g', '=h']);
  assert.equal(rows.filter((row) => row.startsWith('⋯')).length, 1);
});

test('context 传 0 时一行上下文都不留（"只看改动"是合法意图）', () => {
  const diff = diffLines('a\nb\nX', 'a\nb\nY');

  assert.deepEqual(rowsOf(diff, 0), ['⋯2', '-X', '+Y']);
});

test('略过那一行的文案走纯数据那一份', () => {
  // 与 `findCountLabel` 同一条纪律：拼在组件里的话，它的判据是"打开一个
  // 真实的大文件看一眼"。文案里必须出现**行数** —— 不写数字等于没说略过了多少。
  assert.equal(skipLabel(42), '⋯ 略过 42 行');
  assert.match(skipLabel(1), /1/);
});

test('⚠️ 降级时的说明非空（整块替换必须说一句，否则看起来像"整篇重写"）', () => {
  assert.notEqual(coarseNote().trim(), '');
});

test('⚠️ data-kind 的取值清单就是 CSS 会用到的那四个', () => {
  // 这条守的是跨文件字面量：`app.css` 按 `data-kind` 选样式，而取值来自
  // 这个数组。少一个 ⇒ 那一类行没有样式（加号/减号那一列不出现），不报错。
  assert.deepEqual([...DIFF_ROW_KINDS], ['equal', 'add', 'del', SKIP_KIND]);
  assert.equal(new Set(DIFF_ROW_KINDS).size, DIFF_ROW_KINDS.length, '取值不许重复');
});

test('⚠️ 画出来的行数有上限，超出的行数折进最后那条"略过"里', () => {
  // ⚠️ 造的是"一边极长、另一边极短"：纯删除 5000 行。
  //
  // 这种输入**不会**触发 `coarse`（5000 × 0 的乘积是 0）—— 也就是 `MAX_CELLS`
  // 那道闸门在这里根本不起作用，而屏幕上会出现 5000 条改动行。
  const before = Array.from({ length: 5000 }, (_, index) => `第 ${String(index)} 行`).join('\n');
  const diff = diffLines(before, '');
  assert.equal(diff.coarse, false, '前置自检：这条输入不走降级那条路');
  assert.equal(diff.stat.removed, 5000);

  const rows = collapseUnchanged(diff);
  assert.equal(MAX_VIEW_ROWS, 2000, '接口契约：上限是 2000 行');
  assert.equal(rows.length, MAX_VIEW_ROWS + 1, '2000 条内容 + 1 条"略过"');
  assert.equal(rows.at(-1)?.kind, SKIP_KIND);

  // ⚠️ 折进去的行数必须**如实**：屏幕上画出来的 + 略过的 = 这份差异的全部行数。
  // 少算的话，那个数字看起来仍然是个"合理的数"，不报错。
  assert.equal(represented(rows), 5000);
});

test('⚠️ 折叠时被丢掉的"⋯"里的行数也要一起折进去（大输入上的守恒）', () => {
  // ⚠️ 上面那条 5000 行纯删除的语料里**一条 `⋯` 都没有** —— 它证明不了
  // "把已经被折过的那些 `⋯` 里的行数一起算进总数"这件事：那一档的错法是把
  // `skip` 也当成一行来数，而两种数法在没有 `skip` 的输入上给出同一个结果。
  // 这一条专门造"改动多到超过上限、而差异里本来就有 `⋯`"的输入。
  const block = (prefix: string): string =>
    Array.from({ length: 1990 }, (_, index) => `${prefix} ${String(index)}`).join('\n');
  const tail = Array.from({ length: 50 }, (_, index) => `尾巴 ${String(index)}`).join('\n');

  const diff = diffLines(`${block('旧')}\n${tail}`, `${block('新')}\n${tail}`);
  // 前置自检：1990 × 1990 仍在 `MAX_CELLS` 以内 —— 这条输入走的是精确那条路
  //（降级那条路会把整块算成"全删 + 全加"，于是 `⋯` 一个都不剩）。
  assert.equal(diff.coarse, false, '前置自检：这条输入不走降级那条路');

  const total = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  // 不折叠时有多少行（上限给一个够大的数）—— 为的是看清"被丢掉的那一段"里有什么。
  const unfolded = collapseUnchanged(diff, CONTEXT_LINES, 1_000_000);
  assert.ok(unfolded.length > MAX_VIEW_ROWS, '前置自检：这份差异本来就超过上限');
  assert.ok(
    unfolded.slice(MAX_VIEW_ROWS).some((row) => row.kind === SKIP_KIND),
    '前置自检：被丢掉的那一段里确实有一条"略过"',
  );

  const rows = collapseUnchanged(diff);
  assert.equal(rows.length, MAX_VIEW_ROWS + 1, '上限条 + 1 条"略过"');
  assert.equal(rows.at(-1)?.kind, SKIP_KIND);
  assert.equal(
    represented(rows),
    total,
    '折进去的行数少算了被丢掉的那些"略过"里的行数 —— 屏幕上那个数字仍然"合理"，所以不报错',
  );
});

test('⚠️ 行数没超上限时一条"略过"都不多出来', () => {
  // 反向：上限那条判据写成 `>=` 之类的写法会在这里吐一条 `⋯0`。
  const diff = diffLines('a\nb\nX', 'a\nb\nY');
  const rows = collapseUnchanged(diff);
  assert.deepEqual(rowsOf(diff), ['=a', '=b', '-X', '+Y']);
  assert.equal(rows.length, 4);

  // ⚠️ 边界：上限**恰好等于**行数时也不许折叠。写成 `rows.length < cap` 的话，
  // 这一档会把全部行"折"一遍 —— 结果多出一条 `⋯ 略过 0 行`，而它自己看起来
  // 完全正常（屏幕最底下多一行灰字）。
  assert.equal(
    collapseUnchanged(diff, CONTEXT_LINES, 4).length,
    4,
    '上限恰好等于行数时不该折叠',
  );
});

test('⚠️ 守恒：画出来的 + 略过的，恒等于这份差异的全部行数', () => {
  // 这一条把上面那些用例各自的数字换成了一个**不变量**：`collapseUnchanged`
  // 做的事是把差异的行**分**成"画出来"与"略过"两类，不多不少。
  //
  // 它比逐个断言数字更值的地方在于：漏算的错法（忘了把已经折过的 `skip` 一起
  // 算进总数、`slice` 的界算错一行、同一段被算两遍）都会让这个和偏掉，
  // 而每一种在屏幕上看起来都"像是对的"。
  const cases: readonly (readonly [string, string])[] = [
    ['', ''],
    ['a', 'b'],
    ['a\nb\nc', 'a\nb\nc'],
    ['a\nb\nc\nd\ne\nf\ng\nX', 'a\nb\nc\nd\ne\nf\ng\nY'],
    ['X\na\nb\nc\nd\ne\nf\ng', 'Y\na\nb\nc\nd\ne\nf\ng'],
    ['a\nb\nc\nd\ne\nX\nf\ng\nh\ni\nj', 'a\nb\nc\nd\ne\nY\nf\ng\nh\ni\nj'],
    ['X\na\nb', ''],
    ['', 'a\nb\nc\nd'],
    ['只有一行', '只有一行'],
  ];

  for (const [before, after] of cases) {
    const diff = diffLines(before, after);
    const total = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    for (const context of [0, 1, 3, 100]) {
      assert.equal(
        represented(collapseUnchanged(diff, context)),
        total,
        `context=${String(context)} 时守恒被破坏：${JSON.stringify([before, after])}`,
      );
    }
  }
});

test('⚠️ 方向那一句必须说清哪边是哪边（读反了会按错按钮）', () => {
  assert.match(directionNote(), /手上/);
  assert.match(directionNote(), /磁盘/);
  // ⚠️ 光有这两个词**不够** —— 它们各自绑在**哪个记号**上才是判据。
  // 把两个记号对调，那两个词照样都在，而屏幕上每个加减号的含义都翻过来
  //（突变验证实测：只断言"两个词都在"时，这一条改动是不红的）。
  assert.match(directionNote(), /−[^+]*手上/, '`−` 必须绑在"你手上这份"上');
  assert.match(directionNote(), /\+[^−]*磁盘/, '`+` 必须绑在"磁盘上那份"上');
});
