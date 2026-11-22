# packaging/ — 分发通道

这个目录存放 MarkdownBuddy 的**所有分发通道定义**。设计目标只有一个：

> 用户装上并打开 MarkdownBuddy 的全过程，**不出现任何安全警告，也不需要任何一方付费**。

---

## 1. 五条通道

| 通道 | 命令 | 平台 | 会触发安全检查吗 | 定位 |
|---|---|---|---|---|
| **A · Scoop** | `scoop install markdownbuddy` | Windows | **否** | Windows 首选 |
| **B · install.sh** | `curl -fsSL .../install.sh \| sh` | macOS / Linux | **否** | macOS 首选 |
| **C · curl.exe** | `curl.exe -L -o setup.exe <url>` 后运行 | Windows | **否** | 不装包管理器时的兜底 |
| D · winget | `winget install MarkdownBuddy.MarkdownBuddy` | Windows | **可能** | 只求"能被搜到" |
| E · 直下安装包 | 从 Releases 页下载 `.dmg` / `.exe` | 全平台 | **是** | 给不熟悉命令行的用户，附绕过指引 |

### 为什么 A/B/C 不会触发警告

macOS 与 Windows 的安全拦截**都不是在"程序运行"时触发的，而是在"文件被打上来源标记"时触发的**：

| 平台 | 来源标记 | 谁打标记 | 谁不打标记 |
|---|---|---|---|
| macOS | `com.apple.quarantine` | 浏览器、邮件客户端、Homebrew cask | **`curl` / `scp` 下载；`tar` / `unzip` 解压** |
| Windows | Mark of the Web（`Zone.Identifier`） | 浏览器、邮件客户端、**winget** | **`scoop`（主动 unblock）；内置 `curl.exe`** |

没有标记 → Gatekeeper / SmartScreen 根本不评估 → 未签名程序正常启动。

> ⚠️ **winget 不在"无警告"通道里。** winget 会给下载的安装包设置 zone 信息，未签名时仍可能被 SmartScreen 拦下。它的价值是**可发现性**——Windows 用户默认就有 winget，搜得到、装得上。

---

## 2. 文件清单

```
packaging/
├── install.sh                    macOS / Linux 一行命令安装（通道 B）
├── uninstall.sh                  对应的卸载脚本
├── check-adhoc-signature.sh      签名判据（release.yml 调用，见 §3 规则 2）
├── verify-release-tarball.sh     解包发布产物、把里面的 .app 交给上面那份判据
├── tests/
│   ├── install_sh.test.sh                 安装、替换失败恢复及桌面入口测试
│   ├── uninstall_sh.test.sh               自定义安装位置、保留数据及显式清理测试
│   ├── check_adhoc_signature.test.sh      签名判据的测试（15 条断言）
│   └── verify_release_tarball.test.sh     回读侧的测试（36 条断言）
├── scoop/
│   └── markdownbuddy.json        Scoop manifest（通道 A）
└── winget/
    └── manifests/m/MarkdownBuddy/MarkdownBuddy/<version>/
        ├── MarkdownBuddy.MarkdownBuddy.yaml              version
        ├── MarkdownBuddy.MarkdownBuddy.installer.yaml    installer
        └── MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml defaultLocale
```

`tests/` 里的脚本**不需要任何测试框架**，直接 `sh` 跑：

```bash
sh packaging/tests/install_sh.test.sh
sh packaging/tests/uninstall_sh.test.sh
sh packaging/tests/check_adhoc_signature.test.sh
sh packaging/tests/verify_release_tarball.test.sh
node tools/check-updater-signature.mjs
```

它们不 mock 业务逻辑：sha256 用系统真工具算、tar 真解压、文件系统是真的，只把
`curl`（换成读本地夹具目录）和 `codesign`（换成按用例报告签名形态）两个**外部命令**
放在 PATH 前面顶掉。回读那一套连 `tar` 都不换 —— 解包正是可能丢掉签名的那一步，
换掉它等于在测替身。

`check-adhoc-signature.sh` 单独抽成文件，是因为它此前位于 `release.yml` 的
`run:` 块里 —— **只在发版时执行过，而没有任何人能在本地跑它**。判定规则只在
一个可执行、可测试的地方存在，与 `install.sh` 里内嵌的那份是同一套判据
（`install.sh` 必须自包含，无法共享代码，所以那一份由 `install_sh.test.sh` 单独钉住）。

