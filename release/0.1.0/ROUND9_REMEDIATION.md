# MarkdownBuddy 0.1.0 第九轮整改与复验

2026-12-23，上海。版本仍为 0.1.0，正式发行继续暂缓。

## 发现与根因

### WebKit 启动

Ubuntu 22.04.5 x86_64 缺少 `libgstcodecparsers-1.0.so.0` 和 `libavif.so.13`。官方候选包来自 `libgstreamer-plugins-bad1.0-0` 和 `libavif13`，运行时还需要官方包中的 `libgav1` 与 `libyuv`。容器不能写 dpkg 锁，因此本轮使用官方 `.deb` 隔离解包目录并直接设置 `LD_LIBRARY_PATH`。WebKit 直接启动成功。

### WebKit 平台识别

Playwright Linux WebKit 的 `navigator.userAgent` 仍包含 `Macintosh`，而 `navigator.platform` 为 `Linux x86_64`。旧测试 fixture 只改 UA，应用把拼接后的字符串误判为 macOS，导致 Ctrl 保存场景失败。平台解析现在按 `userAgentData.platform`、`navigator.platform`、UA 的顺序取第一个明确结果。fixture 不再覆盖 UA。

### 草稿恢复配额

IndexedDB 写回在异步 `onsuccess` 回调中抛出 `QuotaExceededError` 时没有传回事务层。恢复内容仍显示，用户看不到存储失败提示。新增事务 guard，把异步写入异常传递到恢复状态，保留可读的草稿并同时显示配额提示。恢复后清除故障状态，只有显式保存才写原文件。

### 查找性能

混合中文和英文的大文档中，ASCII 查询在短段上反复构造码点数组。四批交错复测中，Chromium 的完整结果中位从 13.35 ms 降到 11.95 ms，WebKit 从 14 ms 降到 13 ms。独立探针对 `ASCII` 的扫描时间从约 144 ms 降到约 11 ms，对无命中 `xyz` 从约 140 ms 降到约 9 ms。Unicode、代理对、大小写和原始 UTF-16 偏移仍由回归测试保护。

### 原生文档快照

`md-fs::Document` 同时保留 `text` 和 `original`，打开大文档时会复制正文。现在干净文档延迟保存旧正文，在第一次修改时才把旧文本移入 `original`，快照交付通过 `into_text` 移交正文所有权。字节级回归保持通过。

### 公式复制

Typst 0.15.1 生成的真实 PDF 视觉上正确，公式结构为 Tagged PDF 的 `Formula`。普通文本提取仍为 `mc2` 和 `x2`，源码 caret `^` 不会进入通用剪贴板。加入 `mathAlt` 选项后，PDF 公式写入原始 TeX 的 `/Alt`，不会增加可见的重复文本。不同 PDF 阅读器是否把 `/Alt` 用作复制来源仍需真实设备复验，源码 caret 的跨阅读器复制问题没有宣称完全解决。

### 包体积

本地未签名 deb 为 13.54 MiB，依赖 `libwebkit2gtk-4.1-0` 和 `libgtk-3-0`。自包含 AppImage 为 89.85 MiB，主要来源是 90,005,897 字节的 WebKitGTK、33.77 MiB 的 JavaScriptCore、29.48 MiB 的 ICU 数据、15.23 MiB 的应用二进制和约 5.7 MiB 的中文字体。它没有达到 15 MB 目标。AppImage 仍是离线自包含格式，deb 是依赖系统运行库的轻量格式，二者不能混写成同一个体积结论。

## 本轮改动

