# MarkdownBuddy 0.1.0 第八轮整改与复验

2026-12-23，上海。**暂缓正式发行。** 已实现桌面后台检查和中英文应用内横幅。没有静默下载、安装或重启。当前公开 Release 为零。页面中的 0.1.1 和原生验签样本 9.8.7 都是合成数据。

[执行计划](ROUND8_PLAN.md) · [更新矩阵与复跑](ROUND8_UPDATE_MATRIX.md) · [发行清单](RELEASE_CHECKLIST.md) · [回滚](ROLLBACK_RUNBOOK.md) · [中文交接](ROUND8_HANDOFF.zh-CN.md) · [English handoff](ROUND8_HANDOFF.en-US.md)

## 用户路径与边界

- 应用挂载后等待 30 秒。默认每 24 小时最多发起一次自动请求。设置中的开关和最近一次实际请求的时间留在本地 WebView 配置。手动检查不受间隔限制，并更新下次自动检查时间。已发出的失败请求计入间隔。离线时不消费次数，恢复联网后检查是否已到期。无法写入时间时暂停自动检查。后台失败只在设置显示，不弹窗、不抢焦点。
- 横幅展示版本、发布日期或缺失提示、更新说明入口和当前状态。说明只在点击时打开固定仓库的版本页。未经验证的清单用于发现版本。点击「下载并安装…」才下载，原生验签通过后仍需「确认安装」，可选「取消安装」释放包。安装时再验签。安装与重启前重新检查当前文稿、后台标签和中英文首页试写。下载期间继续编辑会阻止下一步。
- macOS 和 Linux 安装成功后可立即重启或推迟。Windows 插件启动安装器后会结束进程，界面在确认安装前提示。调用时关闭安装器自动重启，安装后由用户手动打开。实际 Windows 行为仍待实机核对。没有新增遥测、账户、系统服务或权限。
- 生产配置保持不变。沿用固定 GitHub 端点、Minisign 公钥和 `requireSignedVersion`。原生比较语义版本优先级，区分相等、降级与升级。同版本的构建元数据变化不会触发升级。只接受当前发布流程约定的版本路径和文件名。架构检查覆盖清单目标和名称，未独立解包识别已签发程序的机器码。代理或中间服务器若只返回无细节的错误，插件可能仅报告网络或清单不可用。
- 452 个键逐一比对，新增 35 个。日期、上次检查时间、进度、未知长度字节数随语言格式化。版本号保留原始语义版本字符，周围文案和辅助名称切换。错误由类别查表，界面不输出原始异常、路径或签名内容。系统菜单的系统自带部分仍服从操作系统语言。

## 树和证据归属

基准提交 `3ce5e83d3d3d77543c121d71488c20f9db577dc0`，启动树 `9e847fa94dd0812e5478260300f5d20f17a41e3e`。下表是本轮 Git 树对象，均非发布标签。最终文档另记在 `delivery.tree`。本地证据包不含安装包、私钥或保留的未跟踪图稿。

| 阶段 | 树 | 可归属结果 |
|---|---|---|
| sealed | `cb830a2352913b9badbf0d041aa04303e5fc9b59` | 英文浅色 320×640 的 Chromium 与 WebKit 各一次 Tab 错跳。既有语言与恢复抽测 8/8 |
| rc | `44e6721fa224ec9439e43b59577f2d17ae0b037d` | 修正程序聚焦分组后的 Tab 顺序。窄窗 8/8，中文流程 10/10 |
| verified | `6d0fbc0cc89263087298fb8c5d1bd6cddda50816` | 更新 68/68、既有语言回归 48/48。前端 1 项失败，新 IPC 调用位于独立文件，统一入口检查未通过 |
| 当前产品 | `f0a171b4687b4a42a741f5b312ffc6981d0bb9a9` | 三条命令移入统一入口，补齐桌面守卫。保留原断言重新构建和复测。以下数据均属于本树，macOS 使用单列的 QA 配置 |

