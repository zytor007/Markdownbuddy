# 欢迎页按需加载与安装包验收

`e5c9e1f` 将阅读器、编辑器和文档状态提示的加载推迟到有打开文件时。HTML 导出代码在导出动作发生后加载。生产入口从 约 3.35 MB缩小至 577,615 字节。Debian 安装包的新进程从欢迎页点击最近文件，读取真实 WebView 的脚本和模块预加载链接。欢迎页只有入口脚本，正文出现后可见文档模块与图表引擎，按下导出后才出现 HTML 模块。[三个阶段的模块名](result.json)

## 内存与启动

| 环境与指标 | 上一构建 `52ad9d7` | 当前构建 `e5c9e1f` |
|---|---:|---:|
| Apple M4，欢迎页空闲十秒，系统归属该应用的所有进程物理内存 | 152.8–158.1 MiB | 98.6–108.0 MiB |
| Debian 软件绘制，欢迎页空闲十秒，应用和 WebKit 子进程 PSS | 309.0–314.6 MiB | 258.8–264.0 MiB |
| Debian，全新 XDG 配置启动至欢迎页可读 | 291.2–387.7 ms | 196.5–213.0 ms |

macOS 26.5.1 在 Apple M4 上运行同一份生产前端和 release 配置，使用单独的 QA bundle ID。五次合计物理内存为 103.4–113.2 MB，均低于 120,000,000 字节。Debian 13 arm64 使用 WebKitGTK 2.54.0 和 Xvfb。表中 Linux 读数取自每轮单独运行的应用。第一组测量前两轮与另一个 UI 用例重叠，PSS 会分摊共享页，原始记录单独保留。[Mac 进程读数](macos-idle.json) · [Mac 欢迎页](macos-welcome.png) · [独占 Linux 读数](linux-isolated-idle.json) · [含并行用例的初测](linux-concurrent-idle.json) · [上一构建及最小页面对照](../highlight/README.md)

全新 XDG 配置直接打开 10,101,151 字节 Markdown，按工具栏和正文像素判定可读。两组各五次，共八次在 1.5 秒内。第一组最慢 1554.8 ms，隔离复测最慢 1685.9 ms，两组的最慢值均在组内第一次。欢迎页和长文的像素探针、语料哈希、分辨率与对照构建相同。[第一组](linux-first-large.json) · [隔离复测](linux-isolated-large.json) · [长文首屏](linux-large.png) · [复测方法](../startup/README.md)

## 阅读、编辑、复制和导出

- 原生 Debian 应用从最近文件打开中英混排样本，渲染两处公式、带 token 的 JavaScript 和 Mermaid SVG。单文件 HTML 为 1,467,055 字节，读回确认正文、两个排版公式、代码和图表源码均在。导出前后源 Markdown 的 SHA-256 相同。[样本](sample.md) · [阅读截图](reading.png) · [导出完成截图](export.png) · [HTML 文件位置与哈希](packages.json)
- 折叠的 35 行代码通过代码块复制按钮写入 X11 剪贴板，逐字节回读 735 字节。第一列排序后，屏幕首行为 Alpha。TSV、CSV、Markdown 都保留原表的 Zeta、Alpha 顺序，CSV 保留 CRLF。[系统剪贴板读数](clipboard.json) · [表格复制界面](clipboard.png)
- 跨 70 个标题点击第二张表格，首次进入源码态选中 NEEDLE，切换模式后撤销、重做和保存通过。终止四个高亮 Worker 后完成主线程回退，点击重试后新的 Worker 返回了请求，错误列表为空。[编辑器读数](first-edit.json) · [Worker 回包](worker-retry.json)

两个 arm64 本地安装制品核验了前端入口、文档模块、Worker、随包字体、NOTICE 和许可。macOS 归档通过解包后的完整 ad-hoc 验签。3,483 项前端测试、346 项 Rust 测试、148 项性能测试、116 项分发断言和五个工作区的类型检查通过。构建分块检查沿产物的实际导入路径确认两套图引擎按需载入。[制品校验](packages.json) · [本地门禁](checks.json)

## 复测

Linux 在独立的 Openbox、D-Bus 和 Xvfb 会话以普通用户运行，设置 `LANG=C.UTF-8`、`TAURI_WEBVIEW_AUTOMATION=true` 和 `WEBKIT_DISABLE_DMABUF_RENDERER=1`，启动 `WebKitWebDriver --port=4444`。下列探针各用全新 XDG 配置及新的输出目录。系统剪贴板回读需要 PyGObject 和 GTK 3，原生保存操作使用 xdotool。

```sh
python3 document-on-demand.py /tmp/mb-document-loading
python3 clipboard-check.py /tmp/mb-clipboard
```

Apple M4 使用上一批相同的原生测量程序，工序包括确认欢迎页可操作、等待十秒并逐进程读取物理内存。[测量程序和编译命令](../highlight/README.md)
