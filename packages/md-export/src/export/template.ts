import { copyFor, type PublicationLanguage } from './copy.ts';
/**
 * 模板 preamble：把「档位 × 版式」翻译成 Typst 源码的前导部分。
 *
 * ## 这一层是什么
 *
 * 纯函数：进（档位、版式令牌、封面/页眉那几项元信息），出一段 **Typst 源码**。
 * 不碰文件系统、不 spawn、不读全局状态 —— 与 `typst.ts` 同一条纪律。
 * 它产出的那一段会被 `exportTypst` 拼在正文前面，构成一份可直接编译的 `.typ`。
 *
 * ## 为什么"档位"与"版式"是两个参数而不是一张表
 *
 * 4 种版式 × 2 个档位 = 8 个组合。做成一维枚举就是 8 个名字，下一批加一档
 * 变成 12 个、再加一档 16 个 —— 指数爆炸。两个正交维度各给一个参数，
 * 组合由调用方现算（`docs/05-T11` 的 T11c 一节把这条写成了硬要求）。
 *
 * Typst 侧的两档（`TypstTier`）：
 *
 * * **好**（`good`，默认）= Typst 的默认外观 + **分页正确** + 页码。
 * * **精**（`fine`）= 好档再加封面 / 页眉 / 目录 / 标题编号。
 *
 * ⚠️ `docs/02` §4.7 的三档里第三档 **快**（浏览器 Print CSS）已落地（快档批）：
 * 它在 `TemplateTier` 里（`= TypstTier | 'fast'`），但**不在** `TypstTier` 里 ——
 * `buildPreamble` / `exportTypst` 只收 `TypstTier`，于是 fast **类型上就到不了**
 * Typst 生成器（不是靠运行时兜底）。快档走桌面的浏览器打印出口（`export/print.ts`），
 * 由 `planExport` 把 `pdf + fast` 路由过去。`TEMPLATE_TIERS` 仍只有两档：快档没有
 * preamble、也没有探针格，混进去会让"加一档忘了重跑探针"那道闸失效。
 *
 * ## 「好」档为什么不是"什么都不设"
 *
 * `docs/02` §4.7 把"好"档描述成"Typst 默认模板（分页正确：表格行不跨页、代码块
 * 整体下移）"。**实测推翻了后半句的默认性**：Typst 0.15.1 在单元格里含独立盒子
 * （`#block` 这类）时，会把表格行**从中间断开** —— 默认**不**保证行不跨页。
 * 所以"好"档也必须显式写那条 `#show table.cell`（见下面 `TABLE_ROW_GUARD`），
 * 否则它兑现不了 `docs/02` 承诺的那件事。
 *
 * 这就是本文件里 `TABLE_ROW_GUARD` 单独抽成一个常量、并在两档里都出现的原因：
 * 它不是"精档的锦上添花"，是"好档的最低保证"。
 *
 * ## 反过来的那个坑
 *
 * 让表格不跨页还有另一种写法 —— 把整张表包进 `#block(breakable: false)`。
 * **别用**：实测 20 行的表会整张塞进 1 页（内容溢出纸外、被裁掉），而
 * 编译退出码是 0、页数还变少了。这是最坏的一类错法（看着成功、内容没了）。
 * 所以 `typst-facts.json` 里专门留了一格记这件事。
 */

import { escapeTypst } from './escape.ts';
import {
  A4_WIDTH_MM,
  MARGIN_BOTTOM_MM,
  MARGIN_TOP_MM,
  type FontRole,
  type LayoutTokens,
} from './layout.ts';

/**
 * Typst 侧真正实现了 preamble 的两档。`buildPreamble` / `exportTypst` 只收它 ——
 * 「快」档（浏览器 Print CSS）走的是另一条出口，**类型上就到不了 Typst 生成器**。
 */
export type TypstTier = 'good' | 'fine';

/**
 * 模板档位（`docs/02` §4.7 的三档）。好 / 精是 Typst 出口（`TypstTier`），
 * 快是浏览器 Print CSS 出口。快档落地时扩这个类型（加法）；Typst 那一侧仍只收
 * `TypstTier`，于是"调用方传 fast 进 Typst 生成器"在编译期就不成立。
 */
