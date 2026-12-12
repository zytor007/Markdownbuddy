# MarkdownBuddy documentation site

This site is generated from the Markdown pages in `docs/site/zh/` and
`docs/site/en/` with the repository's existing `tools/build.py` renderer. The
generated HTML is self-contained and can be opened from disk or hosted as
static files.

Run the following commands from the repository root. The isolated environment
includes the URL parser used for automatic links.

```bash
uv run --with-requirements tools/requirements-docs.txt python tools/build.py docs/site/zh/index.md docs/site/zh/index.html --lang zh-CN
uv run --with-requirements tools/requirements-docs.txt python tools/build.py docs/site/en/index.md docs/site/en/index.html --lang en-US
uv run --with-requirements tools/requirements-docs.txt python tools/build.py docs/ROADMAP.md docs/ROADMAP.html --lang en-US
```

For a Python virtual environment, install the same dependencies with
`python -m pip install -r tools/requirements-docs.txt` and run each command
starting at `python tools/build.py`. The [public roadmap](../ROADMAP.md) is
maintained separately from the two user guides.
