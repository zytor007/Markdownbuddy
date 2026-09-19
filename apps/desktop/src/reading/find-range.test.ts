/**
 * 逐字高亮的区间换算用例。
 *
 * ## 每一条守的都是"高亮画出来了、只是画错地方"
 *
 * | 口径 | 破了之后长什么样 |
 * |---|---|
 * | 段内偏移要**减掉节点起点** | 高亮跑到那一行开头，长度还对 |
 * | 跨节点要**拆成多段** | 命中跨了 `<strong>` 边界，只亮到边界为止 |
 * | 半开区间 `[from, to)` | 高亮**多一个字** —— 这个错最像对的 |
 * | 空文本节点**不产生空段** | 高亮区里多一段零长度的东西（浏览器多半忽略，但没人验过） |
 * | 越界交回**空数组**、段长非法**抛** | 一个是真实竞态、一个是构造错误，混在一起就分不出是哪一种 |
 *
 * ## 码点那一格钉的是**调用方**
 *
 * `locateTextRange` 自己只做整数加法，用 UTF-16 还是码点它都不知道。所以
 * "段长表要数码点"这件事只能在**输入**上钉：最后一条用例把同一段文字按
 * 两种口径各数一遍，证明它们真的不一样（`'a🐛b'` 是 3 还是 4）。
 *
 * ## 下半截（T9d 第三批）：判"该不该画逐字高亮"
 *
 * `planTextHighlight` / `toCodeUnitRanges` 的用例在文件后半部分。它们守的是
 * **同一类静默故障的另一半**：
 *
 * | 口径 | 破了之后长什么样 |
 * |---|---|
 * | 判据是"块文字在 DOM 串里**唯一**找到一次" | 代码块的 DOM 串两头都有装具文字，写成"必须完全相等"就**所有代码块**都退回整块 |
 * | 唯一性 | 找得到两处时猜一处 —— 高亮跑到**别的字**上（比整块高亮更糟：给了个假答案） |
 * | `indexOf` 给的是**码元**下标 | 前面有 emoji 时区间整体偏一格，而**不报错** |
 * | 越界的区间退回 `range-miss` | 不区分"找不到"与"区间落在它之外"，诊断时看不出是哪种 |
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codePoints } from '../shell/text.ts';
import {
  locateTextRange,
  planTextHighlight,
  toCodeUnitRanges,
  type HighlightFallback,
} from './find-range.ts';

// ---------------------------------------------------------------------------
// 单节点
// ---------------------------------------------------------------------------

test('区间落在第一个节点里', () => {
  assert.deepEqual(locateTextRange([10], 2, 5), [{ node: 0, from: 2, to: 5 }]);
});

test('⚠️ 起点在**第二个**节点里：偏移要减掉这个节点的起点', () => {
  // 忘了减 `nodeStart` 的话交回 `{ node: 1, from: 3, to: 5 }` —— 高亮跑到
  // 那一行的开头去，长度还是对的，所以看起来"只是位置偏了"。
  assert.deepEqual(locateTextRange([3, 5], 3, 5), [{ node: 1, from: 0, to: 2 }]);
});

test('区间落在中间的节点里', () => {
  assert.deepEqual(locateTextRange([2, 4, 6], 4, 6), [{ node: 1, from: 2, to: 4 }]);
});

test('单个节点的整个范围', () => {
  assert.deepEqual(locateTextRange([5], 0, 5), [{ node: 0, from: 0, to: 5 }]);
});

// ---------------------------------------------------------------------------
// 跨节点
// ---------------------------------------------------------------------------

test('⚠️ 跨两个节点：拆成两段，各段的偏移都相对**自己**那个节点', () => {
  assert.deepEqual(locateTextRange([3, 5], 2, 6), [
    { node: 0, from: 2, to: 3 },
    { node: 1, from: 0, to: 3 },
  ]);
});

test('跨三个节点：中间那段是整个节点', () => {
  assert.deepEqual(locateTextRange([3, 4, 5], 2, 8), [
    { node: 0, from: 2, to: 3 },
    { node: 1, from: 0, to: 4 },
    { node: 2, from: 0, to: 1 },
  ]);
});

test('⚠️ 区间**正好到节点边界**为止时，不产生下一段的空段', () => {
  // `[0, 3)` 与节点 1（起点 3）的交集是空的。写漏了 `from < to` 那道判断的话
  // 会多出一段 `{ node: 1, from: 0, to: 0 }`。
  assert.deepEqual(locateTextRange([3, 5], 0, 3), [{ node: 0, from: 0, to: 3 }]);
});

test('区间从边界**之后**一个字符开始', () => {
  assert.deepEqual(locateTextRange([3, 5], 3, 8), [{ node: 1, from: 0, to: 5 }]);
});

test('零长度的文本节点被跳过，不产生空段', () => {
  // 渲染树里会出现空文本节点（`**加粗**` 两侧的空格被吃掉之后）。
  assert.deepEqual(locateTextRange([2, 0, 3], 2, 3), [{ node: 2, from: 0, to: 1 }]);
});

// ---------------------------------------------------------------------------
// 边界与越界
// ---------------------------------------------------------------------------

test('`end` 等于总长是**合法**的（高亮到末尾）', () => {
  assert.deepEqual(locateTextRange([3, 5], 6, 8), [{ node: 1, from: 3, to: 5 }]);
});

test('空区间交回空数组', () => {
  assert.deepEqual(locateTextRange([5], 3, 3), []);
  assert.deepEqual(locateTextRange([5], 0, 0), []);
});

test('⚠️ 越界交回**空数组**，不抛也不夹', () => {
  // 夹到末尾的话，用户看到的是"高亮跑到了那一块的最后" —— 一个看起来像对的错。
  // 交回空数组，调用方据此退回整块高亮（见 find-range.ts 头注）。
  assert.deepEqual(locateTextRange([5], 6, 8), [], 'end 超出总长');
  assert.deepEqual(locateTextRange([5], 10, 12), [], 'start 也超了');
  assert.deepEqual(locateTextRange([5], -1, 2), [], 'start 是负数');
  assert.deepEqual(locateTextRange([5], 2, 1), [], 'end 在 start 之前');
});

test('空的段长表交回空数组', () => {
  assert.deepEqual(locateTextRange([], 0, 1), []);
  assert.deepEqual(locateTextRange([0, 0], 0, 0), []);
});

test('⚠️ 段长是负数 / 非整数 → **抛**（那是构造这张表时的错误）', () => {
  // 与"区间越界"刻意分开：越界是一条真实竞态（DOM 与块文字暂时对不上），
  // 而"节点长度是 -1"只可能是数错了。前者降级，后者要响。
  assert.throws(() => locateTextRange([3, -1], 0, 2), /非负整数/);
  assert.throws(() => locateTextRange([3.5], 0, 2), /非负整数/);
  assert.throws(() => locateTextRange([Number.NaN], 0, 1), /非负整数/);
});

// ---------------------------------------------------------------------------
// 码点口径（钉的是调用方怎么数段长）
// ---------------------------------------------------------------------------

test('⚠️ 段长一律按**码点**数 —— 一个 emoji 算一个字', () => {
  const text = 'a🐛b';

  // 这就是那条口径的机器判据：两种数法给出不同的数。
  assert.equal(text.length, 4, 'UTF-16 码元');
  assert.equal(codePoints(text).length, 3, '码点');

  // 按码点数出来的段长表，`[1, 2)` 正好是那个 emoji 本身。
  assert.deepEqual(locateTextRange([codePoints(text).length], 1, 2), [
    { node: 0, from: 1, to: 2 },
  ]);
});

// ---------------------------------------------------------------------------
// planTextHighlight：该不该画逐字、画在哪
// ---------------------------------------------------------------------------

/** 一份合法的输入，逐项覆盖。用例只写自己关心的那几项。 */
function plan(input: {
  readonly supported?: boolean;
  readonly runTexts?: readonly string[];
  readonly blockText?: string;
  readonly start?: number;
  readonly end?: number;
}) {
  return planTextHighlight({
    supported: input.supported ?? true,
    runTexts: input.runTexts ?? ['abc'],
    blockText: input.blockText ?? 'abc',
    start: input.start ?? 0,
    end: input.end ?? 3,
  });
}

