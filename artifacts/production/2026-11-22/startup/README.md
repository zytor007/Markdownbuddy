# 10 MB 文档首次打开与首次编辑

Debian 13 arm64，WebKitGTK 2.54.0，Openbox，1440 × 1024 Xvfb 软件绘制。使用本地 deb 的 release 构建和 10,101,151 字节语料。`9d81c96` 连续两组、共十次以全新用户配置直接启动，正文首屏像素出现在 1108.3–1492.7 ms。扩展空闲内存探针后，按原命令复测同一生产包另得 1700.3 ms。合计 11 次中有 10 次低于 1.5 秒。从“最近文件”点击至可读帧的五次耗时为 793–832 ms，每次均保留 10,000 个标题。[语料生成方法](../performance/README.md) · [原始读数及对照组](9d81c96-timings.json) · [首屏截图](9d81c96-first-screen.png)

## 字体扫描与首次打开

安装 `9d81c96` 后，Linux 在后台检测中文字体。测试将单次 `fc-list :lang=zh` 延迟 4 秒，用 WebKitWebDriver 在窗口坐标命中指定段落。旧包 `c1d0633` 在 4394.8 ms 完成查询、4436.7 ms 显示段落。新包在 340.1 ms 显示段落，查询于 4336.2 ms 完成。[逐项计时](font-order.json) · [查询期间的正文](font-during-scan.png)

使用系统字体、取消人为延迟后，同机复装旧包的五次正常启动也在 1105.4–1389.1 ms 内出现正文。两组正常耗时相近。更早的 `f5b16c7` 在另一轮宿主负载下测得 2079–3908 ms。慢查询对照验证了字体扫描期间仍可打开文档，正常启动读数需连同宿主、显示方式及缓存条件一起比较。[旧版本历史读数](f5b16c7-native.json) · [两个本地安装制品与资源哈希](9d81c96-packages.json)

同一安装包打开 1 MB 样本时，五次从最近文件点击到首个可读帧为 199、204、207、218、199 ms。语料由 `makeLargeDocument()` 生成，共 1,002,143 字节、20,000 行。五次均显示 1,000 个标题。以 `recent-open.py <文档> <输出> --expected-headings 1000` 可复测本地 WebKitGTK 路径，计划中的 CI Playwright trace 仍待生成。[两种文档的逐轮读数](9d81c96-timings.json)

已安装对应 deb 和 WebKitWebDriver 的 Debian 桌面可以普通用户运行以下命令。每次传入新输出目录，旧版本对照在命令末尾附加 `--baseline`。

```sh
xvfb-run -a -s '-screen 0 1440x1024x24' dbus-run-session -- python3 font-order.py /tmp/mb-font-check
```

## 无文档冷启动与空闲内存

在同一桌面直接启动已安装的 `9d81c96`，每次使用全新的 XDG 配置。欢迎页的标题和打开按钮出现后等待 10 秒，逐进程读取 Linux `smaps_rollup` 的 PSS，按比例分摊共享页。计入桌面主进程、WebKit Web 进程和 WebKit Network 进程。系统页缓存由各轮共用。[生产欢迎页](empty-reference.png) · [每个进程的 PSS、RSS 和私有页](9d81c96-idle.json)

| 构建 | 创建进程至画面可读 | 空闲进程合计 PSS |
|---|---:|---:|
| 本地生产包，五次 | 268.6–295.5 ms | 361.6–369.2 MiB |
| 同一 Tauri / Rust 外壳，仅含一段 HTML，三次 | 132.1–150.8 ms | 215.8–221.3 MiB |

生产包在本机达到 500 ms 的欢迎页冷启动目标。空闲内存超过计划的 120 MB，使用相同 WebKitGTK 软件绘制环境的最小页面也超过目标。物理 GPU 桌面和正式候选的进程内存仍待复测。[最小页面](runtime-control.html) · [对照画面](runtime-reference.png)

复测欢迎页时，先在 1440 × 1024 Xvfb 中启动 Openbox。下列命令从验收目录运行。对照组使用相同源码、Rust release 配置和系统 WebKitGTK，仅通过 Tauri 的 `build.frontendDist` 指向只含对照页的临时目录（将其命名为 `index.html`），以 `--no-bundle` 构建。单独保留该二进制用于第二条命令。

