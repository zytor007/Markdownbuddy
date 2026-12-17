# MarkdownBuddy 0.1.0 第二轮整改与发布验收

2026 年 12 月 16 日 · 上海时间 · main · 基准提交 `8a8a7f9` · 含未提交修改的本地工作区

**发布判断为暂缓正式发布，适合内部试用。** 首页试写有了本地恢复入口，重新打开同一路径的文稿不会再收到旧会话的保存结果，Typst 和 PDF 样张已能直接呈现两种静态图。Linux 空闲进程树仍超过 120 MB，连续跨段跳转未能稳定达到 55 次/秒。Windows 实机、系统辅助功能以及签名候选的跨版本更新与回滚还没有通过本轮验收。

离线图文报告（`round2/index.html`） · 本轮证据清单（`round2/evidence.tsv`） · 截图绝对路径（`round2/screenshots.txt`） · 导出样张（`round2/output/bound/`） · 本地检查原始结果（`round2/logs/bound.tsv`）

## 01 原有十五项的最新状态

原始范围内有 **12 项本地通过、3 项部分通过**。本地通过只覆盖本表描述的操作。正式发行还需要单独满足性能与平台条件。上轮文件保持原样，本轮没有提交、推送、打标签、生产签名、上传安装包或触发发布。

|编号|问题|结论|本轮核验与边界|
|---|---|---|---|
|01|关闭与退出|本地通过|接替稿读失败时保留原标签。脏稿可取消退出，新会话不会被前次保存结果标为已保存。|
|02|试写另存|本地通过|取消、目标重名、写入错误、创建成功后读回失败均保留输入。补充本地恢复、另存、丢弃及重载检查。|
|03|后台保存|本地通过|等待、失败、重试与外部冲突绑定到所属标签，继续输入仍为未保存。|
|04|标签连续性|本地通过|两引擎覆盖不同内容的 4、8、12 标签和跨稿撤销、选区、关页重开。原生占用仍高。|
|05|三态定位|本地通过|验证第 80 节、首尾、迟到的图片及表格、公式、代码附近切换。字号变化与改名前后组合未穷举。|
|06|阅读记忆|本地通过|路径独立恢复，首次打开从头开始，关最后一页与近期文件状态有测试。|
|07|格式无损|本地通过|嵌套、混合标记、转义、链接、多行和中文标点有回归。追加跨标签逐步撤销。|
|08|长文查找|本地通过|超过 200 个命中仍可向后导航，能反向到 50,000，组合输入和异步过期请求有保护。|
|09|构建门禁|本地通过|无 dist 时体积检查按预期失败，构建后通过。独立 md-typst、懒加载和浏览器专项保留。远端 CI 待验。|
|10|首页与文稿|部分通过|可按表头排序、切换表图、定位数字和撤销，试写缺少完整表格筛选、列显隐与持久化图表工作流。|
|11|回访首页|本地通过|最近稿件仍优先。520 × 420 有历史时试写恢复区可见，320 像素下三个操作可到达。|
|12|上下文命令|本地通过|格式命令和阅读大纲键区分上下文，快捷键与按钮另存建议一致，原稿的脏状态保留。|
|13|导出与打印|部分通过|HTML、Typst、PDF 有两种静态图实物，补测跨页表头和超长代码。复杂图、系统打印、故障卷待验。|
|14|品牌与辅助功能|部分通过|保留湖景、暖纸、陶红标识与深色排版，检查 DPR 2、键盘、减少动态效果和强制颜色。完整系统读屏与 400% 放大待验。|
|15|工程归属|本地通过|草稿、标签、导航、图表快照分工明确，隔离快照可安装、构建和测试。全局样式和状态编排仍有整理空间。|

## 02 新问题与数据可靠性

### 从复现到修复

|行为|触发方式与影响|处理与复验|
|---|---|---|
|试写只保存在窗口中|修改数字或源码，重载后找不到输入|复用 IndexedDB，试写按语言和窗口隔离。Chromium 真实渲染进程崩溃后恢复，WebKit 以重载及关页重开验证。|
|恢复入口被折叠|回访首页有近期文件时看不到恢复或仍出现旧副本|存在恢复记录时自动展开。新输入废止旧提示，撤销不会让过期提示回来。新增双引擎回归。|
|退出时丢弃行为含混|放弃试写后旧记录有机会在下次出现|分开保留和丢弃。等待清理完成后关窗，重新载入核对数据表和提示。|
|旧保存回执跨会话|保存等待时关闭、重新打开相同路径，旧任务更新新文稿|每次载入分配文稿会话标识。完成时同时比较路径和会话，磁盘变化交给外部变更核对。|
|另存默认名不一致|快捷键仍弹出「未命名.md」，工具栏与键盘两种结果|统一调用 `saveCurrentAs()`，原目录沿用扩展名，建议 `-copy` 或 `-utf8`。含隐藏文件及目录带点用例。|
|Typst 图表只有源码|有效图表在纸面读不到数据图和流程|让导出器接收节点对应的静态 SVG，原字符串保留。两引擎测试成功嵌入与嵌套错误回退。|
|PDF 长标识符被裁|224 个连续字母后接 END-B，旧 PDF 文本只剩首段和末尾 B|保留 .typ 原字符串，仅在排版时给长 ASCII 串添加软换行机会。独立测试由 73/74 到 74/74，真实编译回读完整。|

