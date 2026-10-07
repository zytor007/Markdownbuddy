# MarkdownBuddy User Guide

MarkdownBuddy is a desktop Markdown reader and editor. The original Markdown file remains the only source of truth while tables, diagrams, formulas, and long documents gain a readable presentation layer.

> Version: `0.1.0` release candidate. Signed updates and clean-machine installation are still release gates; see [Release limitations](#release-limitations).

[中文版](../zh/index.html) · [Public roadmap](../../ROADMAP.html) · [Privacy](../../PRIVACY.md) · [Support](../../SUPPORT.md)

## Quick Start

### Windows

Scoop is the preferred Windows channel once the official release assets are available:

```powershell
scoop bucket add markdownbuddy https://github.com/markdownbuddy/homebrew-tap
scoop install markdownbuddy
```

The Scoop package is portable and does not require administrator rights. A regular NSIS installer is also available from GitHub Releases; a browser-downloaded unsigned installer may trigger SmartScreen. See [FAQ](#faq) for the reason and the fallback.

### macOS / Linux

The primary channel downloads with `curl` and extracts with `tar`, avoiding a browser quarantine marker:

```bash
curl -fsSL https://raw.githubusercontent.com/markdownbuddy/markdownbuddy/main/packaging/install.sh | sh
```

The script installs into the current user's directory. No Apple Developer account or paid certificate is required. Linux users may also choose the `.deb`, `.rpm`, or AppImage package.

### First document

1. Open a `.md`, `.markdown`, `.mdown`, or `.mkd` file.
2. Reading mode shows the formatted document. Press `Ctrl/Cmd+E` to switch between reading and editing.
3. Press `Ctrl/Cmd+S` to write an intentional edit back to the current file.
4. Press `Ctrl/Cmd+Shift+E` when you need the unhidden source view.

Sorting, filtering, hiding columns, and copying table data are view operations. They do not write back to Markdown.

## Shortcuts

`Mod` means `Ctrl` on Windows / Linux and `⌘` on macOS.

| Action | Windows / Linux | macOS |
|---|---|---|
| Open file | `Ctrl+O` | `⌘O` |
| Save current file | `Ctrl+S` | `⌘S` |
| Command palette | `Ctrl+K` | `⌘K` |
| Find in document | `Ctrl+F` | `⌘F` |
| Reading / editing | `Ctrl+E` | `⌘E` |
| Editing / source | `Ctrl+Shift+E` | `⇧⌘E` |
| Zoom in / out | `Ctrl++` / `Ctrl+-` | `⌘+` / `⌘-` |
| Reset zoom | `Ctrl+0` | `⌘0` |
| Toggle outline | `Ctrl+B` | `⌘B` |
| Open a file in a new tab | `Ctrl+T` | `⌘T` |
| Close current tab | `Ctrl+W` | `⌘W` |
| Activate tabs 1–9 | `Ctrl+1` … `Ctrl+9` | `⌘1` … `⌘9` |

`Ctrl/Cmd+Shift+S`, `Ctrl/Cmd+Shift+F`, and `Ctrl/Cmd+Shift+T` are intentionally unbound in `0.1.0`; save, find, and new-tab commands do not consume those gestures.

## FAQ

### Will MarkdownBuddy rewrite my Markdown?

Reading operations such as table sorting, filtering, column visibility, copying, and chart viewing do not change the file. The editor writes only after an explicit edit and save; it does not reformat the whole document.

### Which Markdown features are supported?

Common GFM syntax, tables, task lists, strikethrough, footnotes, fenced code, math, images, Mermaid, and ECharts fences have reading-layer support. Unknown fences remain code text and are never executed silently.

### Why did a diagram or formula fall back to text?

Diagram engines load on demand. A network failure, syntax error, or renderer failure produces source text or a readable error instead of dropping content. Strict JSON is required for ECharts configuration.

### Why are updates signed?

The in-app updater uses a Minisign public key compiled into the application. It verifies the downloaded bytes before installation and rejects bad signatures or a signed version that does not match the announced version. There is no bypass control.

### Is winget a warning-free install channel?

No. winget makes the app discoverable, but it can add Mark of the Web to the downloaded installer. SmartScreen may still warn for an unsigned package. Prefer Scoop or the `curl.exe` portable path for a lower-friction install.

### What should I do with a browser-downloaded unsigned package?

This is an expected limitation while the project does not buy code-signing certificates. On Windows, inspect the SmartScreen publisher details before choosing to continue. On macOS, use “System Settings → Privacy & Security → Open Anyway”. Download only from the project's GitHub Release and check `SHA256SUMS` first.

### Does the app provide cloud collaboration?

`0.1.0` is a local-file application. It has no accounts, real-time collaboration, comments, or cloud version history. Sync-client folders can be watched; unstable folders fall back to polling and show the channel in the status bar.

## Typora / MarkText migration

### Shortcut mapping

| Workflow | Common Typora / MarkText key | MarkdownBuddy |
|---|---|---|
| Open file | `Ctrl/Cmd+O` | `Ctrl/Cmd+O` |
| Save | `Ctrl/Cmd+S` | `Ctrl/Cmd+S` |
| Find | `Ctrl/Cmd+F` | `Ctrl/Cmd+F` in reading mode |
| Toggle source / edit | `Ctrl/Cmd+/` or toolbar | `Ctrl/Cmd+E` / `Ctrl/Cmd+Shift+E` |
| Command search | `Ctrl/Cmd+Shift+P` in some versions | `Ctrl/Cmd+K` |
| Zoom | `Ctrl/Cmd++` / `Ctrl/Cmd+-` | `Ctrl/Cmd++` / `Ctrl/Cmd+-` |
| New or open tab | App menu | `Ctrl/Cmd+T` |

In editing mode, `Ctrl/Cmd+F` belongs to CodeMirror's editor search. In reading mode it opens the document find bar.

### Feature comparison

| Capability | MarkdownBuddy | Migration note |
|---|---|---|
| Rendered reading view | Supported | Use reading mode and `Mod+E` to edit |
| Markdown source editing | Supported | CodeMirror 6 with an explicit source mode |
| Table sort / filter / column visibility | Supported | View state only; Markdown stays unchanged |
| Mermaid / ECharts | Supported | Fence-based rendering with readable fallback |
| Math | Supported | KaTeX / MathJax fallback chain |
| Themes and font scale | Supported | Change them in Settings |
| Signed in-app updates | Supported | Only signed, version-matching updates install |
| Typora custom themes | Not imported | Recreate the intent with app settings or project styles |
| MarkText plugins / extensions | Not supported | Third-party plugin code is not executed |
| Accounts, real-time collaboration, comments | Not supported | Use Git, a sync service, or a collaboration tool |
| App database and document history | Not supported | Markdown files and Git history remain the data source |
| Raw HTML / JavaScript widgets | Degraded | HTML is shown as source or restricted styling; scripts do not run |

### Migration steps

1. Copy your `.md` files and image directories into the workspace; no database import is needed.
2. Note your Typora theme preferences and choose the closest MarkdownBuddy theme and layout.
3. Review custom HTML, scripts, and plugin blocks. They do not execute; convert them to Mermaid, ECharts, or ordinary code fences when needed.
4. Use source mode to inspect YAML front matter, table alignment, and link paths, then use reading mode to check images, formulas, and diagrams.
5. Before a batch migration, copy the files or create a Git commit so the first save diff is easy to review.

## Release limitations

- Formal Scoop and winget SHA-256 values still have to be copied from CI-generated 0.1.0 artifacts; the all-zero values in the repository are not publishable hashes.
- The updater is wired and has a local signature negative test, but a real cross-version update on a clean machine has not been completed.
- Clean Windows / macOS installation acceptance is still open; browser-downloaded unsigned packages may trigger SmartScreen or Gatekeeper.
- winget is a discoverability entry point, not a warning-free channel.
