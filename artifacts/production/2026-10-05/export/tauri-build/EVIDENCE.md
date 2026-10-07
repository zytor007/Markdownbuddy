# 本地 macOS `.app` 构建证据

- 平台：macOS Darwin 25.5.0，当前主机 arm64。
- 命令：`pnpm --filter @markdownbuddy/desktop exec tauri build --debug --bundles app`
- 日志：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-05/export/tauri-build/build.log`
- 应用包：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/target/debug/bundle/macos/MarkdownBuddy.app`
- 更新器归档：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/target/debug/bundle/macos/MarkdownBuddy.app.tar.gz`

## 结果

前端构建、Rust 构建和 `.app` / `.tar.gz` 打包步骤完成。命令最终退出码为 `1`，原因是配置存在 updater 公钥但环境没有 `TAURI_SIGNING_PRIVATE_KEY`；日志原文为 `A public key has been found, but no private key`。这不是 PDF/HTML/Typst 内容验收证据，也不是正式发布制品证据。
