# MarkdownBuddy 第三轮整改与发行判断

2026-12-16 · 上海

本文用 `round3/` 表示第三轮本地证据目录，原始资料未随仓库分发。命令中的 `$ROOT` 指项目根目录。

**发布决定为暂缓。** 工作区仍为 main @ 8a8a7f9 加本地修改，版本 0.1.0。原 15 项中 12 项在本地范围通过，3 项部分通过。商业发布的独立阻塞是空闲内存、编辑历史占用和系统验收缺口。没有提交、推送、打标签、正式签名、公证、上传或发布。

最重要的改进是同路径多窗口草稿可选择、只读和覆盖保护、按需加载与长文大纲窗口化。Linux 跨段 6 轮全部超过每秒 55 次。普通文稿减少 33.58 MiB，首页仍约 302 MiB。

|项目|同机改前|候选|判断|
|---|---|---|---|
|Linux 首页 PSS|301.06|302.47 MiB|未达到 120 MB|
|普通阅读 PSS|347.73|314.15 MiB|减少 33.58 MiB|
|连续跨段每秒次数|56.77|60.02|6 轮通过|
|10 MB 首段|308.35|251.30 ms|每组 10 次|
|10 MB 全文和大纲|855.00|601.15 ms|每组 10 次|
|100 次撤销后堆|287.99 / 185.82|396.31 / 448.57 MiB|仍需追查|


## 原有十五项评审状态

|项|场景|结论|本轮证据和边界|
|---|---|---|---|
|01|关闭和退出|本地通过|脏稿取消、保留草稿退出、重启恢复和保存均有回归。试写退出只处理本窗。|
|02|试写另存|本地通过|语言独立、取消、写失败、成功后重开失败及重试。试写表格编辑与源码一致。|
|03|后台保存|本地通过|保存回执按会话核对。匹配后台快照成功后才清本窗草稿。|
|04|多标签连续性|本地通过|两引擎各 4 / 8 / 12 份不同文件，选区、撤销、关闭和重开。内存风险单列。|
|05|三态定位|本地通过|第 80 节、首尾、表格、代码和公式的回归。尚不能保证每种媒体组合的像素误差。|
|06|阅读进度|本地通过|按路径保存进度，首次打开和跨稿往返分开处理。|
|07|格式无损|本地通过|多选区保持方向和主选区。冲突的行操作整组拒绝，任务标记与嵌套缩进保留。|
|08|全文查找|本地通过|覆盖 200 以外的命中、5 万命中反向跳转、过期结果和输入法组合。|
|09|构建门禁|本地通过|新增双引擎按需加载、版本恢复、表格与模态测试。远端执行仍待验。|
|10|首页与正式文稿|部分通过|共享筛选、排序、列显隐和源坐标。仍限示例四列结构，不能在首页完成任意表格建图和所有行列命令。|
|11|回访首页|本地通过|按语言恢复。近期文件优先，窄窗允许展开恢复入口。|
|12|上下文命令|本地通过|另存副本仍保留原标签和脏稿，保存、另存为 UTF-8 和导出区分目标。|
|13|导出与打印|部分通过|真实 PDF 跨页、代码复制、静态图表和目标变更保护。打印设备与离线首次安装仍需验收。|
|14|品牌与辅助功能|部分通过|保留晨光湖景和双主题。对话框焦点可循环，完整读屏与系统 400% 放大尚缺。|
|15|工程归属|本地通过|编辑器、数学加载、草稿和焦点逻辑单独归属。保留现有状态编排，后续继续观察大对象寿命。|


## 新增问题与修复

### 已复现并处理的行为

|操作|改前表现|本轮处理|
|---|---|---|
|同一路径两窗分别输入后退出|只看到新版本，旧版本可能已被删除|只读列出独立版本，首处差异、来源与时间可见。支持恢复为新文件及按版本丢弃。|
|只读或临时撤销写权限后保存|目录仍可写时原子替换绕过只读|替换前重新检查目标权限、指向、摘要及有效写访问。|
|打开纯文字稿|编辑器与完整数学引擎隐式载入|按需引入编辑器、KaTeX 与 MathJax。资源列表在两个引擎内逐项断言。|
|一万节文章跨段拖动|保留全部标题按钮，主线程反复处理大量节点|分组占位，焦点和当前项保留，跨段时缩小正文额外渲染范围。|
|排序筛选后改试写文本列|只有数字能直接定位|共用正式表格视图管线，在投影后按原坐标编辑。排序、筛选与列显隐不改源码。|
|主选区之外还有另一段选区|只有主选区执行格式命令|一次事务覆盖多选区，保留方向和主光标，整组撤销。跨结构边界保守拒绝。|
|打印多页代码并提取文本|短块防拆导致长块分页风险，软断点可能残留|长块按行分组，ASCII 排版断点在传入 raw 前转为换行，长 Unicode 按字素分组。|
|生成期间目标被改写|最终替换未复核用户选中的旧文件|渲染前捕获目标摘要，落位前复核。新目标若被抢先创建则拒绝替换。|
|对话框反复按 Tab|焦点会落到 BODY|在打开的模态框内按可见、可聚焦控件顺序循环，关闭后返回原按钮。|

### 保存语义

保存写回当前路径。另存为及另存为 UTF-8 创建并激活新文件，保留原标签及未写回修改，默认沿用目录与扩展名并加副本后缀。已有同名目标会拒绝。导出捕获打开面板时的文本，允许包括未保存内容，生成物不改变原标签的保存状态。试写的筛选与排序属于预览，点单元格和输入才修改 Markdown。

## 数据可靠性与异常文件系统专项

2026-12-16。只在隔离生成文件、容器和临时卷中注入故障。真实故障和前端注入错误分开记录。日志路径以本轮证据根目录为准。

## 从丢失版本到显式选择

在同一源的两个窗口分别追加 ALPHA 与 BRAVO，等到各自写入，关闭两窗，再打开同一路径。原实现读出新版本后删除了另一份独立修改。见 失败复现（`round3/logs/draft-red.log`） 和 修复回归（`round3/logs/draft-green.log`）。新界面按时间、窗口短标识和 UTF-16 长度列出可恢复版本，可对照第一处差异，超过 30 天仅标记。试写按语言分开，另开新试写会收起提示。恢复到新文件保留原版本，丢弃按路径、持有者与修订标识精确匹配。常规恢复先写本窗副本，再在同一严格事务中移交选中版本。中途失败一并回滚。

Web Locks 仍是首选。无锁环境通过 BroadcastChannel 询问存活，超时不能证明进程死亡，此时提示不确定且恢复后保留来源。遇到活动持有者会延迟复查并暂缓提议。完整的版本选择器只读数据库。早期单项接口用可选标识避免旧版本被自动推荐，写标识失败不会阻断读取。

首次从干净状态变脏立即排队。连续输入合并至约 70 ms，大于 1,048,576 个 UTF-16 码元时约 160 ms。换标签、隐藏、离页会尝试冲刷。窗口进程终止可能早于事务提交。保留草稿退出会等待写入。注入数据库事务中断和配额错误只验证 UI 反馈，无法推导操作系统断电后的最后一个字符已持久化。WebView 配置被清理、容量被系统回收、跨设备损坏都需要另有备份。

