# 真实导出验收证据索引

- **采集日期**：2026-10-06（Asia/Shanghai）
- **平台**：macOS arm64；Darwin 25.5.0；Node v22.20.0；Rust/Cargo 1.92.0；Tauri CLI 2.11.4；WebKit macOS-26.5.1-arm64-arm-64bit-Mach-O。
- **样本**：[sample.md](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.md) 与 [sample-image.svg](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample-image.svg)。样本覆盖中文、英文、行内/块级公式、代码块、表格、Mermaid、ECharts、本地相对图片、脚注、行内批注、异常 Markdown、长文。
- **样本哈希**：sample.md SHA-256 `028eb8e80f7c223942cacfeea5d6929307e3de336b4734eaa944c115d750d305`；sample-image.svg SHA-256 `5667c44a8bd9e62d0bfbc895a3542db75c17550b177ebcc524f0a4530f5d1882`。

## 真实 Typst 获取

- 命令、版本和网络错误保存在 [typst-fetch.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/typst-fetch.log)。本机无预装 `typst`；GitHub 下载失败，错误为 `timeout: connect`，归类为 `network`、可重试。
- 因此本次没有真实 Typst 编译器版本、PDF 字节或字体嵌入证据。

## 真实 Tauri WebView

- Tauri dev 启动日志：[tauri-dev-fixed2.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/tauri-dev-fixed2.log)。通过 macOS 原生辅助功能取得可操作的 MarkdownBuddy 窗口，窗口树中真实显示样本内容、导出面板和原生 Save 面板。
- 逐步操作记录：[webview-final-observations.md](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/webview-final-observations.md)。
- HTML：选择 HTML，原生 Save 面板保存到 `sample.html`，完成面板显示 **1,471,274 字节**；为取得无误捕获的最终面板又保存了同字节副本 `sample-copy.html`，截图：[16-html-complete-cua-final.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/16-html-complete-cua-final.png)。最终文件：[sample.html](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.html)，SHA-256 `69936e434ca2d9a2415377c7be09a274798ffc44088b4850cf005861a9f32865`；`sample-copy.html` 与其逐字节相同。
- HTML 资源结论：最终 HTML 的相对 SVG 已内联为 `data:image/svg+xml;base64,...`，没有 `data-export-missing` 或 `body: not-found`；Mermaid 和 ECharts 源码保留并在完成面板明确列为未绘制降级。
- Typst：选择 Typst 源码，原生 Save 面板覆盖旧 `sample.typ` 后完成面板显示 **3,833 字节**；截图：[14-typst-complete-final.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/14-typst-complete-final.png)。最终文件：[sample.typ](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.typ)，SHA-256 `cfce07f60c75c0657e17d9ffc5b8f66d524f6208cd179e9fe55909ea11ba901d`；源码第 57 行使用真实绝对图片路径 `image(".../sample-image.svg")`，没有“图片无法读取”。覆盖旧文件的原生确认框也已真实出现并确认 Replace。
- HTML/Typst 完成面板都提供“打开文件”“定位文件”；本次证据只确认控件真实存在和完成态，未把未实际点击后的系统 Finder/默认应用结果写成已验证。

## PDF 边界

- 已在最终代码的真实 WebView 中打开 PDF 选项、通过原生 Save 面板选择 `sample.pdf`，进入真实 PDF job 的“准备内容 1%”阶段；随后点击“取消导出”，面板显示“导出已取消”。截图：[15-pdf-cancelled-final.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/15-pdf-cancelled-final.png)。这证明 PDF job 启动入口、原生保存目标、准备阶段进度和取消反馈；未证明 Typst 编译成功。
- 取消前 job 在“准备内容 1%”停留，原因是 Typst 引擎取件网络超时；最终目录没有 `sample.pdf` 或 `output/sample.pdf`。真实 Typst 引擎下载日志见 [typst-fetch.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/typst-fetch.log)。
- PDF 的编译完成、超时、覆盖旧文件、原子替换、失败回滚、完成后打开/定位仍未取得真实 WebView/真实 PDF 证据。相关 IPC 和纯函数测试不替代这些证据。

## 自动化与代码修复

- 桌面测试：[desktop-test-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/desktop-test-final.log)，997/997 通过。
- TypeScript 检查：[desktop-check-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/desktop-check-final.log)，退出码 0。
- Rust 导出 IPC：[rust-export-test-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/rust-export-test-final.log)，5/5 通过。
- md-export：[md-export-test-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/md-export-test-final.log)，236/236 通过；md-typst：[md-typst-test-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/md-typst-test-final.log)，64/64 通过。
- `cargo fmt --all -- --check` 仍被既有无关文件 `apps/desktop/src-tauri/src/session.rs:726` 阻断；新增导出代码已按格式修正。
- 格式检查日志：[cargo-fmt-final.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/cargo-fmt-final.log)，退出码 1，唯一报告为既有 `session.rs:726` 格式差异。
- 代码修复：新增 `read_export_asset` Tauri command，在源 Markdown 目录内读取资源并限制 32 MiB；真实 Tauri 导出改走该 IPC，浏览器预览仍走原有 asset fetch；相对图片的真实 HTML/Typst 复验见上。
- 最终证据文件 SHA-256：`sample.html` / `sample-copy.html` `69936e434ca2d9a2415377c7be09a274798ffc44088b4850cf005861a9f32865`；`sample.typ` `cfce07f60c75c0657e17d9ffc5b8f66d524f6208cd179e9fe55909ea11ba901d`；HTML 截图 `16-html-complete-cua-final.png` `73137512ce0f6d2014ffe9f753000bff19a684ef092c421f7b9fb4641ce10d9f`；Typst 截图 `14-typst-complete-final.png` `f1c416bd362ab500fefb67019960c7bd44a872c66106a1ac1d77901e59841094`；PDF 取消截图 `15-pdf-cancelled-final.png` `b209f83cc1a054961e5da0d3e00041f5c5454bc3f7cbd3203e83e933f0b73810`；取件日志 `typst-fetch.log` `d8817f9bc7db75bdee761b9dc25e01b16cd8c4eea52c2679234f18da881340ca`。

## 无效截图

以下截图明确标为无效或旧代码/错误上下文，不得作为成功证据：

- [03-typst-complete.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/03-typst-complete.png)
- [04-pdf-ipc-failure.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/04-pdf-ipc-failure.png)
- [08-typst-complete-fixed-bundle.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/08-typst-complete-fixed-bundle.png)
- [09-native-save-disabled.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/09-native-save-disabled.png)
- [10-dev-native-save-disabled.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/10-dev-native-save-disabled.png)
- [13-html-complete-final-frontmost.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/screenshots/13-html-complete-final-frontmost.png)

这些文件保留用于审计时间线，但不能被引用为真实成功结论。