`verify-release-tarball.sh` 出于同一个理由单独成文件：它是**回读侧**，验的是
用户真正下载的那个 `.tar.gz` 解出来的 `.app`，而不是构建目录里的那份。它**不**
重写判据 —— 解包、定位、把 `.app` 交给 `check-adhoc-signature.sh`，并把对方的
`0/1/2` 原样透传（"产物是坏的"和"没得查"必须还能分辨）。

仓库根的 `tools/check-updater-signature.mjs` 是 updater 的正向/反向测试与私钥扫描，
不属于 `packaging/tests/` 的 shell 通道断言。

自定义目录安装和卸载均接受 `MB_INSTALL_DIR`。macOS 传入安装日志所示的应用目录，Linux 传入启动链接所在目录。默认卸载保留文档和会话。macOS 安装、失败重试、签名更新及回滚均有本地验收记录。[制品和结果](../artifacts/production/2026-11-22/installation-lifecycle/README.md)

CI 在 ubuntu 和 macos 两个 runner 上各跑一遍，因为安装路径本身分叉
（macOS 是 `.app` 包，Linux 是 AppImage + `.desktop`）。

`scoop/markdownbuddy.json` 的内容需要**复制到桶仓库**（约定期为 `markdownbuddy/homebrew-tap` 的 `bucket/` 目录下），Scoop 客户端只认桶仓库里的那份。

CI 流水线在 `.github/workflows/release.yml`。

---

## 3. 四条不可违反的规则

### 规则 1：解压只能用 `tar` / `unzip`，绝不能用 `ditto`

`ditto` 会保留扩展属性，把 `com.apple.quarantine` 一路复制到 `.app` 上。结果是用户双击时看到 **"MarkdownBuddy 已损坏，无法打开"**——而不是一个可以点"打开"的警告。

Finder 的"压缩"和 `ditto` 都属于这一类，CI 里同样禁用。

### 规则 2：macOS 必须显式做一次 ad-hoc 签名并校验

Apple silicon 上**内核要求所有可执行文件都带签名**，ad-hoc 签名就够（Apple 官方原话：*"a simple ad-hoc signature is sufficient"*），不需要任何 Apple 账号。

但**仅有链接器自动附加的签名不够**。`flags=adhoc,linker-signed` 的二进制在 macOS 15+ 会被 Apple System Policy 拒绝：

```
kernel: load code signature error 2 for file "..." (AppleSystemPolicy)
ASP: Security policy would not allow process
```

进程被 `SIGKILL`，**没有控制台输出、没有堆栈**，极难排查。所以 CI 里固定做三件事：

1. `codesign --force --deep --sign - MarkdownBuddy.app`
2. 跑 `sh packaging/check-adhoc-signature.sh <app>`，断言它**不是** linker-signed
   （见下面那条，别改成只看 `Signature=adhoc`）
3. 打包之后再跑 `sh packaging/verify-release-tarball.sh <tarball> MarkdownBuddy.app`：
   把刚做出来的 `.tar.gz` 解开，对里面那个 `.app` 重跑**同一套**判据

**顺序也很重要**：先签名、再打包。反过来会让 `.tar.gz` 里留下过期签名。
而这条规则此前只是写在文档里：第 1、2 步验的都是构建目录里的 `.app`，没有任何
东西回头看落在磁盘上的产物，所以把两步调换照样全绿。第 3 步就是为它加的 ——
它也是整条链上**唯一**盯着"用户真正会拿到的那份字节"的检查。

#### ⚠️ 判据说反了就等于没有校验

最容易写错、也最难发现的一点：**`Signature=adhoc` 单独不足以判定，`codesign --verify`
也不足以判定。** 两者对 linker-signed 的二进制**都成立** ——

```text
CodeDirectory v=... flags=0x2(adhoc)                    ← 我们要的
CodeDirectory v=... flags=0x20002(adhoc,linker-signed)  ← System Policy 会杀掉它
```

`codesign -dvvv` 对两者都打印 `Signature=adhoc`；`codesign --verify --deep --strict`
对两者都返回 0（在 macOS 26.5.1 上用 clang 构建的探针实测）。**唯一可靠的判据是
`flags=` 那一行里没有 `linker-signed`。**

这条错误曾经同时存在于 `install.sh` 和 `release.yml` 两处 —— 也就是说，流水线会
"验证通过"一个它自己文档里写明会被 SIGKILL 的包。两处现已修正：`release.yml` 改为
调用 `check-adhoc-signature.sh`，`install.sh` 因必须自包含而保留内嵌版本。
两份都由测试钉住（`check_adhoc_signature.test.sh` 的 `linker` 用例、
`install_sh.test.sh` 的 `linker` 用例），改回旧写法立刻变红。