失败和修复证据包括 重开竞态（`round2/save-reopen-repro.log`）、退出丢弃（`round2/logs/discard-repro.log`）、回访（`round2/logs/recovery-returning-repro.log`）、另存快捷键（`round2/logs/key-repro.log`）、图表修复前（`round2/logs/typst-static-before.log`）、修复后（`round2/logs/typst-static-after.log`）、长代码修复前（`round2/logs/length-before.log`） 与 真实 PDF 验证（`round2/logs/bound-length.log`）。

### 草稿与保存边界

默认样例与编辑内容分开。试写用 `markdownbuddy-trial://zh-CN` 或 `markdownbuddy-trial://en-US`，按路径和窗口 UUID 存储，写入代次和 revision 约束异步写入、清理。支持 Web Locks 的环境会跳过仍有活动窗口持锁的文稿，重载有短暂重试。成功写盘后仅清理对应快照。若目标已写好但读回失败，保留重新打开入口。存储异常会提示用户。

**恢复保证有边界。** 崩溃测试等待了 IndexedDB 事务落盘。尚未提交的最后一次输入、系统断电、重启及系统清理站点存储未实测。普通文件草稿存在约 200 ms 合并窗口。多份已失去持有窗口的副本只提供最新可恢复项，并清理更旧记录。缺少 Web Locks 时只剩独立所有者键，不能证明窗口存活。建议在正式发行前提供多副本选择和清理确认。

|场景|证据层级|结果与剩余风险|
|---|---|---|
|输入后立即退出，取消、保留、重启和保存|macOS 原生 release QA、实际磁盘|退出流程恢复编辑并按字节核对。原生这一项为文件稿，首页试写崩溃另测。|
|双语试写、两个窗口、强制终止|浏览器真实 IndexedDB 与 Web Locks，文件 IPC 模拟|同源多页面隔离。仅 Chromium 执行 Page.crash。系统重启、原生多进程同时崩溃待测。|
|保存中继续输入、关闭与同路径重开|状态单测、双引擎延时 IPC|旧快照成功不清新编辑。并发请求按保存中状态限制，同路径重开采用新会话。|
|多份脏稿退出、部分失败、放弃|桌面单测及交互模拟|失败保留对应修改和重试入口，已成功项不要求重写。没有真实满盘下的批量退出验证。|
|外部改写、删除、变更后恢复|Rust 临时文件、模拟冲突、Linux 原生外部替换|核对字节数、修改时间和内容摘要，替换边界复查。文件消失返回错误。读回变化有反馈。|
|原子写入、同名竞争、符号链接与权限|Rust 本地文件单测|覆盖失败保原文、新建不截断、写后验证、权限、符号链接和临时文件。ACL、扩展属性及远端共享锁尚无完整保证。|
|编码、换行和受限文件|Rust、桌面模拟|覆盖 UTF-8 BOM、无 BOM、CRLF、LF、混合换行与旧编码保护。存在损失时需显式处理。|
|云盘、网络卷、权限突变、大文件写失败|故障模拟、文件层测试与审查|模拟 Disk full、路径失效和写入失败。未人为填满宿主磁盘，未接真实 SMB、同步客户端或跨设备竞争。|
|导出与另存冲突|UI、Rust 目标替换和失败测试|Markdown 副本排他新建。导出可能按原生对话框确认替换目标，PDF 临时输出缺失时旧文件保留。选择后被第三方替换、导出中强制关窗及真实卷断连仍需实测。|

恢复专项（`round2/logs/bound-recovery.log`） · UI 冒烟（`round2/logs/bound-smoke.log`） · 前端测试（`round2/logs/bound-frontend.log`） · Rust 文件测试（`round2/logs/bound-rust.log`） · macOS 退出与逐字节核验（`round2/logs/mac-bound.log`）

## 03 编辑与阅读体验

**保存**写回当前路径的快照。**另存为**在新路径创建并打开副本，保留原标签和未写回修改。原稿有冲突时保存副本也不解除原冲突。**另存为 UTF-8**保留原编码文件，建议 `-utf8`。**导出**按选定格式输出文稿快照，不将来源稿标成已保存。当前没有再增加一个与“另存为”重复的菜单。原稿和副本同时存在时还需要更明确的解释。

