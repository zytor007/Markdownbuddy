# MarkdownBuddy 0.1.0 · 第六轮整改与发行复核

2026-12-17 至 2026-12-18，上海时间。**暂缓正式发行**。已在本地修复受限卷受控失败遗留正文、超限输入交接、部分重复写入、系统打印正文与汉字复制、窄窗断词和焦点问题。Linux 内存未达 120 MB。查找完整结果、旧版本草稿保全、应用安装和辅助技术仍有独立风险。评分不抵消阻塞。

证据路径均相对第六轮离线包根目录。先打开 `index.html`，按试验组、场景或哈希查阅记录。`report/exit-codes.tsv` 汇总有退出码的批次，`report/log-index.tsv` 列全部日志。没有退出码的临时诊断保留原文，缺件不算通过。`evidence.tsv` 提供文件长度和 SHA-256。

## 1. 现场、绑定与可重复性

- main 启动与交付核对的 HEAD 为 `aab9a52915e4d7378b13d3146d152d115e82cb03`。启动树 `8d14033673a08c8ea4f2296a65ac830f1b6fa622`。初始无暂存变更，本地绘图保持原位并排除。隔离索引保存各轮树，不在项目内重放历史补丁。正式版本维持 0.1.0，无提交、推送、标签、正式签名、公证、远端触发或发布。QA 应用使用独立标识和临时本机签名。
- Apple M4、32 GiB、macOS 26.5.1、arm64 Node 22.20.0、pnpm 10.28.2、Rust 1.92。Linux 是 arm64 容器、Xvfb 和 WebKitGTK。保留第五轮环境与资料。GitHub Actions 50033102587 的八个任务全部 failure 且零步骤，见 `raw/ci.json`。交接记录说明账户计费锁定。本轮只读核对，不能将本地绿灯登记为远端通过。
- 改前生产前端与第五轮封存逐项比对。沿用内容相同且哈希一致的 Linux 改前程序。`base`、`sealed`、`proof`、`final`、`candidate`、`rc`、`verified` 为本轮独立目录名。前一次命名为 final 的程序仍是诊断版。**实际最终产品是 verified**。正式交付树比 verified 仅有发行文档差异。`report/bindings.tsv` 记录各阶段树和摘要，`delivery.tree` 为含文档的目标树。
- `sealed` 完整运行 Rust、平台、故障、持久化、双引擎和性能矩阵。到 rc 只再变更打印实现与测试、正式阅读窄窗标题及检查、最近文稿焦点和文档。故障注入、原生强杀、软件包、版本模拟数据归属 sealed。查找 A/B 在 sealed，C/D 在 proof。自然逐步历史复验在 final。rc 重跑双构建、完整前端、类型、体积、按需加载、两引擎冒烟、系统打印、长测及关联界面检查。rc 后一次全量工具检查发现打印模块违反平台探测单一入口规则。仅将其改为调用现有 detectPlatform，保留 rc 全部失败。verified 再次离线冻结、双构建，运行工具、类型、完整前端、双引擎冒烟、双平台构建、系统打印、长测及交错滚动。未将中间批次冒充最终程序实测。

|Linux 版本|程序 SHA-256|
|---|---|
|改前|07325cdc1417c43a7f1a8a0505a153b45b71cb312070c508e0d414828f8fb823|
|sealed|ce20de066f11ef7a3c210d43d9012aaea092f40a78081d698ec0605edcd9a7ac|
|rc|04180acb93cd8a9ff59835fbb8d9f823bbd48d957e07bce1d10d03ee1834906d|
|verified|f7d64f7e83b5d6d26a3d781e08d6cff0aceb5be335abf7c2498988b426dc0db4|

macOS verified 独立 QA 程序 SHA-256 为 `f2e49050866ab62d6f82406caf5b5d23d2f834f25c515711b14ecd881120ddec`。macOS rc 独立 QA 程序 SHA-256 为 `443db8297d7e7836e4007a747feee61c1bd9292a1afba06f17135b77b34ad48c`。应用标识调整只在导出的原生 QA 目录进行，见 `scripts/buildmac-rc.sh`。

## 2. 文件操作和导出安全

- 在新建 ExFAT 卷重现 OS 45，原稿和迟到稿还在，目录中却多了两份 9 字节正文和旁文件。修复后文件系统类型在创建正文前检查，已知不支持的 ExFAT、FAT 直接拒绝。其他适用卷先用空对象探测排他发布或交换。中文和英文错误给出改存位置建议。两次卷清单比较名称、身份、模式、长度及摘要，修复后前后相同。卷已卸载。见 `fs/vol-base/`、`fs/vol-sealed/` 和 `logs/sealed-exfat.log`。
- Linux 有支持时用 O_TMPFILE 隔离写入，准备发布才经 linkat 引入目录项。保留父目录句柄、身份和元数据核对。原文与输出共用安全提交，PDF 预检发生在耗时作业前，最终写入仍检查目标。Unix 交换后保护 displaced_file。冲突出现时目标可能已含本地稿，提示中的另一条路径可能仍由外部程序写入。应保留两个对象、确认写入结束、分别另存并比较，禁止按文件名批量清理或自动逆交换。操作步骤见 [回退手册](ROLLBACK_RUNBOOK.md)。
- APFS 独立进程竞争和旧句柄继续写入采用插桩命中提交窗口。Linux 14 组覆盖只读、无目录写权限、改名、删除、改写、并发、软链、扩展属性、ACL、CRLF/BOM、LF、混合换行、GBK 和写入中强杀。目标同内容换 inode、路径变化另见 md-fs 回归。`logs/sealed-race.log`、`scripts/race5.py`、`fs/checks-final.jsonl` 留实际条件。32 MiB 合成稿在无名写入时强杀，观察到约 2 MiB 进度，原稿未变且该时点无正文残片。第五轮同类实验有 4 MiB 残片。不能由此推断已链接、交换后、具名回退或掉电时必然无残片。NTFS、网络卷和全部目录换向排列仍缺实机覆盖。
- 受限 tmpfs 模拟容量不足，HTML、Typst、PDF 已有目标保持原哈希。64 MiB 内容逐字节一致，见 `logs/sealed-io.log` 的独立进程内存记录。编译器三次中途终止未改变用户文件，见 `logs/sealed-interrupt.log`。这组和插桩试验分别验证原生磁盘及工具行为。导出对话框的 32 个场景经模拟 IPC 复验全部通过，包括迟到、容量错误、关闭、持续编辑、取消和中断，真实系统面板另验。首次脚本仅 10/32，修正转义、光标位置和异步观察后保留两批原始记录。

