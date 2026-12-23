# 第八轮交接 · 2026-12-23

**0.1.0 暂缓发行。** 本地产品树 `f0a171b4687b4a42a741f5b312ffc6981d0bb9a9`。启动提交 `3ce5e83`。发行文档与产品变更一起交付。未修改远端。

1. 校验 ZIP 旁的 SHA-256，解压到新目录。从 round8 执行 `python3 scripts/verify.py`，断网打开 `index.html`。按引擎、语言和场景查看图片和辅助树。对照 `report/bindings.tsv`、`logs/exit.tsv` 及 `report/failures-and-retries.tsv`。打包后解压验证回执在 ZIP 旁。
2. 两份补丁择一。用独立索引从 `baseline/head` 应用 `patches/current.patch`，或从 `baseline/start.tree` 应用 `patches/round8.patch`。用 `git apply --cached --check`、`git apply --cached` 和 `git write-tree` 核对 `delivery.tree`。勿在已有更改上叠加两份补丁。
3. 按 [更新矩阵](ROUND8_UPDATE_MATRIX.md) 复跑。真实桌面首次启动 30 秒后自动检查，每 24 小时最多一次。关闭不影响手动检查。保留时钟、原稿哈希和失败日志。测试用隔离标识、合成稿及一次性 QA 密钥，生产配置保持不变。
4. 检查横幅不抢焦点，语言切换保留查找、正文、选区、撤销、标签和试写。下载后取消一次，核对无安装调用。再下载，编辑非活动文稿，验证安装和重启被阻止。Windows 的系统安装器会退出应用，实机确认不会自动重启。禁止用真实用户配置做故障注入。
5. 再做逐平台正式候选安装、升级、坏包拒绝、回滚、再升级及卸载后数据核验。保留 Windows、VoiceOver、Orca、输入法、400% 放大的逐控件证据。单独复测 WebKit 间歇性错误、全树 PSS、每轮滚动和每对查找。计费故障解除后须有同候选 CI 证据。完整阻塞见 [复验记录](ROUND8_REMEDIATION.md) 和 [回滚手册](ROLLBACK_RUNBOOK.md)。
