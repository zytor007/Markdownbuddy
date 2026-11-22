# 编辑区的读屏名称与焦点

修复前，编辑区向 Debian 的 AT-SPI 暴露了文本和 entry 角色，但名称为空。macOS 同一源码的 AXTextArea 也缺少文件名。`c1d0633` 将 CodeMirror 的可编辑节点关联到状态栏已经显示的当前文件名。[Linux 修复前](orca-before.json) · [macOS 原始拼音验收](../editor/macos-pinyin.json)

## Debian 13 arm64

从本地 deb 安装应用，使用 Orca 48.1、WebKitGTK 2.54.0、Speech Dispatcher 0.12.0、eSpeak NG 和 PulseAudio。测试在独立 Xvfb / Openbox 桌面操作，通过 PulseAudio 的独立输出录制了第一次编辑区焦点。录音为单声道、16 kHz、46,347 帧。[Orca 播报摘录](orca-speech.txt) · [录音](orca-focus.wav) · [编辑器截图](orca-editor.png)

1. 打开 `reader-one.md`，其标题为 First document，下一段为 Clover in the meadow.。切到 Edit，Orca 输出“reader-one.md entry # First document”。
2. 按 Ctrl+F，输入 Clover，回车后按 Escape。焦点回到正文，Orca 输出“reader-one.md entry Clover in the meadow.”。
3. 按 Ctrl+T，通过 GTK 文件选择器打开 `reader-two.md`。切到阅读再切到源码，Orca 输出“reader-two.md entry # Second document”。
4. 按 Ctrl+1 切回第一份，打开并关闭查找，Orca 再次读出第一份文件名。两份文件操作前后的 SHA-256 分别相等。[AT-SPI 名称、正文、播报和文件哈希](orca-after.json)

## macOS 26.5.1 arm64

同一份生产前端与 release 配置另建测试应用，bundle ID 为 `com.markdownbuddy.qa.editor1122`。先打开 `reader-one.md`，切至源码，按 ⌘F 和 Escape。原生 AX 焦点依次为 AXTextArea、AXTextField、AXTextArea。向运行中的应用打开 `reader-two.md` 后，AXTextArea 返回新的文件名和正文。两份文件的 SHA-256 均与打开前一致。[原生 AX 与哈希](macos-ax.json) · [第二份文件](macos-editor.png)

两个本地 arm64 安装制品已核对内嵌入口、四个许可文件和四个字体，macOS 解包后通过 ad-hoc 严格验签。前端五个包共 3,478 项测试通过，桌面 TypeScript 与生产前端构建通过。[制品和资源哈希](packages.json)

### VoiceOver 10 的实际输出

使用 `9d81c96` 的 release 配置和生产前端 `index-VSQh1ZLi.js` 构建同一 QA 应用。在系统设置中开启旁白，从欢迎窗口进入“使用旁白”。两份测试文件分别为 `Clover-notes.md` 和 `Indigo-notes.md`。下表取自旁白自己的字幕面板。每次操作均回读字幕，结束后验证了两个文件的 SHA-256 和系统旁白开关。[系统状态、OCR 与文件哈希](macos-voiceover.json)

| 操作 | 旁白字幕 |
|---|---|
| 在第一份文件切到源码 | “Clover-notes.md, text entry area # First page” [截图](voiceover-first-source.png) |
| 按 ⌘F | “查找，search text field” [截图](voiceover-find.png) |
| 按 Escape 回到编辑区 | “Clover-notes.md, text entry area # First page”，随后是正文 “Check editor focus.” [截图](voiceover-return-from-find.png) |
| 打开第二份文件并切到源码 | “Indigo-notes.md, text entry area # Second page” [截图](voiceover-second-source.png) |

在关闭查找前，通过 ScreenCaptureKit 仅订阅 `com.apple.VoiceOver` 的音频。归档的 5.34 秒录音为 16 kHz 单声道，峰值为 −3.58 dBFS。验收结束后旁白开关已恢复至原来的关闭状态。[返回编辑区的实际录音](voiceover-find-return.wav)
