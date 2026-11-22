# 0.1.0 桌面验收 · 2026-11-22

PDF 与图表使用 `f559232`，大纲优化使用 `b0eb595`，安装包证书依赖使用 `af9bfa1`，草稿恢复使用 `535c538`，按视口预挂正文的优化使用 `ef458b9`，自动链接识别与排序优化使用 `61f8e39`。Linux 宿主运行 Debian 13 arm64、GTK 3.24.49 和 WebKitGTK 2.54.0，安装了 Noto CJK。生产前端嵌入 Tauri 2.12.7 调试二进制，Rust 1.92.0。系统打印由普通桌面进程通过 GTK “Print to File” 生成。图表与查找使用 WebKitWebDriver、真实 GTK 文件选择器和键盘。虚拟显示器由 Xvfb 提供。

最新源码 `8840923` 的 Debian 安装包已验证代码围栏和块级公式在切档、显式保存及接受外部修改后正常显示。Mac 和 Ubuntu 的生产前端共记录了 30 份 Playwright trace，含 Ubuntu 1 MB 超过 300 ms 的失败样本。[浏览器与原生编辑验收](browser-and-editor/README.md)

## PDF

源文档含 85 段、中文、数学公式、表格、相对路径图片和末尾标志。下表的页数由 Poppler 读回。四套快档和下载失败回退均包含 01–85 的有序段号、Noto 与 KaTeX 字体、1024 × 1024 图片和最后一页的结束标志。[源文档](export/fast-print-paper.md) · [复核脚本](export/linux/verify.py)

| 输出 | 页数 | 文件 |
|---|---:|---|
| 技术文档 · 快 | 9 | [PDF](export/linux/tauri-technical-fast.pdf) |
| 研报 · 快 | 9 | [PDF](export/linux/tauri-report-fast.pdf) |
| 论文 · 快 | 7 | [PDF](export/linux/tauri-paper-fast.pdf) |
| 信纸 · 快 | 8 | [PDF](export/linux/tauri-letter-fast.pdf) |
| 论文 · 下载失败进入系统打印 | 7 | [PDF](export/linux/tauri-paper-fallback.pdf) · [界面](export/linux/tauri-fallback-panel.png) |
| Typst 0.15.1 · 首次下载 | 5 | [PDF](export/linux/typst-first-online.pdf) · [界面](export/linux/typst-first-online.png) |
| Typst 0.15.1 · 命中缓存 | 5 | [PDF](export/linux/typst-cached.pdf) · [界面](export/linux/typst-compile.png) |

修复前的论文 PDF 共 7 页，仅有 73 段。可在安装 Python 3 和 Poppler 的环境运行 `python3 export/linux/verify.py` 复核新文件和负例。Typst 首次下载来自官方 GitHub Release，归档和解开的程序分别通过仓库清单校验。Linux 可执行文件的 SHA-256 为 `3088dd985a891d804a98c69db24dfca77a35878e45d40e38c79cf36d72bcd4c1`。[修复前 PDF](export/linux/before-paper-clipped.pdf) · [引擎清单](../../../crates/md-typst/vendor.json)

| 操作 | 观察 |
|---|---|
| 在 GTK 点取消 | 没有保存 PDF，返回应用。[截图](export/linux/tauri-cancel-panel.png) |
| 初次下载时取消 | 用本地代理保持 CONNECT 等待，点击取消至连接关闭为 0.226 秒，面板显示取消。[截图](export/linux/typst-download-cancel.png) |
| 编译运行超过 120 秒 | 暂停本次验收的 Typst 子进程，面板显示 `pdf_compile_timeout`，旧 PDF 字节保留。[截图](export/linux/typst-timeout.png) |
| 替换失败 | 非特权用户尝试替换 sticky 目录中属于另一用户的文件，得到 `pdf_output_replace_failed`。与超时用例的旧 PDF 哈希相同，导出临时文件已清理。[截图](export/linux/typst-replace.png) · [两次哈希和计时记录](export/linux/faults.log) |