| 文件 | 变更 |
|---|---|
| `apps/desktop/src/app/accelerator.ts` | 优先使用明确平台字段，避免 WebKit 兼容 UA 覆盖 Linux 键盘语义 |
| `apps/desktop/tests/browser-fixture.mjs` | 移除 UA 伪装，保留真实引擎平台字段 |
| `apps/desktop/src/app/drafts.ts` | 传递异步 IndexedDB 写入错误，恢复配额失败可见且可重试 |
| `apps/desktop/tests/recovery.mjs` | 增加双引擎配额恢复、完整末笔和显式保存回归 |
| `apps/desktop/src/app/findIndex.ts` | 混合脚本文本的 ASCII 查询复用 UTF-16 字符串搜索，保留码点偏移 |
| `apps/desktop/src/app/findIndex.test.ts` | 增加混合脚本、大小写、代理对和无命中测试 |
| `crates/md-fs/src/document.rs` | 延迟保留原正文，并增加所有权移交和首轮修改测试 |
| `apps/desktop/src-tauri/src/ipc/document.rs` | 快照直接移动正文，避免大文档额外复制 |
| `packages/md-export/src/export/typst.ts` | 为 PDF 可选写入公式原始 TeX 的 `/Alt` |
| `apps/desktop/src/export/prepare.ts`、`service.ts` | PDF 导出启用公式替代文本，超限时保留原有降级路径 |
| `apps/desktop/src/export/prepare.test.ts` | 增加公式视觉内容和 `/Alt` 源码形态测试 |
| `apps/desktop/tests/typst-formulas.mjs` | 生成真实 Typst PDF，检查渲染、文本提取、结构和像素一致性 |
| `apps/desktop/tests/linux-native-memory.py` | 增加进程类型、私脏页、编辑器数量、草稿写入量和原文哈希采样 |

## 实际验证

- WebKit 官方库隔离启动成功。
- Chromium 和 WebKit recovery、smoke、更新矩阵和 locale 矩阵通过。新增恢复配额场景双引擎通过，三轮 recovery 重试和三轮 WebKit locale 复测没有失败。
- 1 MB 首屏中位 47.6 ms，10 MB 打开中位 196.9 ms。headless Chromium 连续滚动 60 fps。
- 原生 WebKit 交错滚动复测约 60 fps。原生长测仍超内存预算，改前 10 MB 首页 60 秒 PSS 约 522.61 MiB，改后约 576.93 MiB，改后 300 秒约 582.63 MiB。由于操作序列、WebKit 分配器和容器负载存在差异，这组结果只能作为当前环境的复测样本。
- Chromium 搜索四批配对中位首帧 9.2 ms → 8.35 ms，完整结果 13.35 ms → 11.95 ms。WebKit 首帧 10 ms → 10 ms，完整结果 14 ms → 13 ms。没有把不可比的历史 Apple M4 基线混入判定。
- Typst 0.15.1 真实 PDF 的页面渲染一致，Tagged PDF 的五个公式都有原始 TeX `/Alt`。普通 `pdftotext` 仍不包含 caret。
- `pnpm install --frozen-lockfile`、生产依赖审计、`pnpm check`、`pnpm test`、`pnpm test:tools`、`pnpm test:perf`、`pnpm test:packaging`、`pnpm build:desktop`、许可证、NOTICE、隐私、版本、chunks、前端体积、Rust 测试、clippy、fmt、deny、UI smoke、recovery、first-screen 和 scroll 均通过。

## 未解决与发布阻塞

- Linux 全进程 PSS 仍明显超过 114.44 MiB，缺少统一硬件和真实桌面环境的稳定上界。
- 自包含 AppImage 仍约 90 MB，不能宣称达到 15 MB。
- 公式 `/Alt` 已加入本地 PDF 路径，但跨阅读器复制源码 caret 仍待真实设备验证。
- Windows WebView2、输入法、NVDA、400% 放大、打印、macOS VoiceOver、Linux Wayland/X11/FUSE/Orca 和三平台安装升级回滚仍缺真实设备证据。
- GitHub Actions billing lock、正式签名、公证、Release、tag、SHA256SUMS、updater 签名和包管理器正式哈希仍缺失。

## 结论

本轮修复了 WebKit 测试环境误判、恢复配额错误可见性、混合脚本查找热点和大文档快照复制路径，并取得了真实系统 WebKit 与真实 Typst PDF 证据。项目仍不具备正式发布条件，修改仅保留在本地工作区。