- 试写表格排序和切换图表只改变阅读视图。点击数字或条形进入相应源码区域，改动反映到预览。落盘要明确另存。正式文稿才具备完整表格工具。两者仍有交互差距。
- 编辑命令沿用配对标记和独立撤销。核验强调、删除线、反引号、链接、标题、引用、列表、中文混排、多行选区及快捷键。多光标、深层嵌套任务列表、YAML、数学围栏、图片粘贴与真实 IME 混合操作没有逐一做跨平台矩阵。
- 三态衔接靠源码范围与视口偏移。覆盖目标在第 80 节、代码改动、文首文末、延迟图片和查找导航。字号、版式、重命名标题及上方段落同时变动时仍需增加坐标误差测量。
- 下方画廊用相同输入对比试写重载和 Typst 预检。首页、阅读、编辑、源码、设置、默认导出的中文浅色常规视图保留原设计。没有用不同滚动位置制造视觉改版效果。

第 80 节定位（`round2/recovery-bound/chromium-return-80.png`） · 表格选区（`round2/linux/bound-editor/table-selection.png`） · 保存时继续编辑（`round2/recovery-bound/webkit-save-snapshot-edited.png`） · 后台失败（`round2/recovery-bound/chromium-background-failed.png`）

## 04 性能前后对照

macOS 26.5.1，Apple M4 arm64，Node 22.20.0，Playwright 生产前端配本地模拟 IPC。长文 10,101,151 字节、20 万行、1 万节。首屏每档五轮取中位数，无匹配查找用五个不同词，分别测输入到下一次动画帧及忙碌状态结束。连续滚动每轮 180 个帧间隔，步长 32 CSS 像素。数值含机器负载，不能推断为原生磁盘吞吐或显示器实际合成帧率。

|项目|上轮|本轮最终串行测量|判断|
|---|---|---|---|
|1 MB 首段|76.7 ms|96.3 ms|慢 19.6 ms，5/5 低于 300 ms|
|10 MB 首段|248.4 ms|342.3 ms|慢 93.9 ms，5/5 低于 1,500 ms|
|10 MB 全文和大纲|727.5 ms|1,020.2 ms|慢 292.7 ms，需同机交错对照|
|Chromium 查找下一帧 / 完成|7.2 / 19.3 ms|7.4 / 23.5 ms|完成变慢，仍低于 100 ms|
|WebKit 查找下一帧 / 完成|19 / 22 ms|19 / 24 ms|完成慢 2 ms|
|Chromium 普通连续滚动|约 60 次/秒|60、60、60 次/秒|三轮达到 55|
|前端可分发资源|141 个文件、10.83 MB|142 个文件、10.83 MB|0 个映射文件。包体仍需独立测量|
|Linux 空闲总 PSS|302.4 MiB 中位数|300.39 MiB 中位数|未达到 120 MB|
|Linux 跨段回调|中位 49.05 次/秒|中位 45.17 次/秒|未稳定达到 55|

原始首段五次分别为 92.3、96.3、96.0、132.1、116.0 ms 和 387.9、404.3、342.2、338.9、342.3 ms。长代码修复前的同轮串行样本为 98.2、322.4、905.5 ms，Chromium 查询为 13.2 / 21.6 ms，WebKit 为 13 / 26 ms。没有交错随机化，不能把差异全部归给某个改动。

**保留性能失败。** 同机 Node `viewport-frame-10mb` 基线 0.011 ms，容差 15%。长代码修复前依次为 0.013、0.013、0.012 ms，原始比值 1.23、1.22、1.08，两次失败。最终再跑三次为 0.012、0.011、0.011 ms，比值 1.12、1.00、1.00，三次退出成功。此项测高度模型、窗口规划和回填的计算时间，未包含 DOM 与绘制。保持旧基线，前两次连续失败需调查，不能用后续通过推断问题已消失。

首屏原始记录（`round2/logs/serial-bound-first.log`） · Chromium 查找（`round2/perf/serial-bound/search-chromium.json`） · WebKit 查找（`round2/perf/serial-bound/search-webkit.json`） · 滚动（`round2/perf/serial-bound/scroll.json`） · 失败 1（`round2/logs/serial-paper-regression.log`） · 失败 2（`round2/logs/serial-paper-regression-2.log`） · 初次复测（`round2/logs/serial-paper-regression-3.log`） · 最终 1（`round2/logs/serial-bound-regression.log`） · 最终 2（`round2/logs/serial-bound-regression-2.log`） · 最终 3（`round2/logs/serial-bound-regression-3.log`）

## 05 Linux 内存与跨段跳转

Debian 13.7 arm64，Docker 容器 `markdownbuddy-goal-linux-1122`，Tauri release，WebKitGTK，Xvfb 1440 × 950，关闭 DMABUF 渲染器。最终二进制 SHA-256 为 `edc50d53c591c40538fe17c7cf10c7c16122035b360a1343bc262df505381aa9`。每次用独立配置启动，10 秒后逐进程读取 `/proc/*/smaps_rollup`，按进程树累加 PSS。下表以 MiB 为单位，原目标 120 MB 约为 114.44 MiB。

