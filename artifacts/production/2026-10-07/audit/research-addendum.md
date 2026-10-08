# MarkdownBuddy 研究补充与后续窗口提示词

- 采集日期：2026-10-07（Asia/Shanghai）
- 当前 HEAD：`b07b4ea93933a2db601dbeaca1302183b9eef592`
- 工作区：`/Users/zytor/2026无限玩家/20260911——MarkdownBuddy`
- 相关主报告：[`docs/06-商业化品质审计与后续计划.md`](../../../docs/06-商业化品质审计与后续计划.md)

## 1. 结论

MarkdownBuddy 已经有一个很强的渲染和文件层内核，但还不是可以放心交付真实文件的商业候选版本。第一性原理的用户结果链是：

```text
打开本地 Markdown -> 立即看懂 -> 安全修改 -> 保留原文件语义/编码/行尾 -> 输出可检查的成果
```

产品承诺应收敛为：**打开即读，改动可控，输出可信。**

当前最大的缺口不是再加语法或边缘功能，而是以下链条没有同时闭合：

1. 发布制品、签名、安装更新和回滚缺少 L4/L5 证据。
2. PDF 只有 job 启动和取消证据，没有真实 PDF 字节、字体和分页证据。
3. 保存失败、外部冲突、崩溃恢复和编辑态连续性还没有真实 WebView 闭环。
4. 编辑态 `Mod+F` 已接入 CodeMirror search，但浮层焦点规则和真实 WebView 体验仍未统一验收。
5. 公式、图片、HTML block 和复杂结构在编辑态仍主要是源码或降级。
6. 表格横滚、图表导出、Viewer 和当前视图复制的产品契约还未定案。
7. 工具栏密度、文件身份层级、空状态、设置面板和导出报告仍有明显工程感。
8. 视觉规范与实现有冲突：CSS 仍有硬编码颜色和负字间距，和自身 token 规则及新排版规范矛盾。

证据等级必须继续区分：L0 代码存在，L1 纯数据/单元测试，L2 本机集成，L3 真实 WebView，L4 候选制品/干净机器，L5 三平台正式候选。当前多数核心项停在 L0-L2；HTML/Typst 源码已有 macOS WebView 的 L3 局部证据。

## 2. 当前实现核对

### 已有能力

- CommonMark/GFM、代码高亮和复制、KaTeX/MathJax 降级、Mermaid、ECharts。
- 图片灯箱，表格排序/筛选/列显隐/复制，虚拟化和 Worker。
- 大纲、进度、查找、三态阅读/编辑/源码、多标签、外部变更检测。
- HTML、Typst 源码、PDF 导出接线；中英文、字体探测、更新器和隐私门禁地基。
- 本地自动化：桌面测试 `997/997`、md-export `236/236`、md-typst `64/64`、TypeScript check 和生产构建通过。

### 需要立刻纠正的证据问题

- `artifacts/production/2026-10-07/audit/local-baseline.md:6` 记录的是旧 HEAD `4cc0dab...`，当前 checkout 是 `b07b4ea...`。即使代码差异很小，证据索引也必须绑定 reviewed commit，否则不可复现。
- `pnpm build:desktop` 的成功只证明本机 bundle 能生成；它不能证明 candidate、签名、安装、更新、卸载或回滚。
- `apps/desktop/src/shell/ExportDialog.tsx:53-57` 直接把 `kind/detail` 和资源内部原因拼到界面，需拆成用户摘要、影响、动作和可展开技术详情。
- `apps/desktop/src/shell/Settings.tsx:62` 只有 `role="dialog"`，缺少 `aria-modal`、焦点陷阱、打开时聚焦和关闭后恢复；设置也仍是固定宽度绝对定位浮层（`app.css:1943-1954`）。
- `apps/desktop/src/styles/app.css:434,445` 使用硬编码 `#172322`，违反文件头声明的“颜色全部来自 token”。
- `apps/desktop/src/styles/app.css:735-749` 仍有负字间距；应按统一排版决策改为 `0`。
- `apps/desktop/src/editor/editorExtensions.ts`、`EditorPane.tsx` 和 `App.tsx` 已接入编辑 / 源码态 `@codemirror/search`；真实 WebView 的键盘焦点、IME、Accessibility tree、窄窗布局和替换流程仍未验证。
- `apps/desktop/src/shell/EmptyState.tsx:24-40` 只有打开和拖放提示，没有查看样例入口，首屏不能展示产品最强内容能力。
- `apps/desktop/src-tauri/tauri.conf.json` 已有 updater 公钥、HTTPS endpoint 和 `createUpdaterArtifacts`，但没有真实 `latest.json`、`.sig`、三平台制品和干净机器更新证据。

