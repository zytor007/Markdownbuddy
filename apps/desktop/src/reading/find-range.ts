/**
 * 把"块文字里的一个区间"翻成"第几个文本节点 + 那个节点里的偏移"。
 *
 * ## 为什么这是一处**必须**独立出来的算术
 *
 * 逐字高亮要建一个 `Range`，而 `Range` 的端点不是"整块文字里的第几个字" ——
 * 它是 `(文本节点, 那个节点里的第几个字)`。一个块里通常有好几个文本节点
 * （`**加粗**` 一个、普通文字一个、行内代码又一个），于是"第 12 个字"
 * 要翻成"第 3 个节点的第 2 个字"这种形式。
 *
 * 翻错的方式有四种，**全都不报错**：
 *
 * | 错法 | 症状 |
 * |---|---|
 * | 忘了减节点起点 | 高亮跑到那一行的**开头**，长度还对 |
 * | 跨节点时不拆分 | 命中跨了 `<strong>` 边界，只高亮到边界为止 |
 * | 端点写成闭区间 | 高亮**多一个字**（这个错最像对的） |
 * | 用 UTF-16 下标 | 块里有一个 emoji 之后，后面所有高亮都偏一格 |
 *
 * 前三种是纯算术，能在裸 Node 里穷举；第四种靠"段长一律按**码点**数"这条口径
 * 挡掉（调用方用 `shell/text.ts` 的 `codePoints` 数长度，本文件只做整数加法）。
 *
 * ## 越界为什么交回**空数组**而不是抛
 *
 * 与 `fuzzy.ts` 的 `highlightSegments` 刻意不同：那个函数的输入是它自己刚算出来的
 * 位置（越界 = 编程错误，抛出来是对的）。这里的两个输入来自**两个不同的坐标系** ——
 * `segments` 来自 DOM 里此刻真的挂着的那几个文本节点，`start` / `end` 来自
 * 查找对**块文字**算出的下标。两者之间的那座桥是调用方做的
 * "DOM 拼出来的串 == 块文字"比对，而那个比对可能**因为一份竞态**而不成立
 * （正文刚重解析过、DOM 还是上一版）。
 *
 * 所以越界是一条真实路径，不是编程错误 —— 交回空数组，调用方据此退回
 * **整块高亮**（用户仍然看得见那一处，不是静默无反应）。与 `virtual.ts` 的
 * `blockTop` 对越界交回 `null` 是同一条纪律：抛出来的 `RangeError` 在用户眼里
 * 就是"渲染器崩了"。
 *
 * 但**段长表本身**必须是合法的：负数 / 非整数段长不可能是"DOM 里数出来的长度"，
 * 那是构造这张表时的错误，当场抛。
 *
 * ## 后半截：判"该不该画逐字高亮"
 *
 * 本文件的下半部分（`planTextHighlight` / `toCodeUnitRanges`）是 T9d 第三批加的：
 * 它们把"段长表 + 块文字 + 命中区间"变成**结论**（画逐字，还是退回整块并说明原因）。
 * 那一段同样零 DOM，所以照样能裸 Node 穷举 —— 而它守着的错法（前缀多几个字、
 * 单位混用、区间越界）**全都不报错**，只是高亮画偏或画不出来。
 */

import { codePointLength, codeUnitOffset } from '../shell/text.ts';

/** 一段落在某个文本节点里的区间。两个下标都是**该节点内**的码点偏移。 */
export interface TextRange {
  /** 文本节点在**深度优先**顺序里的下标（与 `segments` 一一对应）。 */
  readonly node: number;
  /** 起点，含。 */
  readonly from: number;
  /** 终点，**不含**。 */
  readonly to: number;
}

/**
 * 把 `[start, end)` 摊到各个文本节点上。
 *
 * @param segments 每个文本节点的**码点数**（深度优先顺序）。
 * @param start    区间起点（整块文字里的码点下标，含）。
 * @param end      区间终点（不含）。
 *
 * @returns 若干段，按节点顺序升序；越界或空区间交回空数组。
 */
