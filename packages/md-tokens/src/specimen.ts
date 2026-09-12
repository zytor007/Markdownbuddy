/**
 * 生成设计令牌样张（`dist/specimen.html`）。
 *
 * ## 为什么令牌包要产出一张样张
 *
 * 令牌是数据，数据看不出好坏。"行高 1.75""对比度 17:1" 这些数字写在表格里
 * 是抽象的；排成一段真正的中英混排正文，一眼就知道松紧对不对。
 *
 * 而且样张里的东西**全部来自令牌本身**，没有一个是手打的：
 *
 * * 色卡上的对比度是构建时用 `contrastRatio()` 实算的
 * * 正文宽度、行高、字距特性都引用 CSS 变量
 * * 改一个令牌，重跑 `pnpm tokens`，样张跟着变
 *
 * 所以它同时是一份**验收材料**：规范改了但样张没跟着变好，说明改错了。
 *
 * ## 为什么内联 CSS
 *
 * 样张要能单独发出去、双击就开，不需要旁边有 `dist/`。所以 `tokens.css`
 * 的内容被内联进来，输出是**单文件**。
 */

import {
  contrastRequirements,
  decorativeRoles,
  fontSizes,
  lineHeights,
  measure,
  themes,
} from './tokens.ts';
import type { ColorRole, ThemeName } from './tokens.ts';
import { contrastRatio } from './validate.ts';
import { emitCss } from './emit.ts';

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 色卡：每个角色一块色 + 它相对**自己那条要求**的对比度。 */
function swatches(theme: ThemeName): string {
  const palette = themes[theme];
  const decorative = new Set<string>(decorativeRoles);

  return Object.entries(palette)
    .map(([roleName, value]) => {
      const role = roleName as ColorRole;

      // 一个角色可能有多条要求（例如 `fg` 同时相对 bg 和 bgSubtle）。
      // 优先取"相对页面底色"那条，没有就退回第一条 —— 状态色正是这种情况：
      // 它们的要求是相对自己那块提示底色的。
      const requirements = contrastRequirements.filter(
        (r) => r.theme === theme && r.fg === role,
      );
      const requirement = requirements.find((r) => r.bg === 'bg') ?? requirements[0];

      const ratio = requirement === undefined ? 0 : contrastRatio(value, palette[requirement.bg]);

      // 三种结局分得很清楚：装饰（豁免）、已登记（给实算值）、未登记（红灯）。
      // "未登记"这条在构建时会被 `color/*/text-roles-registered` 拦下，
      // 所以正常情况下页面上看不到它 —— 留着是为了万一时能一眼看见。
      let verdict: string;
      if (decorative.has(role)) {
        verdict = '<span class="tag tag--deco">装饰</span>';
      } else if (requirement === undefined) {
        verdict = '<span class="tag tag--bad">未登记对比度要求</span>';
      } else if (ratio >= requirement.min) {
        verdict = `<span class="tag tag--ok">${round2(ratio)}:1 ≥ ${requirement.min}</span>`;
      } else {
        verdict = `<span class="tag tag--bad">${round2(ratio)}:1 &lt; ${requirement.min}</span>`;
      }

      const against =
        requirement === undefined || requirement.bg === 'bg'
          ? ''
          : `相对 ${requirement.bg}`;

      return `        <div class="swatch">
          <div class="swatch__chip" style="background:${value}"></div>
          <div class="swatch__meta">
            <code>--mb-color-${roleName.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}</code>
            <span class="swatch__hex">${value}${against === '' ? '' : ` · ${against}`}</span>
            ${verdict}
          </div>
        </div>`;
    })
    .join('\n');
}

/** 字号阶梯表。 */
function sizeRows(): string {
  return Object.entries(fontSizes)
    .map(
      ([name, token]) => `        <tr>
          <td><code>--mb-text-${name}</code></td>
          <td class="num">${token.px}px</td>
          <td class="num">${token.rem}</td>
          <td><span style="font-size:${token.rem}">永远相信美好的事情即将发生</span></td>
        </tr>`,
    )
    .join('\n');
}