### 规则 3：每版必须发 `SHA256SUMS`

没有代码签名时，`SHA256SUMS` 就是信任锚点：

- 用户可以对着**公开 CI 的日志**核对哈希
- `install.sh` 强制要求这个文件并校验，不存在或不匹配都会拒绝安装
- Scoop 的 `autoupdate` 直接从这个文件取哈希

这是所有未签名开源项目的共同做法。

### 规则 4：帮助文本必须内嵌，不能从 `"$0"` 读回来

这两个脚本的标准用法是 `curl -fsSL ... | sh`。在这种形态下 **`$0` 是 `sh`，不是脚本文件**，
所以"读自己第 2–11 行当帮助"的写法会去打开一个叫 `sh` 的文件：正常情况什么都不打印、
**退出码 0**；如果当前目录恰好有个 `sh` 文件，它会打印那个文件的内容。

帮助文本一律用 heredoc 内嵌。测试里有一条断言专门看这点：帮助输出**不得包含注释标记 `#`** ——
因为文件头注释里同样写有 `Environment variables:` 这些字样，只断言"输出里有这段话"
是拦不住这个 bug 的（试过，见 `tests/install_sh.test.sh` 的注释）。

---

## 4. 发布流程

候选验收不需要先推版本 tag。将目标 commit 放到正式托管分支后，先确认普通 `ci.yml`
已经对该精确 commit SHA 成功，再在 GitHub Actions 的 `release` workflow 选择该 ref，
以 `mode=candidate` 手动运行；流水线只构建并上传
`release-review`，不会创建 tag 或 Release。候选版本从仓库 manifests 读取，updater 签名密钥
缺失时构建失败。

所有发布闸门通过且项目所有者明确授权后，再对**同一个 ref / commit**以 `mode=publish`
运行，填写已审阅的 `review_run_id` 并确认发布。流水线会核对候选 run 的 workflow、成功状态和
commit SHA，重新校验该 run 的 artifacts、`SHA256SUMS` 与 manifests，然后才在该 SHA 上创建
版本 tag 和 GitHub Release。不得在验收前推版本 tag；当前仓库只有本地 checkout，尚不能运行此
GitHub Actions 流程。

CI 依次完成：

| 阶段 | 动作 |
|---|---|
| `build` | tag push 或 `mode=candidate` dispatch 启动四目标矩阵构建（2× macOS / Linux / Windows）；macOS 签名 → 校验 → 打包 → **解包回读校验**；Windows 生成便携 zip 与 updater archive |
| `prepare` | 汇总产物 → 生成 `SHA256SUMS`、版本化 manifests 与 `latest.json`（自动更新清单）→ 上传 `release-review` 候选 artifact；**不创建 tag 或 Release** |
| `publish` | 所有闸门通过并获明确授权后，以 `mode=publish` 手动 dispatch；下载并重新校验**同一 run / 同一 commit**的候选 artifact，再在该 SHA 上创建 tag 与 GitHub Release |
| `distribute` | 更新 Scoop 桶 manifest → 提 winget PR（两者都是可选的，缺 token 就跳过，不阻塞发布） |

### 需要的仓库 Secrets

| Secret | 必需 | 用途 |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | ✅ | 给更新包签名（minisign，免费） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 可选 | 私钥口令 |
| `TAP_TOKEN` | 可选 | 向 Scoop 桶仓库推送的 PAT |
| `WINGET_TOKEN` | 可选 | 向 `microsoft/winget-pkgs` 提 PR 的 PAT（`public_repo` 权限） |

自动更新的密钥对用 Tauri CLI 生成一次即可，**不需要任何证书或付费服务**：

```bash
pnpm tauri signer generate -w ~/.tauri/markdownbuddy.key
```

公钥写进 `tauri.conf.json` 的 `plugins.updater.pubkey`，私钥进仓库 Secret。

### Updater 产物与清单键

Tauri v2 的 updater 下载的是**专用归档**，不是 Scoop / winget 使用的普通安装器。`latest.json` 的平台键和文件名必须保持如下对应（`{ver}` 为 `0.1.0` 这类版本号）：

