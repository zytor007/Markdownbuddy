# MarkdownBuddy 使用指南

MarkdownBuddy 是一个桌面 Markdown 阅读器兼编辑器。它保留原始 Markdown 作为唯一真源，把表格、图表、公式和长文排版放到阅读层。

> 版本：`0.1.0` 发布候选。更新签名和全新机器安装仍在发布前验收清单中的“发布限制”一节。

[English version](../en/index.html) · [公开路线图](../../ROADMAP.html) · [隐私](../../PRIVACY.md) · [支持](../../SUPPORT.md)

## Quick Start

### Windows

Windows 的首选通道是 Scoop。正式 Release 制品发布后：

```powershell
scoop bucket add markdownbuddy https://github.com/markdownbuddy/homebrew-tap
scoop install markdownbuddy
```

Scoop 安装的是便携包，不需要管理员权限。没有 Scoop 时，可以从 GitHub Releases 下载普通 NSIS 安装包；浏览器下载的未签名安装包可能触发 SmartScreen，处理方式见 [FAQ](#faq)。

### macOS / Linux

主通道使用 `curl` 下载并用 `tar` 解包，不写入浏览器隔离标记：

```bash
curl -fsSL https://raw.githubusercontent.com/markdownbuddy/markdownbuddy/main/packaging/install.sh | sh
```

脚本会把应用安装到当前用户目录。它不会要求 Apple Developer 或其他付费证书。Linux 也可以选择 `.deb`、`.rpm` 或 AppImage。

### 第一次打开

1. 打开一个 `.md`、`.markdown`、`.mdown` 或 `.mkd` 文件。
2. 阅读态显示排版后的正文；按 `Ctrl/Cmd+E` 在阅读态和编辑态之间切换。
3. 编辑态保存前会保留原文的换行、列表符号和表格结构；按 `Ctrl/Cmd+S` 写回当前文件。
4. 需要看语法细节时按 `Ctrl/Cmd+Shift+E` 切到源码态。

应用不会把排序、筛选、列显隐或复制操作写回 Markdown。只有明确的编辑和保存动作会改变文件。

## 快捷键

`Mod` 在 Windows / Linux 上是 `Ctrl`，在 macOS 上是 `⌘`。

| 操作 | Windows / Linux | macOS |
|---|---|---|
| 打开文件 | `Ctrl+O` | `⌘O` |
| 保存当前文件 | `Ctrl+S` | `⌘S` |
| 命令面板 | `Ctrl+K` | `⌘K` |
| 文档内查找 | `Ctrl+F` | `⌘F` |
| 阅读 / 编辑 | `Ctrl+E` | `⌘E` |
| 编辑 / 源码 | `Ctrl+Shift+E` | `⇧⌘E` |
| 放大 / 缩小 | `Ctrl++` / `Ctrl+-` | `⌘+` / `⌘-` |
| 重置字号 | `Ctrl+0` | `⌘0` |
| 打开 / 关闭大纲 | `Ctrl+B` | `⌘B` |
| 新标签打开文件 | `Ctrl+T` | `⌘T` |
| 关闭当前标签 | `Ctrl+W` | `⌘W` |
| 切换第 1–9 个标签 | `Ctrl+1` … `Ctrl+9` | `⌘1` … `⌘9` |

`Ctrl/Cmd+Shift+S`、`Ctrl/Cmd+Shift+F` 和 `Ctrl/Cmd+Shift+T` 在 `0.1.0` 中没有绑定，不会被保存、查找或新标签命令抢走。

## FAQ

### MarkdownBuddy 会改写我的 Markdown 吗？

阅读层的排序、筛选、列显隐、复制和图表查看都不改文件。编辑器只在你明确编辑并保存时写回原文；保存通道不会把整篇文档重新格式化。

### 支持哪些 Markdown？

常用 GFM 语法、表格、任务列表、删除线、脚注、代码围栏、数学公式、图片、Mermaid 和 ECharts 围栏都有对应的阅读层。未识别的围栏会保留为代码文本，不会静默执行。

### 为什么我的图表或公式显示成降级文本？

图表引擎按需加载。网络受限、语法错误或引擎渲染失败时，应用保留源码或可读错误信息；文件内容仍然安全可编辑。严格 JSON 的 ECharts 配置和 Mermaid 语法最容易触发这类降级。

### 更新包为什么需要签名？

应用内更新使用 Tauri Updater 的 Minisign 公钥。公钥编译进应用，下载后先验签再安装；签名错误或版本不匹配会停止更新，不提供绕过验签的按钮。更新检查失败时可以继续使用当前版本。

### winget 是不是无警告安装？

不是。winget 的作用是让 Windows 用户能搜索到项目；它可能给下载的安装包加上 Mark of the Web，未签名时 SmartScreen 仍可能提示。想要低干扰安装，优先使用 Scoop 或 `curl.exe` 便携包。

### 浏览器下载的 Windows / macOS 包被拦截怎么办？

这是未购买代码签名证书时的预期限制。Windows 可在 SmartScreen 详情中确认发布来源后选择继续；macOS 可在“系统设置 → 隐私与安全性”中选择仍要打开。只从项目的 GitHub Release 下载，并先核对 `SHA256SUMS`。

### 应用支持云端协作吗？

`0.1.0` 是本地文件应用，不提供账户、实时协作、评论或云端版本历史。同步客户端目录可以被监听；不稳定的同步目录会自动降级为轮询，并在状态栏显示通道。

## Typora / MarkText 迁移指南

### 快捷键映射

| 工作流 | Typora / MarkText 常见键位 | MarkdownBuddy |
|---|---|---|
| 打开文件 | `Ctrl/Cmd+O` | `Ctrl/Cmd+O` |
| 保存 | `Ctrl/Cmd+S` | `Ctrl/Cmd+S` |
| 查找 | `Ctrl/Cmd+F` | `Ctrl/Cmd+F`（阅读态） |
| 切换源码 / 编辑 | `Ctrl/Cmd+/` 或工具栏 | `Ctrl/Cmd+E` / `Ctrl/Cmd+Shift+E` |
| 命令搜索 | `Ctrl/Cmd+Shift+P`（部分版本） | `Ctrl/Cmd+K` |
| 放大 / 缩小 | `Ctrl/Cmd++` / `Ctrl/Cmd+-` | `Ctrl/Cmd++` / `Ctrl/Cmd+-` |
| 新建或打开标签 | 应用菜单 | `Ctrl/Cmd+T` |

编辑态的 `Ctrl/Cmd+F` 交给 CodeMirror 的编辑器查找；阅读态由正文查找栏处理。

### 功能对照

| 能力 | MarkdownBuddy | 迁移说明 |
|---|---|---|
| 所见即所得阅读 | 支持 | 阅读态原地渲染，`Mod+E` 进入编辑 |
| Markdown 源码编辑 | 支持 | CodeMirror 6，源码态不做隐藏 |
| 表格排序 / 筛选 / 列显隐 | 支持 | 只改视图状态，不改 Markdown |
| Mermaid / ECharts | 支持 | 通过围栏块渲染，失败时保留可读降级 |
| 数学公式 | 支持 | KaTeX / MathJax 降级链路 |
| 主题和字号 | 支持 | 在设置中切换主题、版式、字号 |
| 应用内更新 | 支持 | 仅接受签名且版本匹配的更新 |
| Typora 自定义主题 | 不导入 | 请把主题规则迁成 MarkdownBuddy 的设置或项目样式 |
| MarkText 插件 / 扩展 | 不支持 | 应用不执行第三方插件代码 |
| 云端账户、实时协作、评论 | 不支持 | 使用 Git、同步盘或其他协作工具管理文件 |
| 应用数据库、文档历史 | 不支持 | Markdown 文件和 Git 历史仍是唯一数据源 |
| 原始 HTML / JavaScript 小部件 | 降级 | HTML 作为源码或受限样式显示，不执行脚本 |

### 迁移步骤

1. 把现有 `.md` 文件和图片目录复制到工作区，不需要导入数据库。
2. 把 Typora 的主题偏好记录下来，在 MarkdownBuddy 的设置中选择最接近的主题和版式。
3. 检查自定义 HTML、脚本和插件块；它们不会执行，必要时改成 Mermaid、ECharts 或普通代码围栏。
4. 用源码态检查 YAML front matter、表格对齐和链接路径，再用阅读态确认图片、公式和图表。
5. 第一次批量迁移前先复制文件或提交 Git，确认保存后的 diff 只包含你的实际编辑。

## 发布限制

- `Scoop` 和 `winget` 的正式 SHA-256 仍需从 CI 生成的 0.1.0 制品回填；仓库里的全零值不是可安装发布值。
- 更新器已经接入并有本地签名反向验证，但尚未在全新机器上完成一次真实的跨版本更新。
- 全新 Windows / macOS 机器的安装验收尚未完成；浏览器直下的未签名包仍可能触发 SmartScreen 或 Gatekeeper。
- winget 是可发现性入口，不承诺无警告安装。
