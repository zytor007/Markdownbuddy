# MarkdownBuddy 0.1.0 生产收口状态

## 2026-12-31 第十一轮补验

**0.1.0 继续暂缓正式发行。** [四批串行交错复验](../../artifacts/production/2026-12-31/round11/README.md)的 48 轮滚动均达到 55 FPS，此前 3 轮慢样本仍保留。60 对查找中首帧 14 对、完整结果 5 对超过 15% 容差，另有 1 对首帧基数为零。Linux 内存、包体积、公式复制、实机和签发条件仍待解决。见[完整报告](ROUND11_REMEDIATION.md)。

## 2026-12-23 第十一轮

**0.1.0 继续暂缓正式发行。** 本轮在 Ubuntu 22.04.5 x86_64、系统 WebKitGTK 2.50.4 和真实 Tauri release 上完成了原生空白、欢迎页、纯阅读、源码编辑、撤销重做、草稿持久化和反复重开分组。改前二进制与 checkpoint 改后二进制都完成了 216 次重开、超过 30 分钟混合操作，以及首页 60 秒和 300 秒空闲采样。

本轮确认 IndexedDB 大文本写入进入 WebKit 的 SQLite 分配路径。LD_PRELOAD 只做观测时捕获到 `sqlite3VdbeMemGrow`、`sqlite3VdbeMemSetStr` 和 `sqlite3_step` 的 25.85 MB 分配栈。产品现在对大文稿修改立即写受限 tail，全文 checkpoint 采用 500 ms 窗口。改后 216 次重开产生 432 条 tail、0 次全文快照。改前产生 432 条 tail、237 次全文快照，累计全文写入 1,263,765,336 个 UTF-16 码元。

改后首页 300 秒全树 PSS 为 513.29 MiB，WebProcess 385.01 MiB，NetworkProcess 17.88 MiB，仍高于 114.44 MiB 预算。改前同点为 497.09 MiB、358.00 MiB 和 65.47 MiB。两组时间重叠，共享页分摊会变化。NetworkProcess 匿名页由 60.77 降至 9.42 MiB，全树 PSS 没有下降。空白 WebKitGTK 60 秒约 98.57 MiB，欢迎页约 137.25 MiB，说明基础运行库和 WebKit 本身也占用重要部分。

原生查找已整理到 `apps/desktop/tests/linux-native-find.py`，50,000 命中查询到达末项并确认正文可见。原生滚动探针保存三轮普通滚动和三轮跨全文跳转的 180 帧、截图、p95 与最慢帧，当前容器仍有低于 55 FPS 的慢轮。真实 Evince 已执行公式页打开、选区、剪贴板和搜索。Tagged Formula `/Alt` 继续存在，普通复制仍缺源码 caret。PDFKit 在 Ubuntu 不可用。

deb 为 14,192,590 字节，约 13.54 MiB，依赖系统 WebKitGTK 和 GTK。AppImage 为 94,210,552 字节，约 89.85 MiB。1 MiB 块的 zstd 22 实验包为 88,168,952 字节并可启动，仍远超 15 MB。xz 实验包虽为 79,837,688 字节，但现有 AppImage 运行时拒绝 xz。

[第十一轮整改与复验](ROUND11_REMEDIATION.md) · [执行计划](ROUND11_PLAN.md) · [第十轮记录](ROUND10_REMEDIATION.md)

### 第十一轮结论与阻塞

- IndexedDB / SQLite 大文本结构化克隆是已确认的产品根因之一，tail 日志优化已落地并通过恢复、撤销重做和哈希保护。
- Linux 全进程 PSS、原生滚动慢轮、PDF 跨阅读器复制、真实三平台验收、签名、公证、远端 CI 和发布审批仍未闭合。
- 12 月 23 日完成本地整改，12 月 31 日补验后仍暂缓发行。

## 2026-12-23 第十轮

**0.1.0 继续暂缓正式发行。** 本轮在 Ubuntu 22.04.5 x86_64、系统 WebKitGTK 2.50.4 和真实 Tauri release 上增加了原生进程映射采样，并完成原生滚动、查找、Typst PDF、deb、AppImage 和完整本地门禁复验。完整 24 次重开样本显示 WebProcess 私有匿名页是最大来源，NetworkProcess 也会随重开增长。欢迎页独立基线约 198–207 MiB PSS，12 标签开始阶段约 232.78 MiB，完成重开后立即、60 秒和 300 秒回首页分别约 625.19、623.50 和 596.75 MiB。末点宿主约 119.79 MiB、NetworkProcess 约 69.16 MiB、WebProcess 约 407.80 MiB，其中 WebProcess Anonymous 约 350 MiB。预算约 114.44 MiB，仍未满足。

本机 WebKitWebDriver 单组对照中，当前程序普通滚动为 117.11、64.98、65.12 次/秒，跨全文跳转为 86.37、97.67、89.11 次/秒。11 对查找中有一对首帧基数为零，只有 50,000 命中的查询复核了末项可见性。反向交错测量、逐查询末项和 30 分钟负载仍待完成。内存测试在 300 秒采样及哈希落盘后等待截图时中止。

真实 Typst 0.15.1 PDF 的五个 Formula 对象均带原始 TeX `/Alt`，对照与实验页面像素一致。Poppler 文本提取仍丢失源码 caret。Evince 仅取得启动窗口记录，尚未核实页面和剪贴板。Ubuntu 无法运行 Apple PDFKit。

当前未签名 deb 为 14,192,504 字节，约 13.54 MiB，依赖 `libwebkit2gtk-4.1-0` 和 `libgtk-3-0`。自包含 AppImage 为 94,210,552 字节，约 89.85 MiB，主要包含约 90 MB WebKitGTK、33.8 MB JavaScriptCore 和 29.5 MB ICU 数据，仍未达到 15 MB 目标。

完整本地回归在补齐官方隔离 WebKit 库后通过。第一次 WebKit recovery 缺库失败和隔离重跑日志均保留。真实 Windows、macOS、Wayland、X11、FUSE、Orca、VoiceOver、NVDA、输入法、正式候选、签名、远端 CI 和发布审批仍未闭合。

[第十轮整改与复验](ROUND10_REMEDIATION.md) · [执行计划](ROUND10_PLAN.md) · [第九轮记录](ROUND9_REMEDIATION.md)

