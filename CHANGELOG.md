# Changelog

All notable changes to MarkdownBuddy are recorded here. The project follows
semantic versioning once stable releases begin.

## Unreleased · 0.1.0

### December 23, 2026 · Round 11 recovery and search

- Small edits to large files still enter the recovery journal immediately. The first full snapshot now uses the existing 500 ms compaction window. A quick undo can cancel that snapshot. Bulk edits retain the shorter window.
- Mixed Han and ASCII searches use the fast path when case folding preserves offsets.
- Both Linux builds completed 216 reopenings. The new build committed 432 journal entries and avoided 237 full snapshots in this workload. After 300 seconds the full process tree still used 513.29 MiB against a 114.44 MiB budget.
- Evince omitted source carets on copy. The self-contained AppImage still exceeds 15 MB. Release remains on hold. See the [round 11 report](release/0.1.0/ROUND11_REMEDIATION.md) and [plan](release/0.1.0/ROUND11_PLAN.md).

### December 23, 2026 · Round 10 native evidence

- Native Ubuntu WebKitGTK sampling now records process types, detailed `smaps_rollup` fields, mapping groups, anonymous pages, private dirty pages, DOM, editor count, draft writes and screenshot errors. The full 24-reopen release sample shows the largest growth in anonymous pages in `WebKitWebProcess`, with `WebKitNetworkProcess` also growing after repeated reopenings. The 114.44 MiB budget remains unmet.
- WebKitWebDriver measured scroll callbacks and 11 search queries on two builds on the same x86_64 host. The 50,000-hit query reached its last result. Repeated crossover runs and per-query visibility checks remain open.
- Typst 0.15.1 PDFs retain TeX in tagged Formula `/Alt` fields and render identically in PyMuPDF. Poppler text extraction still omits source carets. Evince and Apple PDFKit clipboard behavior remains unverified.
- The current system-WebKit deb is 13.54 MiB and the self-contained AppImage is 89.85 MiB. The two formats have different runtime dependencies, so the AppImage still misses the 15 MB target.
- The complete local regression suite passed after rerunning WebKit recovery with isolated Ubuntu libraries. Real platform acceptance, candidate signing, remote CI, Linux memory closure and formal publication remain blocked. See [round 10](release/0.1.0/ROUND10_REMEDIATION.md) and the [execution plan](release/0.1.0/ROUND10_PLAN.md).

The first public release is on hold. [Release checklist](release/0.1.0/RELEASE_CHECKLIST.md) · [中文验收记录](release/0.1.0/ROUND8_REMEDIATION.md) · [English summary](release/0.1.0/ROUND8_REMEDIATION.md#english-summary)

### December 23, 2026 · Round 9 recovery and Linux evidence

- WebKit Linux fixtures now honor the explicit Linux platform even when the compatibility user agent contains Macintosh text. Ubuntu's official WebKit runtime dependencies were validated through an isolated package environment.
- Draft recovery reports IndexedDB quota failures, keeps the recoverable text available, and requires an explicit save before writing the file. Mixed-script search avoids a repeated code-point allocation path, and large document snapshots transfer their text buffer without an extra clean-copy allocation.
- Typst PDF export can attach the original TeX formula as tagged `/Alt` text. PDF readers may still omit the source caret when copying visible mathematical glyphs.
- Browser and local native evidence passed the new recovery cases. Linux process-tree memory, self-contained AppImage size, real-device accessibility, remote CI and signing remain release blockers. See [round 9](release/0.1.0/ROUND9_REMEDIATION.md).

### December 23, 2026 · In-app update checks

- The desktop app now checks GitHub automatically 30 seconds after startup,
  at most once every 24 hours. Users can disable automatic checks, run a
  manual check, and keep editing while background failures are reported in
  settings.
- Downloads require an explicit user action. The application verifies the
  signed payload before asking for installation confirmation, and it never
  silently installs or restarts. Windows closes for installation and must be
  reopened by the user.
- The update flow and bilingual notices are covered by browser and local QA
  scenarios. Real-platform installation, rollback and accessibility evidence
  remain open, so 0.1.0 stays on hold.

### December 19, 2026 · Language, reading and export

- Switching between English and Simplified Chinese updates editor commands,
  search labels and macOS menus. The welcome sample keeps a separate editing
  history for each language.
- Reading mode uses a faster literal search path for short paragraphs. New
  checks cover large result sets, the last match and jumps between sections.
- System printing on macOS now includes page numbers. Long Gantt labels wrap,
  and mixed Chinese and Latin text copies in the expected order from the
  tested Typst PDFs. A copied superscript can still lose its source caret.

### December 18, 2026 · Saving and recovery

- Large recovery entries are split into checked chunks. Each window keeps its
  own draft. Save a separate copy if storage runs low.
- Save and export check the destination before replacing files. When a volume
  lacks the required write guarantees, choose another location.
- Typeset PDFs can use a verified [offline Typst archive](docs/site/en/index.md#export-a-pdf-offline).
  See the [round 6 results](release/0.1.0/ROUND6_REMEDIATION.md).

### First desktop build

- Desktop Markdown reading, editing, and explicit source mode on Windows,
  macOS, and Linux through Tauri 2.
- GFM tables with reading-layer sorting, filtering, column visibility, and
  TSV/CSV/Markdown copy without changing source bytes.
- Mermaid, ECharts, math, images, task lists, footnotes, code highlighting,
  outline navigation, find, multiple file tabs, and font/environment status.
- English and Simplified Chinese application strings and settings.
- Signed in-app updater configuration using Tauri Updater and Minisign.
- Review-gated release workflow, package manifests, packaging tests, bilingual
  documentation pages, governance files, and a public roadmap.

### Known limitations before publication

- Linux memory, scrolling and search still miss their targets. WebKit showed
  intermittent errors during storage quota and draft recovery tests.
- Physical Windows testing, screen readers, system magnification and CI
  acceptance remain open.
- Scoop and winget manifest hashes still need to be filled from the official
  CI artifacts; repository zero values are placeholders.
- A clean-machine install acceptance run and a real cross-version updater run
  have not been completed.
- winget is a discoverability channel and may show SmartScreen warnings.
- Browser-downloaded unsigned Windows installers may require an explicit
  SmartScreen continuation; browser-downloaded macOS packages may require
  “Open Anyway”.
