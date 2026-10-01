# Contributing to MarkdownBuddy

Thanks for taking the time to improve MarkdownBuddy. Small, focused pull
requests are easier to review. Describe the user-visible behavior, the files
that are the source of truth, and the checks you ran.

## Development setup

Requirements are pinned in `rust-toolchain.toml`, `package.json`, and the
workspace lockfiles. From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test
cargo test --workspace
```

For release-facing changes also run `pnpm test:tools`,
`pnpm test:packaging`, `node tools/check-updater-signature.mjs`, and the
relevant documentation build command.

## Architecture red lines

These are product and data-integrity contracts, not style preferences:

1. **Block decorations use the existing `StateField` / `StateEffect` path.**
   Do not add a second editor decoration store or mutate the document to make
   a preview effect.
2. **The original Markdown is the only source of truth.** Reading operations,
   table views, diagrams, and export previews must not silently rewrite it.
   A save changes bytes only for an explicit user edit.
3. **Do not bundle GPL, AGPL, or SSPL software.** New dependencies need a
   license review and must pass `pnpm licenses:js` and `cargo deny check`.
4. **`ipc/` only translates.** Keep file and business decisions in the Rust
   or application modules that own them; IPC adapters should map types and
   errors without adding a second policy layer.
5. **Do not make paid code-signing certificates a product prerequisite.** The
   supported zero-cost distribution strategy is Scoop / `curl` plus explicit
   ad-hoc macOS signing and Minisign-signed updater artifacts. Changes that
   assume a certificate must explain the new cost and channel boundary.

## Pull requests

- Keep one behavioral change per pull request when possible.
- Add or update a focused test for every new decision branch and a negative
  case for every security or packaging check.
- Keep generated HTML next to its Markdown source when a `docs/*.md` page
  changes.
- Do not commit signing keys, release tokens, local build output, or generated
  secrets. The updater private key belongs in CI secret storage only.
- Use Conventional Commit subjects, for example `fix(editor): preserve table source`.

## Review checklist

- [ ] The source-of-truth and IPC boundaries remain intact.
- [ ] Tests cover both the success and refusal paths.
- [ ] Documentation states limitations instead of implying unverified support.
- [ ] License and packaging checks pass for dependency or release changes.
