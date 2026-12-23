# MarkdownBuddy 0.1.0 第十轮执行计划

2026-12-23，上海。版本保持 0.1.0，正式发行继续暂缓。本轮只保留本地修改，不推送、不打 tag、不创建 Release，也不改生产签名配置。

## 本轮目标

- 在 Ubuntu 22.04.5 x86_64、系统 WebKitGTK 2.50.4、真实 Tauri release 二进制上继续定位全进程树 PSS。预算仍为约 114.44 MiB。
- 将宿主进程、WebKitWebProcess、WebKitNetworkProcess、共享库、匿名映射、私有脏页、DOM、编辑器、草稿写入量和标签数量分开记录。
- 交错运行改前二进制与当前二进制的原生滚动、全文跳转和查找。保存首帧、完整结果、命中数、末项可见性、截图、日志和首次失败。
- 用真实 Typst 0.15.1 PDF 复核视觉像素、Tagged PDF、Formula 结构、`/Alt`、Poppler 文本提取和常用 Linux 阅读器行为。
- 重新构建依赖系统 WebKitGTK 的 deb 与自包含 AppImage，分开记录依赖、运行条件和体积来源。
- 执行完整前端、工具、Rust、UI、性能和打包门禁。浏览器模拟通过不会解除原生内存、实机、签名、远端 CI 或发布阻塞。

## 证据边界

- 原生证据使用真实 Tauri release 和 WebKitGTK 2.50.4。Xvfb 与软件渲染可以代表当前 Ubuntu 容器的原生路径，不能代表真实 Wayland、X11 桌面、发行版安装和物理显示器。
- Chromium 与 Playwright WebKit 用于跨引擎回归和可重复的模拟证据。原生滚动与查找的结论只采用 WebKitWebDriver 读取。
- PDFKit 是 macOS 框架。本轮在 Ubuntu 上记录不可用状态，并复核 Poppler 与 Evince，不能把 `/Alt` 的存在写成所有阅读器的复制行为都已解决。
- FUSE 在当前容器受权限限制。AppImage 直接挂载失败时保存错误，并用解包 AppDir 复核内容和启动条件，不能把容器权限错误写成 AppImage 的兼容性结论。

## 执行阶段

### 1. 环境与构建指纹

- 记录系统、WebKitGTK、Rust、Node、pnpm、Tauri release 二进制 SHA-256 和前端构建时间。
- 使用 `tauri build --no-bundle --ci` 生成真实生产前端嵌入的二进制。裸 `cargo build --release` 产生的开发 URL 二进制不能用于原生页面结论。
- Ubuntu 缺失的 WebKit 依赖使用官方 deb 隔离解包和 `LD_LIBRARY_PATH`。保留首次失败与重试日志。

### 2. 原生内存分配与进程树

- 欢迎页、1 / 5 / 10 / 20 MiB 文档各三份，合计 12 个标签。执行阅读、源码、编辑器、选区、撤销、重做、再次撤销、关页、重开和原文 SHA-256 核对。
- 每个阶段读取 `/proc/*/smaps_rollup` 的 PSS、Pss_Anon、Pss_File、Pss_Shmem、RSS、私有脏页、私有干净页、共享干净页、Anonymous、AnonHugePages 和 SwapPss。
- 对每个进程按映射对象聚合 `smaps`，重点区分 `[anonymous]`、`[heap]`、WebKitGTK、JavaScriptCore、ICU、字体、应用二进制和图形库。
- 记录 DOM 数量、`.cm-editor` 数量、标签数量、IndexedDB 草稿写入次数和写入字符数。记录首次失败、失败阶段和仍存活的子进程。
- 重点判断匿名页增长是否来自解析树、文档快照、CodeMirror 历史、虚拟窗口、图表、数学引擎、字体、IndexedDB、Worker、监听器或定时器。若证据不足，保留为未隔离根因。
- 不清空撤销历史、不强制 GC、不重启进程、不删除断言、不跳过场景，也不从总 PSS 中扣除宿主或 WebKit 进程。

### 3. 原生滚动与查找

- 10 MiB、10,000 节长文保存首屏和末节截图。普通滚动与跨全文跳转各三轮，记录 180 个帧间隔、FPS、p95 和末节文本。
- 对改前和改后同机交错执行查找。查询包括无命中、四处命中和 50,000 处高频命中。每个查询记录首帧、完整结果、显示标签、命中节点数和末项是否可见。
- 原生 WebKit 结果与 Chromium 结果分开保存。任何驱动超时先保存错误和阶段记录，再判断测试是否可复现。

### 4. PDF 公式复制

- 用真实 Typst 0.15.1 生成中文与英文 control / tagged PDF。
- 复核 Poppler `pdfinfo`、`pdffonts`、`pdftotext -raw`、`pdftotext -layout`，检查 Tagged PDF 和五个 `/Formula` 对象的 `/Alt`。
- 使用 PyMuPDF 比较 control / tagged 页面像素。使用 Evince 做 Linux 阅读器启动复核，记录 PDFKit 在 Ubuntu 不可用的限制。
- 若普通文本提取仍没有源码 caret，记录为格式与阅读器限制，不宣称跨阅读器剪贴板已解决。

### 5. 安装包体积

- 重新生成 deb 与 AppImage，保存 SHA-256、文件大小、deb 依赖、AppDir 成员和最大文件清单。
- 将前端资源、Rust 二进制、WebKitGTK、JavaScriptCore、ICU、GTK、GStreamer、字体和共享数据分组。
- deb 与 AppImage 分开判定。不能通过隐藏运行依赖或删除核心功能宣称达到 15 MB。

### 6. 回归门禁与发布决定

- 执行用户指定的全部 `pnpm`、`cargo` 和 `git` 命令。WebKit recovery 如遇缺库，使用官方隔离库重跑原命令并保存两次日志。
- 通过只代表代码和本地环境在该命令下通过。真实 Windows、macOS、Wayland、X11、FUSE、Orca、VoiceOver、NVDA、输入法、安装升级回滚、远端 CI、正式签名和发布审批仍需独立证据。
- 任何一项原生内存、真实平台、签名或远端证据缺失，0.1.0 继续保持 HOLD。
