# MarkdownBuddy 0.1.0 · 第七轮整改与发行复核

2026-12-19，上海。**0.1.0 继续暂缓正式发行。** 最终 folio 的 Linux 长测为 270 次、1804.90 秒，首页即时 904.16 MiB，60 秒 651.34 MiB，300 秒 651.29 MiB。预算 114.44 MiB。最终滚动 6/36 轮低于 55 fps。查找 88 对中首帧 32 对、完整结果 15 对回退超过 15%。多语言首跑 46/48，WebKit 重试仍有失败。Windows、系统辅助技术和远端 CI 尚未完成。

## 程序和证据归属

HEAD 为 aab9a52915e4d7378b13d3146d152d115e82cb03。启动树为 de1c9608bf1735d34298991133622562d301cbf7，保留前六轮工作。独立 round7 目录内保存样张、源码差异和原始记录。下表均为产品阶段树。交付树另含最终发行文档，见 delivery.tree。包内不分发 QA 可执行程序。

| 阶段 | 产品源码树 | Linux aarch64 SHA-256 | macOS QA arm64 SHA-256 |
|---|---|---|---|
| before | 90586a4c22ef42067333d0fa4f464ee23c2bcc6d | f7d64f7e83b5d6d26a3d781e08d6cff0aceb5be335abf7c2498988b426dc0db4 | f2e49050866ab62d6f82406caf5b5d23d2f834f25c515711b14ecd881120ddec |
| sealed | 93572792e5dfa2b4c98e4eae1191aa9dbd48e542 | 无 | f7968225aefe669b3112f844e87b411a5c9928cc2fcce54c18bc834574d3b963 |
| rc | 1bc4a020d16e962ead84ed247c688652ecf7ea3d | 无 | 252ce27351accb2abb917383c3065271476dae474b5adb40aa51aa86c95b35a1 |
| verified | f5cac8673082259d98bf38f30342ab7fde50c474 | 57a478f92d4990a03bbc4d4cfd540ddce24f0829378cf224d1f06d263dc1deb1 | 47ca417bb187ba4460be35aad60f2ded028db1885c9d846a59a71b9b036640bd |
| menu | 221ee833a41176a8cef9dd511814f6f2b9e3bfd3 | 无 | 8d42d3961afd8d9e01e7c9f590d60aa4af508408388ab3d9c6c6282e0cfb0df5 |
| folio | 402454627e8a48b60fdcd296e9705076677114b2 | 9b300cbc86df598757445651f95eae4db4babdbae6b2b0b45cd55247d81593d3 | 9a2b19adee58547314bdc3ea8e49b63cc3621c1b7f31b28b9133cc497ad521da |

- before 使用第六轮 verified 的 Linux 程序及前端。第六轮 macOS 摘要只用于识别来源。上一轮的 263 次、1,803.33 秒、657.18 MiB 和 Chromium 五万命中 +15.1% 保留为历史结果。
- sealed 保留早期六页、空页、错字及窄窗口挂载失败。rc 绑定三页修复和 WebKit 跨段 50.29 fps 的试跑。verified 绑定中期长测、两次离线构建、48 组界面、早期出版及堆诊断。
- menu 增加 macOS 原生词表与会话同步。folio 仅在 menu 上追加 Typst 模板和测试。最终两次离线构建均有 145 个前端文件，Linux 构建输入逐项一致。macOS 包有单独 QA 标识和本地 ad-hoc 签名。
- 真实索引原始 SHA-256 为 02a0a7d62769eb0f69e0288927fc1d88799d7e0c2c48817b03171e07874c0aa6。补丁日志记录真实索引复核与临时索引写树。保留的 SVG 仍在工作区，已从交付树和包中排除。

## 一、Linux 内存

12 份合成稿共 108 MiB，单次混合包含重开、编辑区选中、写入、撤销、重做、再次撤销、回阅读和关页。下表均为全进程树 PSS，单位 MiB。保留关页后最早采样、退出循环即时值和统一首页值，严禁用空宿主抵扣。

| 独立程序 | 重开 | 混合秒数 | 最后关页 | 循环退出即时 | 统一首页 | 60 秒 | 300 秒 |
|---|---|---|---|---|---|---|---|
| before | 216 | 2630.85 | 1390.25 | 658.29 | 658.21 | 656.61 | 577.31 |
| verified | 216 | 2062.87 | 1139.92 | 763.96 | 733.65 | 615.40 | 614.20 |
| folio | 270 | 1804.90 | 1182.38 | 904.16 | 785.43 | 651.34 | 651.29 |