/** 规范数值速查。 */
function specRows(): readonly (readonly [string, string, string])[] {
  return [
    ['中文正文行高', String(lineHeights.cjk.value), '汉字是满方格，行距要比西文松'],
    ['西文正文行高', String(lineHeights.latin.value), 'Bringhurst 建议区间 1.45–1.5'],
    ['正文宽度（中文）', measure.cjk.value, '每行约 43 个汉字，37–50 是舒适区间'],
    ['正文宽度（西文）', measure.latin.value, 'Bringhurst 建议 45–75 字符，66 最佳'],
    ['正文字号下限', `${fontSizes.base.px}px`, '再小在 Windows 上会发虚'],
    ['长文正文字号', `${fontSizes.prose.px}px`, '默认值，比下限略大'],
    ['对比度下限', '4.5:1', 'WCAG 2.1 AA'],
  ];
}

const SAMPLE_CJK = `Markdown 的世界级阅读器，兼一个称手的编辑器。它不做知识管理——不做知识图谱、双链、云同步、协作、插件市场。它只做一件事：为已经泛滥的 Markdown 文件补上缺失的那一层排版。`;

const SAMPLE_MIXED = `MarkdownBuddy 使用 CodeMirror 6 作为编辑内核，用 markdown-it 渲染，用 Tauri 2 做外壳。它不是"再做一个 Markdown 编辑器"，而是让 <code>README.md</code>、API 文档、产品规格书这些每天都在被撰写的文件，终于看起来对得起里面的内容。`;

const SAMPLE_RHYTHM = [
  '这一段是用来检查段距的。段落之间的距离，如果只有行距，读者会分不清哪里是新段；如果太宽，视线又会频繁被打断。约定的区间是行高的 0.5–1 倍。',
  '所以这里连着放了三个短段。它们之间的空隙应该明显大于行与行之间，但又不至于让它们看起来不像同一节的内容。',
  '第三段用来确认这个节奏是稳定的——不是碰巧看起来还行。',
];