## 图表与编辑

打开双语样例中的 ECharts 图表，选择 Enlarge，分别点击 Export PNG 2x 和 Export SVG，在两个系统保存框中指定目标。SVG 的 viewBox 是 672 × 57，PNG 回读为 1344 × 114。图表含 261 种 RGBA 像素值。[样例](graph/sample.md) · [PNG](graph/chart.png) · [SVG](graph/chart.svg) · [Viewer 截图](graph/viewer.png) · [哈希](graph/result.txt)

在同一宿主编辑态按 Ctrl+F，输入 needle 和回车，关闭搜索后焦点回到 CodeMirror 正文，能够继续输入。[查找截图](editor/find.png) · [操作记录](editor/find.txt)

在安装包中输入草稿后强制终止应用，从阅读态重开并恢复；显式保存前原文件的 SHA-256 保持一致。外部改写后重启会显示冲突提示，丢弃草稿后再次启动也会保留外部版本。[恢复提示](editor/draft-offered.png) · [外部变更](editor/draft-external.png) · [四次磁盘回读](editor/draft-recovery.log) · [复测脚本](editor/recovery.py) · [四项突变结果](editor/draft-mutations.txt)

在 Debian 已安装的应用中使用 IBus 1.5.32 和 libpinyin 1.15.8 输入 `nihao` 并按空格选词。IBus 记录五次预编辑、五次候选列表变化、一次提交。WebView 收到可信的 `compositionend` 事件“你好”。切换阅读和源码、撤销、重做后再显式保存，文件 SHA-256 为 `a0485045e0bcd2af5b051ac4e86f517fb9218747ab2070795477fccff98ecea8`。[系统候选窗口](editor/ime-preedit.png) · [提交后的编辑器](editor/ime-committed.png) · [输入法事件](editor/pinyin.json)

在第一份文件上保留未保存输入，在新标签打开第二份后从外部改写第一份。切回标签后，应用拦截了保存与关闭。差异窗口同时列出本地输入和外部文本，手工接受外部版本后两个文件的哈希均符合预期。[冲突截图](editor/tab-conflict.png) · [哈希与操作结果](editor/tab-conflict.json)

`61f8e39` 的 Linux 优化包打开 10 MB 文档，普通滚动三轮为 60.85–61.29 FPS，连续跨全文跳转为 59.00–60.85 FPS。四次开窗至可读为 1.35–2.56 秒，一次达到 1.5 秒目标。[性能测试与复测方法](performance/README.md)

macOS 26.5.1 arm64 的隔离 QA 构建通过系统简体拼音选词。编辑区显示预编辑文本“ni hao”，按空格后显示“你好”。阅读、源码、⌘Z、⇧⌘Z 和 ⌘S 均经原生辅助功能接口与文件回读复核。[预编辑截图](editor/macos-pinyin-preedit.png) · [选词截图](editor/macos-pinyin-committed.png) · [文本与哈希](editor/macos-pinyin.json)

`f5b16c7` 的 Linux 安装包从最近文件点击 10 MB 文档用时 793–818 ms。每轮全新用户配置，独立进程启动至正文像素出现为 2.079–3.908 秒。首次进入编辑态、第二张表的选择位置及跨模式撤销重做均已复测。[打开与表格验收](startup/README.md) · [两个本地制品](startup/packages.json)

Debian Orca 已通过两份文档的名称播报、查找返回及切标签。macOS VoiceOver 10 的字幕显示了两份文档的文件名和编辑区角色，返回编辑区时另行录得 5.34 秒语音。[两平台读屏录音、截图与校验](accessibility/README.md)

`9d81c96` 将 Linux 字体检测移出窗口线程。使用 4 秒字体查询延迟，旧包在 4436.7 ms 显示测试段落，新包在 340.1 ms 已显示。正常配置下，10 MB 文档直接启动的两组共十次为 1108.3–1492.7 ms，最近文件点击为 793–832 ms。后续单次原命令复测为 1700.3 ms，11 次直接启动中有 10 次低于 1.5 秒。同机复装旧包也能在正常字体条件下达到 1.5 秒。[延迟对照与正常计时](startup/README.md) · [本地 arm64 制品校验](startup/9d81c96-packages.json)