| 300 秒 | 宿主 | WebContent | 网络 | 全树私脏 | DOM | 未完成写入 | 监听净增 | 存活编辑器节点 | IDB 累计文本码元 | 数据 / 缓存字节 |
|---|---|---|---|---|---|---|---|---|---|---|
| before | 120.59 | 363.43 | 93.29 | 393.43 | 375 | 0 | 0 | 0 | 2485623568 | 30224384 / 8192 |
| verified | 167.78 | 349.56 | 96.86 | 431.73 | 375 | 0 | 0 | 0 | 2476645632 | 30224384 / 8192 |
| folio | 157.70 | 402.05 | 91.55 | 470.59 | 375 | 0 | 0 | 0 | 3114604168 | 30224384 / 8192 |

folio 的 300 秒 PSS 比本轮改前高 73.98 MiB，比中期 verified 高 37.09 MiB。关页到 60 秒时 WebContent 从统一首页的 536.16 MiB 降至 402.07 MiB，之后四分钟只又下降约 0.02 MiB。300 秒宿主自身已达 157.70 MiB。

进程详情见 linux/mix-*/native-memory.json，原文哈希见各目录 before.json 和 after.json。raw/*-maps.jsonl 单独列出 WebContent 匿名映射中私脏超过 1,000 KiB 的分布。folio 运行期间宿主墙钟曾大幅跳变，时间门槛依据容器单调时钟。映射采集间隔见 report/map-gaps.tsv。其中约 3,615、3,605 和 914 秒的三段墙钟空档未计入混合操作时长。主机存在其他负载，保留所有异常轮次，不能把差值全部归因于代码。

### 持有链与证据边界

- 文稿复用状态只携带复用类型、来源及坐标，结束规划时释放 carried 对照表。正文块文字仍用于阅读和查找。没有删历史、强制垃圾回收、重启或隐藏进程。
- 在 36 MiB Chromium 四份文稿上，分别做 25 次格式操作、撤销、重做和再撤销，两个程序各有 400 条逐步断言。编辑中可沿 React Fiber 的 pendingProps.text、CodeMirror 的 cmTile → view → plugins → beforeinput 闭包，以及以 view 为键的 WeakMap → source 找到约 20 MiB 的字符串或后备存储。路径可能共享底层数据，不能直接相加。关闭后大字符串的可见路径转向测试环境的 documents Map。raw/heap-*/ 中有持有路径、分配样本、操作与堆统计。原始快照的哈希已保留，因磁盘紧张已清理 scratch 中的临时快照。快照可能引起回收，不能替代自然稳态。
- 另跑原生四次短诊断，不计入长测。下列分子是可解引用对象，分母是跟踪数。WeakRef 仍能取值并不等于存在强引用。历史、React 属性、预览缓存、文稿 Map、异步写回闭包及 IDB 输入可在界面卸载后短期存留。Map 大小与存活对象需分别看待。

| 程序 / 回首页 60 秒 | PSS | 文稿 | 缓存条目 | 预览对象 | 历史 | React props | 草稿闭包 | IDB 输入 | Map 容量 |
|---|---|---|---|---|---|---|---|---|---|
| before | 1009.07 | 12/12 | 11/24 | 1/8 | 4/9 | 6/18 | 0/8 | 4/16 | {"tabStash": [0], "pendingMap": [0], "journalHeads": [0, 1, 1, 1]} |
| folio | 950.6 | 12/12 | 17/24 | 3/8 | 5/9 | 10/18 | 2/8 | 8/16 | {"tabStash": [0], "pendingMap": [0], "journalHeads": [0, 1, 1, 1]} |
| verified | 1146.48 | 12/12 | 16/24 | 2/8 | 6/9 | 9/18 | 2/8 | 8/16 | {"tabStash": [0], "pendingMap": [0], "journalHeads": [0, 1, 1, 1]} |

- 最终短测在 60 秒时，文稿暂存 Map 和待写 Map 的容量均为 0，仍能取到 5/9 个历史对象与 2/8 个草稿闭包。300 秒长测中即使无编辑器节点及待写事务，宿主、网络和 WebContent 仍占用较大 PSS。累计写入码元表示复制压力。异步解析、引擎分配器与 IndexedDB 内部副本分别占用多少尚不能确定。没有足够证据将全部剩余内存归为某个组件的泄漏。下一次需在同一版本采集 WebKit 原生分配栈和解析任务生命周期，保持预算不变。

## 二、首屏、滚动和查找