## 隔离系统测试

Debian 13.7 ARM64，非特权用户。探针打开实际 md-fs 文稿后等待指令，Python 父进程改变文件或目录，再让子进程保存。每个场景一组，竞争场景两个进程。表内仅显示摘要前 12 位。完整 SHA-256、长度、模式、扩展属性、进程输出及残留文件见 JSONL（`round3/fs/checks-first.jsonl`）。移动场景跟踪原 inode 在新路径的内容。

|注入|之前|之后|inode|结果|
|---|---|---|---|---|
|文件改只读|25718360e05d|25718360e05d|18078 → 18078|REJECTED write_failed|
|目录撤写权|25718360e05d|25718360e05d|18078 → 18078|REJECTED write_failed|
|移至新路径|25718360e05d|25718360e05d|18078 → 18078|REJECTED file_changed_on_disk|
|外部删除|25718360e05d|路径消失|18078 → ∅|REJECTED file_changed_on_disk|
|外部改写|25718360e05d|3c4623849a49|18078 → 18078|REJECTED file_changed_on_disk|
|两进程竞争|25718360e05d|559aead08264|18078 → 18082|保存成功, REJECTED write_failed|
|符号链接|25718360e05d|559aead08264|18078 → 18088|保存成功|
|用户扩展属性|25718360e05d|559aead08264|18078 → 18082|保存成功|
|POSIX ACL|25718360e05d|559aead08264|18078 → 18082|保存成功|
|BOM 与 CRLF|7675e786ddbf|7675e786ddbf|18078 → 18082|保存成功|
|LF|924d391c158a|924d391c158a|18078 → 18082|保存成功|
|混合换行|32ba02c86c30|32ba02c86c30|18078 → 18082|保存成功|
|GBK|77a9a933540a|77a9a933540a|18078 → 18078|REJECTED non_utf8|
|写入中断|25718360e05d|25718360e05d|18078 → 18078|SIGKILL|

另在 1 MiB Docker tmpfs 向 9 字节文件尝试写入 3 MiB，内核返回 ENOSPC，原稿摘要和 inode 不变，临时文件已移除。完整记录（`round3/fs/limit-first.log`）。32 MiB 写入中 SIGKILL 时原稿保留，仍能留下未完成的同目录临时文件。没有自动清理用户目录里的可疑残片。

原子路径现在排他创建临时文件，Unix 初始权限 0600。重新检查软链指向、有效写权限、只读位与原内容摘要。Unix 协作写入者对旧 inode 尝试加锁。新建文件用同目录硬链接排他落位，异路径 UTF-8 副本拒绝重名。Linux 复制用户扩展属性和 POSIX ACL，macOS 尝试可复制扩展属性。Windows 不走 Unix 锁。回读不符会报错，替换完成之后的外部更改不会被强行回滚。拒绝竞态创建及竞态改写、模拟校验错误、临时输出不存在与替换失败另见 Rust 测试。对不配合加锁的进程，最后一次摘要检查至 rename 仍有极小竞争窗口。未覆盖不支持硬链接的卷、macOS 特殊 ACL、远程断连、同步客户端冲突和真实机器断电。

## 请求生命周期审查

|边界|处理与证据|仍需验证|
|---|---|---|
|打开、切换、关闭|每次导航检查请求序号，读盘后复查脏稿。关闭接替失败保留原稿。|挂载卷长时间阻塞|
|保存、另存|会话标识隔离迟到回执，后台保存成功只清匹配快照的本窗草稿。另存保留原标签及未写回修改。|跨设备同时保存|
|草稿、退出|按窗口与修订移交，预览与写入分开。退出丢弃试写只删本窗。|强制杀进程的最后一笔写|
|外部修改|按路径跟踪外部状态，保存时比较摘要，切回后台标签复查。|云盘占位与重命名风暴|
|全文查找|异步结果跟随渲染版本，测试跨越 200 项与末次命中。|输入法与超大文档组合|
|公式、图表、图片|延后按需加载，数学绘制识别过期节点并通知重新测量。图表独立生成静态快照，资源状态跟随当前对话框。|远程图片超时与大量图表并发|
|导出|选定目标后生成内容前读取摘要，写 HTML、Typst 和 PDF 时再次核对。取消检查、编译进度和任务清理保留。|文件选择器确认到首次快照的时间差，提交中强退|
|原生窗口|退出时校验未存快照与试写当前值，保留草稿后重开。|系统关机时限、多个系统会话|

导出原有文件若发生变化，返回冲突。PDF 从编译临时文件读回后交给统一的校验写入路径。这次取舍增加了一个 PDF 大小的峰值内存及额外临时卷占用。生产测试没有证明所有大小写完后都能安全取消。在线下载引擎、缓存损坏和系统打印需分别验证。


## 性能与架构实测

本轮对照在同机串行执行，未同时运行构建或其他性能组。目标仍为空闲 120 MB、连续跨段每秒至少 55 次、微基准容差 15%。标明 MiB 的内存以 1,048,576 字节计。Linux 读进程树 smaps_rollup，RSS 相加会重复计算共享页，预算采用 PSS。浏览器 JS 堆与原生进程占用相互独立。

## 冷启动对照

Debian 13.7 arm64 容器，Tauri release 与系统 WebKitGTK，Xvfb 1440 × 950，禁用 DMABUF。每次新建三个 XDG 目录，启动 10 秒后取样，奇偶轮顺序相反。第一组每配置三轮，第二组改前和交错候选各五轮，最后复核组每场景三轮。分进程中位数独立计算，加总未必等于总计中位数。数据在 linux/idleA 和 linux/idleFinal。

|镜像 / 场景|n|PSS 原始值|中位|主进程|WebContent|网络|RSS 中位|
|---|---|---|---|---|---|---|---|
|blank|3|215.3 / 214.34 / 214.37|214.37|92.07|80.13|42.16|346.08|
|shell|3|233.74 / 231.55 / 231.74|231.74|99.4|89.76|42.58|369.92|
|entry|3|278.77 / 284.65 / 284.89|284.65|109.65|131.58|43.54|432.75|
|text|3|293.9 / 293.75 / 293.83|293.83|108.98|141.47|43.43|442.73|
|v3|3|303.04 / 305.87 / 302.12|303.04|108.48|150.38|43.05|452.09|
|v3/plain|3|312.19 / 311.29 / 315.74|312.19|109.33|160.02|42.97|461.78|
|v3/math|3|312.45 / 313.67 / 314.55|313.67|109.43|161.28|42.89|463.12|
|v3/edit|3|326.86 / 329.57 / 327.63|327.63|109.61|174.92|43.03|477.36|
|before|5|304.64 / 299.4 / 299.54 / 305.27 / 301.06|301.06|108.47|149.05|43.55|449.72|
|final|5|299.91 / 302.47 / 302.66 / 302.51 / 300.61|302.47|108.65|150.65|43.12|451.14|
|final/plain|5|312.35 / 315.01 / 310.06 / 315.23 / 314.15|314.15|109.39|160.21|43.06|464.03|
|before/plain|5|344.25 / 347.73 / 347.84 / 348.51 / 345.75|347.73|113.34|189.92|43.64|497.64|
|sealed|3|306.15 / 302.48 / 302.42|302.48|108.67|150.63|43.15|451.83|
|sealed/plain|3|314.83 / 309.35 / 309.78|309.78|109.07|157.51|43.24|459.89|

