# MarkdownBuddy 0.1.0 release checklist

Local acceptance was updated on 2026-12-13. The signed CI candidate and external release are pending.

See the [local verification report](../../artifacts/production/2026-12-13/README.md)
for the latest workflow checks, browser measurements and performance caveats.

## Candidate and workflow

- [ ] Obtain the CI run and release-review artifacts for the tested source. The local source `f0a38c9` returned zero matching [GitHub Actions runs](../../artifacts/production/2026-12-13/verified/github-ci.json) on December 13. No workflow was dispatched.

- [x] Version is `0.1.0` in Cargo, package, and Tauri metadata.
- [x] Tag push creates a `release-review` artifact and does not publish.
- [x] Manual publish requires an explicit confirmation and a review run id.
- [x] Candidate platform builds require a completed successful `ci.yml` run
      for the exact candidate commit SHA.
- [x] Publish downloads and revalidates artifacts from the same run and
      commit instead of rebuilding them.
- [x] Third-party workflow actions are pinned to immutable commit SHAs.
- [x] Source maps are disabled and the bundle-size gate sees zero `.map` files.
- [x] Local `cargo deny check` passes with CDLA exceptions limited to the exact
      `webpki-root-certs@1.0.12` package.
- [x] Production dependency audit is wired to CI and currently reports no
      known high or critical vulnerabilities against the npm registry.
- [x] `PRIVACY.md` and `SUPPORT.md` document local data handling, network
      requests, updater evidence, and redaction rules; `pnpm check:privacy`
      verifies the claims against the current application configuration.

## Integrity and updater

- [x] `node tools/check-updater-signature.mjs` passes the valid, mutated,
      and wrong-key cases and scans the workspace for private key material.
- [x] The updater trust-chain check runs from `test:tools:js` in ordinary CI,
      not only during release review.
- [x] Tauri updater public key is embedded in `tauri.conf.json`.
- [x] `requireSignedVersion` is enabled and invalid signatures have no install
      path in the UI.
- [x] Candidate and publish jobs verify the exact uploaded file set, `SHA256SUMS`,
      `latest.json`, every updater signature with the embedded public key, and
      channel manifest hashes.
- [x] Evidence gate rejects unregistered updater signatures, release files,
      release-meta files, and nested artifact directories.
- [x] `ROLLBACK_RUNBOOK.md` defines fixed-version reinstall, immutable release
      assets, and the default data-preserving uninstall path.
- [ ] CI has produced and reviewed all official updater archives and `.sig`
      files.
- [x] On a physical Mac, a dedicated QA app rejected signatures with a missing or mismatched version, updated from 0.1.0 to 0.1.1, restarted into the original document, and then reported that it was current. [UI, signed archives and measurements](../../artifacts/production/2026-11-22/installation-lifecycle/README.md)
- [x] A fixed-version reinstall of QA 0.1.0 restored its original binary hash and retained Markdown and session bytes. [Rollback and subsequent update offer](../../artifacts/production/2026-11-22/installation-lifecycle/updater/rollback-offer.png)
- [x] The Ubuntu x86_64 QA AppImage rejected an archive signed for 0.1.0, accepted that archive signed for 0.1.1, restarted into the original document and rolled back to the original AppImage hash. [Screenshots and session readback](../../artifacts/production/2026-11-22/platform-packages/updater/result.json)
- [ ] A production-signed candidate update has completed on clean machines.
- [ ] A real rollback has restored the previous verified version on a clean
      machine without changing Markdown bytes or user settings.
- [ ] Scoop hash is copied from the reviewed CI portable ZIP.
- [ ] winget `InstallerSha256` is copied from the reviewed CI setup EXE.
- [ ] `SHA256SUMS` matches every uploaded release asset.
- [ ] Candidate CI log records a clean production dependency audit and privacy
      baseline for the exact reviewed commit.

## Desktop export acceptance

