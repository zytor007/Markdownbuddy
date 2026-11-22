# 0.1.0 跨平台安装包验收

2026-11-22 在 Apple M4 上验收本地构建。Linux 使用 Docker Desktop 的 Ubuntu 22.04.5 amd64 桌面，macOS Intel 应用通过 Rosetta 运行，Windows 包使用 Rust GNU 工具链交叉构建。应用源码为 `18f4e23`。安装包存放在工作区的 `.workbuddy/artifacts/2026-11-22/`，各平台的 JSON 清单记录了完整相对路径、字节数和 SHA-256。正式候选的 CI、签名和设备验收见[首发清单](../../../../release/0.1.0/RELEASE_CHECKLIST.md)。

| 本地制品 | 下载字节数 | 已验证 |
|---|---:|---|
| Linux x86_64 AppImage | 90,003,960 | 普通用户安装、FUSE 挂载、桌面文件关联打开正文、默认卸载。Ubuntu 运行桌面提供 GTK、EGL 和 GBM，WebKitGTK 由包提供。[安装回读](install/result.json) · [首次打开](install/first-open.png) |
| Linux amd64 deb / x86_64 rpm | 11,794,760 / 11,797,605 | 解开两个安装包，校验运行依赖、架构、对应的 Tauri 安装类型及八项资源。RPM 自身摘要通过。[包清单](linux.json) |
| Windows x64 便携 ZIP / NSIS EXE | 11,215,801 / 9,942,529 | 从真实 ZIP、NSIS 中读回 PE 程序、WebView2 加载器、NOTICE、三份许可证和四款字体。[包清单](windows.json) · [PE 导入表](windows-imports.txt) |
| macOS x86_64 tar.gz | 11,680,515 | 验证 Intel 单架构、解包后 ad-hoc 签名及八项资源。Intel 模式运行安装脚本，打开带 BOM、CRLF 的中文文件，卸载后文档及会话字节保留。[安装回读](mac-intel.json) · [运行截图](intel-first-open.png) |

## Ubuntu 桌面更新与回滚

构建容器和运行容器使用独立的根文件系统。运行容器内的普通用户通过 GIO 启动安装脚本创建的桌面入口，AT-SPI 从 GTK WebView 读取指定正文。每次测试使用独立的 XDG 目录。Linux 内核提供 FUSE，Apple Silicon 上的私有用户命名空间用 Rosetta 识别 x86_64 AppImage 的 ELF 标识。原始安装文件保留了 AppImage 头，应用正常挂载运行。[挂载与原文哈希](install/result.json)

独立标识 `com.markdownbuddy.qa.linux1122` 的两个构建使用专用测试公钥和本机回环端点。测试只改动构建版本、标识和更新配置，发布前端与生产包相同。运行时使用的签名归档与磁盘上的 AppImage 经过独立 SHA-256、Minisign 版本校验及 tar 成员比对。测试私钥已从宿主临时目录和构建容器删除。[两个版本与包路径](linux-updater.json) · [测试公钥](updater/updater.pub)

| 在设置页执行的操作 | 结果 |
|---|---|
| 下载 0.1.1，签名声明 0.1.0 | 界面显示两个不匹配的版本，已安装程序的哈希保留。[签名拒绝截图](updater/refused-signature.png) |
| 下载同一归档，签名声明 0.1.1 | 下载及安装成功，磁盘 AppImage 与 0.1.1 参考包一致。[安装完成](updater/installed.png) |
| 点击重启并再次检查更新 | 新进程显示原文，设置页显示已是最新版。[重启后的正文](updater/restarted.png) · [版本检查](updater/current.png) |
| 关闭应用，固定版本重装 0.1.0，再次打开 | 旧包哈希恢复，替换期间的会话字节相同，设置页再次提供 0.1.1。[回滚后的版本提示](updater/rollback-offer.png) |
| 默认卸载 | 已移除启动器、桌面入口和图标，Markdown 原文及会话 SHA-256 保留。[逐步结果与 HTTP 请求](updater/result.json) |

在提供 FUSE、GTK、系统图形库、X11、D-Bus、GIO、xdotool 和 Python AT-SPI 的普通 x86_64 Linux 桌面，可在仓库根目录复测。命令会创建新的测试目录，要求当前 X11 会话支持截图。QA 端点使用本机 57929 端口。

```sh
p=artifacts/production/2026-11-22/platform-packages
a=.workbuddy/artifacts/2026-11-22
python3 "$p/linux-lifecycle.py" install "$a/ubuntu-amd64" packaging /tmp/mb-install-check
python3 "$p/linux-lifecycle.py" update "$a/linux-updater-qa" packaging /tmp/mb-update-check
```

## 工作流修复

- `05f84aa` 修复 Windows 便携包遗漏中文字体的问题。在 PowerShell 中执行修复前的打包步骤，ZIP 含零款字体。修复后的步骤在归档中回读四款原字体。如果 Tauri 输出单独的 WebView2Loader.dll，也将其随包交付并比对哈希。GNU 工具链的实物已解包，官方 CI 使用 MSVC，Windows 原生启动、输入法、读屏和系统打印仍待验收。[制品回读](windows.json)
- `ad99d6b` 修复候选收集范围。Tauri 实际生成原始 AppImage 和更新归档两份签名。旧收集步骤会把额外签名交给要求签名集合精确匹配的门禁。用同一组真实文件执行修复后的 Bash 步骤，保留了原始 AppImage、归档和清单使用的归档签名。[修复前后的文件列表](collection.json)
- 同一提交把安装脚本请求的 512×512 图标加入候选校验和。Linux 安装、卸载实测已回读图标哈希。修改可选图标的夹具后，安装器报告校验失败并保留先前的图标。旧版清单省略图标时仍可安装。[安装结果](install/result.json) · [脚本回归测试](install/installer-tests.log)

`a581ea3` 补上 Linux 首次安装需要的文件校验。即使签名更新归档与所有清单自洽，缺少安装脚本直接下载的原始 AppImage 时，候选检查也会失败。前端 3,483 项、Rust 346 项、性能测试 148 项和工具测试 272 项通过。另已运行同一套设置页签名更新与回滚探针两次。[门禁计数](checks.json) · [第二次更新记录](updater/repeat.json)

## 安装体积

现有通用 AppImage 为 90.0 MB，超过计划的 15 MB。单个随包 WebKitGTK 动态库有 90,005,897 字节，单独使用 `xz -9` 压缩仍有 24,595,376 字节。使用相同的程序、字体和许可证，改由系统提供 WebKitGTK 的实验包为 12,175,864 字节。在缺少 libwebkit2gtk-4.1.so.0 的桌面中，系统加载器报告缺库。安装发行版的 WebKitGTK 4.1 后，同一包可以通过桌面入口打开正文，卸载保留会话及原文。当前发布流程使用通用 AppImage，首发的体积与依赖取舍待定。[体积与哈希](size/comparison.json) · [缺库记录](size/missing-library.log) · [安装回读](size/system-webkit.json) · [实验包截图](size/system-webkit.png)