## 3. 草稿、恢复与降级

- 原先短日志达到 32,768 个 UTF-16 单元、累计 64 步、单笔 60,000 估算或序列化超过 65,536 单元时会出现保护缺口。现用有界片段先写数据、最后写清单。按窗口归属、路径、修订、序号、分片号与总数重组，FNV-1a 用于意外损坏检测。避免拆开代理对。校验失败不把残片升级为基底。保留 Rust 256 KiB 上界和前端原预算。分片仍占真实配额，任意大粘贴和断电没有绝对保证。
- `raw/base-edges.jsonl` 的两种文稿、19 类边界共 38 个零等待点，改前 16 次通过、22 次失败。开发和 sealed 各 38/38。含阈值两侧、转义、代理对、首笔和 270,000 级大段。另有 50 点各三次的 Chromium 150/150 和 Linux 进程树 20/20、独立断网容器 1/1。存储注入两引擎共 16/16，表示在预期位置告警或保全，不表示写满后仍可落盘。应用恢复套件 Chromium 19、WebKit 18。无锁、损坏记录、多区间、旧事务、组合输入与冻结所用层次不同，未宣称每种交叉组合均做原生强杀。
- `report/cases.json` 的 372 行包括边界、强退、双窗、旧版、配额及前后两批模拟导出，保留每例原值。Chromium 用输入返回到故障指令的时间，sealed 边界中位 0.21 ms，事件通知约 248 ms，扩展组含不同计划等待。事务 complete 只在捕获到时算确认。Linux killIssued、killReturned 是信号发送边界，重启可读与保存回读分列，不能精确等同内核死亡时间。不同平台时钟不可相减。没有独立记录的时点和修订留空。按回写哈希判定，不能只看长度。
- macOS 两个 QA 窗口从同一合成原文分别选择草稿并实际另存为 `output/two/draft-1504-1.md` 和 `draft-1504-2.md`。原稿为 13 字节，两个副本各在末尾增加一个不同数字，逐字节一致。见 `logs/mac-two.log` 与 `logs/mac-save1.log`、`logs/mac-save2.log`。这些是恢复副本测试，同路径保存冲突仍应在各文件系统复查。
- 五组兼容场景保留完整基底和未归并增量。旧读者仅能看到 A，升级后 AB 仍可读。先保全配置和原文，把 AB 导出到独立文件，再隔离回退和再升级。`linux/compat/before-downgrade.json`、`linux/compat/compat.json` 与 `scripts/compat.py` 记录测试路径。旧程序自身无新日志保护，直接写入主配置存在覆盖风险，故回退仍阻塞。实际不同签发版本的安装器升级未验证。

### 100 次连续输入

|100 击|整稿|增量|IDB 逻辑 B|桥接 B|未决|p50 ms|p95|最大|长任务 ms|估计增量 B|
|---|---|---|---|---|---|---|---|---|---|---|
|base 小|100|0|75842|75842|0|2.82|3.43|5.52|[]|0|
|base 大|7|100|12219579|142199|0|5.77|7.3|12.46|[146]|0|
|sealed 小|7|99|45778|39777|0|2.73|3.25|4.5|[]|0|
|sealed 大|7|100|12118048|40614|0|3.14|4.17|12.25|[150]|0|

每击插入“水”，相邻击间保留原 23 ms。逻辑长度按夹具计量，桥接与 IndexedDB 分开列，不能相加后当作物理写入。小稿整稿 100 → 7，另有 99 次增量。大稿整稿仍 7 次，桥接载荷从 142,199 B 降至 40,614 B。大稿仍有 150 ms 长任务。浏览器估算增量为 0，不能证明磁盘未增长。`logs/system-disk.log` 的混合 XDG 资料占用两版均 25,997,312 B，只有合并后的分配量，缺每次输入的物理写入量和独立分场景磁盘增量。原始事件在 `raw/*-input.jsonl`。

## 4. Linux 常驻与历史