- [x] Opened a bilingual journal in the macOS QA app and read back HTML, Typst and a PDF produced with a locally cached Typst engine. The HTML image matches the source bytes, the Typst file refers to the image, and the PDF includes the expected image label, formula, rows and final paragraph. The incomplete chart configuration exported as code. [Recheck](../../artifacts/production/2026-12-13/native/verify.py) · [PDF](../../artifacts/production/2026-12-13/native/fixture/journal.pdf)

- [x] Real macOS arm64 Tauri WebView opened the production sample containing
      Chinese, English, formulas, code, tables, Mermaid, ECharts, a relative
      image, footnote, inline annotation, malformed Markdown, and long text.
- [x] HTML was saved through the native Save panel; completion showed
      `1,471,274` bytes and the final single file inlined the relative SVG.
- [x] HTML completion reported Mermaid and ECharts as explicit degradations and
      preserved their source; no `data-export-missing` or `body: not-found`
      remained in the final artifact.
- [x] Typst source was saved through the native Save panel, an existing file was
      replaced through the native confirmation, and completion showed `3,833`
      bytes with a real image path in the source.
- [x] A real Typst 0.15.1 compiler produced a two-page tagged PDF through
      the macOS Tauri WebView. [Saved PDF](../../artifacts/production/2026-10-06/export/sample.pdf)
- [x] A clean Debian arm64 install launched, downloaded and verified Typst 0.15.1,
      and exported five pages. [Installed application evidence](../../artifacts/production/2026-11-22/install/first-export.png)
- [x] macOS WebView compilation, native overwrite confirmation, opening the
      completed PDF and revealing it in Finder were verified.
      [October acceptance](../../artifacts/production/2026-10-16/export/evidence-index.md)
- [x] Cancelling a PDF job produced the visible cancelled state in the app.
- [x] Cancelling a stalled initial download closed the connection in 0.226 s.
- [x] The native timeout after 120 s and failed output replacement both retained
      the previous file hash. [Fault logs](../../artifacts/production/2026-11-22/export/linux/faults.log)
- [x] Four Linux GTK print layouts preserved all 85 sections. System cancellation
      and download fallback were exercised. [PDF matrix](../../artifacts/production/2026-11-22/README.md)
- [ ] Validate system PDF print and layout on Windows WebView2.
- [x] The final HTML / Typst files, screenshots, logs, environment, and hashes
      are indexed in
      `artifacts/production/2026-10-06/export/evidence-index.md`.

## Editor acceptance

- [x] Verified manual saving, Simplified Pinyin, undo/redo, conflict review, GBK conversion to a separate UTF-8 file, and rescue of a draft after moving its source on macOS. [Hashes](../../artifacts/production/2026-12-13/native/verified.json)
- [x] Verified Command-Q cancellation, keeping a draft, restoring the last character and saving on quit in the macOS QA bundle. [Native regression](../../artifacts/production/2026-12-13/native/quit-final.txt)
- [ ] Complete 400% magnification and assistive technology checks on the release builds. Narrow Chromium windows and a 150% document font are partial layout checks.

- [x] Installed Debian arm64 application restored an unsaved draft after force-quit, preserved disk bytes before Save, showed a conflict after an external edit, and persisted a discard across restart. [Readback](../../artifacts/production/2026-11-22/editor/draft-recovery.log)
- [x] Linux IBus Pinyin committed Chinese text, then round-tripped it through reading, source, undo, redo and explicit save. [Event log](../../artifacts/production/2026-11-22/editor/pinyin.json)
- [x] macOS Simplified Pinyin committed Chinese text. Read, Source, Undo, Redo and Save passed on the local arm64 QA build. [Native AX and byte readback](../../artifacts/production/2026-11-22/editor/macos-pinyin.json)
- [x] Clicking a cell in a distant second table selected its own source cell on first editor activation, and changes survived mode switches and undo/redo. [Installed Debian test](../../artifacts/production/2026-11-22/startup/distant-table.json)
- [x] Debian Orca announced the active editor filename on first edit, on return from Find, and after changing tabs. macOS AX returned the focused editor with the current filename after document changes. [Speech, recording and AX readback](../../artifacts/production/2026-11-22/accessibility/README.md)
- [x] macOS VoiceOver announced the active filename on return from Find and after opening the second document. [Caption screenshots and recorded speech](../../artifacts/production/2026-11-22/accessibility/README.md)
- [ ] Exercise Windows input methods and Windows screen-reader workflows.
- [x] The installed Debian application copied all 35 lines of a folded code block and all three table formats into the native clipboard. Sorting the visible table preserved source order in each copied format. [Clipboard readback](../../artifacts/production/2026-11-22/document-loading/clipboard.json)