无文档启动至欢迎页五次为 269–296 ms。空闲 10 秒后，以 PSS 合计应用和两个 WebKit 子进程，占用 362–369 MiB。临时替换为仅一段 HTML 的对照构建占用 216–221 MiB。两组均超过 120 MB 的计划值。[逐进程测量](startup/9d81c96-idle.json)

`52ad9d7` 修复了高亮 Worker 收到结构化消息时的解析错误。Debian 安装包在四个 Worker 被终止后完成回退，点击重试后收到了真实高亮回包。按需建池让 Debian 空闲 PSS 中位数减少 54.8 MiB。Apple M4 欢迎页五轮合计物理内存为 152.8–158.1 MiB。[故障对照、进程读数与截图](highlight/README.md) · [本地安装包](highlight/packages.json)

`e5c9e1f` 的欢迎页只加载入口脚本。Apple M4 五次空闲物理内存均低于 120 MB。Debian 独占五轮欢迎页为 196.5–213.0 ms，PSS 为 258.8–264.0 MiB。安装包从最近文件打开正文、公式和 Mermaid，导出了可回读的单文件 HTML。折叠代码和三种表格格式已通过系统剪贴板逐字节校验。[分阶段加载、内存、截图与制品](document-loading/README.md)

`87c76d2` 在本机 20 轮直接启动 10 MB 文档时有 19 轮低于 1.5 秒，最慢 2.153 秒。修正数字后缀锚点冲突后，四个大纲目标均定位到各自正文段落。Apple M4 的五轮欢迎页内存均低于 120 MB。[对照测量、原生截图与制品](first-screen/README.md)

## 安装与卸载

使用 Debian 13 arm64 基础镜像、APT 的 `--no-install-recommends` 和全新普通用户。第一次安装缺少系统根证书，下载失败，应用打开系统打印窗口。增加 deb / rpm 的 `ca-certificates` 依赖后，在第二个全新容器安装本地 deb，完成首次启动、打开 Markdown、在线获取引擎和导出五页 PDF。逐字节核对了安装目录中的 NOTICE 和三份第三方许可证，卸载后的 Markdown 和 session.json 的 SHA-256 均保持一致。[安装包与资源哈希](install/installed.txt) · [首次导出](install/first-export.png) · [PDF](export/linux/typst-installed.pdf) · [卸载回读](install/uninstall.txt) · [修正前系统回退](install/before-certificates.png)

本地安装包为调试配置，使用生产 Web 资源，未签名。该轮安装制品的 SHA-256 为 `6926e51dd8fab8a569991967c15fc180d3f5b06f8dbdaa85e8bbfd562b8dfc25`。

包含草稿恢复的 Debian arm64 调试包 SHA-256 为 `2302fae953368919a0c82cbf0a5366e8d5e6c40184f4ac7c56a348aaa4b555ef`。复装后从 `/usr/bin/markdownbuddy-desktop` 完成了上述恢复与拼音操作。macOS arm64 本地调试压缩包经 ad-hoc 签名后归档，重新解包通过严格验签，包内 NOTICE 和三份许可证与仓库文件逐字节一致。[deb 回读](install/drafts-deb.txt) · [macOS 压缩包哈希与验签](install/macos-local.txt)

用 `ef458b9` 的生产前端和 release 配置另行生成了两个 arm64 本地优化包。Debian 包为 11,625,658 字节，全新安装后首次在线导出 5 页，85 段全部可回读。强制终止、恢复、显式保存、外部改写和丢弃后重启均按预期工作。卸载前后两份测试文档和各自的会话文件哈希逐一相同。macOS 压缩包为 11,365,912 字节，重新解包通过 ad-hoc 验签和四份许可资源比对。[Linux 安装、恢复与卸载记录](install/linux-release-local.txt) · [导出截图](install/release-first-export.png) · [导出 PDF](export/linux/typst-release-installed.pdf) · [恢复提示](install/release-draft-offered.png) · [外部改写提示](install/release-draft-external.png) · [macOS 读回记录](install/macos-release-local.txt)

