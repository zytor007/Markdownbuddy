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
  billing lock. Publication awaits a successful build for the candidate commit.
- The 10 MB WebKitGTK benchmark reached 56–62 FPS in three ordinary scrolling runs.
  Repeated jumps across the full document ran at 40–46 FPS against a 55 FPS
  target. One launch took 6.70 s to display the first readable content. Windows
  WebView2 print acceptance is pending.
- The updater has local signature tests, but no clean-machine cross-version
  update has been completed yet.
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
