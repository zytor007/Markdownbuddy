# MarkdownBuddy 0.1.0 第十一轮整改与复验

2026-12-23，上海。版本仍为 0.1.0，正式发行继续暂缓。本轮完成了实际产品修改、原生同机对照、30 分钟混合操作、300 秒空闲、PDF 阅读器复核、包体积实验和完整本地门禁。

## 已确认根因

### 草稿路径

第十轮的 74 次 `IDBObjectStore.put` 传入文本累计 132,660,464 个 UTF-16 码元。细分采样和独立实验显示，WebProcess 与 NetworkProcess 的大匿名分配出现在 IndexedDB 写入期间。LD_PRELOAD 只做观测时抓到 25.85 MB 的分配栈，栈落在 `libsqlite3.so` 的 `sqlite3VdbeMemGrow`、`sqlite3VdbeMemSetStr`、`sqlite3_step`，调用链进入 WebKitGTK 的数据库代码。独立的全文写入实验记录到 36 次超过 10 MiB 的 SQLite 分配，末次采样时 NetworkProcess 的 glibc 堆中有 52,920,656 字节空闲。仅做结构化克隆时该进程 60 秒匿名页为 9.26 MiB，写入并删除大正文后为 60.40 MiB。[分配栈与堆数据](../../artifacts/production/2026-12-23/round11/native-memory/allocator.json)支持分配器保留空闲页的解释，不能据此认定旧正文仍被引用。

这不是全部内存来源。空白 WebKitGTK 首次对照 60 秒约 111.24 MiB，欢迎页约 137.25 MiB，纯阅读与源码态也会随容器环境波动。WebProcess 的匿名页仍需继续归因。

### 页面与编辑器生命周期

加载 12 标签时有 193 个 DOM 元素，长测回首页后为 376 个，挂载编辑器为 0。独立弱引用探针重开 12 次，60 秒后解析数组与会话各有 2/24 个采样引用可访问，CodeMirror 视图、状态、Text 与滚动容器均为 0。初始历史对象的 12 个弱引用都可访问，可能指向共享对象。未强制回收，不能用弱引用推断实际保留字节或认定泄漏。该语料未使用图表和公式，未观测到新增 Worker 或残留的 setInterval。

## 实际产品修改

| 文件 | 修改 |
| --- | --- |
| `apps/desktop/src/app/drafts.ts` | 首次大文稿修改立即写受限增量 tail。全文 checkpoint 使用统一 500 ms 窗口，保留 24 ms 的单次大段交接。撤销回干净正文可在 checkpoint 前清除全文快照。 |
| `apps/desktop/src/app/drafts.test.ts` | 增加快速撤销取消全文克隆、连续增量恢复和磁盘变化后的完整重放测试。 |
| `apps/desktop/src/app/findIndex.ts` | 混合汉字与 Latin 查询也走长度保持的折叠搜索，遇到长度变化仍回退到逐码点路径。 |
| `apps/desktop/src/app/findIndex.test.ts` | 增加混合脚本、代理对、大小写和偏移回归。 |
| `apps/desktop/tests/linux-native-memory.py` | 改为共享 WebKit 驱动，阶段原子落盘，强制完整进程树，记录匿名大映射、写入分类、事务提交、异常退出和持久运行状态。 |
| `apps/desktop/tests/linux_webkit.py` | 新增私有 Xvfb、超时、截图、进程树和真实打包页面探针。 |
| `apps/desktop/tests/linux-native-find.py` | 将原生查找探针整理到仓库测试目录，记录每个查询的首帧、完整结果、总数、末项位置和可见性。 |
| `apps/desktop/tests/linux-reading.py` | 保存每轮 180 帧、首尾截图、FPS、p95 和最慢帧。 |

没有清空撤销历史、强制 GC、重启进程、关闭恢复、删除断言或扣除宿主进程。

## 改前与改后同机长测

改前二进制来自 5a71b3b，SHA-256 为 `c27a4e7c19477b099db32a47a9bf812e39f60d1806985a80058f6ab5342324f7`。checkpoint 改后二进制 SHA-256 为 `7869c91a379ac6cc76f1f72d53a665250a56f5767b6097d97e5bdca7fc899492`。两组都使用 1、5、10、20 MiB 各三份文稿，12 标签，216 次重开，混合操作超过 30 分钟，首页立即、60 秒和 300 秒继续采样。

| 阶段 | 改前全树 PSS | 改后全树 PSS | 改前 WebProcess | 改后 WebProcess | 改前 NetworkProcess | 改后 NetworkProcess |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 12 标签加载结束 | 393.80 MiB | 329.94 MiB | 293.53 MiB | 252.70 MiB | 17.36 MiB | 12.50 MiB |
| 第 24 次重开后采样 | 534.90 MiB | 445.42 MiB | 406.77 MiB | 373.54 MiB | 63.92 MiB | 11.93 MiB |
| 216 次重开立即回首页 | 691.37 MiB | 693.94 MiB | 552.08 MiB | 565.27 MiB | 65.50 MiB | 17.93 MiB |
| 首页 60 秒 | 499.13 MiB | 511.86 MiB | 359.98 MiB | 383.66 MiB | 65.48 MiB | 17.80 MiB |
| 首页 300 秒 | 497.09 MiB | 513.29 MiB | 358.00 MiB | 385.01 MiB | 65.47 MiB | 17.88 MiB |

