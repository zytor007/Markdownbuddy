<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=en">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.webp">
      <img src=".github/assets/banner.webp" width="100%" alt="MarkdownBuddy">
    </picture>
  </a>
</p>

<p align="center">
  <strong>Read and edit local Markdown in English or Simplified Chinese, explore tables and charts, and export a typeset PDF.</strong>
</p>

<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=en"><strong>Try the demo</strong></a> ·
  <a href="#feature-tour">Feature tour</a> ·
  <a href="#run-from-source">Run from source</a> ·
  <a href="https://zytor007.github.io/Markdownbuddy/site/en/">User guide</a> ·
  <a href="https://zytor007.github.io/Markdownbuddy/ROADMAP.html">Roadmap</a> ·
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
    <img src=".github/assets/reader-en.webp" width="100%" alt="Morning bird notes in MarkdownBuddy, showing the document outline, lake illustration and sightings table">
  </picture>
</p>

MarkdownBuddy opens the `.md` files on your computer. Read a long document, check the numbers, edit the source and share the result as a web page or PDF. Files stay in their original folders so you can keep using Git or your own sync tool. No account required.

**New here?** [Open *Morning bird notes* in your browser](https://zytor007.github.io/Markdownbuddy/?lang=en), sort the table and check the original Markdown. Desktop version 0.1.0 is in testing. You can [run it from source](#run-from-source).

**Switch languages** in **Reading settings → Language**. Choose **English** or **简体中文**. Your active tab, text, selection and undo history stay in place. The [welcome sample keeps separate drafts for each language](docs/site/en/index.md#switch-the-interface-language).

## Features

- **Navigate long documents** by heading or text search. With 12 or more headings, you can filter the outline by keyword.
- **Switch between Read, Edit and Source.** Edit mode previews images and equations inline.
- **Sort and filter tables** or hide columns. Copying as TSV, CSV or Markdown preserves the complete original table.
- **Read diagrams and math** alongside the text, including Mermaid flowcharts, ECharts plots and equations.
- **Review local drafts** by time, window and first difference. Restore a version into the editor or create a new file. Save important drafts before clearing app data. If another app changes the file, compare the two versions line by line before saving.
- **Share a single HTML file**, print or typeset a PDF, or save Typst source to refine the layout.

Edit a number in the welcome sample and press `⌘S` or `Ctrl+S` to keep it. Use `⇧⌘S` or `Ctrl+Shift+S` to save an open document as a new file. See the [shortcut and recovery guide](docs/site/en/index.md).

## Feature tour

[Interactive sample](https://zytor007.github.io/Markdownbuddy/?lang=en) · [Markdown](docs/examples/lakeside.en-US.md) · [Lake illustration](docs/examples/lake.webp) · [Sample PDF](https://zytor007.github.io/Markdownbuddy/examples/lakeside.en-US.pdf)

### Find the busiest stop

Click **Sightings** twice in the [interactive table](https://zytor007.github.io/Markdownbuddy/?lang=en#section). The willows move to the top with seven of the fourteen sightings. Click again to restore chronological order. Switch to **Source** to check that the rows in the file stayed in place.

<p align="center">
  <a href="https://zytor007.github.io/Markdownbuddy/?lang=en#section">
    <picture>
      <source media="(prefers-reduced-motion: reduce)" srcset=".github/assets/sort-en-still.webp">
      <img src=".github/assets/sort-en.webp" width="100%" alt="Sort by Sightings to see 3, 4, 7, then 7, 4, 3, then the original 4, 7, 3. Open the interactive table.">
    </picture>
  </a>
</p>

### Compare the preview with the source

Save the [note and illustration](docs/examples/) in the same folder and open the note in the desktop app. Press <kbd>Ctrl</kbd> + <kbd>E</kbd> to cycle through Read, Edit and Source. On macOS, use <kbd>⌘</kbd> + <kbd>E</kbd>.

![Edit previews the lake illustration on the left. Source shows its relative path and the Markdown table on the right.](.github/assets/modes-en.webp)

In **Source**, change `#3975dc` to `#16866b`. Return to **Read** to see the bars turn from blue to green. The table and chart store their data separately, so update both when you change a count.

### Export the notes as a PDF

Choose **Export → PDF → Technical → Body only**. In the [A4 sample](docs/examples/lakeside.en-US.pdf), the illustration, table and equation fit on one page, with ECharts and Mermaid shown as code. Current builds try to embed diagrams, which can change the page count. Check the export panel for diagrams that will appear as source.

[![PDF export settings alongside a one-page copy of Morning bird notes](.github/assets/export-en.webp)](https://zytor007.github.io/Markdownbuddy/examples/lakeside.en-US.pdf)

MarkdownBuddy downloads and verifies Typst on first use. Offline, you can [import an official archive or use system printing](docs/site/en/index.md#export-a-document). Exports include unsaved edits. Save the original separately.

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

**Application updates** · The desktop app checks GitHub 30 seconds after launch, at most once every 24 hours. In **Reading settings → Application updates**, turn off automatic checks or choose **Check now**. The banner shows the release date and links to the notes. You control download, installation and restart separately. On Windows, the installer exits the app. Reopen it manually when installation finishes.

**Release status** · Version 0.1.0 remains on hold. Linux memory use, long-document scrolling and search still miss their targets in some tests. Windows hardware, assistive technology and CI checks are pending.

[Changelog](CHANGELOG.md) · [Round 8 results](release/0.1.0/ROUND8_REMEDIATION.md#english-summary) · [Release checklist](release/0.1.0/RELEASE_CHECKLIST.md) · [GitHub Releases](https://github.com/zytor007/Markdownbuddy/releases)

## Documentation and community

[User guide](docs/site/en/index.md) · [Shortcuts](docs/site/en/index.md#shortcuts) · [FAQ](docs/site/en/index.md#faq) · [Privacy and network requests](PRIVACY.md)

- Read the [support guide](SUPPORT.md) to [report a bug or request a feature](https://github.com/zytor007/Markdownbuddy/issues/new/choose).
- Report security concerns privately using the [security policy](SECURITY.md).
- To help with development, start with the [roadmap](docs/ROADMAP.md) and [contributing guide](CONTRIBUTING.md).

### Contact the author

To share how you use MarkdownBuddy or discuss a collaboration, email **神州** at [kingzytor@gmail.com](mailto:kingzytor@gmail.com).

<p align="center">
  <img src=".github/assets/wechat-jiushibaiye.jpg" width="172" height="172" alt="WeChat QR code for the official account 旧时白夜"><br>
  Scan with WeChat or search for <strong>旧时白夜</strong> under Official Accounts.
</p>

## License

MarkdownBuddy is available under your choice of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE). See [NOTICE](NOTICE) for third-party credits.
