# Tauri dev / 原生 WebView 证据

- 平台：macOS Darwin 25.5.0；`uname -a`：`Darwin MacBook-Air.local 25.5.0 Darwin Kernel Version 25.5.0 ... ARM64_T8132`。
- 应用配置：Tauri `2.11.4` CLI，应用版本 `0.1.0`，窗口配置 `1120x800`，dev URL `http://localhost:1420/`。
- 命令：`PATH="$HOME/.cargo/bin:/Users/zytor/.workbuddy/binaries/node/versions/22.22.2-3/bin:/usr/local/bin:$PATH" pnpm --filter @markdownbuddy/desktop exec tauri dev`
- 终端日志：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-05/export/tauri-dev/tauri-dev.log`

## 已观察步骤

1. `beforeDevCommand` 启动成功，Vite `v7.3.6` 在 `http://localhost:1420/` ready。
2. Rust debug 构建完成，`target/debug/markdownbuddy-desktop` 进程启动并保持运行。
3. 通过 CUA `getState()` / `listApps()` 刷新原生应用清单；清单中没有 `MarkdownBuddy`，也没有 `com.markdownbuddy.app`。
4. 通过 CUA `getApp("com.markdownbuddy.app")`、`getApp("MarkdownBuddy")` 和 debug 可执行文件绝对路径尝试绑定，均返回 `Invalid app`。
5. 未执行任何按钮点击、原生保存框操作或 WebView DOM 操作；没有伪造 HTML/Typst/PDF 桌面结果。

## 结论

Tauri dev 的构建与进程启动证据成立；本会话的 CUA 无法取得可操作原生窗口/WebView，因此真实桌面导出验收阻塞。阻塞不是前端按钮失败，也不是导出代码测试失败，解除条件是让当前环境暴露可绑定的 Tauri 原生窗口（或在真实设备上运行同一构建并提供 CUA/录屏/日志证据）。