export function locateTextRange(
  segments: readonly number[],
  start: number,
  end: number,
): readonly TextRange[] {
  for (const length of segments) {
    if (!Number.isInteger(length) || length < 0) {
      throw new Error(
        `文本节点的长度必须是非负整数，收到 ${String(length)} —— ` +
          '段长表是调用方从 DOM 里数出来的，出现负数说明数错了。',
      );
    }
  }

  let total = 0;
  for (const length of segments) {
    total += length;
  }

  // 空区间与越界都交回空数组（见文件头注）。⚠️ 这里是**半开区间**：
  // `start === end` 是空，`end` 等于总长是**合法**的（高亮到末尾）。
  if (start < 0 || end > total || start >= end) {
    return [];
  }

  const ranges: TextRange[] = [];
  /** 当前节点在整串里的起点。 */
  let nodeStart = 0;

  for (let node = 0; node < segments.length; node += 1) {
    const length = segments[node] ?? 0;
    const nodeEnd = nodeStart + length;

    // 这个节点与 `[start, end)` 的交集 —— 空交集就跳过。
    // ⚠️ 两个 `Math.max` / `Math.min` 与下面的减法是**同一处算术的两半**：
    // 减的是 `nodeStart`（这个节点的起点），不是上一个节点的终点，也不是 `start`。
    const from = Math.max(start, nodeStart);
    const to = Math.min(end, nodeEnd);
    if (from < to) {
      ranges.push({ node, from: from - nodeStart, to: to - nodeStart });
    }

    nodeStart = nodeEnd;

    // 已经覆盖到区间终点了，后面的节点不可能再贡献。
    if (nodeStart >= end) {
      break;
    }
  }

  return ranges;
}

// ── 逐字高亮的**判据**（T9d 第三批）────────────────────────────────────────

/**
 * 逐字高亮画不了时的原因。
 *
 * ⚠️ 它**不是给用户看的文案**，是**给诊断看的**：会被原样写进块元素的
 * `data-find-current` 属性（见 `find-paint.ts`），于是"为什么这一处只是整块高亮"
 * 在 devtools 里一眼可见。这正是"明确降级、不静默"那句话的落地方式 ——
 * 降级本身用户看得见（整块亮了一下），而**原因**只有开发者看得见。
 *
 * | 原因 | 什么时候 |
 * |---|---|
 * | `no-api` | 环境没有 `CSS.highlights`（旧 WKWebView） |
 * | `empty` | 这一块没有可高亮的文字，或者区间是空的 |
 * | `missing` | 块文字在 DOM 拼出来的串里**找不到**（公式块就是这种） |
 * | `ambiguous` | 找得到**不止一处** —— 不敢猜是哪一处 |
 * | `range-miss` | 块文字找得到，但区间落在它之外 |
 */
export type HighlightFallback = 'no-api' | 'empty' | 'missing' | 'ambiguous' | 'range-miss';

/** 一次逐字高亮的结论。 */
export interface TextHighlightPlan {
  /** 要建的区间（**节点内码点偏移**）；`fallback !== null` 时是空数组。 */
  readonly ranges: readonly TextRange[];
  /** `null` = 逐字高亮画得了。 */
  readonly fallback: HighlightFallback | null;
}