export type TemplateTier = TypstTier | 'fast';

/** 默认档位。`docs/02` §4.7 说"好"是"默认推荐"。它也是 Typst 侧的默认。 */
export const DEFAULT_TIER: TypstTier = 'good';

/**
 * Typst 侧的两个档位，顺序即"从简到繁"。**不含 fast** —— 快档没有 Typst preamble，
 * 也没有探针格。这个常量有两个用处，都不是装饰：`template.test.ts` 遍历它做
 * "两档都要 / 两档互相排除"的对称断言、`facts.test.ts` 拿它与探针跑过的
 * `真产物 · <档位>/<版式>` 那八格**双向对账**（加一档忘了重跑探针 ⇒ 红）。
 * 面板的档位选择器按格式取桌面的 `tiersFor`，不是直接拿这份。
 */
export const TEMPLATE_TIERS: readonly TypstTier[] = ['good', 'fine'];

/**
 * 模板的元信息。**只对"精"档有意义** —— 好档没有封面，也就没有标题可写。
 *
 * 全部字段都是可选的：一个都没有时，精档仍然要产出一份**编译得过**的文档
 * （封面用兜底标题、页眉用兜底文字），而不是产出半截语法。
 */
export interface TemplateOptions {
  /** Typst hyphenation and Latin font preference. */
  readonly language?: PublicationLanguage;
  /** 封面标题。缺省时用 `未命名文档`。 */
  readonly title?: string;
  /** 封面副标题。 */
  readonly subtitle?: string;
  /** 封面上的作者 / 单位。 */
  readonly author?: string;
  /** 封面上的日期。缺省时**不写这一行**（不替用户编一个日期）。 */
  readonly date?: string;
  /** 页眉左侧的文字。缺省时用 `title`。 */
  readonly headerText?: string;
  /** 要不要在正文前插目录。默认要。 */
  readonly outline?: boolean;
}

/**
 * 字体栈：**随包字体优先，然后系统字体**。
 *
 * 每一路的第一项都是随包的思源字体（`apps/desktop/src-tauri/fonts/`，由
 * `tools/subset-fonts.py` 从上游生成），后面的几项是各平台常见的同族字体。
 * 栈的用处是"总有一个能中" —— 但**别把它当成字体真的生效了**：
 *
 * ⚠️ 实测（Typst 0.15.1）：栈里**一个都没有**时，Typst 只打一行
 * `warning: unknown font family: …`，**退出码仍然是 0**，PDF 照常产出、
 * 中文照常抽得出来 —— 因为系统拿别的字体兜了底。也就是说
 * **"抽到了中文"证明不了字体对**。唯一的硬判据是 PDF 里嵌入的字体名
 * （见 `tools/probe-typst.py` 的 `templates.fonts`）。
 */
const FONT_STACKS: Readonly<Record<FontRole, readonly string[]>> = {
  sans: ['Noto Sans SC', 'Source Han Sans SC', 'Microsoft YaHei', 'PingFang SC'],
  serif: ['Noto Serif SC', 'Source Han Serif SC', 'SimSun', 'Songti SC'],
};

/**
 * **表格行不被拦腰切开的唯一保证。**
 *
 * 实测（Typst 0.15.1，`typst-facts.json` 的 `templates.tableRows`）：
 * 单元格里含 `#block(height: …)` 这类独立盒子时，一个 20 行的表会被断成
 * "行 1..10 在上一页、行 11 从中间切开" —— 行号留在上一页、单元格下半截
 * 掉到下一页。加上这一行之后同样的表不再被切。
 *
 * 之所以用 show rule 而不是让生成器逐格去封：表格是 `typst.ts` 生成的，
 * 逐格封要在**每一个** `#table` 的构造点上记得这件事，而漏一个就是一处
 * 静默的排版事故。放在 preamble 里则是"一次写对，处处生效"。
 */