### 空闲控制组

|构建或控制变量|五次进程树 PSS，MiB|中位数|
|---|---|---|
|上轮发布前工作区|303.8、301.9、302.5、300.1、302.4|302.40|
|12 月 13 日旧二进制同环境复跑|283.67、272.73、283.45、284.92、283.25|283.45|
|空白 WebKitGTK|219.07、222.31、214.42、182.26、173.01|214.42|
|本轮较早候选，含插画|302.35、302.53、302.76、282.31、287.15|302.35|
|同阶段去掉湖景和飞鸟|299.29、297.06、299.65、297.35、295.64|297.35|
|静态图已启用，长代码修复前|300.16、300.64、304.40、302.62、301.51|301.51|
|最终候选|303.77、298.40、291.32、300.39、304.37|300.39|

- 同会话下旧版到最终版的增量约 **16.94 MiB**。主程序中位约 110.9 → 108.4，WebContent 129.4 → 149.23，网络进程 42.8 → 43.02 MiB。分项中位数不能直接相加。增长集中在 WebContent。12 月 13 日历史值 275.9–279.1 与本次复测有差异，历史约 25 MiB 增量尚未全部归因。
- 去图实验中位差 5.00 MiB，存在组内波动。空白对照中位数已高于目标，且空白宿主与 Tauri 外壳不同。没有为小幅不确定收益删除插画。当前技术栈在这台机器上尚未证明能达到原预算。
- 双引擎首页请求只有入口、CSS、湖景与飞鸟和测试注入脚本。首屏 161 个 DOM 元素、0 个 CodeMirror 实例。试写进源码后创建一个编辑器。**打开普通无公式文件也会请求数学、KaTeX、编辑器及表格相关分块**，仍然没有挂载编辑器。Mermaid、ECharts 引擎保持按需加载。未逐个剥离样例解析、字体缓存、数学渲染和 React 常驻开销，无法给它们分别定量。
- 最短性能实验先分离空白 GTK、最小 Tauri 和当前首页，按相同配置交错启动。再用延迟数学和编辑器分块、纯文字样例、去图分别做 A/B，观察空闲与首次打开的交换成本。若底座仍超过门槛，需验证更轻的宿主或原生空闲窗口，再决定可行架构。

最终空闲（`round2/linux/bound-idle/idle.json`） · 旧版同机（`round2/linux/previous/idle.json`） · 空白对照（`round2/linux/blank/idle.json`） · 含图（`round2/linux/current-final-idle.json`） · 去图（`round2/linux/no-art/idle.json`） · 首页到阅读请求（`round2/logs/resources-chromium.log`） · WebKit 请求（`round2/logs/resources-webkit.log`）

### 跨段压力

每轮 180 个 requestAnimationFrame 间隔。普通模式每帧设 scrollTop 增加 32 CSS 像素，跨段模式每帧推进全文约 1/180。Xvfb 软件显示环境有较强负载敏感性。下表保留低值。最后一次点击目录第 10,000 节后标题和文尾内容实际可见。

|阶段|普通，次/秒|跨段，次/秒|
|---|---|---|
|上轮|60.32、60.24、59.98|52.52、33.06、49.05|
|移除上报节流实验|28.22、27.12、32.64|5.95、5.72、15.26|
|恢复 50 ms 的中间候选|39.66、42.09、36.57|23.02、15.15、14.48|
|长代码修复前，与其他任务并行|28.18、6.15、20.85|6.35、5.56、7.86|
|同一二进制串行复测|54.38、59.52、59.72|34.29、41.60、42.40|
|最终候选串行|54.22、59.86、60.32|41.13、46.96、45.17|
|最终 P95 帧间隔|27、19、18 ms|36、32、35 ms|

大纲沿用 64 项分组，自动跟随延迟 100 ms，大纲项达 1,000 时全局位置报告限频 50 ms。正文虚拟窗口仍按帧更新，未恢复整页阴影。撤掉节流没有解决掉帧。目录仍有 1 万条节点，跨段涉及整窗替换、测量和位置补偿。尚无足够的布局、绘制、ResizeObserver 或 React 分项跟踪来锁定单一瓶颈。常规首轮也低于目标。真实拖动滚动条、反复点击不同深度标题及图片公式密集长文还需独立计时。

最终逐帧数据（`round2/linux/serial-bound/scroll.json`） · 文末截图（`round2/linux/serial-bound/end.png`） · 并行负载（`round2/linux/paper-scroll/scroll.json`） · 串行复测（`round2/linux/serial-paper/scroll.json`） · 取消节流实验（`round2/logs/dec16-no-throttle-linux-qa.log`） · 50 ms 实验（`round2/logs/dec16-linux-final50ms-scroll.log`）

## 06 不同内容的多标签压力

