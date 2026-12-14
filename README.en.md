<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/wordmark-dark.png">
    <img src=".github/assets/wordmark.png" width="372" alt="MarkdownBuddy">
  </picture>
</p>

<p align="center">
  <strong>Read and edit local Markdown files, explore tables and charts, and export to PDF.</strong>
</p>

<p align="center">
  <a href="#run-from-source"><strong>Quick start</strong></a> ·
  <a href="#try-the-field-notes">Sample</a> ·
  <a href="docs/site/en/index.md">User guide</a> ·
  <a href="docs/ROADMAP.md">Roadmap</a> ·
  <a href="https://github.com/zytor007/Markdownbuddy/issues">Feedback</a> ·
  <a href="README.md"><strong>简体中文</strong></a>
</p>

<p align="center">
  <a href="release/0.1.0/RELEASE_CHECKLIST.md"><img src=".github/assets/status.svg" alt="0.1.0 in testing"></a>
  <a href="#run-from-source"><img src=".github/assets/platforms.svg" alt="Desktop targets for macOS, Windows and Linux"></a>
  <a href="LICENSE"><img src=".github/assets/license.svg" alt="MIT or Apache-2.0"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/reader-en-dark.webp">
    <img src=".github/assets/reader-en.webp" width="100%" alt="MarkdownBuddy in Read mode showing the outline, lake illustration and sightings table in Morning bird notes">
  </picture>
</p>

MarkdownBuddy opens the `.md` files already on your computer. Switch between **Read**, **Edit** and **Source** while reviewing a technical guide, writing a report or checking field notes. Your files stay in their original folders, ready for Git or your own sync tool. No account required.

## Run from source

**Version 0.1.0 is in testing. Official installers are still pending.** Install Node.js 22, pnpm 10.28.2 and Rust 1.92.0, then follow the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```sh
git clone https://github.com/zytor007/Markdownbuddy.git
cd Markdownbuddy
pnpm install --frozen-lockfile
pnpm tokens
pnpm --filter @markdownbuddy/desktop tauri dev
```

| Platform | Setup and verification |
| --- | --- |
| macOS | Install the Xcode Command Line Tools. Chinese input, draft recovery and file export have been tested on Apple silicon. |
| Windows | Install Microsoft C++ Build Tools and WebView2. Native input, printing and installer checks are pending. |
| Linux | Install WebKitGTK 4.1 and the other desktop dependencies. Tested on Debian 13 arm64. For missing Chinese glyphs in system printing, install `fonts-noto-cjk` and reopen the app. |

[Local test results](artifacts/production/2026-12-13/README.md) · [Release checklist](release/0.1.0/RELEASE_CHECKLIST.md) · [GitHub Releases](https://github.com/zytor007/Markdownbuddy/releases)

## Try the field notes

Open [`docs/examples/lakeside.en-US.md`](docs/examples/lakeside.en-US.md) from your checkout. Keep the [lake illustration](docs/examples/lake.webp) in the same folder. You can also choose **View sample** on the welcome screen for the built-in version without the illustration.

**Which stop had the most sightings?** Click **Sightings** twice to put the willows first with seven sightings. Click once more to restore chronological order. Sorting, filtering and hiding columns affect only the view. Copying as TSV, CSV or Markdown gives you the full original table.

![The table sorted by sightings, alongside an ECharts bar chart and an equation showing that the willows accounted for half the sightings](.github/assets/data-en.webp)

Select **Where were the birds?** in the outline to see the chart and the equation. In **Source**, change the chart color from `#3975dc` to `#16866b`, then return to **Read** to see the result. The chart and table store their values separately. Update both when you change a count.

## Write and export

- **Navigate a long document.** Jump to a heading or press `Ctrl+F` to find text. The outline adds a filter at 12 headings. Read Mermaid diagrams, math and code blocks alongside the text.
- **Edit the original.** Press `Ctrl+E` to cycle through Read, Edit and Source. Edit mode previews images and formulas inline. Press `Ctrl+S` to save. On macOS, use `⌘` in place of `Ctrl`.
- **Pick up where you left off.** Keep unsaved drafts locally when quitting. If another program changes an open file, review the differences before choosing which version to keep.

| What you need | Choose in Export |
| --- | --- |
| A page to share offline | **HTML** bundles styles and supported local images into one file |
| A quick PDF or printout | **PDF → System print** opens your system print dialog |
| A typeset report | **PDF → Cover, contents and body** adds front matter. Choose **Body only** to skip it |
| A layout you can refine | **Typst source** saves a `.typ` file. Keep its image paths intact |

The first time you export a typeset PDF, MarkdownBuddy downloads and verifies the Typst engine. If the download fails, the system print dialog opens. Exports include unsaved edits. Save the original separately and check the export report for missing images or charts preserved as source.

## Documentation and community

[User guide](docs/site/en/index.md) · [Shortcuts](docs/site/en/index.md#shortcuts) · [FAQ](docs/site/en/index.md#faq) · [Privacy and network requests](PRIVACY.md)

See the [support guide](SUPPORT.md) before [opening an issue](https://github.com/zytor007/Markdownbuddy/issues/new/choose). Report security concerns privately using the [security policy](SECURITY.md). To contribute, start with the [contributing guide](CONTRIBUTING.md) and the [public roadmap](docs/ROADMAP.md).

MarkdownBuddy is available under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE). See [NOTICE](NOTICE) for third-party credits.
