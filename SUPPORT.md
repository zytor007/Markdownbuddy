# MarkdownBuddy Support

[问题反馈 / Report a bug](https://github.com/zytor007/Markdownbuddy/issues/new?template=bug_report.yml) · [功能建议 / Request a feature](https://github.com/zytor007/Markdownbuddy/issues/new?template=feature_request.yml) · [中文指南](docs/site/zh/index.md) · [English guide](docs/site/en/index.md)

## 反馈前请先保护原稿

如果遇到内容丢失，先停止编辑并保留原文件副本。保留应用数据和各窗口的草稿，避免清理缓存或直接重装。需要回退时，请先查阅[回滚手册](release/0.1.0/ROLLBACK_RUNBOOK.md)。

普通问题请提供应用版本或提交号、系统版本、界面语言、复现步骤和预期结果。可用[示例文稿](docs/examples/)代替私人文件。若问题只在导出 PDF 时出现，请注明使用系统打印还是 Typst、版式、出错页码和查看 PDF 的应用。

公开反馈前请移除正文隐私、凭据、密钥和本机路径。安全问题请按[安全政策](SECURITY.md)私下报告。

## Reporting a problem

MarkdownBuddy is maintained as a local-file application. Use the project's
issue tracker for ordinary questions and reproducible bugs. Use the private
security advisory form described in [`SECURITY.md`](SECURITY.md) for suspected
vulnerabilities.

## Include

- MarkdownBuddy version or commit, operating system version and interface language
- how you ran the app, such as a source build or an installed package
- a small reproduction using a [sample document](docs/examples/) if possible
- whether the file was changed by another program or sync client
- for PDF issues, the export method (system print or Typst), layout, page
  number and PDF viewer
- sanitized logs and the relevant error text

Before attaching anything, remove credentials, private document text, signing
keys, and full paths if they reveal sensitive names. A checksum, file size,
encoding, and a redacted excerpt are usually enough to investigate a save or
update failure.

## Data-loss reports

Stop editing the affected file, keep a copy of the original bytes and record
the app version. Preserve local drafts and app data before trying a reinstall
or rollback. Follow the
fixed-version procedure in [`release/0.1.0/ROLLBACK_RUNBOOK.md`](release/0.1.0/ROLLBACK_RUNBOOK.md)
and attach the before/after hashes when it is safe to do so.

## 更新失败时

在「阅读设置 → 应用更新」查看上次检查时间和状态。没有公开版本或当前平台缺少制品时，可能取不到清单或安装包。离线时请联网后立即检查。请求超时或代理出错时先检查网络设置。自动检查默认每 24 小时最多一次，可在此关闭。后台失败不会中断编辑。

下载前先保存所有标签和中英文首页试写稿。验签通过后，可取消或确认安装。签名、架构、版本或清单错误时请停止安装并报告版本、平台、错误和发生时间。不要绕过验证。Windows 安装器会退出应用，完成后手动打开。其他平台可稍后重启。

## Release and updater reports

**Reading settings → Application updates** shows the last attempt and result.
Use **Check now** after reconnecting or checking your proxy. If the first
release is still pending or your platform has no artifact, the manifest or
package may be unavailable. You can turn off the daily background check here.
Save every tab and both languages’ sample edits before downloading. You can
cancel after verification. Stop if the manifest, signature, architecture or
version is wrong. Report the time and displayed error. On Windows, reopen the
app manually once the installer finishes. Elsewhere you can defer restart.

For an installation or update failure, include the release URL, platform,
architecture, channel, and the relevant `SHA256SUMS` row. Never disable
signature verification as a troubleshooting shortcut. `MB_SKIP_VERIFY=1` is
an explicit local escape hatch for the installer and should not be used as
evidence that a release is healthy.