/** 只取降级原因（`null` = 画得了逐字）。 */
function fallbackOf(input: Parameters<typeof plan>[0]): HighlightFallback | null {
  return plan(input).fallback;
}

test('环境没有 Custom Highlight API → `no-api`（如实降级，不是静默）', () => {
  assert.deepEqual(plan({ supported: false }), { ranges: [], fallback: 'no-api' });
});

test('⚠️ `no-api` 优先于一切 —— 环境不支持时不必再算区间', () => {
  // 顺序反了（先算区间、发现能画，再判环境）的症状是"算完了才发现画不了"，
  // 白算一次；更要紧的是下面那条 `empty` 会被 `no-api` 挡住，
  // 于是诊断时看到的降级原因是错的。
  assert.equal(
    fallbackOf({ supported: false, blockText: '', start: 0, end: 0 }),
    'no-api',
    '环境不支持时，原因就是环境，而不是"这块没文字"',
  );
});

test('块文字是空串 → `empty`', () => {
  assert.deepEqual(plan({ blockText: '', start: 0, end: 0 }), { ranges: [], fallback: 'empty' });
});

test('空区间 / 反区间 → `empty`', () => {
  assert.equal(fallbackOf({ start: 2, end: 2 }), 'empty');
  assert.equal(fallbackOf({ start: 3, end: 1 }), 'empty');
});

