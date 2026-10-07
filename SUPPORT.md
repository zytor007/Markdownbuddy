# MarkdownBuddy Support

MarkdownBuddy is maintained as a local-file application. Use the project's
issue tracker for ordinary questions and reproducible bugs. Use the private
security advisory form described in [`SECURITY.md`](SECURITY.md) for suspected
vulnerabilities; do not publish an exploit in a public issue first.

## Include

- MarkdownBuddy version and operating system version
- installation channel (Scoop, winget, `install.sh`, package, or updater)
- a short reproduction with the smallest document that shows the problem
- whether the file was changed by another program or sync client
- sanitized logs and the relevant error text

Before attaching anything, remove credentials, private document text, signing
keys, and full paths if they reveal sensitive names. A checksum, file size,
encoding, and a redacted excerpt are usually enough to investigate a save or
update failure.

## Data-loss reports

Stop editing the affected file, keep a copy of the original bytes, and record
the application version before trying a reinstall or rollback. Follow the
fixed-version procedure in [`release/0.1.0/ROLLBACK_RUNBOOK.md`](release/0.1.0/ROLLBACK_RUNBOOK.md)
and attach the before/after hashes when it is safe to do so.

## Release and updater reports

For an installation or update failure, include the release URL, platform,
architecture, channel, and the relevant `SHA256SUMS` row. Never disable
signature verification as a troubleshooting shortcut. `MB_SKIP_VERIFY=1` is
an explicit local escape hatch for the installer and should not be used as
evidence that a release is healthy.
