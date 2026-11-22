# 首屏绘制与编辑预览验收

应用源码为 `8840923`。macOS 与 Ubuntu 使用 Playwright 1.65.1 和 Chromium 159.0.8154.6 测量生产前端。原生编辑和磁盘写回使用 Debian 13 arm64、WebKitGTK 2.54.0 及安装后的 release deb。[测量、制品路径与 SHA-256](measurements.json)

## 点击最近文件到首段绘制

每档文档在五个独立浏览器上下文中各打开一次。开始时间取可信点击的事件时间戳，结束时间取首段原文对应的 Chromium Element Timing `renderTime`。每轮都检查首段可见面积、阅读模式、大纲总数和最后一个标题。两份确定性语料分别为 1,002,143 字节 / 20,000 行和 10,101,151 字节 / 200,000 行。浏览器通过测试用的 Tauri IPC 和本地 HTTP 取得文档快照，原生文件读取与冷启动有独立记录。[采集程序](../../../../apps/desktop/tests/first-screen.mjs) · [Debian 原生冷启动与最近文件](../first-screen/README.md)

| 运行环境 | 1 MB 中位数 | 低于 300 ms | 10 MB 中位数 | 低于 1,500 ms |
|---|---:|---:|---:|---:|
| macOS arm64 | 223.4 ms | 5/5 | 763.2 ms | 5/5 |
| Ubuntu 24.04 arm64，单独复测 | 281.4 ms | 3/5 | 826.6 ms | 5/5 |
| 同一 Ubuntu 镜像，首次与构建并行 | 333.8 ms | 0/5 | 1,091.3 ms | 5/5 |

门禁以每档五次的中位数判定，单轮和超限轮次一并保存。Ubuntu 首次执行因 1 MB 超限退出 1。单独复测的最慢一轮仍为 457.6 ms。三组共 30 份压缩包均已打开，逐包核对点击、连续画面、含末尾标题的 DOM 快照及文档响应字节。原始 trace 与 PNG 的本地路径、每轮读数和哈希在清单中。[逐轮记录](measurements.json) · [Ubuntu 1 MB 中位样本](ubuntu-isolated-first-screen-1mb.zip) · [超限组中位样本](ubuntu-parallel-first-screen-1mb.zip) · [Ubuntu 10 MB 中位样本](ubuntu-isolated-open-10mb.zip)

在仓库根目录执行以下命令。每次运行会在 `tests/perf/results/first-screen/` 下创建独立目录。CI 的 frontend 作业在门禁失败时也上传该目录。Linux 首次安装 Chromium 时可给 `install` 加 `--with-deps`。

```sh
pnpm install --frozen-lockfile
pnpm build:desktop
pnpm exec playwright install --only-shell chromium
pnpm perf:first-screen
pnpm exec playwright show-trace artifacts/production/2026-11-22/browser-and-editor/ubuntu-isolated-first-screen-1mb.zip
```

## 原生编辑器

旧包从源码切回编辑时，CodeMirror 在更新事务中再次派发装饰，插件报错退出，代码围栏和块级公式都留在源码态。修复后，预览在当前事务结束时运行，已显示部件对应的源码继续参与可见区域计算。接受长度相同的外部替换时，编辑器也会比对映射后的实际装饰，更新代码和公式内容。[原始异常](editor-before.json) · [旧包画面](editor-before.png) · [修复后画面](editor-after.png)

测试在源码模式选中表格单元格，只替换所选文字，随后切换阅读、编辑、源码和编辑。两类部件重新出现，撤销和重做通过，显式保存只改动目标单元格。外部程序随后将两处 `42` 改为 `73`，点击接受磁盘版本后，代码部件、公式的 LaTeX 注解及磁盘字节同步更新。页面错误数为零。[原生操作和文件哈希](editor-after.json)

在安装了 WebKitWebDriver、Xvfb、Openbox、xdotool 和 D-Bus 的 Linux 桌面环境下，可用安装包或 CI 构建的可执行文件复测。下例使用已安装程序。

```sh
xvfb-run -a -s '-screen 0 1440x1024x24' dbus-run-session -- \
  sh apps/desktop/tests/linux-editor-smoke.sh /usr/bin/markdownbuddy-desktop /tmp/markdownbuddy-editor-proof
```

本地 deb 为 11,646,256 字节。macOS arm64 压缩包为 11,372,898 字节，解包后通过 ad-hoc 验签。两端的 NOTICE 均与源码一致。GitHub 最近一次运行仍因账户计费锁定而未启动作业，仓库没有公开 Release 或留存的 Actions 制品。[制品清单](measurements.json) · [远端状态](../release/ci-status.json) · [首发清单](../../../../release/0.1.0/RELEASE_CHECKLIST.md)
