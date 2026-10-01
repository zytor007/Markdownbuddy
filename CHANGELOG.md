# Changelog

All notable changes to MarkdownBuddy are recorded here. The project follows
semantic versioning once stable releases begin.

## [0.1.0] - Release candidate

This is the first release candidate. It is prepared for review and is not
published yet.

### Added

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

- Scoop and winget manifest hashes still need to be filled from the official
  CI artifacts; repository zero values are placeholders.
- A clean-machine install acceptance run and a real cross-version updater run
  have not been completed.
- winget is a discoverability channel and may show SmartScreen warnings.
- Browser-downloaded unsigned Windows installers may require an explicit
  SmartScreen continuation; browser-downloaded macOS packages may require
  “Open Anyway”.

## Unreleased

Changes after the release candidate will be added here before publication.