export function emitSpecimen(): string {
  const spec = specRows()
    .map(
      ([name, value, why]) => `        <tr>
          <th>${escapeHtml(name)}</th>
          <td class="num">${escapeHtml(value)}</td>
          <td class="why">${escapeHtml(why)}</td>
        </tr>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MarkdownBuddy · 设计令牌样张</title>
<style>
/* ═══════════════════════════════════════════════════════════════════
   第 1 部分：设计令牌（生成物，请勿手改）
   ═══════════════════════════════════════════════════════════════════ */
${emitCss()}
/* ═══════════════════════════════════════════════════════════════════
   第 2 部分：样张自身的版式。全部引用上面的变量。
   ═══════════════════════════════════════════════════════════════════ */
*,
*::before,
*::after { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--mb-color-bg-subtle);
  color: var(--mb-color-fg);
  font-family: var(--mb-font-sans);
  font-size: var(--mb-text-base);
  line-height: var(--mb-leading-ui);
  -webkit-font-smoothing: antialiased;
}

.page {
  max-width: 60rem;
  margin: 0 auto;
  padding: var(--mb-space-10) var(--mb-space-5) var(--mb-space-16);
}

.masthead {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--mb-space-4);
  padding-bottom: var(--mb-space-5);
  border-bottom: 1px solid var(--mb-color-border);
  margin-bottom: var(--mb-space-10);
}

.masthead h1 {
  font-size: var(--mb-text-xl);
  font-weight: var(--mb-weight-semibold);
  line-height: var(--mb-leading-heading);
  margin: 0;
  text-wrap: var(--mb-text-wrap-heading);
}

.masthead p {
  margin: var(--mb-space-1) 0 0;
  color: var(--mb-color-fg-muted);
  font-size: var(--mb-text-sm);
}

.theme-switch { display: flex; gap: var(--mb-space-1); }

.theme-switch button {
  font: inherit;
  font-size: var(--mb-text-sm);
  padding: var(--mb-space-1) var(--mb-space-3);
  border: 1px solid var(--mb-color-border-strong);
  border-radius: var(--mb-radius-md);
  background: var(--mb-color-bg);
  color: var(--mb-color-fg-muted);
  cursor: pointer;
  transition: background var(--mb-motion-duration-fast) var(--mb-motion-ease-standard);
}

.theme-switch button[aria-pressed='true'] {
  background: var(--mb-color-accent);
  border-color: var(--mb-color-accent);
  color: var(--mb-color-on-accent);
}

section { margin-bottom: var(--mb-space-12); }

.section-title {
  font-size: var(--mb-text-sm);
  font-weight: var(--mb-weight-semibold);
  letter-spacing: 0.02em;
  color: var(--mb-color-fg-subtle);
  margin: 0 0 var(--mb-space-3);
}

.card {
  background: var(--mb-color-bg);
  border: 1px solid var(--mb-color-border);
  border-radius: var(--mb-radius-lg);
  padding: var(--mb-space-6);
}

/* ── 正文样张：这才是重点 ─────────────────────────────────────── */
.prose {
  max-width: var(--mb-measure-cjk);
  font-size: var(--mb-text-prose);
  line-height: var(--mb-leading-cjk);
  font-feature-settings: var(--mb-font-features-cjk);
  line-break: strict;
  overflow-wrap: break-word;
  word-break: var(--mb-word-break);
}

/* 西文段落用西文口径：更窄、行高更紧。 */
.prose--latin {
  max-width: var(--mb-measure-latin);
  line-height: var(--mb-leading-latin);
  font-feature-settings: var(--mb-font-features-latin);
}

.prose p {
  margin: 0;
  text-wrap: var(--mb-text-wrap-prose);
}

.prose p + p { margin-top: var(--mb-prose-para-gap); }

.prose code,
.inline-code {
  font-family: var(--mb-font-mono);
  font-size: 0.9em;
  background: var(--mb-color-code-bg);
  padding: 0.1em 0.35em;
  border-radius: var(--mb-radius-sm);
  /* 行内代码里不该触发中文避头尾规则。 */
  line-break: auto;
}

.prose ul, .prose ol {
  margin: 0;
  padding-left: 1.5em;
}

.prose li + li { margin-top: var(--mb-prose-item-gap); }

/* ── 标题阶梯 ─────────────────────────────────────────────────── */
.heading-ladder > * {
  margin: 0;
  padding: var(--mb-space-2) 0;
  border-bottom: 1px dashed var(--mb-color-border);
  text-wrap: var(--mb-text-wrap-heading);
}

.heading-ladder > *:last-child { border-bottom: 0; }
.heading-ladder h1 { font-size: var(--mb-text-h1); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); }
.heading-ladder h2 { font-size: var(--mb-text-h2); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); }
.heading-ladder h3 { font-size: var(--mb-text-h3); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); }
.heading-ladder h4 { font-size: var(--mb-text-h4); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); }
.heading-ladder h5 { font-size: var(--mb-text-h5); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); }
.heading-ladder h6 { font-size: var(--mb-text-h6); line-height: var(--mb-leading-heading); font-weight: var(--mb-weight-semibold); color: var(--mb-color-fg-muted); }

/* ── 代码 ─────────────────────────────────────────────────────── */
pre {
  margin: 0;
  background: var(--mb-color-code-bg);
  border: 1px solid var(--mb-color-border);
  border-radius: var(--mb-radius-md);
  padding: var(--mb-space-4);
  overflow-x: auto;
  font-family: var(--mb-font-mono);
  font-size: var(--mb-text-sm);
  line-height: var(--mb-leading-latin);
}

pre code { font-family: inherit; background: none; padding: 0; }

/* ── 表格：数字列靠 tnum 对齐 ─────────────────────────────────── */
table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--mb-text-sm);
}

th, td {
  text-align: left;
  padding: var(--mb-space-2) var(--mb-space-3);
  border-bottom: 1px solid var(--mb-color-border);
  vertical-align: baseline;
}

thead th {
  color: var(--mb-color-fg-subtle);
  font-weight: var(--mb-weight-semibold);
  border-bottom-color: var(--mb-color-border-strong);
}

/* 数字列：等宽数字 + 右对齐，小数点才会排在一条竖线上。 */
td.num {
  text-align: right;
  font-feature-settings: var(--mb-font-features-tabular);
  font-variant-numeric: tabular-nums lining-nums;
  white-space: nowrap;
}

/* 表头也要跟着右对齐。
 *
 * 漏掉这条的时候，表头文字停在列的最左边、数字停在最右边 —— 列越宽错得越明显。
 * 上面那条 th, td 的通用规则会安静地把它盖住，所以这条必须写在它后面，
 * 而且必须和 td.num 成对出现。 */
th.num {
  text-align: right;
  font-feature-settings: var(--mb-font-features-tabular);
  font-variant-numeric: tabular-nums lining-nums;
}

td.why { color: var(--mb-color-fg-muted); }

/* ── 色板 ─────────────────────────────────────────────────────── */
.swatches {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
  gap: var(--mb-space-3);
}

.swatch {
  display: flex;
  align-items: center;
  gap: var(--mb-space-3);
  padding: var(--mb-space-2);
  border: 1px solid var(--mb-color-border);
  border-radius: var(--mb-radius-md);
  background: var(--mb-color-bg);
}

.swatch__chip {
  flex: none;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: var(--mb-radius-sm);
  border: 1px solid var(--mb-color-border);
}

.swatch__meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.swatch__meta code { font-family: var(--mb-font-mono); font-size: var(--mb-text-2xs); color: var(--mb-color-fg-muted); overflow-wrap: break-word; }
.swatch__hex { font-family: var(--mb-font-mono); font-size: var(--mb-text-2xs); color: var(--mb-color-fg-subtle); }

.tag {
  align-self: flex-start;
  font-size: var(--mb-text-2xs);
  padding: 1px 6px;
  border-radius: var(--mb-radius-full);
  font-feature-settings: var(--mb-font-features-tabular);
}

.tag--ok { background: var(--mb-color-success-bg); color: var(--mb-color-success); }
.tag--bad { background: var(--mb-color-danger-bg); color: var(--mb-color-danger); }
.tag--deco { background: var(--mb-color-code-bg); color: var(--mb-color-fg-subtle); }

/* ── 状态提示条：md-fs 保存闸门的三种结局 ─────────────────────── */
.states { display: flex; flex-direction: column; gap: var(--mb-space-3); }

.state {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--mb-space-3) var(--mb-space-4);
  border-radius: var(--mb-radius-md);
  font-size: var(--mb-text-sm);
  line-height: var(--mb-leading-ui);
}

.state strong { font-weight: var(--mb-weight-semibold); }
.state code { font-family: var(--mb-font-mono); font-size: 0.95em; }

.state--danger { background: var(--mb-color-danger-bg); color: var(--mb-color-danger); }
.state--warning { background: var(--mb-color-warning-bg); color: var(--mb-color-warning); }
.state--success { background: var(--mb-color-success-bg); color: var(--mb-color-success); }

.state__detail { opacity: 0.85; }

.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(20rem, 1fr)); gap: var(--mb-space-5); }

.note {
  margin: var(--mb-space-4) 0 0;
  font-size: var(--mb-text-xs);
  color: var(--mb-color-fg-muted);
  line-height: var(--mb-leading-ui);
}

.note strong { color: var(--mb-color-fg); font-weight: var(--mb-weight-semibold); }

.footer {
  margin-top: var(--mb-space-12);
  padding-top: var(--mb-space-5);
  border-top: 1px solid var(--mb-color-border);
  font-size: var(--mb-text-xs);
  color: var(--mb-color-fg-subtle);
}

@media (prefers-reduced-motion: reduce) {
  * { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; }
}
</style>
</head>
<body>
<div class="page">

  <header class="masthead">
    <div>
      <h1>MarkdownBuddy · 设计令牌样张</h1>
      <p>本页所有数值都来自 <code>packages/md-tokens/src/tokens.ts</code>，对比度为构建时实算。</p>
    </div>
    <div class="theme-switch" role="group" aria-label="主题">
      <button type="button" data-theme-set="light" aria-pressed="false">亮色</button>
      <button type="button" data-theme-set="dark" aria-pressed="false">暗色</button>
      <button type="button" data-theme-set="auto" aria-pressed="true">跟随系统</button>
    </div>
  </header>

  <section>
    <p class="section-title">中文正文 · 行高 ${lineHeights.cjk.value} · 每行约 43 字</p>
    <div class="card">
      <div class="prose">
        <p>${SAMPLE_CJK}</p>
      </div>
      <p class="note">
        <strong>看什么：</strong>行与行之间是否够松、长句换行时眼睛能不能找到下一行的开头。
        标点用了 <code>font-feature-settings: "palt" 1</code>，
        所以 <code>，</code> <code>。</code> 的右侧空隙是压过的，不会出现一排大洞。
      </p>
    </div>
  </section>

  <section>
    <p class="section-title">中英混排 · 西文必须排在中文之前</p>
    <div class="card">
      <div class="prose">
        <p>${SAMPLE_MIXED}</p>
      </div>
      <p class="note">
        <strong>看什么：</strong>上面这段里的英文（CodeMirror 6、markdown-it、Tauri 2）
        用的是西文字体。如果把中文字体排到字体栈前面，这些英文会改用中文字体渲染 ——
        字宽变宽、字重变糊，跟后面的汉字挤在一起像是不同段落。
      </p>
    </div>
  </section>

  <section>
    <p class="section-title">西文正文 · 行高 ${lineHeights.latin.value} · ${measure.latin.value}</p>
    <div class="card">
      <div class="prose prose--latin" lang="en">
        <p>MarkdownBuddy is a world-class reader for Markdown — and a competent editor
        when you need one. It deliberately does not do knowledge management: no graph
        view, no backlinks, no cloud sync, no collaboration, no plugin marketplace.</p>
        <p>It does exactly one thing: it puts back the typographic layer that Markdown
        files have been missing for the last twenty years.</p>
      </div>
      <p class="note">
        <strong>看什么：</strong>这一段比中文那段**更窄、行距更紧** ——
        两种文字用不同的口径量宽度（<code>ch</code> vs <code>rem</code>），
        这不是不一致，是因为它们的"一个字符"根本不是同一种东西。
      </p>
    </div>
  </section>

  <section>
    <p class="section-title">段落节奏 · 段距 = 行高的 ${round2(1.25 / lineHeights.cjk.value)} 倍</p>
    <div class="card">
      <div class="prose">
${SAMPLE_RHYTHM.map((p) => `        <p>${p}</p>`).join('\n')}
      </div>
      <p class="note">
        <strong>看什么：</strong>段与段之间的空隙应该明显大于行与行之间的空隙，
        但又不至于让它们看起来不像同一节。约定的区间是行高的 0.5–1 倍。
      </p>
    </div>
  </section>

  <section>
    <p class="section-title">标题阶梯 · h1–h6 严格递减</p>
    <div class="card heading-ladder">
      <h1>一级标题 Heading one</h1>
      <h2>二级标题 Heading two</h2>
      <h3>三级标题 Heading three</h3>
      <h4>四级标题 Heading four</h4>
      <h5>五级标题 Heading five</h5>
      <h6>六级标题 Heading six</h6>
    </div>
  </section>

  <section>
    <p class="section-title">代码与行内元素</p>
    <div class="card">
      <div class="prose">
        <p>行内代码如 <code>md-fs::Document::save()</code> 会换成等宽字体。
        中英混排的等宽场景里，中文如果不是等宽，缩进会立刻歪掉，所以等宽字体栈里
        也放了中文等宽（Sarasa Mono SC）。</p>
        <ul>
          <li>列表项的间距比段距紧，是 <code>${measure.cjk.value}</code> 的 ${round2(0.5 / lineHeights.cjk.value)} 倍行高。</li>
          <li>第二项，用来确认列表内部与列表外部是两种不同的节奏。</li>
        </ul>
      </div>
      <pre style="margin-top:var(--mb-space-4)"><code>// md-fs：原始 Markdown 是唯一真源。
let doc = Document::open("note.md")?;   // 只读，不碰磁盘
doc.set_text("# 改过的标题\n");
doc.save()?;                            // 字节级回读校验</code></pre>
    </div>
  </section>

  <section>
    <p class="section-title">表格 · 数字列用等宽数字右对齐</p>
    <div class="card">
      <table>
        <thead>
          <tr><th>项目</th><th class="num">数值</th><th class="why">为什么是这个值</th></tr>
        </thead>
        <tbody>
${spec}
        </tbody>
      </table>
      <p class="note">
        <strong>看什么：</strong>数值列的小数点应该排在一条竖线上 ——
        这靠 <code>font-feature-settings: "tnum" 1, "lnum" 1</code>。
        比例数字会让 <code>1</code> 比 <code>8</code> 窄，整列就歪了。
      </p>
    </div>
  </section>

  <section>
    <p class="section-title">字号阶梯</p>
    <div class="card">
      <table>
        <thead>
          <tr><th>令牌</th><th class="num">px</th><th class="num">rem</th><th>样张</th></tr>
        </thead>
        <tbody>
${sizeRows()}
        </tbody>
      </table>
    </div>
  </section>

  <section>
    <p class="section-title">色板与实测对比度</p>
    <div class="grid-2">
      <div>
        <p class="note" style="margin-top:0"><strong>亮色</strong>（相对底色 ${themes.light.bg}）</p>
        <div class="swatches">
${swatches('light')}
        </div>
      </div>
    </div>
    <div class="grid-2" style="margin-top:var(--mb-space-5)">
      <div>
        <p class="note" style="margin-top:0"><strong>暗色</strong>（相对底色 ${themes.dark.bg}）</p>
        <div class="swatches">
${swatches('dark')}
        </div>
      </div>
    </div>
    <p class="note">
      <strong>看什么：</strong>标"装饰"的角色（页面底色、分隔线、代码底色、选区、
      以及状态色的底色）没有对比度要求 —— 它们不承载文字。其余每一块都标注了
      实算值与要求的阈值，其中状态色那一行写的是<strong>相对自己那块底色</strong>，
      因为它们总是成对出现。
    </p>
  </section>

  <section>
    <p class="section-title">状态色 · 文件层的保存闸门直接用它们</p>
    <div class="card">
      <div class="states">
        <div class="state state--danger">
          <strong>已阻止自动保存</strong>
          <span class="state__detail">note.md 按 GBK 解码后能读，但回写会产生不同的字节。
          <code>md-fs</code> 拒绝自动保存 —— 这个文件需要你明确确认。</span>
        </div>
        <div class="state state--warning">
          <strong>保存会改变编码</strong>
          <span class="state__detail">当前为 BIG5，保存后将转为 UTF-8。原文件已备份为
          <code>note.md.bak</code>。</span>
        </div>
        <div class="state state--success">
          <strong>已保存并校验</strong>
          <span class="state__detail">写入 4,182 字节，逐字节回读一致，权限位已保留。</span>
        </div>
      </div>
      <p class="note">
        <strong>看什么：</strong>这三条不是示例文案，是 <code>md-fs</code> 真实会产生的
        三种结局。色值全部走令牌，所以暗色主题下它们是压暗的深底 + 亮文字，
        而不是一块刺眼的浅色补丁 —— 把状态色硬编码在组件里就会得到后一种效果。
      </p>
    </div>
  </section>

  <footer class="footer">
    由 <code>packages/md-tokens/src/specimen.ts</code> 生成 ·
    样式来自 <code>dist/tokens.css</code>（已内联）·
    重新生成：<code>pnpm tokens</code>
  </footer>

</div>
<script>
(function () {
  var root = document.documentElement;
  var buttons = document.querySelectorAll('[data-theme-set]');

  function apply(value) {
    if (value === 'auto') {
      // 移除属性 = 交回给 prefers-color-scheme 那条媒体查询。
      root.removeAttribute('data-mb-theme');
    } else {
      root.setAttribute('data-mb-theme', value);
    }
    for (var i = 0; i < buttons.length; i += 1) {
      var button = buttons[i];
      button.setAttribute('aria-pressed', String(button.getAttribute('data-theme-set') === value));
    }
  }

  for (var i = 0; i < buttons.length; i += 1) {
    buttons[i].addEventListener('click', function (event) {
      apply(event.currentTarget.getAttribute('data-theme-set'));
    });
  }
})();
</script>
</body>
</html>
`;
}
