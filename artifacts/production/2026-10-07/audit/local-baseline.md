# MarkdownBuddy 本地商业化基线复核

- **采集时间**：2026-10-07（Asia/Shanghai）
- **工作区**：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy`
- **分支**：`main`
- **HEAD**：`4cc0dab3054175f98d52a7b3ece3c3c1ee6b5685`
- **环境**：Node `v22.20.0`；pnpm `10.28.2`；Cargo `1.92.0`
- **证据等级**：本文件记录本地依赖、静态门禁和纯数据 / 单元验证，最高为 **L1**；不构成候选制品、干净机器或三平台证据。

## 本次处理

### KaTeX 生产依赖漏洞

初次执行 `NPM_CONFIG_REGISTRY=https://registry.npmjs.org pnpm audit --prod` 发现 1 个 low 漏洞：

- `GHSA-238p-pmpm-9mq7` / `CVE-2026-103923`
- 依赖路径：`apps__desktop>mermaid>katex`
- 受影响版本：`katex@0.16.47`
- 修复版本：`katex >= 0.18.2`

项目直接依赖已经是 `katex@0.18.7`，本次在根 `package.json` 增加 pnpm override，将 Mermaid 的嵌套 KaTeX 统一到 `0.18.7`，并以 `pnpm install --lockfile-only` 更新锁文件，再用 `pnpm install --offline` 同步本地解析结果。

复核结果：

- `pnpm why katex --recursive`：直接依赖和 `mermaid@12.0.0` 均解析到 `0.18.7`；
- `NPM_CONFIG_REGISTRY=https://registry.npmjs.org pnpm audit --prod --json`：low / moderate / high / critical 均为 `0`；
- 依赖链不再保留 `katex@0.16.47`。

## 门禁结果

| 命令 | 结果 | 说明 |
|---|---|---|
| `pnpm --filter @markdownbuddy/md-render test` | 通过 | `1452/1452`；覆盖公式、Mermaid、渲染和降级路径 |
| `pnpm --filter @markdownbuddy/desktop test` | 通过 | `997/997`；覆盖图块分发、导出面板、保存和编辑器接线 |
| `pnpm --filter @markdownbuddy/desktop check` | 通过 | TypeScript 退出码 `0` |
| `pnpm --filter @markdownbuddy/desktop build` | 通过 | Vite 生产构建完成；保留既有动态导入和大 chunk 警告，不把本机构建当作 candidate |
| `pnpm check:privacy` | 通过 | updater、CSP、raw HTML 和 telemetry 基线通过 |
| `pnpm licenses:js` | 通过 | 生产依赖许可证允许；`elkjs@0.9.3` 的 EPL-2.0 具名豁免仍需随 Mermaid 版本复查 |
| `NPM_CONFIG_REGISTRY=https://registry.npmjs.org pnpm audit --prod --audit-level=high` | 通过 | 无 high / critical；修复后完整 JSON 结果为 0 漏洞 |
| `pnpm chunks:check` | 通过 | Mermaid 与 ECharts 均未进入首屏入口 chunk，继续懒加载 |
| `pnpm notice:check` | 通过 | 2 个带 NOTICE 的生产依赖均已照录；保留既有过时名称提示 |
| `node tools/check-release-workflow.test.mjs` | 通过 | `9/9` |
| 证据索引绝对路径复核 | 通过 | `artifacts/production/2026-10-06/export/evidence-index.md` 引用的 22 个路径全部存在 |
| `git diff --check` | 通过 | 无空白错误 |
| `cargo fmt --all -- --check` | 未通过 | 仅报告既有 `apps/desktop/src-tauri/src/session.rs:726` 格式差异；本次未修改该文件 |
| `node tools/check-release-evidence.mjs --artifacts-dir dist --release-meta-dir release-meta` | 未执行成功 | 当前 checkout 没有 `dist/` 候选制品目录，按预期以 `ENOENT` 失败；不能据此生成正式制品证据 |

## 仍未验证

- `origin` 已配置为 `https://github.com/zytor007/Markdownbuddy.git`；但 `GIT_TERMINAL_PROMPT=0 git ls-remote --symref origin HEAD refs/heads/main refs/heads/master refs/tags/0.1.0` 在 75 秒后因无法连接 `github.com:443` 失败，因此默认分支、tag、CI run 和 `release-review` artifact 仍未验证；
- 没有真实 `SHA256SUMS`、`latest.json`、updater `.sig` 和三平台安装包；
- 没有 Windows / macOS / Linux 干净机器安装、更新、卸载、回滚和数据保留记录；
- 没有可复现 Typst 引擎取件、真实 PDF 字节、字体嵌入或 PDF 页面截图；
- 现有 HTML / Typst WebView 证据仍以 [`2026-10-06/export/evidence-index.md`](/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/evidence-index.md) 为准，不能扩展为 PDF 成功证据。

## 下一步

1. 由项目所有者提供正式 remote、CI 权限和签名 secret。
2. 从同一 reviewed commit 运行 `release` workflow 的 `mode=candidate`，保存真实 artifact 和证据索引。
3. 在可联网真实 Tauri WebView 重跑 PDF 样本验收，再进入三平台干净机器安装 / 更新 / 回滚。

## Remote 配置记录

- `git remote -v`：fetch / push 均为 `https://github.com/zytor007/Markdownbuddy.git`。
- 未执行任何 push、tag 或 workflow dispatch；工作树修改保持原样。
- 当前阻塞是本环境到 GitHub 的网络连接超时，不足以判断仓库权限、默认分支或远端内容不存在。
