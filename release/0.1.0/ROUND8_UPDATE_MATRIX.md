# 第八轮自动更新测试矩阵 · Update test matrix

2026-12-23，产品树 `f0a171b4687b4a42a741f5b312ffc6981d0bb9a9`。所有路径以本地证据目录 round8 为根。浏览器使用构建后的前端和隔离的 Tauri IPC，自动检查时钟使用 Playwright 快进。不会访问正式更新服务、启动安装器或重启设备。

## 双引擎

| 用例 | 范围 | 断言 | 原始记录 |
|---|---|---|---|
| appearance | 48/48 | 启动前 24 秒零请求，越过 30 秒后横幅出现且查找仍有焦点。回车进入更新区，Tab 到开关，切换语言再关闭，焦点回到入口。核对标签、查找词、发布日期、按钮、说明链接、辅助名称和横向溢出 | `shots/product-ui/{engine}/{language}-{theme}-{size}/` |
| scheduling | 4/4 | 关闭后重载、手动检查、已是最新、重启保留冷却、断网无请求、联网补查、24 小时到期再查、清单参数为空 | `{language}-scheduling` |
| lifecycle | 4/4 | 检查中、25% 进度、切换语言、验签待确认、取消释放包、重新下载、确认安装、稍后重启、重启失败重试。只发出一次安装命令 | `{language}-lifecycle` |
| faults | 4/4 | 后台失败无弹窗。手动复验网络、代理、超时、错误清单、降级、架构、缺少平台、缺件、签名、版本和安装错误。缺日期和 Windows 退出提示 | `{language}-faults` |
| protect | 4/4 | 下载过程中关闭设置后编辑，回到设置阻止安装。撤销后安装，修改并切换至另一标签后仍阻止重启 | `{language}-protect` |
| trials | 4/4 | 一种语言的首页试写未保存，切到另一种语言后仍禁止下载，原稿不受影响 | `{language}-trials` |

- Chromium 159.0.8154.6、WebKit 27.2，zh-CN 与 en-US。外观分别为明、暗及 320×640、520×420、800×600、1120×800、1440×900、1920×1080。其余五组流程在 800×600 深色窗口覆盖两种语言和引擎。均为 DPR 2、正文字号 150%。320 像素是浏览器压力场景，桌面配置最小宽度仍为 520。
- 每个用例包含 `trace.json`、截图及同名文本辅助树。流程按引擎和语言组合计数，故障类型不重复计入总数。单测另覆盖重复操作、卸载后资源释放、时钟异常、存储配额、未知长度进度和原始错误脱敏。
- 既有 `round7-locales.mjs`、`round7-switch.mjs`、`recovery.mjs` 和 `tab-accessibility.mjs` 保留原断言。另查正文、选区、撤销重做、草稿、编辑器查找、导出失败、配额、恢复、磁盘冲突与菜单。系统读屏、输入法和 400% 放大仍待验收。

## 原生

| 范围 | 核对项 | 记录 |
|---|---|---|
| Tauri 2.14.1，原生测试 | 临时本地 HTTP 服务提供坏 JSON、404、降级、错误语义版本、篡改包、签名版本不符、无签名版本及正确 QA 包。检查真实插件返回的错误类型。校验发布路径和架构 | `logs/product-rust-qa.log`，`raw/trust/` |
| macOS arm64，独立 QA 标识 | 真实应用读取本机合成清单，检查启动、冷却、设置与语言。产品树保留原有端点和公钥 | `raw/mac/`，`logs/mac-*.log` |
| 未验证 | 正式安装器、真实代理和弱网、签发制品的内部架构、Windows 进程退出、各平台跨版本升级与回滚、系统读屏口述 | 保持阻塞 |

## 复跑

在仓库根目录执行下列命令。每次使用新的输出目录。先安装锁定的依赖、Playwright 浏览器和平台构建工具。更新器测试的签名向量来自一次性 QA 密钥。

```sh
pnpm build:desktop
out=$(mktemp -d)
for engine in chromium webkit
do
  OUT="$out/update" node apps/desktop/tests/round8-updates.mjs "$engine"
  OUT="$out/regression" node apps/desktop/tests/round7-locales.mjs "$engine"
done
cargo test --locked -p markdownbuddy-desktop --lib ipc::updater -- --nocapture --test-threads=1
```

详细记录见 `report/update-matrix.tsv`、`report/failures-and-retries.tsv` 和 `logs/exit.tsv`。任何失败均独立保留。
