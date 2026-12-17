/**
 * 四种文档版式的 **CSS 出口**（`docs/02` §5.3 / §11.2）。
 *
 * ## 它补的是什么
 *
 * `layout.ts` 是一张**与出口无关**的语义令牌表，头注里写着"将来的阅读态版式
 * 翻译成 CSS 变量"。而在这之前，导出的 HTML 只有**一份写死的 CSS** ——
 * 用户在导出面板里选了"论文"，PDF 出来是衬线窄栏，HTML 出来还是技术文档的样子。
 * 那个分叉**不报错**，只是"两个出口对同一个选项给出不同结果"。
 *
 * 所以这个文件是 CSS 出口的**第二份真源**，与 `layout.ts` 并列，而不是它的换算器。
 *
 * ## ⚠️ 为什么不是"把 `layout.ts` 的数值换算成 CSS"
 *
 * 因为那两组数**不是同一个量**，换算是错的。`docs/02` §5.3 已经写清：
 *
 * | 量 | Typst 出口 | CSS 出口 |
 * |---|---|---|
 * | 版心 | `measureMm`：158 / 170 / 138 / 130 **mm** | `--mb-measure`：46 / 50 / 38 / 34 **rem** |
 * | 行距 | `par.leading`：**额外行距**（em） | `--mb-lh-body`：**行高倍数**（含自然行高） |
 *
 * 两处都不能互抄：
 *
 * * 46rem ≈ 194.7mm，换到 A4 上只剩 7.6mm 页边距 —— 那不是排版，那是没边距。
 * * `par.leading = 0.75` 对应的 CSS `line-height` 不是 `0.75`、也不是 `1.75`：
 *   两者的关系是"行高 = 自然行高 + leading"，而**自然行高随字体变**
 *   （`typst-facts.json` 实测 Hiragino Sans GB 是 0.766 × 字号，CSS 字体不是）。
 *
 * 所以两边**各存一组数**，靠**定性意图**对齐 —— 见下面 `QUALITATIVE` 那段与
 * `css.test.ts` 的五条交叉断言。
 *
 * ## ⚠️ 唯一一处**共用**的数字：打印版心
 *
 * `pageMarginMm()` 直接用 `layout.ts` 的 `measureMm`。这与上面那条**不矛盾**：
 * 那个量本来就是 A4 纸上的毫米数，而"同一版式在 PDF 与 HTML 打印里版心应当一样宽"
 * 是**必须**成立的 —— 否则用户拿同一份文档导两种格式，打印出来的版心不同，
 * 而两份都叫"论文"。
 *
 * 屏幕宽度（`--mb-measure`）与打印版心（`@page margin`）是**两个量**：
 * 前者是"双击打开时读起来多宽"，后者是"印在纸上多宽"。
 *
 * ## 这一批只做"版式"，不重做视觉
 *
 * `EXPORT_BASE_CSS` 是从桌面那份 `EXPORT_CSS` **原样搬过来**的，只把版式令牌
 * 换成变量（字号 / 行高 / 栏宽 / 段距 / 段首缩进 / 字体 / 数字等宽 / 底色）。
 * 配色、边框、圆角、间距刻度一个都没动 —— 重做那套是另一批的事，混进来会让
 * "产物变了"与"版式生效了"两件事分不清。
 */

import {
  A4_WIDTH_MM,
  LAYOUT_IDS,
  LAYOUTS,
  MARGIN_BOTTOM_MM,
  MARGIN_TOP_MM,
  type FontRole,
  type LayoutId,
} from './layout.ts';

/**
 * 一个版式的 CSS 令牌。**全部是屏幕量**（rem / em / 无单位倍数）。
 *
 * 键名带 `--mb-` 前缀而不是 §11.2 里的 `--measure`：导出的 HTML 是一个**独立文件**，
 * 它会被双击打开、也会被塞进别的容器里预览 —— 不带前缀的 `--measure` 太容易
 * 与宿主页面的同名变量撞上，而撞上的症状是"在某台机器上版心莫名其妙变了"。
 */
