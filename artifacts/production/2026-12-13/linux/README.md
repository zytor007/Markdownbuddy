# Linux 原生文件监听与滚动

Debian 13 arm64 容器，WebKitGTK，Xvfb 1440 × 950 × 24，Openbox，普通用户，软件绘制。生产前端加 Tauri release 二进制，默认窗口。用 tests/perf/corpus.mjs 的 makeTenMbDocument() 生成 long.md。原生 WebKitWebDriver 驱动应用，脚本位于本目录。运行前配置隔离的 XDG 目录，设置 WEBKIT_DISABLE_DMABUF_RENDERER=1，滚动时开启 TAURI_WEBVIEW_AUTOMATION=true。脚本中的工作路径和端口对应本机容器，复测应使用全新目录。

[原始帧间隔](scroll.json)里普通滚动仅为 28.22、26.30、31.02 次/秒。脚本在应用打开文件后读取原文计算 SHA-256，引发 Linux 监听回路。[逐项排查](diagnostic.json)发现静止时每隔约 250 ms 同样会停顿。[暂停 WebDriver 轮询](no-poll.json)后停顿仍在。

[独立探针](watch.py)不用 WebDriver，等 9 秒后按每段 4 秒记录原文件的打开事件和主进程 /proc/PID/io 的 rchar 增量。0 秒事件是探针自己的外部操作。rchar 包含 IPC 等所有读取，不能等同于物理磁盘流量。[修改前](watch-before.json)外部只读引发 15 次多余打开，增量 151,520,509 字节。[修改后](watch-after.json)只读没有额外打开，外部写入后应用于 256 ms 读回一次。文件监听单测 35 项通过，覆盖读后静默、真实写入和原子替换。

[仅修复监听后](fixed/scroll.json)，以 180 个回调间隔计，每帧移动 32 px 为 60.44、59.92、60.24 次/秒。每帧跳过全文 1/180 仍只有 25.48、18.75、26.97 次/秒。[分离大纲自动跟随](compare-fixed.json)用 60 个间隔、每帧 48 px 或 1/60 全文，临时禁用 scrollIntoView 后跨段跳转从 24.1 升至 55.8 次/秒。此实验只用于诊断。

[空闲内存](idle.json)按五次独立启动后第 10 秒的主、网页与网络进程 PSS 合计。fixed/idle.json 为同一轮测量副本。所有滚动读数均为应用 WebView 回调时序，未测显示器真实呈现帧率。

[大纲跟随后移 100 ms 的中间版本](outline/scroll.json)在同一 180 帧协议下，普通滚动为 60.16、60.00、60.20 次/秒，跨段跳转为 54.23、49.38、58.67 次/秒。高亮和键盘焦点仍立即响应。随后新增的 Chromium 回归还发现触底时实测回填使末节偏离底部 6 px，已在视口校正时保持底部位置。

## 最终代码 f0a38c9

- WebKitGTK 2.54.0，GTK 3.24.49，Debian 13 arm64。容器使用本地离线依赖和 Rust 1.92.0 构建。先生成生产前端，再执行 `cargo build --offline --locked --release --features tauri/custom-protocol -p markdownbuddy-desktop -j 3`。以下读数取自 release 二进制。
- [三次连续滚动和跨段跳转](final/scroll.json)各 180 个回调。普通滚动为 60.42、59.94、60.04 次/秒，p95 均为 18 ms。每帧跳过全文 1/180 的结果为 37.73、47.67、58.65 次/秒，p95 为 55、35、20 ms。跨段压力场景仍有两轮低于 55。[首屏](final/start.png)和[第 10,000 节](final/end.png)均可读。该测试使用 Xvfb 软件绘制，未测物理显示器呈现率。
- [五次启动](final/launch.json)每次创建全新 XDG 配置，从 WebDriver 请求启动应用开始，约每 25 ms 查询一次。首段 DOM 存在且高度大于零的中位数为 791.9 ms。完整正文和 10,000 个标题就绪的中位数为 2,296.8 ms，五轮均超过 1.5 秒。两者均不测首个像素上屏。操作系统文件缓存可能复用。[启动探针](launch.py)
- [五次空闲测量](final/idle.json)的总 PSS 为 275.9–279.1 MiB。使用相同的 1120 × 800 窗口、WebKitGTK、Xvfb、用户和十秒等待，在 [C 程序](webkit-blank.c) 中只加载空白 HTML。[空白对照](blank-idle.json)五次为 213.9–215.2 MiB。两者都超过 120 MB，保留完整应用的总 PSS 作为门禁结果。不能用两组的差值代替总内存。此结论只适用于该运行环境。
- [真实编辑器回读](final/editor/result.json)来自仓库的 linux-editor-smoke.sh。阅读批注、首个编辑器选区、代码与公式、切换模式、撤销重做、保存和同长度外部替换均通过。[表格定位](final/editor/table-selection.png) · [编辑预览](final/editor/live-blocks.png)
- [重新称重和核对 SHA-256](appimage-readback.json)使用 11 月 22 日已有的两个 x86_64 制品。自包含版本 90,003,960 字节，依赖系统 WebKitGTK 的实验包 12,175,864 字节。两个哈希均匹配[历史记录](../../2026-11-22/platform-packages/size/comparison.json)。当前只有 arm64 的本地编译环境完成验证，未获得本次代码对应的正式 x86_64 AppImage。
