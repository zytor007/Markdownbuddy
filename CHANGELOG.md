# Changelog

All notable changes to MarkdownBuddy are recorded here. The project follows
semantic versioning once stable releases begin.

## Unreleased · 0.1.0

The first public release is on hold. [Release checklist](release/0.1.0/RELEASE_CHECKLIST.md) · [中文验收记录](release/0.1.0/ROUND8_REMEDIATION.md) · [English summary](release/0.1.0/ROUND8_REMEDIATION.md#english-summary)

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