改前 216 次重开产生 237 次全文快照、432 条 tail，累计全文写入 1,263,765,336 个 UTF-16 码元。checkpoint 改后产生 0 次全文快照、432 条 tail，累计全文写入 0 个 UTF-16 码元。改后没有解除 114.44 MiB PSS 预算，NetworkProcess 增长明显收窄，但 WebProcess 和宿主仍然是主要来源。

两次混合操作分别持续 1,816.206 和 1,809.851 秒。每组 65 个阶段均采全宿主及子进程，保留逐进程计数和大匿名映射。文件映射分组仅附启动、加载、重开第 24 与 216 次、峰值及空闲等关键阶段。[12 份原稿的哈希](../../artifacts/production/2026-12-23/round11/native-memory/originals.json)首尾一致。两组时间重叠，300 秒宿主 PSS 分别为 73.63 和 110.40 MiB，WebProcess 匿名页为 323.66 和 322.20 MiB，NetworkProcess 匿名页为 60.77 和 9.42 MiB。此次减少了全文写入，全树 PSS 仍高出改前 16.20 MiB。

[改前采样](../../artifacts/production/2026-12-23/round11/native-memory/before-native-memory.json) · [改后采样](../../artifacts/production/2026-12-23/round11/native-memory/after-native-memory.json) · [分组末点](../../artifacts/production/2026-12-23/round11/native-memory/groups.json)

## 分组对照

- 空白系统 WebKitGTK 60 秒约 98.57 MiB，进程树采样完整。
- 改后欢迎页 60 秒约 137.25 MiB。
- 改后纯阅读回首页 60 秒约 225.74 MiB（首次驱动端口绑定失败，换端口后通过）。
- 改后源码态回首页 60 秒约 353.68 MiB。
- 改后撤销重做回首页 60 秒约 351.18 MiB，24 条 tail 全部提交，全文快照为 0。
- 改后草稿持久化组仍出现全文 checkpoint，首页立即约 840.24 MiB。这组故意等待 checkpoint，证明全文快照路径仍然能触发，不能把 tail 优化写成“所有 IndexedDB 写入都消失”。

## 原生滚动与查找

### 12 月 23 日试跑

原生查找探针在真实生产页面上覆盖无命中、四处命中、50,000 处命中、ASCII、中文和混合脚本。每个有命中查询都核对了末项位置、结果总数、列表可见性和正文命中块可见性。50,000 命中到达末项 `50000`，正文高亮可见。原生滚动试跑保留了 3 轮普通滚动和 3 轮跨全文跳转，每轮 180 个帧间隔、首尾截图、p95 和最慢帧。[试跑](../../artifacts/production/2026-12-23/round11/scroll/scroll.json)有 3/6 轮低于 55 FPS，最低为 23.51 FPS。查找探针首次驱动端口绑定失败，换端口后通过。

### 12 月 31 日补验

在同机 Ubuntu 22.04.5、WebKitGTK 2.50.4 上使用 12 月 23 日留存且核对过 SHA-256 的两份 release，A 为 5a71b3b，B 为本轮改后。按 AB、BA、AB、BA 串行执行，每份二进制各跑三轮普通滚动和三轮跨全文跳转，再对 15 个查询计时。语料为同一份 10,101,151 字节、10,000 节文稿。

- A 的 24 轮为 73.74–109.42 FPS，B 的 24 轮为 73.74–110.02 FPS。24 对 FPS 和 p95 均在 15% 容差内，最慢帧有 4 对超出。数字衡量 Xvfb 下 180 个 rAF 间隔的回调频率。此前的慢轮仍保留，物理显示器尚待验收。
- 120 次查询的命中数、无结果状态及所有非空结果末项的位置、列表和正文可见性均通过。首帧 45 对在容差内、14 对超出、1 对因基数为零不可比。完整结果 55 对在容差内、5 对超出。按 A 为基线逐对判断，查找性能门禁未通过。
- 「列表项 a-10000」完整结果中位数从 554 降到 28.5 ms，「不存在ABC」从 534.5 降到 25.5 ms，「第」的 50,000 项结果两边均为 24 ms。中位数仅描述这些查询。

[逐对数据](../../artifacts/production/2026-12-31/round11/comparisons.json)与[日志及截图索引](../../artifacts/production/2026-12-31/round11/README.md)包含全部轮次。

## PDF 公式复制

- Typst 0.15.1 的五个 Formula 结构仍带原始 TeX `/Alt`，control 与 tagged 页面像素一致。
- Poppler `pdftotext` 仍丢失可见数学源码中的 caret。
- Evince 42.3 在私有 Xvfb 中真正打开页面，Ctrl+A、Ctrl+C 的剪贴板结果已保存。普通 tagged PDF 剪贴板仍没有源码 caret。
- 仅在结构元素加入 `/ActualText` 时 Poppler 仍丢失 caret，PyMuPDF 重复提取源码。两种内容流 Span 方案可让 Poppler 提取原始 TeX，但 Evince 选区复制漏掉公式，搜索也有定位错误。未采用这些实验方案。详见[提取对照](../../artifacts/production/2026-12-23/round11/pdf/review.json)。
- Apple PDFKit 在 Ubuntu 不可用，不能宣称已完成 macOS PDFKit 验收。

