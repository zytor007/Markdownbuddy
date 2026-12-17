# MarkdownBuddy public roadmap

Local candidate, December 2026. Multi-version recovery, deferred math and editor loading, windowed outlines and destination checks are in verification. The release decision remains open pending memory, accessibility and platform testing. See [the acceptance record](../release/0.1.0/ROUND3_REMEDIATION.md).

This roadmap describes user-facing direction. Dates are intentionally omitted
until release evidence is available.

[Interactive sample](https://zytor007.github.io/Markdownbuddy/) · [中文指南](site/zh/index.md) · [English guide](site/en/index.md) · [GitHub](https://github.com/zytor007/Markdownbuddy)

## Current 0.1.0 release readiness

The local desktop build supports batch opening, tab-specific save decisions,
disk-change review, draft recovery and keyboard navigation in filtered outlines.
On macOS, Command-Q now asks how to handle unsaved changes.
The Linux app avoids reopening large files in response to reads.
Short ECharts diagrams have room for their axes in light and dark themes.
The [user guide](./site/en/index.md)
describes these workflows. [Local verification](../artifacts/production/2026-12-13/README.md)
tracks browser and native file tests separately from release acceptance.

- Reduce Linux idle memory and the size of the self-contained AppImage. Recheck fast jumps in long documents on hardware.
- Finish the review-gated CI candidate and obtain real Scoop / winget hashes.
- Verify WebView2 editing, printing, accessibility and installation on Windows.
- Repeat installation and signed updates on clean machines with reviewed
  release artifacts. The earlier macOS and Linux runs used QA builds.
- Keep the bilingual guides and security policy current. Document known
  limitations in the release notes before shipping the first installer.

## Dependable daily reading

- Track first-paragraph paint separately from full reading and outline readiness.
  Measure incremental parsing in a real WebView before changing the parser.
- Complete real-device accessibility review at 400% zoom and with keyboard-only
  navigation.
- Validate missing-font and sync-folder fallback behavior on Linux and with a
  real sync client.
- Tighten export and print workflows around the supported Markdown subset.

## Longer-term document work

- Expand table workflows while preserving the rule that view state never
  changes source Markdown.
- Add more diagram and data visualization formats behind explicit, inspectable
  fences.
- Evaluate workspace history and collaboration integrations without making an
  account or cloud service a requirement.

## Principles

- Markdown files and Git history remain the data source.
- Security failures stop the operation and remain visible to the user.
- New features should degrade to readable text instead of silently dropping
  content.
- The project favors free, auditable distribution channels and does not make a
  paid certificate a prerequisite for the core application.
