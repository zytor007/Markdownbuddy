# MarkdownBuddy 0.1.0 第十轮整改与复验

2026-12-23，上海。版本仍为 0.1.0，正式发行继续暂缓。本轮仅在本地提交诊断脚本、文档和[筛选后的证据](../../artifacts/production/2026-12-23/round10/)。未改动产品运行逻辑或生产签名配置。

## 本轮实际变更

| 文件 | 变更 |
|---|---|
| `apps/desktop/tests/linux-native-memory.py` | 采样器跳过无权限或已退出的 `/proc` 项，读取更细的 `smaps_rollup` 字段，按映射对象聚合 `smaps`，记录进程 PID、命令行和根进程。截图请求失败时保存错误文件，不覆盖原始阶段结论。 |
| 本地 `.workbuddy/round10/` | 原始证据保存在 `raw/`，构建和回归日志在 `logs/` 与 `final-regression/`。大文稿、数据库、运行配置及工具仅留本机。提交的采样将工作目录和用户目录替换为占位符。 |

这项代码变更是诊断能力增强，没有通过减少场景、清理撤销历史、强制 GC、重启进程或删除断言降低任何数值。

## 原生 WebKit 内存

### 环境与首次失败

- 系统为 Ubuntu 22.04.5 x86_64，系统 WebKitGTK 为 2.50.4。
- 直接使用 `cargo build --release` 生成的二进制只显示开发地址 `localhost`。首次 WebDriver 探针因此记录为页面无法连接。随后使用 `tauri build --no-bundle --ci` 生成真实生产前端嵌入的二进制，SHA-256 为 `c27a4e7c19477b099db32a47a9bf812e39f60d1806985a80058f6ab5342324f7`，大小为 15,194,456 字节。
- 驱动[首次监听失败](../../artifacts/production/2026-12-23/round10/native-memory-run1/failure.txt)后显式绑定 `127.0.0.1`。生产页面加载后的[采样失败](../../artifacts/production/2026-12-23/round10/native-memory-run4/failure.txt)来自扫描 `/proc/1/exe` 时的权限错误。
- WebKit recovery 的第一次完整命令因 Playwright MiniBrowser 缺少 `libgstcodecparsers-1.0.so.0` 而失败。官方 `libgstreamer-plugins-bad1.0-0`、`libavif13`、`libgav1-0` 和 `libyuv0` 被隔离解包，使用自定义 WebKit runner 重跑同一 `pnpm test:ui:recovery` 命令并通过。两次日志都保留。

### 进程树与映射

[24 次重开与空闲采样](../../artifacts/production/2026-12-23/round10/native-memory-run8/native-memory.json)共 17 个阶段。各进程字段为 KiB，全树合计和下表为 MiB。每个进程保留按 PSS 排序的前 24 组映射。

| 阶段 | 全树 PSS | 宿主 PSS | WebKitNetworkProcess PSS | WebKitWebProcess PSS | WebProcess Anonymous |
|---|---:|---:|---:|---:|---:|
| 12 标签开始 | 232.78 | 83.00 | 17.65 | 132.13 | 76.35 |
| 加载第 4 个标签 | 300.62 | 82.61 | 17.72 | 200.29 | 144.32 |
| 加载第 8 个标签 | 343.43 | 83.97 | 17.63 | 241.83 | 185.88 |
| 加载第 12 个标签 | 390.09 | 83.97 | 17.63 | 288.50 | 232.54 |
| 仅保留首个标签，等待 60 秒 | 320.36 | 90.71 | 17.60 | 212.05 | 155.33 |
| 完成 24 次重开，立即回首页 | 625.19 | 119.87 | 69.08 | 436.25 | 379.04 |
| 完成 24 次重开，回首页 60 秒 | 623.50 | 119.85 | 69.16 | 434.49 | 377.29 |
| 完成 24 次重开，回首页 300 秒 | 596.75 | 119.79 | 69.16 | 407.80 | 350.60 |

[独立欢迎页](../../artifacts/production/2026-12-23/round10/native-baseline-run1/native-baseline.json)同一次启动的即时、10 秒、60 秒全树 PSS 分别为 197.98、207.17、204.19 MiB。仅欢迎页就超过 114.44 MiB。混合负载中，从首次回首页到 24 次重开后 300 秒，WebProcess 的 Anonymous 从 154.54 增至 350.60 MiB，NetworkProcess 从 9.06 增至 60.48 MiB，宿主从 45.86 增至 74.46 MiB。末点仅按无路径映射归组的 PSS 分别为 320.90、53.50 和 47.26 MiB。此分类与内核的 Anonymous 统计口径不同。