12 份不同文件共 108 MiB，每种 1、5、10、20 MiB 各三份，经历 4/8/12 个标签、阅读、源码、选区、替换、撤销、重做、再次撤销、关稿和重开。每轮核实目标标记、选区、操作效果和原稿摘要，每四次采样。各长测独占重负载。以下为进程树 PSS，峰值是采样峰，不是连续系统最大值。净增按混合开始前首页至结束首页算，后半按该半段首尾每四次采样计算，最后不足四次的操作也计入总时长和总次数。吞吐按实测时长计，含必要等待。

|版本|次数|混合 s|次/分|峰值 MiB|216 次|首页|+60|+300|Web 私脏|净增/分|净增/次|后半/分|文件|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|base|216|2163.69|5.99|1133.95|547.51|547.29|547.06|545.52|219.12|-4.98|-0.83|0.63|`linux/mix-base/native-memory.json`|
|sealed|216|1801.92|7.19|1095.53|704.47|704.39|703.37|703.29|345.82|-0.14|-0.02|-27.04|`linux/mix-sealed/native-memory.json`|
|rc|271|1805.25|9.01|1168.81|744.98|732.8|731.28|731.22|336.95|-1.03|-0.11|9.21|`linux/mix-rc/native-memory.json`|
|verified|263|1803.33|8.75|1003.05|611.5|658.06|657.87|657.18|281.46|-1.87|-0.21|-2.06|`linux/mix-verified/native-memory.json`|

最终 verified 运行 1,803.33 秒，重开 263 次。相对改前，采样峰值变化 -11.5%，首页 +300 秒变化 +20.5%，最终 657.18 MiB，约为预算的 5.7 倍。中期 sealed 的 +300 秒比改前高 28.9%，所有轮次均保留。

预算固定 120 MB，约 114.44 MiB。改前已有偶发卡顿，保留所有时长。第五轮 749.72 MiB 仅作历史参照。完整 PSS、RSS、私有脏页、宿主、网络及 WebContent 见 `linux/mix-*/native-memory.json`，匿名大块映射见 `raw/*-maps.jsonl`。无法用空白宿主抵扣预算。

### 20 MiB 稿重复 12 次后回首页约 10 秒

|条件|时点|PSS|RSS|私有脏页|DOM|弱引用可达|监听净增|待写|
|---|---|---|---|---|---|---|---|---|
|control-base-ipc|home-10s|300.43|462.85|125.18|232|0|0|0|
|control-base-noidb|home-10s|707.37|871.49|530.77|235|1|0|0|
|control-base-normal|home-10s|450.09|615.26|271.12|235|0|0|0|
|control-base-preview|home-10s|466.9|628.91|290.44|235|0|0|0|
|control-base-read|home-10s|349.17|511.54|174.04|232|0|0|0|
|control-base-source|home-10s|411.85|575.45|235.37|235|0|0|0|
|control-sealed-ipc|home-10s|351.62|516.14|174.46|232|0|0|0|
|control-sealed-noidb|home-10s|592.75|759.38|412.57|235|0|0|0|
|control-sealed-normal|home-10s|636.32|799.84|459.03|235|0|0|0|
|control-sealed-preview|home-10s|449.02|612.99|270.65|235|0|0|0|
|control-sealed-read|home-10s|365.82|531.05|186.82|232|0|0|0|
|control-sealed-source|home-10s|464.17|629.21|285.75|235|1|0|0|

独立空白 WebKitGTK、子集字体和系统字体各三次中位 224.62、226.16、227.72 MiB。冷首页改前 305.21、sealed 303.76 MiB，加载编辑器后 328.97 和 324.72 MiB。sealed 可视编辑不改字仍比冷首页多 145.26 MiB。正常编辑与撤销组 636.32 MiB，不走 IndexedDB 仍有 592.75 MiB。读写路径均能留下常驻，不能全部归因于草稿。关闭后的监听器净增与待写为零只覆盖已探测对象。弱引用、匿名脏页和 WebKit 缓存不能据此定性为泄漏。未强制回收产品、周期重启或删历史。

### Chromium 四篇共 36 MiB

|阶段|打开|格式|撤销|重做|再撤|稳定|关闭|+4|重开|+4|+60|+300|实际等待 s|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|base-hist|6.19|845.17|249.61|510.94|465.75|679.96|785.81|786.07|18.21|22.32|13.58|13.58|300.02|
|sealed-hist|176.62|282.88|451.99|682.76|645.0|290.64|410.56|410.85|19.9|30.57|13.63|13.64|8943.79|
|base-natural|10.72|722.33|776.21|763.97|129.02|320.73|441.07|441.34|17.78|21.85|13.63|13.63|300.03|
|final-natural|6.28|108.96|291.47|171.85|298.75|482.83|601.84|602.11|15.83|19.95|13.64|13.65|300.02|
|base-d2|4.22|225.18|127.83|164.22|128.22|160.71|9.54|9.64|12.87|13.26|—|—|4.02|
|sealed-diag|60.48|123.52|107.85|124.17|108.25|160.75|9.55|9.66|13.5|13.3|—|—|4.07|

前三种名称中的 hist 是原自然运行，natural 额外每步采集选区与首行。sealed-hist 实际等待 8,943.79 秒，宿主休眠影响该行，不能按 300 秒判。base-natural 与 final-natural 实际等待约 300 秒。d2、diag 是分配采样加显式 GC 的独立诊断，仅等 4 秒。四稿分别 25 个格式动作后逐步撤销、重做、再撤销，两个 natural 组各 400 次的首行与选区逐项相同。全稿逐步逐字哈希未采集。每步耗时包含读取界面的时间。