export const TABLE_ROW_GUARD = '#show table.cell: it => block(breakable: false, it)';

/**
 * 列表项段落不首行缩进 —— 与 CSS 出口的 `li > p { text-indent: 0 }` 同口径。
 *
 * ⚠️ 论文档的 `first-line-indent: (amount: 2em, all: true)` 会落到**每一个**段落上，
 * 包括列表项的续段。T11g 把第二段修成真段落后这件事才显形：续段首行缩进 2em，而首段
 * 摊在标记后面不缩 ⇒ 同一个列表项里两段长得不一样。CSS 出口（T11f）给 `li > p` 设了
 * `text-indent: 0`，Typst 出口这边用 show rule 豁免列表项，两个出口对齐。
 * 实测（Typst 0.15.1）：`#show list.item` 对 markup 列表（`- …`）生效 —— 续段回到
 * 内容列、正文段落仍缩进；嵌套列表项也是 `list.item`，递归生效。只在有首行缩进的档
 * （论文）里加，别的档没有缩进可豁免。
 */
export const LIST_INDENT_GUARD = '#show list.item: it => { set par(first-line-indent: 0em); it }';

/**
 * **围栏代码块不被拦腰切开的唯一保证**（`docs/02` 验收"代码块不被截断"）。
 *
 * 实测（Typst 0.15.1，`typst-facts.json` 模板段）：`typst.ts` 把代码块渲染成
 * `#raw("…", block: true)`，而它**默认是可以跨页的** —— 把一段 30 行的代码推到
 * 页边界附近，首行留在上一页、其余掉到下一页（PDF 逐页抽文本：LINE01 与 LINE30
 * 落在两页）。加上这个 show rule 后，整块移到下一页，不再被切。
 *
 * 与 [`TABLE_ROW_GUARD`] 同款理由用 show rule 而不是逐块封：代码块由 `renderCodeBlock`
 * 产出，逐块封要在每个产出点记得这件事；放 preamble 里"一次写对，处处生效"，且两档都要
 * （"代码块不被截断"不是 Typst 的默认行为）。`raw.where(block: true)` 只命中块级 raw
 * （即代码块）；行内代码是 `block: false` 不受影响。
 *
 * ⚠️ 高于一页的代码块：实测 `breakable: false` 不报错、内容齐全（100 行逐标记核对都在），
 * 与表格行围栏同口径 —— 宁可整块占位也不拦腰切。
 */
export const CODE_BLOCK_GUARD = '#show raw.where(block: true): it => block(breakable: false, it)';

/** 缺省封面标题。**不猜用户的标题**，只保证语法完整。 */


/** 封面与版心之间的固定边距（mm）。封面本来就该比正文松。 */
const COVER_MARGIN_MM = 30;

/** 数字转 Typst 字面量：最多两位小数，去掉尾随的 0。 */
function num(value: number): string {
  return Number.parseFloat(value.toFixed(2)).toString();
}

/** 由版心宽度推左右页边距。 */
function marginX(tokens: LayoutTokens): number {
  return (A4_WIDTH_MM - tokens.measureMm) / 2;
}

/** 一行 `#set page(...)` 的页边距部分。 */
function marginClause(tokens: LayoutTokens): string {
  return `(x: ${num(marginX(tokens))}mm, top: ${num(MARGIN_TOP_MM)}mm, bottom: ${num(MARGIN_BOTTOM_MM)}mm)`;
}

/** `#set text(...)`。字体栈逐项转义（字体名里出现 `"` 会截断字符串）。 */
function fontStack(tokens: LayoutTokens, latinFirst: boolean): string {
  const stack = FONT_STACKS[tokens.fontRole].map((name) => `"${name.replaceAll('"', '\\"')}"`);
  if (latinFirst) stack.unshift('"Libertinus Serif"');
  return stack.join(', ');
}

function textClause(tokens: LayoutTokens, language = 'zh'): string {
  const features = tokens.tabularFigures ? ', features: ("tnum",)' : '';
  return `#set text(font: (${fontStack(tokens, language === 'en')}), size: ${num(tokens.fontSizePt)}pt, lang: "${language}"${features})`;
}

