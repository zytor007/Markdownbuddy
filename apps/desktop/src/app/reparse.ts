/**
 * 重解析时的**增量**：一次编辑之后，上一轮的"每块可见文字"哪些还能照搬。
 *
 * ## 这一层是什么（以及**不是**什么）
 *
 * `md-render` 的 `incremental/` 只交**纯数据**：`mapChange` 说"哪些块被碰到 / 挪到哪"，
 * `planReuse` 说"哪些块的树可以照搬"。它们不知道"编辑"是什么，也不知道谁是调用方。
 * 这个文件是**第一个生产调用方** —— 它把"两份源码之间的差异"翻译成 `SourceChange`，
 * 再把两份渲染的结论接起来。
 *
 * ⚠️ 它**不**省解析。`renderDocument` 仍然是整篇的：块的渲染树不是它自己源码的
 * 函数（`block-isolation.test.ts` 实测：412 块里 22 块切片重渲染后与全文不同，
 * 而那 22 块的字节一个字都没变），所以"只解析变了的块"在语义上不成立。
 * 这里省的是**派生列**：`blockTexts` 是逐块摊平可见文字，O(全文文字)；
 * 没变的那一块没必要再摊一遍。
 *
 * 一句话：**这一批让三层地基第一次有生产消费者，但它不是性能批。**
 * 真正的解析开销一分没少 —— 那件事要等"块级解析"这个语义问题有答案。
 *
 * ## 三个必须写下来的坑
 *
 * ### 1. 旧块号 ≠ 新块号
 *
 * 在中间插一个段落，后面那些块**字节没变**（所以 `touched` 里没有它们、树可以
 * 照搬），但它们的**序号整体后移**。按序号照搬的症状是"复用了别人的树"——
 * 而且不报错，因为两边都是合法的树。
 *
 * 唯一可靠的认法是**按区间认**：`plan.shifted[i]` 是旧块 `i` 的新区间，拿它到
 * 新文档的区间列里找。找不到（块被合并 / 劈开 / 内容变了）就不复用 ——
 * 宁可多摊一次。
 *
 * ### 2. `hole` 为真时**不能**当成"没事"
 *
 * 编辑落在"洞"里（段落之间的空行、引用定义的位置）时 `touched` 是空的，
 * 而下一个段落的树可能真的变了。这一层不直接看 `hole`：它看的是**指纹**
 * （`planReuse` 内部已经这么判了），所以洞里的编辑只要动了 `references` /
 * 脚注 / 标题锚点，`reusable` 就是空的。⚠️ 别在这里补一条"`hole` 为真就全部
 * 重算"——那对"在空行上多敲一个换行"是白丢一次复用，而指纹已经答对了。
 *
 * ### 3. 文本完全相同 ⇒ 整列照搬，**不要**去算 `SourceChange`
 *
 * 去抖窗口里"打字又撤销回来"是常见操作，那时两份文本逐字节相同。`changeBetween`
 * 交回 `null`，这一层如实报 `identical` —— 硬造一个零长变更会让 `planReuse` 走
 * 一遍没意义的路（而 `hole` 那一列还会给出"什么都没碰到"这种半真半假的结论）。
 *
 * ## 判据在 `reparse.test.ts`（纯数据，零 DOM），接线在 `store.ts` 的 `renderOf`
 */

import {
  type BlockRange,
  type GlobalInputs,
  planReuse,
  type ReusePlan,
  type SourceChange,
} from '@markdownbuddy/md-render';

/**
 * 两份源码之间的**一段**连续替换。相同 ⇒ `null`。
 *
 * ## 为什么是"修到最短的公共前后缀"，而不是真的 diff
 *
 * `SourceChange` 只能表达**一处**替换（`md-render` 的候选 (a)：调用方负责翻译
 * 自己的 diff）。而"公共前后缀"给出的这一段**一定是真的**：前缀与后缀之外的
 * 源码逐字节没动，所以替换这一段得到的文本**就是** `after`（判据里有一条
 * 往返断言钉着）。它不保证是最小的那段 —— 但那件事只影响复用的机会多少，
 * 不影响正确性。
 *
 * ## 偏移口径
 *
 * JS 字符串下标（**UTF-16 码元**），与 `BlockRange` / `SourceChange` 同一套。
 *
 * ⚠️ 边界可能落在**代理对中间**（`'a😀b'` → `'a😁b'` 实测给 `{from:2,to:3}`，
 * 两个 emoji 的高低代理各差一位）。这是**允许**的：替换区间盖住的是"变了的那
 * 几个码元"，拼回去仍然逐字节等于 `after`，而"哪个块被碰到"是按区间算的、
 * 与字符边界无关。刻意不去扩到整码点 —— 那会让"前缀之外"多吞一个码元，
 * 反而把没变的东西算成变了。
 */
export function changeBetween(before: string, after: string): SourceChange | null {
  if (before === after) {
    return null;
  }

  const shortest = Math.min(before.length, after.length);

  let prefix = 0;
  while (prefix < shortest && before[prefix] === after[prefix]) {
    prefix += 1;
  }

  // 上界是 `shortest - prefix`，不是 `shortest`：前后缀**不许重叠**，
  // 否则 `to` 会跑到 `from` 左边去（`SourceChangeError` 当场抛）。
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return {
    from: prefix,
    to: before.length - suffix,
    insertedLength: after.length - prefix - suffix,
  };
}

