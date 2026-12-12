# MarkdownBuddy 0.1.0 本地验收

2026 年 12 月 12 日，Apple M4、macOS 26.5.1、Node 22.20.0、Playwright 1.65.1。基于 `277d43e` 加当前工作区改动。仓库中仍有未提交内容，提交号本身无法完整重现此版本。

## 文稿工作流

| 操作 | 验收结果 |
|---|---|
| 新建和保存 | 取消选择路径后可重新新建，空白文件进入编辑态。保存的 Markdown 保留中文与粗体标记。文件层覆盖同名保护、编码、换行和写入前版本校验。 |
| 多文稿 | 批量拖入时去重，同名文件显示目录。可以单独处理后台标签的修改，部分保存失败后重试剩余文稿。 |
| 冲突和恢复 | 比较磁盘版本，拒绝变更后再次保存仍会拦截冲突。可保存 UTF-8 副本，或保留草稿退出，重新打开后恢复。 |
| 阅读 | 12 个标题起提供筛选。在 130 节文稿中验证方向键、Home、End、Tab、末节、高亮与下拉跳转。修复了减少动态效果时布局高度没有立即更新导致的跳转错误。 |
| 导出 | 模拟写入失败后重试，验证 HTML 结构、Typst 内容和未保存修改。原文只在显式保存时写入。 |
| 文档 | 中英文指南各 18 个目录锚点均可解析。离线检查字号与主题切换，在 360 像素宽度下无页面横向溢出。 |

[交互测试及截图索引](local-ui-smoke/README.md) · [中文工作台](local-ui-smoke/start-zh-CN.png) · [阅读](local-ui-smoke/reading-zh-CN.png) · [暗色](local-ui-smoke/reading-dark.png) · [筛选](local-ui-smoke/outline-filter.png) · [窄窗](local-ui-smoke/outline-at-320.png) · [导出](local-ui-smoke/export-at-360.png)

## 首段显示与全文就绪

生产前端运行在 Chromium 中。每轮在新上下文点击最近文件，用 Element Timing 记录首段显示。另一个观察器在正文和全部大纲按钮就位后记录下一动画帧。正文按视口挂载，图表按需加载。下表的就绪时间不包括滚动到每张图表并等待其绘制。

| 语料 | 标题数 | 首段中位数 | 首段预算内 | 正文与大纲就绪中位数 | 就绪范围 |
|---|---:|---:|---:|---:|---:|
| [1 MB](first-screen/first-screen-1mb.png) | 1,000 | 115.7 ms | 5/5 < 300 ms | 431.3 ms | 339–475.1 ms |
| [10 MB](first-screen/open-10mb.png) | 10,000 | 411.1 ms | 5/5 < 1,500 ms | 1,174 ms | 1,142.7–1,288.2 ms |

[每轮数据、语料哈希与运行环境](first-screen/results.json) · [1 MB 第 4 轮 trace](first-screen/first-screen-1mb.zip) · [10 MB 第 2 轮 trace](first-screen/open-10mb.zip)

另行运行 `pnpm perf:scroll`。在同一份 10 MB 文稿中连续滚动三轮，每轮记录 180 个动画帧间隔，每次推进 32 CSS 像素。三轮 Chromium 回调频率均为 60 次/秒，帧间隔 p95 在 16.7–16.8 ms 之间。通过筛选跳转到第 10,000 节后，正文标题在视口内，大纲标出同一节。该测量记录无头浏览器回调，原生 WebView 与实际屏幕呈现需单独评估。

[滚动数据](first-screen/scroll.json) · [末节截图](first-screen/last-heading.png)

首屏和滚动脚本共用测试服务后再次运行首屏测试。1 MB 和 10 MB 的首段中位数分别为 108.2 和 462.1 ms，正文和大纲就绪中位数分别为 395.4 和 1355.1 ms。各有 5/5 和 5/5 次首段显示符合预算。[复测明细](first-screen/recheck.json)

## 验证范围

- `pnpm check`、`pnpm test` 通过，共 3,514 项。令牌 30、编辑器 331、渲染 1,563、导出 266、桌面 1,324。
- `cargo fmt --all --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace` 通过。Rust 共 357 项，包括在临时目录执行的真实文件操作。
- `pnpm test:tools`、`pnpm test:perf`、`pnpm test:packaging` 通过。性能测试 149 项，分发脚本四组共 126 项。
- `pnpm check:privacy`、`pnpm check:release-version`、`pnpm licenses:js`、`pnpm spec:check`、`pnpm spec:gfm:check` 通过。
- 依次执行 `pnpm build:desktop`、`pnpm test:ui:smoke`、`pnpm chunks:check`、`pnpm perf:size`、`pnpm perf:first-screen` 均通过。前端资源 10.31 MB，无源码映射。

## macOS 本地包

使用上面的生产前端构建 `MarkdownBuddy Local.app`。独立标识符为 `com.markdownbuddy.local.workingcopy`，使用本机 ad-hoc 签名，构建时关闭更新制品生成。配置通过命令行传入。ZIP 大小为 11,396,955 字节，SHA-256 为 `17af7702e952cd74f5641191265c29aba6c6d9080ae249eb82528068aea67a0a`。

解包后通过 `codesign --verify --deep --strict`。四个字体文件、NOTICE 与三份许可证逐字节比对通过。用原生程序启动并打开中文指南，回读独立配置中的最近文件、活动路径及标签，均指向该文稿。打开前后文稿 SHA-256 一致。此项只检查启动和会话读回，未用它验证原生交互或系统打印。

## 性能复核

在同一台机器上顺序执行原始提交与工作区的回归检查。两者都有超出 9 月历史基线或缩放限制的记录。机器负载会变化，不能凭这两次运行将全部差异归因于某项代码。基线和 15% 容差均保留。

[原始提交输出](comparison-head.txt) · [工作区输出](comparison-work.txt)

旧脚本将独立分词和整篇渲染分开计时，曾得到负的建树耗时。现按单次正式渲染记录分词，与该轮总量相减，再统计各轮中位数。修复后的 10 MB 分相总耗时中位数为 710.4 ms，输入扩大十倍时总量和分词分别增长 9.45 和 9.74 倍，均低于 15 倍上限。

本轮 `pnpm perf` 未通过。回归阶段的 1 MB 解析、10 MB 解析和千行排序均在容差内。10 MB 快速滚动的纯计算中位数约 0.018 ms，比历史基线 0.0107 ms 高 65.1%。独立滚动测试中最差的 p95 为 0.0562 ms，满足计算预算。该检查不含浏览器布局和绘制，无法用来推断实际帧率。

随后独立执行 `pnpm perf:regression` 仍未通过。超出历史容差的指标为 viewport-frame-10mb。需在空闲环境复核滚动与缩放。

[旧分相失败记录](previous-phases.txt) · [修复后的完整性能结果](perf.txt) · [独立回归复测](regression.txt)

## 发布边界

浏览器脚本使用模拟 Tauri 事件、对话框和文件接口。原生输入法、读屏、400% 缩放、Windows WebView2、真实同步客户端与正式更新包需要独立复核。Linux 空闲内存及自包含 AppImage 体积目标仍未满足。增量分词属于后续研究。

同提交远端 CI、正式候选签名与审阅、Scoop 和 winget 的真实哈希、干净设备安装升级与回滚仍按[发布清单](../../../release/0.1.0/RELEASE_CHECKLIST.md)跟踪。本轮没有推送、发版或变更正式发布配置。
