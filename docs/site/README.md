# MarkdownBuddy documentation site

This site is generated from the Markdown pages in `docs/site/zh/` and
`docs/site/en/` with the repository's existing `tools/build.py` renderer. The
generated HTML is self-contained and can be opened from disk or hosted as
static files.

```bash
python3 tools/build.py docs/site/zh/index.md docs/site/zh/index.html --title "MarkdownBuddy · 使用指南" --lang zh-CN
python3 tools/build.py docs/site/en/index.md docs/site/en/index.html --title "MarkdownBuddy · User Guide" --lang en-US
```

The public roadmap is kept separately in [`docs/ROADMAP.md`](../ROADMAP.md).
