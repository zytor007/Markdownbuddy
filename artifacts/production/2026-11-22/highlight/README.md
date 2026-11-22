# 代码高亮恢复与空闲内存

`52ad9d7` 的 Debian arm64 安装包在第一个代码块进入渲染范围时创建 Worker。在普通用户运行的 WebKitGTK 中，探针先打开纯文本首屏，再通过大纲跳到四个 JavaScript 代码块。探针在真实请求发出后终止其 Worker，并临时拒绝补建。应用自己的看门狗、主线程回退及状态栏按钮照常工作。[复测脚本](worker-lifecycle.py)

| 安装包 | 首次派发至四块全部恢复高亮 | 点击重试后新代码的 Worker 回包 | WebView Worker 错误 |
|---|---:|---|---|
| [`9d81c96`，启动时建池](eager-before.json) | 5009 ms | 0 | Prism 对结构化消息执行 JSON.parse |
| [仅改成按需建池的对照包](deferred-before.json) | 5037 ms | 0 | 相同错误 |
| [`52ad9d7`，修正入口](recovered.json) | 5010 ms | 收到 `const resumed = 42;` 的成功回包 | 0 |

三次均能返回文档首段，磁盘 SHA-256 始终为 `48663f280a15571e86bdf66899fddf84b71683c4ecfa1df9833bb62ba9a93fd7`。修复版在首个请求时创建了四个 Worker，四个被终止后走主线程，高亮仍含关键字 token。点击状态栏重试又创建了四个 Worker。[降级时的状态栏与代码块](fallback.png)

## 欢迎页实测

| 平台和计量 | 应用五轮 | 同环境最小页面 |
|---|---:|---:|
| Debian 13 arm64，1440 × 1024 Xvfb，应用及所有 WebKit 子进程 PSS | 309.0–314.6 MiB | 215.8–221.3 MiB |
| Apple M4，macOS 26.5.1，应用及由它启动的 XPC 服务物理内存 | 152.8–158.1 MiB | 79.1–84.4 MiB |

Debian 五次从新建进程到欢迎页可读为 291.2–387.7 ms。延迟创建 Worker 前后的五轮空闲 PSS 中位数从 365.3 降到 310.5 MiB，减少 54.8 MiB。每轮使用全新 XDG 配置，欢迎页出现后等待十秒取样。[旧包逐进程数据](../startup/9d81c96-idle.json) · [新包逐进程数据](linux-idle.json) · [欢迎页](linux-welcome.png)

macOS 使用相同前端和 Rust release 配置、单独的 QA bundle ID。用系统辅助功能确认欢迎页可操作，等待十秒后按系统记录的负责进程 PID 汇总 `ri_phys_footprint`。原始数据包含 WebContent、GPU、Networking 及同属该应用的辅助服务。五轮各自重新启动应用，共用这份 QA 配置。三轮对照保留相同外壳和标识，只加载一个 HTML 按钮。两平台应用均超过 120 MB 目标。[Mac 逐进程读数](macos-idle.json) · [Mac 欢迎页](macos-welcome.png) · [对照读数](macos-control.json) · [对照页面](macos-control.html) · [对照截图](macos-control.png)

## 制品和复测

两个本地 arm64 制品均核对了内嵌前端与 Worker 文件名、NOTICE、三份第三方许可证和四份字体。macOS 归档另经解包及完整 ad-hoc 验签。前端全量 3,483 项、性能测试 148 项、分发脚本 116 项断言、五个工作区的类型检查、生产构建及分块门禁均通过。[两份制品的路径、大小与 SHA-256](packages.json)

Linux 在独立的 Openbox、D-Bus 和 Xvfb 会话中使用普通用户，设置 `TAURI_WEBVIEW_AUTOMATION=true` 和 `WEBKIT_DISABLE_DMABUF_RENDERER=1`。启动 `WebKitWebDriver --port=4444` 并等其就绪，运行 `python3 worker-lifecycle.py /tmp/mb-worker-proof`。对旧包增加 `--eager --broken-retry`，对仅改建池时机的版本增加 `--broken-retry`。空闲 PSS 使用同目录索引中的像素探针。[Linux 空闲测量命令](../startup/README.md)

macOS 在有图形会话、辅助功能与屏幕录制访问权的账户中执行以下命令。第二个参数需为新输出目录。对照构建使用本目录的 `macos-control.html` 作为 Tauri 前端目录的 `index.html`，其余构建参数与应用组一致。[原生测量程序](macos-idle.m)

```sh
clang -fobjc-arc -framework AppKit -framework ApplicationServices macos-idle.m -o /tmp/mb-idle
/tmp/mb-idle "/path/to/MarkdownBuddy Idle QA.app" /tmp/mb-mac-idle 5
```