/**
 * 令牌的"段距"（段与段之间**额外**多出来的空）→ Typst 的 `par.spacing`。
 *
 * ⚠️ 两者**不是同一个量**。Typst 的 `spacing` 在段落边界上**取代** `leading`，
 * 而不是加在它上面 —— 实测（11pt、`leading: 0.8em`）：`spacing: 0em` 时两段比
 * 两行**近 8.8pt**，`spacing: 0.8em` 时与两行**一样**，`1.7em` 时多 9.9pt。
 * 也就是说 `spacing: 0em` 不是"段间不加空"，而是**相邻两段叠在一起**：上一段的
 * 末行与下一段的首行压成一条。论文档曾经就是这样出 PDF 的，编译、分页、导出全绿。
 *
 * 所以 `段距 0` 必须翻译成 `spacing = leading`（与行间同距），一般地
 * `spacing = leading + 段距`。这也让两个出口的"段距"是同一个意思：CSS 那边的
 * `margin` 本来就是加在行高之外的。
 */
export function parSpacingEm(tokens: LayoutTokens): number {
  return tokens.leadingEm + tokens.paragraphSpacingEm;
}

/**
 * `#set par(...)`。
 *
 * ⚠️ 三个参数都**显式写出来**，哪怕值等于 Typst 的默认值：
 * `spacing` 的默认是 `1.2em`，与任何一档的 `leading + 段距` 都对不上。
 */
function parClause(tokens: LayoutTokens): string {
  const parts = [
    `justify: ${tokens.justify}`,
    `leading: ${num(tokens.leadingEm)}em`,
    `spacing: ${num(parSpacingEm(tokens))}em`,
  ];
  if (tokens.textIndentEm > 0) {
    // `all: true` 让**每一段**都缩进（含段首那一行）。默认的 `all: false` 只缩
    // "紧跟在前一段之后"的段落，中文论文的惯例是每段都缩 —— 这也是实测确认过
    // 的写法（`typst-facts.json` 的 `templates.indent`）。
    parts.push(`first-line-indent: (amount: ${num(tokens.textIndentEm)}em, all: true)`);
  }
  return `#set par(${parts.join(', ')})`;
}

/** 精档的页眉：封面不显示，正文页显示一行字 + 一条细线。 */
function headerClause(headerText: string): string {
  return [
    '#set page(header: context {',
    '  // ⚠️ 这里用的是**物理页号**（封面 = 1）。所以"封面不显示页眉"这条判断',
    '  // 写成 > 1 就对了；而正文第一页虽然页码重新从 1 数，物理页号仍是 2。',
    '  if counter(page).get().first() > 1 {',
    '    set text(size: 9pt, fill: luma(40%))',
    '    line(length: 100%, stroke: 0.4pt + luma(75%))',
    '    v(2pt)',
    `    [${headerText}]`,
    '  }',
    '})',
  ].join('\n');
}

/**
 * 精档的封面页。
 *
 * 用 `#page(…)` 而不是 `#pagebreak()`：`#page` 能一次性关掉页眉、页脚与页码
 * 计数，而 `#pagebreak()` 只能断开 —— 那样封面会带上页眉和页码。
 */
function coverClause(options: TemplateOptions): string {
  const title = escapeTypst(options.title?.trim() || copyFor(options.language).untitled);
  const lines = [
    '  #v(45mm)',
    `  #align(center)[#text(size: 24pt, weight: "bold")[${title}]]`,
  ];
  if (options.subtitle !== undefined && options.subtitle.trim() !== '') {
    lines.push('  #v(8mm)');
    lines.push(
      `  #align(center)[#text(size: 12pt, fill: luma(45%))[${escapeTypst(options.subtitle.trim())}]]`,
    );
  }
  if (options.author !== undefined && options.author.trim() !== '') {
    lines.push('  #v(30mm)');
    lines.push(`  #align(center)[#text(size: 11pt)[${escapeTypst(options.author.trim())}]]`);
  }
  if (options.date !== undefined && options.date.trim() !== '') {
    lines.push('  #v(4mm)');
    lines.push(`  #align(center)[#text(size: 10pt, fill: luma(45%))[${escapeTypst(options.date.trim())}]]`);
  }
  return [
    '// 封面：独立一页，关掉页眉、页脚与页码计数。',
    `#page(header: none, footer: none, numbering: none, margin: ${num(COVER_MARGIN_MM)}mm)[`,
    ...lines,
    ']',
  ].join('\n');
}

