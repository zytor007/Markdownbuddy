# MarkdownBuddy 0.1.0 release checklist

Status: review draft. No external release has been created.

## Candidate and workflow

- [x] Version is `0.1.0` in Cargo, package, and Tauri metadata.
- [x] Tag push creates a `release-review` artifact and does not publish.
- [x] Manual publish requires an explicit confirmation and a review run id.
- [x] Publish downloads and revalidates artifacts from the same run and
      commit instead of rebuilding them.
- [x] Third-party workflow actions are pinned to immutable commit SHAs.
- [x] Source maps are disabled and the bundle-size gate sees zero `.map` files.
- [x] Local `cargo deny check` passes with CDLA exceptions limited to the exact
      `webpki-root-certs@1.0.9` and `webpki-roots@1.0.9` packages.

## Integrity and updater

- [x] `node tools/check-updater-signature.mjs` passes the valid, mutated,
      and wrong-key cases and scans the workspace for private key material.
- [x] Tauri updater public key is embedded in `tauri.conf.json`.
- [x] `requireSignedVersion` is enabled and invalid signatures have no install
      path in the UI.
- [ ] CI has produced and reviewed all official updater archives and `.sig`
      files.
- [ ] A real update has completed on a clean machine.
- [ ] Scoop hash is copied from the reviewed CI portable ZIP.
- [ ] winget `InstallerSha256` is copied from the reviewed CI setup EXE.
- [ ] `SHA256SUMS` matches every uploaded release asset.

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