各次回首页采样均为 376 个 DOM 元素、0 个挂载的编辑器。IndexedDB 草稿表累计调用 put 74 次，传入的 text 长度合计 132,660,464 个 UTF-16 码元。计数包括尝试写入的内容，不能推导实际写盘字节或仍持有的内存。本组文稿无图表和公式。现有数据尚无法区分解析树、编辑器和历史引用、虚拟滚动、持久化、Worker、监听器、定时器与分配器缓存各自占用。

仅余一个标签时，`remaining.png` [请求超时](../../artifacts/production/2026-12-23/round10/native-memory-run8/remaining.png.error.txt)，增加了约 180 秒等待。首页 300 秒采样和末次哈希均已写盘，随后在等待首页截图时手动中止。未取得 `home.png` 或脚本正常退出记录。24 次重开不能替代清单中的 30 分钟混合负载。

### 长测规则

- 12 个文件为 1、5、10、20 MiB 各三份。每次重开执行阅读、源码、选区、输入、撤销、重做和再次撤销后核对该文件的 SHA-256。全部 12 份文件的首尾哈希一致。
- 采样器保留 PSS、RSS、私有页、共享页、匿名页、映射对象、DOM、编辑器、标签和 IndexedDB 写入量。
- 没有通过减少历史、强制回收或重启来改善结果。

## 原生滚动与查找

### 滚动

对照为第九轮留存的 `before-bin`（SHA-256 `96b2683deb6c711887addb5d50814804bb7b160f4de436d44ec6c581966bc228`），当前为上文 Tauri release。两者均使用同机 Xvfb 和 `makeTenMbDocument()` 生成的 10,101,151 字节、10,000 节语料。滚动和查找各按对照、当前的顺序运行一组，尚缺反向交错批次。

| 二进制 | 普通滚动 FPS | 跨全文跳转 FPS | p95 代表值 | 结论 |
|---|---:|---:|---:|---|
| 改前 | 112.78 / 63.81 / 64.82 | 91.28 / 97.04 / 95.59 | 13–17 ms | 这组环境通过 55 FPS 门槛 |
| 改后 | 117.11 / 64.98 / 65.12 | 86.37 / 97.67 / 89.11 | 13–25 ms | 本组各轮均高于 55 FPS |

[对照](../../artifacts/production/2026-12-23/round10/native-scroll-before2/)与[当前](../../artifacts/production/2026-12-23/round10/native-scroll-after/)均含首尾截图、末节文本、日志和每轮 180 个 rAF 间隔。表中 FPS 衡量回调频率，物理显示器呈现率待测。

### 查找

[对照](../../artifacts/production/2026-12-23/round10/native-find-before/find.json)和[当前](../../artifacts/production/2026-12-23/round10/native-find-after/find.json)各 保存 11 个查询。五个无命中、五个四处命中和一个 50,000 处高频查询都记录了首帧、完整结果、标签和命中节点数。仅对高频查询执行 Shift+Enter，两组均显示末项 `aria-posinset=50000` 且可见为真。

| 查询类型 | 改前完整结果中位 | 改后完整结果中位 | 改前首帧中位 | 改后首帧中位 |
|---|---:|---:|---:|---:|
| 无命中 5 条 | 11 ms | 11 ms | 1 ms | 1 ms |
| 四处命中 5 条 | 38 ms | 22 ms | 3 ms | 2 ms |
| 50,000 处 | 23 ms | 24 ms | 3 ms | 3 ms |

11 对完整结果未见超过 15% 的回退。首帧中“不存在丙”从 0 到 1 ms，基数为零，无法判定相对变化。其余 10 对未超过 15% 容差。尚缺四处命中逐词末项可见性、重复配对及真实输入法验证。

## PDF 公式复制

- 使用真实 Typst 0.15.1 生成 `zh-CN` 和 `en-US` 的 control / tagged PDF。
- Poppler `pdfinfo` 报告 `Tagged: yes`。`pdffonts` 显示 Noto CJK、LibertinusSerif 和 NewCMMath 嵌入。
- 五个 `/Formula` 对象都带有预期 `/Alt`。control PDF 的五个 `/Alt` 为空。
- PyMuPDF 渲染的 control 与 tagged 页面像素 SHA-256 相同，说明 `/Alt` 没有制造可见重复文本。
- Poppler `pdftotext -raw` 和 `-layout` 仍不含源码 caret `^`。这是当前格式和阅读器提取路径的限制。
- Evince 42.3 的[窗口记录](../../artifacts/production/2026-12-23/round10/pdf-formulas/evince-windows.txt)仅显示 10×10 的启动窗口，未确认页面显示或剪贴板内容。Apple PDFKit 在 Ubuntu 上不可用。