|命令|改前 p50|p95|最大 ms|改后 p50|p95|最大 ms|
|---|---|---|---|---|---|---|
|format|13.03|37.22|53.72|1.68|3.2|52.79|
|undo|15.21|46.5|81.38|4.46|46.68|71.8|
|redo|17.26|59.3|115.69|2.14|4.36|5.72|
|undo-again|15.41|42.05|95.49|3.31|46.8|52.56|

一组自然复验的首次撤销由 776.21 降至 291.47 MiB，重做由 763.97 降至 171.85 MiB，但关闭后 4 秒反升至 602.11 MiB，早先自然运行走势也不同。300 秒时约 13.65 MiB。不能把其中一次的低峰推广至所有编辑。`raw/base-d2/`、`raw/sealed-diag/` 展示到解析复用 sources、React 闭包、blockTexts 和夹具文稿集合等对象的最短可达路径。诊断关闭后约 9.55 MiB。按视图弱关联上次文本并局部比对逆编辑，复用可视编辑文本，减少重复展开。仍需区分运行时回收时机、持有者和复制峰值。

## 5. 长文、试写和可访问性

10,101,151 字节、20 万行、1 万节。每轮 180 帧，每帧 32 CSS 像素或跨约 1/180 全文。静态不相交窗口批量替换，保留末节正文、大纲 100 ms、位置记录 50 ms 和人工输入解除自动对齐。逐帧分布见 `report/rates.json` 及 `linux/jump-*/frames.json`，p95/p99 用最近秩。对照先按改前、sealed 交错做两轮，再对 rc 单独复测并加同机改前组，最后对改前与 verified 交错复核。最终 verified 的 D/E 两批共 12 轮均达到 55 帧/秒，跨段最低 59.94。逐轮分开列出。rc-A 跨段低至 6.13 fps。同机后续改前 C 组跨段也只有 13.74、17.80、13.22 fps，见 `logs/frame-control.log`。未观测到宿主温度警告。没有证据把慢帧全归因于单一改动，也不能凭某一批达标放行。

