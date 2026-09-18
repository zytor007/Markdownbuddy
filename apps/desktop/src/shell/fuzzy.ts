/**
 * 模糊匹配 —— 命令面板（以及将来的文件跳转）共用的**打分器**。
 *
 * ## 什么叫"模糊"
 *
 * 查询是候选串的一个**子序列**：字符按顺序出现即可，中间可以跳过东西。
 * 于是 `'编源'` 能命中 `'切到下一档（阅读 → 编辑 → 源码）'`，而 `'源编'` 不能 ——
 * 顺序是硬要求。这条与"子串匹配"的差别就是面板能不能用的分界：
 * 用户不会把一条命令的标题一字不差地打全。
 *
 * ## 四条定死的口径（每条都有会红的用例）
 *
 * 1. **大小写不敏感，但不做 Unicode 归一化。**
 *    `'open'` 命中 `'openDocument'`；而 `'e'` **不**命中 `'É'`。归一化要引一张
 *    兼容分解表，而"哪些字符算同一个"是一个**产品决定**，不该藏在一个打分器里。
 *    真要做，先拿一条用例把口径钉住再改。
 * 2. **按码点切，不按 UTF-16 码元。** 用 `Array.from` 而不是 `candidate[i]`。
 *    emoji（`'🐛'`）在 UTF-16 里是两个码元，按码元切会**从中间劈开** ——
 *    命中位算在半个字符上，高亮那一段渲染出来是乱码。
 *    ⇒ 返回的 `positions` 是**码点下标**，渲染一律走 `highlightSegments`。
 * 3. **空查询匹配一切**（`score: 0`、`positions: []`），不是 `null`。
 *    面板打开的第一帧查询就是空的，交回 `null` 会让清单空着 ——
 *    而"什么都没输入"的语义是"给我看全部"，不是"没有匹配"。
 * 4. **分数一定是整数。** 排序要可复现：浮点权重会让两条候选的先后在不同机器上
 *    抖动，而症状是"有时候第一条是它、有时候不是"，没人能复现。
 *
 * ## 打分：**枚举起点取最优**，不是贪心取最左
 *
 * 这是本模块唯一一处"多做了一步"的地方，值得说清代价与理由。
 *
 * 贪心取最左（从串首往后，每个查询字符取它能取到的第一个）是最省事的写法，
 * 而它在**路径**上会给出很难看的结果：查 `'store'` 打 `'src/app/store.ts'`，
 * 贪心给的是 `[0,9,10,11,12]` —— 高亮成 `s` 与 `tore` 两截，而用户想看到的是
 * 那一段 `store`。原因很具体：第一个 `s` 落在 `'src'` 里，它白拿"串首算词首"
 * 那 2 分，却要为中间跳过的 8 个码点付 8 分 —— 净下来是 **11 分**，
 * 而紧凑对齐 `[8..12]` 是 **15 分**。⇒ 分数自己就能把紧凑那个挑出来。
 *
 * ⇒ 改成对**每一个可能的起点**各算一遍，取分最高的那个；同分取**跨度更小**的
 *（`last − first`）。
 *
 * ⚠️ 跨度那条**不是装饰**，但它**不是 `'store'` 那条例子的载荷** —— 上面那两处
 * 分数并不相等，跨度从未参与。它有自己的载荷：查 `' a'` 打 `'  ba'` 时两个起点
 * **都是 2 分**（一个多付一格前缀、少跳一格，正好抵消），只有跨度能分出高下。
 * 写用例时别把这两件事混进同一格 —— 混了就会得到"看着在测跨度、其实在测分数"
 * 的假绿（本批的突变验证就是被这条绊倒的）。
 *
 * ⚠️ 代价是 O(候选长 × 查询长)。命令是几十条、每条几十个码点，量不出来；
 * 将来给文件列表（几千条、每条一二百码点）用之前先量一次。
 * 也不要以为这是"最优对齐"：每个起点只做一次**贪心左倾**，真正的全局最优要 DP，
 * 而 DP 的判据与这里的用例是两套东西 —— 真换的时候用例要重写。
 *
 * ## 权重（都是 2 的幂，方便肉眼对账）
 *
 * | 事件 | 分 |
 * |---|---|
 * | 命中一个字符 | `+1` |
 * | 紧挨着上一个命中（连续） | `+4` |
 * | 命中在**词首**（串首 / 分隔符后 / 小驼峰的大写字母） | `+2` |
 * | 第一个命中之前跳过的每个码点 | `−1` |
 * | 第一个与最后一个命中之间跳过的每个码点 | `−1` |
 *
 * ⚠️ 最后两项**都不能删**，但它们的作用**不对称**（下面两个数都是实测值）：
 *   · 删掉"内部跳跃"那项、只留 `− first` ⇒ `'store'` 那条退回贪心的散开结果
 *     （`[0,9,…]` 拿 19 分压过紧凑的 15 分）。
 *   · 删掉"前缀"那项、只留 `− skipped` ⇒ 命中靠后的候选不再吃亏
 *     （`'字'` 打 `'增大正文字号'` 从 `−3` 变成 `+1`）。
 * 而两项**合起来**等于 `命中数 − 最后命中位置 − 1` —— 也就是 `−first` 与 `−skipped`
 * 里的 `first` 恰好**互相约掉**了（实测：把 `first` 钉死成 `−1`，分数一字不差）。
 * `first` 留着是因为 `span` 要用它，而 `span` 是同分时的唯一判据 ⇒
 * **别把 `first` 当死变量删掉**，也别因为"分数里看不见它"就以为它没用。
 *
 * 分数**只用来排序**。这里没有"超过多少分才算匹配"这种阈值 —— 阈值一旦定错，
 * 症状是"有些命令怎么打都搜不出来"，而那看起来像面板坏了。
 * 排除由 `fuzzyMatch` 交回 `null` 表达，只有一种：**子序列不存在**。
 */

