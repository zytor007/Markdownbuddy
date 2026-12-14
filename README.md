<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.png">
    <img src=".github/assets/wordmark.png" width="372" alt="MarkdownBuddy">
  </picture>
</p>

<p align="center">
  <strong>本地 Markdown 阅读器与编辑器，支持交互表格、图表和 PDF 导出。</strong>
</p>

<p align="center">
  <a href="#从源码运行"><strong>快速开始</strong></a> ·
  <a href="#试读观鸟手记">样例文稿</a> ·
  <a href="docs/site/zh/index.md">使用指南</a> ·
  <a href="docs/ROADMAP.md">路线图</a> ·
  <a href="https://github.com/zytor007/Markdownbuddy/issues">反馈</a> ·
  <a href="README.en.md"><strong>English</strong></a>
</p>

<p align="center">
  <a href="release/0.1.0/RELEASE_CHECKLIST.md"><img src=".github/assets/status.svg" alt="0.1.0 正在测试"></a>
  <a href="#从源码运行"><img src=".github/assets/platforms.svg" alt="目标平台为 macOS、Windows 和 Linux"></a>
  <a href="LICENSE"><img src=".github/assets/license.svg" alt="可选 MIT 或 Apache-2.0 许可"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/reader-zh-dark.webp">
    <img src=".github/assets/reader-zh.webp" width="100%" alt="MarkdownBuddy 阅读模式，左侧是章节大纲，正文是带湖景插图和观测表格的《晨间观鸟手记》">
  </picture>
</p>

MarkdownBuddy 直接打开电脑上的 `.md` 文件。写技术文档、整理研究记录或校对长文时，可以在**阅读、编辑、源码**之间切换。文件留在原来的目录，继续用 Git 或同步盘管理，无需注册账号。

## 从源码运行

**0.1.0 正在首发测试，暂未发布正式安装包。** 请先安装 Node.js 22、pnpm 10.28.2、Rust 1.92.0，并按 [Tauri 2 环境指南](https://v2.tauri.app/start/prerequisites/) 准备系统依赖。

```sh
git clone https://github.com/zytor007/Markdownbuddy.git
cd Markdownbuddy
pnpm install --frozen-lockfile
pnpm tokens
pnpm --filter @markdownbuddy/desktop tauri dev
```

| 平台 | 开发环境与验证进度 |
| --- | --- |
| macOS | 安装 Xcode 命令行工具。已在 Apple 芯片上验证中文输入、草稿恢复和文件导出。 |
| Windows | 需要 Microsoft C++ 生成工具和 WebView2。输入法、打印和安装流程仍待实机验证。 |
| Linux | 需要 WebKitGTK 4.1 等系统依赖。已在 Debian 13 arm64 上测试。系统打印缺少中文字体时，可安装 `fonts-noto-cjk` 后重启应用。 |

[验收记录](artifacts/production/2026-12-13/README.md) · [首发检查清单](release/0.1.0/RELEASE_CHECKLIST.md) · [GitHub Releases](https://github.com/zytor007/Markdownbuddy/releases)

## 试读观鸟手记

打开仓库里的 [`docs/examples/lakeside.zh-CN.md`](docs/examples/lakeside.zh-CN.md)，将[湖景插图](docs/examples/lake.webp) 留在同一目录。也可以在欢迎页选择「查看样例」，试用内置的文字版。

**哪一站的目击次数最多？** 点击两次「目击次数」，柳树林的 7 次记录就会排到第一行。再点一次恢复时间顺序。排序、筛选和隐藏列只改变阅读视图，复制为 TSV、CSV 或 Markdown 时会保留整张原表。

![左侧按目击次数降序排列，右侧用 ECharts 柱状图和公式展示柳树林占全部目击次数的一半](.github/assets/data-zh.webp)

用左侧大纲跳到「哪一站最热闹？」，查看 ECharts 柱状图和公式。切到「源码」，把图表颜色 `#3975dc` 改为 `#16866b`，再回到「阅读」查看效果。表格和图表各自保存数据，改动数值时需要同步修改两处。

## 写作与导出

- **用大纲跳转章节**，或按 `Ctrl+F` 查找正文。文稿至少有 12 个标题时，可以直接筛选标题。Mermaid 流程图、数学公式和代码块都能在正文中查看。
- **按 `Ctrl+E` 切换模式**，依次进入阅读、编辑和源码视图。编辑时可预览图片和公式。按 `Ctrl+S` 保存。macOS 使用 `⌘` 代替 `Ctrl`。
- 选择「**保留草稿并退出**」，下次打开同一文件就能接着写。其他程序修改了同一个文件时，可以先查看差异，再决定保留哪个版本。

| 你想做什么 | 在「导出」里选择 |
| --- | --- |
| 发一份能离线打开的网页 | **HTML**，将样式和可嵌入的本地图片打包进一个文件 |
| 打印或快速保存 PDF | **PDF → 系统打印**，在打印窗口选择保存位置 |
| 给报告添加封面和目录 | **PDF → 封面、目录与正文**，也可选择「仅正文」 |
| 继续调整版式 | **Typst 源码**，保留 `.typ` 文件与图片的相对路径 |

排版 PDF 首次使用时会下载并校验 Typst 引擎，下载失败时会打开系统打印窗口。导出包含当前未保存的修改，原稿仍需单独保存。请在导出报告中检查缺失的图片和保留为源码的图表。

## 文档与社区

[使用指南](docs/site/zh/index.md) · [快捷键](docs/site/zh/index.md#快捷键) · [常见问题](docs/site/zh/index.md#faq) · [隐私与网络请求](PRIVACY.md)

遇到问题时，请参照[反馈指南](SUPPORT.md)提交 [Issue](https://github.com/zytor007/Markdownbuddy/issues/new/choose)。安全问题请按[安全政策](SECURITY.md)私下报告。想参与开发，可以从[贡献指南](CONTRIBUTING.md)和[公开路线图](docs/ROADMAP.md)开始。

MarkdownBuddy 可按 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 许可使用，由你选择。第三方组件见 [NOTICE](NOTICE)。
