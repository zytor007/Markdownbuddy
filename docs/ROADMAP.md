# MarkdownBuddy public roadmap

**0.1.0 remains on hold.** The [December 19 review](../release/0.1.0/ROUND7_REMEDIATION.md#english-summary)
records the latest results and remaining risks. Follow the
[release checklist](../release/0.1.0/RELEASE_CHECKLIST.md) for the requirements
that must pass before the first public installer.

[Interactive sample](https://zytor007.github.io/Markdownbuddy/) · [中文指南](site/zh/index.md) · [English guide](site/en/index.md) · [GitHub](https://github.com/zytor007/Markdownbuddy)

## Current 0.1.0 release readiness

The desktop build opens multiple files, compares external edits and recovers
drafts by window. You can switch languages while editing, print with page
numbers on macOS and import a verified Typst archive for offline use. See the
[user guide](site/en/index.md) or the [changelog](../CHANGELOG.md).

- Reduce whole-process-tree memory use on Linux. Five minutes after closing
  the test documents, the app still used 651.29 MiB against a 114.44 MiB budget.
- Keep scrolling and jumps at 55 fps or better in every run. Six of 36 runs
  fell short. Keep both time to first frame and time to complete search results
  within the 15% regression limit.
- Reproduce intermittent WebKit errors during draft recovery and low-storage
  warnings in both languages. Check keyboard focus and screen-reader output.
- Preserve formula text when copying from a PDF, including the source caret.
  Recheck print layout and embedded fonts on each platform.
- Reduce the self-contained AppImage size and verify FUSE on a Linux desktop.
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