## 包体积

真实重新构建得到 deb 14,192,590 字节，约 13.54 MiB。deb 依赖 `ca-certificates`、`libwebkit2gtk-4.1-0` 和 `libgtk-3-0`。

真实 AppImage 为 94,210,552 字节，约 89.85 MiB。解包后 AppDir 的 SquashFS 使用 zstd、128 KiB 块和重复数据去除。实验性重新压缩结果如下。

| 方案 | 文件大小 | 结果 |
| --- | ---: | --- |
| 原始 Tauri AppImage | 94,210,552 | 可构建，89.85 MiB |
| zstd 15，128 KiB | 95,439,352 | 可解包，未优于原始制品 |
| zstd 15，关闭去重 | 104,495,608 | 证明重复数据去除有实际收益 |
| zstd 22，128 KiB | 94,579,192 | 压缩时间和内存成本更高，收益很小 |
| zstd 22，1 MiB | 88,168,952 | 可解包并启动，仍远超 15 MB |
| xz，1 MiB | 79,837,688 | 现有 AppImage 运行时拒绝 xz，三次启动均退出 127 |

标准 AppImage 直接 FUSE 挂载因容器权限失败。使用解包 AppDir 运行时首次出现彩色页面约 994 ms，标准 AppImage 使用 `--appimage-extract-and-run` 约 1,945 ms，deb 约 1,556 ms。上述启动值只代表当前 Xvfb 容器。

同为 zstd 15、128 KiB 块时，开启去重实际减少 9,056,256 字节。四线程重压缩耗时分别为 5.75 秒（zstd 15）、37.58 秒（zstd 22）和 16.72 秒（zstd 22、1 MiB 块）。[三轮启动](../../artifacts/production/2026-12-23/round11/package/startup-comparison.jsonl)中，标准 AppImage 与 1 MiB 块实验包的解包启动中位数为 1,493 和 1,805 ms。未改生产打包配置。

## 门禁

[逐命令退出码与耗时](../../artifacts/production/2026-12-23/round11/regression.tsv)保留了 WebKit 首次失败。独立的[原生恢复测试](../../artifacts/production/2026-12-23/round11/recovery/native-recovery.json)在三条增量提交、尚无全文快照时重载，恢复前后原文哈希一致，显式保存后逐字节验证 475,020 字节，保留 UTF-8 BOM 与 CRLF。首笔全文归并由 24 ms 延至 500 ms，在归并前若磁盘基底已变，恢复仍须拒绝按不匹配的哈希重放。

| 门禁 | 首次结果 | 复验 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 通过 | 通过 |
| `pnpm audit --prod --registry=https://registry.npmjs.org/ --audit-level=high` | 通过 | 无已知高危漏洞 |
| `pnpm check`、`pnpm test`、`pnpm test:tools`、`pnpm test:perf`、`pnpm test:packaging` | 通过 | 通过 |
| `pnpm build:desktop`、许可证、NOTICE、隐私、版本、chunks、体积 | 通过 | 通过 |
| `cargo test --workspace --locked` | 通过 | 工作区 380 项 Rust 测试通过 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通过 | 通过 |
| `cargo fmt --all --check`、`cargo deny check` | 通过 | 通过 |
| `pnpm test:ui:smoke` | 通过 | 通过 |
| `pnpm test:ui:recovery` | 首次缺库失败 | 用第十轮隔离库复验通过 |
| `pnpm perf:first-screen`、`pnpm perf:scroll` | 通过 | 通过 |
| `git diff --check` | 通过 | 通过 |

## 尚未解决与结论

- Linux 全进程 PSS 仍明显超过 114.44 MiB。改后 300 秒末点为 513.29 MiB。
- 改前与 checkpoint 长测在同一台主机上并行运行，进程树和文件缓存可能改变 PSS 的共享页分摊。两组仍使用独立 Xvfb、XDG 目录和进程树，表中的差异适合定位方向，不能当成消除环境噪声后的精确收益百分比。
- WebProcess 解析和匿名映射、宿主进程、WebKit 分配器保留页仍未收敛到单一根因。SQLite / IndexedDB 大文本路径已被确认并优化，但不是全部问题。
- 纯阅读、源码态、撤销重做、真实草稿持久化和虚拟滚动仍缺少统一稳定的 PSS 上界。
- 原生滚动存在低于 55 FPS 的慢轮。四批交错复测已完成，查找仍有超出 15% 容差的样本。
- PDFKit、Windows、macOS VoiceOver、Wayland、真实 X11、FUSE、Orca、NVDA、输入法、安装升级回滚、正式签名、公证、远端 CI 和正式 Release 仍未闭合。

结论是 HOLD。第十一轮完成了实际代码优化和同机证据收窄，但不满足正式发行条件。
