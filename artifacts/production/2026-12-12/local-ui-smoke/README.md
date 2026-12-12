# Desktop interaction checks · 2026-12-12

Run `pnpm build:desktop` first. From the repository root, reproduce the images with

```sh
MARKDOWNBUDDY_UI_SMOKE_SCREENSHOT_DIR="$PWD/artifacts/production/2026-12-12/local-ui-smoke" pnpm test:ui:smoke
```

The test runs the built React application, CodeMirror, the Markdown renderer and the HTML and Typst exporters in Chromium. Tauri events, native dialogs, updates and file operations use an in-memory fixture. The test reads back the generated export payloads. It does not install an update, open a system print dialog or write the simulated documents to disk.

| Workflow | Checks and images |
|---|---|
| Start | Open the bundled sample in [Chinese](start-zh-CN.png) and [English](start-en-US.png). Check the initial actions at 360 px in [Chinese](start-narrow-zh-CN.png) and [English](start-narrow-en-US.png). |
| Read | Verify the sample table and outline in [Chinese](reading-zh-CN.png), [English](reading-en-US.png), [dark mode](reading-dark.png) and [a narrow window](reading-at-360.png). |
| Navigate | Find 13 matches among 130 headings. Test Tab, Home, End, arrow keys, Escape, Enter, reduced motion, a short last section and returning to a different tab. Verify the target is on screen in both the [sidebar](outline-filter.png) and [320 px dropdown](outline-at-320.png). |
| Write and export | Cancel file creation, create a new file, edit and save, then add unsaved text. Retry a failed HTML write and check the generated title, bold text and latest edits. Switch to Typst, check source contents and restore focus. [Export at 360 px](export-at-360.png) |
| Review disk changes | Open two files with the same name, use keyboard navigation, preserve local edits, save a UTF-8 copy and review the [diff](diff-at-360.png). A rejected change still blocks a conflicting save. [Close prompt](close-confirmation-at-360.png) · [Conflict](close-conflict-at-360.png) |
| Quit and recover | Cancel [window close](app-close-confirmation-at-360.png), reopen a draft, copy a legacy-encoded background document and [retry a partial save](quit-retry.png). Verify a clean close and an update blocked by a background edit. |

These checks cover browser behavior. Native keyboard and IME input, assistive technology, OS file dialogs and signed packages require separate acceptance.