/**
 * 该不该画逐字高亮、画在哪。
 *
 * ## 为什么需要"在 DOM 串里找块文字"这一步（实测出来的）
 *
 * 查找的下标算在**渲染树**上（`blockTexts[block]`），而高亮要画在**DOM**上。
 * 两者本该是同一串文字 —— 实测（T9d 第三批，18 种块型逐个量过）却发现有两类
 * 块**不是**：
 *
 * | 块型 | DOM 拼出来的串 | 关系 |
 * |---|---|---|
 * | 段落 / 标题 / 列表 / 表格 / 图片 / 提示块 / 脚注 / 任务列表 / 外链 / HTML 内联 | 一样 | **完全相等** |
 * | 代码块（带语言标签） | `rust` + 代码 | **前缀多了几个字** |
 * | 代码块（长到折叠，带折叠条） | `rust` + 代码 + `展开全部（还有 6 行）` | **两头都多** |
 * | 行内公式 | 公式那一段没有文字（`前  后`） | 找不到 |
 * | 块级公式 | DOM 里**完全没有文字** | 找不到 |
 *
 * 于是"必须完全相等"这条判据会让**所有代码块**都退回整块高亮 —— 而代码块
 * 恰恰是 Markdown 里最常被查的一类。改成"**在 DOM 串里唯一地找到块文字**"
 * 之后，前三种都能精确高亮，后两种照旧退回整块（诚实：那几块里本来就没有
 * 那段文字可以逐字画）。
 *
 * ## 为什么要**唯一**
 *
 * 找得到两处时，选哪一处都是猜 —— 而猜错会高亮到**别的字**上，那比整块高亮
 * 更糟（整块高亮是"少给一点信息"，猜错是"给了一个假的答案"）。
 * 唯一性只多一次 `indexOf`。
 *
 * ## 单位：进出都是**码点**（见 `shell/text.ts`）
 *
 * `runTexts` 是各个文本节点的文字，段长按码点数；`blockText` 与 `start` / `end`
 * 来自查找，也都是码点。中间那次 `indexOf` 给出的是**码元**下标，所以它单独
 * 换算一次（`codePointLength`）—— 这是本函数里唯一一处单位边界，写在一行里。
 *
 * @param input.supported 环境有没有 `CSS.highlights` 那一套（`find-paint.ts` 探测）
 * @param input.runTexts  块内各文本节点的文字，**深度优先顺序**
 * @param input.blockText 渲染树算出来的那一块文字（`blockTexts[block]`）
 * @param input.start     命中在块文字里的起点（码点，含）
 * @param input.end       命中在块文字里的终点（码点，不含）
 */
export function planTextHighlight(input: {
  readonly supported: boolean;
  readonly runTexts: readonly string[];
  readonly blockText: string;
  readonly start: number;
  readonly end: number;
}): TextHighlightPlan {
  const fallback = (reason: HighlightFallback): TextHighlightPlan => ({ ranges: [], fallback: reason });

  if (!input.supported) {
    return fallback('no-api');
  }
  if (input.blockText.length === 0 || input.start >= input.end) {
    return fallback('empty');
  }

  const domText = input.runTexts.join('');
  // ⚠️ 这里量到的是**码元**下标（`indexOf` 按码元工作），下面那一行把它换成码点。
  const found = domText.indexOf(input.blockText);
  if (found < 0) {
    return fallback('missing');
  }
  if (domText.indexOf(input.blockText, found + 1) >= 0) {
    return fallback('ambiguous');
  }

  const at = codePointLength(domText.slice(0, found));
  const ranges = locateTextRange(
    input.runTexts.map((text) => codePointLength(text)),
    at + input.start,
    at + input.end,
  );

  // 块文字找得到、但区间落在它之外 —— 与"找不到"是两件事，所以分开报。
  return ranges.length === 0 ? fallback('range-miss') : { ranges, fallback: null };
}

/** 一段已经换算到 **UTF-16 码元**的区间，可以直接喂给 `Range.setStart`。 */
export interface CodeUnitRange {
  /** 文本节点在**深度优先**顺序里的下标（与 `runTexts` 一一对应）。 */
  readonly node: number;
  /** 起点（该节点内的**码元**偏移，含）。 */
  readonly from: number;
  /** 终点（不含）。 */
  readonly to: number;
}

/**
 * 把码点区间换算成码元区间 —— `Range` 那一步**唯一**需要的换算。
 *
 * 抽成函数而不是在 `find-paint.ts` 里现算：这段算术的单位转换是静默故障的
 * 高发处（纯 BMP 文本上换算前后恒等），而**纯函数能裸 Node 穷举**，
 * 写在组件里就只能靠真机看。见 `shell/text.ts` 的 `codeUnitOffset`。
 *
 * 越界的节点下标**跳过**（不是抛）：`ranges` 来自同一批 `runTexts`，
 * 越界说明构造上有 bug，而高亮这种纯装饰不该让正文崩掉。
 */
export function toCodeUnitRanges(
  runTexts: readonly string[],
  ranges: readonly TextRange[],
): readonly CodeUnitRange[] {
  const out: CodeUnitRange[] = [];

  for (const range of ranges) {
    const text = runTexts[range.node];
    if (text === undefined) {
      continue;
    }
    out.push({
      node: range.node,
      from: codeUnitOffset(text, range.from),
      to: codeUnitOffset(text, range.to),
    });
  }

  return out;
}
