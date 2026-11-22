# MarkdownBuddy

MarkdownBuddy 是一款本地 Markdown 阅读器和编辑器，面向用中文或英文写技术文档、长文和研究报告的人。打开一个 `.md` 文件就可以读、改、导出。文件继续保存在你选择的目录里。

## 从一份文档开始

1. 打开应用，在欢迎页选择「查看样例」，或直接打开自己的 Markdown。可以在阅读、编辑和源码三种模式之间切换。
2. 在阅读页排序、筛选或隐藏表格列，再复制当前视图。查看 Mermaid、ECharts 或公式时可以保留对应的 Markdown 源码。要修改原文，切换到编辑或源码模式。
3. 点击工具栏的导出按钮。HTML 适合分享单文件，Typst 源码适合继续排版。PDF 快档使用系统打印，可在打印窗口选保存位置。好档和精档使用经校验的 Typst 引擎，首次使用需要下载。网络下载失败时，应用会打开系统打印窗口。导出面板会列出缺失图片和保留为源码的图表。

Linux 系统打印使用桌面环境的中文字体。在 Debian 或 Ubuntu 上，遇到缺字可安装 `fonts-noto-cjk`，重新打开应用后再打印。

## 运行开发版

0.1.0 正在进行首发验收。当前可以从源码运行。准备 Node.js 22、pnpm 10.28.2、Rust 1.92.0，以及系统对应的 Tauri 2 桌面开发依赖。[Tauri 环境要求](https://v2.tauri.app/start/prerequisites/)

```sh
pnpm install --frozen-lockfile
pnpm tokens
pnpm --filter @markdownbuddy/desktop tauri dev
```

## English

MarkdownBuddy is a local Markdown reader and editor for technical writing, research reports and long-form documents. Open a file or choose **View sample** on the welcome screen. Your document stays in its original folder. File organization and synchronization are handled by your own tools.

- **Read and edit** using the outline, document search, and separate reading, editing and source modes.
- **Explore tables and figures** by sorting, filtering or hiding columns and copying the current view. The reader also displays Mermaid, ECharts and mathematical notation.
- **Export** a single HTML file, editable Typst source, or PDF. Fast PDF uses the system print dialog. Good and Fine use a verified Typst engine downloaded on first use. If the download fails, choose a PDF destination in the system print dialog. The export report identifies missing assets and graphs preserved as source.

Version 0.1.0 is undergoing release testing. To run the development build, use the prerequisites and commands above. For Chinese text in Linux system printing, install a CJK font such as Debian’s `fonts-noto-cjk` and reopen the application.

[发布验收 / Release checklist](release/0.1.0/RELEASE_CHECKLIST.md) · [贡献 / Contributing](CONTRIBUTING.md) · [隐私 / Privacy](PRIVACY.md) · [支持 / Support](SUPPORT.md) · [许可 / License](LICENSE)