两次离线前端构建各 145 个文件，逐项 SHA-256 一致。排序后的清单 SHA-256 为 `dc18d01d46aea3fd30970f523d0e6099a513a5c13b78e168c78313655749f4a9`。桌面 1,417、渲染 1,567、编辑器 331、导出 270、令牌 30，共 3,615 项通过。性能工具测试 150 项通过。Rust 桌面库 227 项通过。类型、Clippy、Rust 格式、隐私、体积、动态分块、版本一致性及工具测试通过。

## 验证和失败

1. 双引擎各 24 个外观组合和 10 个流程，更新测试 68/68。既有语言矩阵另计 48/48。双引擎切换、恢复和键盘冒烟均通过。浏览器使用模拟 IPC，保留截图、辅助快照、焦点和命令顺序。第七轮 WebKit 配额与恢复错误尚未证明根因消除。
2. 真实插件在回环 HTTP 测试中拒绝坏 JSON、404、降级、非语义版本、篡改载荷、签名与版本不符、缺少签名版本及缺包。有效的一次性 QA 向量通过。另测无效 Base64 和错误目标。证据在 `logs/product-rust-qa.log` 和 `raw/trust/`。未把合成字节交给系统安装器。
3. macOS arm64 使用独立标识、仅本机 ad-hoc 的 QA 调试程序。前端 145 项复核，程序 SHA-256 为 `9d3709bc6b56eb08ce36dba07105057cea5e87db5365020e0375e8e0871551b5`。仅 QA 副本改用 127.0.0.1 清单。首次从进程启动到请求用时 33.39 秒。最后一轮 38.05 秒时仍为零次请求。手动五次分别拿到新版本、坏 JSON、较旧版本、同版本和新版本。HTTP 请求只有固定路径和普通头。合成原稿哈希一致。首次采集对弹出按钮、WebView 可见性和语言控件角色的假设分别失败，保留 pilot、retry、retry2 和 retry3 全部现场。AX 树不等于 VoiceOver 播报。
4. 早期 Clippy、浏览器下载、文档依赖缓存、前端门禁和 QA 构建时序失败见 `report/failures-and-retries.tsv`。没有页面的命令行失败只存日志。两套 Playwright 引擎来自可用的同版本本机缓存副本。真实索引文件字节在运行中发生变化，暂存差异为空，索引条目与 HEAD 一致。补丁只使用临时索引。两个基准对应同一源码树，因此补丁内容相同，分别应用核验。

## 尚未放行

- 本轮没有重测 Linux 长时 PSS、逐轮滚动和交错查找。沿用[第七轮 folio 实测](ROUND7_REMEDIATION.md)的阻塞。全树 300 秒 651.29 MiB，预算 114.44 MiB。36 轮滚动中 6 轮低于 55 fps。88 对查找中首帧 32 对、完整结果 15 对超过 15%。工具单测不抵扣任何一次超限。
- Windows WebView2、NTFS、微软拼音、NVDA、400% 系统放大、安装卸载缺少实机证据。VoiceOver、Orca、真实输入法、Linux 目标桌面、各平台干净安装、升级、回滚、再升级和卸载保留数据待验。公式复制缺失源码上标符号等旧风险保留。
- 只读回查 [CI 50474109460](https://github.com/zytor007/Markdownbuddy/actions/runs/50474109460)。基准提交的 8 项任务都未启动，注释均为账户计费锁定。没有证据表明锁定解除，未触发新运行或读取私有账单。本地产品树没有远端 CI 结果。未改动远端、计费、权限或生产配置，未推送、打标签、正式签名、公证、创建 Release 或上传。

## English summary

**0.1.0 remains on hold.** Automatic checks and bilingual notices are implemented. The user initiates download, confirms installation after verification and chooses when to restart. Windows closes for installation and requires a manual launch. The current product passed 68 update scenarios, 48 separate language and recovery scenarios, 3,615 frontend tests, 227 desktop Rust tests and 150 performance-tool tests. Native signature rejections used synthetic data. Installation and restart were simulated. The macOS QA app checked only a loopback server. Linux PSS, scroll and search limits, intermittent WebKit history, Windows, assistive technology, the installation lifecycle and billing-blocked CI remain open. See the [English handoff](ROUND8_HANDOFF.en-US.md).