blank 为真实空白 WebKitGTK，shell 是保留插件的 Tauri 空 HTML。entry 仍执行应用逻辑，CSS 隐藏根节点。text 隐藏湖景、插画及示例正文但仍执行 JS，可能保留图片解码。两项是近似对照，不能当作纯入口代码及字体的独占开销。v3 为中途候选，plain 为 60 段中英短文，math 加入一处公式，edit 请求进入编辑态。各自为冷启动，不能以两个独立中位数的差替代同一进程切换成本。

交错候选首页 302.47 MiB，对照 301.06 MiB，上轮 300.39 MiB，未显示降低。普通文稿 347.73 → 314.15 MiB，降 33.58 MiB，其中 WebContent 189.92 → 160.21。代码层明确移除了状态栏到编辑器的导入链。普通阅读只注册数学渲染钩子，公式先加载 KaTeX 和样式，必要时才引入 MathJax。编辑器在第一次实际进入编辑或源码时加载，之后按会话保留状态。已导入模块不会因关页而从 WebView 自动卸载。

### 120 MB 的可行路径

- 同环境空白引擎 214.37 MiB，已高于整个应用预算。仅缩小前端分块不足以填平差距。最小外壳 231.74 MiB，首页到空壳差约 71 MiB。该差值是本轮可观测区间，不能承诺全部可回收。
- 先用约 3 至 5 个工程日，在真实 Wayland 和 X11 硬件上复测空壳、系统字体、GPU 进程、磁盘缓存以及插件逐项启停，逐一测量。保留原门槛和相同的进程树范围。
- 若同样超标，可用 2 至 4 周验证原生 GTK 文件列表与首次打开时创建 WebView。理论上最多绕过空白引擎的常驻成本，原生界面也要内存。需要把草稿索引、键盘和无障碍行为与 WebView 协调。若 120 MB 适用于关闭文稿后的状态，需另证安全销毁及重新创建视图。
- 全原生编辑和阅读涉及 Markdown、表格、图表、输入法、撤销和三平台辅助技术重建，按数人月以上规划。当前未迁移。成本和收益都是待验证的工程估计。

## 20 万行跳转

10,101,151 字节，10,000 节，SHA-256 为 f43bac0e6c9ef2cff85e37bfe5435117508610513b464f03a3d321414dd49f61。每组普通和跨段各 3 轮，每轮 180 个动画帧间隔。普通每帧 32 CSS 像素，跨段约全文 1/180。独立附加 90 帧才注入 MutationObserver、getBoundingClientRect 和 RAF 包装器。后三者统计正文子树变化和调用累计墙钟时间，不能相加当作 CPU 占比。逐帧记录在 linux/各组/scroll.json。

|组|普通 3 轮|中位|跨段 3 轮|中位|DOM|新增|移除|量尺寸 ms|帧回调 ms|
|---|---|---|---|---|---|---|---|---|---|
|before1|60.32 / 60.0 / 60.0|60.0|53.03 / 59.0 / 58.59|58.59|10419|7447|2884|204|559|
|v2a|57.62 / 60.16 / 60.32|60.16|48.47 / 42.61 / 55.92|48.47|10414|7447|2884|209|555|
|v3a|60.4 / 60.12 / 60.38|60.38|57.77 / 60.02 / 59.94|59.94|542|3973|1590|124|422|
|final1|60.18 / 60.02 / 60.16|60.16|60.02 / 60.02 / 60.34|60.02|542|3883|1576|122|373|
|before2|60.24 / 59.98 / 59.96|59.98|53.38 / 56.8 / 56.73|56.73|10419|7429|2872|197|554|
|final2|60.42 / 60.18 / 59.98|60.18|60.0 / 60.36 / 59.98|60.0|542|3883|1576|118|362|
|sealedScroll|60.5 / 60.44 / 60.3|60.44|59.96 / 60.22 / 60.42|60.22|542|3883|1576|121|380|

上轮跨段 41.13 / 46.96 / 45.17。改前本机 6 轮中位 56.77，2 轮低于 55。最终 6 轮中位 60.02，最慢一轮 59.98，均通过。分块优化单独运行的 v2a 仍有两轮明显掉帧。超过 512 个标题时按 64 个一组保留等高占位，保留焦点和当前标题所在组，键盘移动前同步挂载目标。大幅非重叠跳转减少正文两端额外创建量，普通连续滚动保留原缓冲。100 ms 大纲跟随和 50 ms 位置上报均保留。初始按钮 10,000 → 128，正文插入量约减半。只统计真实节点数会漏掉虚拟导航错误，因此计时结束后逐组检查全部下标与标题，另断言最后一节正文。结果只支持这份语料和测试环境。相同速度不代表每个间隔均匀，触控板手感与大量延迟媒体需另测。

## 首段、阅读就绪与查找

Apple M4，macOS 26.5.1 arm64，Node 22.20，生产资源、Playwright、模拟文件 IPC。before1 → probe1 → finalA → beforeB → finalB，之后单独复核 sealed。probe1 为中途构建，未计入最终总数。Chromium 在实际点击后取首段 Element Timing，再取全文和大纲可用时的动画帧。每档每批 5 次，下表单位 ms。

|批次|1 MB 首段|中位|10 MB 首段|中位|10 MB 就绪|中位|
|---|---|---|---|---|---|---|
|before1|73.8 / 75.5 / 93.6 / 92.9 / 72.1|75.5|352.8 / 334.9 / 338.9 / 329.3 / 337.8|337.8|1056.8 / 985.9 / 959.6 / 996.6 / 999.1|996.6|
|probe1|75.3 / 100 / 86.9 / 68.4 / 75.5|75.5|369 / 344.8 / 337.4 / 327.9 / 337.9|337.9|898.4 / 862.4 / 841.2 / 863.7 / 834|862.4|
|finalA|67 / 72.7 / 68.1 / 72 / 69.7|69.7|251.9 / 250.7 / 254.7 / 254.9 / 236.4|251.9|599.2 / 590.6 / 595.1 / 586 / 587|590.6|
|beforeB|87.8 / 84.9 / 86.5 / 84.5 / 87.2|86.5|271.7 / 287.4 / 267.2 / 268.8 / 267.4|268.8|727.6 / 750.4 / 726.6 / 723 / 731.2|727.6|
|finalB|70.8 / 75.3 / 72.9 / 71 / 75.3|72.9|253.1 / 250.7 / 254.3 / 90.4 / 247.9|250.7|623.4 / 612.5 / 603.1 / 632.9 / 603.7|612.5|
|sealed|81.2 / 68.9 / 67.9 / 71.4 / 69|69|271.7 / 267.5 / 256.1 / 248.5 / 252.5|256.1|646.7 / 636.7 / 618.2 / 609.6 / 624.8|624.8|