/**
 * 上一份渲染里这一层要用的四样。**全部是纯数据**（没有 DOM、没有 store）。
 *
 * `text` 是必须的：`SourceChange` 是从"上一份源码"与"这一份源码"之间算出来的，
 * 而 `ranges` 只知道位置、不知道字节。
 */
export interface RenderSnapshot {
  readonly text: string;
  readonly ranges: readonly (BlockRange | null)[];
  readonly globals: GlobalInputs;
  /** 上一轮的 `blockTexts`（与 `ranges` 等长）。 */
  readonly blockTexts: readonly string[];
}

/** 这一份渲染里"新"的那一半 —— 它已经解析完了，这里只读。 */
export interface NextRender {
  readonly text: string;
  readonly ranges: readonly (BlockRange | null)[];
  readonly globals: GlobalInputs;
  /** 新文档的块数（`ranges.length` 也行，单独给是为了让调用方不必先切块）。 */
  readonly blockCount: number;
}

/**
 * 这一轮能沿用哪些"每块可见文字"。**判别联合**：三种来源各自带着自己那一半事实。
 *
 * ⚠️ `carried` 与**新**块等长，`null` = 这一块要重算。它是"半成品"而不是最终
 * 那一列 —— 填空由调用方做（它才拿得到 `Block`）。
 */
export type ReuseDecision =
  /** 没有上一份（第一次渲染、或换了一份文档）。`carried` 全是 `null`。 */
  | { readonly kind: 'fresh'; readonly carried: readonly (string | null)[] }
  /** 两份源码逐字节相同 ⇒ 整列照搬（判据 3）。 */
  | { readonly kind: 'identical'; readonly carried: readonly (string | null)[]; readonly reused: readonly number[] }
  /** 算过位置映射与指纹。`plan.reusable` 里认得回来的那些才进 `carried`。 */
  | {
      readonly kind: 'planned';
      readonly plan: ReusePlan;
      readonly carried: readonly (string | null)[];
      readonly reused: readonly number[];
    };

/** `{from}:{to}` —— 区间做键。两个块的区间不会相同（`block-range.test.ts` 钉着不重叠）。 */
function rangeKey(range: BlockRange): string {
  return `${String(range.from)}:${String(range.to)}`;
}

/**
 * 新区间列 → 块号。**重复的键一律作废**（认不回来就不复用，别猜是哪一个）。
 *
 * 重复在今天的口径下不该出现（区间不重叠），所以这一支是"上游坏了"的兜底：
 * 猜一个会让"复用了别人的树"这件事变得可能，而它不报错。
 */
function indexByRange(ranges: readonly (BlockRange | null)[]): Map<string, number> {
  const seen = new Set<string>();
  const index = new Map<string, number>();
  ranges.forEach((range, at) => {
    if (range === null) {
      return;
    }
    const key = rangeKey(range);
    if (seen.has(key)) {
      index.delete(key);
      return;
    }
    seen.add(key);
    index.set(key, at);
  });
  return index;
}

/**
 * 算这一轮能沿用哪些块文字。**本模块唯一的入口。**
 *
 * 三步：文本相同 ⇒ 整列照搬；否则算 `SourceChange` ⇒ `planReuse`；最后**按区间**
 * 把旧块号翻成新块号（坑 1）。
 */
export function carryBlockTexts(
  previous: RenderSnapshot | null,
  next: NextRender,
): ReuseDecision {
  const empty: (string | null)[] = Array.from({ length: next.blockCount }, () => null);

  if (previous === null) {
    return { kind: 'fresh', carried: empty };
  }

  if (previous.text === next.text) {
    // 块数也一定相同（同一份源码 ⇒ 同一棵树），但这里**不假设**：
    // 按较短的那一截照搬，多出来的块留 `null`（会重算）。
    const carried = empty.map((_, at) => previous.blockTexts[at] ?? null);
    const reused = carried.flatMap((text, at) => (text === null ? [] : [at]));
    return { kind: 'identical', carried, reused };
  }

  const change = changeBetween(previous.text, next.text);
  /* c8 ignore next 3 -- 上面那条 `previous.text === next.text` 已经把 null 那一支挡掉了 */
  if (change === null) {
    return { kind: 'fresh', carried: empty };
  }

  const plan = planReuse(previous.ranges, change, previous.globals, next.globals);
  const index = indexByRange(next.ranges);
  const carried = [...empty];
  const reused: number[] = [];

  for (const oldAt of plan.reusable) {
    const range = plan.shifted[oldAt];
    if (range === null || range === undefined) {
      continue;
    }
    const at = index.get(rangeKey(range));
    if (at === undefined) {
      // 旧块在新文档里认不回来：它被合并 / 劈开了。**不复用**，重算。
      continue;
    }
    const text = previous.blockTexts[oldAt];
    if (text === undefined || carried[at] !== null) {
      continue;
    }
    carried[at] = text;
    reused.push(at);
  }

  reused.sort((a, b) => a - b);
  return { kind: 'planned', plan, carried, reused };
}
