# 真实导出样本证据

- 平台：macOS Darwin 25.5.0，主机 arm64；同一会话的 bash 取件记录以 Rosetta `x86_64` shell 启动，但取件器按目标选择 `aarch64-apple-darwin`。
- 应用版本：MarkdownBuddy `0.1.0`，Tauri 配置版本 `0.1.0`。
- 日期：2026-10-05，Asia/Shanghai。
- 样本：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-05/export/sample/markdownbuddy-real-export-sample.md`
- 本地图片：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-05/export/sample/assets/source.png`
- SHA-256：Markdown `905de29ee66c7a91393b5da8d1b42fb66febafb9b3fe57a256bcb8188e12ac65`；图片 `0ab5f74e583d47566b40b8c8f0fc3ef6c6b7b8f9108362e05a6ba7d4ce933e96`。

## 覆盖内容

中文、英文、行内与块级公式、TypeScript 代码块、GFM 表格、Mermaid、严格 JSON ECharts、本地相对图片、脚注、HTML 行内批注、raw HTML、长文 marker-01 至 marker-20、未闭合强调、未闭合链接和未闭合代码围栏。

## 使用步骤

1. 在 MarkdownBuddy 中打开样本文件。
2. 在导出面板依次选择 `HTML`、`Typst`、`PDF`，保存到证据目录的对应输出文件。
3. 对每个格式记录开始、进度、取消、超时、覆盖旧文件、失败回滚和完成后打开/定位。
4. 对 HTML 检查外链是否为零；对 Typst 检查降级报告和源码 marker；对 PDF 检查 `%PDF-`、页数、字体和图片资源。

## 当前结论

样本已准备并哈希固定。由于本次会话没有可由 CUA 绑定的 Tauri 原生窗口，步骤 1-4 的真实 WebView 操作没有执行；不得把样本或纯函数测试写成 HTML/Typst/PDF 桌面验收通过。