改前与最终各合并 10 次，1 MB 85.7 → 71.5，10 MB 308.35 → 251.3，10 MB 完整就绪 855.0 → 601.15。第一轮对应 76.7 / 248.4 / 727.5，第二轮 96.3 / 342.3 / 1020.2。前后单批存在明显自然波动，首段改善不可全部归于同一项改动。第一轮 10 MB 首段仍稍快。

查找口径保持原脚本。每批前五个无匹配查询计时，随后另测五个尾部匹配和一个高频查询，原始 11 个请求及计数见 perf/批次/search-引擎.json。动画帧和计数完成分别以 ms 记录。

|批次|引擎|n|首个响应帧|中位|完整结果|中位|
|---|---|---|---|---|---|---|
|before1|chromium|5|13.9 / 13.3 / 13 / 13 / 13.1|13.1|29 / 24.9 / 22.6 / 22.5 / 23.6|23.6|
|before1|webkit|5|21 / 13 / 12 / 19 / 24|19|42 / 29 / 26 / 25 / 25|26|
|probe1|chromium|5|7.2 / 13 / 12.9 / 18.9 / 13|13|27.2 / 21.1 / 21.4 / 18.6 / 19.6|21.1|
|probe1|webkit|5|15 / 13 / 22 / 12 / 12|13|39 / 33 / 22 / 25 / 27|27|
|finalA|chromium|5|1.2 / 15.7 / 13.5 / 19.2 / 13.5|13.5|19.2 / 15.4 / 23.8 / 22.6 / 22.6|22.6|
|finalA|webkit|5|21 / 13 / 12 / 17 / 22|17|30 / 22 / 17 / 17 / 22|22|
|beforeB|chromium|5|0.9 / 13.2 / 13.2 / 13.4 / 13.1|13.2|19 / 20.4 / 20 / 20.8 / 20.8|20.4|
|beforeB|webkit|5|13 / 13 / 19 / 18 / 22|18|31 / 21 / 25 / 24 / 22|24|
|finalB|chromium|5|0.9 / 13.6 / 19.1 / 13.4 / 19.3|13.6|18.3 / 22.2 / 22.7 / 22.6 / 22.5|22.5|
|finalB|webkit|5|15 / 14 / 19 / 19 / 18|18|28 / 26 / 24 / 25 / 23|25|
|sealed|chromium|5|1 / 13.4 / 13.5 / 19.5 / 19.4|13.5|18.3 / 21.9 / 22.2 / 22.7 / 22.6|22.2|
|sealed|webkit|5|14 / 20 / 19 / 25 / 24|20|29 / 24 / 25 / 25 / 24|25|

每引擎合并 10 个无匹配查询，Chromium 13.15 / 21.65 → 13.55 / 22.55，WebKit 18.5 / 25 → 17.5 / 23.5。相较第二轮 Chromium 的 7.4 / 23.5 和 WebKit 的 19 / 24，Chromium 首帧仍偏慢。每个引擎都要在 50,000 结果中反向到最后一节。

## 编辑与历史保留

四稿依次为 1、5、10、20 MiB，不同正文标记，Chromium 通过键盘逐稿各 25 次独立加粗、各 25 次逐步撤销并检查文本。用时含自动化往返，撤销含每步读回。单位 ms。最后两列是两次 CDP 主动 GC 后 JS 堆 MiB，未把它当成浏览器 RSS。

|批次|每稿 25 次格式|合计|每稿 25 次撤销|合计|格式后堆|撤销后堆|
|---|---|---|---|---|---|---|
|before1|447.33 / 969.57 / 1883.76 / 3914.92|7215.6|663.39 / 940.05 / 1870.99 / 3961.51|7435.9|155.44|287.99|
|probe1|447.96 / 944.97 / 1859.63 / 3164.03|6416.6|607.7 / 919.66 / 1633.13 / 3590.59|6751.1|391.16|581.6|
|finalA|326.94 / 613.91 / 1167.46 / 2420.41|4528.7|459.93 / 741.86 / 1381.1 / 2543.06|5125.9|151.11|396.31|
|beforeB|172.01 / 684.05 / 1304.58 / 3015.53|5176.2|406.71 / 726.32 / 1333.04 / 2932.07|5398.1|175.05|185.82|
|finalB|324.56 / 596.27 / 1161.55 / 2491.64|4574.0|380.59 / 731.02 / 1343.03 / 2631.23|5085.9|218.37|448.57|
|sealed|273.79 / 601.49 / 1131.58 / 2657.92|4664.8|452.47 / 725.14 / 1348.9 / 2687.49|5214.0|150.78|269.11|

改前和最终各两批合计耗时的中位，格式约 6196 → 4551 ms，撤销约 6417 → 5106 ms。普通格式命令只读选中行及相邻边界，编辑回写先比较已报告文本，减少重复扁平化。最终撤销后堆 396.31、448.57 MiB，高于改前 287.99、185.82，且中途候选曾达 581.60。速度改善和驻留内存风险同时存在。没有丢弃仍打开的历史。需用分配采样区分撤销、重做、解析树、切片、异步持久化任务和引擎缓存，现有证据不足以宣布泄漏或排除泄漏。

## 原生长时间运行

每轮 12 份真实文件，1 / 5 / 10 / 20 MiB 重复三次，正文按序号区分。加载 4、8、12 份后采样，来回切换三态，关至第一份再等 60 秒。每阶段一个观测点。进一步从首页反复重新打开 1 MiB 稿件、编辑、撤销和关闭。每四次一采样，末尾再等 60 秒。前次脚本按最近顺序误选第 12 份并中止，保留已取得的全部点，新脚本按文件名和正文标记双重核对。

|组|阶段|秒|PSS|RSS|DOM|
|---|---|---|---|---|---|
|tabsBefore|start|2.7|366.71|527.39|197|
|tabsBefore|loaded-4|9.3|560.28|721.03|197|
|tabsBefore|loaded-8|15.4|465.41|628.2|197|
|tabsBefore|loaded-12|21.1|711.44|874.3|197|
|tabsBefore|revisited|29.1|575.19|740.46|219|
|tabsBefore|only-first|31.2|586.92|752.18|125|
|tabsBefore|only-first-60s|93.3|577.9|743.17|125|
|tabsFinal|start|2.4|324.23|485.04|192|
|tabsFinal|loaded-4|8.1|568.12|728.99|192|
|tabsFinal|loaded-8|13.9|653.43|816.23|192|
|tabsFinal|loaded-12|19.7|491.63|654.61|192|
|tabsFinal|revisited|26.9|549.44|713.48|217|
|tabsFinal|only-first|29.0|563.11|727.15|123|
|tabsFinal|only-first-60s|91.0|554.06|718.11|123|
|tabsFinal|home|93.2|560.96|725.0|375|
|tabsLong|start|2.4|322.24|482.75|192|
|tabsLong|loaded-4|8.2|562.54|723.11|192|
|tabsLong|loaded-8|14.1|645.84|808.45|192|
|tabsLong|loaded-12|19.8|587.0|749.68|192|
|tabsLong|revisited|26.8|548.24|711.98|217|
|tabsLong|only-first|29.0|562.92|726.66|123|
|tabsLong|only-first-60s|91.0|553.44|717.18|123|
|tabsLong|home|93.3|559.82|723.56|375|
|tabsLong|reopened-4|104.3|783.83|947.57|375|
|tabsLong|reopened-8|117.1|1028.67|1192.41|375|
|tabsLong|reopened-12|130.1|440.74|604.48|375|
|tabsLong|reopened-16|143.1|504.44|668.18|375|
|tabsLong|reopened-20|156.0|453.43|617.18|375|
|tabsLong|reopened-24|169.0|458.92|622.66|375|
|tabsLong|home-60s|233.0|458.34|622.08|375|