|组别|帧每秒|p95 ms|p99|最长|超过 18.18 ms|门槛|文件|
|---|---|---|---|---|---|---|---|
|base-a wheel1|60.42|19|22|22|14|通过|`linux/jump-base-a/frames.json`|
|base-a jump1|59.96|23|24|28|32|通过|`linux/jump-base-a/frames.json`|
|base-a wheel2|60.0|19|22|22|16|通过|`linux/jump-base-a/frames.json`|
|base-a jump2|60.0|22|26|26|35|通过|`linux/jump-base-a/frames.json`|
|base-a wheel3|60.02|19|22|24|14|通过|`linux/jump-base-a/frames.json`|
|base-a jump3|55.97|24|49|100|48|通过|`linux/jump-base-a/frames.json`|
|sealed-a wheel1|60.28|20|22|23|19|通过|`linux/jump-sealed-a/frames.json`|
|sealed-a jump1|59.98|22|25|26|31|通过|`linux/jump-sealed-a/frames.json`|
|sealed-a wheel2|59.98|19|20|21|11|通过|`linux/jump-sealed-a/frames.json`|
|sealed-a jump2|59.96|21|23|25|29|通过|`linux/jump-sealed-a/frames.json`|
|sealed-a wheel3|56.53|22|88|113|24|通过|`linux/jump-sealed-a/frames.json`|
|sealed-a jump3|59.94|22|25|26|33|通过|`linux/jump-sealed-a/frames.json`|
|base-b wheel1|60.3|19|21|21|16|通过|`linux/jump-base-b/frames.json`|
|base-b jump1|59.64|22|26|31|36|通过|`linux/jump-base-b/frames.json`|
|base-b wheel2|59.96|18|19|19|6|通过|`linux/jump-base-b/frames.json`|
|base-b jump2|59.98|21|24|27|31|通过|`linux/jump-base-b/frames.json`|
|base-b wheel3|60.36|19|21|21|10|通过|`linux/jump-base-b/frames.json`|
|base-b jump3|60.24|21|27|27|28|通过|`linux/jump-base-b/frames.json`|
|sealed-b wheel1|60.32|20|22|23|17|通过|`linux/jump-sealed-b/frames.json`|
|sealed-b jump1|59.33|22|28|36|32|通过|`linux/jump-sealed-b/frames.json`|
|sealed-b wheel2|59.98|19|22|23|16|通过|`linux/jump-sealed-b/frames.json`|
|sealed-b jump2|59.98|22|26|27|26|通过|`linux/jump-sealed-b/frames.json`|
|sealed-b wheel3|60.38|19|20|22|17|通过|`linux/jump-sealed-b/frames.json`|
|sealed-b jump3|59.33|23|28|49|28|通过|`linux/jump-sealed-b/frames.json`|
|rc-a wheel1|16.61|149|459|568|170|未达 55|`linux/jump-rc-a/frames.json`|
|rc-a jump1|11.96|182|459|876|180|未达 55|`linux/jump-rc-a/frames.json`|
|rc-a wheel2|19.78|102|167|441|167|未达 55|`linux/jump-rc-a/frames.json`|
|rc-a jump2|7.75|298|552|594|180|未达 55|`linux/jump-rc-a/frames.json`|
|rc-a wheel3|19.27|115|195|227|159|未达 55|`linux/jump-rc-a/frames.json`|
|rc-a jump3|6.13|461|1132|1163|180|未达 55|`linux/jump-rc-a/frames.json`|
|rc-b wheel1|23.49|100|173|321|150|未达 55|`linux/jump-rc-b/frames.json`|
|rc-b jump1|10.17|340|666|868|180|未达 55|`linux/jump-rc-b/frames.json`|
|rc-b wheel2|26.89|64|161|164|163|未达 55|`linux/jump-rc-b/frames.json`|
|rc-b jump2|14.2|139|215|300|180|未达 55|`linux/jump-rc-b/frames.json`|
|rc-b wheel3|31.01|60|154|301|135|未达 55|`linux/jump-rc-b/frames.json`|
|rc-b jump3|13.54|133|221|357|180|未达 55|`linux/jump-rc-b/frames.json`|
|base-c wheel1|26.45|76|122|145|154|未达 55|`linux/jump-base-c/frames.json`|
|base-c jump1|13.74|125|217|245|180|未达 55|`linux/jump-base-c/frames.json`|
|base-c wheel2|29.69|59|204|282|152|未达 55|`linux/jump-base-c/frames.json`|
|base-c jump2|17.8|107|224|387|180|未达 55|`linux/jump-base-c/frames.json`|
|base-c wheel3|35.29|55|86|123|143|未达 55|`linux/jump-base-c/frames.json`|
|base-c jump3|13.22|169|363|415|180|未达 55|`linux/jump-base-c/frames.json`|
|rc-c wheel1|31.15|73|176|264|136|未达 55|`linux/jump-rc-c/frames.json`|
|rc-c jump1|30.43|60|80|147|177|未达 55|`linux/jump-rc-c/frames.json`|
|rc-c wheel2|27.35|104|189|233|119|未达 55|`linux/jump-rc-c/frames.json`|
|rc-c jump2|9.08|275|446|588|180|未达 55|`linux/jump-rc-c/frames.json`|
|rc-c wheel3|14.77|116|322|4499|148|未达 55|`linux/jump-rc-c/frames.json`|
|rc-c jump3|18.86|118|188|212|179|未达 55|`linux/jump-rc-c/frames.json`|
|base-d wheel1|60.32|19|21|22|11|通过|`linux/jump-base-d/frames.json`|
|base-d jump1|59.41|23|27|29|43|通过|`linux/jump-base-d/frames.json`|
|base-d wheel2|60.4|18|19|19|2|通过|`linux/jump-base-d/frames.json`|
|base-d jump2|60.26|20|23|24|26|通过|`linux/jump-base-d/frames.json`|
|base-d wheel3|59.6|18|32|33|9|通过|`linux/jump-base-d/frames.json`|
|base-d jump3|60.26|21|23|23|26|通过|`linux/jump-base-d/frames.json`|
|verified-d wheel1|60.28|18|19|20|6|通过|`linux/jump-verified-d/frames.json`|
|verified-d jump1|59.98|21|22|23|24|通过|`linux/jump-verified-d/frames.json`|
|verified-d wheel2|59.66|18|25|36|6|通过|`linux/jump-verified-d/frames.json`|
|verified-d jump2|59.98|20|22|26|29|通过|`linux/jump-verified-d/frames.json`|
|verified-d wheel3|60.28|18|20|20|9|通过|`linux/jump-verified-d/frames.json`|
|verified-d jump3|60.26|20|22|24|20|通过|`linux/jump-verified-d/frames.json`|
|base-e wheel1|60.52|18|22|22|7|通过|`linux/jump-base-e/frames.json`|
|base-e jump1|60.0|21|26|26|20|通过|`linux/jump-base-e/frames.json`|
|base-e wheel2|60.0|18|20|21|9|通过|`linux/jump-base-e/frames.json`|
|base-e jump2|60.02|20|21|24|16|通过|`linux/jump-base-e/frames.json`|
|base-e wheel3|60.0|18|20|21|9|通过|`linux/jump-base-e/frames.json`|
|base-e jump3|59.96|20|22|29|26|通过|`linux/jump-base-e/frames.json`|
|verified-e wheel1|60.54|18|20|27|9|通过|`linux/jump-verified-e/frames.json`|
|verified-e jump1|60.0|21|22|22|25|通过|`linux/jump-verified-e/frames.json`|
|verified-e wheel2|59.68|18|23|34|9|通过|`linux/jump-verified-e/frames.json`|
|verified-e jump2|60.0|21|26|35|28|通过|`linux/jump-verified-e/frames.json`|
|verified-e wheel3|59.13|18|33|49|9|通过|`linux/jump-verified-e/frames.json`|
|verified-e jump3|59.94|19|23|24|18|通过|`linux/jump-verified-e/frames.json`|

`beforeC/D` 的 10 MB 首屏中位分别为 282.7 / 299.5 ms，`afterC/D` 为 293.2 / 293.4 ms。全文与大纲为 714.6 / 744.9 → 731.2 / 760.1 ms。各批 5 次。第五轮 260.05 / 683.10 ms 只作参照。A/B 首屏脚本缺 Git 元数据，保留失败与补跑。查找四次独立进程按查询分组，首帧和完整耗时分别取样本中位。分段处理前让出首帧，简单字符走快速匹配。原容差 15%。