使用同一 10,101,151 字节、20 万行、1 万节文稿。首段可见与完整大纲分别计时，Chromium Element Timing 另存 report/paint.tsv。folio 首段在 Chromium 为 59.4–70.1 ms，在 WebKit 为 26–35 ms。完整大纲分别为 601.2–676.2 ms 和 545–632 ms。首段 DOM 观测不能替代系统合成器帧率。

| 程序 / 引擎 | 模式 | 逐轮 fps，原顺序 | 慢轮 |
|---|---|---|---|
| before-a / WebKitGTK | jump | 56.78、58.42、57.64 | 0 |
| before-a / WebKitGTK | wheel | 58.77、59.98、59.98 | 0 |
| before-a / chromium | jump | 60.00、60.00、60.00 | 0 |
| before-a / chromium | wheel | 60.00、60.00、60.00 | 0 |
| before-a / webkit | jump | 60.34、57.71、58.37 | 0 |
| before-a / webkit | wheel | 59.29、57.55、59.05 | 0 |
| before-b / WebKitGTK | jump | 13.84、11.81、10.54 | 3 |
| before-b / WebKitGTK | wheel | 25.36、22.32、26.49 | 3 |
| before-b / chromium | jump | 60.00、60.00、60.00 | 0 |
| before-b / chromium | wheel | 60.00、60.00、60.00 | 0 |
| before-b / webkit | jump | 59.70、58.98、58.61 | 0 |
| before-b / webkit | wheel | 59.56、57.77、58.69 | 0 |
| before-c / WebKitGTK | jump | 28.72、22.39、17.61 | 3 |
| before-c / WebKitGTK | wheel | 44.42、39.03、42.98 | 3 |
| before-d / WebKitGTK | jump | 59.58、60.00、59.96 | 0 |
| before-d / WebKitGTK | wheel | 57.82、60.00、60.00 | 0 |
| folio-a / chromium | jump | 60.00、60.00、60.00 | 0 |
| folio-a / chromium | wheel | 60.00、60.00、60.00 | 0 |
| folio-a / webkit | jump | 52.16、56.28、56.41 | 1 |
| folio-a / webkit | wheel | 57.93、57.77、58.06 | 0 |
| folio-b / chromium | jump | 60.00、60.00、60.00 | 0 |
| folio-b / chromium | wheel | 60.00、60.00、60.00 | 0 |
| folio-b / webkit | jump | 59.07、57.38、59.37 | 0 |
| folio-b / webkit | wheel | 59.23、59.98、60.04 | 0 |
| folio-c / WebKitGTK | jump | 40.60、35.24、43.28 | 3 |
| folio-c / WebKitGTK | wheel | 40.66、55.61、58.65 | 1 |
| folio-d / WebKitGTK | jump | 59.66、49.75、60.30 | 1 |
| folio-d / WebKitGTK | wheel | 60.24、60.00、59.66 | 0 |
| rc-pilot / webkit | jump | 50.29 | 1 |
| rc-pilot / webkit | wheel | 56.52 | 0 |
| verified-a / WebKitGTK | jump | 57.69、60.16、47.87 | 1 |
| verified-a / WebKitGTK | wheel | 60.06、59.64、59.56 | 0 |
| verified-b / WebKitGTK | jump | 13.65、10.98、15.08 | 3 |
| verified-b / WebKitGTK | wheel | 24.98、27.53、24.94 | 3 |

最终慢轮的程序、轮次、模式和帧率为 folio-c 1 wheel 40.66、folio-c 1 jump 40.60、folio-c 2 jump 35.24、folio-c 3 jump 43.28、folio-d 2 jump 49.75、folio-a 1 jump 52.16。WebKit 的 52.16 fps 跨段轮中，最慢帧 60 ms，当帧滚动写入计时 0 ms，整轮写入最大值 1 ms。Linux folio-c 另取 90 帧，DOM 新增 3,908、删除 1,557、测量 300 次耗时 219 ms，rAF 回调 769 ms。测量与回调存在重叠。folio-d 同样 90 帧，新增 3,973、删除 1,590，测量 303 次用时 140 ms，rAF 回调 448 ms。相近的 DOM 变动量对应不同耗时。另一次 180 帧的跨段慢轮出现 404 ms 帧。证据指向跨段挂载、布局及调度的共同影响，尚不能单独锁定绘制，未以减小语料或降低可见区域掩盖问题。

查找短段使用字面量快速匹配。含代理对的结果按码点定位，长段保留分片扫描。保留每个查询的输入后首帧和完整结果，按同一引擎、批次及查询配对。末项通过代表查询单独检查，零命中检查空列表，文末检查第 4 项，五万命中检查第 50,000 项以及实际遮挡。

