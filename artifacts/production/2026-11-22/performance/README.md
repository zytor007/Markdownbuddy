# Linux 阅读性能

使用 `tests/perf/corpus.mjs` 的 `makeTenMbDocument()`，样本为 10,101,151 字节、200,000 行、10,000 个标题，SHA-256 为 `f43bac0e6c9ef2cff85e37bfe5435117508610513b464f03a3d321414dd49f61`。在仓库根目录执行以下命令生成同一文件。

```sh
node --input-type=module -e "import {makeTenMbDocument} from './tests/perf/corpus.mjs'; import {writeFileSync} from 'node:fs'; writeFileSync('/tmp/ten-mb.md',makeTenMbDocument())"
```

Debian 13 arm64，WebKitGTK 2.54.0，Wry 0.57.3，Xvfb 1440 × 1024，应用窗口默认大小。用 WebKitWebDriver 启动同一 Linux 桌面应用，打开样本，保留大纲并切到 Read。传入当前 WebDriver 会话 ID 执行 `python3 scroll.py SESSION_ID result.json`。每轮分别记录 60 个空闲、每帧 48 px 滚动、60 次跳过全文 1/60 距离的帧间隔。

| 场景 | 修改前每轮 p95（ms） | 修改后每轮 p95（ms） |
|---|---|---|
| 空闲 | 49 / 17 / 290 | 35 / 17 / 18 |
| 每帧滚动 48 px | 134 / 34 / 398 | 87 / 18 / 18 |
| 跨全文跳转 | 997 / 1697 / 2398 | 245 / 142 / 210 |

修复后普通滚动三轮为 27.06、60.24、60.12 FPS。第一轮和跨全文跳转仍未达到 55 FPS。测试共享主机，空闲帧本身也有明显波动。每次滚动现在按需二分查标题位置，大纲只重新渲染当前章节变化的分组。全部标题仍可通过键盘和辅助技术访问。[修改前逐帧记录](scroll-before.json) · [修改后逐帧记录](scroll-after.json) · [复测脚本](scroll.py)

独立的打开、查找和编辑探针完成三轮，第四轮全文跳转超过探针的 20 秒上限。开窗至首屏可交互耗时含驱动与应用启动。编辑回显含键盘发送和轮询。WebKitGTK 没有提供 Long Tasks API。文件中逐进程的 VmHWM 单位为 KiB，各进程峰值发生时刻可能不同。[三轮原始记录](open-edit-before.json)