每组各做一次。Chromium 和 WebKit 使用独立标记、不同正文的 UTF-8 文稿，按 1、5、10、20 MiB 循环。测试包括读入、编辑、选区、逐份回访与撤销、源码、关二重开一份、关闭到首份后等待 5 秒。Chromium 通过 CDP 回收后读 JS 堆，RSS 是浏览器后代进程的采样和，可能重复计算共享页。此组在最后两处导出排版调整前完成。

|标签 / 文本量|输入后 JS 堆 / RSS|撤销后 JS 堆 / RSS|关二重开一份 JS 堆 / RSS|仅留首份 JS 堆 / RSS|
|---|---|---|---|---|
|4 / 36 MiB|367.7 / 1104.2|189.8 / 736.8|121.7 / 657.3|49.1 / 569.2|
|8 / 72 MiB|429.3 / 1167.5|257.9 / 775.3|229.5 / 630.5|49.4 / 435.6|
|12 / 108 MiB|494.4 / 1411.4|323.7 / 886.6|294.4 / 848.0|49.7 / 479.6|

数值均为 MiB。WebKit 未提供等价 JS 堆读数，输入后可见进程树 RSS 为 93.2、93.6、91.7 MiB。macOS 独立 XPC WebContent 可能不在子进程树中，不能把这组结果当作总占用。macOS 未采集 PSS。

**最终构建追加撤销专项。** 两个引擎各在四份 1、5、10、20 MiB 文件中分别执行 25 次独立加粗或解除加粗，换标签再逐次撤销，每步比对源码，共 100 次操作和 100 次撤销。Chromium 强制回收后的堆从 180.4 升到 419.9 MiB，仍可能保留重做历史和异步任务。该组与上表操作量不同，尚无小时级增长曲线。

### Linux 真实磁盘文稿

另一组 Tauri release 测试使用带中文与空格的不同文件名。会话预置十二个路径，分批激活，正文与浏览器语料不同。每种大小按相同顺序循环三次。单轮实测，磁盘与三个进程均为真实环境。使用长代码修复前的 release，未对其重复大量撤销。

|阶段|PSS，MiB|RSS，MiB|
|---|---|---|
|启动|344.49|511.25|
|累计激活 4 份|478.75|645.88|
|累计激活 8 份|898.64|1065.87|
|累计激活 12 份|586.62|753.85|
|三态重访|1149.93|1318.10|
|只留首份|752.85|915.89|
|再等 60 秒|748.91|911.95|

读数非单调。只留一份后比三态重访下降约 401 MiB，但仍高于本次启动约 404 MiB。需要多轮关闭、重开与长时跟踪，区分历史、字符串、引擎保留页和未释放对象。现有结果不能证明内存泄漏，也不能证明已彻底回收。

Chromium 堆与 RSS（`round2/multitab-pass1/chromium-multitab-pressure.json`） · WebKit 进程树（`round2/multitab-pass1/webkit-multitab-pressure.json`） · Linux 原生采样（`round2/linux/native-tabs-1/native-memory.json`） · 12 份原生截图（`round2/linux/native-tabs-1/tabs-12.png`） · Chromium 撤销（`round2/logs/history-chromium.log`） · WebKit 撤销（`round2/logs/history-webkit.log`）

## 07 界面和品牌

最终生产构建由 Playwright 驱动，Chromium 和 WebKit 各 48 张，共 96 张。首页覆盖中文与英文、浅色与深色、320 × 640、520 × 420、800 × 600、1120 × 800、1440 × 900、1920 × 1080。六个核心界面统一用 1120 × 800，中文首页和阅读另外覆盖 1440 × 900、DPR 2。窄屏编辑、设置、对话框和表格另见交互专项。没有把这组覆盖写成所有界面都跑过全部尺寸。

上轮生产包用同一脚本重新截图，写入本轮独立目录。Chromium 中文浅色六个常规界面中五个逐像素一致，设置页差异仅在右上角 32 × 32 的工具按钮区域。实际改动集中在恢复、另存和预检。继续保留暖纸底、陶红标识、中文衬线与湖景。窄屏恢复条按操作顺序纵向排列，恢复为主要操作，丢弃保持次级。