### 浏览器跨标签压力

macOS 生产前端，独立浏览器上下文。每引擎每档各一个过程，包含跨稿选择、编辑、撤销、关闭重开和只剩一稿再等 5 秒。原始记录见 perf/pressure。浏览器进程 RSS 存在共享页重复计算。WebKit 无 CDP 堆指标。

|引擎|标签|阶段|堆 MiB|进程 RSS MiB|DOM|
|---|---|---|---|---|---|
|chromium|4|initialMemory|66.7|505.8|1696|
|chromium|4|afterWarmRead|191.2|802.2|236|
|chromium|4|afterEditAndUndo|186.5|755.2|226|
|chromium|4|afterCloseAndReopen|117.0|683.8|227|
|chromium|4|onlyFirstRemains|44.8|602.0|208|
|chromium|8|initialMemory|66.7|515.0|1720|
|chromium|8|afterWarmRead|217.2|887.1|264|
|chromium|8|afterEditAndUndo|253.6|904.6|250|
|chromium|8|afterCloseAndReopen|225.1|879.1|251|
|chromium|8|onlyFirstRemains|45.1|684.9|208|
|chromium|12|initialMemory|66.4|510.8|1732|
|chromium|12|afterWarmRead|324.1|1141.0|289|
|chromium|12|afterEditAndUndo|319.5|1078.7|272|
|chromium|12|afterCloseAndReopen|291.1|1048.0|272|
|chromium|12|onlyFirstRemains|45.5|788.2|208|
|webkit|4|initialMemory|不可得|113.9|1698|
|webkit|4|afterWarmRead|不可得|115.3|236|
|webkit|4|afterEditAndUndo|不可得|115.6|226|
|webkit|4|afterCloseAndReopen|不可得|115.6|227|
|webkit|4|onlyFirstRemains|不可得|115.7|208|
|webkit|8|initialMemory|不可得|116.5|1722|
|webkit|8|afterWarmRead|不可得|108.6|264|
|webkit|8|afterEditAndUndo|不可得|109.5|250|
|webkit|8|afterCloseAndReopen|不可得|108.2|251|
|webkit|8|onlyFirstRemains|不可得|108.4|208|
|webkit|12|initialMemory|不可得|110.7|1734|
|webkit|12|afterWarmRead|不可得|110.9|289|
|webkit|12|afterEditAndUndo|不可得|100.9|272|
|webkit|12|afterCloseAndReopen|不可得|100.6|272|
|webkit|12|onlyFirstRemains|不可得|101.0|208|

## 最后一次图表与焦点改动后的独立复核

完整交错组结束后又修改了 SVG 标签与模态修饰键归属。使用同一环境单独追加 sealed 构建，以下结果均保留在上述表中，未混入原始前后交错统计。

- Linux 三轮首页 PSS 中位 302.48 MiB，普通稿 309.78 MiB。三轮跨段为 59.96、60.22、60.42，均超过 55。
- 首段 1 MB 69 ms，10 MB 256.1 ms，全文就绪 624.8 ms，均为 n=5 中位。最终独立批 100 次格式和撤销后堆 150.78 和 269.11 MiB。跨批波动大，主对照的高值仍需排查。
- 本轮最长真实操作为 Linux 233 秒，24 次重新打开、输入、撤销和关闭。第 8 次回到首页时 1028.67 MiB，第 12 次降至 440.74，末次静置 60 秒为 458.34。内容与 DOM 回落不等于物理内存立即释放。macOS WebKit 的进程 RSS 仅含自动化工具可追踪的子进程，不能视为完整 WebContent 占用。


## 体验与界面

每引擎 48 张矩阵截图。包含 320 CSS 像素、520 × 420、800 × 600、1120 × 800、1440 × 900、1920 × 1080、DPR 2、中英文与明暗主题。全套覆盖这些组合，个别模态和编辑界面集中在 1120 × 800。前后对照来自同一机器的生产资源，恢复场景包含两个真实浏览器窗口与模拟文稿 IPC。

新增第 512 节切换验证。1,024 节正文按 End、Home、方向键和筛选跳转，修改含公式与长代码的标题并切回，再将窗口从 1120 × 800 放大到 1440 × 900。Chromium 标题距离阅读区顶部 24 → 103 → 118 px，WebKit 25 → 103 → 119 px。定位仍在同一节，分别移动 79、78 px，窗口变化后再移动 15、16 px。不能据此称为像素级无误差。

打开前后对照及生产画廊（`round3/index.html#photos`）

## 真实导出与检查

使用本机 Typst 0.15.1 和随包字体，生产界面生成 HTML 和 Typst，测试夹具接住保存内容。六份 PDF 共 16 页，用 pdfinfo、pdftotext -layout、pdftoppm 检查并目视核对每页。文字验证针对 Poppler 提取，未逐一验证系统剪贴板。离线使用已缓存的编译器，首次没有缓存时仍依赖引擎获取或打印回退。

|样张|逐页结果|
|---|---|
|中文技术文档|第 1 页表格、柱图、公式完整。页底引导句与代码分开。第 2 页代码、三节点流程和清单完整，留白偏多。|
|中文研报|第 1 页含表格、公式、柱图和短代码。第 2 页标题随段落和流程图一起显示，页码正常。|
|英文论文|第 1 页使用英文语言设置和拉丁衬线，三条观测记录、图表和代码完整。第 2 页流程方向和清单顺序正确。|
|英文信纸|两页暖纸底色一致。第 1 页有代码块与公式，第 2 页保留流程图和结束段，未出现空白页。|
|复杂图表|第 1 页验证两行中英标签、分支流程、时序和甘特图。时间轴字偏小，边标签与连接线间距偏紧。第 2 页核对多系列图例、坐标轴、双系列及尾标。|
|长度压力|第 1 页 R001–034，第 2 页 R035–071，第 3 页 R072–088，三页均有表头。第 3 页另含长 ASCII、数学与缺图、坏图回退。第 4 页 Unicode 长标识符及代码 001–042，第 5 页 043–090，第 6 页 091–136 和终止标记。|

