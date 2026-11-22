# MarkdownBuddy 0.1.0

MarkdownBuddy is a desktop Markdown reader and editor for people who want
source files to stay simple while tables, diagrams, formulas, and long
documents remain pleasant to read.

## Included

- Reading, editing, and explicit source modes for Markdown files.
- GFM tables with view-only sorting, filtering, hidden columns, and copy.
- Mermaid and ECharts fences, math, images, task lists, footnotes, and code
  highlighting with readable fallbacks.
- Outline navigation, document find, multiple tabs, themes, layouts, font
  scale, and English / Simplified Chinese UI strings.
- Single-file HTML, Typst source and PDF export. Fast PDF opens the system print
  dialog. Good and Fine use a verified compiler and fall back to printing when
  its download fails. Diagrams can be saved as SVG or 2× PNG.
- Local recovery for unsaved edits. Reopening the file offers the recovered text for review and explicit save.
- Signed in-app updates with an embedded Minisign public key.
- Scoop, `curl` installer, winget discovery manifests, and direct release
  assets with `SHA256SUMS`.

## Known limitations

- The release candidate has not received formal Scoop or winget hashes from a
  CI-produced 0.1.0 artifact. The all-zero values in the repository remain
  placeholders until the candidate run is reviewed.
- The release workflow now reads `NOTICE` back from the macOS updater tarball
  and Windows portable ZIP, together with the EPL-2.0, SIL OFL 1.1, and
  CDLA-Permissive-2.0 license texts. The final CI artifacts still need
  maintainer review, including NSIS / MSI / AppImage package contents,
  `SHA256SUMS`, and a clean installation of the official Linux candidate.
  A local arm64 Debian package passed installation, first launch and removal.
- GitHub run 37565942045 stopped before any job step because of an account
  billing lock. The candidate commit still needs successful CI, including its
  production dependency and privacy checks, followed by maintainer review.
- The local Linux arm64 build measured 59–61 FPS across ordinary scrolling
  and full-document jumps on the 10 MB fixture. Ten of eleven fresh-profile launches on
  Debian arm64 reached readable text within 1.5 s. The full range was
  1.108–1.700 s. Opening from Recent Files took 0.793–0.832 s. A slow system font scan can now continue while a
  document opens. Windows WebView2 print acceptance remains open.
- On Debian arm64 with Xvfb software rendering, the welcome screen appeared
  in 269–296 ms. Idle memory across the app and its WebKit processes was
  362–369 MiB PSS against the 120 MB target. A minimal HTML control using the
  same runtime measured 216–221 MiB. [Memory readings](../../artifacts/production/2026-11-22/startup/9d81c96-idle.json)
- Clean-machine acceptance of a signed cross-version update and rollback is
  pending. The rollback check includes Markdown file bytes and user settings.
- Chinese input and undo/redo passed on Linux and macOS. Orca on Debian and
  VoiceOver on macOS announced the filename after returning from Find and
  changing documents. Windows input methods and screen readers still need
  acceptance on Windows.
- Clean-machine installation acceptance on Windows and macOS is still open.
- winget is a discoverability entry point, not a warning-free channel. It may
  set Mark of the Web and SmartScreen may warn for an unsigned installer.
- A browser-downloaded unsigned Windows installer can be continued only after
  inspecting the SmartScreen details and selecting the explicit continuation
  action. Scoop or the `curl.exe` portable path avoids that browser marker.
- A browser-downloaded unsigned macOS package may require “Open Anyway”; the
  `curl` + `tar` path is the primary low-friction route.
- Typora themes, MarkText plugins, accounts, real-time collaboration, and raw
  JavaScript widgets are not imported or executed.

## Verification in this checkout

The local checkout was checked with the focused updater, workflow, locale, package,
type, release-manifest, and Rust license gates. Full clean-machine and CI
artifact checks remain publication gates listed in `RELEASE_CHECKLIST.md`.
