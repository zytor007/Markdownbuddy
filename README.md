<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=zh">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.webp">
      <img src=".github/assets/banner.webp" width="100%" alt="MarkdownBuddy">
    </picture>
  </a>
</p>

<p align="center">
  <strong>用中文或英文界面读写本地 Markdown，整理表格、查看图表与公式，导出 PDF。</strong>
</p>

<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=zh"><strong>在线体验</strong></a> ·
  <a href="#功能演示">功能演示</a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="https://zytor007.github.io/Markdownbuddy/site/zh/">使用指南</a> ·
  <a href="https://zytor007.github.io/Markdownbuddy/ROADMAP.html">路线图</a> ·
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
    <img src=".github/assets/reader-zh.webp" width="100%" alt="MarkdownBuddy 中的《晨间观鸟手记》，展示章节大纲、湖景插图和观测表格">
  </picture>
</p>

MarkdownBuddy 直接打开电脑里的 `.md` 文件。用它读长文、核对数据、修改原稿，再导出网页或 PDF 分享给别人。文件留在原目录，无需注册账号，可以继续用 Git 或同步盘管理。

**第一次来？** [在浏览器里试读《晨间观鸟手记》](https://zytor007.github.io/Markdownbuddy/?lang=zh)，点表头排序，再切到源码核对原文。桌面版 0.1.0 正在测试，目前可以[从源码运行](#从源码运行)。

**切换界面语言**　在桌面版「阅读设置 → 语言」选择「简体中文」或「English」。当前标签、正文、选区和撤销历史都会保留。[首页试写按语言分别保留草稿](docs/site/zh/index.md#切换界面语言)。

## 主要功能

- **长文阅读**　按大纲跳转、查找正文。标题达到 12 个时，还能按关键词筛选章节。
- **三种视图**　在阅读、编辑和源码之间切换。编辑时可以直接看到图片和公式。
- **交互表格**　按列排序、筛选或隐藏列。复制为 TSV、CSV 或 Markdown 时保留完整原表。
- **图表与公式**　在正文中查看 Mermaid 流程图、ECharts 图表和数学公式。
- **本地草稿**　可按时间、来源窗口和首处差异选择恢复版本，也可恢复为新文稿。草稿只存在本机，清理应用数据前请保存文件。遇到外部改动，先逐行比较，再决定如何保存。
- **导出与打印**　分享单文件 HTML、用系统打印或 Typst 导出 PDF，也可以保存 Typst 源码继续排版。

在首页修改示例数字，按 `⌘S` 或 `Ctrl+S` 保存为自己的文稿。正式文稿可用 `⇧⌘S` 或 `Ctrl+Shift+S` 另存为新文件。详见[快捷键和恢复说明](docs/site/zh/index.md)。

## 功能演示

[在线试读](https://zytor007.github.io/Markdownbuddy/?lang=zh) · [Markdown 原文](docs/examples/lakeside.zh-CN.md) · [湖景插图](docs/examples/lake.webp) · [PDF 样张](https://zytor007.github.io/Markdownbuddy/examples/lakeside.zh-CN.pdf)

### 哪一站的目击次数最多？

在[交互表格](https://zytor007.github.io/Markdownbuddy/?lang=zh#section)里点两次「目击次数」，柳树林就会排在最上面。三站共记录了 14 次，柳树林占了 7 次。再点一次恢复时间顺序，切到「源码」仍能看到原来的行序。

<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=zh#section">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset=".github/assets/sort-zh-still.webp">
      <img src=".github/assets/sort-zh.webp" width="100%" alt="按目击次数先升序排列为 3、4、7，再降序排列为 7、4、3，最后恢复原顺序 4、7、3。点击进入交互表格。">
    </picture>
  </a>
</p>

### 对照排版修改原文

将[文稿和插图](docs/examples/)放在同一目录，用桌面版打开文稿。按 <kbd>Ctrl</kbd> + <kbd>E</kbd> 依次切换阅读、编辑和源码，macOS 用 <kbd>⌘</kbd> + <kbd>E</kbd>。

![左侧在编辑视图预览湖景插图，右侧在源码视图查看图片路径和表格标记](.github/assets/modes-zh.webp)

在「源码」里把 `#3975dc` 改成 `#16866b`，再切回「阅读」，柱状图就会从蓝色变为绿色。图表和表格分别保存数据，修改次数时请同步更新两处。

### 把手记导出为 PDF

选择「导出 → PDF → 技术文档 → 仅正文」。这份 [A4 样张](docs/examples/lakeside.zh-CN.pdf)把插图、表格和分式排在一页，ECharts 和 Mermaid 保留为代码。当前版本会尝试嵌入图表，页数可能随之变化。导出前可在面板里查看哪些内容会保留为源码。

[![左侧是 PDF 导出选项，右侧是《晨间观鸟手记》的单页排版成品](.github/assets/export-zh.webp)](https://zytor007.github.io/Markdownbuddy/examples/lakeside.zh-CN.pdf)

首次排版会下载并校验 Typst。断网时可[导入官方离线包或选择系统打印](docs/site/zh/index.md#导出文稿)。导出包含未保存的修改，记得另行保存原稿。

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

**应用更新**　桌面版默认在启动 30 秒后检查 GitHub，每 24 小时最多自动请求一次。可在「阅读设置 → 应用更新」关闭或立即检查。新版横幅提供发布日期和更新说明。下载、安装与重启分别由你决定。Windows 安装器会关闭应用，安装后需手动打开。

**首发进度**　Linux 内存、长文滚动和查找仍有未达标的测试。Windows 实机、系统辅助技术和远端 CI 验收仍待完成，0.1.0 暂缓正式发行。

[变更记录](CHANGELOG.md) · [第八轮验收](release/0.1.0/ROUND8_REMEDIATION.md) · [首发检查清单](release/0.1.0/RELEASE_CHECKLIST.md) · [GitHub Releases](https://github.com/zytor007/Markdownbuddy/releases)

## 文档与社区

[使用指南](docs/site/zh/index.md) · [快捷键](docs/site/zh/index.md#快捷键) · [常见问题](docs/site/zh/index.md#faq) · [隐私与网络请求](PRIVACY.md)

- 遇到问题或有功能建议，请查看[反馈指南](SUPPORT.md)，然后[提交 Issue](https://github.com/zytor007/Markdownbuddy/issues/new/choose)。
- 报告安全问题时，请按[安全政策](SECURITY.md)私下联系维护者。
- 参与开发前，可以先了解[公开路线图](docs/ROADMAP.md)和[贡献指南](CONTRIBUTING.md)。

### 联系作者

想分享使用心得或聊聊合作，欢迎给 **神州** 写信，邮箱是 [kingzytor@gmail.com](mailto:kingzytor@gmail.com)。

<p align="center">
  <img src=".github/assets/wechat-jiushibaiye.jpg" width="172" height="172" alt="微信公众号「旧时白夜」关注二维码"><br>
  用微信扫码，或搜索公众号 <strong>旧时白夜</strong>
</p>

## 许可证

MarkdownBuddy 采用双许可证，可任选 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE)。第三方组件见 [NOTICE](NOTICE)。