|引擎|查询|前/后 n|首帧前 ms|首帧后|变化|完整前 ms|完整后|变化|15% 容差|
|---|---|---|---|---|---|---|---|---|---|
|chromium|无结果|20/20|13.1|11.8|-9.9%|20.95|23.45|+11.9%|通过|
|chromium|文末|20/20|14.15|11.05|-21.9%|23.1|25.4|+10.0%|通过|
|chromium|五万处|4/4|14.35|13.05|-9.1%|23.2|26.7|+15.1%|未达|
|webkit|无结果|20/20|15.5|10.5|-32.3%|19.0|18.5|-2.6%|通过|
|webkit|文末|20/20|18.5|10.5|-43.2%|26.0|25.5|-1.9%|通过|
|webkit|五万处|4/4|18.5|11.5|-37.8%|27.0|25.0|-7.4%|通过|

查找的数量与末项可见性由原检查约束，首帧改善无法抵销高命中完整耗时。三态定位复测标题改名和前方改动、段落、代码、表格、选区、182 px 延迟图、150% 字号、信纸和改宽，既有通过场景最终偏差不超过 1 px。滚动帧率与大纲延迟分别判断。

|场景|试写|正式文稿|
|---|---|---|
|进入与持久化|首页阅读、可视、源码，按中英文分开存试写|路径和标签绑定，各窗口草稿独立|
|表格与图表|表格入口、建图及快捷操作，负数、零、缺值、转义管线|共享命令，排序后仍按源坐标编辑，缺列和不规则表回退|
|历史与保存|键盘撤销重做，恢复后可另存副本|同样保留单步撤销，支持磁盘保存、另存、冲突和关闭确认|
|键盘焦点|最近文稿搜索、移除后定位相邻项或打开按钮|工具栏、对话框、菜单关闭后回到可见触发点。只读不可写|

实看 Chromium 和 WebKit 的首页、阅读、可视编辑、源码、设置、恢复、导出、失败提示和强制色。首页含 320×640、520×420、800×600、1120×800、1440×900、1920×1080，中英文与明暗主题，DPR 2 另测部分场景。未声明所有页面全笛卡尔积。`report/recovery-1.jpg` 中正式稿 320×480 大字号出现 “Mornin / g”。调整阅读标题随窄窗缩放，新增 Range 逐词断行断言。`report/closing-1.jpg` 中两引擎均为 “Morning / bird notes”。WebKit 单击移除时焦点不一定先落到按钮，改为删除行前显式移焦。系统 400% 与真实语音另验。

## 6. 出版与离线引擎

- WebKit 把共享字形的水映射为部首。早期系统打印还遇到未生成文件、单页误打对话框、正文提前卸载、CFF 子集出现大面积乱码与第四张空页。保留各失败稿和无文件日志。AppKit 保持文章挂载到导出面板关闭或重试，单独指定 Hiragino Sans GB 的 W3、W6 用于表意字，真实部首交给独立范围，显式等待字体。没有替换正文或按样张哈希修补。
- 仅在 QA 保存面板确认目标目录和名字后“存储为 PDF”。`output/native-verified/Field-notes.pdf` 三页，559 个汉字、罕见字和部首逐字比对，合法 ⽔、⽊、⽣、⺁ 保留，第 9 条标题和短段同页，代码与公式可见。`logs/copy-check-full.log` 采用 PDFKit 和 Poppler。字体嵌入及子集可查，Hiragino 的 pdffonts uni 为 no。两种提取器在本机通过，其他阅读器未保证，公式纯文本不保留上标语义。系统 CSS 分页页码未在样张出现。独立 CoreText 实验未复现 WebKit 的错误，单独字体测试不能替代应用导出。
- 16 份产品与导出试验 PDF 共 38 页，包括失败样张。逐页抽取、渲染并检查 `report/publication-1.jpg` 至 `publication-4.jpg` 和 `report/pages/`。Typst 样张有页码，表格跨页重复表头、224 格宽表、88 行长表、136 行代码、坏图提示、公式和多语言版式保留。图表调整字号与多行标签后，复杂甘特图在整页仍偏小。英文和中文技术稿、信纸、报告另列。生成时缺少部分候选字体有 warning，保留实际嵌入字体清单。系统 PDF 与 Typst 为不同排版引擎。按 814×1150 像素渲染，最后三次系统稿三页及 Typst 冷暖输出两页的同类灰阶差异均为零。与 CFF 乱码版本的前三页差异分别约 4.3%、6.4%、6.6%，详见 `logs/page-audit.log`。
- 离线首次使用可从导出面板选择官方 Typst 0.15.1 对应平台的本地归档。隔离缓存实测无包、损坏、错误架构、软链及超限拒绝，正确包和解包程序双哈希通过，冷暖缓存均可在断网条件编译。无包且无网络仍无法使用该引擎。系统 PDF 另行可用。选择器入口已接通，实测为原生导入函数与实编，未自动走完手选归档 UI。未将引擎塞入包，macOS arm64 引擎 45,029,488 B。见 `logs/sealed-import.log`、`logs/sealed-offline.log`。

## 7. 安装、环境和工作流

