# MarkdownBuddy 0.1.0 回滚运行手册

2026-11-22 已在 macOS 真机完成独立 QA 标识的 0.1.0 → 0.1.1 更新与手动回滚。正式仓库已配置，公开 Release 为零，签名候选等待 CI 恢复。[验收结果](../../artifacts/production/2026-11-22/installation-lifecycle/README.md) · [CI 状态](../../artifacts/production/2026-11-22/release/ci-status.json)

## 适用范围

这份手册处理两类情况：

1. 版本已经发布，但安装包或更新包出现阻断问题。
2. 用户已经安装了问题版本，需要回到上一份已验证版本。

回滚只替换应用本身。Markdown 文件、会话文件和设置目录不属于应用包，卸载脚本默认保留它们。

## 发布侧回滚

1. 暂停 `publish` 和 `distribute`，保留问题 Release 的原始资产，不覆盖同名文件。
2. 记录问题版本、受影响平台、GitHub Actions run URL、`SHA256SUMS`、`latest.json`、`.sig` 和用户可见错误。
3. 对上一份已验证 Release 重新执行发布证据检查：

   ```sh
   node tools/check-release-evidence.mjs \
     --artifacts-dir dist \
     --release-meta-dir release-meta \
     --expected-version <previous-version> \
     --repository <owner/name>
   ```

4. 若需要恢复更新入口，发布一个从已修复 commit 构建的更高版本。不要把旧版本的 `latest.json` 或签名文件改写成别的字节。
5. 在恢复发布前重新完成 candidate 审阅、三平台安装和 updater 跨版本验收；将问题版本列入 Release Notes 的已知问题。

## 用户侧回滚

应用内 updater 只接受签名且版本匹配的更新包，生产回滚采用手动重新安装上一份已验证版本：

1. 从正式 Release 下载对应平台的旧版本资产和 `SHA256SUMS`。
2. 先校验资产哈希，再按平台安装；不要使用来源不明的重打包文件。
3. 关闭 MarkdownBuddy，运行旧版本安装器或 `packaging/install.sh` 的固定版本路径。
4. 重新打开原 Markdown 文件，确认内容、编码和行尾未改变。
5. 若问题仍在，保留旧版本、文件哈希和日志，提交支持材料；不要删除用户文件来“清理安装”。

macOS / Linux 回滚到已发布的 0.1.0 时可运行以下命令。如果安装时指定了目录，传入相同的 `MB_INSTALL_DIR`。macOS 若曾回退到用户 Applications 目录，使用安装日志给出的实际目录。

```sh
MB_VERSION=0.1.0 sh packaging/install.sh
```

Windows 用户优先从 Scoop 固定到已验证版本；直接安装包仍需先核对发布页哈希，并遵循系统的未签名提示。

## 证据与解除条件

- 本地已验证：发布证据门禁拒绝篡改载荷、错误签名、缺失 checksum、未登记文件和额外 metadata；卸载默认保留用户数据。
- 真实回滚证据：在干净 Windows、macOS、Linux 设备上从问题版本恢复到上一版本，并保存前后版本、哈希、安装日志和文件字节抽样。
- macOS 独立 QA 身份已验证缺少签名版本、版本不匹配、有效更新、重启与手动降级。回滚后显示 0.1.0 并再次发现 0.1.1，文档与替换期间的会话哈希均保留。[逐步记录](../../artifacts/production/2026-11-22/installation-lifecycle/updater/updater.json)
- 正式候选仍需恢复 GitHub Actions 计费和仓库写入身份，在同一提交上完成 CI、生成签名制品，并在三平台干净环境复核。
