# MarkdownBuddy site

[Interactive sample](https://zytor007.github.io/Markdownbuddy/) · [中文指南](zh/index.md) · [English guide](en/index.md) · [Roadmap](../ROADMAP.md) · [Sample files](../examples/)

The demo lets visitors sort a table, compare the counts and inspect the Markdown in one illustrated document. Open `docs/site/index.html` directly in a browser to use it offline. All images and both source files are embedded. Links to the hosted guides, PDF files and GitHub require a connection.

## Build from the repository root

Edit `demo.template.html` and the [sample files](../examples/). Node.js 22 bundles them and checks that the three rows match the chart. To check the result, open the page in each language with `?lang=zh` or `?lang=en`, click the count column three times and compare the downloaded files to the originals.

```sh
node docs/site/build-demo.mjs
```

Edit the two Markdown guides, `docs/ROADMAP.md` and `guide.css` for the other pages. The guide builder uses [the shared renderer](../../tools/build.py) and rewrites links to the matching HTML pages or GitHub documents. It also works with `python docs/site/build-guides.py` in a virtual environment containing the packages from `tools/requirements-docs.txt`.

```sh
uv run --with-requirements tools/requirements-docs.txt python docs/site/build-guides.py
```

## Publish with GitHub Pages

Commit the sources and regenerated HTML together on `main`. GitHub Pages serves the root of `codex/pages`. The script builds a Git tree from the committed HTML, the two PDFs and an empty `.nojekyll` file. It uses a temporary index and leaves your checkout untouched. Inspect the file list before publishing.

```sh
git fetch origin main codex/pages
tree=$(sh docs/site/pages-tree.sh)
git ls-tree -r "$tree"
git diff --stat origin/codex/pages "$tree"
```

When the tree has changed, append one commit to the Pages branch. A normal push protects against concurrent updates.

```sh
page=$(git commit-tree "$tree" -p origin/codex/pages -m "Publish documentation from $(git rev-parse --short HEAD)")
git push origin "$page:refs/heads/codex/pages"
```

After deployment, check the [demo](https://zytor007.github.io/Markdownbuddy/), [中文指南](https://zytor007.github.io/Markdownbuddy/site/zh/), [English guide](https://zytor007.github.io/Markdownbuddy/site/en/), [roadmap](https://zytor007.github.io/Markdownbuddy/ROADMAP.html) and both PDF links.