完整结构和文本记录位于 [PDF 复核记录](../../artifacts/production/2026-12-23/round10/pdf-formulas/review.json)。本轮结论是 `/Alt` 语义已写入并保持视觉一致，普通复制行为仍需目标平台的真实 PDF 阅读器复核。

## 包体积

本轮使用 Tauri CLI 2.12.6 真实构建并跳过签名，仅用于本地测量。

| 格式 | 字节 | 约 MiB | 运行条件 |
|---|---:|---:|---|
| deb | 14,192,504 | 13.54 | 依赖 `libwebkit2gtk-4.1-0`、`libgtk-3-0` 和 ca-certificates |
| AppImage | 94,210,552 | 89.85 | 自包含 WebKitGTK、JavaScriptCore、ICU、GTK、GStreamer 和字体 |
| AppImage updater tar.gz | 93,533,702 | 89.20 | 与 AppImage 同一运行依赖 |

AppDir 排除符号链接后共 586 个普通文件，合计 281,810,580 字节。按 SHA-256 归组，同内容文件除第一份外共 29,265,479 字节，主要是 librsvg 和 libgio 的多个名称。压缩文件系统可复用相同数据，不能直接将这部分字节从安装包大小扣除。主要文件为 WebKitGTK 90,005,897 字节、JavaScriptCore 33,765,377 字节、ICU 数据 29,481,057 字节、Rust 二进制 15,229,473 字节、GTK 8,758,409 字节和中文字体约 5.83 MB。前端资源 13,827,727 字节，`pnpm perf:size` 的 shippable 统计为 13.19 MB。

这说明自包含 AppImage 仍远超 15 MB。deb 与 AppImage 是两种依赖策略，不能混成一个体积结论，也不能隐藏 WebKit 运行依赖来宣称达标。详见[体积分组和重复文件](../../artifacts/production/2026-12-23/round10/package-size/package-size.json)。[直接启动](../../artifacts/production/2026-12-23/round10/package-size/appimage-direct.txt)因 FUSE 挂载受限退出 127，单独运行 AppDir 在 12 秒超时，未确认窗口可用。

## 门禁结果

[逐条命令与退出码](../../artifacts/production/2026-12-23/round10/regression.tsv)保留了首次失败和复跑。

- `pnpm install --frozen-lockfile` 通过。
- `pnpm audit --prod --registry=https://registry.npmjs.org/ --audit-level=high` 报告无已知高危漏洞。
- `pnpm check`、`pnpm test`、`pnpm test:tools`、`pnpm test:perf`、`pnpm test:packaging`、`pnpm build:desktop`、许可证、NOTICE、隐私、版本、chunks、前端体积通过。
- `cargo test --workspace --locked`、`cargo clippy --workspace --all-targets --locked -- -D warnings`、`cargo fmt --all --check` 和 `cargo deny check` 通过。
- `pnpm test:ui:smoke` 通过。
- `pnpm test:ui:recovery` 第一次因 Playwright WebKit 缺少隔离依赖失败。补齐官方隔离库并用自定义 WebKit runner 重跑同一命令后，Chromium 与 WebKit 全部 recovery 场景通过。
- `pnpm perf:first-screen` 和 `pnpm perf:scroll` 通过。10 MB 语料首屏中位 181 ms，Chromium 滚动三轮均为 60 FPS。
- `git diff --check` 通过。

## 未解决与发布阻塞

- Linux 全进程 PSS 仍明显超过 114.44 MiB。当前阶段细分显示 WebProcess 私有匿名页是主要来源，完整 24 次重开已经完成。回首页立即、60 秒和 300 秒的全树 PSS 为 625.19、623.50 和 596.75 MiB，仍没有证据证明 114.44 MiB 目标已满足。
- AppImage 为 89.85 MiB，未达到 15 MB 目标。deb 的 13.54 MiB 依赖系统 WebKitGTK，不能代表自包含包。
- 公式 `/Alt` 结构已复核，普通文本提取仍没有源码 caret。PDFKit 和真实目标阅读器复制尚未完成。
- Windows WebView2、输入法、NVDA、400% 放大、打印、macOS VoiceOver、Linux Wayland / X11 / FUSE / Orca、安装升级回滚和远端 CI 仍缺实机或正式制品证据。
- 没有正式 Release、tag、签名候选包、`SHA256SUMS`、updater 签名或包管理器正式哈希。

## 结论

本轮完成了更细的原生进程和映射采样、真实 WebKit 滚动与查找单组对照、真实 Typst PDF 结构与文本复核和当前包体积拆分。主要内存来源已收窄到 WebProcess 的匿名分配，但单一产品根因和 114.44 MiB 上界仍未证明。项目继续保持 HOLD，修改只保留在本地。