- [x] On the installed Debian build, code and display math returned after source/edit switches and reflected a same-length disk replacement. Undo, redo and explicit save passed with the expected bytes. [Native editor regression](../../artifacts/production/2026-11-22/browser-and-editor/README.md)

## Syntax highlighting

- [x] On installed Debian arm64, terminating all four in-flight Workers triggered main-thread highlighting. Retrying in the status bar restored real Worker replies, with no Worker errors or change to the file hash. [Failure controls, screenshot and successful retry](../../artifacts/production/2026-11-22/highlight/README.md)

## Desktop performance

- [x] The local production frontend at `f0a38c9` passed the unchanged 15% Node gate at 1.11× baseline. [Serial checks](../../artifacts/production/2026-12-13/verified/results.tsv) and [earlier variance](../../artifacts/production/2026-12-13/performance/README.md) document the limits of this measurement.
- [x] Headless Chromium measured median first-paragraph times of 79.7 ms and 314.9 ms for 1 MB and 10 MB. Full reading and outline readiness took 264.8 ms and 882.8 ms. [Samples](../../artifacts/production/2026-12-13/first-screen/run-aijZOk/results.json) · [Scroll callbacks](../../artifacts/production/2026-12-13/first-screen/scroll.json)
- [x] On Debian arm64 a read no longer causes repeated full-file refreshes. The same application still reads back an external write. [Native evidence](../../artifacts/production/2026-12-13/linux/README.md)

- [x] The installed Debian arm64 build displayed a test document during a four-second system font scan. The welcome screen appeared within 500 ms on five fresh-profile launches. [Measurements and package hashes](../../artifacts/production/2026-11-22/startup/README.md)
- [ ] Verify the 1.5 s large-document target on the official candidate. Nineteen of twenty fresh Linux launches met it at `87c76d2`. The median was 1.202 s and the slowest took 2.153 s. [Crossover, individual samples and first paint](../../artifacts/production/2026-11-22/first-screen/README.md)
- [x] On a physical Apple M4, five fresh processes with the release frontend and a separate QA bundle identifier used 103.5–109.2 MB at the welcome screen after ten seconds. [Per-process physical footprint](../../artifacts/production/2026-11-22/first-screen/macos-idle.json)
- [x] Local Chromium traces record a trusted click and first-paragraph presentation for the 1 MB and 10 MB corpora. Five-trial medians on Mac were 223 / 763 ms. The isolated Ubuntu run recorded 281 / 827 ms. Under concurrent load its 1 MB run failed the budget at 334 ms. [Traces and individual samples](../../artifacts/production/2026-11-22/browser-and-editor/README.md)
- [ ] Obtain the same-commit `desktop-first-screen` CI artifact and review the 300 ms and 1.5 s results. The isolated local Ubuntu run met 300 ms in three of five clicks.
- [x] Five launches of the local macOS arm64 trial build used 104.0–110.5 MB total physical footprint after ten seconds. [Raw readings](../../artifacts/production/2026-12-13/native/idle/footprint.json)
- [ ] Meet the 120 MB idle target on Linux. The December 13 Debian arm64 app used 275.9–279.1 MiB total PSS. A blank WebKitGTK window on the same software renderer used 213.9–215.2 MiB. [Application](../../artifacts/production/2026-12-13/linux/final/idle.json) · [Blank control](../../artifacts/production/2026-12-13/linux/blank-idle.json)
- [ ] Confirm large-file readiness and rapid jumps on release hardware. In the WebKitGTK test, regular scrolling reached 59.94–60.42 callbacks per second. Two of three rapid full-document traversals missed 55. Median time to a paragraph in the DOM was 791.9 ms, and the full outline took 2,296.8 ms including launch. [Native results](../../artifacts/production/2026-12-13/linux/README.md)

