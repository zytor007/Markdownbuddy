# MarkdownBuddy 0.1.0 release checklist

Status: review draft. No external release has been created.

## Candidate and workflow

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
      `webpki-root-certs@1.0.9` and `webpki-roots@1.0.9` packages.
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
- [ ] A real update has completed on a clean machine.
- [ ] A real rollback has restored the previous verified version on a clean
      machine without changing Markdown bytes or user settings.
- [ ] Scoop hash is copied from the reviewed CI portable ZIP.
- [ ] winget `InstallerSha256` is copied from the reviewed CI setup EXE.
- [ ] `SHA256SUMS` matches every uploaded release asset.
- [ ] Candidate CI log records a clean production dependency audit and privacy
      baseline for the exact reviewed commit.

## Desktop export acceptance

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
- [ ] A real Typst engine version and successful fetch log are available; the
      current attempt is blocked by GitHub `timeout: connect`.
- [ ] A real PDF byte artifact exists from the Tauri WebView.
- [x] PDF entered the real WebView job and showed the `准备内容 1%` progress
      state; clicking `取消导出` produced the visible `导出已取消` state.
- [ ] PDF compilation completion, timeout, overwrite, atomic replacement,
      failure rollback, and post-completion open / reveal are verified in the
      real WebView; IPC and pure-function tests do not satisfy this item.
- [x] The final HTML / Typst files, screenshots, logs, environment, and hashes
      are indexed in
      `artifacts/production/2026-10-06/export/evidence-index.md`.

## Installation acceptance

- [ ] Clean Windows machine: Scoop install, first launch, and opening a file.
- [ ] Clean Windows machine: direct unsigned installer warning and documented
      continuation path.
- [ ] Clean macOS 15+ machine: `install.sh`, first launch, and opening a file.
- [ ] Clean macOS browser download: expected Gatekeeper behavior is documented.
- [ ] Clean Linux machine: install script or package and first launch.
- [ ] CI readback confirms `NOTICE` and all three third-party license texts in
      the macOS updater tarball and Windows portable ZIP.
- [ ] Maintainer unpacks the actual NSIS / MSI / AppImage candidate artifacts and
      confirms `NOTICE` and the required license texts are present.

## Publication decision

- [ ] Maintainer review signs off the candidate artifact.
- [ ] Release notes include every unresolved item above.
- [ ] Announcement does not call winget warning-free and includes the unsigned
      Windows direct-download continuation instructions.
- [ ] Only after all required review decisions: dispatch `publish_confirmed`.
