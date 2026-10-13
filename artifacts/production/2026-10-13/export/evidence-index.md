# 真实 Typst / PDF 样本验收证据

- **采集日期**：2026-10-13（Asia/Shanghai）
- **证据等级**：L2，本机真实 Typst 引擎 + 生成器 + PDF 工具链；这不是 Tauri WebView 点击证据，也不是三平台发布制品证据。
- **样本**：[sample.md](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.md)，SHA-256 `028eb8e80f7c223942cacfeea5d6929307e3de336b4734eaa944c115d750d305`。

## 引擎

- Typst `0.15.1`，macOS arm64 可执行文件位于应用数据目录。
- 二进制 SHA-256 `7c4a136b377f3689400afe37b4f0fe3528d50faaa55cbb1106ac8a128f86ba1a`，与 [`vendor.json`](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/crates/md-typst/vendor.json) 的 `binarySha256` 一致。

## 生成与编译

- 生成源：[sample-generated.typ](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-13/export/generated/sample-generated.typ)，SHA-256 `64a90577150204e904a578e241a440fc73010a831fe7e14cc4e5197c7dbdcc0d`。
- 生成结果的 `degraded` 为 `[]`：[sample-generated-degraded.json](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-13/export/generated/sample-generated-degraded.json)。
- 公式已输出为 `$E=m c^2$` 与 `$ integral_0^1 x^2 thin d x = frac(1, 3) $`；裸 TeX 连续字母已按 Typst 变量边界拆开。
- PDF：[sample-generated.pdf](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-13/export/generated/sample-generated.pdf)，SHA-256 `f3e94c5da34c5ecfd1fbd1aa0b57252b313f89942594a38bd7f197159f21516e`。
- `pdfinfo`：Typst 0.15.1，2 页，A4（595.276 × 841.89 pt），PDF 1.7，文件 83,010 bytes。
- `pdftoppm` 两页均成功；第一页截图：[page-1.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-13/export/generated/page-1.png)，SHA-256 `e5095b722f54fe9f88f3063fc8aa2ab26fce7b7a030831ba759537a96d42d9ad`。
- `pdftotext` 保留中文、英文、公式、代码、表格、图表源码、图片说明和脚注文字；完整输出见 `sample-generated.txt`。
- `pdffonts` 显示 `PingFangSC`、`DejaVuSansMono`、`NewCMMath` 等字体已嵌入。当前机器未提供 preamble 首选的 Noto / Source Han 字体，因此编译日志记录了预期字体回退 warning；这不等同于随包字体验收。

## 仍未完成

真实 Tauri WebView 中的 PDF 成功、取消 / 超时、覆盖旧文件、失败回滚和打开 / 定位仍未完成；三平台候选制品、干净机器安装更新和回滚也未验证。此前 WebView 的 HTML / Typst 源码与 PDF 取消证据仍见 [2026-10-06 evidence-index.md](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/evidence-index.md)。
