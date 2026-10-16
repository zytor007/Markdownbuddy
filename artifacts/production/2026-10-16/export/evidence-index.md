# 真实 Tauri WebView 复验与发布审计记录

- **采集日期**：2026-10-16（Asia/Shanghai）
- **代码版本**：`da0b2f1 docs(acceptance): record WebView blocker and release audit`
- **平台**：macOS arm64；本机缓存 Typst 0.15.1；CUA fresh session。
- **目标**：继续用生产样本 `artifacts/production/2026-10-06/export/sample.md` 完成真实 Tauri WebView 的 PDF 成功、覆盖、取消、失败回滚和打开 / 定位验收，并核查发布远端与候选制品。

## 本次 WebView 复验

为排除同名 bundle 冲突，先确认没有 MarkdownBuddy 应用进程，把已有 debug bundle 复制到临时路径，改用唯一 bundle 标识并重新 ad-hoc 签名：

```sh
ps -axo pid=,ppid=,stat=,lstart=,comm=,args= | rg -i 'MarkdownBuddy|markdownbuddy-desktop|com.markdownbuddy' || true
python3 -c 'import pathlib,shutil; src=pathlib.Path("target/debug/bundle/macos/MarkdownBuddy.app"); dst=pathlib.Path("/tmp/MarkdownBuddy-debug-20261016.app"); shutil.copytree(src,dst,dirs_exist_ok=True)'
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier com.markdownbuddy.debug.20261016' -c 'Set :CFBundleName MarkdownBuddy-debug-20261016' -c 'Set :CFBundleDisplayName MarkdownBuddy debug 20261016' /tmp/MarkdownBuddy-debug-20261016.app/Contents/Info.plist
codesign --force --deep --sign - /tmp/MarkdownBuddy-debug-20261016.app
```

随后重置 CUA 会话，并执行 `cua.getApp('/tmp/MarkdownBuddy-debug-20261016.app')`。系统当时已解锁，Accessibility 树第一次能读到欢迎页和 `tauri://localhost`；约 10 秒后窗口截图全白，刷新 Accessibility 树后 WebView 内容树消失，只剩原生窗口和菜单。点击入口无法取得可操作 frame（`elementHasNoFrame`）；没有打开生产样本，也没有继续执行任何保存或导出动作。

这次没有伪造 PDF 完成态，也没有把 L2 证据升级成 L3。没有新增 PDF 成功、覆盖旧文件、失败回滚、打开文件或定位目录证据。可操作的阻塞仍是 macOS Tauri WebView 的 frame / geometry，不是 Typst 编译器或导出生成器。

### 进程与日志

- 复验期间只保留一个 MarkdownBuddy 应用进程：PID `60860`，路径 `/tmp/MarkdownBuddy-debug-20261016.app/Contents/MacOS/markdownbuddy-desktop`，bundle ID `com.markdownbuddy.debug.20261016`，arm64、ad-hoc 签名。
- `ps`、`codesign -dvvv` 和当前进程快照见 [`process-state.txt`](./process-state.txt)。CUA worker 进程不属于 MarkdownBuddy 应用。
- 统一日志查询命令为：

  ```sh
  /usr/bin/log show --last 20m --style compact --info --debug \
    --predicate '(eventMessage CONTAINS[c] "Invalid view geometry" OR process CONTAINS[c] "markdownbuddy" OR subsystem CONTAINS[c] "WebKit")'
  ```

  本轮在 09:14:04.455–09:14:04.459 看到多次 `Invalid view geometry: width is negative` / `height is negative`，并看到 `WebProcessPool::initializeAccessibility`、`WebPageProxy::viewIsBecomingInvisible` 和 `window occluded 1`。这与全白 frame 同时出现，因此阻塞结论不变。

## 发布远端与候选制品审计

审计命令和结果：

```sh
git remote -v
git ls-remote --heads --tags origin
curl -fsSL https://api.github.com/repos/zytor007/Markdownbuddy
curl -fsSL 'https://api.github.com/repos/zytor007/Markdownbuddy/actions/runs?per_page=30'
curl -fsSL 'https://api.github.com/repos/zytor007/Markdownbuddy/actions/artifacts?per_page=100'
curl -fsSL 'https://api.github.com/repos/zytor007/Markdownbuddy/releases?per_page=20'
curl -fsSL 'https://api.github.com/repos/zytor007/Markdownbuddy/tags?per_page=30'
```

- `origin` 已配置并可达：`https://github.com/zytor007/Markdownbuddy.git`；公开仓库 API 返回 `200`。远端只有 `main`，指向 `b07b4ea93933a2db601dbeaca1302183b9eef592`，没有 tag。
- 本地 `main` 为 `da0b2f1`，相对 `origin/main` 超前 11 个提交；本次没有 push、dispatch 或发布。
- 远端唯一 CI run 是 [37565942045](https://github.com/zytor007/Markdownbuddy/actions/runs/37565942045)，commit 为远端 `b07b4ea...`，状态 `completed / failure`。所有 job 在启动前失败，公开 check-run annotation 的原因是：`The job was not started because your account is locked due to a billing issue.`
- GitHub API 返回 `actions/artifacts.total_count = 0`、releases `[]`、tags `[]`；`latest.json` 与 `SHA256SUMS` 的 Release URL 也无可下载文件。本地没有 `dist/` 或 `release-meta/` 候选制品；`target/debug/bundle` 下的本机构建归档不计入候选证据。
- `tauri.conf.json` 中已配置 updater 公钥（Minisign key ID `4A75D84007EA27E0`）、`latest.json` endpoint 和 `requireSignedVersion=true`；`pnpm test:updater` 只验证临时 fixture 的正确签名、篡改拒绝、错误公钥拒绝和工作树私钥扫描。没有真实 `latest.json`、`.sig`、`SHA256SUMS` 或可下载的 `release-review` artifact。
- `packaging/scoop/markdownbuddy.json` 与 winget installer manifest 的版本均为 `0.1.0`，两个真实渠道哈希仍是 64 个零占位符；`node tools/check-release-manifests.mjs --versions-only` 只能证明版本字段一致。
- release workflow 目标矩阵包含 macOS arm64、macOS x86_64、Linux x86_64 和 Windows x86_64；当前没有任何平台的候选字节、干净机器安装、更新、卸载或回滚证据。

## 现有可复用证据

- L2 Typst / PDF 证据仍见 [`2026-10-13/export/evidence-index.md`](../../2026-10-13/export/evidence-index.md)，包含真实 Typst 0.15.1、PDF 字节、`pdfinfo`、`pdftotext`、`pdffonts` 和页面渲染。
- macOS Tauri WebView 的 HTML / Typst 写盘、覆盖旧文件和 PDF job 取消证据仍见 [`2026-10-06/export/evidence-index.md`](../../2026-10-06/export/evidence-index.md)。
- 2026-10-15 的 WebView geometry 阻塞记录见 [`2026-10-15/export/evidence-index.md`](../../2026-10-15/export/evidence-index.md)。

## 结论

本轮的 L3 PDF 验收仍被真实 Tauri WebView frame / geometry 阻塞；远端现在可读，但远端 CI 因 billing lock 未启动任何 job，且没有 candidate artifacts、updater signatures 或三平台安装证据。因此发布准入仍未满足，不能把本地构建或 L2 PDF 产物写成正式发布证据。
