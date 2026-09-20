/**
 * 表格导出：TSV / CSV / Markdown 三种文本。**纯函数**，一个 DOM 都不碰。
 *
 * ## 吃哪张表由调用方决定
 *
 * 这里的输入是一个 `TableModel`，不管它是"整张表"还是 `applyView()` 交回的
 * "只剩可见列、只剩命中的行"的那一份。**通常应当是后者** —— 用户点"复制"时想
 * 要的是他**看到的**那张表。而这个决定属于调用方（`blocks.ts` 的 table mounter），
 * 不属于这里：这一层只回答"给我一张表，我把它写成文本"。
 *
 * ## 三种格式的规则，一张表说清
 *
 * | | 分隔 | 行尾 | 单元格里的 `\t` | 单元格里的换行 | 转义机制 |
 * |---|---|---|---|---|---|
 * | **TSV** | `\t` | `\n` | → 空格 | → 空格（连续的一起折） | **没有** |
 * | **CSV** | `,` | `\r\n` | 原样 | **原样**（用引号包住） | RFC 4180 双引号 |
 * | **Markdown** | ` \| ` | `\n` | 原样 | → `<br>` | 反斜杠 |
 *
 * * **TSV 为什么"替换"而 CSV"原样"**：TSV 没有任何转义机制（IANA 的
 *   `text/tab-separated-values` 明确说字段里不能有 tab / 换行）。留一个 `\t` 在
 *   字段里，下游看到的是一列凭空多出来。CSV 有标准的引号机制，所以能原样保留。
 * * **CSV 的行尾是 CRLF**：RFC 4180 §2.1 就是这么定的，而 Excel 认它。
 *   TSV 与 Markdown 用 LF —— 一份 TSV 的常见去处是"粘进别处"，CRLF 会多出一堆
 *   `\r`；而 Markdown 要进版本控制，CRLF 会让 diff 全红。**三个行尾不一样是刻意的**，
 *   所以每一种都有一条逐字节断言钉着 —— 免得将来有人"统一一下"。
 * * **最后一行也有行尾换行**。差这一个换行 = 下游每次 diff 都不同。
 * * **参差的行按 `columnCount` 补齐**：三种格式在语法上都是矩形（CSV 尤其会被
 *   下游按列对齐），少一格会让后面整行错位。空串补上，不是"凭空造内容"。
 * * **列数为 0 的表交回空串**（不是一串空行）。
 *
 * ## Markdown 的两条硬规则
 *
 * 1. ⚠️ **先转义反斜杠，再转义管道**。顺序反了不报错、**也能往返**，但字节不同
 *    （`x \| y` 会被写成 8 个反斜杠而不是 3 个），而且偏离了 Markdown 的标准转义
 *    写法。所以这条规则只能靠**逐字节断言**钉住 —— 只断言"往返一致"是抓不住的。
 * 2. ⚠️ **换行写 `<br>`，但往返回来是字面的 `<br>` 文本**。本仓 `html: false`
 *    （HTML 当文本），所以 `<br>` 在渲染树里就是四个字符。这是 Markdown 表格
 *    语法本身的限制（单元格不能跨行），不是本模块的缺陷 —— 但**如实写在这里**，
 *    免得有人以为往返断言能覆盖含换行的语料。
 *
 * 对齐由 `columnAlignments()` 决定（与屏幕上同一份判据）：`left` 写 `---`、
 * `center` 写 `:---:`、`right` 写 `---:`。左对齐写 `---` 而不是 `:---`，是因为
 * `---` 本身就是左对齐，而它更接近用户自己写的形态。
 */

import { columnAlignments } from './columns.ts';
import { type Align, type TableModel, type TableRow } from './model.ts';

/**
 * 三种格式。**这张表是真源**：`ExportFormat` 从它派生，测试遍历它保证每种都有语料。
 */
export const EXPORT_FORMATS = ['tsv', 'csv', 'markdown'] as const;

/** 一种导出格式。 */
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** RFC 4180 §2.1 的行尾。 */
const CSV_ROW_END = '\r\n';

/**
 * 一行一行的单元格文字，**按 `columnCount` 补齐**，表头在前（有的话）。
 *
 * 补齐是三种格式共同的需要（都是矩形格式），所以放在这里一次做完，
 * 三种序列化各自不必再想"参差怎么办"。
 */
function rowsOf(table: TableModel): readonly (readonly string[])[] {
  const rows: string[][] = [];

  for (const row of table.header === null ? [] : [table.header]) {
    rows.push(paddedTexts(row, table.columnCount));
  }
  for (const row of table.body) {
    rows.push(paddedTexts(row, table.columnCount));
  }

  return rows;
}