export interface CssLayoutTokens {
  /** 正文字体角色。与 `LayoutTokens.fontRole` **必须一致**（判据钉着）。 */
  readonly fontRole: FontRole;
  /** 正文基准字号（rem）。 */
  readonly fontSizeRem: number;
  /** 行高倍数（`line-height`）。⚠️ 不是 Typst 的 `leadingEm`，见文件头。 */
  readonly lineHeight: number;
  /** 阅读栏宽（rem）。⚠️ 不是 `measureMm`，见文件头。 */
  readonly measureRem: number;
  /** 段间距（em）。0 表示靠段首缩进分段。 */
  readonly paragraphSpacingEm: number;
  /** 段首缩进（em）。0 表示不缩进。 */
  readonly textIndentEm: number;
  /** 等宽数字。 */
  readonly tabularFigures: boolean;
  /** 整页底色（`#rrggbb`）。只有信纸有 —— 与 `LayoutTokens.background` 一致。 */
  readonly background?: string;
}

/**
 * 四档的 CSS 令牌。
 *
 * ⚠️ 数值与 `layout.ts` **不必相等**，但**相对关系必须一致**：哪档衬线、哪档段首
 * 缩进、哪档数字强调、哪档带底色、栏宽谁比谁宽 —— 这五件事由 `css.test.ts` 逐条
 * 交叉断言。写死数值而不写断言的话，下一批调一档就会只改一边。
 *
 * 数值依据（`docs/02` §5.2 / §11.2 已经固化的那几条）：
 *
 * * `technical` 的 46rem 与 1.75 直接来自 §5.2 的核心令牌表（中文正文 42 字/行）。
 * * `paper` 的 38rem / 1.8 / 段距 0 / 缩进 2em 来自 §11.2 那段节选。
 * * `report` 与 `letter` 的栏宽是按定性意图定的：研报"略宽"（50 > 46），
 *   信纸"窄 measure、大留白"（34 < 38）。
 */
export const CSS_LAYOUTS: Readonly<Record<LayoutId, CssLayoutTokens>> = {
  technical: {
    fontRole: 'sans',
    fontSizeRem: 1,
    lineHeight: 1.75,
    measureRem: 46,
    paragraphSpacingEm: 0.9,
    textIndentEm: 0,
    tabularFigures: false,
  },
  report: {
    fontRole: 'sans',
    fontSizeRem: 1,
    lineHeight: 1.7,
    measureRem: 50,
    paragraphSpacingEm: 0.8,
    textIndentEm: 0,
    tabularFigures: true,
  },
  paper: {
    fontRole: 'serif',
    fontSizeRem: 1,
    lineHeight: 1.8,
    measureRem: 38,
    // 论文用段首缩进分段，段间**不加空** —— 与 `layout.ts` 同一句话。
    paragraphSpacingEm: 0,
    textIndentEm: 2,
    tabularFigures: false,
  },
  letter: {
    fontRole: 'serif',
    fontSizeRem: 1,
    lineHeight: 1.75,
    measureRem: 34,
    paragraphSpacingEm: 0.6,
    textIndentEm: 0,
    tabularFigures: false,
    background: '#f7f3ea',
  },
};

/** 字体角色的 CSS 变量名。两处（`--mb-font-*` 的定义与 `--mb-font-body` 的取值）共用。 */
const FONT_VARIABLE: Readonly<Record<FontRole, string>> = {
  sans: 'var(--mb-font-sans)',
  serif: 'var(--mb-font-serif)',
};

/**
 * 打印版心（mm）→ `@page` 的左右页边距。
 *
 * 与 `layout.ts` 的 `measureMm` **共用同一个数**，理由见文件头最后一段：
 * 同一版式在 PDF 与 HTML 打印里版心必须一样宽。
 *
 * ⚠️ 负值兜底成 0：`measureMm` 超过 A4 宽度时算出来是负的，而 `@page` 收到负
 * 边距的行为各家不同（有的当 0、有的忽略整条规则）—— 那是"打印出来边距全没了"
 * 这类没人会归因到这里的症状。今天四档都在 130–170mm，这一支走不到；留着是因为
 * 下一批加版式时它是最先被踩到的地方。
 */
export function pageMarginMm(layout: LayoutId): number {
  return Math.max(0, (A4_WIDTH_MM - LAYOUTS[layout].measureMm) / 2);
}

