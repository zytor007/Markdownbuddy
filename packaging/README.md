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
├── install.sh                 macOS / Linux 一行命令安装（通道 B）
├── uninstall.sh               对应的卸载脚本
├── scoop/
│   └── markdownbuddy.json     Scoop manifest（通道 A）
└── winget/
    └── manifests/m/MarkdownBuddy/MarkdownBuddy/<version>/
        ├── MarkdownBuddy.MarkdownBuddy.yaml              version
        ├── MarkdownBuddy.MarkdownBuddy.installer.yaml    installer
        └── MarkdownBuddy.MarkdownBuddy.locale.en-US.yaml defaultLocale
```

`scoop/markdownbuddy.json` 的内容需要**复制到桶仓库**（约定期为 `markdownbuddy/homebrew-tap` 的 `bucket/` 目录下），Scoop 客户端只认桶仓库里的那份。

CI 流水线在 `.github/workflows/release.yml`。

---

## 3. 三条不可违反的规则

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

进程被 `SIGKILL`，**没有控制台输出、没有堆栈**，极难排查。所以 CI 里固定做两件事：

1. `codesign --force --deep --sign - MarkdownBuddy.app`
2. 断言 `codesign -dvvv` 的输出含 `Signature=adhoc`，且 `codesign --verify --deep --strict` 通过

**顺序也很重要**：先签名、再打包。反过来会让 `.tar.gz` 里留下过期签名。

### 规则 3：每版必须发 `SHA256SUMS`

没有代码签名时，`SHA256SUMS` 就是信任锚点：

- 用户可以对着**公开 CI 的日志**核对哈希
- `install.sh` 在有这个文件时会强制校验，不匹配就拒绝安装
- Scoop 的 `autoupdate` 直接从这个文件取哈希

这是所有未签名开源项目的共同做法。

---

## 4. 发布流程

```bash
# 1. 打 tag 即触发整个流水线
git tag v0.1.0 && git push origin v0.1.0
```

CI 依次完成：

| 阶段 | 动作 |
|---|---|
| `build` | 四目标矩阵构建（2× macOS / Linux / Windows），macOS 签名 + 校验，生成分发用 `.tar.gz`，Windows 生成便携 zip |
| `publish` | 汇总产物 → 生成 `SHA256SUMS` → 生成 `latest.json`（自动更新清单）→ 建 GitHub Release |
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

### 更新机制不需要服务器

`tauri.conf.json` 里把 updater 指向 Release 上的静态文件即可：

```json
{
  "plugins": {
    "updater": {
      "active": true,
      "pubkey": "<TAURI_SIGNING_PUBLIC_KEY>",
      "endpoints": [
        "https://github.com/markdownbuddy/markdownbuddy/releases/latest/download/latest.json"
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

- [ ] `sh -n packaging/install.sh` 与 `shellcheck -s sh packaging/install.sh` 通过
- [ ] 在一台**从未装过本应用**的干净 macOS 上跑 `install.sh`，双击能直接打开、无"已损坏"
- [ ] 同样的干净 macOS 上，**故意用浏览器下载 `.tar.gz`** 再解压双击，确认会报"已损坏"——这验证了通道差异确实存在
- [ ] Windows 干净机器上 `scoop install` 后首次启动无 SmartScreen
- [ ] `winget install` 能装成功（是否弹警告不作为通过条件）
- [ ] 应用内"检查更新"能从 `latest.json` 拿到新版本并完成 minisign 校验
- [ ] `SHA256SUMS` 与实际上传产物逐条对得上
- [ ] 第三方 action **已钉到 commit SHA**（供应链加固，见 release.yml 顶部注释）
