# 打开文档与大纲定位验收

`87c76d2` 在原生层读文件时加载阅读和编辑模块。空会话先恢复用户设置。实测欢迎页只加载入口脚本，打开样本后公式、图表与代码均可用，点击导出后生成 1,467,055 字节的单文件 HTML。导出前后 Markdown 的 SHA-256 一致。[实际加载的模块及导出回读](document-modules.json) · [制品与哈希](packages.json)

## 长文首屏

Debian 13 arm64、WebKitGTK 2.54.0、Openbox 和 1440 × 1024 Xvfb。每次直接启动使用全新 XDG 配置。计时从创建应用进程开始，以屏幕上工具栏和首段正文像素与参考画面匹配为准。前后版本在同一宿主上先各测十次，再按旧、新、新、旧的顺序交替安装，每批五次。系统页缓存共用，所有已完成轮次均计入。[原始数据与分组](timings.json) · [10 MB 首屏](linux-first-screen.png)

| 操作 | 旧包 `e5c9e1f` | 新包 `87c76d2` |
|---|---:|---:|
| 10 MB 直接启动，全部 20 次的中位数 | 1,364.3 ms | 1,201.7 ms |
| 全部 20 次中低于 1,500 ms | 13/20 | 19/20 |
| 全部 20 次中的最慢值 | 2,478.8 ms | 2,152.5 ms |
| 交替安装的 10 次直接启动中位数 | 1,317.3 ms | 1,178.3 ms |
| 点击最近的 1 MB 文件，中位数 | 498.5 ms | 294 ms |
| 1 MB 点击后低于 300 ms | 0/10 | 6/10 |

1 MB 样本有 20,000 行、1,000 个标题。新包另做五次 10 MB 最近文件打开，点击至正文可读用时 904–1,174 ms，每次都有完整的 10,000 项大纲。直接启动的长尾与 1 MB 首屏仍需在正式候选上复验。两种入口分别用屏幕像素和可信点击后的动画帧计时。[直接启动与最近文件探针](../startup/README.md)

## 标题、编辑与内存

`a0956f9` 修正了数字后缀标题的锚点冲突。用原生 WebView 依次点击四个分处不同视口的标题，检查当前大纲项、进入视口的正文标题和紧随它的段落。点击远处第二张表后，首次进入编辑器选中指定单元格。切档、撤销、重做、保存均通过。[逐项目标与保存哈希](navigation.json) · [大纲定位截图](linux-outline.png)

Apple M4 上，独立 QA 标识的五次真实欢迎页空闲十秒后占用 103.5–109.2 MB。Linux 默认测试的五次欢迎页为 187.4–283.4 ms，十秒空闲时主进程及 WebKit 子进程 PSS 合计 259.2–263.5 MiB。另用相同 Xvfb 桌面设置 `WEBKIT_DISABLE_COMPOSITING_MODE=1`，应用仍为 260.9–261.3 MiB，仅保留短 HTML 页的 Tauri 对照程序也达到 225.3–228.7 MiB。Linux 的 120 MB 门槛仍开放。[macOS 进程读数](macos-idle.json) · [Linux 进程读数](linux-idle.json) · [最小页面对照](linux-compositing.json)

## 复测

构建对应提交的 arm64 release deb 并安装。使用普通用户、Noto CJK 字体、Openbox，以及 [首屏复测步骤](../startup/README.md) 中的同一分辨率和参考画面。直接启动前生成同一语料，再用 `native-paint.py` 对每个版本各跑十轮。交替安装测试的四批各跑五轮，每批另用 `recent-open.py` 打开 1 MB 文件五次。`check-first-edit.py OUTPUT --distant --anchors` 同时验证大纲和编辑器。[测试程序](../startup/check-first-edit.py) · [长文语料生成](../performance/README.md) · [本地自动化检查](checks.json)
