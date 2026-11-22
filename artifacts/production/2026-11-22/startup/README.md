# 10 MB 文档首次打开与首次编辑

Debian 13 arm64，WebKitGTK 2.54.0，Openbox，1440 × 1024 Xvfb 软件绘制。使用本地 deb 的 release 构建和 10,101,151 字节语料。五次从“最近文件”点击至正文可见的动画帧耗时 793–818 ms，阅读态每次均保留 10,000 个标题。直接启动进程、每轮新建用户配置及缓存时，五轮均超过 1.5 秒。[语料生成方法](../performance/README.md) · [最近文件点击](recent.json) · [直接启动逐轮读数](f5b16c7-native.json)

| 源码版本 | 驱动开窗至正文可读，第 1–4 次（ms） | 单次打开源文档的次数 | 阅读态 CodeMirror |
|---|---|---:|---|
| [61f8e39](61f8e39-startup.json) | 2342.6 / 1441.9 / 1375.2 / 1398.3 | 2 | 已创建 |
| [e3359cd](e3359cd-startup.json) | 1719.9 / 1386.3 / 1213.0 / 1240.4 | 1 | 延迟至编辑 |
| [f5b16c7](f5b16c7-startup.json) | 1838.3 / 1265.4 / 1256.3 / 1242.4 | 1 | 延迟至编辑 |

每组由 WebKitWebDriver 启动四个独立应用进程，首轮使用空 XDG 目录，后三轮复用该配置。探针持续观察正文文本与可滚动高度，并用 inotify 单独记录文件打开和关闭。最近文件测试从可信点击事件开始计时。诊断构建中三轮分词耗时 169–234 ms，分词后建树至 callout 处理开始耗时 177–214 ms，虚拟控制器切块、估算和创建高度模型耗时 108–183 ms。[开窗探针](measure-startup.py) · [最近文件探针](recent-open.py) · [诊断时间线](phases.json)

直接启动时，从创建安装的进程开始，用 GDK 抽取屏幕两个区域，与同尺寸桌面的已读回页面逐像素比对。两处分别包含工具栏品牌和正文首标题、首行。每轮新建 XDG 配置、缓存、数据和运行目录，系统页缓存共用。每次采样后等待约 12 ms。五轮匹配到工具栏为 348–999 ms，匹配到正文为 2079–3908 ms。这是共享宿主上的屏幕端计时，包含窗口管理、字体及软件绘制。[参考画面](native-reference.png) · [实测首屏](native-first-screen.png) · [直接启动探针](native-paint.py)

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