test('⚠️ DOM 串里**找不到**块文字 → `missing`（块级公式就是这种）', () => {
  // 实测：块级公式的 DOM 里一个文字都没有，行内公式那一段也没有。
  // 那几块里本来就没有那段文字可以逐字画 —— 退回整块是诚实的。
  assert.deepEqual(plan({ runTexts: ['前', '  后'], blockText: 'x^2', start: 0, end: 3 }), {
    ranges: [],
    fallback: 'missing',
  });
});

test('⚠️ 找得到**不止一处** → `ambiguous`，宁可退回整块也不猜', () => {
  // 猜错会高亮到**别的字**上，那比整块高亮更糟（整块是"少给一点信息"，
  // 猜错是"给了一个假的答案"）。唯一性只多一次 `indexOf`。
  assert.deepEqual(plan({ runTexts: ['aa'], blockText: 'a', start: 0, end: 1 }), {
    ranges: [],
    fallback: 'ambiguous',
  });
});

test('完全相等：区间直接落上去', () => {
  assert.deepEqual(plan({ runTexts: ['abcde'], blockText: 'abcde', start: 1, end: 3 }), {
    ranges: [{ node: 0, from: 1, to: 3 }],
    fallback: null,
  });
});

test('⚠️ 前缀多了几个字（短代码块的语言标签）—— 跳过前缀，不退回整块', () => {
  // 实测：短代码块的 DOM 串是 `rust` + 代码。判据写成"必须完全相等"的话，
  // **所有代码块**都会退回整块高亮 —— 而代码块恰恰是最常被查的一类。
  assert.deepEqual(
    plan({ runTexts: ['rust', 'let x = 1;'], blockText: 'let x = 1;', start: 0, end: 3 }),
    { ranges: [{ node: 1, from: 0, to: 3 }], fallback: null },
  );
});

test('⚠️ 两头都多（长到折叠的代码块：标签 + 代码 + 折叠条）—— 照样精确', () => {
  // 实测：长到折叠的代码块 DOM 串是 `rust` + 代码 + `展开全部（还有 6 行）`。
  assert.deepEqual(
    plan({
      runTexts: ['rust', 'let x = 1;', '展开全部（还有 6 行）'],
      blockText: 'let x = 1;',
      start: 0,
      end: 3,
    }),
    { ranges: [{ node: 1, from: 0, to: 3 }], fallback: null },
  );
});

