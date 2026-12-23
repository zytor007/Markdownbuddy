# MarkdownBuddy Privacy

Last updated on December 23, 2026

MarkdownBuddy is a local-file desktop application. It does not require an
account and does not send Markdown files, file contents, paths, recent-file
lists, session data, settings, or editing history to MarkdownBuddy services.

## What stays local

- Opened Markdown files are read from the path the user selects or passes to
  the application. Saving writes back only after an explicit user save.
- Recent files, open tabs, view preferences, and scroll positions are stored
  in the operating system application configuration directory as a local
  `session.json` file.
- Local file monitoring subscribes to containing directories to detect file
  replacements. Only changes to open document paths are forwarded to the
  editor. Configured sync folders use periodic file metadata checks.
- Unsaved edits are copied to the local WebView profile in IndexedDB for crash
  recovery. **Keep drafts and quit** also stores recovery copies there before
  closing the window. Restoring a draft opens it in the editor. Saving or discarding
  removes that recovery copy. Clearing the WebView profile removes its drafts.
- Font discovery examines local system and configured font directories. Font
  files are not uploaded.
- MarkdownBuddy has no built-in analytics, advertising, crash reporter,
  telemetry, account system, or cloud document store.

## Network requests

- By default the running desktop app checks
  `https://github.com/zytor007/Markdownbuddy/releases/latest/download/latest.json`
  after a 30-second startup delay, at most once per 24 hours. Turn this off
  in **Reading settings → Application updates**. **Check now** works independently.
  The WebView profile stores the switch and time of the last request locally,
  including failed attempts. An offline check makes no request. Reconnecting
  can trigger a due check. There is no updater service after the app exits.
- GitHub and its download infrastructure can see ordinary HTTPS request data,
  including IP address, time and client headers. The check requests a fixed
  manifest without sending document text, paths, drafts, session data, editing
  history, account identifiers or analytics. Platform selection is local.
  **Release notes** opens the version page in your browser only on request.
- A package is requested only when you start a download. The native updater
  verifies the bytes and signed version using the embedded Minisign public key
  before offering installation. Cancelling releases the staged package.
  Installation needs a separate confirmation. Restart is opt-in. The Windows
  installer closes the app and leaves it for you to reopen.
- Good and Fine PDF export download the pinned Typst engine from the official
  GitHub release on first use. The application checks the archive and executable
  hashes and compiles the document locally. Fast PDF uses the system print
  dialog. A network download failure also opens this dialog.
- Mermaid, ECharts, KaTeX, and MathJax are bundled application dependencies;
  rendering them does not upload document text.
- Images whose Markdown source uses an `https` URL can request that URL in the
  WebView. The remote server can therefore observe a normal image request, as
  with any browser. Plain external `http` images are blocked by the current
  content security policy; `http://asset.localhost` is reserved for Tauri's
  local asset protocol. Local images are loaded through that asset protocol.
- External links are opened only when the user activates them. MarkdownBuddy
  does not crawl links in the background.

The application does not silently contact an endpoint to submit document
content. Network access can still be visible when a user opens an external
link, loads a remote image, downloads the PDF engine, or checks for an update.

## Support data

When reporting a problem, users may choose to provide a version, platform,
reproduction steps, sanitized logs, and a small redacted sample. Do not send
passwords, signing keys, private documents, or unredacted file paths. Support
does not need the document contents to investigate an installation or updater
failure.

## Changes

If a future release adds a network service, telemetry, crash reporting, or
account feature, this document will be updated before that feature is enabled.
Questions and privacy requests can be filed through the project support
process described in [`SUPPORT.md`](SUPPORT.md).