### 第十轮新增结论与阻塞

- 完整长测末点的 WebKitNetworkProcess 约 69.16 MiB，宿主约 119.79 MiB，WebKitWebProcess 约 407.80 MiB。WebProcess 私有匿名页是最大来源，NetworkProcess 也出现重开后的匿名页增长，单一产品根因仍需继续隔离。
- 本组滚动回调均达 55 次/秒。查找逐项 15% 容差和真实显示器呈现率仍待核验。
- `/Alt` 结构存在且视觉保持一致，普通文本提取仍可能丢失源码 caret。
- AppImage 仍约 90 MB。deb 依赖系统 WebKitGTK，不能代表自包含包。
- 本地门禁通过不能替代真实平台、正式制品、同提交远端 CI、签名、公证和 Release。

## 2026-12-23 第九轮

**0.1.0 继续暂缓正式发行。** 本轮补齐 Ubuntu 22.04 WebKit 依赖的隔离启动方案，修正 WebKit UA 导致的 Linux 平台误判，修复 IndexedDB 草稿恢复配额错误没有进入界面的路径，优化混合脚本查找和大文档快照所有权。真实 Typst 0.15.1 PDF 现在可写入公式源码 `/Alt`，普通 PDF 文本提取仍可能丢失源码 caret。

Chromium 与 WebKit smoke、recovery、更新和中英文回归通过。原生 Linux WebKitGTK 长测仍明显超过 114.44 MiB 预算。当前 Ubuntu x86_64 原生样本改前首页 60 秒 PSS 522.61 MiB，改后 60 秒 576.93 MiB，300 秒 582.63 MiB。该样本与历史 ARM64 结果不可直接合并，仍不能解除内存阻塞。前端资源 13.19 MB。依赖系统 WebKitGTK 的 deb 为 13.54 MiB，自包含 AppImage 为 89.85 MiB，后者仍超 15 MB 目标。

[第九轮整改与复验](ROUND9_REMEDIATION.md) · [执行计划](ROUND9_PLAN.md) · [第八轮记录](ROUND8_REMEDIATION.md)

### 第九轮新增阻塞项和结论

- Linux 全进程 PSS 仍超预算。当前原生样本没有证明内存目标已满足，Chromium 只能作为模拟证据。
- AppImage 仍约 90 MB。deb 依赖系统 WebKitGTK，不能代表自包含包。
- 公式 PDF 的 `/Alt` 语义已加入，但不同阅读器的复制行为仍需真实设备复核。
- WebKit、恢复、安装回滚、辅助技术、远端 CI、正式签名和平台实机验收仍未闭合。

## 2026-12-23 第八轮

**0.1.0 暂缓正式发行。** 后台检查及中英文应用内横幅已实现。默认启动 30 秒后检查，每 24 小时最多一次。可关闭，可手动检查。用户分别确认下载、安装和重启。Windows 安装时退出并由用户重新打开。中英文各 452 键。本次依赖和文档复核以 `6f9d98f5dff29900613734c972a03c21d71a9f21` 为基线。历史报告引用的后续 tree hash 在当前 clone 中无法解析，不能作为当前产品证据。浏览器模拟和 macOS QA 使用模拟 IPC 或回环服务，不能替代真实平台验收。

