# 2026 年 12 月 13 日桌面验收

从 `516d032` 开始，最终应用源码为 `f0a38c9`。macOS 26.5.1、Apple M4、Node 22.20.0 arm64、pnpm 10.28.2、Chromium 159 和 Debian 13 arm64 WebKitGTK 2.54.0。正式发布仍需[清单](../../../release/0.1.0/RELEASE_CHECKLIST.md)中的外部验收。未推送、打标签或发布。

## 本地结论

- [最终串行执行记录](verified/results.tsv)中 17 项命令均返回 0。生产构建完成后运行 UI 测试，再依次运行性能测试、首屏、滚动和整套基准。命令日志与记录同目录，保留失败的早期测量。测试包括 3,520 项前端、149 项性能脚本和 359 项 Rust 测试。另有工具、打包、隐私、版本、许可和懒加载检查。
- [macOS 原生流程和成品](native/README.md)覆盖手动保存、简体拼音、撤销重做、冲突、迁移编码、文件移走、草稿、退出和导出。核对了六份初始输入及 HTML、Typst、PDF 和各个副本。[验签记录](native/trial-check.txt)对应独立试用包，ZIP 为 11,402,032 字节，使用本机 ad-hoc 签名。
- [Linux 原生应用](linux/README.md)使用 Tauri release 二进制与软件绘制。文件只读循环已消除，普通滚动恢复到约每秒 60 次回调。完整大纲就绪、连续大跨度跳转和空闲内存仍需改进。

## 滚动测量与原生操作

| 环境 | 实测内容 | 结果 |
|---|---|---|
| [Node](verified/perf.log) | 10 MB 高度索引、视口计算与挂载计划，无 DOM | 正式 viewport-frame-10mb p50 约 0.012 ms，基线的 1.11 倍，原上限 1.15 倍 |
| [Chromium](first-screen/scroll.json) | 生产前端、模拟 IPC，每轮 180 帧，每帧滚动 32 px | 三轮均为每秒 60 次回调，p95 为 16.7 ms，[末节命中](first-screen/last-heading.png) |
| [WebKitGTK](linux/final/scroll.json) | 原生应用打开同一压测语料，保留全部大纲标题 | 普通滚动每秒 59.94–60.42 次回调，连续跳转 37.73–58.65 次，两轮跳转未达 55 |
| [macOS WKWebView](native/screenshots/large-section.png) | 另一份 10 MiB 测试稿，文末输入与撤销、大纲筛选和跳转 | 跳转至第 860 节，回读哈希一致，未测帧率 |

[算法比较与原始提交复现](performance/README.md)包括基线代码、起点和优化实现的轮换数据。9 月基线 10.7 µs 和 15% 容差保持原样。初始代码超差 27.3% 和 47.6%。最终完整基准里的独立 600 帧遍历为 17.7 µs，稳态为 4.5 µs，后续新进程的正式回归检查为 1.11 倍。即使同一次命令，进程之间也有差异，不能承诺每次均低于 12.305 µs。

中间代码 `478ef42` 的[首轮组合检查](pre-chart/verified/perf.log)遇到排序扩容 5.01 倍，[单独回归](pre-chart/verified/regression.log)中解析、排序和滚动同时超差。[第二次](pre-chart/verified/perf-replay-1.log)解析扩容 4.05 倍，[第三次](pre-chart/verified/perf-replay-2.log)完整通过，滚动为基线的 1.02 倍。未调低任何门槛。后续图表调整后，在 `f0a38c9` 上从类型检查开始重跑了全部命令。

## 何时可以开始阅读

[Chromium 首屏原始值与 trace](first-screen/run-aijZOk/results.json)从点击最近文件计时，每档五个独立浏览上下文。1 MB 和 10 MB 首段 Element Timing 中位数分别为 79.7、314.9 ms，全量正文和大纲分别为 264.8、882.8 ms。每个 run 子目录都有截图和 trace。

[Linux 原生启动](linux/final/launch.json)包括创建应用进程，首段 DOM 有高度的中位数为 791.9 ms，大纲完整就绪为 2,296.8 ms。此指标不含显示器实际呈现时间。还需正式候选及同提交 CI 的 desktop-first-screen 证据。

## 界面复核

| 任务 | 截图与回归 |
|---|---|
| 工作台和多文件 | [中文](ui/start-zh-CN.png) · [英文窄窗](ui/start-narrow-en-US.png) · [原生启动](native/idle/welcome.png) |
| 阅读和大纲 | [360 px 阅读](ui/reading-at-360.png) · [筛选](ui/outline-filter.png) · [320 px 定位](ui/outline-at-320.png) |
| 编辑和退出 | [未保存状态](ui/editor-dirty.png) · [冲突](ui/diff-at-360.png) · [重试](ui/quit-retry.png) · [原生退出](native/screenshots/command-q.png) |
| 表格、图表与公式 | [深色表格菜单](ui/table-en-US.png) · [修复前短图表](pre-chart/ui/chart-formula-zh-CN.png) · [修复后](ui/chart-formula-zh-CN.png) · [深色版](ui/chart-formula-en-US.png) |
| 设置和导出 | [320 px 设置](ui/settings-at-320-zh-CN.png) · [150% 正文](ui/large-text-at-320-en-US.png) · [导出包含未保存内容](ui/export-at-360.png) |

重复选择源码、恢复草稿后键入、排序三态、对话框退出焦点和末节高亮均有可执行回归。图表验收检查实体柱高和轴刻度间距。窄窗和 150% 正文字号仅代表 Chromium 布局覆盖。未完成设备级 400% 放大与全部读屏场景。见[中文指南](../../../docs/site/zh/index.html)与[英文指南](../../../docs/site/en/index.html)。

## 仍需外部条件

- [公开 Actions 接口](verified/github-ci.json)对 `f0a38c9` 返回零条运行。缺少同提交 CI、签名候选、真实安装器哈希与候选审查。未触发远端工作流。
- 缺少 Windows WebView2 的中英文输入、读屏、系统打印、Scoop 和安装器实测。未使用 Chromium 作为这些项目的验收结论。
- [Linux 空闲](linux/final/idle.json)为 275.9–279.1 MiB 总 PSS，[空白 WebKitGTK 对照](linux/blank-idle.json)也高于 120 MB。[上次 x86_64 AppImage 核重](linux/appimage-readback.json)显示自包含版本 90.0 MB，系统 WebKitGTK 实验包 12.2 MB。未取得本次代码的正式 x86_64 AppImage。
- 仍需正式签名、公证、各平台干净设备的安装、升级、回滚、包内许可复核以及维护者发布决定。当前试用包仅供 Apple Silicon 本地使用。
