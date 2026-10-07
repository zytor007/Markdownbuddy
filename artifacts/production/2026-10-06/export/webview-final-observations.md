# Real Tauri WebView export observations

- Platform: macOS arm64, WebKit `macOS-26.5.1-arm64-arm-64bit-Mach-O`, Tauri CLI `2.11.4`.
- Application: MarkdownBuddy Tauri dev window, URL `tauri://localhost`.
- Sample: `/Users/zytor/2026无限玩家/20260911——MarkdownBuddy/artifacts/production/2026-10-06/export/sample.md`, with `sample-image.svg` in the same directory.

## Steps and results

1. Opened the sample in the real native MarkdownBuddy window. Accessibility state showed Chinese and English text, formulas, code, table, Mermaid, ECharts, relative image, footnote, inline annotation, malformed Markdown, and long content.
2. Selected HTML, used the native Save panel, saved to `sample.html`, and observed the completion panel at `1,471,274` bytes. The final file has an inlined SVG data URI and no `data-export-missing` or `body: not-found` marker. The completion panel listed Mermaid and ECharts as explicit source-preserving degradations.
3. Selected Typst source, used the native Save panel, confirmed the native Replace prompt for the existing `sample.typ`, and observed the completion panel at `3,833` bytes. The final source contains `image(".../sample-image.svg")` and does not contain `图片无法读取`.
4. Selected PDF, used the native Save panel with `sample.pdf`, and observed the real job at `准备内容 1%`. Clicked `取消导出`; the panel displayed `导出已取消`. No PDF file was written.

## Evidence

- HTML completion screenshot: `screenshots/13-html-complete-final-frontmost.png`
- Typst completion screenshot: `screenshots/14-typst-complete-final.png`
- PDF preparation and cancellation screenshot: `screenshots/15-pdf-cancelled-final.png`
- Tauri dev terminal log: `tauri-dev-fixed2.log`
- Typst fetch log: `typst-fetch.log`

## Conclusion

HTML and Typst source export are real WebView verified. PDF job entry, preparation progress, and cancellation are real WebView verified. Typst engine acquisition timed out at the network layer, so PDF compilation, PDF bytes, timeout, overwrite, rollback, and post-completion open/reveal remain unverified.
