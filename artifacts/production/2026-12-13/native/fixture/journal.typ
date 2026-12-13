// MarkdownBuddy 导出 · 模板「好」· 版式「技术文档」
// 这一段由程序按模板档位与版式令牌生成；手工改动会在下次导出时丢失。

#set page(
  paper: "a4",
  margin: (x: 26mm, top: 28mm, bottom: 26mm),
  numbering: "1",
)
#set text(font: ("Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC"), size: 11pt, lang: "zh")
#set par(justify: true, leading: 0.75em, spacing: 1.65em)

// 表格行不被拦腰切开的**唯一**保证 —— 两档都要，缺了"好"档就兑现不了
// `docs/02` §4.7 那句"分页正确（表格行不跨页）"。理由见 template.ts 文件头。
#show table.cell: it => block(breakable: false, it)
// 围栏代码块不被拦腰切开 —— 两档都要。`docs/02` 验收"代码块不被截断"。
// `#raw(block: true)` 默认可跨页，理由与实测见 CODE_BLOCK_GUARD。
#show raw.where(block: true): it => block(breakable: false, it)

= 真实文稿验收 · Field journal

中文和 English 混排，包含一段适合查找的目标词：`回归观察点`。

#figure(image("media/relative-image.svg"))

== 表格与图表

#table(
  columns: (auto, auto, auto),
  align: (auto, auto, right),
  table.header([时刻], [地点], [记录数]),
  [07:00], [河边], [4],
  [07:10], [林间], [7],
)

#raw("{\"xAxis\":{\"type\":\"category\",\"data\":[\"河边\",\"林间\"]},\"series\":[{\"type\":\"bar\",\"data\":[4,7]}]}", lang: "echarts", block: true)

== 公式

$ frac(4 + 7, 2) = 5.5 $

== 编辑检查

This paragraph stays in the original file until Save is confirmed.