```sh
python3 native-paint.py empty-reference.png /tmp/mb-welcome --runs 5
python3 native-paint.py --control-binary /path/to/control-binary runtime-reference.png /tmp/mb-runtime --runs 3
```

## 早期构建与解析阶段

| 源码版本 | 驱动开窗至正文可读，第 1–4 次（ms） | 单次打开源文档的次数 | 阅读态 CodeMirror |
|---|---|---:|---|
| [61f8e39](61f8e39-startup.json) | 2342.6 / 1441.9 / 1375.2 / 1398.3 | 2 | 已创建 |
| [e3359cd](e3359cd-startup.json) | 1719.9 / 1386.3 / 1213.0 / 1240.4 | 1 | 延迟至编辑 |
| [f5b16c7](f5b16c7-startup.json) | 1838.3 / 1265.4 / 1256.3 / 1242.4 | 1 | 延迟至编辑 |

每组由 WebKitWebDriver 启动四个独立应用进程，首轮使用空 XDG 目录，后三轮复用该配置。探针持续观察正文文本与可滚动高度，并用 inotify 单独记录文件打开和关闭。最近文件测试从可信点击事件开始计时。诊断构建中三轮分词耗时 169–234 ms，分词后建树至 callout 处理开始耗时 177–214 ms，虚拟控制器切块、估算和创建高度模型耗时 108–183 ms。[开窗探针](measure-startup.py) · [最近文件探针](recent-open.py) · [诊断时间线](phases.json)

直接启动时，从创建安装的进程开始，用 GDK 抽取屏幕两个区域，与同尺寸桌面的已读回页面逐像素比对。两处分别包含工具栏品牌和正文首标题、首行。每轮新建 XDG 配置、缓存、数据和运行目录，系统页缓存共用。每次采样后等待约 12 ms。早期 `f5b16c7` 的五轮匹配到工具栏为 348–999 ms，匹配到正文为 2079–3908 ms。这是共享宿主上的屏幕端计时，包含窗口管理、字体及软件绘制。[参考画面](native-reference.png) · [早期实测首屏](native-first-screen.png) · [直接启动探针](native-paint.py)

## 复测

在同尺寸 Openbox 桌面用普通用户运行，安装相同 Noto 字体、Python 3、PyGObject 和 GTK 3。在仓库生成上述语料后，可直接执行下面的首屏测试。其余三个脚本需要先在同一桌面启动 WebKitWebDriver，端口为 4444，并为驱动设置 `TAURI_WEBVIEW_AUTOMATION=true`、`WEBKIT_DISABLE_DMABUF_RENDERER=1`、`LANG=C.UTF-8`。最近文件探针先打开并关闭指定文档以建立列表，远表交互用例会在输出目录新建测试文件。

```sh
python3 native-paint.py /tmp/ten-mb.md native-reference.png /tmp/mb-native
python3 measure-startup.py /tmp/ten-mb.md /tmp/mb-start
python3 recent-open.py /tmp/ten-mb.md /tmp/mb-recent.json
python3 check-first-edit.py /tmp/mb-first-edit --distant
```

## 表格定位与文件字节

旧版本点击长文第二张表的 NEEDLE 后进入源码态，实际选中了第一张表的 OTHER。修复版在短文和跨 70 个标题的长文中均选中 NEEDLE。在选区输入、切回阅读、撤销重做并保存，磁盘回读符合预期。未激活编辑器时按批注快捷键也会即时显示操作提示。另行复测了强制退出、草稿恢复、外部改写与丢弃草稿后的字节。[修复前读数](wrong-table.json) · [短文](near-table.json) · [长文](distant-table.json) · [源码选区](selection.png) · [阅读态批注提示](annotation.png) · [恢复哈希](recovery.txt)

本地优化版 macOS、Linux arm64 制品已记录路径、大小、SHA-256、字体和许可校验。macOS 归档在解包后通过 ad-hoc 严格验签。[制品清单](packages.json)