/**
 * 正文字体栈。**西文在前、中文在后**（红线 5）。
 *
 * ⚠️ 顺序反过来不报错，症状是"英文与数字用了中文字体自带的那套西文字形" ——
 * 宋体的拉丁字母又窄又细，衬线档的英文会整段发虚。
 *
 * 为什么是一份拷贝而不是 import `md-tokens` 的 `fontStacks`：导出包零运行时依赖
 * （同 `attrs.ts` 头注的理由）。漂移由 `css.test.ts` 那条"西文全在中文之前"守着 ——
 * 守的是**顺序**这条不变量，而不是逐字相等：导出的 HTML 是一个会被拿到别的机器上
 * 打开的独立文件，字体栈本来就可以比界面那份更保守。
 */
export const EXPORT_FONT_STACKS: Readonly<Record<FontRole, { readonly latin: readonly string[]; readonly cjk: readonly string[]; readonly generic: string }>> = {
  sans: {
    latin: ['ui-sans-serif', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', '"Helvetica Neue"', 'Arial'],
    cjk: ['"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei UI"', '"Microsoft YaHei"', '"Noto Sans SC"', '"Source Han Sans SC"'],
    generic: 'sans-serif',
  },
  serif: {
    latin: ['ui-serif', 'Georgia', 'Cambria', '"Times New Roman"'],
    cjk: ['"Noto Serif SC"', '"Source Han Serif SC"', '"Songti SC"', 'SimSun'],
    generic: 'serif',
  },
};

/** 一个字体栈的 CSS 写法：西文 → 中文 → 通用族。顺序在这里被固化。 */
export function fontStackCss(role: FontRole): string {
  const stack = EXPORT_FONT_STACKS[role];
  return [...stack.latin, ...stack.cjk, stack.generic].join(', ');
}

/** 数字的 CSS 写法：去掉浮点尾巴（`46` 不是 `46.0`，`0.9` 不是 `0.9000000000000001`）。 */
function num(value: number): string {
  return String(Number(value.toFixed(4)));
}

/**
 * 一个版式的 `:root` 变量块 + `@page` 打印边距。
 *
 * 输出是**可直接拼进 `<style>` 的文本**，而不是对象：调用方只有"拼进 CSS"这一个
 * 用途，给它一个 `Record<string, string>` 只会让每个调用点各写一遍拼接 ——
 * 而拼接顺序、分号、缩进这些"看起来无所谓"的东西，正是两份产物 diff 起来的噪声。
 *
 * ⚠️ 键的顺序固定（字体 → 字号 → 行高 → 栏宽 → 段距 → 缩进 → 数字 → 底色），
 * 不按对象键序 —— 那个顺序由字面量的书写顺序决定，改一次字面量就会让整段产物
 * 变一遍。
 *
 * ## `@page` 的四条边一次写全
 *
 * 上下边距用 `layout.ts` 的 `MARGIN_TOP_MM` / `MARGIN_BOTTOM_MM`（四档共用），
 * 左右由 `pageMarginMm` 推。**写在同一条规则里**：拆成两条的话，谁覆盖谁取决于
 * 声明顺序，而两个文件拼起来时那个顺序没人保证。
 */
export function layoutCssVars(layout: LayoutId): string {
  return `${rootVariables(layout)}\n${pageRule(layout)}`;
}

function pageRule(layout: LayoutId): string {
  const margin = num(pageMarginMm(layout));
  return `@page { margin-top: ${num(MARGIN_TOP_MM)}mm; margin-right: ${margin}mm; margin-bottom: ${num(MARGIN_BOTTOM_MM)}mm; margin-left: ${margin}mm; }`;
}

function rootVariables(layout: LayoutId): string {
  const tokens = CSS_LAYOUTS[layout];

  const lines = [
    `:root {`,
    `  --mb-font-body: ${FONT_VARIABLE[tokens.fontRole]};`,
    `  --mb-fs-base: ${num(tokens.fontSizeRem)}rem;`,
    `  --mb-lh-body: ${num(tokens.lineHeight)};`,
    `  --mb-measure: ${num(tokens.measureRem)}rem;`,
    `  --mb-sp-paragraph: ${num(tokens.paragraphSpacingEm)}em;`,
    `  --mb-text-indent: ${num(tokens.textIndentEm)}em;`,
    `  --mb-numeric: ${tokens.tabularFigures ? 'tabular-nums' : 'normal'};`,
    // 底色只在有它的版式上定义，其余靠 `var(--mb-bg, #fff)` 的兜底 ——
    // 定义成 `#fff` 会让"信纸"与"技术文档"的产物差不出一个字。
    ...(tokens.background === undefined ? [] : [`  --mb-bg: ${tokens.background};`]),
    `}`,
  ];

  return lines.join('\n');
}

/**
 * 导出 HTML 的**基础样式** —— 从桌面那份 `EXPORT_CSS` 搬过来，只把版式令牌
 * 换成变量。
 *
 * ## 为什么搬到 `md-export`（而不是留在 `apps/desktop/src/export/html.ts`）
 *
 * 两个理由，第二个是这一批的直接动机：
 *
 * 1. **两个出口的模板都该在同一个包里**。Typst 的 preamble 在 `template.ts`，
 *    CSS 的骨架在 `css.ts` —— 它们是同一层的两件事。留在桌面侧的话，
 *    "改一档版式"要在两个包里各改一处。
 * 2. **桌面那份测不了**。`export/html.ts` 第一行是 Vite 的 `?inline` 导入，
 *    裸 Node 里 import 不进来（`docs/07` §6 把它记成 L3）。而这份 CSS 一旦
 *    开始引用变量，"引用的变量都定义了吗"就是一件必须被机器检查的事 ——
 *    留在那个文件里，它一条判据都长不出来。
 *
 * ⚠️ **配色、边框、圆角、间距刻度一个都没动**。这一批只变量化版式令牌
 * （字体 / 字号 / 行高 / 栏宽 / 段距 / 段首缩进 / 数字等宽 / 底色）。
 * 重做那套是另一批的事 —— 混进来的话，"产物变了"与"版式生效了"就分不清了。
 *
 * ⚠️ **两处与版式无关的可见变化**，都是**修准**不是重做，写在明处，别让人以为是
 * 版式功能带来的副作用：
 *
 * 1. 技术文档的栏宽从写死的 `52rem` 收到 `46rem`。46rem 是 `docs/02` §5.2 那张
 *    "已经过验证、直接固化"的核心令牌表里的数（减 padding 后约 672px ≈ 中文 42
 *    字/行），而 52rem 是当初顺手写的、没有任何依据。所有版式的导出 HTML 在屏幕上
 *    都会窄一点。
 * 2. 无衬线栈补上了中文字体（原来只有 `system-ui`，中文落到哪套字体全凭系统）。
 *
 * ## ⚠️ 列表项里的段落不缩进
 *
 * 松散列表的项是 `<li><p>…</p></li>`，紧凑列表是 `<li>…</li>`。只写
 * `.mb-export p` 的话，"论文"档里松散列表首行缩进 2em、紧凑列表不缩 —— 同一篇
 * 文档两种列表长得不一样，而用户根本不知道自己写的是哪种。Typst 出口那边列表项
 * 也不缩（`typst.ts` 把首段摊进标记后面），所以这里与它对齐。
 *
 * ## ⚠️ 底色挂在 `html` 上，不是 `body`
 *
 * `body` 只有内容那么高：短文档打开时，下半截露出的是 `html` 的白底 —— 信纸
 * 只有上面一截是米色。`html` 的背景会铺满整个画布（CSS 的 canvas 传播规则），
 * 所以底色只能挂在这里；`body` 不写背景，透出 `html` 的那一层。
 */
export const EXPORT_BASE_CSS = `
:root { color-scheme: light; --mb-font-sans: ${fontStackCss('sans')}; --mb-font-serif: ${fontStackCss('serif')}; }
html { background: var(--mb-bg, #fff); }
body { margin: 0; color: #202526; font-family: var(--mb-font-body); }
.mb-export { max-width: var(--mb-measure); margin: 0 auto; padding: 3rem 2rem 5rem; font-size: var(--mb-fs-base); line-height: var(--mb-lh-body); font-variant-numeric: var(--mb-numeric); overflow-wrap: anywhere; }
.mb-export p { margin: var(--mb-sp-paragraph) 0; text-indent: var(--mb-text-indent); }
.mb-export li > p { text-indent: 0; }
.mb-export h1, .mb-export h2, .mb-export h3, .mb-export h4, .mb-export h5, .mb-export h6 { line-height: 1.3; color: #172322; text-indent: 0; }
.mb-export h1 { margin: 0 0 1.5rem; font-size: 2rem; }
.mb-export h2 { margin-top: 2.2rem; padding-bottom: .35rem; border-bottom: 1px solid #d7dfdc; font-size: 1.55rem; }
.mb-export h3 { margin-top: 1.8rem; font-size: 1.25rem; }
.mb-export a { color: #087e70; text-underline-offset: .16em; }
.mb-export img { max-width: 100%; height: auto; }
.mb-export blockquote { margin: 1.2rem 0; padding: .25rem 1rem; border-inline-start: 3px solid #78a99d; color: #465553; background: #f4f8f6; }
.mb-export pre { overflow: auto; padding: 1rem 1.15rem; border: 1px solid #dce3e0; border-radius: 4px; background: #f5f7f6; color: #202526; font: .9rem/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; }
.mb-export code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .92em; }
.mb-export pre code { font-size: 1em; }
.mb-export table { width: 100%; border-collapse: collapse; display: block; overflow-x: auto; }
.mb-export th, .mb-export td { padding: .5rem .7rem; border: 1px solid #cfd9d5; text-align: start; }
.mb-export th { background: #edf3f0; font-weight: 650; }
.mb-export hr { margin: 2rem 0; border: 0; border-top: 1px solid #cfd9d5; }
.mb-export [data-math='block'] { overflow-x: auto; text-align: center; }
@media print {
  /* 打印时栏宽交给 @page 的边距，屏幕上那个 rem 宽度必须让开 ——
     留着它就是"印出来左右各留 194.7mm 之外的那点空"，也就是没边距。 */
  .mb-export { max-width: none; padding: 0; }
  .mb-export p { orphans: 3; widows: 3; margin-block: .7em; }
  .mb-export h1, .mb-export h2, .mb-export h3 { break-after: avoid; }
  .mb-export .mb-heading-lead { display: inline-block; vertical-align: top; width: 100%; break-inside: avoid; page-break-inside: avoid; }
  .mb-export .katex:not(.katex-display .katex) { display: inline-block; white-space: nowrap; overflow-wrap: normal; }
  .mb-export h2 { margin-block: 1.35em .6em; }
  .mb-export pre, .mb-export pre code { white-space: pre-wrap; overflow-wrap: anywhere; overflow: visible; }
  .mb-export pre { break-inside: avoid; padding: .65em .85em; }
  .mb-export table { display: table; table-layout: fixed; overflow: visible; }
  .mb-export thead { display: table-header-group; }
  .mb-export th, .mb-export td { overflow-wrap: anywhere; padding: .35em .55em; }
  .mb-export tr, .mb-export img { break-inside: avoid; }
  .mb-export img { max-height: 70vh; object-fit: contain; }
  /* 段首缩进在纸上是常态，屏幕上才是选项 —— 所以这里**不覆盖**它，
     版式说要缩进就缩进。⚠️ 别顺手加 text-indent: 0：那会让"论文"
     在纸上与屏幕上不一致，而两份都叫"论文"。 */
}
`;

/**
 * 一个版式的完整 CSS（基础样式 + 变量块）。
 *
 * 顺序是**变量在前**：CSS 变量按使用处解析，理论上顺序无所谓，但把 `:root`
 * 放在前面让产物读起来像"先声明后使用"，而产物是要被人打开看的。
 */
export function exportCssFor(layout: LayoutId, media: 'all' | 'print' | 'native-print' = 'all'): string {
  if (media !== 'all') {
    // AppKit asks WebKit for a page count before switching to print media.
    // The paper margins must already be present for that first measurement.
    const page = media === 'print' ? pageRule(layout) + '\n' : '';
    return `${page}@media print {\n${rootVariables(layout)}\n${EXPORT_BASE_CSS}\n}`;
  }
  return `${layoutCssVars(layout)}\n${EXPORT_BASE_CSS}`;
}

/** 四档的标识，顺序与 `LAYOUTS` 一致（判据钉着"两处顺序相同"）。 */
export const CSS_LAYOUT_IDS: readonly LayoutId[] = LAYOUT_IDS;
