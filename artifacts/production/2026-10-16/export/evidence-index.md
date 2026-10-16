# 真实 Tauri WebView 复验与发布审计记录

- **采集日期**：2026-10-16（Asia/Shanghai）
- **代码版本**：以 `ba7b76b fix(desktop): clamp WebView overlay geometry` 为基线；本批 dialog 条件挂载、卸载清理与复验记录一并提交。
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
- 首次 native6 运行确实因 GPU / RemoteLayer 失败而白屏；随后同一代码和唯一 bundle ID 的全新
  启动已恢复可操作 WebView，并用 `sample.md` 完成一次真实 HTML、Typst 和 PDF 成功导出。
  既有 2026-10-06 取消证据继续有效；本次还取得 PDF 覆盖提示、取消回到面板和 Finder 定位成功。
  “打开文件”的首次失败由 `opener:allow-open-path` 缺少路径 scope 导致，已在新 bundle 中修复并复验成功。
  失败回滚、超时和首次下载阶段即时取消仍未取得真实 WebView 证据。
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

这次 native2 复验没有伪造 PDF 完成态，也没有把 L2 证据升级成 L3；它只记录当时的 WebView frame / geometry 阻塞，不代表后续 native6 clean launch 的结果。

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

本轮取得真实 WebView L3 HTML / Typst / PDF 成功，并在 native8 中复验打开文件权限和 Finder 定位；首次 native6 启动仍有 GPU / RemoteLayer 白屏失败，成功运行期间也仍观察到 geometry / occlusion 日志，因此根因未完全隔离。取消、覆盖已有真实记录，但超时、失败回滚、首次下载阶段即时取消、candidate artifacts、updater signatures 和三平台安装证据仍缺，发布准入仍未满足。

## native6 首次启动失败（2026-10-16，PID 3239）

- **bundle**：`/tmp/MarkdownBuddy-native6.app`，唯一 bundle ID `com.markdownbuddy.debug.20261016.native6`；启动进程 PID `3239`，WebProcess PID `3242`，GPUProcess PID `3240`，arm64 debug bundle。
- **CUA 结果**：启动后的首份 AX 快照仍包含 `tauri://localhost` 的完整 HTML 树；约 15 秒后截图仍为全白，重新读取只剩原生窗口、标题栏和菜单。对白屏内容点击返回 `AXError.cannotComplete`，未能打开 `sample.md`，没有执行任何 PDF 操作。
- **截图**：首次失败运行的 CUA 白屏截图没有在当前证据目录中保留独立文件；`native6-unified.log` 和本段的
  PID / AX 记录仍是失败样本的可复现依据。后续成功运行的同名 `native6-start.png` / `native6-15s.png`
  已单独归入下一节，不能回指为首次失败截图。
- **日志**：完整快照为 `/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-unified.log`。启动过渡出现 `viewWindow 0x0` / `window occluded 1`，随后 GPUProcess `Unresponsive`（PID `3240`）退出，`RemoteRenderingBackendProxy` 在 12 秒后超时；之后日志虽有 `window visible 1, view hidden 0, window occluded 0`，截图仍全白。本次没有新的 `Invalid view geometry` 行，因此不能把 CSS 夹取或条件挂载误写成已恢复 WebView。
- **结论**：这是首次启动的失败样本，必须与后续成功重试分开记录；它保留了 macOS AppKit / WebKit
  GPU / RemoteLayer frame 阻塞的真实日志和 AX 失败记录，不能代表后续 clean launch 的结果。

## native6 第二次全新启动成功（2026-10-16，PID 4393 / WebProcess 4396）

- **启动与持续性**：从同一当前 debug bundle 全新启动，bundle ID 仍为
  `com.markdownbuddy.debug.20261016.native6`。首次 AX 快照包含完整 `tauri://localhost` HTML；
  超过 15 秒后 AX 树和截图仍完整，点击“导出文档”打开面板。成功运行期间仍观察到
  `Invalid view geometry` 与 `window occluded` 交替日志，但没有再次白屏；这说明修复取得一次可操作
  成功，尚未隔离系统 AppKit / WebKit occlusion 根因。
- **持续性截图**：[native6-start.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-start.png)
  和 [native6-15s.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-15s.png)
  是本次 PID 4393 成功重试的可读 WebView 画面；完成态截图另见 `native6-pdf-complete.jpg`。
- **真实样本**：打开 [sample.md](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.md)，
  覆盖中文、英文、公式、代码、表格、Mermaid、ECharts、相对图片、脚注、批注和异常 Markdown。
  HTML [native6-html-20261016.html](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/native6-html-20261016.html)
  为 1,471,274 字节；Typst [native6-typst-20261016.typ](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/native6-typst-20261016.typ)
  为 3,835 字节，面板报告 Mermaid / ECharts 两项降级。