test('⚠️ 命中跨了行内标记的边界：拆成两段', () => {
  assert.deepEqual(plan({ runTexts: ['前', '粗', '后'], blockText: '前粗', start: 0, end: 2 }), {
    ranges: [
      { node: 0, from: 0, to: 1 },
      { node: 1, from: 0, to: 1 },
    ],
    fallback: null,
  });
});

test('⚠️ DOM 串前面有 emoji：`indexOf` 的码元下标要换算成码点', () => {
  // `indexOf` 按**码元**工作，而 `blockText` 与 `start` / `end` 一路是**码点**。
  // 少了 `codePointLength` 那一次换算（`at` 会算成 2 而不是 1）：
  // 区间整体后移一格 —— 本该高亮 `a`，实际高亮到 `b` 上，而**不报错**。
  assert.deepEqual(plan({ runTexts: ['🐛abc'], blockText: 'abc', start: 0, end: 1 }), {
    ranges: [{ node: 0, from: 1, to: 2 }],
    fallback: null,
  });
});

test('块文字找得到，但区间落在它**之外** → `range-miss`', () => {
  // 与 `missing` 刻意分开：一个是"这块里根本没有那段文字"，一个是"区间比它长"
  //（竞态：正文刚重解析过、DOM 还是上一版）。诊断时看得出是哪一种。
  assert.deepEqual(plan({ runTexts: ['abcde'], blockText: 'abcde', start: 3, end: 99 }), {
    ranges: [],
    fallback: 'range-miss',
  });
});

test('⚠️ 区间**正好到块文字末尾**是合法的（不算 range-miss）', () => {
  assert.deepEqual(plan({ runTexts: ['abcde'], blockText: 'abcde', start: 3, end: 5 }), {
    ranges: [{ node: 0, from: 3, to: 5 }],
    fallback: null,
  });
});

// ---------------------------------------------------------------------------
// toCodeUnitRanges：码点 → 码元（`Range.setStart` 唯一需要的那次换算）
// ---------------------------------------------------------------------------

test('纯 BMP：换算前后恒等', () => {
  assert.deepEqual(toCodeUnitRanges(['abcdef'], [{ node: 0, from: 2, to: 4 }]), [
    { node: 0, from: 2, to: 4 },
  ]);
});

test('⚠️ 节点里有 emoji：区间要换算成**码元**下标', () => {
  // `a🐛b`：码点下标 2（那个 `b`）在码元里是 3。
  assert.deepEqual(toCodeUnitRanges(['a🐛b'], [{ node: 0, from: 2, to: 3 }]), [
    { node: 0, from: 3, to: 4 },
  ]);
});

test('⚠️ 跨节点的每一段各自按**自己那个节点**换算', () => {
  // 拿整串的长度去换算第二段是错的：每个节点的偏移都相对它自己。
  assert.deepEqual(
    toCodeUnitRanges(
      ['🐛', 'ab'],
      [
        { node: 0, from: 0, to: 1 },
        { node: 1, from: 0, to: 2 },
      ],
    ),
    [
      { node: 0, from: 0, to: 2 },
      { node: 1, from: 0, to: 2 },
    ],
  );
});

test('⚠️ 节点下标越界的那一段**跳过**，不抛', () => {
  // `ranges` 来自同一批 `runTexts`，越界说明构造上有 bug —— 而高亮是纯装饰，
  // 不该让正文崩掉（抛出来的 `RangeError` 在用户眼里就是"渲染器崩了"）。
  assert.deepEqual(toCodeUnitRanges(['ab'], [{ node: 3, from: 0, to: 1 }]), []);
  assert.deepEqual(
    toCodeUnitRanges(['ab'], [
      { node: 0, from: 0, to: 1 },
      { node: 9, from: 0, to: 1 },
    ]),
    [{ node: 0, from: 0, to: 1 }],
    '只跳过越界的那一段，别的照旧',
  );
});

test('空区间表交回空数组', () => {
  assert.deepEqual(toCodeUnitRanges(['ab'], []), []);
});
