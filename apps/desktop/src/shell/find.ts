import { formatCount } from '../app/format.ts';
/**
 * 文档内查找（`Mod+F`）—— **纯数据**。
 *
 * ## 这一层回答什么
 *
 * 输入是"查询 + 每一块的可见文字"，输出是"第几块、块内第几个字到第几个字"。
 * 块号与 `md-render` 的 `splitBlocks` **同源**（`store.rendered.blockTexts` 就是
 * 按它切的），所以这个块号能直接交给虚拟化控制器去定位 —— 那一段在
 * `reading/virtual.ts` 的 `blockTop`。
 *
 * ## 五条定死的口径
 *
 * 1. **字面子串，不是模糊匹配。** 命令面板那套 `fuzzy.ts` 的打分器**刻意不用在
 *    这里**：面板要的是"我记不清标题、你猜一个"，文档内查找要的是"把文中这个词
 *    全都找出来"。用模糊匹配的后果是"查 `图` 的时候 `图书馆` 也跳出来"，而用户
 *    只会以为查找坏了。`docs/04` 里那句"结果列表能复用本批的 `fuzzy.ts`"只对
 *    **高亮切段**成立（`highlightSegments` 确实复用了）—— 打分器不适用，这里
 *    如实写下来。
 * 2. **大小写不敏感**（默认档，与浏览器一致）。⚠️ 今天**没有**"区分大小写"
 *    这个开关 —— 有读者了再加参数。一个没人读的开关等于一句谎话。
 * 3. **下标一律是码点下标**（`text.ts` 的 `codePoints`）。给出去的下标要能原样
 *    喂给 `highlightSegments`，而那个函数收的就是码点下标。
 * 4. **结果按文档顺序**（块号升序、块内偏移升序），**不是按分数或长度排**。
 *    "下一处"必须真的是"文档里下一个" —— 否则上一处 / 下一处会在文中乱跳，
 *    而那正是这个功能最不能有的手感。
 * 5. **非重叠。** 在 `'aaaa'` 里找 `'aa'` 交回 **2** 处（`[0,2)` 与 `[2,4)`），
 *    不是 3 处。这是各家的默认口径，而更要紧的是：重叠计数会让"下一处"每次
 *    只挪一个字，用户按三下才走过一个词。
 *
 * ## 空查询交回**空结果**，与 `fuzzyMatch` 正好相反
 *
 * `fuzzyMatch('')` 交回"匹配一切"（面板第一帧要看到全部命令）。文档内查找的
 * 空查询没有"全部"这个语义 —— 它等于"每一个字符位置"。所以这里交回零处，
 * 而界面上那一格写的是"输入以查找"。
 *
 * ## 上限
 *
 * `FIND_LIMIT = 200`。它存在的理由是**结果列表**：列表要一次画出来，而 1MB
 * 文档里查一个高频字能有几万处 —— 那不是"结果多"，那是把界面卡死。
 *
 * ⚠️ `truncated` 说的是**真的还有下一处**（扫到第 `limit + 1` 处才置位），
 * 不是"正好扫到 `limit` 就说到头了"。后者会在恰好 200 处时撒一句谎，
 * 而"显示 200 / 共 200"与"显示 200 / 还有更多"在界面上是两句话。
 */

import { codePoints, sameCodePoint } from './text.ts';

import { MESSAGE_KEYS } from '@markdownbuddy/md-render';
import { t } from '../locales/i18n.ts';
/** 结果上限。见文件头注。 */
export const FIND_LIMIT = 200;

/** 结果列表里每一行前后各留多少个字。 */
export const SNIPPET_PADDING = 24;

/** 一处命中。 */
export interface FindHit {
  /** 块号 —— 与 `splitBlocks` 的下标一致。 */
  readonly block: number;
  /** 块内**码点**下标（含）。 */
  readonly start: number;
  /** 块内**码点**下标（不含）。 */
  readonly end: number;
}

/** 一次查找的结果。 */
export interface FindResults {
  /** 按文档顺序。 */
  readonly hits: readonly FindHit[];
  /** 是否因为到了 `FIND_LIMIT` 而**还有没列出来的**命中。 */
  readonly truncated: boolean;
}

/**
 * `wanted` 能不能在 `chars` 的 `start` 处对上。
 *
 * ⚠️ 那个 `undefined` 判据是**类型层**的需要（`noUncheckedIndexedAccess`），
 * 不是运行时守卫：调用方保证 `start + wanted.length <= chars.length`。
 * 真越界了也交回 `false`（而不是抛），因为越界在这里的唯一来源是调用方的
 * 循环条件写错，而那种错在下面的循环里是**一眼可见**的。
 */
function matchesAt(chars: readonly string[], wanted: readonly string[], start: number): boolean {
  for (let offset = 0; offset < wanted.length; offset += 1) {
    const at = chars[start + offset];
    const want = wanted[offset];
    if (at === undefined || want === undefined) {
      return false;
    }
    if (!sameCodePoint(at, want)) {
      return false;
    }
  }
  return true;
}

/**
 * 在每一块里找 `needle`。
 *
 * 空查询交回空结果（见文件头注）。`limit` 是正整数，省略即 `FIND_LIMIT`。
 */