/** 命中一个字符。 */
const HIT = 1;

/** 紧挨着上一个命中。 */
const CONSECUTIVE = 4;

/** 命中在词首。 */
const BOUNDARY = 2;

/**
 * 命中落在它**后面**那个码点上时算"词首"的字符。
 *
 * 只列我们自己文案里真的会出现的那些（标题里的 `…` / 全角括号、路径里的
 * `/` 与 `\`、连字符与下划线）。列全所有 Unicode 分隔符是另一回事 ——
 * 那是一份没人验的表，而它漏一格的症状只是"高亮少亮一点"。
 */
const SEPARATORS: ReadonlySet<string> = new Set([
  ' ',
  '\t',
  '/',
  '\\',
  '-',
  '_',
  '.',
  '·',
  ':',
  '：',
  '，',
  '（',
  '）',
  '|',
]);

/** 一次命中的结果。 */
export interface FuzzyMatch {
  /** 越大越相关。**只用于排序**，不要拿它跟某个阈值比。 */
  readonly score: number;
  /** 命中字符的**码点下标**，严格升序。渲染走 `highlightSegments`。 */
  readonly positions: readonly number[];
}

/**
 * 这个码点算不算"词首"。
 *
 * 三种情况：串首、前一个码点是分隔符、前一个是小写而自己是大写（小驼峰）。
 * ⚠️ 第三种的两个附加判据不是装饰：中文与数字**没有大小写**，
 * `'换'.toUpperCase()` 与 `'换'.toLowerCase()` 都是它自己 —— 少了
 * `current !== lower` 那一句，`'切换到编辑态'` 里**每一个**汉字都会被判成词首，
 * 于是"连续命中"的加分被词首加分淹掉，排序看起来就是随机的。
 */
function isBoundary(chars: readonly string[], index: number): boolean {
  const previous = chars[index - 1];
  const current = chars[index];

  // ⚠️ `previous === undefined` **就是"串首"那一格**：`chars[-1]` 是 `undefined`。
  // 它**不是**一道越界防御（命中位由 `measure` 保证在范围内），别把它当成错误分支
  // "顺手删掉" —— 删了之后串首就不再算词首，而症状是"以该字开头的候选不再排前面"。
  // 另一条 `current === undefined` 才是类型层的需要（`noUncheckedIndexedAccess`）。
  if (previous === undefined || current === undefined) {
    return true;
  }

  if (SEPARATORS.has(previous)) {
    return true;
  }

  return (
    previous === previous.toLowerCase() &&
    current !== current.toLowerCase() &&
    current === current.toUpperCase()
  );
}

/**
 * 从 `start` 起做一次贪心左倾：每个查询字符取它能取到的**第一个**。
 *
 * 子序列不存在时交回 `null`（这是唯一的"不匹配"）。
 */
function alignFrom(
  chars: readonly string[],
  wanted: readonly string[],
  start: number,
): readonly number[] | null {
  const positions: number[] = [];
  let cursor = start;

  for (const character of wanted) {
    // ⚠️ 逐码点小写化后再比，**不是**先把整串 `toLowerCase()` 再逐位对：
    // `'İ'.toLowerCase()` 是**两个**码点，整串转换会让下标与 `chars` 错位 ——
    // 于是命中位指向隔壁的字符，不报错、只是高亮错一格。
    const target = character.toLowerCase();

    let found = -1;
    for (let index = cursor; index < chars.length; index += 1) {
      const at = chars[index];
      if (at !== undefined && at.toLowerCase() === target) {
        found = index;
        break;
      }
    }

    if (found < 0) {
      return null;
    }

    positions.push(found);
    cursor = found + 1;
  }

  return positions;
}

/** 一次对齐的两个度量：分数，以及跨度（同分时的第二判据）。 */
interface Alignment {
  readonly score: number;
  readonly span: number;
}