| 平台键 | updater payload | 签名文件 |
|---|---|---|
| `darwin-aarch64-app` | `MarkdownBuddy_{ver}_aarch64-apple-darwin.tar.gz` | 同名 `.sig` |
| `darwin-x86_64-app` | `MarkdownBuddy_{ver}_x86_64-apple-darwin.tar.gz` | 同名 `.sig` |
| `windows-x86_64-nsis` | `MarkdownBuddy_{ver}_x64-setup.exe.zip` | 同名 `.sig` |
| `windows-x86_64-msi` | `MarkdownBuddy_{ver}_x64_en-US.msi.zip` | 同名 `.sig` |
| `linux-x86_64-appimage` | `MarkdownBuddy_{ver}_amd64.AppImage.tar.gz` | 同名 `.sig` |

`MarkdownBuddy_{ver}_x64-setup.exe`、普通 `.msi` 和便携 ZIP 是安装/分发通道产物，**不能**填进 updater 清单。应用下载 payload 后由 Tauri 插件验 Minisign 签名；`requireSignedVersion: true` 还会拒绝签名内版本与清单版本不一致的旧包。验签失败没有安装绕过路径。

根 `NOTICE` 与 `LICENSES/EPL-2.0.txt`、`LICENSES/SIL-OFL-1.1.txt`、`LICENSES/CDLA-Permissive-2.0.txt` 通过 Tauri `bundle.resources` 放进 app resources。macOS updater tarball 和 Windows portable ZIP 都会解包回读 `NOTICE` 与三份许可证全文，并逐字节校验。Windows 便携包同时回读 PDF 使用的中文字体，有独立 WebView2 加载器时一并归档。Linux 安装器按同一份校验和验证发布图标。NSIS / MSI / AppImage 的最终候选包内容仍需在真实 `release-review` 制品审阅时检查。

### 更新机制不需要服务器

`tauri.conf.json` 里把 updater 指向 Release 上的静态文件即可：

```json
{
  "plugins": {
    "updater": {
      "active": true,
      "pubkey": "<TAURI_SIGNING_PUBLIC_KEY>",
      "endpoints": [
        "https://github.com/zytor007/Markdownbuddy/releases/latest/download/latest.json"
      ]
    }
  }
}
```

---

## 5. 仓库里的占位符（CI 会覆盖）

下面两处现在是占位值，**首次发版前必须由 CI 或人手填成真实值**：

| 文件 | 字段 | 当前值 |
|---|---|---|
| `scoop/markdownbuddy.json` | `architecture["64bit"].hash` | 64 个 `0` |
| `winget/.../installer.yaml` | `InstallerSha256` | 64 个 `0` |

版本号 `0.1.0` 同样是示例值，发版时整个 winget 目录需要按新版本号**复制一份**再改（winget 的目录结构按版本分目录）。

---

## 6. 为什么没有 Homebrew cask

**因为 cask 这条通道已经被封死了。**

Homebrew 5.0.0 公告明确：**从 2026-09-01 起，所有过不了 Gatekeeper 检查的官方 cask 会被禁用**；`--no-quarantine` 标志也已被废弃。也就是说，未签名的 `.app` 走 cask 不仅要花钱签名，之后连临时绕过都会被关闭。

所以 macOS 上我们**不进 cask**，主通道是 `install.sh`。将来若确实需要 Homebrew 生态，只能发 **formula**（官方说明 formula / bottle 不受此政策影响），但用一个 formula 去装 `.app` 属于非典型用法，需要时再单独评估。

---

## 7. 首次发布前的验证清单

- [x] `shellcheck -s sh -S warning packaging/*.sh` 通过，且 `tests/` 下三个套件全绿
      —— 已自动化：CI 的 `packaging` job（ubuntu + macos 双平台）
- [ ] 在一台**从未装过本应用**的干净 macOS 上跑 `install.sh`，双击能直接打开、无"已损坏"
      （**必须是 macOS 15 或更新**：linker-signed 只在 15+ 被 System Policy 拒绝，
      在更老的系统上验证不出这条）
- [ ] 同样的干净 macOS 上，**故意用浏览器下载 `.tar.gz`** 再解压双击，确认会报"已损坏"——这验证了通道差异确实存在
- [ ] Windows 干净机器上 `scoop install` 后首次启动无 SmartScreen
- [ ] `winget install` 能装成功（是否弹警告不作为通过条件）
- [ ] 应用内"检查更新"能从 `latest.json` 拿到新版本并完成 minisign 校验
- [x] 本地签名反向测试：正确载荷通过，修改载荷和错误公钥拒绝；工作区扫描不到私钥
- [ ] 在全新机器上真实安装一次更新（本地反向测试不替代端到端验收）
- [ ] `SHA256SUMS` 与实际上传产物逐条对得上
- [ ] 第三方 action **已钉到 commit SHA**（供应链加固，见 release.yml 顶部注释）