| 引擎 | 查询 | 配对数 | 首帧超限 | 完整结果超限 | 完整最大回退 | 两边计数正确 |
|---|---|---|---|---|---|---|
| chromium | 0 | 20 | 7 | 0 | 0.91% | 20 |
| chromium | tail | 20 | 7 | 1 | 84.26% | 20 |
| chromium | 50000 | 4 | 0 | 0 | 7.59% | 4 |
| webkit | 0 | 20 | 6 | 5 | 177.78% | 20 |
| webkit | tail | 20 | 10 | 8 | 61.11% | 20 |
| webkit | 50000 | 4 | 2 | 1 | 76.47% | 4 |

Chromium 五万命中完整结果四对变化分别为 −42.13%、+7.59%、−5.58%、+4.59%。WebKit A 批从 17 ms 增至 30 ms，回退 76.47%。这一对的首帧也从 3 ms 变为 16 ms。首帧时序可以解释部分波动，其他超限仍需分离索引扫描与结果渲染。逐轮原值、数量与末项记录见 report/search-results.tsv 和 report/search-pairs.tsv。

## 三、多语言与辅助标签

中英文各 417 个界面键。注册表、格式化器、编辑器提示、导出词表和 macOS 21 个菜单标签集中维护。缺失、重复、空值、多余键、占位符及非法回退有自动测试。语言切换检查正文、选区、撤销重做、当前标签、草稿和搜索辅助名称。中文 CJK 与英文整词断行分别检查，混排、代码、公式、表格、图表、缺图及错误提示保留截图和辅助树。

| 矩阵或诊断 | 场景数 | 通过 | 失败组合 |
|---|---|---|---|
| verified | 48 | 48 | 无 |
| folio | 48 | 46 | webkit zh-CN-light-320x640, webkit en-US-light-320x640 |
| folio-retry | 24 | 23 | webkit zh-CN-dark-800x600 |
| folio-error-probe-1 | 2 | 1 | webkit zh-CN-light-320x640 |
| folio-error-probe-2 | 2 | 2 | 无 |
| folio-error-probe-3 | 2 | 1 | webkit en-US-light-320x640 |
| resize-1 | 3 | 3 | 无 |
| resize-2 | 3 | 3 | 无 |
| resize-3 | 3 | 3 | 无 |

folio 首跑中 Chromium 24/24，WebKit 22/24。两个 320×640 浅色配额场景报错。全矩阵 WebKit 重试 23/24，中文深色 800×600 恢复场景出现空错误栈。独立配额诊断捕获 ResizeObserver loop completed with undelivered notifications。原始断言保留。系统注入的听写、自动填充和窗口命令仍由 AppKit 控制。未存语言的菜单起始值为中文，设置变化后同步。静态扫描检查了 27 个 TSX 文件、119 处动态属性，发现 1 处带单词的固定片段，来自示例文件名 field-notes.{language}.md。未在 JSX 组件中发现按中英文标签字面值分支。浏览器辅助树无法代替读屏实测，所有可见文字及第三方界面仍需实机审校。

最终前端 3,606 项通过，含 desktop 1,408、md-export 270、md-render 1,567、md-editor 331、md-tokens 30。菜单版本独立运行 Rust desktop 库 224 项通过。两版本的 Rust 文件相同。性能工具测试 150 项通过，实际耗时按原始交错结果判定。

## 四、出版

- 同一份合成盲稿，AppKit 实际纸面分页，中英系统打印各三页。首次 folio 中文保存未进入目标目录，保留日志。publication/folio-zh-retry 和 folio-en-retry 在新目录保存成功。页脚逐页可提取，第 9 条与短段同在第 3 页。PDFKit 与 Poppler 的 559 个汉字、合法部首和罕见字序列、标点及代码一致，未做 Unicode 等价替换。系统字体含 HiraginoSansGB W3/W6，部分子集没有显式 ToUnicode，不能保证其他阅读器一致。
- verified 中文 Typst 的 PDFKit 会把段尾“档。”排在正文前。不同字体和八组页边距对照后，只在中文段落引入 Libertinus Serif 西文字形，保留 Noto 中文字族。folio 冷暖缓存中英文各两页，双提取顺序恢复，标题和第 9 条短段同在第 1 页。实际字体及子集见每个 PDF 的 fonts.txt 或 .fonts。空引擎、断网且无包、缺件、损坏、错架构、超限和软链均拒绝。离线安装 Typst 0.15.1 后重新注入坏包，原引擎摘要不变。
- 图表画布 640×204，任务标签两行、15 px，六个日期无重复。未把正文转为图片。两条公式以数学上标呈现，系统复制得到 E=mc2 和 y=x2，Typst 使用数学斜体码点，均缺源码中的 ^。report/copy-details.json 分开记录源码、视觉字形及除空白后的次序。逐字源码复制仍失败。