多行标签最初因 Mermaid 输出裸 br 导致严格 XML 解析失败。现在规范化裸换行，纯文本行分别定位，单行维持原 SVG 结构。复杂四图均有 HTML 和 Typst 静态图，原始 Markdown 随样张提供。长代码排版有可见折行，忽略排版空白后 ASCII 和 Unicode 的结束标记及全部字符连续，提取结果没有新增 U+200B。End 标记、全部行号和重复表头有脚本断言。候补字体 Source Han、Microsoft YaHei 等在本机缺失的警告保留。超宽多列表格、跨页超大图、所有标题与孤行组合、无缓存离线首次导出仍待测。


中文 HTML（`round3/output/checked/zh-CN-technical.html`）　英文 HTML（`round3/output/checked/en-US-technical.html`）

- charts 共 2 页　PDF（`round3/output/checked/complex/charts.pdf`）　TYP（`round3/output/checked/complex/charts.typ`）　HTML（`round3/output/checked/complex/charts.html`）　MD（`round3/output/checked/complex/charts.md`）　TXT（`round3/output/checked/complex/charts.txt`）
- en-US-letter 共 2 页　PDF（`round3/output/checked/en-US-letter.pdf`）　TYP（`round3/output/checked/en-US-letter.typ`）　TXT（`round3/output/checked/en-US-letter.txt`）
- en-US-paper 共 2 页　PDF（`round3/output/checked/en-US-paper.pdf`）　TYP（`round3/output/checked/en-US-paper.typ`）　TXT（`round3/output/checked/en-US-paper.txt`）
- length 共 6 页　PDF（`round3/output/checked/length/length.pdf`）　TYP（`round3/output/checked/length/length.typ`）　MD（`round3/output/checked/length/length.md`）　TXT（`round3/output/checked/length/length.txt`）
- zh-CN-report 共 2 页　PDF（`round3/output/checked/zh-CN-report.pdf`）　TYP（`round3/output/checked/zh-CN-report.typ`）　TXT（`round3/output/checked/zh-CN-report.txt`）
- zh-CN-technical 共 2 页　PDF（`round3/output/checked/zh-CN-technical.pdf`）　TYP（`round3/output/checked/zh-CN-technical.typ`）　HTML（`round3/output/checked/zh-CN-technical.html`）　TXT（`round3/output/checked/zh-CN-technical.txt`）

## 工程与验收

前端 3,575 项、Rust 工作区 366 项、性能脚本 150 项，md-typst 独立 66 项已计入 Rust。令牌规范 46/46。原有断言保留。恢复专项增加多行图表后 Chromium 19 项，WebKit 18 项。完整生产构建 143 个文件、约 10.85 MB、0 个发布映射文件。资源大小以日志为准。前端入口与懒加载、Rust 格式与 Clippy、依赖许可证和私有数据检查均有记录。

源码快照使用单独的 Git 索引导出。离线冻结锁文件安装，构建前刻意执行体积门禁并确认拒绝。两份 dist 逐文件一致。快照初次工具验证缺 Git 元数据，重试时指定原仓库对象库、隔离工作树和独立索引。此操作不改原工作区索引。源码交付以 HEAD 为基准，包含前两轮未提交工程改动。既有独立历史证据和根目录无关 SVG 原样保留，不塞入源码补丁。

保留的失败包括旧稿误清、只读保存绕过、多选区只改一处、早期加载、Clippy、模态键位规则、缺 Git 元数据、官网导出前缺报告链接、WebKit 离线模式拦截本地导航、最近文稿顺序假设、早期多行标签回退及单行 SVG 兼容回归。网页改用阻断全部 HTTP(S) 的 file 访问测试。Debian 包比较的首轮差异经逐字节核对仅为 Tauri 把包格式标记 UNK 改成 DEB。复验按这三个明确字节变换后全文件严格比较。保留相应日志，未放宽原有性能标准。

CI 增加两个引擎的按需加载和版本恢复检查。README、双语使用指南、网页、路线图、发行草稿和检查清单已更新。新增测试位于 apps/desktop/tests。浏览器夹具支持 MB_DIST 切换生产目录。源代码中保留文稿导航与保存的会话边界，将编辑、数学绘制、模态焦点与输出校验放到对应模块。

### 系统界面与可达性

- macOS 26.5.1，Apple M4。隔离标识和临时 ad-hoc QA 包，Retina 2×。真实拼音 nihao 产生“你好”，Cmd+S 读回一致，已恢复输入源。Cmd+Q 取消、保留、重启恢复和保存退出通过。另以 AX 选择 PDF → 系统打印，见 打印接口记录（`round3/logs/print-ax.log`）。首轮检查只找中文按钮而报告 false，实际系统面板为英文，AXSheet 下可见 Cancel、PDF、Print，已按 Esc 退出。未向打印机发任务。验证了文件关联声明，未更改系统默认文件关联。原生多窗口、真实拖入与安装跨版本链路未完整覆盖。
- Linux Debian 13.7 ARM64。原生 release、WebKitGTK、Xvfb，deb 与 AppImage 均已构建。deb 依赖宿主 WebKitGTK。隔离 dpkg 根目录使用现有系统依赖状态的副本，安装旧包、替换本轮包、回装旧包、卸载。双方均为 0.1.0。独立根缺少系统包的文件清单警告保留。没有证明跨版本迁移或干净操作系统完整安装。AppImage 大小和系统依赖另核，不与 deb 同口径。未验证 Linux x86_64、物理桌面、拼音与 Orca。
- Windows 发现远程桌面客户端，未发现可用来启动的 Windows 客户系统或本机 WebView2。x86_64-pc-windows-gnu 的 md-fs 含测试交叉检查通过。完整桌面壳检查因缺少 MinGW GCC 停在 ring 依赖。无 Windows 实机结论。保留 只读预检（`round3/handoff/windows-check.ps1`） 和 验收用例（`round3/handoff/windows-acceptance.md`）。
- 浏览器自动化在两个引擎分别核对模态 Tab、Shift+Tab、关闭返回及 WebKit Option+Tab。被测对话框没有再落到 BODY。未全局改写系统键盘偏好。320 px 重排与 DPR 2 不能替代真实 400% 放大。系统级 VoiceOver、讲述人、Orca 朗读和所有强制色语义仍待人工验收。

### 测量批次

主交错组使用加入长代码、输出保护和选区改进后的生产资源。后续针对打印图表补充多行标签，恢复单行输出，并把模态修饰键汇入快捷键模块。最终源在隔离目录重新构建并逐文件比较，追加 sealed 组复测。前一批数据原样保留。跨标签持续运行 233 秒，末次回到首页等待 60 秒仍有 458.34 MiB，比该进程初次采样高 136.10 MiB。不能当作整日稳定性证明。

最终 ARM64 deb 为 12,150,774 字节，依赖系统 WebKitGTK。AppImage 为 113,814,024 字节，约 108.54 MiB，含 libwebkit2gtk，在隔离容器解包后通过 AppRun 启动并观察到主进程和两个 WebKit 子进程。缺少 xwininfo，未据此判定窗口内容或 FUSE 直接挂载成功。AppImage 超出 15 MB 体积目标。详见 启动日志（`round3/logs/appimage-run.log`） 与 包替换记录（`round3/logs/seal-bundle.log`）。