/** 一行的文字，补齐到 `columns` 个（缺的算空串）。 */
function paddedTexts(row: TableRow, columns: number): string[] {
  const texts: string[] = [];
  for (let column = 0; column < columns; column += 1) {
    texts.push(row.cells[column]?.text ?? '');
  }
  return texts;
}

// ---------------------------------------------------------------------------
// TSV
// ---------------------------------------------------------------------------

/**
 * 单元格里的 tab 与换行**折叠成一个空格**。
 *
 * `[\t\r\n]+` 里的 `+` 是刻意的：`\r\n` 是一个换行，折成两个空格会在视觉上
 * 多出一个空位。TSV 没有转义机制（见文件头），所以只能替换。
 */
function tsvCell(text: string): string {
  return text.replace(/[\t\r\n]+/g, ' ');
}

/** 制表符分隔，行尾 LF，最后一行也有换行。 */
export function toTsv(table: TableModel): string {
  const rows = rowsOf(table);
  if (table.columnCount === 0 || rows.length === 0) {
    return '';
  }
  return `${rows.map((cells) => cells.map(tsvCell).join('\t')).join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * RFC 4180 的字段：含 `,` / `"` / CR / LF 的字段用双引号包住，内部的 `"` 双写。
 *
 * **只在需要时才加引号**（RFC 说的是 "may"，两种都合规）：最小惊讶 + 导出的文本
 * 与用户手写的更接近，diff 也干净。
 */
function csvCell(text: string): string {
  if (!/["\r\n,]/.test(text)) {
    return text;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/** 逗号分隔，行尾 CRLF（RFC 4180），最后一行也有行尾。 */
export function toCsv(table: TableModel): string {
  const rows = rowsOf(table);
  if (table.columnCount === 0 || rows.length === 0) {
    return '';
  }
  return `${rows.map((cells) => cells.map(csvCell).join(',')).join(CSV_ROW_END)}${CSV_ROW_END}`;
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/**
 * 单元格的转义。⚠️ **顺序是载荷性的**（见文件头第 1 条）：
 *
 * 1. `\` → `\\`
 * 2. `|` → `\|`
 * 3. 换行 → `<br>`
 *
 * 反过来先转 `|` 的话，原文里本来就有的 `\` 会被第二次转义，把 `\|` 变成 `\\|`
 * —— 而 `\\|` 里的 `|` 前面是偶数个反斜杠，在表格语法里**不再是被转义的**。
 */
function markdownCell(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n|\r|\n/g, '<br>');
}

/** 表头分隔行里的那一格。 */
function markdownDelimiter(align: Align): string {
  if (align === 'center') {
    return ':---:';
  }
  if (align === 'right') {
    return '---:';
  }
  return '---';
}

/**
 * 一行（`row` 为 `null` 表示"这一行不存在"，用来给没有表头的表造一行空表头）。
 *
 * 没有表头的表也要导出一张**合法**的 Markdown 表格：Markdown 表格语法上必须有
 * 表头行，缺了它整张表就不是表格了。造空表头保住的是"列数与行数一个不丢"
 * （GFM 走不到这条路：`render.ts` 一定产出 `thead`）。
 */
function markdownRow(row: TableRow | null, columns: number): string {
  const cells: string[] = [];
  for (let column = 0; column < columns; column += 1) {
    cells.push(markdownCell(row?.cells[column]?.text ?? ''));
  }
  return `| ${cells.join(' | ')} |`;
}

/** 管道分隔，行尾 LF，最后一行也有换行。 */
export function toMarkdown(table: TableModel): string {
  const columns = table.columnCount;
  if (columns === 0) {
    return '';
  }

  const lines: string[] = [markdownRow(table.header, columns)];
  lines.push(`| ${columnAlignments(table).map(markdownDelimiter).join(' | ')} |`);
  for (const row of table.body) {
    lines.push(markdownRow(row, columns));
  }

  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// 分发
// ---------------------------------------------------------------------------

/**
 * 格式 → 实现。用 `Record` 而不是 `switch`：本仓没有开 `noImplicitReturns`，
 * `switch` 漏一个 `case` **不会**报错，而 `Record` 的键必须齐全 ⇒ 加一种格式
 * 忘了加实现是**类型错误**（`filter.ts` 的比较符表同款）。
 */
const SERIALIZERS: Readonly<Record<ExportFormat, (table: TableModel) => string>> = {
  tsv: toTsv,
  csv: toCsv,
  markdown: toMarkdown,
};

/** 按格式导出。 */
export function serializeTable(table: TableModel, format: ExportFormat): string {
  return SERIALIZERS[format](table);
}
