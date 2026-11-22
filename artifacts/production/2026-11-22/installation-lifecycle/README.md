# macOS 安装、应用内更新与回滚

2026-11-22 在 Apple M4、macOS 26.5.1 上完成两组验收。生产标识的两个本地构建用于检查安装脚本。另用独立标识和测试公钥构建了 0.1.0 与 0.1.1，在设置页完成签名更新、重启及降级。分发脚本与工作流修复位于 `06f1c9f`。[生产构建实测](macos.json) · [跨版本实测](updater/updater.json) · [安装包与签名清单](updater/packages.json)

## 生产标识的安装包

在有空格的临时安装目录和全新配置中，安装脚本从本机回环 HTTP 服务取得原始归档。仅将预期的 GitHub 发布 URL 映射到该服务。校验和来自此前归档的制品清单。每次放置应用后均独立检查完整 ad-hoc 签名，启动应用后通过 macOS 辅助功能读取原文。[旧包清单](../install/61f8e39-packages.json) · [新包清单](../document-loading/packages.json) · [逐步回读](macos.json)

| 操作 | 结果 |
|---|---|
| 安装 `61f8e39` | 应用打开带 UTF-8 BOM 和 CRLF 的中文 Markdown。[首次打开](open-old.png) |
| 给已安装的应用目录设置 macOS 用户不可变标志，安装 `e5c9e1f` | 新包通过 SHA-256，系统拒绝替换。旧可执行文件哈希保留，原版重新启动并显示正文。[失败日志](refused-update.log) · [重新打开](open-after-refusal.png) |
| 解除不可变标志，重试安装 | 新可执行文件哈希变为 `d4108e72…`，应用正常显示同一份正文。[安装日志](install-new.log) · [新构建](open-new.png) |
| 重新安装旧包并卸载 | 回滚后可执行文件哈希恢复到 `2c8d9db0…`。卸载移除了指定目录下的应用，文档与会话哈希均保留。[回滚截图](open-rollback.png) · [卸载日志](uninstall.log) |

每次安装及卸载都在应用关闭时对比操作前后的完整 `session.json`。正常打开文档会更新最近使用时间，记录逐次列出对应哈希。两份生产标识的构建版本均为 `0.1.0`。本轮未使用系统 `/Applications` 安装位置，宿主原有会话文件在测试前后的哈希相同。

在仓库根目录运行以下命令可使用现存的两个 arm64 归档复测。需要 macOS、Clang，以及允许读取本次应用窗口的辅助功能和截屏权限。输出目录须为新路径。

```sh
python3 artifacts/production/2026-11-22/installation-lifecycle/macos-rehearsal.py /tmp/mb-installation-readback
```

## 设置页签名更新

两个 QA 包使用相同的生产前端、独立标识 `com.markdownbuddy.qa.updater1122` 和专用测试公钥。QA 配置仅向本机回环端口检查更新，开启签名版本绑定。两个包均执行了修正后的 macOS 发布工作流打包、归档内许可与签名回读、收集制品三个 Bash 步骤。手动重签时将版本写入 Minisign 可信注释。[公钥](updater/updater.pub) · [制品位置、大小与 SHA-256](updater/packages.json)

| 从 0.1.0 的设置页执行 | 磁盘与界面回读 |
|---|---|
| 下载真实归档，签名未附版本 | 界面明确告知签名缺少版本，运行中的旧程序哈希保留。[截图](updater/missing.png) |
| 同一归档签为 0.1.0，清单声明 0.1.1 | 界面显示两个不匹配的版本号，旧程序哈希保留。[截图](updater/mismatch.png) |
| 下载签为 0.1.1 的同一归档 | 界面显示更新已安装。磁盘程序哈希与新构建一致，独立验签通过。[截图](updater/valid.png) |
| 点击重启应用 | 新进程重新打开原文档，再次检查更新显示已是最新版本。[正文](updater/restarted.png) · [检查结果](updater/current.png) |
| 关闭新版本，通过生产安装脚本固定安装 0.1.0 | 会话在替换前后哈希相同，旧程序哈希恢复。重新启动后可读原文，再次检查时提示可更新至 0.1.1。[回滚后的正文](updater/rollback-document.png) · [版本提示](updater/rollback-offer.png) |

QA 包可从本工作区制品清单定位。先将旧归档解包到测试目录并打开一份 Markdown。在仓库根目录运行以下服务，然后在设置页检查并安装更新。分别以 `missing`、`mismatch`、`valid` 启动服务可复测三种签名。脚本启动时按清单核对全部测试制品。两个版本、可信注释、HTTP 请求记录、进程号和文档字节均可复核。[服务脚本](updater/serve-qa.py) · [原始读数](updater/updater.json)

```sh
python3 artifacts/production/2026-11-22/installation-lifecycle/updater/serve-qa.py valid
```

## Linux 分发脚本

Debian 13 arm64 以普通用户执行四份测试脚本。在包含中文、空格、引号、百分号、反斜杠和换行的 XDG 目录中，GIO 读取安装生成的桌面入口并将选定文档的完整路径传给测试载荷。x86_64 在 Apple Silicon 上使用 Debian amd64 容器，验证了生产使用的 `amd64.AppImage` 文件名。两项均使用夹具载荷。正式 x86_64 AppImage 的安装和更新仍待候选制品。[arm64 记录](linux-arm64-packaging.log) · [amd64 记录](linux-amd64-packaging.log)

macOS 126 项、Debian arm64 118 项、Debian amd64 117 项分发断言通过。JavaScript 工具测试 199 项、Python 工具测试 71 项通过，另已运行 ShellCheck、actionlint 和更新签名检查。[修复前反例与门禁计数](checks.json) · [macOS 测试输出](macos-packaging.log)
