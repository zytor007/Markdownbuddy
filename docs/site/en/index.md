# MarkdownBuddy User Guide

Open a local Markdown file to read long documents, explore tables and diagrams, edit the source or export a formatted copy. Your files stay in the folders you choose.

Version `0.1.0` is undergoing release testing. The December 23 main branch implements the 30-second delayed automatic check, manual checks and signed installation confirmation. You can run the desktop app from source.

[Try the sample](https://zytor007.github.io/Markdownbuddy/?lang=en) · [中文版](../zh/index.md) · [Public roadmap](../../ROADMAP.md) · [Privacy](../../../PRIVACY.md) · [Support](../../../SUPPORT.md)

## Run the development build

Install Node.js 22, pnpm 10.28.2, Rust 1.92.0 and the desktop development dependencies for your operating system. [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)

Run these commands at the root of the repository.

```sh
pnpm install --frozen-lockfile
pnpm tokens
pnpm --filter @markdownbuddy/desktop tauri dev
```

## Start with one document

Open [Morning bird notes](https://zytor007.github.io/Markdownbuddy/?lang=en#section) and click **Sightings** twice to put the highest count first. Switch to **Source** to check the original table. To edit the note in the desktop app, download the Markdown and image into the same folder and open the Markdown file.

1. **Open or create a file.** Choose **Open a file** in the document workspace, or drop a `.md`, `.markdown`, `.mdown` or `.mkd` file into the window. **New Markdown file…** lets you choose a name and location, then opens the blank file for editing. **View sample** opens an editable copy of *Morning bird notes*.
2. **Read and find.** In **Read**, select a heading in the outline to jump to it, or use Find to locate text. Click a table heading to sort. The table menu lets you filter, hide columns and copy the complete original table.
3. **Edit and save.** **Edit** shows inline previews. **Source** exposes the full Markdown syntax. Choose a mode on the toolbar, or press `Mod+E` to cycle through Read → Edit → Source → Read. Hold Shift to cycle in reverse. Press `Mod+S` to save. Closing a tab with unsaved edits gives you **Save and close**, **Discard changes** and **Keep editing**.
4. **Pick up where you left off.** Recently opened files show their paths and dates in the workspace. Remove an entry to clear it from this list. The file stays in its folder.

The sample lives in the application cache. Reopening it preserves your saved edits. Clearing the cache may remove the sample, so use **New Markdown file…** to keep long-term work in a folder of your choice.

### Switch the interface language

Open **Reading settings → Language** and choose **English** or **简体中文**. In a narrow window, open **More actions** first. To switch back from Chinese, choose **阅读设置 → 语言 → English**.

The current tab, text, selection and undo history stay in place. Menus, dates, numbers and export prompts follow the selected language. The welcome sample keeps one draft per language. If you see a different sample, switch back to the original language to resume editing.

### Try the sample

Open **Filter and columns** to narrow the table and chart or hide columns. Select a cell to edit its Markdown. View settings leave the source intact. Use `Mod+S` to save the sample as a new Markdown file. The draft stays in this window when you open other documents. If the file was written but could not be opened, retry opening it or choose a different name with Save As. Closing the window prompts you about unsaved samples. Separate recovery copies for English and Chinese stay on this device. After an interruption, return to the home page in the same language to restore, save or discard a draft. Starting a new trial hides the prompt and retains independent copies.

If a file has several recovery copies, check the time, window identifier and first difference. Copies older than 30 days are marked for review. Restoring to a new document keeps the source version. Discard removes only the selected revision. Save the restored text to keep it on disk, especially if local storage is full.

### Resume your work

Each file has its own reading position. Open tabs also keep undo, redo, the selection, cursor and search. In Read, use Enter or Shift+Enter to navigate all matches. When a background save fails, return to the marked tab to see the reason and retry or save a copy. `Mod+Shift+S` opens the current text in a new file and keeps the original tab with its unsaved edits. Choose a new filename to protect existing files.

## Navigate a long document

The opening paragraphs of a large file may appear while the full document loads. When loading finishes, you can scroll, use the outline and search the document. When restoring a previous reading position, MarkdownBuddy prepares the full document directly.

With 12 or more headings, **Filter headings** appears above the outline. Type part of a heading to see the match count and total. Enter jumps to the first match. Escape clears the filter, as does switching documents. Use Find to search the body text.

In a wide window, use the Up and Down arrows to move through headings, Home and End to reach the first and last entries, and Enter to jump. Tab leaves the heading list. In a narrow window, choose a heading from the dropdown.

## Multiple files and closing the window

Drop several files together to open one tab per distinct path. Existing tabs are reused. For files with the same name, the tab shows the parent directory and the tooltip shows the full path. A batch stops at the 12-tab limit and keeps the documents and edits already open.

When you close the main window or press ⌘Q on macOS, the confirmation lists every unsaved document, including background tabs. Check the full paths for files with the same name.

| Choice | Result |
|---|---|
| Continue working | Return to the workspace with the window open |
| Save and quit | Write each file in turn. A conflict or failed write keeps the window open. Saved files leave the list, so retrying only saves the remaining edits |
| Keep drafts and quit | Store edits on this device. Reopen the same path and choose **Restore draft** to review your edits before saving. Clearing the WebView profile removes its drafts |

If the app detects a legacy encoding such as GBK, check the text, save a UTF-8 copy and open the copy to continue editing. If the source file has moved or a write fails, choose **Save as UTF-8** in the alert. When closing a tab, **Save a UTF-8 copy and close** is available after a failed save or when the original encoding prevents direct saving. Cancelling the picker or failing to write keeps the tab open. Any changes made after the copy started stay in the original tab.

The desktop app checks GitHub 30 seconds after launch by default, at most once every 24 hours. In **Reading settings → Application updates**, turn off automatic checks, see the last attempt or choose **Check now**. Offline checks make no request. On reconnect, the app checks if a request is due. Background failures leave you free to keep editing.

The banner shows the version and release date. **Release notes** opens the version page in your browser. **Review update** takes you to settings. Save all tabs and both languages’ sample edits. **Download and install…** starts the download. Once the app verifies it, confirm installation or cancel. You can restart now or later. On Windows, installation closes the app. Reopen it manually when the installer finishes.

## Export a document

Exports include unsaved edits. Image paths are relative to the source folder. Use %20 for spaces and %23 for a hash in an image name. When moving a Typst file, take the referenced image folders with it. Use **Save** to write your changes to the original Markdown file.

Select **Export** on the toolbar and choose a format.

| Format | Use | How to export |
|---|---|---|
| HTML | Offline reading or sharing | Choose a destination for one web page with embedded styles and available local images |
| Typst source | Further typesetting | Choose a layout and page setup and save the `.typ` file |
| PDF, System print | System printing | Preview the document in the print dialog and choose Save as PDF |
| PDF, with or without a cover | Typeset PDF | Choose Body only or Cover, contents and body. The app downloads and verifies the Typst engine on first use |

### Export a PDF offline

Once the app has verified Typst, you can typeset documents offline. For a first export without a connection, get the [official Typst 0.15.1 archive](https://github.com/typst/typst/releases/tag/v0.15.1) for your operating system and processor in advance. In **Export → PDF**, choose **Body only** or **Cover, contents and body**. Click **Import offline Typst 0.15.1 archive** and select the original, unopened archive. The app checks both the archive and the executable inside it.

If you have no matching archive, choose **System print**. The print dialog also opens if the automatic download fails. Check page numbers and page breaks before saving as PDF. Copying a typeset superscript can drop the original `^`. Copy from the Markdown source when you need the exact formula.

### Check charts and images

The [one-page sample PDF](../../examples/lakeside.en-US.pdf) uses **Technical** and **Body only** and shows ECharts and Mermaid as code. Current builds try to embed static diagrams in HTML, system print, Typst and typeset PDFs. This can change pagination. Unsupported labels, rendering failures and size limits can cause a diagram to appear as code.

Review missing images and compatibility details in the export dialog. After a file export, use **Open file** or **Show in folder** to reach the result.

## Shortcuts

`Mod` means `Ctrl` on Windows / Linux and `⌘` on macOS.

| Action | Windows / Linux | macOS |
|---|---|---|
| New file | `Ctrl+N` | `⌘N` |
| Open file | `Ctrl+O` | `⌘O` |
| Save current file | `Ctrl+S` | `⌘S` |
| Save as a new file | `Ctrl+Shift+S` | `⇧⌘S` |
| Bold / italic in the editor | `Ctrl+B` / `Ctrl+I` | `⌘B` / `⌘I` |
| Inline code / link in the editor | Ctrl + backtick / `Ctrl+Shift+L` | ⌘ + backtick / `⇧⌘L` |
| Command palette | `Ctrl+K` | `⌘K` |
| Find in document | `Ctrl+F` | `⌘F` |
| Next mode | `Ctrl+E` | `⌘E` |
| Previous mode | `Ctrl+Shift+E` | `⇧⌘E` |
| Zoom in / out | `Ctrl++` / `Ctrl+-` | `⌘+` / `⌘-` |
| Reset zoom | `Ctrl+0` | `⌘0` |
| Toggle outline in Read | `Ctrl+B` | `⌘B` |
| Open a file in a new tab | `Ctrl+T` | `⌘T` |
| Close current tab | `Ctrl+W` | `⌘W` |
| Activate tabs 1–9 | `Ctrl+1` … `Ctrl+9` | `⌘1` … `⌘9` |


## FAQ

### Will MarkdownBuddy rewrite my Markdown?

Reading operations such as table sorting, filtering, column visibility, copying, and chart viewing do not change the file. The editor writes only after an explicit edit and save; it does not reformat the whole document.

### Which Markdown features are supported?

Common GFM syntax, tables, task lists, strikethrough, footnotes, fenced code, math, images, Mermaid, and ECharts fences have reading-layer support. Unknown fences remain code text and are never executed silently.

### Why did a diagram or formula fall back to text?

Diagram engines ship with the app and load on demand. A syntax error or rendering failure can produce source text or an error message. Switch to **Source** to check the Mermaid syntax or confirm the ECharts configuration is valid JSON.

### Why are updates signed?

The in-app updater uses a Minisign public key compiled into the application. It verifies the downloaded bytes before installation and rejects bad signatures or a signed version that does not match the announced version. There is no bypass control.

### Does the app provide cloud collaboration?

`0.1.0` is a local-file application. It has no accounts, real-time collaboration, comments, or cloud version history. Sync-client folders can be watched; unstable folders fall back to polling and show the channel in the status bar.

### What if another app changes an open file?

When the on-disk file changes, MarkdownBuddy offers a change review. The diff compares the text in the editor with the disk version. If you have unsaved local edits, the banner does not offer a direct accept action. After reviewing the diff, you can replace the editor contents only by choosing the explicit **Discard local changes and accept the disk version** action.

**Reject this change** dismisses the prompt and keeps the current editor text. It does not write to either copy. A later save checks the on-disk version again and pauses if it still differs, protecting the external edits from being overwritten. To keep both versions, save the current editor contents as a separate UTF-8 file. That copy leaves the original file untouched.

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
| New file / open in a new tab | App menu | `Ctrl/Cmd+N` / `Ctrl/Cmd+T` |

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

## Release status

Official installers and package-manager channels are undergoing release testing. Follow the signed candidate, clean installation and cross-version update checks in the [release status](../../../release/0.1.0/PRODUCTION_STATUS.md) and [release checklist](../../../release/0.1.0/RELEASE_CHECKLIST.md).