- [ ] Resolve the 15 MB Linux AppImage target. December 13 [readback of the two November builds](../../artifacts/production/2026-12-13/linux/appimage-readback.json) confirmed the original hashes. The self-contained WebKitGTK build was 90.0 MB. An alternative at 12.2 MB passed desktop launch on a system with WebKitGTK 4.1 installed. [Measurements and compatibility test](../../artifacts/production/2026-11-22/platform-packages/size/comparison.json)

## Installation acceptance

- [x] Local arm64 trial ZIP was unpacked, its ad-hoc signature verified and all four fonts, NOTICE and three license files matched to source. [Readback](../../artifacts/production/2026-12-13/native/trial-check.txt)

- [ ] Clean Windows machine: Scoop install, first launch, and opening a file.
- [ ] Clean Windows machine: direct unsigned installer warning and documented
      continuation path.
- [x] On macOS 26.5.1, two local arm64 builds with the production identifier passed script install, launch, failed replacement, retry, rollback, and custom-directory uninstall. [Hashes and screenshots](../../artifacts/production/2026-11-22/installation-lifecycle/macos.json)
- [ ] Clean macOS 15+ machine: `install.sh`, first launch, and opening a file from the official candidate.
- [ ] Clean macOS browser download: expected Gatekeeper behavior is documented.
- [x] Local arm64 deb installed on clean Debian, opened the document and completed
      first use with the optimized build. Removal preserved both test documents and their sessions. [Package evidence](../../artifacts/production/2026-11-22/install/61f8e39-uninstall.txt)
- [x] An Ubuntu x86_64 runtime with FUSE and no system WebKitGTK opened a Markdown file through the installed AppImage desktop entry. Default removal preserved the document and session. [Installation evidence](../../artifacts/production/2026-11-22/platform-packages/install/result.json)
- [x] The macOS Intel-only archive passed ad-hoc verification, installation, document readback and uninstall under Rosetta on Apple M4. [Intel readback](../../artifacts/production/2026-11-22/platform-packages/mac-intel.json)
- [x] Real GNU cross-built Windows portable and NSIS archives contained the PDF fonts, licenses, executable and matching WebView2 loader. [Extracted resources](../../artifacts/production/2026-11-22/platform-packages/windows.json)
- [ ] Clean install of the official Linux x86_64 candidate and its signed updater.
- [x] Local macOS arm64 archive passed unpacked ad-hoc verification and byte-for-byte license checks. [Optimized archive readback](../../artifacts/production/2026-11-22/install/61f8e39-packages.json)
- [ ] CI readback confirms `NOTICE` and all three third-party license texts in
      the macOS updater tarball and Windows portable ZIP.
- [ ] Maintainer unpacks the actual NSIS / MSI / AppImage candidate artifacts and
      confirms `NOTICE` and the required license texts are present.

## Publication decision

- [ ] Maintainer review signs off the candidate artifact.
- [x] [Release notes](RELEASE_NOTES.md) describe the outstanding candidate, platform, update and rollback checks.
- [x] The [bilingual announcement](ANNOUNCEMENT.md) describes winget and the
      SmartScreen continuation path for unsigned direct downloads.
- [ ] Only after all required review decisions: dispatch `publish_confirmed`.