第七轮 Linux 300 秒全树 PSS 651.29 MiB，滚动 6/36 低于 55 fps，查找首帧 32/88、完整结果 15/88 超过 15% 容差。本轮未重测，继续阻塞。WebKit 间歇性错误、Windows、系统辅助技术、真实输入法和完整升级回滚仍待验证。据交接记录，[CI 51265323636](https://github.com/zytor007/Markdownbuddy/actions/runs/51265323636) 的 8 个任务均因计费锁定未真正执行，本地产品树无远端结果。未正式签名、公证或发布。

### 当前发布阻塞项

- 没有正式 Release、tag、签名候选包、`SHA256SUMS` 或 updater 签名文件。
- Scoop 和 winget 哈希仍是零值占位符。
- Linux 全进程 PSS 约 651.29 MiB，目标约 114.44 MiB。Linux 滚动测试 36 次中有 6 次低于 55 fps。查找性能仍有超过 15% 回归的样本。
- 自包含 Linux AppImage 约 90 MB，目标为 15 MB。
- Windows WebView2、输入法、NVDA、400% 放大、打印、安装升级和回滚仍缺实机证据。macOS VoiceOver 与 Linux x86_64、Wayland、X11、FUSE 也仍需验收。
- 公式复制仍可能丢失源码 caret。WebKit 草稿恢复和存储配额场景仍有间歇性错误。

[复验记录](ROUND8_REMEDIATION.md) · [计划](ROUND8_PLAN.md) · [矩阵](ROUND8_UPDATE_MATRIX.md) · [中文交接](ROUND8_HANDOFF.zh-CN.md) · [English](ROUND8_HANDOFF.en-US.md)

## 2026-12-19 第七轮

**0.1.0 继续暂缓正式发行。** 最终 folio 的 Linux 长测为 270 次、1804.90 秒，首页即时 904.16 MiB，60 秒 651.34 MiB，300 秒 651.29 MiB。预算 114.44 MiB。最终滚动 6/36 轮低于 55 fps。查找 88 对中首帧 32 对、完整结果 15 对回退超过 15%。多语言首跑 46/48，WebKit 重试仍有失败。Windows、系统辅助技术和远端 CI 尚未完成。

[整改与证据](ROUND7_REMEDIATION.md) · [执行计划](ROUND7_PLAN.md) · [发行清单](RELEASE_CHECKLIST.md) · [回滚手册](ROLLBACK_RUNBOOK.md)

最终产品树 402454627e8a48b60fdcd296e9705076677114b2。已验证中英文菜单切换、三页系统 PDF、Typst 中文段落顺序与甘特双行标签。公式源码复制、WebKit 配额与恢复场景仍有风险。Windows WebView2、NTFS、微软拼音、NVDA、400% 系统放大和安装卸载没有本轮实机证据。macOS 26.5.1 arm64 上验证了独立 QA 应用菜单、退出保护和真实系统打印。VoiceOver、系统放大、真实输入法、完整升级与回滚仍待验。Linux 是 aarch64 容器中的 WebKitGTK 2.54.0、Xvfb 虚拟 X11 和软件渲染。x86_64、真实 Wayland 和 X11 桌面、FUSE、Orca 逐控件播报及实际安装链待验。远端 CI 与计费状态未变更、未复核，未正式签名、公证、上传、发布、提交、推送或打标签。

## 前六轮记录

<!-- R7:history -->
> 2026-12-18 第六轮仍暂缓正式发行。[整改与复验](ROUND6_REMEDIATION.md) · [执行计划](ROUND6_PLAN.md)。0.1.0 产品快照 `90586a4c22ef42067333d0fa4f464ee23c2bcc6d`。受限卷写入前拒绝、分片恢复、macOS 双窗另存和系统 PDF 汉字复制已有实测。Linux 全进程内存仍超出 120 MB，五万命中完整结果存在超容差样本。旧引擎只能看到已归并基底。Windows 和辅助技术实机验收、远端 CI 与正式签发条件仍未闭合。以下保留历次现场。

> 2026-12-17 第五轮交付仍暂缓正式发行。[整改与复验](ROUND5_REMEDIATION.md) · [执行计划](ROUND5_PLAN.md)。隔离索引产品树 `929ac0474fb8a97c4acc00d1643c4b807d5e54c8`，正式版本仍为 0.1.0。Chromium 指定 150 次页面崩溃与 Linux 20 次整进程强退的恢复保存均核对全文。临时保护有大小与时序限制。120 MB、55 次/秒、15% 回归容差全部保留。Linux 内存、文件竞态、系统读屏、安装链和签发验收分别判定，当前构建不可上传或作为已签发版本分发。

> 2026-12-17 第四轮仍暂缓发布。[本轮验收](ROUND4_REMEDIATION.md) 记录了合并写入期间强退丢末笔、Linux 长测回首页五分钟后 PSS 仍为 2,834.38 MiB 和撤销后内存波动。两种本地编辑器路径、原生打印到 PDF 和 Windows 壳交叉检查已有进展。正式候选、目标硬件和系统读屏仍需复验。

> 2026-12-16 第三轮本地候选仍暂缓发布。[验收记录](ROUND3_REMEDIATION.md) 区分 WebView 模拟、系统接口与实机。内存、系统打印、读屏、Windows 和签发链路仍需复验。

更新于 2026-12-16（上海时区）

## 12 月 16 日第二轮收口

[第二轮完整报告](ROUND2_REMEDIATION.md)记录试写崩溃恢复、同路径重开时的保存隔离、另存建议名、Typst 与 PDF 静态图表及长代码修复。最终本地前端 3,569 项、Rust 361 项、浏览器专项 18 + 17 项通过。Linux 五轮空闲 PSS 中位数 300.39 MiB，跨段回调 41.13、46.96、45.17 次/秒，均未满足原门槛。Windows 实机、真实读屏与放大、同提交远端 CI、签名及跨版本回滚待验。0.1.0 保持内部候选，暂缓正式发布。

## 12 月 15 日本地整改

[逐项验收及复现范围](REMEDIATION.md)记录本轮工作区的生产构建、双引擎、macOS 与 Debian 验证。两项数据丢失路径已有回归保护。10 MB 无匹配输入在 Chromium 和 WebKit 中均低于 100 ms。Linux 的跨段连续跳转和空闲内存仍未达标。Windows、实际 400% 放大、完整读屏、签名公证及跨版本更新仍待验证，维持未发布状态。

## 12 月 13 日本地复核

从 `516d032` 推进至 `f0a38c9`，已修复 macOS 菜单退出绕过草稿保护、Linux 文件只读触发持续刷新、特殊目录图片丢失、编辑焦点、文末定位、表格点击异常和图表画布过矮等问题。[本地验收索引](../../artifacts/production/2026-12-13/README.md)收录了原始文稿、成品、失败记录和复测结果。

17 项串行检查通过。Node 10 MB 滚动门禁为基线的 1.11 倍，仍有单进程波动。Chromium 与 Linux WebKitGTK 的普通滚动均约每秒 60 次回调。Linux 连续跨段跳转仍有两轮低于 55。Linux 空闲总 PSS 为 275.9–279.1 MiB，空白 WebKitGTK 对照也超过 120 MB。自包含 AppImage 历史制品约 90 MB。两项目标保持开放。

macOS arm64 试用包已解压验签并核对资源。正式候选仍需同提交 CI、生产签名、Windows WebView2、干净平台安装与升级回滚，以及系统辅助功能复核。未推送或发布。详见[首发清单](RELEASE_CHECKLIST.md)。

## 12 月 12 日本地复核

当前工作区增加了新建文稿、批量打开、冲突比较、逐份保存和退出时保留草稿的流程。长文阅读可筛选标题，用键盘跳转到正文。导出会保留当前未保存的修改。详见[使用指南](../../docs/site/zh/index.html)和[本地验收记录](../../artifacts/production/2026-12-12/README.md)。

本轮区分了首段显示和完整正文、大纲可操作两个时间点。浏览器测试使用模拟 Tauri 接口，文件层和 IPC 另有 Rust 测试。历史性能基线仍需在空闲环境复核。正式签名候选、同提交 CI、Windows 原生测试、干净设备安装与升级仍在[首发清单](RELEASE_CHECKLIST.md)中。

## 11 月 22 日复核

本地提交 `8840923` 修复了编辑预览切档崩溃和同长度外部修改后部件内容过时的问题。Debian 安装包验收通过。Playwright 首屏测量已接入 CI 并在 Mac 和 Ubuntu 本地执行，Ubuntu 的 1 MB 结果仍有超限轮次。3,486 项前端测试、346 项 Rust 测试通过。正式候选仍等待远端运行。[源码、首屏测量和原生编辑验收](../../artifacts/production/2026-11-22/browser-and-editor/README.md)

Linux x86_64 本地 AppImage 已通过普通用户桌面启动、签名版本不匹配拒绝、0.1.0 → 0.1.1 更新、重启和固定版本回滚。macOS Intel 包在 M4 上通过 Rosetta 验收。Windows GNU 交叉构建的 ZIP 和 NSIS 已解包，原生 Windows 设备仍待验收。实物暴露的便携包字体、Linux 桌面图标及候选收集额外签名问题已修复。通用 AppImage 为 90.0 MB，依赖系统 WebKitGTK 的实验包为 12.2 MB。[制品、截图及体积测量](../../artifacts/production/2026-11-22/platform-packages/README.md)

`06f1c9f` 修复安装替换失败时丢失旧包、自定义路径卸载和 macOS 更新归档签名缺少版本的问题。Apple M4 在设置页完成独立 QA 身份的 0.1.0 → 0.1.1 更新和手动回滚。生产签名候选与干净平台验收仍待完成。[回读记录与制品](../../artifacts/production/2026-11-22/installation-lifecycle/README.md)

本地源码版本 `535c538` 已通过草稿恢复门禁。Debian 13 arm64 安装包在强制终止后恢复未保存文本，显式保存前原文的 SHA-256 保持一致。另一组实测通过真实 IBus 拼音选词、阅读与源码模式切换、撤销、重做及保存。[草稿回读](../../artifacts/production/2026-11-22/readbacks.tsv) · [输入法事件](../../artifacts/production/2026-11-22/editor/pinyin.json)

Linux 系统打印、图表原生保存、Typst 下载取消和失败回滚均有桌面证据。Debian 全新安装后可以在线取得引擎，卸载后原文与会话均保留。macOS arm64 本地产物已解包验签，已将包内的 NOTICE 和三份许可证与源码逐字节比对。[验收索引](../../artifacts/production/2026-11-22/README.md)

`ef458b9` 的本地 release 优化包已完成核验。Linux arm64 deb 在全新 Debian 上通过首次导出、草稿恢复和卸载后两份文档及各自会话的哈希校验。macOS arm64 压缩包解包通过 ad-hoc 验签及许可文件比对。[Linux 安装记录](../../artifacts/production/2026-11-22/install/linux-release-local.txt) · [macOS 验签记录](../../artifacts/production/2026-11-22/install/macos-release-local.txt)

`61f8e39` 的两份本地优化包已复验。Linux 新安装通过首次导出、崩溃恢复和卸载后哈希校验。10 MB 普通滚动与跨全文跳转各三轮均达到 55 FPS。开窗到可读的四次观测为 1.35–2.56 秒。完整本地性能基准已通过。[制品](../../artifacts/production/2026-11-22/install/61f8e39-packages.json) · [性能记录](../../artifacts/production/2026-11-22/performance/README.md)

`f5b16c7` 已修复长文表格源码选区。Linux 点击最近文件至 10 MB 正文可见为 793–818 ms。全新配置下，直接开进程到正文参考像素出现为 2.079–3.908 秒，1.5 秒目标仍未达成。macOS 原生拼音通过预编辑、选词、切档、撤销重做与保存前后字节校验。[可复测的打开记录](../../artifacts/production/2026-11-22/startup/README.md) · [macOS 拼音与哈希](../../artifacts/production/2026-11-22/editor/macos-pinyin.json)

`c1d0633` 修复了编辑区缺少无障碍名称的问题。Debian Orca 在进入编辑、关闭查找、打开两份文档和切回标签时均读出了当前文件名。macOS 的原生 AX 名称与焦点读回通过，VoiceOver 后续复测已取得字幕和语音。[录音、截图与制品](../../artifacts/production/2026-11-22/accessibility/README.md)

正式发布仍等待 GitHub Actions 解锁、仓库写权限、同一提交的签名候选和干净设备验收。Windows WebView2 系统打印、两版签名更新与回滚仍待执行。[首发清单](RELEASE_CHECKLIST.md) · [当前远端运行](https://github.com/zytor007/Markdownbuddy/actions/runs/51265323636)

## 10 月 16 日历史基线

这张表只记录本 checkout 能被证实的事实。`已实现` 不等于 `已真实设备验证`，本机构建也不等于正式 CI 制品。

| 领域 | 已实现 | 已自动化验证 | 已真实设备验证 | 已有正式制品证据 | 外部阻塞 | 尚未开始 | 当前结论 |
|---|---|---|---|---|---|---|---|
| 原始 Markdown 字节安全、编码探测、保存闸门 | 是 | 是（Rust / store / 字节级用例） | 否 | 否 | 是：需三平台真实保存走查 | 否 | 生产代码就绪，真机证据缺失 |
| 异步导航、标签切换、迟到读盘回包 | 是（单调导航序号与路径守卫） | 是（desktop 1110/1110，含切换、关闭、编辑和外部变更错误交错） | 否 | 否 | 是：需真实 WebView 连续操作走查 | 否 | 旧请求、旧错误和旧缓存不会覆盖新标签，真机连续性仍待验收 |
| 编辑器跨阅读/编辑连续性 | 是（EditorPane 常驻；阅读态隐藏；源码档后台停用预览） | 是（modes / styles 门禁，desktop 1110/1110） | 否 | 否 | 是：需真实 WebView 验证撤销、滚动、焦点、输入法 | 否 | 代码与结构门禁完成，真实编辑手感仍待验收 |
| 桌面导出闭环（HTML / Typst / PDF） | 是（工具栏入口、原生保存框、阶段进度、取消、资源边界、降级报告、原子替换、打开/定位；PDF 走已校验 Typst 引擎 IPC） | 是（desktop 1111/1111、TypeScript check 退出码 0、Rust 导出 IPC 5/5、md-export 237/237、md-typst 全测试组通过、workspace clippy 通过） | **部分**：native6 第二次 clean launch 与 native8 权限修复 bundle 的真实 macOS Tauri WebView 已验证 HTML 1,471,274 字节、Typst 3,835 字节、PDF 87,761 字节和两项图表降级；真实取消回到面板、覆盖旧 PDF、打开文件和 Finder 定位成功。超时 / 失败回滚 / 首次下载取消仍缺。首次 native6 运行仍保留 GPU / RemoteLayer 白屏失败样本 | **L3（一次）**：PDF SHA-256 `53aa253a11d2653b78d8606af42285fda61964c0ed85eff86ede552bc9f9dbb`，`pdfinfo` / `pdftotext` / `pdffonts` / 完成面板截图已保存；不是正式候选制品证据 | 是：成功运行仍有 geometry / occlusion 日志，根因未完全隔离；三平台设备与正式候选制品仍缺 | 否 | 已取得真实 WebView PDF 成功和打开/定位复验，但异常路径、根因隔离和发布制品仍不能宣称完成 |
| 外部文件变更、冲突提示、接受/拒绝、标签生命周期 | 是 | 是（状态与 IPC 契约用例） | 否 | 否 | 是：需真实编辑器并发修改 | 否 | 不允许写成已验证 |
| Tauri updater、内置公钥、签名失败关闭 | 是 | 是（CI 固定执行有效、篡改、错误公钥；候选门禁逐包验签） | 否 | 否 | 是：无真实跨版本安装 | 否 | 更新链路待验收 |
| release candidate CI（四目标、回读、publish 二次复核） | 是 | 是（workflow / manifest / packaging 门禁） | 否 | 否 | 是：最新远端 CI run `51265323636` 的 8 个任务因 billing lock 未真正执行，未产生 candidate | 否 | 候选流程可审阅，不能宣称已发布 |
| `SHA256SUMS`、`latest.json`、五个 updater `.sig` | 是（CI 生成；门禁用内嵌公钥逐个验签） | 是（签名 fixture + workflow 检查） | 否 | 否 | 是：没有真实候选制品；GitHub API 返回零 artifact / Release / tag | 否 | 仓库哈希仍是占位值 |
| Scoop portable 通道 | 是 | 是（manifest 同步器与包装测试） | 否 | 否 | 是：需 CI portable ZIP 与 Windows 安装 | 否 | 版本已对齐，哈希未回填 |
| winget installer 通道 | 是 | 是（manifest 版本与哈希门禁） | 否 | 否 | 是：需 CI setup EXE 与 Windows 安装 | 否 | 仅可作为发现入口 |
| macOS / Linux `curl` 安装与卸载 | 是（缺少 `SHA256SUMS` 或哈希工具时默认失败关闭） | 是（脚本 fixture、签名与许可证回读） | 否 | 否 | 是：需全新机器 | 否 | 主通道已定，未完成验收 |
| NOTICE 与第三方许可证 | 是（bundle resources + portable 回读） | 是（workflow 静态门禁） | 否 | 否 | 是：需实际 release-review 解包 | 否 | 不能把源码检查当作制品证据 |
| 发布回滚、卸载与用户数据保留 | 是（不可变制品规则、固定版本重装手册、卸载默认保留数据） | 是（发布 commit / checksum 门禁、安装与卸载 fixture） | 否 | 否 | 是：需上一版本真实制品和三平台恢复走查 | 否 | 回滚路径已定义，真实恢复证据缺失 |
| 依赖漏洞、隐私与支持基线 | 是（传递依赖已升级，`dompurify` 为 3.5.2，`es-toolkit` 为 1.54.0，KaTeX 嵌套依赖已统一到 0.18.7；隐私、支持和安全边界已文档化） | 是（`pnpm audit`、许可证门禁、`check:privacy`） | 否 | 否 | 是：需候选 CI 运行和真实制品复核 | 否 | 2026-12-23 npm registry 复核无已知漏洞；正式 CI 证据仍缺 |
| 正式 remote、tag、GitHub Release | 部分：`origin` 已配置，复核时 `origin/main` 为 `6f9d98f` | 否 | 否 | 否 | 是：远端没有 tag / Release，最新 CI run 因 billing lock 未执行 | 是 | remote 可达，但不能宣称已有候选制品或发布 |

## P0-01 · 候选制品证据链

- **优先级**：P0
- **用户问题**：用户下载到的包、更新器清单和包管理器哈希可能不是同一份字节；没有公开 CI 证据时，无法安全安装、更新或回滚。
- **当前状态**：工作流要求 `ci.yml` 在候选提交上通过后，才会启动平台构建并准备 `release-review` 制品。最新远端 CI run `51265323636` 的 8 个任务因 billing lock 未真正执行，尚无 tag、Release 或 candidate。Scoop 和 winget 哈希仍为全零占位值。
- **目标**：candidate 在上传前、publish 下载后都必须验证真实文件集合、`SHA256SUMS`、`latest.json`、五个 updater 签名和两个渠道 manifest；任何缺失、占位、错配或多余文件都失败关闭。
- **涉及文件**：`tools/check-release-evidence.mjs`、`tools/check-release-evidence.test.mjs`、`tools/check-release-workflow.test.mjs`、`.github/workflows/release.yml`、`package.json`、本状态表。
- **实现方案**：新增零网络、零写盘的证据检查器；对 `dist/` 逐文件计算 SHA-256，强制 exact file set；校验五个平台 URL / `.sig` 内容与 `latest.json` 一致，并用 `tauri.conf.json` 的公钥逐个验签；拒绝未登记签名、嵌套目录和多余 release metadata；校验 Scoop / winget 哈希来自同一 `SHA256SUMS`；增加 CI preflight，按候选 SHA 查找普通 CI 的成功 run 后才启动构建；prepare 和 publish 各调用一次证据检查器。
- **自动化判据**：`node --test tools/check-release-evidence.test.mjs`；workflow 静态测试必须确认精确 SHA 的普通 CI 成功 run 是平台构建前置条件，且 prepare / publish 都调用证据检查器；fixture 覆盖真实临时 Minisign 签名、清单漏项、制品变更、签名篡改、未登记文件和重复 checksum。
- **真实设备或真实制品判据**：一个成功的 GitHub Actions `release-review` run；维护者下载该 artifact 后在干净 Windows / macOS / Linux 机器完成安装与 updater 跨版本更新，并保存 run URL、SHA256SUMS、latest.json、`.sig` 和安装记录。
- **解除条件**：配置正式 Git remote；可运行 GitHub Actions；设置 `TAURI_SIGNING_PRIVATE_KEY`；完成候选 run 和维护者审阅；取得真实设备。
- **风险和取舍**：不会把本机构建写成正式制品；严格 exact file set 可能暴露 CI 收集了未登记的附加文件，需要先修工作流而不是放宽门禁。
- **完成证据**：本次新增检查器与 fixture `9/9` 全绿，包含五个真实临时签名的 Ed25519/Minisign 验签、“已写入 checksum 的未登记文件”负例和 Linux 包名正例；workflow 门禁覆盖精确 SHA CI preflight；真实 CI / 制品 / 设备证据仍未产生。
- **是否仍受外部条件阻塞**：是，阻塞点是 remote、CI secret、真实制品和设备，不是代码门禁。

### P0-01 本地安全收口补充

- **用户问题**：发布流程要求每版提供 `SHA256SUMS`，但安装脚本若下载不到清单或找不到哈希工具仍继续安装，用户可能拿到无法核验的包。
- **当前状态**：已修复。默认安装现在对缺失 `SHA256SUMS`、缺少哈希工具和哈希不匹配全部失败关闭；只有用户显式设置 `MB_SKIP_VERIFY=1` 才跳过校验，并保留警告。
- **目标**：安装通道与候选制品证据链使用同一条失败关闭规则。
- **涉及文件**：`packaging/install.sh`、`packaging/tests/install_sh.test.sh`、`packaging/README.md`。
- **实现方案**：将两个原先的 warning-and-continue 分支改为 `die`；夹具改为断言无清单时不安装。
- **自动化判据**：`sh packaging/tests/install_sh.test.sh`（`46/46`）；缺少清单、错误哈希和缺少哈希工具的路径均不得落盘。
- **真实设备或真实制品判据**：从候选 Release 下载真实 `SHA256SUMS` 并在干净 macOS / Linux 机器完成安装；移除或篡改清单时安装应拒绝。
- **解除条件**：本地脚本门禁通过；候选制品、三平台安装和远端证据仍需外部验收。
- **风险和取舍**：历史上没有 `SHA256SUMS` 的 Release 不再静默安装；用户若明确接受风险仍可使用 `MB_SKIP_VERIFY=1`。
- **完成证据**：安装夹具 `46/46` 通过，覆盖无清单和无哈希工具时拒绝安装；文档已将 `SHA256SUMS` 定义为强制要求。
- **是否仍受外部条件阻塞**：代码与自动化验证不阻塞；真实制品和全新机器仍阻塞。

## P0-02 · 异步导航与标签连续性

- **优先级**：P0
- **用户问题**：用户在文件读盘或会话读取尚未返回时切换标签，旧请求可能迟到并覆盖当前正文、标签列表、滚动位置或错误状态，造成静默错文档甚至误操作保存。
- **当前状态**：已修复。所有文档读入请求使用模块级单调序号；读盘返回、会话读取返回、最终状态提交和异常提交前均检查序号。离开标签的缓存快照延迟到最终提交前计算，保留等待期间编辑；切换已缓存标签、切换到未读标签和关闭后切换都会递增同一序号；外部变更读盘异常按路径守卫，使旧请求只能安静结束。
- **目标**：任意异步导航交错下，最后一次用户选择保持为唯一活动文档；迟到请求不得写入正文、标签列表、会话、滚动恢复、错误或监听集合。
- **涉及文件**：`apps/desktop/src/app/store.ts`、`apps/desktop/src/app/store.test.ts`、本状态表和内部开发记录。
- **实现方案**：新增 `beginNavigation()` / `isCurrentNavigation()`；`loadDocument` 接收请求序号并在每个异步边界前后拒绝过期请求；`activateTab` 在每次用户切换时开始新请求世代；保留现有路径级保存回包守卫。
- **自动化判据**：`pnpm --filter @markdownbuddy/desktop test`；新增“挂住 A 的 `session_remember`、切换到缓存 C、放行 A 后仍为 C”、“关闭最后一个标签后 A 不得复活”、“外部变更 A 的迟到读盘错误不得写到 B”以及“等待期间编辑 B，切回仍保留 B 编辑”的交错用例；`pnpm --filter @markdownbuddy/desktop check`。
- **真实设备或真实制品判据**：在真实 Tauri WebView 中连续执行“打开 A → 打开 B → 切回 B → 快速打开 C / 切回 B”，并在慢盘或调试延迟下确认正文、标签、滚动位置和错误提示始终对应最后一次选择；保存与外部变更流程不得出现跨标签串台。
- **解除条件**：代码与自动化交错用例通过；再取得真实 WebView/Tauri E2E 录屏或测试日志，覆盖慢读盘、会话读取失败、读盘失败和标签关闭交错。
- **风险和取舍**：过期请求会被静默丢弃，不为用户弹出旧请求错误；序号只保护状态提交，不取消底层 IPC，因此慢读盘仍消耗 IO，但不会覆盖新状态。模块级序号在测试重置时不回零是刻意的，单调性比数值大小更重要。
- **完成证据**：本轮桌面测试 `1110/1110` 通过；`tsc -p apps/desktop/tsconfig.json` 通过；新增交错用例覆盖迟到 A 不得覆盖 C、关闭空态后不得复活、旧错误不得污染 B、等待期间编辑不丢失。真实 WebView、三平台安装和正式制品证据尚未产生。
- **是否仍受外部条件阻塞**：代码实现与自动化验证不阻塞；真实 WebView/Tauri E2E、真实设备和正式制品仍受外部条件阻塞。

## P0-03 · 编辑器连续性

- **优先级**：P0
- **用户问题**：阅读态与编辑态切换会销毁 CodeMirror，用户失去撤销历史和编辑滚动位置；阅读态点表格后，隐藏实例可能提前消费定位请求。
- **当前状态**：已修复代码侧。`EditorPane` 在文档就绪后常驻；阅读态以 `data-visible="false"` 隐藏；隐藏期间映射到源码档，停止实时预览协调；定位 effect 仅在可见时消费。
- **目标**：切换阅读 ⇄ 编辑不丢撤销历史、选区和编辑滚动位置；阅读态仍由 `DocumentBody` 独占可见布局；Markdown 原始正文和保存基准不变。
- **涉及文件**：`apps/desktop/src/app/App.tsx`、`apps/desktop/src/editor/EditorPane.tsx`、`apps/desktop/src/editor/modes.ts`、`apps/desktop/src/editor/modes.test.ts`、`apps/desktop/src/styles/app.css`、`apps/desktop/src/styles/app.test.ts`。
- **实现方案**：常驻单一 `EditorView`；`mountedEditorMode(read) = source`；可见性由 `visible` 与 CSS `display:none` 控制；源码结构门禁固定 `mountedEditorMode`、`visible`、隐藏选择器和定位消费条件。
- **自动化判据**：`pnpm --filter @markdownbuddy/desktop test`（本轮 1110/1110）；`pnpm --filter @markdownbuddy/desktop check`；源码门禁确认编辑器未按 mode 条件卸载，且隐藏态不消费定位。
- **真实设备或真实制品判据**：真实 Tauri WebView 中编辑文档后切到阅读再切回，确认 `Mod+Z` 可撤销、编辑滚动位置与选区保留；确认阅读态无隐藏编辑器抢焦点；确认中文输入法组合态、实时预览和表格定位正常。
- **解除条件**：取得真实 WebView/Tauri E2E 录屏或日志，覆盖撤销、编辑滚动、焦点、中文输入法和表格定位。
- **风险和取舍**：阅读态仍保留一个编辑器实例，会占用少量内存；隐藏态停用实时预览以控制主线程开销；切换文档仍通过同一事务替换正文，跨文件不会复用历史。
- **完成证据**：`modes.test.ts` 新增内部档位判据；`styles/app.test.ts` 新增长驻/隐藏接线门禁；当前桌面测试 1110/1110；TypeScript 检查通过。
- **是否仍受外部条件阻塞**：是，仅阻塞真实 WebView / 真实设备验收；代码与自动化验证不阻塞。

## P0-04 · 回滚、卸载与数据保留

- **优先级**：P0
- **用户问题**：坏版本发布或更新失败时，用户需要回到上一份可验证版本；卸载不能顺手删除 Markdown、会话和设置数据。
- **当前状态**：回滚路径已定义，真实恢复尚未验证。发布工作流不覆盖同名资产；安装脚本支持固定版本，卸载默认保留用户数据；`release/0.1.0/ROLLBACK_RUNBOOK.md` 记录发布侧和用户侧步骤。
- **目标**：问题版本可暂停分发，上一份已验签制品可复核并重新安装；用户文件字节和应用设置在卸载 / 重装后保持可用。
- **涉及文件**：`release/0.1.0/ROLLBACK_RUNBOOK.md`、`.github/workflows/release.yml`、`packaging/install.sh`、`packaging/uninstall.sh`、`packaging/tests/install_sh.test.sh`、`packaging/tests/uninstall_sh.test.sh`。
- **实现方案**：候选与发布只从同一 reviewed run 下载并校验，不重写既有资产；回滚采用固定版本重装和更高版本 hotfix，不把低版本伪装成 updater 前向更新；卸载默认只移除应用与集成，`MB_PURGE=1` 才清理数据。
- **自动化判据**：`node --test tools/check-release-evidence.test.mjs`（9/9）；`pnpm test:packaging`（安装 / 卸载 / tarball / ad-hoc 四套脚本全绿）；workflow 静态测试确认发布固定到审阅 commit。
- **真实设备或真实制品判据**：从正式 Release 取问题版本与上一版本，在干净三平台设备记录哈希；执行旧版本重装、首次启动、打开原 Markdown、卸载再安装，确认 Markdown 字节、会话与设置仍在，并保存日志。
- **解除条件**：正式 remote、至少两版真实 Release 制品、签名 secret、三平台设备和维护者恢复演练记录。
- **风险和取舍**：应用内更新不做降级，避免把旧版本误当作前向更新；回滚需要人工选择已验证旧资产；`MB_PURGE=1` 是明确的破坏性操作。
- **完成证据**：回滚手册已入候选材料；本地安装 / 卸载 fixture 通过；没有真实 Release、跨版本恢复或三平台数据保留证据。
- **是否仍受外部条件阻塞**：是，阻塞在真实版本资产、remote 和设备，不在本地脚本门禁。

## P0-05 · 依赖漏洞、隐私与支持基线

- **优先级**：P0
- **用户问题**：高危传递依赖可能随发布包进入用户环境；用户也需要知道文件、网络请求、更新器和支持材料如何处理，才能在下载、反馈和数据丢失恢复时做出安全决定。
- **当前状态**：已修复本地发现的高危项。`lodash-es` 统一到 `4.18.1`，`@xmldom/xmldom` 统一到 `0.9.12`，`prismjs` 升到 `1.30.0`，Mermaid 使用的 DOMPurify 统一到 `3.4.16`；新增 `PRIVACY.md`、`SUPPORT.md` 和静态基线检查。当前 npm registry `pnpm audit --prod --audit-level=high` 无已知漏洞。
- **目标**：候选和普通 CI 都拒绝 high / critical 生产依赖漏洞；隐私文档与当前 Tauri 更新端点、CSP、raw HTML 禁用和无遥测依赖保持一致；支持流程指导用户在反馈和回滚时去除敏感数据。
- **涉及文件**：`package.json`、`apps/desktop/package.json`、`pnpm-lock.yaml`、`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`PRIVACY.md`、`SUPPORT.md`、`tools/check-privacy-baseline.mjs`、`tools/check-privacy-baseline.test.mjs`。
- **实现方案**：用 pnpm overrides 固定已修复的传递依赖，直接依赖锁到 Prism 修复版；CI 与候选构建使用 npm registry 执行生产审计；基线检查器解析 Tauri 配置和渲染器源码，核对更新端点、同源 CSP、禁止 `unsafe-eval`、raw HTML 关闭和遥测依赖清单；发布文档明确本地数据边界、远程图片行为、更新器请求和支持脱敏规则。
- **自动化判据**：`NPM_CONFIG_REGISTRY=https://registry.npmjs.org pnpm audit --prod --audit-level=high`；`pnpm check:privacy`；`node --test tools/check-privacy-baseline.test.mjs`；`pnpm licenses:js`。
- **真实设备或真实制品判据**：候选 CI 日志显示生产审计和隐私基线通过；维护者解包 NSIS / MSI / AppImage / portable / macOS tarball 后确认没有额外遥测组件，真实 WebView 仅在用户加载远程图片、打开外链或检查更新时产生文档中列出的网络请求。
- **解除条件**：候选 CI 成功运行并保存审计日志；真实制品解包复核；若 registry 后续重新报告漏洞，必须升级、隔离或形成带期限的书面风险接受，不得降低审计级别。
- **风险和取舍**：pnpm override 需要随上游版本复查；审计依赖 registry 可用性，网络失败应视为发布证据缺失而不是自动放行；隐私文档只描述当前实现，不替代未来新增网络功能前的重新评估。
- **完成证据**：本机审计从 17 个漏洞（12 high）收敛为 `No known vulnerabilities found`；许可证检查通过；`check:privacy` 与测试通过。隐私基线现在还会逐项核对 `img-src`：允许 `https:` 远程图片和 Tauri `http://asset.localhost`，拒绝任意外部 `http:`，并要求 `PRIVACY.md` 明确这一边界；CI 和 release workflow 已接入同样的门禁。正式 CI、制品和设备证据仍未产生。
- **是否仍受外部条件阻塞**：是，代码和本机验证不阻塞；正式 remote、CI 日志、真实制品和 WebView 复核仍阻塞。

**本地复核补充（2026-10-07）**：npm registry 新增报告了 `katex@0.16.47` 的 `GHSA-238p-pmpm-9mq7` / `CVE-2026-103923` low 漏洞，路径为 `mermaid@12.0.0` 的嵌套依赖。根 `package.json` 已增加 pnpm override，将依赖树统一到已修复的 `katex@0.18.7`；锁文件和本地解析结果已同步。复核后 `pnpm audit --prod --json` 的四个严重等级均为 0，`md-render` `1452/1452`、桌面 TypeScript、隐私基线和许可证门禁通过。完整命令、环境和未验证边界见 [`local-baseline.md`](../../artifacts/production/2026-10-07/audit/local-baseline.md)。这仍不构成正式 CI、候选制品或真实设备证据。

**远端配置补充（2026-10-07）**：已按项目所有者提供的地址配置 `origin` 的 fetch / push URL。`GIT_TERMINAL_PROMPT=0 git ls-remote --symref origin HEAD refs/heads/main refs/heads/master refs/tags/0.1.0` 经过 75 秒后因当前环境无法连接 `github.com:443` 失败；未执行 push、tag 或 workflow dispatch。因此远端仓库是否可访问、默认分支、现有 tag、Actions 权限和候选 artifact 仍未验证，记录见 [`local-baseline.md`](../../artifacts/production/2026-10-07/audit/local-baseline.md)。

## 下一阶段入口

P0-05 的代码与本地门禁完成后，下一条可执行命令是：

```sh
pnpm --filter @markdownbuddy/desktop test
pnpm --filter @markdownbuddy/desktop check
pnpm check:privacy
NPM_CONFIG_REGISTRY=https://registry.npmjs.org pnpm audit --prod --audit-level=high
git remote -v
```

最后一条为空时，不得宣称已有正式候选制品；应先由项目所有者提供正式 remote 并授权候选 dispatch。随后必须在真实 Tauri WebView 完成 P0-02 的慢读盘交错走查。

## P0-06 · 桌面导出闭环

- **优先级**：P0
- **用户问题**：此前 HTML / Typst 只有纯函数，桌面用户没有从当前文档选择格式、保存、查看进度或处理降级结果的完整路径。
- **当前状态**：HTML 单文件、Typst 源码和 PDF 的桌面接线均已完成。PDF 由异步 Tauri job 调用已校验的 Typst 引擎，支持准备 / 资源 / 编译 / 收尾进度、轮询取消、编译超时、诊断、图片暂存和完成后的打开 / 定位。
- **支持范围**：HTML 是自包含单文件；Typst 是四种版式 × 好 / 精两档源码；PDF 复用同一 Typst 源码与字体资源。公式使用现有映射，代码、表格、中文正文进入 Typst；Mermaid / ECharts 和未支持公式命令按既有降级清单报告；PDF 图片只接受源 Markdown 目录内的本地文件并复制到私有 `--root`，越界、网络和 data URI 不静默读取。
- **文件安全**：PDF 在最终目标所在目录生成临时文件，旧目标先移入同目录备份，安装失败会回滚；编译失败、取消和异常都会清理临时输出；源 Markdown、非 `.pdf` 目标、越界资源和目录目标均拒绝。
- **取消边界**：Typst 编译进程由 `compile_pdf` 轮询 atomic flag，在取消或超时时终止；首次下载 Typst 引擎使用现有阻塞式取件器，下载阶段只能在返回后观察取消，不能中断正在进行的网络请求。这是明确限制，不写成全链路即时取消。
- **自动化判据**：`pnpm --filter @markdownbuddy/desktop check` 退出码 0；本轮 `pnpm --filter @markdownbuddy/desktop test` 为 `1111/1111`；`pnpm --filter @markdownbuddy/md-export test` 为 `237/237`；Rust 导出 IPC `cargo test -p markdownbuddy-desktop ipc::export::tests` 为 `5/5`；`cargo test -p md-typst` 全测试组通过；`cargo clippy --workspace --all-targets -- -D warnings`；`cargo fmt --all -- --check`。本窗口新增 viewport 非负尺寸、查找栏非负宽度、dialog 条件挂载和 opener capability scope 静态门禁；真实 WebView 已取得成功与打开/定位复验，异常路径仍待补齐。
- **本机流程证据**：`cargo run -p md-typst --bin typst-fetch -- --into <临时目录>` 曾真实尝试 GitHub 取件并记录 `timeout: connect`；之后使用缓存 Typst 0.15.1 macOS arm64 引擎，在 native6 / native8 clean launch 的真实 WebView 中完成 HTML / Typst / PDF 成功。PDF 为 87,761 字节，SHA-256 `53aa253a11d2653b78d8606af42285fda61964c0ed85eff86ede552bc9f9dbb`；完成面板、`pdfinfo`、`pdftotext`、`pdffonts`、覆盖提示、取消、打开文件和 Finder 定位记录见 `artifacts/production/2026-10-16/export/evidence-index.md`。首次 native6 PID 3239 的白屏日志继续保留，成功运行仍有 geometry / occlusion，不能写成根因已隔离。
- **真实设备或真实制品判据**：在可联网环境取得真实 Typst 引擎后，于真实 Tauri WebView 打开含公式、代码、表格、Mermaid、ECharts、图片、中文、相对链接和异常 Markdown 的样本，分别导出 HTML / Typst / PDF，保存按钮、取消、超时、覆盖旧 PDF、打开 / 定位和降级报告日志；再在正式候选制品和三平台设备重复。
- **外部阻塞**：GitHub Actions billing lock、CI signing secret、候选制品和三平台设备仍阻塞生产准入；WebView 已有两次可操作成功，geometry / occlusion 根因及 PDF 异常路径仍需本机复验。
- **下一窗口唯一建议主题**：**继续隔离 AppKit / WKWebView GPU / RemoteLayer 与启动 frame 生命周期的实际来源**：保留 Typst 0.15.1 与哈希，补齐 PDF 超时、失败回滚、首次下载取消和目录外 opener scope 契约，再决定是否能解除 WebView 阻塞；不进入发布流程。
