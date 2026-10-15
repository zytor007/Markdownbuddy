# 真实 Tauri WebView 复验记录

- **采集日期**：2026-10-15（Asia/Shanghai）
- **代码版本**：`a422138 fix(export): harden PDF completion and Typst math boundaries`
- **平台**：macOS arm64；本机缓存 Typst 0.15.1 与上一份 L2 证据相同。
- **目标**：复用生产样本 `artifacts/production/2026-10-06/export/sample.md`，在真实 Tauri WebView 中完成 PDF 保存、覆盖、失败回滚和打开 / 定位验收。

## 已观察到的事实

1. `pnpm --filter @markdownbuddy/desktop exec tauri build --debug` 已生成
   `target/debug/bundle/macos/MarkdownBuddy.app`；命令最后只因 updater 没有
   `TAURI_SIGNING_PRIVATE_KEY` 退出，未把这个构建错误误记为代码编译失败。
2. 直接启动该 debug bundle 后，Accessibility 树曾读到欢迎页和最近文件入口，URL 为
   `tauri://localhost`；当前无文档时“导出文档”按钮按产品逻辑禁用。
3. CUA 对最近文件或“打开”入口执行点击时返回 `elementHasNoFrame`，截图中的 WebView 内容为空白；重复启动并确保只保留一个 bundle 进程后仍可复现。
4. macOS unified log 同时记录：
   `Invalid view geometry: width is negative` 与
   `Invalid view geometry: height is negative`。该日志来自桌面 WebView 的 AppKit / WebKit
   几何层，当前无法取得可操作的内容 frame，因此没有继续伪造 PDF 完成态证据。
5. 同一份前端在 `http://localhost:1420/` 的普通浏览器中可正常绘制欢迎页，并明确显示
   `not_running_in_tauri` / “浏览器预览无法访问文件系统”。这证明前端资源可加载，但不能替代
   Tauri IPC 或桌面导出验收。

## 结论

本次没有新增 L3 PDF 成功、覆盖、回滚或打开 / 定位证据，也没有改写上一份 L2 产物。阻塞条件是
macOS CUA 会话中的 Tauri WebView frame / geometry，不是 Typst 引擎或导出生成器失败。

可复用的 L2 PDF 证据仍见
[`2026-10-13/export/evidence-index.md`](../../2026-10-13/export/evidence-index.md)；此前真实 WebView
的 HTML / Typst 保存和 PDF 取消证据仍见
[`2026-10-06/export/evidence-index.md`](../../2026-10-06/export/evidence-index.md)。