|日志|结果|命令|
|---|---|---|
|accept-check（`round3/logs/accept-check.log`）|通过|pnpm check|
|accept-test（`round3/logs/accept-test.log`）|通过|pnpm test|
|accept-packaging（`round3/logs/accept-packaging.log`）|通过|pnpm test:packaging|
|accept-privacy（`round3/logs/accept-privacy.log`）|通过|pnpm check:privacy|
|accept-version（`round3/logs/accept-version.log`）|通过|pnpm check:release-version|
|accept-licenses（`round3/logs/accept-licenses.log`）|通过|pnpm licenses:js|
|accept-lazy（`round3/logs/accept-lazy.log`）|通过|pnpm chunks:check|
|accept-size（`round3/logs/accept-size.log`）|通过|pnpm perf:size --require-dist|
|accept-perftest（`round3/logs/accept-perftest.log`）|通过|pnpm test:perf|
|accept-fmt（`round3/logs/accept-fmt.log`）|通过|cargo fmt --all --check|
|accept-clippy（`round3/logs/accept-clippy.log`）|通过|cargo clippy --locked --workspace --all-targets -- -D warnings|
|accept-rust（`round3/logs/accept-rust.log`）|通过|cargo test --locked --workspace --offline|
|accept-typst（`round3/logs/accept-typst.log`）|通过|cargo test --locked -p md-typst --offline|
|accept-deny（`round3/logs/accept-deny.log`）|通过|cargo deny --offline check|
|accept-smoke（`round3/logs/accept-smoke.log`）|通过|pnpm test:ui:smoke|
|accept-chromium-lazy（`round3/logs/accept-chromium-lazy.log`）|通过|node apps/desktop/tests/lazy-reading.mjs chromium|
|accept-chromium-r3（`round3/logs/accept-chromium-r3.log`）|通过|node apps/desktop/tests/round3.mjs chromium|
|accept-chromium-reference（`round3/logs/accept-chromium-reference.log`）|通过|env MB_DIST=$E/before MB_REFERENCE=1 MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/reference2 node apps/desktop/tests/round3.mjs chromium|
|accept-chromium-visual（`round3/logs/accept-chromium-visual.log`）|通过|env MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/visual node apps/desktop/tests/visual-round2.mjs chromium|
|accept-chromium-navigation（`round3/logs/accept-chromium-navigation.log`）|通过|node apps/desktop/tests/round3-navigation.mjs chromium|
|accept-webkit-lazy（`round3/logs/accept-webkit-lazy.log`）|通过|node apps/desktop/tests/lazy-reading.mjs webkit|
|accept-webkit-r3（`round3/logs/accept-webkit-r3.log`）|通过|node apps/desktop/tests/round3.mjs webkit|
|accept-webkit-reference（`round3/logs/accept-webkit-reference.log`）|通过|env MB_DIST=$E/before MB_REFERENCE=1 MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/reference2 node apps/desktop/tests/round3.mjs webkit|
|accept-webkit-visual（`round3/logs/accept-webkit-visual.log`）|通过|env MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/visual node apps/desktop/tests/visual-round2.mjs webkit|
|accept-webkit-navigation（`round3/logs/accept-webkit-navigation.log`）|通过|node apps/desktop/tests/round3-navigation.mjs webkit|
|accept-gallery（`round3/logs/accept-gallery.log`）|通过|sh $E/scripts/gallery.sh|
|accept-length（`round3/logs/accept-length.log`）|通过|sh $E/scripts/length.sh|
|accept-complex（`round3/logs/accept-complex.log`）|通过|sh $E/scripts/complex.sh|
|seal-build（`round3/logs/seal-build.log`）|通过|pnpm build:desktop|
|seal-check（`round3/logs/seal-check.log`）|通过|pnpm check|
|seal-linux-build（`round3/logs/seal-linux-build.log`）|通过|sh $E/scripts/linux-build.sh sealed|
|seal-bundle（`round3/logs/seal-bundle.log`）|通过|sh $E/scripts/seal-bundle.sh|
|seal-mac（`round3/logs/seal-mac.log`）|通过|sh $E/scripts/seal-mac.sh|
|seal-test（`round3/logs/seal-test.log`）|通过|pnpm test|
|seal-tools（`round3/logs/seal-tools.log`）|通过|pnpm test:tools|
|seal-chunks（`round3/logs/seal-chunks.log`）|通过|pnpm chunks:check|
|seal-size（`round3/logs/seal-size.log`）|通过|pnpm perf:size --require-dist|
|seal-smoke（`round3/logs/seal-smoke.log`）|通过|pnpm test:ui:smoke|
|seal-recovery（`round3/logs/seal-recovery.log`）|通过|pnpm test:ui:recovery|
|seal-lazy-chromium（`round3/logs/seal-lazy-chromium.log`）|通过|node apps/desktop/tests/lazy-reading.mjs chromium|
|seal-round3-chromium（`round3/logs/seal-round3-chromium.log`）|通过|node apps/desktop/tests/round3.mjs chromium|
|seal-navigation-chromium（`round3/logs/seal-navigation-chromium.log`）|通过|node apps/desktop/tests/round3-navigation.mjs chromium|
|seal-visual-chromium（`round3/logs/seal-visual-chromium.log`）|通过|env MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/checked node apps/desktop/tests/visual-round2.mjs chromium|
|seal-lazy-webkit（`round3/logs/seal-lazy-webkit.log`）|通过|node apps/desktop/tests/lazy-reading.mjs webkit|
|seal-round3-webkit（`round3/logs/seal-round3-webkit.log`）|通过|node apps/desktop/tests/round3.mjs webkit|
|seal-navigation-webkit（`round3/logs/seal-navigation-webkit.log`）|通过|node apps/desktop/tests/round3-navigation.mjs webkit|
|seal-visual-webkit（`round3/logs/seal-visual-webkit.log`）|通过|env MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR=$E/ui/checked node apps/desktop/tests/visual-round2.mjs webkit|
|seal-gallery（`round3/logs/seal-gallery.log`）|通过|sh $E/scripts/gallery.sh|
|seal-length（`round3/logs/seal-length.log`）|通过|sh $E/scripts/length.sh|
|seal-complex（`round3/logs/seal-complex.log`）|通过|sh $E/scripts/complex.sh|
|snap-install（`round3/logs/snap-install.log`）|通过|pnpm install --offline --frozen-lockfile|
|snap-missing-dist（`round3/logs/snap-missing-dist.log`）|预期拒绝|env CI=true pnpm perf:size --require-dist|
|snap-tokens（`round3/logs/snap-tokens.log`）|通过|pnpm tokens|
|snap-check（`round3/logs/snap-check.log`）|通过|pnpm check|
|snap-build（`round3/logs/snap-build.log`）|通过|pnpm build:desktop|
|snap-compare（`round3/logs/snap-compare.log`）|通过|diff -rq $ROOT/apps/desktop/dist apps/desktop/dist|
|snap-lazy（`round3/logs/snap-lazy.log`）|通过|pnpm chunks:check|
|snap-size（`round3/logs/snap-size.log`）|通过|pnpm perf:size --require-dist|
|snap-test（`round3/logs/snap-test.log`）|通过|pnpm test|
|snap-perftest（`round3/logs/snap-perftest.log`）|通过|pnpm test:perf|
|snap-recovery（`round3/logs/snap-recovery.log`）|通过|pnpm test:ui:recovery|
|snap-metadata（`round3/logs/snap-metadata.log`）|通过|cargo metadata --locked --offline --no-deps|
|snap-rust（`round3/logs/snap-rust.log`）|通过|cargo test --offline --locked --workspace -j 3|
|guide2（`round3/logs/guide2.log`）|通过|uv run --offline --with-requirements tools/requirements-docs.txt python docs/site/build-guides.py|
|site2（`round3/logs/site2.log`）|通过|node $E/scripts/site2.mjs|
|snap-tools2（`round3/logs/snap-tools2.log`）|通过|pnpm test:tools|
|win-core（`round3/logs/win-core.log`）|通过|cargo check -p md-fs --tests --locked --offline --target x86_64-pc-windows-gnu|
|win-shell（`round3/logs/win-shell.log`）|需复查|cargo check -p markdownbuddy-desktop --locked --offline --target x86_64-pc-windows-gnu -j 3|
|image（`round3/logs/image.log`）|通过|sh $E/scripts/image.sh|
|scroll-final（`round3/logs/scroll-final.log`）|通过|node apps/desktop/tests/scroll.mjs $E/perf/scroll|
|regression-final（`round3/logs/regression-final.log`）|通过|pnpm perf:regression|
|multitab-chromium（`round3/logs/multitab-chromium.log`）|通过|node apps/desktop/tests/multitab-pressure.mjs chromium|
|multitab-webkit（`round3/logs/multitab-webkit.log`）|通过|node apps/desktop/tests/multitab-pressure.mjs webkit|
|last-size（`round3/logs/last-size.log`）|通过|pnpm perf:size --require-dist|
|last-compare（`round3/logs/last-compare.log`）|通过|diff -rq $ROOT/apps/desktop/dist $E/clean3/apps/desktop/dist|
|last-image（`round3/logs/last-image.log`）|通过|sh $E/scripts/image.sh|
|last-fs（`round3/logs/last-fs.log`）|通过|sh $E/scripts/finalfs.sh|
|last-scroll（`round3/logs/last-scroll.log`）|通过|sh $E/scripts/linux.sh sealedScroll sealed apps/desktop/tests/linux-reading.py|
|last-idle（`round3/logs/last-idle.log`）|通过|sh $E/scripts/linux.sh sealedIdle sealed $E/scripts/idle.py idle|
|last-regression（`round3/logs/last-regression.log`）|通过|pnpm perf:regression|
|sealed-first（`round3/logs/sealed-first.log`）|通过|node apps/desktop/tests/first-screen.mjs $E/perf/sealed|
|sealed-find-chromium（`round3/logs/sealed-find-chromium.log`）|通过|node apps/desktop/tests/find-latency.mjs chromium|
|sealed-find-webkit（`round3/logs/sealed-find-webkit.log`）|通过|node apps/desktop/tests/find-latency.mjs webkit|
|sealed-history（`round3/logs/sealed-history.log`）|通过|node apps/desktop/tests/history-pressure.mjs chromium|