|状态|改前|改后|
|---|---|---|
|试写重载|旧首页（`round2/differences/chromium-before-restore.png`）|恢复、另存、丢弃（`round2/key-check/chromium-after-restore.png`）|
|Typst 预检|源码说明（`round2/differences/chromium-before-typst.png`）|静态图与回退（`round2/key-check/chromium-after-typst.png`）|
|长代码|行尾缺失（`round2/output/length/length-3.png`）|END-B 完整（`round2/output/bound-length/length-3.png`）|
|首页|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-home.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-home.png`）|
|阅读|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-reading.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-reading.png`）|
|编辑|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-editing.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-editing.png`）|
|源码|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-source.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-source.png`）|
|设置|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-settings.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-settings.png`）|
|导出|上轮（`round2/visual-before/chromium-zh-CN-light-1120x800-export.png`）|本轮（`round2/visual-bound/chromium-zh-CN-light-1120x800-export.png`）|

差异总览（`round2/changes.jpg`） · 像素对照（`round2/logs/bound-pixels.log`） · 双引擎全部尺寸（`round2/visual-bound/`） · 英文 320 像素设置（`round2/recovery-bound/settings-at-320-en-US.png`） · 高分辨率深色阅读（`round2/visual-bound/webkit-zh-CN-dark-1440x900-reading-dpr2.png`）

## 08 导出实物与逐页检查

生产前端真实生成 HTML 和 Typst 内容，测试用模拟 IPC 接收原文并写到本轮目录。PDF 由项目缓存的 Typst 0.15.1 arm64 二进制加载随包字体编译。`pdfinfo` 验页数，`pdftotext -layout` 取文字，`pdftoppm` 逐页渲染。四种模板八页，追加跨页与长代码三页。最终四套的八张页面图与已逐页检查的上一候选像素一致。没有走真实系统打印机。

|样张|原文与成品|逐页结论|
|---|---|---|
|中文技术文档，浅色|HTML（`round2/output/bound/zh-CN-technical.html`） · Typst（`round2/output/bound/zh-CN-technical.typ`） · PDF（`round2/output/bound/zh-CN-technical.pdf`）|第 1 页中文标题、数据表和柱图可见。第 2 页检查流程图、代码、清单和页码，页尾留白大。|
|中文报告，深色应用|Typst（`round2/output/bound/zh-CN-report.typ`） · PDF（`round2/output/bound/zh-CN-report.pdf`）|第 1 页图表改用纸面配色，图轴字偏小。第 2 页箭头和文字可辨，未见多余空页。|
|英文论文，浅色|HTML 技术版（`round2/output/bound/en-US-technical.html`） · Typst（`round2/output/bound/en-US-paper.typ`） · PDF（`round2/output/bound/en-US-paper.pdf`）|第 1 页英文标题、表格、图例可读。第 2 页正文、代码与页码完整。英文模板仍有中文语言和字体默认值。|
|英文信件，深色应用|Typst（`round2/output/bound/en-US-letter.typ`） · PDF（`round2/output/bound/en-US-letter.pdf`）|第 1、2 页均有内容，明亮纸面上图文可读。末页疏，长文孤行控制未充分覆盖。|
|88 行跨页、长代码和缺失资源|Markdown（`round2/output/bound-length/length.md`） · Typst（`round2/output/bound-length/length.typ`） · PDF（`round2/output/bound-length/length.pdf`） · 文本（`round2/output/bound-length/length.txt`）|前两页分别为 1–34、35–71，末页 72–88。三页表头重复，END-A、END-B、缺图提示、无效图表源码和文末标记均在。|

**实现与限制。** Mermaid 和 ECharts 复用本地懒加载模块。按解析节点匹配 SVG，用 `image(bytes(...), format: "svg")` 嵌入，源字符串保留在 .typ 内，不另建图表临时文件。ECharts 使用浅色打印配置。Mermaid 复杂 HTML 标签、外部资源和解析失败回退源码。图表预算 8 MiB，原生 PDF 源文件限制 16 MiB。首次获取 Typst 引擎仍可能需要联网，缓存可用后本地编译。四种模板各含两张图，当前检查不覆盖全部语法、字体或超大图。

代码块中存在 64 个连续可见 ASCII 字符时，在 Typst 排版阶段每 32 个连续可见 ASCII 字符增加软换行机会。.typ 里的源字符串完整。PDF 提取或复制时可能得到 U+200B 零宽空格和视觉换行，逐字校验时去除了这两项。需要可直接执行的代码时请使用源文件。超长 Unicode 标识符、整页以上的代码块和异常窄列尚未穷举。缺少部分备选字体时实编有警告，样张未发现缺字。

四套编译记录（`round2/logs/bound-gallery.log`） · 长代码验证（`round2/logs/bound-length.log`） · 三页总览（`round2/output/bound-length/length-pages.jpg`） · 图表回退界面（`round2/recovery-bound/webkit-typst-fallback.png`）

## 09 工程、构建与源码交付

|检查|本轮记录|
|---|---|
|本地主清单|20/20 退出 0。包含恢复、冒烟、样张、类型、前端、脚本、包装、隐私、版本、依赖、懒加载、体积、性能测试、Rust 及双引擎视觉。计时回归另列。|
|前端|3,569 项，令牌 30、编辑 331、渲染 1,567、导出 268、桌面 1,373。排版规范另有 46/46。|
|Rust|工作区 361 项，md-typst 独立 66 项已计入。fmt、Clippy 警告视为错误、锁文件与 cargo deny 离线检查通过。|
|自动化脚本|性能 150，JS 工具 204，Python 工具 71，四组包装检查共 126。|
|浏览器专项|Chromium 18、WebKit 17。Page.crash 仅 Chromium。另有双语冒烟、独立撤销和键盘检查。|
|隔离快照|独立索引导出 1,134 个文件，空目录冻结锁文件离线安装。无构建目录的负例按预期以 1 退出，另 12 项为 0。最终 dist 逐文件一致。Rust 复用独立测试目标缓存。|
|版本、隐私和依赖|0.1.0 与 Cargo、前端、Tauri、Scoop、winget 一致。169 个 JS 生产依赖符合现有许可清单。隐私基线无遥测依赖，原始 HTML 禁用。保留更新检查与首次引擎获取。|

- `app/drafts.ts`、`trials.ts`、`store.ts`、`tabSessions.ts` 和 `documentNavigation.ts` 负责独立草稿、会话身份和迟到结果。store.ts 现 1,866 行，上轮 1,826 行。此次增加了真实异常处理，没有按行数拆分。
- `shell/EmptyState.tsx`、`SampleNotebook.tsx`、`AppCloseDialog.tsx`、样式与双语文案协调恢复和退出。`reading/DocumentBody.tsx` 和 `shell/Outline.tsx` 负责长文上报与大纲。保持工具栏样式归属，全局 CSS 交叉覆盖仍未清零。
- `export/graphSnapshot.ts`、`reading/graph.ts`、导出准备、HTML 与 service 模块负责静态化与回退。`packages/md-export/src/export/typst.ts` 只消费图表数据和排版文本。新增测试覆盖长标识符、嵌入与回退。
- `apps/desktop/tests` 的浏览器夹具、恢复、视觉及不同语料压力脚本可复用。部分环境编排脚本包含绝对路径，仅作证据。独立索引保留工作区新增的源文件、品牌资源及测试。仅检出旧 HEAD 无法重建本轮候选。
- `Cargo.lock` 更新 cookie 0.18.3、serde_json 1.0.157、form_urlencoded 1.2.3、url 2.5.9。没有提升产品版本或引入在线图表服务。双语使用指南与导出说明同步。README 和网页沿用前轮素材，常规界面对照未出现全面改版，新增恢复状态尚未全部进入宣传截图和发行说明。
- 构建时源码差异（`round2/bound-check/source-diff.patch`） 包含前轮工作区修改。后续计划、状态和本报告的文档更新另收录在 交付差异（`round2/delivery.patch`）。索引与报告均保存在本地，没有变动用户暂存区。

构建（`round2/logs/build-bound.log`） · 检查表（`round2/logs/bound.tsv`） · 快照验收（`round2/bound-check/logs/snapshot.tsv`） · 快照文件清单（`round2/bound-check/logs/snapshot-files.txt`） · dist 差异（`round2/logs/bound-dist-diff.log`） · 锁文件记录（`round2/logs/lock-update.log`） · 隐私（`round2/logs/bound-privacy.log`） · 体积（`round2/logs/bound-size.log`） · 分块（`round2/logs/bound-lazy.log`）

## 10 原生平台与辅助功能

|平台|本轮完成|未覆盖或仅有历史证据|
|---|---|---|
|macOS arm64|独立标识的临时本地签名 QA 外壳装入重编 release，验签与 AX 操作通过。编辑、取消退出、保留重启、恢复及保存逐字节相同。包内有应用图标、NOTICE、三份许可和四份字体。|上轮真实拼音输入通过。本轮未完整重测拼音、菜单文件关联、原生拖放、多窗口、原生打印、VoiceOver、系统放大、真机安装升级及回滚。没有生产签名公证。|
|Debian 13 arm64|真实 WebKitGTK release、编辑选区、代码及公式部件、跨模式撤销重做、保存和外部替换回读，页面错误为空。另有 PSS 与滚动记录。|上轮 12,134,140 字节 deb 依赖系统 WebKitGTK，曾做同版隔离替换。历史自包含 AppImage 约 90 MB。本轮未产出正式 x86_64 包，未重测桌面中文输入法、系统打印和签名跨版本回滚。|
|Windows|检查本机条件，未发现可用 Windows 环境或 PowerShell。版本清单和跨平台包装脚本通过。已备只读预检及操作表。|WebView2、中文输入法、ACL 与路径、DPI、讲述人、打印、安装升级卸载与回滚均未实测。预检脚本也尚未在 PowerShell 执行。|

辅助功能证据分三层。浏览器中，320 CSS 像素恢复条无页面横向溢出，三项可键盘访问并回车恢复。Chromium 模拟强制颜色，两个引擎模拟减少动态效果。WebKit 普通 Tab 顺序测试失败，Option+Tab 可遍历。键盘开启导出再 Esc，两引擎均回到原按钮。18 次遍历中两引擎各有两次焦点记录在 BODY，未见背景命令获得焦点，不能据此判定完整焦点约束通过。色彩令牌检查不代表所有控件和系统对比度主题。

macOS 的辅助功能接口可以识别窗口、按钮和恢复操作。实际 VoiceOver、讲述人、Orca 朗读，400% 系统放大和跨平台高对比度保留待验。DPR 2 和 320 像素重排分别衡量像素密度和窄布局，无法替代这些系统验证。

macOS QA（`round2/logs/mac-bound.log`） · 资源清单（`round2/logs/mac-bound-assets.txt`） · Linux 构建（`round2/logs/linux-bound-build.log`） · 原生编辑（`round2/linux/bound-editor/result.json`） · Windows 验收表（`round2/handoff/windows-acceptance.md`） · PowerShell 预检（`round2/handoff/windows-check.ps1`） · 强制颜色（`round2/key-check/chromium-after-keyboard.png`） · WebKit Tab 失败（`round2/logs/compare-webkit-after.log`） · 键盘复测（`round2/logs/key-final-webkit.log`）

## 11 独立评分

满分 100。评分是基于功能覆盖、真实环境证据与风险的工程判断。90 分以上需在目标场景有完整的重复验证，80–89 表示主路径稳定但有明确边界，70–79 表示存在常用场景缺口，60–69 表示关键平台或预算仍不足，60 以下表示发行条件存在硬阻塞。各维度独立，不能取平均抵消阻塞。

|维度|分数|主要扣分依据|
|---|---|---|
|数据可靠性|84|有会话守卫和实际恢复证据。断电、云盘、多个失主副本选择和故障卷仍有风险。|
|编辑体验|81|多稿历史与格式操作可靠。试写表格简化，多光标、粘贴和 IME 组合不足。|
|阅读体验|84|长文锚点、查找和阅读层级清楚。大幅跳转、图片异步变化与重排仍可能影响连续性。|
|UI/UX 品质|82|恢复与另存路径更清楚。窄窗工具入口、焦点边界和复杂操作说明仍需打磨。|
|品牌辨识度|87|湖景、暖纸、陶红标识和双语视觉统一。原生安装、深色及异常状态的全平台一致性待核。|
|性能表现|60|查找与首屏过线，Linux 内存显著超标，跨段不稳，关闭回落和连续微基准失败仍需定位。|
|导出品质|79|静态图和实编样张改善。复杂图、复制代码的零宽字符、长代码分页与原生打印未彻底解决。|
|工程架构|82|可隔离重建，日志与测试充分。store 仍承担多类编排，常驻分块和整套压力验证成本高。|
|跨平台兼容性|64|macOS 与 Linux 有本地证据。Windows 未实测，AppImage 和签名更新缺本版实物。|
|辅助功能|66|有键盘与 AX 证据，WebKit 导航依赖系统习惯，系统放大、读屏和完整焦点约束未过。|
|正式发布成熟度|54|主要功能可内部试用。性能、Windows、系统辅助功能、远端 CI 与签名发行链仍未闭合。|

## 12 最短发布路径

1. **先守住数据。** 在隔离限额卷、权限变化和网络共享下测试真实保存冲突和部分失败。多窗口各写不同草稿后强制退出再重启，保留可选的并行副本。核对原稿 SHA-256、目标文件、恢复正文和权限。
2. **并行解决 Linux 硬门槛。** 先在真实桌面与当前虚拟显示器各做同构交错对照，采样空白宿主、首页和不同文稿，定位 WebContent 增量。跟踪长任务、布局、虚拟窗口替换与大纲跟随。复测普通与跨段、真实拖拽、长时撤销和关闭回落。保留 120 MB、稳定 55 次/秒和 15% 微基准容差。
3. **补足使用和平台证据。** 提供完整试写表格入口与副本语义说明，验证复杂图表及打印。优先在 Windows 真机跑验收表，三平台实际读屏、400% 放大、中文输入法和键盘焦点逐项录证。
4. **同一候选走完发行流程。** 审核包含新增文件的源码、更新发行说明和截图。在取得发布相关授权后运行同提交远端 CI，逐平台核对安装体积、签名、公证、干净安装、升级、回滚和卸载。保留用户文件摘要和失败恢复记录。任一关键项未通过，维持内部候选。

## 13 证据与复核方法

本轮独立证据目录为 `round2`。仓库版以 `round2/` 标示未随仓库分发的本地证据，离线网页使用相对链接。离线包只带报告所需的图像、样张、补丁和引用证据，截图与全量记录索引也列出未打包的本机文件。`bound` 标识长代码修复后的构建，`paper` 标识此前的静态图候选。旧对照和中途失败记录有单独目录。筛选截图或查看样张时，以图注指出的环境为准。

原始日志清单（`round2/evidence.tsv`） · 全部截图绝对路径（`round2/screenshots.txt`） · 交付文件清单（`round2/delivery-manifest.tsv`） · Windows 步骤（`round2/handoff/windows-acceptance.md`） · 图文报告（`round2/index.html`）
