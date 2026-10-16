# 真实 Tauri WebView 复验与发布审计记录

- **采集日期**：2026-10-16（Asia/Shanghai）
- **代码版本**：以 `e25e3cc docs(acceptance): refresh WebView and release audit evidence` 为基线；本批 CSS 尺寸修复与复验记录一并提交。
- **平台**：macOS arm64；本机缓存 Typst 0.15.1；CUA fresh session。
- **目标**：继续用生产样本 `artifacts/production/2026-10-06/export/sample.md` 完成真实 Tauri WebView 的 PDF 成功、覆盖、取消、失败回滚和打开 / 定位验收，并核查发布远端与候选制品。

## 2026-10-16 修复尝试与复验结果

- 本轮工作树基线为 `e25e3cc`；当前证据对应本批 CSS 尺寸修复。Settings / Export 浮层的
  `calc(100vw/vh - 2rem)` 已统一改为 `max(0px, ...)`，并新增 `app.test.ts` 静态门禁，防止
  WKWebView 初始化时的 0×0 视口把浮层算成负尺寸。
- 曾实验 Tauri 窗口 `visible: false` 后在 `setup` 中 `show()` 的生命周期方案。native2 复验仍白屏，
  且继续出现负 geometry，因此该方案已撤掉，不作为修复结论。
- 复验 bundle：`/tmp/MarkdownBuddy-debug-20261016-native2.app`，bundle ID
  `com.markdownbuddy.debug.20261016`，PID `74979`，WebProcess PID `74983`。CUA 重启、前台提升、
  标题栏点击和 `TAURI_WEBVIEW_AUTOMATION=true` 均未恢复 HTML AX 内容；对照 MarkViewer 可读到
  HTML AX 内容，故当前不是 CUA 普遍无法读取 WebKit 的证据。
- 截图证据：`/tmp/MarkdownBuddy-webview-white-20261016-native2.png`。日志快照包含
  `Invalid view geometry: width/height is negative`、`window occluded 1`、
  `WebPageProxy::viewIsBecomingInvisible` 和 `RemoteLayerBuffers` 超时；详见同目录
  `process-state.txt`。
- 因 WebView 仍不可操作，本轮没有打开 `sample.md`，没有新增 HTML / Typst / PDF L3 流程证据，
  也没有新增 PDF 成功、降级、取消、超时、覆盖旧文件、失败回滚、打开或定位证据。既有 Typst
  0.15.1 和 PDF 字节仍只能作为 L2，哈希保持不变。
- native3（bundle ID `com.markdownbuddy.debug.20261016.native3`，PID `83452`，WebProcess
  `83455`）用当前 CSS 修复重启后仍全白；CUA AX 只有原生窗口、标题栏和菜单，没有可点击的 HTML
  frame。页面在 11:25:41 完成加载，11:25:44 GPUProcess 变为 `Unresponsive`，11:25:56
  RemoteLayerBuffers 超时，11:26:08 重复初始化 AX；本次没有新的负 geometry 日志。截图与过程记录见
  `process-state.txt` 中的 native3 段，截图绝对路径为
  `/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/webview-native3-white-20261016.png`。
- 空态控制临时备份并恢复了 `com.markdownbuddy.app/session.json`，启动时不恢复任何文档仍在 11:46:50
  先出现 `viewWindow 0x0` / `window occluded 1`，11:46:54 GPUProcess `Unresponsive`，随后
  RemoteLayerBuffers 超时；因此恢复样本不是唯一触发条件，但当前证据仍不足以指向具体 AppKit
  代码行。空态白屏截图为
  `/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/webview-native3-empty-white-20261016.png`。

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

- 早先复验曾只保留 PID `60860`；本轮 native2 复验的当前进程为 PID `74979`，路径 `/private/tmp/MarkdownBuddy-debug-20261016-native2.app/Contents/MacOS/markdownbuddy-desktop`，bundle ID `com.markdownbuddy.debug.20261016`，arm64、ad-hoc 签名。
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