`61f8e39` 的两个 arm64 优化包已核对内嵌前端入口、NOTICE、三份许可和四份字体。新 Debian 13 容器首次导出 5 页、85 段，强制终止后恢复、外部改写和丢弃后重启均通过。卸载后两份 Markdown 和会话文件哈希一致。[包路径、大小与哈希](install/61f8e39-packages.json) · [首次导出截图](install/61f8e39-first-export.png) · [导出 PDF](export/linux/typst-61f8e39-installed.pdf) · [草稿恢复](install/61f8e39-draft-offered.png) · [外部改写提示](install/61f8e39-draft-external.png) · [恢复与卸载读回](install/61f8e39-uninstall.txt)

另用 FontTools 4.61.1 从官方发行的宋体和黑体归档重新生成了四个随包字体，字节与安装包中的字体源文件一致。[上游与产物哈希](install/font-provenance.txt)

安装 `python3-pyatspi`、`python3-gi`、`gir1.2-gtk-3.0`、`xdotool`、`openbox`、`xvfb`、`xauth`、`dbus-daemon` 后，以普通用户运行以下命令可复测强制终止和外部冲突。最后一个参数是新的输出目录。

```sh
xvfb-run -a -s '-screen 0 1440x1024x24' dbus-run-session -- python3 editor/recovery.py /tmp/mb-recovery-proof
```

## 安装、更新与回滚

macOS 真机使用独立 QA 标识在设置页完成 0.1.0 → 0.1.1 签名更新、重启和手动降级。生产标识安装包通过替换失败后重开、重试与自定义目录卸载。两种 Linux 架构的分发脚本通过，arm64 另经 GIO 打开文档。[完整步骤、截图与制品清单](installation-lifecycle/README.md)

Linux x86_64 的通用 AppImage 已在独立 Ubuntu 运行桌面完成安装、设置页签名更新和手动回滚。Mac Intel 包通过 Rosetta 打开正文并卸载。Windows 的 GNU 交叉构建 ZIP 与 NSIS 已从实物回读字体、许可证、程序和 WebView2 加载器。通用包和系统 WebKitGTK 实验包的体积与依赖实测一并归档。[跨平台包索引](platform-packages/README.md)

## 发布条件

本地前端与 Rust 测试、类型检查、构建、Clippy 和四套分发脚本通过。生产 npm 审计各严重级别均为 0。RustSec 在线审计四项通过。许可保留 CDLA 全文，Rust 策略记录 Linux opener 依赖 zbus 5 带来的三条停维护公告，待上游迁移到 zbus 6 时复查。[本地门禁结果](release/local-checks.json)

`9d81c96` 复核通过 3,480 项前端测试、346 项 Rust 测试、148 项性能测试及 116 项分发脚本断言。类型检查、Clippy、前端分块、生产依赖审计、许可和隐私基线均通过。[本次提交的检查结果](release/9d81c96-checks.json)

远端 `main` 的运行 37565942045 有 8 个作业，均在运行任何步骤前因账户计费锁定失败。当前环境的非交互 push dry-run 已抵达 GitHub 并因缺少仓库写凭据退出。恢复账户和写入权限后，需推送已复核提交，取得同一提交的 CI、签名候选制品与清单，再做 Windows、macOS、Linux 的干净更新和回滚，最后审阅并发布。[原始运行](https://github.com/zytor007/Markdownbuddy/actions/runs/37565942045) · [状态记录](release/ci-status.json) · [首发清单](../../../release/0.1.0/RELEASE_CHECKLIST.md)

在本目录执行 `shasum -a 256 -c SHA256SUMS` 可复核所列本地验收文件。