## 3. 外部研究带来的硬门槛

| 来源 | 可核验事实 | 项目要求 |
|---|---|---|
| [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) | 规范包含 500+ 嵌入式一致性示例，强调声明式语义而非某个实现算法 | 阅读、编辑、导出保持同一结构契约，差异必须可见 |
| [GitHub Flavored Markdown spec](https://github.com/github/cmark-gfm/blob/master/test/spec.txt) | GFM 是 CommonMark 的严格超集；GitHub 转 HTML 后还会额外清理和做安全处理 | 明确扩展范围、raw HTML/危险链接策略和降级文案 |
| [WCAG 2.2 Quick Reference](https://www.w3.org/WAI/WCAG22/quickref/) | 4.5:1 对比度、200% 放大、reflow、键盘、焦点可见、24px 目标尺寸等是可验收准则 | 浮层、表格、编辑器、灯箱、命令面板做键盘和放大实测 |
| [Tauri Security](https://v2.tauri.app/security/) | WebView 通过受限 IPC 获取系统能力，权限、scope、CSP 和 asset 协议是边界 | 发布前审计 capability、scope、CSP、远程资源和错误信息 |
| [Tauri Updater](https://v2.tauri.app/plugin/updater/) | 更新器签名校验不可关闭；公钥进配置，私钥只用于构建；生产 endpoint 强制 HTTPS | candidate 必须有真实签名、清单、哈希和跨版本更新记录 |
| [Mermaid configuration](https://mermaid.js.org/config/configuration.html) | Mermaid 暴露 `strict`、`antiscript`、`sandbox` 等 `securityLevel` | 默认采用最小信任等级，危险链接和 HTML 标签有可解释降级 |
| [Obsidian File Recovery](https://publish-01.obsidian.md/access/f786db9fac45774fa4f0d8112e232d67/Plugins/File%20recovery.md) | 快照是定期完整版本，默认最少间隔 5 分钟、保留 7 天，并明确不是完整备份 | MarkdownBuddy 应有本地恢复草稿/版本入口，同时说明它不是备份 |
| [Obsidian Search](https://publish-01.obsidian.md/access/f786db9fac45774fa4f0d8112e232d67/Plugins/Search.md) / [Outline](https://publish-01.obsidian.md/access/f786db9fac45774fa4f0d8112e232d67/Plugins/Outline.md) | 搜索支持选中文本、最近查询、上下文和可解释条件；大纲可点击定位 | 查找与大纲应成为首屏可发现的高频工作流 |
| [MarkText README](https://raw.githubusercontent.com/marktext/marktext/develop/README.md) | 实时预览、CommonMark/GFM、公式、主题、HTML/PDF 是基础能力组合 | 不把已有能力藏在代码里，首个工作流要能看见并验证 |
| [Zettlr README](https://raw.githubusercontent.com/Zettlr/Zettlr/master/README.md) | 隐私、本地文件、多语言、出版和导出形成长期信任叙事 | 文档、恢复、隐私和导出边界要写成任务型支持内容 |
| [Fluent 2 Typography](https://fluent2.microsoft.design/typography) | 使用稳定 type ramp、平台字体和清晰的字号/行高层级；网页示例保持 `letter-spacing: 0` | 阅读态、界面态、导出态共用语义 token，不用负字距压缩 |

## 4. 执行顺序

### P0：先取得发布资格

1. 以 reviewed commit 生成 candidate；补 `SHA256SUMS`、`latest.json`、`.sig`、SBOM 和版本一致性检查。
2. 在 macOS/Windows/Linux 干净机器完成安装、打开、保存、更新、失败更新、卸载、重装和回滚。
3. 提供可离线或可联网复现的 Typst 引擎；取得真实 PDF、字体嵌入、分页、图片、取消、超时和原子替换证据。
4. 完成保存失败、外部冲突、恢复草稿和慢磁盘 WebView 走查。

### P1：闭合核心任务

1. 验收已接入的编辑态 CodeMirror search；统一命令面板、查找、Diff、Viewer、灯箱、导出和设置的焦点状态机。
2. 建立至少 20 个结构的阅读/编辑/保存/HTML/Typst/PDF 对照矩阵。
3. 明确公式、图片、HTML block、列表、任务列表和表格的可逆编辑契约，真实验收 IME、撤销/重做、滚动和标签切换。
4. 取得 10MB 文档真实 WebView 的首屏、输入延迟、帧率、长任务、内存和 Worker 取消基线。
5. 定案宽表横滚/sticky、当前视图复制、Mermaid/ECharts SVG/PNG 2x、Viewer 和导出降级规则。

### P2：商业级使用效果

1. 工具栏按文档/视图/查找/内容/交付分组；常用目标至少 32px，图标都有名称和 tooltip。
2. 标题、路径、保存状态和模式形成一条文档身份层级；状态栏只保留低噪声信息。
3. 设置改为正式 modal/drawer；补 `aria-modal`、焦点陷阱、Esc、外部关闭策略、焦点恢复和窄窗滚动。
4. 空状态增加“查看样例”，样例覆盖表格、公式、代码、图片、Mermaid、ECharts、脚注和异常输入。
5. 收口字号/行高/宽度/字体/颜色/阴影 token；正文建议 16px、1.70-1.80、66-74ch，标题/代码/说明采用固定阶梯，字间距为 0。
6. 实测浅深色、中文/英文/混排、400% 放大、400px 窄窗、键盘和屏幕阅读器。

## 5. 新窗口总控提示词

```text
你现在负责 MarkdownBuddy 的商业化品质推进。工作目录：
/Users/zytor/2026无限玩家/20260911——MarkdownBuddy

先读 .workbuddy/memory/MEMORY.md（如果存在）、当前 HEAD、最新 artifacts/production 证据、
docs/04-后续计划.md、docs/06-商业化品质审计与后续计划.md，以及本补充文件。

硬规则：不回滚既有修改；不把 L0/L1/L2 写成 L3/L4/L5；没有真实 WebView、候选制品、
干净机器、签名或网络资源时明确写“未验证”和解除条件；只做本批目标；手工编辑用
apply_patch；除非本批明确需要，不新增或运行测试；结束时给完成项、未完成项、证据绝对路径、
外部阻塞和下一批建议。

本批目标：<只填一个专项>
本批不做：<明确排除项>
验收输出必须包含：用户影响、根因、涉及文件、自动化判据、真实 WebView/制品判据、
证据等级、日志/截图/哈希绝对路径和未验证边界。
```

## 6. 可复制专项提示词

### A. 发布、安装、更新、回滚

```text
完成 P0 发布准入。先读 release/0.1.0、.github/workflows、tauri.conf.json、现有 evidence index。
目标：从同一 reviewed commit 取得三平台 candidate、SHA256SUMS、latest.json、签名和版本一致性证据；
在干净机器完成安装、打开 Markdown、保存、跨版本更新、失败更新、卸载、重装和回滚。
缺少 remote、secret、设备或 CI 权限时只记录阻塞，不虚构完成；同步 release 证据和 docs/04、docs/06。
```

### B. 保存安全、冲突与恢复

```text
完成保存安全专项。先读 app/store.ts、app/save.ts、shell/external.ts、Banners.tsx、DiffView.tsx、
crates/md-fs 和相关证据。实现或验证未保存、保存失败、外部变更、冲突三选一、恢复草稿和重启恢复。
真实 WebView 走查交错写入、慢磁盘、进程中断、重试、保留本地/载入磁盘/查看 diff；记录前后字节哈希、
用户可见文案和恢复动作。不得把 store 单测当作完成证据。
```

### C. 编辑态连续性与搜索

```text
完成编辑器核心体验。先读 T9a-T9e、EditorPane.tsx、editorExtensions.ts、livePreview.ts、FindBar.tsx。
复核已接入的 @codemirror/search；定义公式、图片、HTML block、列表、任务列表、表格的可逆编辑契约；真实验证
中文 IME、撤销/重做、光标、滚动、标签切换、阅读态表格定位和焦点恢复。输出 20 结构差异矩阵，
真实 WebView 截图/录屏和输入延迟、CLS、焦点证据；不以 CSS 隐藏源码冒充所见即所得。
```

### D. 表格、图表与导出

```text
完成内容交付专项。先读 md-render table/graph、apps/desktop/src/export、ExportDialog.tsx、md-export、
crates/md-typst 和 2026-10-06 evidence index。先定宽表横滚/sticky、当前视图复制与原始数据复制、
Mermaid/ECharts SVG/PNG 2x、Viewer、HTML/Typst/PDF 降级契约，再实现。真实输出必须有字节、尺寸、页面
截图、字体/图片报告；导出报告默认只显示结果/影响/动作，技术详情折叠，不出现 kind/detail、body:not-found
或 engine threw 等内部字段。
```

### E. UX、UI、视觉和排版

```text
完成商业级界面收口。先读 packages/md-tokens、Toolbar.tsx、Settings.tsx、EmptyState.tsx、StatusBar.tsx、
ExportDialog.tsx、app.css 和本补充的 P2。按文档/视图/查找/内容/交付重组工具栏；补标题/路径/保存状态；
设置改正式 modal/drawer；统一 Esc、外部关闭、Tab、焦点恢复；空状态加入查看样例。建立正文 16px、行高
1.70-1.80、66-74ch、稳定标题/代码/说明字阶、平台字体回退和 token 颜色；删除硬编码颜色和负字间距。
验收 320/400px、200%/400%、浅深色、中英混排、键盘和真实截图绝对路径。
```

### F. 性能、无障碍与国际化

```text
完成真实体验基线。先读 tests/perf、reading/virtual、workers、WCAG 2.2 Quick Reference 和 locales。
固定设备、WebView、Node/Rust 和样本，测 10MB 打开、首屏、输入、滚动、搜索、切换标签、Worker、内存、
长任务和导出；只有有基线才做优化。验证 4.5:1 对比度、200% 放大、reflow、24px/32px 目标、键盘、
焦点可见/不被遮挡、读屏名称、状态播报和中英文长度。输出 p50/p95、trace、截图和回归阈值。
```

### G. 文档、样例与最终发布

```text
完成发布收口。先读 docs/site、README、PRIVACY.md、SUPPORT.md、release/0.1.0 和 docs/06。
把文档改成任务入口：打开、编辑表格、公式、图表、导出、恢复、回滚、隐私和脱敏反馈；维护一份覆盖
中英混排、长文、公式、代码、表格、图片、Mermaid、ECharts、脚注、批注和异常输入的样例。发布说明区分
新增、修复、平台差异和未完成项。最后更新 docs/04、docs/06、docs/ROADMAP.md 和证据索引，只有 P0/P1/P2
准入清单满足时才给出 candidate/release 建议。
```

## 7. 收口判断

当前建议：下一窗口优先执行 **A（P0 发布准入）** 或 **C（编辑核心）**，不要继续堆叠边缘功能。视觉和排版工作应在核心语义契约确定后执行，但可以先做 token、空状态和信息架构的低风险收口。当前不能称为 L4/L5 商业化候选。

## 8. Goal 首批推进：发布身份与文档入口收口（2026-10-07）

- **优先级**：P0/P3
- **用户问题**：应用更新器、安装脚本、包管理器清单、隐私/安全文档和使用指南指向旧的 `markdownbuddy/markdownbuddy`；文档站的英文页面还声明了 `lang="zh-CN"`；Scoop 命令指向一个并不存在于当前 checkout 的公开 bucket，用户会得到失败安装路径。
- **当前状态**：已修复本地入口。运行时默认仓库、Tauri updater、Cargo metadata、隐私/安全链接、安装/卸载脚本、Scoop/winget URL、发布证据检查器和中英文使用指南统一为当前 origin `zytor007/Markdownbuddy`。文档生成器新增 `--lang`，英文生成 `en-US`，中文生成 `zh-CN`。Scoop 使用说明改为明确“manifest 已准备、公开 bucket 尚未发布”，不再提供未经验证的 bucket 命令。
- **涉及文件**：`Cargo.toml`、`apps/desktop/src-tauri/tauri.conf.json`、`PRIVACY.md`、`SECURITY.md`、`packaging/install.sh`、`packaging/uninstall.sh`、`packaging/README.md`、`packaging/scoop/markdownbuddy.json`、`packaging/winget/manifests/m/MarkdownBuddy/MarkdownBuddy/0.1.0/*`、`tools/check-release-evidence.mjs`、`tools/build.py`、`docs/site/{en,zh}/index.md`、`docs/site/{en,zh}/index.html`。
- **自动化判据**：`tools/build.py` 使用项目配置 Python 成功生成中英文自包含 HTML；`git diff --check` 通过；静态搜索只剩 `docs/04` 历史审计记录中的旧仓库名；生成页面的 `lang` 属性分别为 `en-US` / `zh-CN`。
- **真实制品或设备判据**：远端仓库可匿名访问；真实 Release 的 `latest.json`、安装资产和签名与新 URL 一致；干净 macOS/Linux 安装脚本和 Windows 包管理器安装成功；Scoop bucket 发布后再恢复可复制的 Scoop 安装命令。
- **证据等级**：当前为 L1（本地文件、静态搜索和文档生成）；没有升级为 L3/L4/L5。
- **仍未验证**：GitHub `origin` 在当前环境无法连接 `github.com:443`；没有 candidate artifact、签名、真实 `SHA256SUMS`、公开 Scoop bucket 或三平台安装记录。Scoop/winget 仍保留全零哈希占位，不能作为发布值。
- **下一步**：先取得远端访问和 CI secret，再从当前 reviewed commit 运行 candidate；候选制品产生后回填真实哈希，随后做干净机器安装/更新/回滚。之后进入 B（保存恢复）或 C（编辑核心）专项。
