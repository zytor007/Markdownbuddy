// MarkdownBuddy 导出 · 模板「好」· 版式「技术文档」
// 这一段由程序按模板档位与版式令牌生成；手工改动会在下次导出时丢失。

#set page(
  paper: "a4",
  margin: (x: 26mm, top: 28mm, bottom: 26mm),
  numbering: "1",
)
#set text(font: ("Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC"), size: 11pt, lang: "zh")
#set par(justify: true, leading: 0.75em, spacing: 0.9em)

// 表格行不被拦腰切开的**唯一**保证 —— 两档都要，缺了"好"档就兑现不了
// `docs/02` §4.7 那句"分页正确（表格行不跨页）"。理由见 template.ts 文件头。
#show table.cell: it => block(breakable: false, it)

= MarkdownBuddy 生产导出验收样本

这是一份同时覆盖中英文、公式、代码、表格、图形、图片、脚注、行内批注、异常 Markdown 和长文的真实样本。

English paragraph: MarkdownBuddy export acceptance checks Unicode, inline `code`, and a long document path.

行内公式：$E=m c^2$，块级公式：

$ integral_0^1 x^2 thin d x = frac(1, 3) $

== 代码块

#raw("fn main() {
    println!(\"你好, MarkdownBuddy\");
}", lang: "rust", block: true)

== 表格

#table(
  columns: (auto, auto, auto),
  align: (auto, right, center),
  table.header([项目], [值], [状态]),
  [中文], [2026], [✅],
  [English], [42], [ready],
)

== Mermaid

#raw("flowchart LR
    A[Markdown] --> B{Export}
    B -->|HTML| C[Single file]
    B -->|Typst| D[Source]
    B -->|PDF| E[Typst engine]", lang: "mermaid", block: true)

== ECharts

#raw("{\"title\":{\"text\":\"Export latency\"},\"xAxis\":{\"type\":\"category\",\"data\":[\"HTML\",\"Typst\",\"PDF\"]},\"yAxis\":{\"type\":\"value\"},\"series\":[{\"type\":\"bar\",\"data\":[12,34,56]}]}", lang: "echarts", block: true)

== 本地相对图片

#figure(
  image("/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample-image.svg"),
  caption: [相对路径图片],
)

脚注引用#footnote[这是脚注：它必须在 HTML \/ Typst \/ PDF 验收记录中可追踪。]，以及行内批注 。

== 异常 Markdown

\<unclosed\-tag>

#raw("not actually highlighted", lang: "unknown-language", block: true)

#quote(block: true)[
引用没有结束
]

#line(length: 100%)

== 长文内容

这一段用于拉长样本并观察滚动、进度和输出完整性。MarkdownBuddy 必须保留原始 Markdown 的可见语义；任何 Mermaid、ECharts、公式、HTML 或图片不支持时，都要给出明确降级报告，不能静默删除。为覆盖长文路径，下面重复若干段中英文混排内容。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。

Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文内容用于验证字体、行高、换行和 Typst 编码。The quick brown fox jumps over the lazy dog. 这句话重复是为了让真实 WebView 有足够的滚动距离。
