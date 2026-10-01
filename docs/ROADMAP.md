# MarkdownBuddy public roadmap

This roadmap describes user-facing direction. Dates are intentionally omitted
until release evidence is available.

## Current: 0.1.0 release readiness

- Finish the review-gated CI candidate and obtain real Scoop / winget hashes.
- Complete clean Windows and macOS installation acceptance.
- Complete one signed cross-version updater run on a clean machine.
- Publish the bilingual user guide, release notes, and security policy with
  the known limitations kept visible.

## Next: dependable daily reading

- Improve first-screen performance on large documents and measure incremental
  parsing in a real WebView.
- Complete real-device accessibility review at 400% zoom and with keyboard-only
  navigation.
- Validate missing-font and sync-folder fallback behavior on Linux and with a
  real sync client.
- Tighten export and print workflows around the supported Markdown subset.

## Later: richer document work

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