/**
 * 生成一段模板 preamble。
 *
 * 返回值以换行结尾、且以**空行**收尾 —— 拼接时不必再补分隔，
 * 也不会出现"最后一行紧跟正文第一个字"那种把语法粘坏的情况。
 */
export function buildPreamble(
  tier: TypstTier,
  tokens: LayoutTokens,
  options: TemplateOptions = {},
): string {
  const fine = tier === 'fine';
  const lines: string[] = [
    `// MarkdownBuddy 导出 · 模板「${fine ? '精' : '好'}」· 版式「${tokens.label}」`,
    '// 这一段由程序按模板档位与版式令牌生成；手工改动会在下次导出时丢失。',
    '',
    '#set page(',
    '  paper: "a4",',
    `  margin: ${marginClause(tokens)},`,
    '  numbering: "1",',
    ')',
  ];

  if (tokens.background !== undefined) {
    // 信纸的整页底色。⚠️ 这一项会印满整张纸，见 `layout.ts` 里的说明。
    lines.push(`#set page(fill: rgb("${tokens.background}"))`);
  }

  lines.push(textClause(tokens, options.language));
  lines.push(parClause(tokens));
  if ((options.language ?? 'zh') === 'zh') {
    // Separate Latin and Han runs in mixed paragraphs. PDFKit can otherwise
    // extract a short wrapped CJK line before the Latin-led line above it.
    // Keep the CJK role, language, raw blocks and math fonts intact.
    lines.push(`#show par: set text(font: (${fontStack(tokens, true)}))`);
  }
  if (tokens.textIndentEm > 0) {
    // 列表项段落豁免首行缩进（与 CSS 出口 li > p 同口径）。理由见 LIST_INDENT_GUARD。
    lines.push(LIST_INDENT_GUARD);
  }

  if (fine) {
    // 「编号」是精档的第五件事（`docs/02` §4.7）。目录要靠它才有编号可显示。
    lines.push('#set heading(numbering: "1.1")');
  }

  lines.push('');
  lines.push('// 表格行不被拦腰切开的**唯一**保证 —— 两档都要，缺了"好"档就兑现不了');
  lines.push('// `docs/02` §4.7 那句"分页正确（表格行不跨页）"。理由见 template.ts 文件头。');
  lines.push(TABLE_ROW_GUARD);
  lines.push('// 围栏代码块不被拦腰切开 —— 两档都要。`docs/02` 验收"代码块不被截断"。');
  lines.push('// `#raw(block: true)` 默认可跨页，理由与实测见 CODE_BLOCK_GUARD。');
  lines.push(CODE_BLOCK_GUARD);

  if (fine) {
    const headerText = escapeTypst(
      (options.headerText ?? options.title)?.trim() || copyFor(options.language).untitled,
    );
    lines.push('');
    lines.push('// 页眉：封面那页不显示（判据是物理页号 > 1，见下面注释）。');
    lines.push('// ⚠️ 页眉里**不放页码** —— 实测它取的是物理页号，与页脚那个"正文从 1 起"');
    lines.push('// 的计数器不是同一个值，两处一起显示会自相矛盾。');
    lines.push(headerClause(headerText));

    lines.push('');
    lines.push(coverClause(options));

    lines.push('');
    lines.push('// 正文的页码从 1 重新数（封面不计入）。');
    lines.push('#counter(page).update(1)');

    if (options.outline !== false) {
      lines.push('');
      lines.push(`#outline(title: [${copyFor(options.language).contents}], indent: auto)`);
    }
  }

  return `${lines.join('\n')}\n\n`;
}