- 本机检查包括离线冻结安装、缺 dist 预期拒绝、145 个文件两次逐项相同、3,597 个前端测试、Rust 376 个含 md-typst 67、性能脚本 150、排版 46/46、TypeScript、fmt、Clippy、deny、隐私、许可证、字体、工具、分发脚本、按需加载与大小。前端 13.16 MB 在 15.00 MB 前端上限内。这个数字不代表安装包合格。
- macOS arm64 verified 可执行文件 13,048,576 B。独立 QA 标识验证退出、恢复、拼音、拖入与显式打开。同版隔离覆盖、坏包拒绝、回退、再升级、移除后配置检查与双窗另存分开执行。系统文件关联、VoiceOver 逐控件和 400% 未验。未更改真实默认值或权限。
- Linux arm64 sealed 的 deb 14,008,158 B，AppImage 115,665,416 B。私有 dpkg 根下可替换、回退、卸载，测试配置保留。依赖元数据有警告，未验证干净系统依赖解析。缺 FUSE，直接启动 127，解包后能启动。Orca 有窗口证据，控件语音不完整。x86_64、Wayland 和桌面输入法待验。没有据此宣称全部平台包尺寸合格。
- Windows 仅 GNU 交叉检查。`handoff/windows-acceptance.md` 和只读脚本给出 NTFS、WebView2、微软拼音、NVDA 和安装回退复验。无实际 Windows、正式签发件、真实升级服务和授权签名环境。未尝试修改计费、绕过门禁或触发发布。

## 8. 失败、重试和未覆盖

|问题|实际结果与处置|证据|
|---|---|---|
|受限卷|改前 OS 45 后两份 9 B 残留。现在写入前拒绝，需另选合适的卷。|`logs/exfat-base.log`、`logs/sealed-exfat.log`|
|输入边界|改前 22/38 丢失。开发与封存均为 0/38。突然断电和全部事务交错未知。|`raw/base-edges.jsonl`、`raw/sealed-edges.jsonl`|
|平台判定|rc 工具门禁发现打印模块直接判定平台。改用既有 detectPlatform，完整工具检查重新执行。|`logs/closing-tools.log`、`logs/verified-tools.log`|
|初始代码检查|中期 Clippy 报错，修复后原检查通过。父目录缺失的错误类型也已恢复。|`logs/dev-clippy.log`、`logs/dev-clippy2.log`、`logs/sealed-clippy.log`|
|首屏与工具|无 Git 元数据的快照无法读取 HEAD。保留 A/B 报错，在原仓库指定独立生产 dist 完成 C/D 和工具检查。|`logs/beforeA-first.log`、`logs/beforeC-first.log`、`logs/retry-tools.log`|
|模拟导出|首次各 5/16。校验脚本处理光标、Typst 转义和异步状态后各 16/16。未覆盖真实文件选择器。|`raw/extra-webkit.jsonl`、`raw/retry-webkit.jsonl`、`raw/retry-chromium.jsonl`|
|打印与映射|早期无文件、误打印面板、CFF 复制乱码及尾空页。多次未定位到导出控件或未确认目录时没有保存。最终三页，系统页码仍缺。|`logs/proof.log`、`logs/final-mac.log`、`logs/verified-print.log`、`logs/verified-folder.log`、`report/publication-1.jpg`|
|界面复验|第一次脚本变量冲突，落到工作区既有 dist，且使用了不存在的 chunks 命令。独立 candidate 确认 WebKit 焦点失败，修复后 rc 两引擎通过。|`logs/candidate.log`、`logs/candidate-smoke-webkit.log`、`logs/rc-smoke-webkit.log`|
|堆与长测|诊断首次超时，重试完成。一轮休眠使等待失真，保留原值和新对照。Linux PSS 仍超预算。|`logs/base-diag.log`、`logs/base-d2.log`、`report/hist.json`、`report/mixed.json`|
|引擎与打包|无包断网首编失败，损坏、错架构等按设计拒绝。AppImage 缺 FUSE 返回 127。私有 dpkg 根存在依赖清单警告。|`logs/sealed-offline.log`、`logs/sealed-import.log`、`logs/system-direct.log`、`logs/system-deb.log`|
|性能未达|五万命中完整结果超过容差。rc 程序跨段首组低至 6.13 帧/秒，帧时保留所有轮次。|`report/search.json`、`report/rates.json`|
|平台与 CI|Orca 未逐项确认，Windows 只有 GNU 检查。远端任务失败且零步骤。|`logs/system-orca-voice.log`、`logs/system-windows.log`、`raw/ci.json`|

## 9. 第五轮第 10 节原 15 项逐项复核