## 十一项评分

分数反映用户风险和可验证的场景覆盖。各项独立判断，不使用平均分替代发布门槛。

|维度|第二轮|第三轮|变化|已验证的改进|扣分依据与差距|
|---|---|---|---|---|---|
|数据可靠性|84|88|+4|版本选择、同事务移交、权限复查与目标冲突保护。|真实断电、同步盘、非配合写入竞态和 Windows 锁尚未闭合。|
|编辑体验|81|84|+3|多选区单组撤销、嵌套编号、试写单元格可编辑。|超大稿历史内存高，复杂结构保护和平台 IME 仍需更多样本。|
|阅读体验|84|87|+3|大纲窗口化，长文就绪加快，普通阅读少加载分块。|复杂媒体回填、真实触控板和极窄大纲仍需长期验证。|
|UI/UX 品质|82|84|+2|恢复差异、选中版本、表格视图提示及键盘回焦。|窄窗恢复区占用明显，首页与正式表格仍有不同操作范围。|
|品牌辨识度|87|87|+0|保留自有湖景、暖纸与陶红标识。|未做独立品牌识别研究，系统级图标与官网素材仍需跨平台确认。|
|性能表现|60|69|+9|跨段六轮通过，无公式阅读占用降低，首屏和编辑耗时缩短。|首页 302.47 MiB，撤销后 JS 堆高于同机改前，查找首帧改善有限。|
|导出品质|79|83|+4|长代码分段、英文模板与导出目标校验。|复杂图形可读性、复制换行、打印与离线首次导出有边界。|
|工程架构|82|85|+3|阅读和编辑分块，统一输出校验，专项测试入库。|状态层仍集中，异步取消与内存诊断需要更细观测。|
|跨平台兼容性|64|66|+2|Linux ARM64 原生、macOS 隔离包和 Windows 预检准备。|未覆盖实际 Windows、Linux x86_64、各平台签名安装升级。|
|辅助功能|66|71|+5|模态正反向 Tab、焦点返回、跨组导航和版本选择语义。|浏览器模拟无法证明系统 400% 放大、VoiceOver、讲述人和 Orca 完整任务流。|
|正式发布成熟度|54|58|+4|隔离重建、故障注入、测试材料与发行草稿。|硬预算和历史内存仍未关闭，完整系统矩阵及签发链路不足。|

## 最短发布路径

1. 先以候选包在 Windows WebView2、macOS 与 Linux 两个架构重复数据保护用例。补齐断电、云盘、ACL、中文输入、文件关联、拖入、读屏、系统放大、打印取消和出纸。遇到丢稿或静默覆盖立即停止发行评估。
2. 在真实 Linux 桌面复测空白引擎和 release，保留 120 MB 门槛。用分配采样对照历史、关闭回落及反复重开。若引擎下限仍超标，再单独评估原生首页原型和迁移成本。
3. 用可签发候选完成 Windows 安装与卸载、macOS 签名和公证、Linux 包依赖、上版升级、失败恢复及数据兼容回滚。在独立授权后才开展签发。确认 CI、许可证、资源、更新源和截图来自同一候选，再作发布判断。

## 交付

离线验收报告（`round3/index.html`） · 证据索引（`round3/evidence.tsv`） · 差异补丁（`round3/delivery.patch`） · 变动清单（`round3/delivery-manifest.tsv`） · 新增文件（`round3/new-files.tsv`） · 截图绝对路径（`round3/screenshots.txt`） · Windows 验收（`round3/handoff/windows-acceptance.md`） · 完整性摘要（`round3/SHA256SUMS`）