- **PDF 成功**：[native6-pdf-20261016.pdf](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/native6-pdf-20261016.pdf)
  为 87,761 字节，SHA-256 `53aa253a11d2653b78d8606af42285fda61964c0ed85eff86ede552bc9f9dbb`。
  `pdfinfo` 显示 Typst 0.15.1、2 页 A4、PDF 1.7、tagged、未加密；`pdftotext` 可追踪中文、英文、
  公式、代码、表格、图表源码、相对图片、脚注 / 批注、异常 Markdown 和长文；`pdffonts` 显示
  NotoSansSC、DejaVuSansMono、NewCMMath、BIZUDGothic、AppleColorEmoji 均已嵌入。完成面板截图为
  [native6-pdf-complete.jpg](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-pdf-complete.jpg)。
  产物页面已用 Poppler 渲染为 [page-1.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-pdf-pages/page-1.png)
  （SHA-256 `4b15ccc4e6033196b5938a8897fdbf9757cad6b0a15103db24fd36c9115ef315`）和
  [page-2.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-pdf-pages/page-2.png)
  （SHA-256 `8760046cc5b5ff831a6d786372109f7c17364091be8173125fb168674431da97`）。
- **取消 / 覆盖 / 打开 / 定位**：再次导出在“准备内容 1%”点击“取消导出”后回到面板；随后保存到已有
  `sample.pdf` 时真实出现 Replace 提示，确认后覆盖 [sample.pdf](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.pdf)
  （native6 覆盖产物 87,761 字节，SHA-256 `2e2fd6beaa5941dab1e56c8096c1522b48570bb2e15defc79556ee6f7f1a8eb5`；native8 覆盖后当前文件 SHA-256 为 `c0200fad795b9cfb02fca52918dc24012bce83788d371ba3f6d5c1d3a28f43c9`）。点击“打开文件”
  返回 `opener.open_path not allowed. Permissions associated with this command: opener:allow-open-path`，
  归类为权限失败；点击“定位文件”成功打开 Finder 的 `export` 目录并选中 `sample.pdf`。失败回滚、
  编译超时和首次下载阶段即时取消仍未完成。2026-10-06 的取消截图和取件日志仍见
  [`2026-10-06/export/evidence-index.md`](../../2026-10-06/export/evidence-index.md)。
- **日志**：PID 4393 的统一日志为 [native6-retry-20261016.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-retry-20261016.log)，
  PID 3239 的失败日志仍保留在 [native6-unified.log](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native6-unified.log)。

## native6 重复启动与 native8 权限修复复验（2026-10-16）

- **重复启动**：同一 `com.markdownbuddy.debug.20261016.native6` bundle 再次 clean launch 后，超过 15 秒仍保留完整 HTML AX 树并可点击；这与 PID 4393 的成功重试一起构成两次可操作样本，但不能抵消 PID 3239 的首次 GPU / RemoteLayer 白屏失败。成功运行期间仍有 `Invalid view geometry` / `window occluded`，未找到可安全归因到 React 布局或 Tauri 生命周期的代码触发点。
- **权限修复 bundle**：基于当前代码重建 `/tmp/MarkdownBuddy-native8.app`，bundle ID 为 `com.markdownbuddy.debug.20261016.native8`，应用 PID `37716`，WebProcess PID `37723`，GPUProcess PID `37721`。`capabilities/default.json` 新增 `opener:allow-open-path` 的 `$HOME/**` scope，并保留 `opener:allow-reveal-item-in-dir`。
- **真实流程**：native8 保留完整 WebView AX 树，打开 `sample.md` 的 PDF 导出成功，覆盖旧 `sample.pdf` 后显示 87,761 字节；“打开文件”无错误提示并实际打开文件，“定位文件”打开 Finder。复验截图为 [native8-pdf-complete.png](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-16/export/native8-pdf-complete.png)。
- **覆盖后的文件字节**：工作树中的 [sample.pdf](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.pdf) 仍为 87,761 字节，Typst 0.15.1、2 页 A4、tagged、未加密，当前 SHA-256 为 `c0200fad795b9cfb02fca52918dc24012bce83788d371ba3f6d5c1d3a28f43c9`；时间元数据变化使其不同于 native6 首次产物哈希，二者均保留。
- **安全边界**：`opener:allow-open-path` 不是无 scope 放行，而是限制在用户主目录；目录外路径仍需另行决定产品契约并取得真实验证。

## 当前边界

本批已取得真实 WebView L3 HTML / Typst / PDF 成功、native8 打开文件权限修复和两项图表降级证据，
但不能写成 WebView 或负 geometry 已彻底修复。仍缺 PDF 编译超时、失败回滚、首次下载阶段即时取消、
三平台候选制品与安装更新证据；远端 CI 仍因 billing lock 未启动 job。