|原项|状态|证据范围|风险与影响|文件|
|---|---|---|---|---|
|关闭和退出|本地通过|取消、失败后留稿、退出保存、保留草稿和重开已验证。断电另验。|异常终止单判|`logs/mac-app.log`、`logs/sealed-recovery.log`|
|试写另存|本地通过|中英文各自保存与恢复，操作中继续输入、取消和写入失败保留原内容。|保留平台复验|`logs/sealed-recovery.log`、`logs/sealed-webkit-round5-notebook.log`|
|后台保存|部分通过|冻结、解冻、配额和回执次序有覆盖。无法写入时依赖用户及时另存。|跨版本回退阻塞|`logs/sealed-frozen.log`、`raw/quota-chromium.jsonl`、`linux/compat/compat.json`|
|多标签连续性|本地通过|双引擎 4、8、12 标签与四稿逐步核对选区、历史和首行，Linux 每轮核原稿。|内存另判|`logs/sealed-tabs-chromium.log`、`logs/sealed-tabs-webkit.log`、`raw/final-natural/steps.jsonl`|
|三态定位|本地通过|第 512 节、非标题、代码、表格、延迟图、变宽与字号等保留原断言。|限指定语料和窗口|`logs/sealed-chromium-round5-anchor.log`、`logs/sealed-webkit-round5-anchor.log`、`logs/sealed-webkit-round4-navigation.log`|
|阅读进度|本地通过|阅读返回、文末、主动操作解锁，原有大纲与位置节流未调整。|慢帧单判|`logs/sealed-chromium-round3-navigation.log`、`logs/sealed-webkit-round3-navigation.log`、`report/rates.json`|
|格式无损|本地通过|源坐标、负数、转义、单步撤销及再次撤销。400 步选区与前版逐项一致。|复杂嵌套仍需扩展|`logs/sealed-chromium-round4-editor.log`、`report/edits.json`|
|全文查找|部分通过|两引擎首帧均改善，计数、文末定位正常。Chromium 五万命中完整结果增加 15.1%。|超 15% 阻塞|`report/search.json`、`perf/afterD/search-chromium.json`|
|构建门禁|本机通过|冻结安装、缺 dist 拒绝、145 项一致、类型、依赖、隐私和体积。远端八项无步骤。|远端与签发阻塞|`verified-dist-1.sha256`、`verified-dist-2.sha256`、`logs/verified-test.log`、`raw/ci.json`|
|首页与正式文稿|部分通过|共享表格操作、建图入口、撤销和不规则表回退。试写隔离、正式文件的多标签与磁盘操作仍有区别。|需扩展混合表和键盘链路|`logs/sealed-chromium-round5-notebook.log`、`logs/rc-smoke-webkit.log`|
|回访首页|本地通过|清空搜索、打开、删除后焦点移向相邻记录，两引擎冒烟通过。|系统读屏另验|`logs/rc-smoke-chromium.log`、`logs/rc-smoke-webkit.log`|
|上下文命令|部分通过|取消、冲突、失败重试与两窗恢复通过。ExFAT 写前拒绝，无新正文。|NTFS 与强杀窗口阻塞|`logs/sealed-exfat.log`、`logs/sealed-race.log`、`fs/checks-final.jsonl`|
|导出与打印|部分通过|三页系统 PDF 559 字符一致。离线归档可导入。系统页码缺失，甘特标签仍小。|跨平台与出版验收未闭合|`output/native-verified/Field-notes.pdf`、`logs/sealed-import.log`、`report/pages.json`|
|品牌与辅助功能|部分通过|保留湖景、暖纸、陶红和小写 m。修复大字号断词及 WebKit 焦点。|语音与系统 400% 阻塞|`report/closing-1.jpg`、`logs/system-orca-voice.log`|
|工程归属|部分通过|卷能力、交接重组、历史复用与查找各有独立实现和测试。仍需解释 WebContent 常驻。|120 MB 阻塞|`report/controls.json`、`report/mixed.json`、`raw/sealed-diag/settled.heapsnapshot.json`|

## 10. 十一维独立重评

按功能有效性、可恢复性、性能和实机证据重新判断。各项满分 100。未以平均分决定发行。

|维度|第五轮|本轮|判断依据|
|---|---|---|---|
|数据可靠性|88|91|卷拒绝前后目录一致，新增边界从 22 次漏失降至 0，双窗导出相符。保留旧版覆盖和未验证卷的扣分。|
|编辑|90|91|小稿整稿写入减至 7 次，格式与历史保留选区。再次撤销尾延迟和长任务仍需优化。|
|阅读|90|90|三态定位与末节验证保留。最终 D/E 的 12 轮均达标，之前出现极慢帧，暂不加分。|
|UI/UX|87|89|英文窄窗 150% 已按整词换行，最近记录返回焦点通过。复杂表格与对话框仍需系统辅助技术复验。|
|品牌|87|87|湖景、纸色、陶红、小写 m 以及暗色表现一致。没有额外识别性研究可支持加分。|
|性能|64|61|输入和查找首帧改善，整机进程树仍超预算，跨段慢帧、关稿时堆高峰和高命中完整结果影响放行。|
|导出|86|89|系统 PDF 盲测区分合法部首，双哈希导入能离线编译。页码、甘特标签和跨阅读器映射未闭合。|
|架构|88|89|文件保护与日志完整性在独立层验证，减少编辑态重复展开。跨存储竞态及运行时常驻仍复杂。|
|跨平台|72|73|补 macOS 双窗真恢复和 Linux 隔离版本往返。Windows 无实机，FUSE 启动失败。|
|辅助功能|73|74|键盘焦点、窄窗和强制色证据增强。Orca 只覆盖部分播报，VoiceOver、NVDA 与系统放大缺证。|
|发行成熟度|61|63|重构建、实际回退演练和失败追溯更完整。远端未运行，正式升级、签发、安装和平台条件仍缺失。|

## 11. 交接

完整项目补丁 `delivery.patch` 相对 HEAD，增量 `round6-only.patch` 相对启动树。因两者内容基底相同，补丁可以字节一致。只选择一份，在隔离索引执行检查和实际应用后比对目标树。`delivery-manifest.tsv`、`added.tsv`、`logs/patch-verify.log` 与 `handoff/round6.md` 说明文件清单和最短复验方法。保留未完成的实机、签发、远端与内存门禁。离线验收资料不含用户绘图、生产资料、私有配置、签发材料或可分发安装器。
