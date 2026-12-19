# MarkdownBuddy 0.1.0

MarkdownBuddy is a desktop Markdown reader and editor for people who want
source files to stay simple while tables, diagrams, formulas, and long
documents remain pleasant to read.

## Local candidate under review

Version 0.1.0 remains in testing. Recovery now lists independent window drafts and highlights the first difference. Save As opens a separate file and keeps the original tab. Multiple selections can be formatted and undone together. The welcome table supports filtering and hidden columns. Long outlines render a limited set of buttons, and ordinary reading defers math engines and the editor. Generated file exports check for changes to their destination. Long code in PDF can include visual line breaks when copied.

**Release remains on hold.** The [latest review](ROUND7_REMEDIATION.md#english-summary)
records the Linux memory, scrolling and search results. WebKit recovery and
storage warnings, Windows hardware, assistive technology, CI and signed
update recovery still need verification. See the [release checklist](RELEASE_CHECKLIST.md).

### What changed in the latest review

- English and Simplified Chinese now cover editor search controls and macOS
  menus. Switching the interface language keeps your current document open.
- Large draft updates use smaller checked chunks. If the app reports a storage
  error, save a separate copy before closing the document.
- The macOS print test now produces three numbered pages in each language.
  Copying a typeset formula may drop the source caret. Use the Markdown source
  for an exact copy of the expression.

## Included

- Reading, editing, and explicit source modes for Markdown files.
- GFM tables with view-only sorting, filtering, hidden columns, and copy.
- Mermaid and ECharts fences, math, images, task lists, footnotes, and code
  highlighting with readable fallbacks.
- A keyboard-navigable outline with a heading filter for longer documents,
  document find, themes, layouts, text size and English / Simplified Chinese UI.
- New files, multi-file drop, tabs with directory labels for duplicate names,
  and a comparison view for external edits.
- Single-file HTML, Typst source and PDF export. **System print** opens the
  print dialog. **Body only** and **Cover, contents and body** use Typst.
  You can [import an official archive offline](../../docs/site/en/index.md#export-a-pdf-offline).
  Diagrams can be saved as SVG or 2× PNG.
- Save edited tabs on exit or keep local drafts. After a partial save, retry
  just the remaining documents. Reopening a file offers its draft for review.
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
- The local Debian build opened a 10 MB document within 1.5 seconds on
  19 of 20 fresh launches. The slowest took 2.153 seconds. Five Mac launches
  used 103.5–109.2 MB at the welcome screen. Debian software rendering used
  259.2–263.5 MiB. [Native measurements](../../artifacts/production/2026-11-22/first-screen/README.md)
- The installed Linux editor now restores code and math previews after mode
  switches and refreshes them after accepting same-length disk edits. Browser
  measurements cover both document sizes. The 1 MB Ubuntu test exceeded
  its 300 ms budget under concurrent load. [Measurements and editor readback](../../artifacts/production/2026-11-22/browser-and-editor/README.md)
- A physical Mac running the dedicated QA app updated from 0.1.0 to 0.1.1,
  restarted, and rolled back to 0.1.0 with Markdown and session bytes preserved.
  The production-signed candidate still needs clean-machine acceptance.
  [Signed update and rollback](../../artifacts/production/2026-11-22/installation-lifecycle/README.md)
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
