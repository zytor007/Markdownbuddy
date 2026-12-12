/**
 * 单元格的数值判定。**排序与数字列判定共用这一份**。
 *
 * ## 为什么单独抽出来
 *
 * `1,024` 是不是数字？`12%` 呢？`2026-09-13` 呢？`1.2.3` 呢？`v1.2` 呢？
 * 这几个问题的答案决定了两件事，而且**错了都不会报错**：
 *
 * 1. **列要不要右对齐** —— 判错的症状是"一列文字被右对齐"或"一列数字左对齐"，
 *    两种都只是"看起来差点意思"，没人会去查代码。
 * 2. **排序按什么比** —— 若按字符串比，`9` 会排在 `10` 后面（字典序 `'9' > '10'`）。
 *    用户会以为排序坏了，但界面上没有任何异常。
 *
 * 两个消费者共用一份判定，才不会出现"右对齐了但按字符串排"这种半对。
 *
 * ## 判据是**保守**的：宁可不认，不可认错
 *
 * 认错的代价不对称：
 *
 * * 把一个数字列判成文本列 → 左对齐、按字符串排。**难看，但一眼看得出**。
 * * 把一个文本列判成数字列 → 右对齐。`版本号 1.2.3`、`日期 2026-09-13`
 *   这类"像数字的文本"一旦被右对齐，整列会歪，而且**看起来像排版 bug 而不像数据问题**。
 *
 * 所以这里只认**明确的数值写法**，其余一律 `text`。反例（都是刻意不认的）：
 * `1.2.3`（两段小数）、`2026-09-13`（日期）、`v1.2`（有字母）、`1e5`（科学计数法，
 * 表格里罕见而且容易和编号混淆）、`１２３`（全角数字）、`0x1F`（十六进制）。
 * 将来真要支持某一个，就**明确地**加进来并配一条用例。
 *
 * ## 允许多个数字的写法（都出自真实文档）
 *
 * | 写法 | 认 | 说明 |
 * |---|---|---|
 * | `42` `-7` `+3` | ✅ | |
 * | `1,024` `12,345,678` | ✅ | 千分位**必须成组**（`10,24` 不认） |
 * | `3.14` `-0.5` | ✅ | 小数点后必须有数字（`1.` 不认） |
 * | `12%` `-3.5%` | ✅ | 排序值取 **12**（按显示的数字排，不折算成 0.12） |
 * | `¥1,024` `$1.5` `100€` | ✅ | 货币符号可在前或后，取自一张**显式**的表 |
 * | `` (空) | — | `blank`，不参与"是不是数字"的判断 |
 */

/** 认得的货币符号。**显式列举**，不做"任何非数字字符都当货币"那种宽松猜测。 */
const CURRENCY = '¥￥$€£₩￡¢';

/** 千分位成组、可选小数、可选尾百分号。 */
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/** 单元格的数值语义。 */
export type CellValue =
  /** 明确的数值。`value` 是用来排序的那个数。 */
  | { readonly kind: 'number'; readonly value: number; readonly text: string }
  /** 空（或只有空白）。 */
  | { readonly kind: 'blank'; readonly text: string }
  /** 其余一切。 */
  | { readonly kind: 'text'; readonly text: string };

/**
 * 判一个单元格的数值语义。
 *
 * @param raw 单元格的**可见文字**（`flattenText()` 的结果，不含 Markdown 标记）。
 */
export function classifyCell(raw: string): CellValue {
  const text = raw;
  const trimmed = raw.trim();

  if (trimmed === '') {
    return { kind: 'blank', text };
  }

  const stripped = stripCurrency(trimmed);
  const percent = stripped.endsWith('%');
  const numeric = percent ? stripped.slice(0, -1) : stripped;

  if (!PLAIN_NUMBER.test(numeric)) {
    return { kind: 'text', text };
  }

  const value = Number(numeric.includes(',') ? numeric.replace(/,/g, '') : numeric);
  // `Number()` 对 `1e400` 之类会给 Infinity；虽然上面的正则已经排除了指数，
  // 但这里仍然守一道 —— 一个 Infinity 进了排序比较会让顺序变成依赖实现的怪结果。
  if (!Number.isFinite(value)) {
    return { kind: 'text', text };
  }

  return { kind: 'number', value, text };
}

/**
 * 去掉前后可能出现的货币符号（**至多一个**，且两侧不允许同时有）。
 *
 * 返回去掉符号后的串；不含符号时原样返回。`12¥%` 这种既不合法也不会被正则接受，
 * 所以这里只做"摘掉一个符号"，剩下的交给 `PLAIN_NUMBER` 判。
 */
function stripCurrency(value: string): string {
  if (value === '') {
    return value;
  }

  const first = value[0] ?? '';
  const last = value[value.length - 1] ?? '';

  if (CURRENCY.includes(first) && !CURRENCY.includes(last)) {
    return value.slice(1).trim();
  }
  if (CURRENCY.includes(last) && !CURRENCY.includes(first)) {
    return value.slice(0, -1).trim();
  }
  return value;
}

/**
 * 排序用的比较值。数字给数值，其余给 `null`。
 *
 * 单独导出（而不是让调用方 `classifyCell(...).kind === 'number' ? ... : null`），
 * 是为了让"排序用的就是判定用的那一份解析"这件事在类型上就成立。
 */
export function numericValue(raw: string): number | null {
  const classified = classifyCell(raw);
  return classified.kind === 'number' ? classified.value : null;
}

/** 这个单元格是不是明确的数值。 */
export function isNumericCell(raw: string): boolean {
  return classifyCell(raw).kind === 'number';
}
