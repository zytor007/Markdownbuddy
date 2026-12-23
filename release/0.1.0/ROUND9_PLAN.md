# MarkdownBuddy 0.1.0 第九轮执行计划

2026-12-23，上海。版本保持 0.1.0，正式发布继续暂缓。本轮优先处理 WebKit 环境和恢复，再复核 Linux 原生进程树、查找、公式复制和安装包体积。所有改动只保留在本地工作区。

## 证据边界

- Chromium 和 Playwright WebKit 是浏览器模拟证据。
- Tauri 原生测量使用 Ubuntu 22.04.5 x86_64、WebKitGTK 2.50.4、Xvfb 和系统库。它可以代表当前容器中的 Linux 原生路径，不能替代真实 Wayland、X11、x86_64 设备和发行版安装验收。
- WebKit 的 Playwright UA 可能包含 Macintosh 兼容字符串。平台判断必须优先读取明确的 `navigator.platform` 或 `userAgentData.platform`。
- PDF 复制必须同时检查页面渲染、PDF 结构、文本提取和 `/Alt` 语义。`/Alt` 不等于每个阅读器的剪贴板行为。

## 本轮步骤

1. 安装 Ubuntu 官方 WebKit 依赖。系统 dpkg 受 `no new privileges` 限制时使用隔离解包，禁止 ABI 软链接。
2. 修正测试平台来源，复跑 smoke、recovery、更新矩阵和中英文矩阵。保留失败与重试记录。
3. 对 1、5、10、20 MiB 文稿进行原生进程树采样，核对 12 标签、阅读、源码、选区、撤销、重做、再次撤销、关页、重开和原文哈希。
4. 对搜索首帧和完整结果做四批同机交错配对。
5. 用 Typst 0.15.1 生成真实 PDF，检查公式视觉结果、文本层、Tagged PDF 和结构化公式替代文本。
6. 构建依赖系统 WebKitGTK 的 deb 与自包含 AppImage，拆分记录体积来源和运行条件。
7. 执行完整前端、工具、Rust、UI 和打包门禁。

## 通过条件

本轮不会因为浏览器模拟通过而解除 Linux 内存、设备、签名、CI 或发布阻塞。只有真实候选包、真实设备和远端 CI 证据齐全后，才重新评估正式发行。
