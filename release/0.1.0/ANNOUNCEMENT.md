# MarkdownBuddy 0.1.0 announcement draft

## 中文

MarkdownBuddy 0.1.0 候选版准备接受发布审阅。

它是一个桌面 Markdown 阅读器兼编辑器：保留原始 Markdown 作为唯一真源，同时提供表格视图交互、Mermaid / ECharts、公式、图片、代码高亮、大纲、查找和多标签。界面支持简体中文与 English，应用内更新使用内置公钥验证的 Minisign 签名。

安装路径按目标提供：Windows 首选 Scoop；macOS / Linux 首选 `curl` 安装脚本；winget 用于被搜索到。**winget 不是无警告通道**。浏览器直下的未签名 Windows 安装包可能被 SmartScreen 拦截，确认发布来源和哈希后，在详情页选择继续；macOS 直下包可能需要“仍要打开”。

这次候选版仍有四项公开限制：Scoop / winget 正式哈希要等 CI 制品审阅后回填；更新器尚未完成全新机器上的跨版本实测；Windows / macOS 全新机器安装验收尚未完成；未购买代码签名证书，因此浏览器直下仍可能出现系统提示。项目不会把这些状态写成“已完成”。

## English

MarkdownBuddy 0.1.0 is ready for release review.

It is a desktop Markdown reader and editor that keeps the original Markdown as the only source of truth while adding view-only table workflows, Mermaid / ECharts, math, images, code highlighting, outline navigation, find, and multiple tabs. The UI ships in Simplified Chinese and English, and in-app updates use Minisign signatures checked against an embedded public key.

Use Scoop on Windows, the `curl` installer on macOS / Linux, and winget for discoverability. **winget is not a warning-free channel.** A browser-downloaded unsigned Windows installer may be stopped by SmartScreen; inspect the publisher and checksum before choosing the explicit continuation action. A browser-downloaded macOS package may require “Open Anyway”.

Four limits remain public: official Scoop / winget hashes wait for reviewed CI artifacts; a clean-machine cross-version update has not been run; clean Windows / macOS installation acceptance is open; and the project does not buy code-signing certificates, so browser downloads may still show OS prompts.