/**
 * 量一次对齐。
 *
 * `positions` **非空**由调用方保证（空的那次在 `alignFrom` 里已经出局）——
 * 所以下面没有"`positions` 是空的怎么办"那种分支：写了也永远走不到，
 * 而一条走不到的分支在下一个人眼里是一条**真的**守卫（第三批那条教训）。
 */
function measure(chars: readonly string[], positions: readonly number[]): Alignment {
  let score = 0;
  let previous = -1;
  let first = -1;
  let last = -1;

  for (const position of positions) {
    score += HIT;
    // ⚠️ `previous >= 0` 那半句是**必须**的，不是防御：`previous` 的初值是 `-1`，
    // 于是"第一个命中恰好落在下标 0"时 `position === previous + 1` 也成立 ——
    // 它会白拿一次连续加分。症状是"打一个字时所有以该字开头的命令同分"，
    // 排序退回按长度排，看起来像"打分器没生效"。
    if (previous >= 0 && position === previous + 1) {
      score += CONSECUTIVE;
    }
    if (isBoundary(chars, position)) {
      score += BOUNDARY;
    }
    if (first < 0) {
      first = position;
    }
    previous = position;
    last = position;
  }

  const skipped = last - first + 1 - positions.length;
  return { score: score - first - skipped, span: last - first };
}

/**
 * 在 `candidate` 里找 `query`。
 *
 * 找不到（子序列不存在）交回 `null`；找得到交回分数与命中位。
 * 空查询交回 `{ score: 0, positions: [] }` —— 见文件头注第 3 条。
 */
export function fuzzyMatch(query: string, candidate: string): FuzzyMatch | null {
  const wanted = Array.from(query);
  if (wanted.length === 0) {
    return { score: 0, positions: [] };
  }

  const chars = Array.from(candidate);
  // 早退：子序列不可能比候选还长。省掉一轮扫描，也让"查询比候选长"这条
  // 有一个**不依赖起点枚举**的判据。
  if (wanted.length > chars.length) {
    return null;
  }

  let best: readonly number[] | null = null;
  let bestScore = 0;
  let bestSpan = 0;

  for (let start = 0; start < chars.length; start += 1) {
    const positions = alignFrom(chars, wanted, start);
    if (positions === null) {
      continue;
    }

    const { score, span } = measure(chars, positions);
    // 严格大于才换 —— 于是"同分同跨度"时留下的是**起点更靠前**的那个（确定性）。
    if (best === null || score > bestScore || (score === bestScore && span < bestSpan)) {
      best = positions;
      bestScore = score;
      bestSpan = span;
    }
  }

  return best === null ? null : { score: bestScore, positions: best };
}

/** 一段连续的文本，以及它是不是命中。 */
export interface HighlightSegment {
  readonly text: string;
  readonly hit: boolean;
}

/**
 * 命中位必须是**严格递增的整数**且落在串内 —— 否则当场抛。
 *
 * 越界 / 乱序 / 重复都是**编程错误**，不是用户输入：`positions` 只该来自
 * 同一条候选上的 `fuzzyMatch`。悄悄跳过会让高亮少一段而**没有任何症状**
 *（看起来像"这个字就是没匹配上"），而那正是最难查的一类。
 */
function assertPosition(position: number, previous: number, length: number): void {
  if (!Number.isInteger(position) || position <= previous || position >= length) {
    throw new Error(
      `命中位必须是严格递增的整数且落在 [0, ${String(length)}) 里，` +
        `收到 ${String(position)}（上一个 ${String(previous)}）`,
    );
  }
}

/** 追加一段；与上一段同类时**合并**，免得渲染出一堆只含一个字的 `<span>`。 */
function appendSegment(segments: HighlightSegment[], text: string, hit: boolean): void {
  const last = segments[segments.length - 1];
  if (last !== undefined && last.hit === hit) {
    segments[segments.length - 1] = { text: last.text + text, hit };
    return;
  }
  segments.push({ text, hit });
}

/**
 * 把命中位切成**可直接渲染**的段（命中 / 未命中交替）。
 *
 * 组件里因此不需要自己按下标 `slice` —— 那件事一旦做错（拿 UTF-16 下标去切
 * 码点下标）就是"高亮歪了一格"，而它不报错。切段放在这里，代理对那一条
 * 才有地方钉。
 */
export function highlightSegments(
  candidate: string,
  positions: readonly number[],
): readonly HighlightSegment[] {
  const chars = Array.from(candidate);

  const hits = new Set<number>();
  let previous = -1;
  for (const position of positions) {
    assertPosition(position, previous, chars.length);
    hits.add(position);
    previous = position;
  }

  const segments: HighlightSegment[] = [];
  chars.forEach((character, index) => {
    appendSegment(segments, character, hits.has(index));
  });

  return segments;
}