export function findInBlocks(
  needle: string,
  blocks: readonly string[],
  limit: number = FIND_LIMIT,
): FindResults {
  const wanted = codePoints(needle);
  if (wanted.length === 0) {
    return { hits: [], truncated: false };
  }

  const hits: FindHit[] = [];
  // Exact UTF-16 search is equivalent for uncased BMP characters. Avoid
  // allocating an array for every paragraph in a large Chinese document.
  const literal = /^[^a-zA-Z\uD800-\uDFFF]+$/.test(needle) &&
    needle.toLowerCase() === needle.toUpperCase();

  for (let block = 0; block < blocks.length; block += 1) {
    const text = blocks[block] ?? '';
    if (literal && !/[\uD800-\uDFFF]/.test(text)) {
      for (let start = text.indexOf(needle); start !== -1; start = text.indexOf(needle, start + needle.length)) {
        if (hits.length >= limit) return { hits, truncated: true };
        hits.push({ block, start, end: start + needle.length });
      }
      continue;
    }
    const chars = codePoints(text);
    let start = 0;

    // 块内逐位试。命中之后**跳过整个命中**（非重叠），没命中就挪一格。
    while (start + wanted.length <= chars.length) {
      if (!matchesAt(chars, wanted, start)) {
        start += 1;
        continue;
      }

      // ⚠️ 上限到了就**停扫**，但只有在真的又找到一处时才置 `truncated` ——
      // 所以这一句必须排在"push"之前、命中判定之后。
      if (hits.length >= limit) {
        return { hits, truncated: true };
      }

      hits.push({ block, start, end: start + wanted.length });
      start += wanted.length;
    }
  }

  return { hits, truncated: false };
}

/** 结果列表里那一行的文字，以及命中落在它里面的哪一段。 */
export interface Snippet {
  /** 截出来的那一段（可能两头都裁过）。 */
  readonly text: string;
  /** 命中在 `text` 里的起点（码点，含）。 */
  readonly start: number;
  /** 命中在 `text` 里的终点（码点，不含）。 */
  readonly end: number;
  /** 前面被裁掉了（界面据此决定要不要画省略号）。 */
  readonly clippedStart: boolean;
  /** 后面被裁掉了。 */
  readonly clippedEnd: boolean;
}

/**
 * 从 `text` 里裁出命中附近的一段，供结果列表显示。
 *
 * ⚠️ 不做"对齐到词边界"：中日韩没有空格，而拉丁文里为了对齐词边界往前挪几个字
 * 会让高亮位置在列表里看起来随机偏移。裁到哪儿就是哪儿，两头用省略号交代。
 *
 * ⚠️ 传进来的 `start` / `end` 必须是**这一段文字上**真实的一处命中
 *（也就是 `findInBlocks` 交回的那一个）。这里**不加守卫**：越界的下标会让
 * `start - from` 变成负数，而那个负数交给 `highlightSegments` 时会当场抛 ——
 * 判据在那边，这里再写一遍是第二份口径。
 */
export function snippetAround(
  text: string,
  start: number,
  end: number,
  padding: number = SNIPPET_PADDING,
): Snippet {
  const chars = /[\uD800-\uDFFF]/.test(text) ? codePoints(text) : text;
  const from = Math.max(0, start - padding);
  const to = Math.min(chars.length, end + padding);

  return {
    text: typeof chars === 'string' ? chars.slice(from, to) : chars.slice(from, to).join(''),
    start: start - from,
    end: end - from,
    clippedStart: from > 0,
    clippedEnd: to < chars.length,
  };
}

/**
 * 把 `[start, end)` 展开成 `highlightSegments` 要的那串下标。
 *
 * 抽出来是因为**这个转换本身就是一处容易写错的地方**：`highlightSegments` 收的
 * 是"命中位的列表"，而查找给的是"一段连续区间"。在组件里写 `for` 循环的话，
 * 端点写错（`<=` 与 `<`）的症状是"高亮多一个字或少一个字"，而那不报错。
 */
export function rangePositions(start: number, end: number): number[] {
  const positions: number[] = [];
  for (let index = start; index < end; index += 1) {
    positions.push(index);
  }
  return positions;
}

/**
 * 计数那一行写什么。
 *
 * 三种情形，各有一条用例：
 *
 * | 情形 | 写什么 |
 * |---|---|
 * | 还没输入 | **空串**（旁边就是空输入框，再写一句是噪音） |
 * | 一处都没找到 | `没有找到` |
 * | 找到了 | `第 N / 共 M 处`，被上限截断时写成 `共 M+ 处` |
 *
 * ⚠️ `index` 是**夹取过的**下标（调用方用 `clampSelection` 算好）。这里不再夹
 * 一次：夹取的规则只有一份（`selection.ts`），而"渲染与判定都用夹过的值"这条
 * 纪律要求调用方在**拿它取命中**之前就夹好 —— 这里再夹一次只会掩盖调用方漏夹。
 *
 * ⚠️ `M+` 那个加号是**载荷**：被截断时写 `共 200 处` 是一句谎话（正文里还有），
 * 而"200+"在界面上一眼能看出"还有更多"。
 */
export function findCountLabel(query: string, index: number, results: FindResults): string {
  if (query.length === 0) {
    return '';
  }
  if (results.hits.length === 0) {
    return t(MESSAGE_KEYS.findNoResults);
  }

  const total = results.truncated ? `${formatCount(results.hits.length)}+` : formatCount(results.hits.length);
  return t(MESSAGE_KEYS.findCount, { index: formatCount(index + 1), total: String(total) });
}