## 五、平台与回滚

Linux 合成草稿双向迁移 before ↔ verified 为 6/6，before ↔ folio 为 6/6。关闭后保留隔离配置、草稿和原文副本，核对保存与再升级。该测试仅覆盖已解包程序的数据兼容性。Windows WebView2、NTFS、微软拼音、NVDA、400% 系统放大和安装卸载没有本轮实机证据。macOS 26.5.1 arm64 上验证了独立 QA 应用菜单、退出保护和真实系统打印。VoiceOver、系统放大、真实输入法、完整升级与回滚仍待验。Linux 是 aarch64 容器中的 WebKitGTK 2.54.0、Xvfb 虚拟 X11 和软件渲染。x86_64、真实 Wayland 和 X11 桌面、FUSE、Orca 逐控件播报及实际安装链待验。远端 CI 与计费状态未变更、未复核，未正式签名、公证、上传、发布、提交、推送或打标签。

## 六、复验和交付

1. 对照 ZIP 旁的 .sha256 校验压缩包。解压到新目录，进入 round7，运行 python3 scripts/verify.py，再断网打开 index.html。检查筛选、图表、详情、图片、PDF 与底部证据表。最终解压验证回执另存于 ZIP 旁的 round7-validation。
2. 查看 report/bindings.tsv 和 baseline/final-linux.sha256。以独立 Git 索引应用 patches/current.patch 或 patches/round7.patch，两者各自从指定基准出发，写出的树必须与 delivery.tree 一致。
3. Linux 使用全新 QA 目录与 XDG 配置运行 scripts/mix.py。保留 12 份 108 MiB 合成稿、至少 216 次重开且至少 1,800 秒混合操作、首页即时与 60/300 秒样本。按程序 SHA-256、同机交错批次、每个查询和每轮 180 帧逐项判定。
4. 以 Chromium 和 WebKit 各跑中英、明暗、六个窗口尺寸、DPR 2、正文 150%。复验 320×640 配额及 800×600 恢复，保存截图和辅助树。用 PDFKit 与 Poppler 分别核对双语系统打印和 Typst 冷暖缓存的每一页。
5. 只读检查见 handoff/preflight.sh 与 handoff/windows-check.ps1。真实读屏、输入法、系统放大及安装生命周期另附逐控件记录、升级前后草稿和原文哈希。

所有程序失败、指标超限和重试分别见 report/failures-and-retries.tsv、report/log-index.tsv 和 logs/exit.tsv。脚本无界面的失败只有日志。页面可见的失败保留可取得的截图，未捕获的图像不作补造。

## English summary

**Release remains on hold at 0.1.0.** The final folio executable completed 270 reopenings over 1804.90 active seconds. Full process-tree PSS at loop exit, 60 s and 300 s was 904.16, 651.34 and 651.29 MiB against 114.44 MiB. Of 36 final scroll runs, 6 were below 55 fps. Of 88 matched search pairs, 32 exceeded the 15% first-frame tolerance and 15 exceeded it for complete results. The original folio locale matrix passed 46 of 48 combinations. WebKit reported intermittent errors during quota and recovery testing.

Three-page bilingual AppKit PDFs and the Typst mixed-script ordering fix were verified with both PDFKit and Poppler. The superscripts remain visually correct but omit the source caret during copy. Linux object probes cannot establish the remaining native allocations. Real Windows, assistive technology, installation lifecycle, remote CI and production signing remain open.

1. Verify the adjacent ZIP checksum. Extract into a fresh folder, run python3 scripts/verify.py from round7 and open index.html offline. Check all charts, controls, images, linked artifacts and details.
2. Use report/bindings.tsv to identify each binary. Apply each patch to its own temporary Git index and compare the resulting tree with delivery.tree.
3. In an isolated Linux profile, reopen the 12 synthetic files totaling 108 MiB at least 216 times over at least 1,800 seconds. Sample the entire process tree immediately, at 60 seconds and at 300 seconds. Keep every 180-frame wheel and jump run and all search pairs.
4. Repeat both languages, six viewport sizes, two themes and both engines at DPR 2 and 150% text. Recheck quota at 320×640 and recovery at 800×600. Compare the PDF text from both readers, including the two formula strings and heading 9.
5. Run the read-only preflight for the relevant OS. Record real screen-reader speech, IME, zoom and installation evidence in a disposable QA account.
