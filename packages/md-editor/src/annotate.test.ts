/**
 * `annotate.ts` 的契约：**构造出来的批注要能被原样读回来**，读不回来的写法一律拒绝。
 *
 * 这个文件里有三类断言，动机不同：
 *
 * 1. **常量值再写死一次**（工作约定 18）—— `ANNOTATION_OPEN` / `ANNOTATION_CLOSE`
 *    被引用时如果只写"等于自己"，改坏了没有任何一处会红。
 * 2. **拒绝的理由要对上号** —— 只断言"失败了"是不够的：七种拒绝里任何一种
 *    被写错成另一种，用户拿到的提示就是错的。
 * 3. **往返** —— `stripAnnotations(insert(...))` 必须逐字节回到原文；
 *    `parseAnnotations(build(x))` 必须逐字回到 `x`。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ANNOTATION_CLOSE,
  ANNOTATION_OPEN,
  buildAnnotation,
  insertAnnotation,
  parseAnnotations,
  removeAnnotations,
  stripAnnotations,
} from './annotate.ts';

test('⚠️ 定界符的值再写死一次 —— 改坏了没有任何一处会红', () => {
  // ⚠️ 写死的是**值**，不是"等于自己"。本包里的真源是 `comment.ts`（第四批起
  // `annotate.ts` 从那里取，不再自己写一份字面量），所以这两个断言挡的是
  // "有人改了 `comment.ts` 的定界符"；与 `md-render` 的 `COMMENT_OPEN` /
  // `COMMENT_CLOSE` 逐字一致这件事，仍由跨包用例
  // `apps/desktop/src/editor/annotation.test.ts` 守着。
  assert.equal(ANNOTATION_OPEN, '<!--', '批注的开始定界符');
  assert.equal(ANNOTATION_CLOSE, '-->', '批注的结束定界符');
});

// ────────────────────────── buildAnnotation ──────────────────────────

test('`buildAnnotation` 产出的形状是 `<!-- 内容 -->`（定界符与内容之间各一个空格）', () => {
  assert.deepEqual(buildAnnotation('批注'), { ok: true, text: '<!-- 批注 -->' });
  // 内容里的空白**原样保留**（只有两端由 `parseAnnotations` 去掉）。
  assert.deepEqual(buildAnnotation(' 有 空白 '), { ok: true, text: '<!--  有 空白  -->' });
  // 单行换行是允许的：它在同一个行内流里（`softbreak`），渲染侧能跨过去。
  assert.deepEqual(buildAnnotation('两\n行'), { ok: true, text: '<!-- 两\n行 -->' });
});

test('`buildAnnotation` 的三种拒绝 —— 每一种都对应一个具体的坏法', () => {
  assert.deepEqual(buildAnnotation('   '), { ok: false, reason: 'empty-comment' });
  // `-->` 会让注释提前闭合，后面半截变成可见文本 ⇒ 判据当场破。
  assert.deepEqual(buildAnnotation('a --> b'), { ok: false, reason: 'comment-contains-close' });
  // 空行把源码切成两块，渲染侧的状态机跨不过去 ⇒ 注释不再被剥掉。
  assert.deepEqual(buildAnnotation('a\n\nb'), { ok: false, reason: 'comment-spans-blank-line' });
  assert.deepEqual(buildAnnotation('a\n  \t\nb'), {
    ok: false,
    reason: 'comment-spans-blank-line',
  });
  // 只有空白行不算空行：那还是同一个块。
  assert.deepEqual(buildAnnotation('a\nb'), { ok: true, text: '<!-- a\nb -->' });
});

// ────────────────────────── parseAnnotations ──────────────────────────

test('`parseAnnotations` 的锚点是"从行首（或上一条批注之后）到注释之前，去掉两端空白"', () => {
  const text = '正文A<!-- a --> 正文B<!-- b -->';
  const found = parseAnnotations(text);

  assert.equal(found.length, 2);
  assert.deepEqual(found[0], {
    from: 3,
    to: 13,
    comment: 'a',
    anchorFrom: 0,
    anchorTo: 3,
  });
  // 第二条的锚点**不许**把第一条批注也吞进去 —— 起点取"上一条批注的终点"。
  assert.deepEqual(found[1], {
    from: 17,
    to: 27,
    comment: 'b',
    anchorFrom: 14,
    anchorTo: 17,
  });
});

test('锚点是**行级**的：跨行的正文不会整段算成锚点', () => {
  const text = '第一行\n第二行 <!-- 注 -->';
  const found = parseAnnotations(text);

  assert.equal(found.length, 1);
  assert.equal(text.slice(found[0]!.anchorFrom, found[0]!.anchorTo), '第二行');
  // 这一条正是"跨行选区要被拒绝"的理由：锚点表达不了跨行，
  // 写下去一条跨行的批注，读回来只能是最后一行。
});

test('注释内容里带 `-->` 之外的定界符：按"第一个 `-->` 闭合"算（与渲染侧同口径）', () => {
  const found = parseAnnotations('<!-- <!-- a --> -->');

  assert.equal(found.length, 1);
  assert.equal(found[0]!.comment, '<!-- a');
  assert.equal(found[0]!.from, 0);
  assert.equal(found[0]!.to, 15);
});

test('未闭合的 `<!--` **不是**批注', () => {
  assert.deepEqual(parseAnnotations('<!-- 未闭合'), []);
  assert.deepEqual(parseAnnotations('正文 <!-- 未闭合'), []);
  // 前面那条闭合的照算。
  const found = parseAnnotations('正文<!-- a -->后面 <!-- 未闭合');
  assert.equal(found.length, 1);
  assert.equal(found[0]!.comment, 'a');
});

test('行首就是注释时锚点是**空区间**（不是"上一行的尾巴"）', () => {
  const text = '正文\n\n<!-- a -->';
  const found = parseAnnotations(text);

  assert.equal(found.length, 1);
  assert.equal(found[0]!.anchorFrom, found[0]!.anchorTo, '空锚点：`anchorFrom === anchorTo`');
  assert.equal(found[0]!.anchorFrom, 4, '起点是行首，不许跨到上一行');
});

// ────────────────────────── insertAnnotation ──────────────────────────

test('插入点就在选区末尾，**一个字符都不多插**', () => {
  const result = insertAnnotation('正文 尾巴', { from: 0, to: 2 }, '注');

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  // 多插一个空格就会让"去批注文档"比原文多出空白，而判据是逐字节相同。
  assert.equal(result.text, '正文<!-- 注 --> 尾巴');
  assert.deepEqual(result.range, { from: 2, to: 12 });
  // 锚点读回来正好是选区那两个字。
  const found = parseAnnotations(result.text);
  assert.equal(result.text.slice(found[0]!.anchorFrom, found[0]!.anchorTo), '正文');
});

test('选区末尾本来就有空白也没关系 —— 锚点会跳过它', () => {
  const result = insertAnnotation('正文  尾巴', { from: 0, to: 4 }, '注');

  assert.equal(result.ok, true);
  if (!result.ok) {
    return;
  }
  assert.equal(result.text, '正文  <!-- 注 -->尾巴');
  const found = parseAnnotations(result.text);
  assert.equal(result.text.slice(found[0]!.anchorFrom, found[0]!.anchorTo), '正文');
});

test('`insertAnnotation` 的七种拒绝，逐条对号', () => {
  const text = '正文\n第二行';

  assert.deepEqual(insertAnnotation(text, { from: 1, to: 1 }, '注'), {
    ok: false,
    reason: 'empty-selection',
  });
  assert.deepEqual(insertAnnotation('   ', { from: 0, to: 3 }, '注'), {
    ok: false,
    reason: 'blank-selection',
  });
  // 跨行选区：无定界符的语法表达不了跨行锚点，与其写一条读回来对不上的批注，
  // 不如拒绝（见 `annotate.ts` 头注的三种拒绝）。
  assert.deepEqual(insertAnnotation(text, { from: 0, to: 6 }, '注'), {
    ok: false,
    reason: 'selection-spans-lines',
  });
  // 越界：调用方手上的选区已经过期（比如文件被外部改过）。
  assert.deepEqual(insertAnnotation(text, { from: 0, to: 99 }, '注'), {
    ok: false,
    reason: 'out-of-range',
  });
  assert.deepEqual(insertAnnotation(text, { from: 5, to: 2 }, '注'), {
    ok: false,
    reason: 'out-of-range',
  });
  // 内容侧的三种原样传上来（不另立一套理由）。
  assert.deepEqual(insertAnnotation(text, { from: 0, to: 2 }, '  '), {
    ok: false,
    reason: 'empty-comment',
  });
  assert.deepEqual(insertAnnotation(text, { from: 0, to: 2 }, 'a --> b'), {
    ok: false,
    reason: 'comment-contains-close',
  });
  assert.deepEqual(insertAnnotation(text, { from: 0, to: 2 }, 'a\n\nb'), {
    ok: false,
    reason: 'comment-spans-blank-line',
  });
});

// ────────────────────────── 删除与往返 ──────────────────────────

test('`removeAnnotations` 只删给定的区间，别的一个字符都不动', () => {
  const text = '正文<!-- a --> 尾巴';
  assert.equal(removeAnnotations(text, [{ from: 2, to: 12 }]), '正文 尾巴');
  // 同一条传两次不会删两次。
  assert.equal(
    removeAnnotations(text, [
      { from: 2, to: 12 },
      { from: 2, to: 12 },
    ]),
    '正文 尾巴',
  );
  // ⚠️ **突变验证抓出来的**：上面那条**不是**在考"跳过重叠"那道闸。
  //
  // `text.slice(cursor, span.from)` 在 `cursor > span.from` 时返回**空串**，
  // 所以"同一条传两次"这种**完全重合**的区间，把那道闸拿掉也照样对。
  // 真正需要它的是**包含**关系：后一条整个落在前一条里面时，`cursor` 会被
  // 推回**前面**去，于是那一段被**删两遍**（结果是"少了一截"而不是"多删一截"）。
  //
  // `'abcdef'` 删 `[1,4)` 再删 `[2,3)`：后者整个在前者里面。
  assert.equal(
    removeAnnotations('abcdef', [
      { from: 1, to: 4 },
      { from: 2, to: 3 },
    ]),
    'aef',
  );
  // 反向：先传里面的、再传外面的（排序之后是同一个顺序，结果必须一样）。
  assert.equal(
    removeAnnotations('abcdef', [
      { from: 2, to: 3 },
      { from: 1, to: 4 },
    ]),
    'aef',
  );
  // 乱序传入也按位置处理。`'甲<!-- a -->乙<!-- b -->丙'`：
  // 甲 = 0，`<!-- a -->` = 1..11，乙 = 11，`<!-- b -->` = 12..22，丙 = 22。
  const two = '甲<!-- a -->乙<!-- b -->丙';
  assert.equal(
    removeAnnotations(two, [
      { from: 12, to: 22 },
      { from: 1, to: 11 },
    ]),
    '甲乙丙',
  );
});

test('`stripAnnotations` 就是判据里那份"没批注的同一份文档"', () => {
  assert.equal(stripAnnotations('正文<!-- a --> 尾巴'), '正文 尾巴');
  assert.equal(stripAnnotations('<!-- 第一段 -->\n\n正文'), '\n\n正文');
  // 未闭合的不动。
  assert.equal(stripAnnotations('正文<!-- 未闭合'), '正文<!-- 未闭合');
  // 没有批注的文档逐字节原样。
  assert.equal(stripAnnotations('普通文档\n\n没有批注'), '普通文档\n\n没有批注');
});

test('往返：插进去再剥掉，必须逐字节回到原文', () => {
  // 区间都是按**字符下标**写死的（`'尾部的字'` 是 4 个字符 ⇒ 下标 0..4）。
  const fixtures: readonly (readonly [string, number, number])[] = [
    ['正文 尾巴', 0, 2],
    ['正文  尾巴', 0, 4],
    ['正文，句子里的一小段，后面还有。', 3, 9],
    ['a b c', 2, 3],
    ['被批注的字', 0, 4],
    ['尾部的字', 2, 4],
  ];

  for (const [text, from, to] of fixtures) {
    const inserted = insertAnnotation(text, { from, to }, '批注');
    assert.equal(inserted.ok, true, `${text} 应当插得进去`);
    if (!inserted.ok) {
      continue;
    }
    assert.equal(stripAnnotations(inserted.text), text, `${text} 往返不一致`);
    // 而且读回来正好一条批注、内容逐字相同。
    const found = parseAnnotations(inserted.text);
    assert.equal(found.length, 1, `${text} 应当只有一条批注`);
    assert.equal(found[0]!.comment, '批注');
  }
});

test('往返：`parseAnnotations(buildAnnotation(x).text)[0].comment === x`', () => {
  const contents = ['批注', 'a', '带 空格', '两\n行', '标点，。！', '`代码` 与 *强调*', '<!-- 嵌套的定界符'];

  for (const content of contents) {
    const built = buildAnnotation(content);
    assert.equal(built.ok, true, `${content} 应当构造得出来`);
    if (!built.ok) {
      continue;
    }
    const found = parseAnnotations(built.text);
    assert.equal(found.length, 1, `${content} 应当只有一条批注`);
    assert.equal(found[0]!.comment, content);
  }
});

test('往返：多条批注插在同一行上，各自读回各自的锚点', () => {
  // 第一次插完是 `'甲<!-- 一 --> 乙'`（甲 = 0，注释 = 1..11，空格 = 11，乙 = 12）。
  const first = insertAnnotation('甲 乙', { from: 0, to: 1 }, '一');
  assert.equal(first.ok, true);
  if (!first.ok) {
    return;
  }
  assert.equal(first.text, '甲<!-- 一 --> 乙');
  assert.equal(first.text.indexOf('乙'), 12);

  const second = insertAnnotation(first.text, { from: 12, to: 13 }, '二');
  assert.equal(second.ok, true);
  if (!second.ok) {
    return;
  }
  assert.equal(second.text, '甲<!-- 一 --> 乙<!-- 二 -->');

  const found = parseAnnotations(second.text);
  assert.equal(found.length, 2);
  assert.equal(second.text.slice(found[0]!.anchorFrom, found[0]!.anchorTo), '甲');
  // 第二条的锚点是 `乙` —— 不许把前一条批注的尾巴或中间那个空格算进来。
  assert.equal(second.text.slice(found[1]!.anchorFrom, found[1]!.anchorTo), '乙');
  assert.equal(stripAnnotations(second.text), '甲 乙');
});
