"""Build the two guides and the roadmap with the repository's document renderer."""
import sys
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from build import Builder

PAGES = {
    HERE / 'zh/index.md': 'zh-CN',
    HERE / 'en/index.md': 'en-US',
    ROOT / 'docs/ROADMAP.md': 'en-US',
}
GITHUB = 'https://github.com/zytor007/Markdownbuddy/blob/main/'


class Guide(Builder):
    """Preserve GitHub's Markdown links in source and serve HTML on Pages."""

    def __init__(self, path, lang):
        self.path = path
        super().__init__(lang=lang)

    def _render_link_open(self, tokens, idx, options, env):
        token = tokens[idx]
        url = urlsplit(token.attrGet('href') or '')
        if not url.scheme and not url.netloc and url.path.endswith('.md'):
            target = (self.path.parent / url.path).resolve(strict=True)
            path = (url.path[:-3] + '.html' if target in PAGES
                    else GITHUB + target.relative_to(ROOT).as_posix())
            token.attrSet('href', url._replace(path=path).geturl())
        return super()._render_link_open(tokens, idx, options, env)


if __name__ == '__main__':
    css = (HERE / 'guide.css').read_text(encoding='utf-8')
    for source, lang in PAGES.items():
        page = Guide(source, lang).build(source.read_text(encoding='utf-8'))
        page = page.replace('</style>', css + '</style>', 1)
        source.with_suffix('.html').write_text(page, encoding='utf-8')
