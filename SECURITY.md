# Security Policy

## Supported versions

Only the latest release and the current default branch receive security
fixes. The `0.1.0` release candidate is not yet a supported stable release.

## Reporting a vulnerability

Please use GitHub's private security advisory form:

<https://github.com/markdownbuddy/markdownbuddy/security/advisories/new>

Include the affected version or commit, platform, reproduction steps, impact,
and a minimal proof of concept. Do not attach passwords, signing keys, user
documents, or other private data. If the private advisory form is unavailable,
contact a project maintainer privately and ask for an encrypted channel before
sending sensitive details.

We will acknowledge a report when it is received, reproduce it, define the
affected versions, and coordinate a fix or mitigation. Please allow time for a
fix before public disclosure.

## Release and updater trust

- The updater public key is compiled into the application configuration.
- Release payloads must carry a Tauri Minisign signature; the application
  verifies the payload before installation and rejects invalid or mismatched
  versions.
- The updater private key is CI secret material and must never be committed.
- `SHA256SUMS` is an additional integrity check for release downloads; it is
  not a replacement for code signing.

## Scope

This policy covers the MarkdownBuddy application, release workflow, packaging
scripts, and official release assets. Vulnerabilities in third-party services
should be reported to their maintainers as well; include the dependency and
version in a MarkdownBuddy report when it affects this project.
