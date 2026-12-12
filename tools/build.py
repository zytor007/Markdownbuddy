#!/usr/bin/env python3
"""
MarkdownBuddy · 高保真 HTML 渲染器
====================================
把 Markdown 渲染为单文件、离线可用、版式精美的 HTML。

这个脚本本身就是「设计方案 4.2 / 4.3 / 4.5 节」的参考实现：
  · 设计令牌（CSS 变量）驱动的排版系统
  · 中文正文行高 1.75 / measure 66ch / 中英混排 font-feature-settings
  · 表格：sticky 表头、数字列自动右对齐、等宽数字、宽表横向滚动
  · 块引用降级为 Callout（按首字符 emoji 着色）
  · 侧边目录 + 滚动高亮 + 阅读进度

用法:
    python build.py <input.md> <output.html> [--title "标题"] [--lang "zh-CN"]
"""

from __future__ import annotations

import argparse
import html
import re
import sys
from collections import deque
from pathlib import Path

from markdown_it import MarkdownIt
from mdit_py_plugins.anchors import anchors_plugin
from mdit_py_plugins.footnote import footnote_plugin
from mdit_py_plugins.tasklists import tasklists_plugin
from pygments import highlight as pyg_highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name
from pygments.util import ClassNotFound

# ---------------------------------------------------------------- 工具函数

_CJK = r"\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff"
_SLUG_STRIP = re.compile(rf"[^\w\s\-{_CJK}]", re.UNICODE)
_SLUG_SPACE = re.compile(r"[\s\-]+")


def slugify(text: str) -> str:
    """标题 -> 锚点 id。保留 CJK 与 ASCII 词字符，其余丢弃。"""
    text = re.sub(r"<[^>]+>", "", text)          # 去行内 HTML
    text = text.replace("`", "").replace("*", "")
    text = _SLUG_STRIP.sub("", text)
    text = _SLUG_SPACE.sub("-", text.strip())
    return text.lower() or "section"


_NUM_LIKE = re.compile(
    r"^\s*[¥$€£]?\s*-?[\d,]+(?:\.\d+)?\s*(?:%|万|亿|k|K|M|G|ms|s|px|fps|倍|×)?\s*$"
)


def _is_numeric_cell(cell_html: str) -> bool:
    plain = re.sub(r"<[^>]+>", "", cell_html)
    plain = html.unescape(plain).strip()
    if not plain or plain in {"—", "-", "–", "N/A", "n/a", "?"}:
        return False
    return bool(_NUM_LIKE.match(plain))


# ---------------------------------------------------------------- 表格后处理

_TABLE_RE = re.compile(r"<table>(.*?)</table>", re.S)
_ROW_RE = re.compile(r"<tr>(.*?)</tr>", re.S)
_CELL_RE = re.compile(r"<(th|td)([^>]*)>(.*?)</\1>", re.S)
_NUM_THRESHOLD = 0.6


def _align_numeric_columns(inner_html: str) -> str:
    """按「整列」判定数字列，统一给表头与单元格加 num 类。

    逐格判定会让表头与数据列对齐方式不一致（表头左、数据右），
    所以这里按列统计：该列正文单元格中数字占比 >= 60% 即视为数字列。
    显式写了 :---: 右对齐的列同样归入。
    """
    rows = _ROW_RE.findall(inner_html)
    if len(rows) < 2:
        return inner_html

    grid = [_CELL_RE.findall(row) for row in rows]
    if not grid or not grid[0]:
        return inner_html

    ncols = max(len(r) for r in grid)
    body = grid[1:]
    num_cols: set[int] = set()

    for j in range(ncols):
        cells = [r[j] for r in body if j < len(r)]
        if len(cells) < 2:
            continue
        hits = sum(1 for _, _, inner in cells if _is_numeric_cell(inner))
        explicit_right = any("text-align:right" in attrs for _, attrs, _ in cells)
        if explicit_right or hits / len(cells) >= _NUM_THRESHOLD:
            num_cols.add(j)

    if not num_cols:
        return inner_html

    cursor = {"i": 0}

    def repl(m: re.Match) -> str:
        tag, attrs, inner = m.group(1), m.group(2), m.group(3)
        col = cursor["i"] % ncols
        cursor["i"] += 1
        existing = re.search(r'class="([^"]*)"', attrs)
        classes = set((existing.group(1) if existing else "").split())
        if col in num_cols:
            classes.add("num")
        attrs = re.sub(r'\s*class="[^"]*"', "", attrs)
        cls = f' class="{" ".join(sorted(classes))}"' if classes else ""
        return f"<{tag}{attrs}{cls}>{inner}</{tag}>"

    return _CELL_RE.sub(repl, inner_html)


def postprocess_tables(body: str) -> str:
    """对所有表格统一做列级数字对齐。"""
    return _TABLE_RE.sub(lambda m: f"<table>{_align_numeric_columns(m.group(1))}</table>", body)


# ---------------------------------------------------------------- 渲染器

CALLOUT_MAP = [
    ("⚠️", "warn", "注意"),
    ("❗", "warn", "注意"),
    ("💡", "tip", "提示"),
    ("✅", "ok", "结论"),
    ("❌", "bad", "反例"),
    ("🔑", "tip", "要点"),
    ("📌", "tip", "要点"),
    ("🚀", "tip", "建议"),
]


class Builder:
    def __init__(self, title: str = "文档", lang: str = "zh-CN") -> None:
        self.title = title
        self.lang = lang
        self.english = lang.lower().split("-")[0] == "en"
        # 由 extract_toc 预生成、按文档顺序排列的锚点队列。
        # anchors_plugin 按文档顺序处理标题，因此顺序取用即可保证
        # 目录里的 href 与标题上的 id 逐一对应。
        self._slug_queue: deque[str] = deque()
        self.md = self._make_md()

    # -- markdown-it 配置 ------------------------------------------------
    def _make_md(self) -> MarkdownIt:
        md = MarkdownIt(
            "commonmark",
            {
                "html": False,
                "linkify": True,
                "typographer": False,   # 中文场景不做智能引号替换，避免误伤
                "breaks": False,
                "highlight": self._highlight,
            },
        )
        md.enable(["table", "strikethrough", "linkify"])
        md.use(anchors_plugin, max_level=4, slug_func=self._next_slug)
        md.use(footnote_plugin)
        md.use(tasklists_plugin, enabled=True)

        # 标题：加层级 class，便于 CSS 控制
        md.renderer.rules["heading_open"] = self._render_heading_open
        # 围栏代码块：语言标签 + 包裹
        md.renderer.rules["fence"] = self._render_fence
        # 表格：包裹滚动容器 + 数字列检测
        md.renderer.rules["table_open"] = lambda *a, **k: '<div class="table-wrap"><table>\n'
        md.renderer.rules["table_close"] = lambda *a, **k: "</table></div>\n"
        # 表格单元格：直接改 token 加 align class
        md.renderer.rules["th_open"] = self._render_cell_open("th")
        md.renderer.rules["td_open"] = self._render_cell_open("td")
        # 块引用：Callout
        md.renderer.rules["blockquote_open"] = self._render_bq_open
        # 链接：外链新窗口
        md.renderer.rules["link_open"] = self._render_link_open
        return md

    # -- 各元素渲染 ------------------------------------------------------
    def _next_slug(self, text: str) -> str:
        """按文档顺序返回预生成的锚点 id；队列耗尽时回退到即时计算。"""
        return self._slug_queue.popleft() if self._slug_queue else slugify(text)

    def _render_heading_open(self, tokens, idx, options, env):
        tok = tokens[idx]
        level = tok.tag[1]
        tok.attrJoin("class", f"h-{level}")
        opened = self.md.renderer.renderToken(tokens, idx, options, env)
        hid = tok.attrGet("id")
        label = "Link to this section" if self.english else "本节链接"
        anchor = (
            f'<a class="anchor" href="#{hid}" aria-label="{label}">#</a>'
            if hid else ""
        )
        return opened + anchor

    def _render_fence(self, tokens, idx, options, env):
        tok = tokens[idx]
        lang = (tok.info or "").strip().split()[0] if tok.info else ""
        body = tok.content

        if lang:
            try:
                lexer = get_lexer_by_name(lang, stripall=False)
                fmt = HtmlFormatter(nowrap=True, cssclass="hl")
                inner = pyg_highlight(body, lexer, fmt)
                cls = "code-block has-lang"
            except ClassNotFound:
                inner = html.escape(body)
                cls = "code-block has-lang"
        else:
            inner = html.escape(body)
            cls = "code-block plain"
            lang = ""

        label = f'<span class="code-lang">{html.escape(lang)}</span>' if lang else ""
        copy = "Copy" if self.english else "复制"
        copy_label = "Copy code" if self.english else "复制代码"
        copy_btn = (
            f'<button class="code-copy" type="button" aria-label="{copy_label}">{copy}</button>'
        )
        return (
            f'<div class="{cls}">{label}{copy_btn}'
            f"<pre><code>{inner}</code></pre></div>\n"
        )

    def _render_cell_open(self, tag: str):
        """只输出干净的标签并保留 Markdown 显式对齐；数字列由后处理统一判定。"""

        def render(tokens, idx, options, env):
            tok = tokens[idx]
            style = tok.attrGet("style") or ""
            attrs = f' style="{style}"' if style else ""
            return f"<{tag}{attrs}>"

        return render

    def _render_bq_open(self, tokens, idx, options, env):
        # 向后看，判断这一块属于哪种 Callout
        kind, label = "note", ""
        for j in range(idx + 1, min(idx + 8, len(tokens))):
            t = tokens[j]
            if t.type == "blockquote_close":
                break
            if t.type in ("inline", "paragraph_open") and t.content:
                txt = t.content.strip()
                for emoji, k, lb in CALLOUT_MAP:
                    if txt.startswith(emoji):
                        return (
                            f'<div class="callout callout-{k}">'
                            f'<div class="callout-label">{lb}</div>'
                            f'<blockquote>'
                        )
                break
            if t.type == "inline":
                break
        return '<blockquote class="quote">'

    def _render_link_open(self, tokens, idx, options, env):
        tok = tokens[idx]
        href = tok.attrGet("href") or ""
        if href.startswith(("http://", "https://")):
            tok.attrSet("target", "_blank")
            tok.attrSet("rel", "noopener noreferrer")
            tok.attrJoin("class", "external")
        return self.md.renderer.renderToken(tokens, idx, options, env)

    # -- 高亮 ------------------------------------------------------------
    @staticmethod
    def _highlight(code: str, lang: str, attrs: str) -> str:  # noqa: ARG004
        # 交由自定义 fence 规则处理，这里直接返回空串让其走默认路径
        return ""

    # -- 目录 ------------------------------------------------------------
    def extract_toc(self, source: str) -> list[dict]:
        """扫源码里的 ATX 标题，生成嵌套目录。跳过围栏代码块内部。

        副作用：把按顺序算好的锚点 id 灌入 self._slug_queue，
        供 anchors_plugin 渲染时依次取用，确保 TOC 与正文 id 严格一致。
        """
        items: list[dict] = []
        in_fence = False
        seen: dict[str, int] = {}

        for raw in source.splitlines():
            line = raw.rstrip()
            if line.lstrip().startswith("```"):
                in_fence = not in_fence
                continue
            if in_fence:
                continue
            m = re.match(r"^(#{1,4})\s+(.*)$", line)
            if not m:
                continue
            level = len(m.group(1))
            text = m.group(2).strip()
            text = re.sub(r"[*`\[\]{}]", "", text).strip()
            base = slugify(text)
            n = seen.get(base, 0)
            seen[base] = n + 1
            anchor = base if n == 0 else f"{base}-{n}"
            items.append({"level": level, "text": text, "id": anchor})

        self._slug_queue = deque(it["id"] for it in items)
        return items

    # -- 主流程 ----------------------------------------------------------
    def build(self, source: str) -> str:
        # 剥掉 YAML frontmatter
        source = re.sub(r"^---\n.*?\n---\n", "", source, count=1, flags=re.S)
        toc = self.extract_toc(source)
        body = self.md.render(source)
        body = postprocess_tables(body)
        page_title = next((t["text"] for t in toc if t["level"] == 1), self.title)
        toc_html = self._toc_html(toc)
        words = self._word_count(source)
        read_min = max(1, round(words / (220 if self.english else 400)))

        return TEMPLATE.format(
            title=html.escape(page_title),
            lang=html.escape(self.lang, quote=True),
            toc=toc_html,
            body=body,
            reading_time=(f"{words:,} words · {read_min} min read" if self.english
                          else f"{words:,} 字 · 约 {read_min} 分钟"),
            contents="Contents" if self.english else "目录",
            decrease="Decrease text size" if self.english else "减小字号",
            increase="Increase text size" if self.english else "增大字号",
            toggle_theme="Switch theme" if self.english else "切换主题",
            to_top="Back to top" if self.english else "回到顶部",
            copied="Copied" if self.english else "已复制",
            copy_failed="Copy failed" if self.english else "复制失败",
            pygments_css=HtmlFormatter().get_style_defs(".hl"),
        )

    @staticmethod
    def _word_count(source: str) -> int:
        cjk = len(re.findall(rf"[{_CJK}]", source))
        latin = len(re.findall(r"[A-Za-z0-9]+", source))
        return cjk + latin

    def _toc_html(self, items: list[dict]) -> str:
        if not items:
            return ""
        out, first = [], True
        base_level = items[0]["level"]
        for it in items:
            lvl = max(0, min(3, it["level"] - base_level))
            if first:
                first = False
                continue  # 一级标题就是页面标题，不进目录
            out.append(
                f'<a class="toc-link lvl-{lvl}" href="#{it["id"]}" '
                f'data-target="{it["id"]}">{html.escape(it["text"])}</a>'
            )
        return "\n".join(out)


# ---------------------------------------------------------------- 模板

TEMPLATE = """<!DOCTYPE html>
<html lang="{lang}" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>
/* ═══════════════════════════════════════════════════════════════
   设计令牌 · Design Tokens
   对应方案 4.2 节。所有数值都是可配置的一等公民。
   ═══════════════════════════════════════════════════════════════ */
:root {{
  /* 字体族：西文必须在中文之前 —— 否则英文会用中文字体渲染 */
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", Inter,
               "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans GB",
               "Microsoft YaHei", "Source Han Sans SC", "Noto Sans CJK SC",
               sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas,
               "Liberation Mono", monospace;
  --font-serif: "Songti SC", "Source Han Serif SC", "Noto Serif CJK SC",
                Georgia, serif;

  /* 度量系统 · 1.25 倍等差数列 */
  --fs-xs: 0.75rem;
  --fs-sm: 0.875rem;
  --fs-base: 1rem;
  --fs-lg: 1.125rem;
  --fs-h4: 1.25rem;
  --fs-h3: 1.5rem;
  --fs-h2: 1.8rem;
  --fs-h1: 2.2rem;

  /* 行高 · 按语种分档 */
  --lh-tight: 1.3;
  --lh-snug: 1.5;
  --lh-base: 1.75;      /* ★ 中文正文核心参数 */
  --lh-loose: 1.9;

  /* 字距 */
  --ls-tight: -0.015em;
  --ls-normal: 0;
  --ls-wide: 0.05em;

  /* 间距 */
  --sp-paragraph: 0.9em;
  --sp-block: 1.6rem;

  /* 排版容器 · 中文单行约 42 字（含内边距后实际文本宽约 672px）*/
  --measure: 46rem;
  --rail: 16.5rem;

  --radius: 5px;
  --dur: 180ms;
}}

html[data-theme="dark"] {{
  --bg: #16171a;
  --bg-rail: #121316;
  --bg-elev: #1c1e22;
  --bg-code: #1a1c20;
  --fg: #e6e4e0;
  --fg-soft: #a8a5a0;
  --fg-faint: #6f6c68;
  --line: #2a2d33;
  --line-soft: #22252a;
  --accent: #a78bfa;
  --accent-soft: #2a2440;
  --warn: #fbbf24;
  --ok: #4ade80;
  --bad: #f87171;
  --sel: #3a3358;
}}

html[data-theme="light"] {{
  --bg: #fbfaf7;
  --bg-rail: #f5f3ef;
  --bg-elev: #ffffff;
  --bg-code: #f5f4f0;
  --fg: #1f2023;
  --fg-soft: #5c5a56;
  --fg-faint: #8e8b86;
  --line: #e5e2db;
  --line-soft: #eeebe5;
  --accent: #6d28d9;
  --accent-soft: #f1ecfd;
  --warn: #b45309;
  --ok: #15803d;
  --bad: #b91c1c;
  --sel: #ddd4f7;
}}

* {{ box-sizing: border-box; }}

html {{ scroll-behavior: smooth; }}
@media (prefers-reduced-motion: reduce) {{
  html {{ scroll-behavior: auto; }}
  * {{ transition: none !important; }}
}}

body {{
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--font-sans);
  font-size: var(--fs-base);
  line-height: var(--lh-base);
  /* 中英混排三件套 */
  font-feature-settings: "palt" 1;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  overflow-wrap: break-word;
  line-break: strict;
  hanging-punctuation: first allow-end;
  transition: background var(--dur) ease, color var(--dur) ease;
}}

::selection {{ background: var(--sel); }}

/* ── 阅读进度条 ─────────────────────────────────────────────── */
#progress {{
  position: fixed; inset: 0 auto auto 0;
  height: 2px; width: 0;
  background: var(--accent);
  z-index: 100;
  transition: width 80ms linear;
}}

/* ── 布局 ───────────────────────────────────────────────────── */
.shell {{ display: flex; align-items: flex-start; }}

/* ── 侧栏 ───────────────────────────────────────────────────── */
.rail {{
  position: sticky; top: 0;
  flex: 0 0 var(--rail);
  height: 100vh;
  overflow-y: auto;
  padding: 1.6rem 1rem 3rem 1.4rem;
  background: var(--bg-rail);
  border-right: 1px solid var(--line-soft);
  scrollbar-width: thin;
}}
.rail::-webkit-scrollbar {{ width: 5px; }}
.rail::-webkit-scrollbar-thumb {{ background: var(--line); border-radius: 3px; }}

.rail-brand {{
  font-size: var(--fs-xs);
  letter-spacing: var(--ls-wide);
  text-transform: uppercase;
  color: var(--fg-faint);
  margin: 0 0 1.1rem 0.35rem;
  font-weight: 600;
}}
.rail-nav {{ display: flex; flex-direction: column; gap: 1px; }}

.toc-link {{
  display: block;
  padding: 0.3rem 0.5rem 0.3rem 0.6rem;
  font-size: var(--fs-sm);
  line-height: 1.5;
  color: var(--fg-soft);
  text-decoration: none;
  border-bottom: 0;          /* 覆盖全局 a 的下边框，否则目录会带下划线 */
  border-left: 2px solid transparent;
  border-radius: 0 3px 3px 0;
  text-wrap: pretty;
  transition: color var(--dur), background var(--dur), border-color var(--dur);
}}
.toc-link:hover {{ color: var(--fg); background: var(--bg-elev); }}
.toc-link.lvl-0 {{ font-weight: 600; color: var(--fg); margin-top: 0.55rem; }}
.toc-link.lvl-0:first-child {{ margin-top: 0; }}
.toc-link.lvl-1 {{ padding-left: 1.15rem; }}
.toc-link.lvl-2 {{ padding-left: 1.8rem; font-size: var(--fs-xs); color: var(--fg-faint); }}
.toc-link.active {{
  color: var(--accent);
  border-left-color: var(--accent);
  background: var(--accent-soft);
}}

.rail-meta {{
  margin-top: 1.8rem;
  padding: 0.8rem 0.6rem 0 0.6rem;
  border-top: 1px solid var(--line-soft);
  font-size: var(--fs-xs);
  color: var(--fg-faint);
  line-height: 1.9;
}}
.rail-meta b {{ color: var(--fg-soft); font-weight: 600; }}

/* ── 正文区 ─────────────────────────────────────────────────── */
.main {{ flex: 1 1 auto; min-width: 0; display: flex; justify-content: center; }}
.page {{
  width: 100%;
  max-width: var(--measure);
  padding: 4.5rem 2rem 8rem;
  margin: 0 auto;
}}

/* ── 顶部工具条 ─────────────────────────────────────────────── */
.tools {{
  position: fixed; top: 1rem; right: 1.2rem;
  display: flex; gap: 0.4rem; z-index: 90;
}}
.tools button {{
  font: inherit; font-size: var(--fs-xs);
  padding: 0.35rem 0.7rem;
  color: var(--fg-soft);
  background: var(--bg-elev);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  cursor: pointer;
  transition: color var(--dur), border-color var(--dur);
}}
.tools button:hover {{ color: var(--fg); border-color: var(--fg-faint); }}

/* ══════════ 排版核心 ══════════ */

.page > h1:first-of-type,
h1.h-1 {{
  font-size: var(--fs-h1);
  line-height: var(--lh-tight);
  letter-spacing: var(--ls-tight);
  margin: 0 0 0.4rem;
  font-weight: 700;
  text-wrap: balance;   /* 防止标题末行只剩一两个字 */
}}

h1, h2, h3, h4 {{
  font-weight: 650;
  line-height: var(--lh-tight);
  letter-spacing: var(--ls-tight);
  scroll-margin-top: 2rem;
  position: relative;
  text-wrap: balance;
}}

h2.h-2 {{
  font-size: var(--fs-h2);
  margin: 3.4rem 0 1rem;
  padding-top: 1.4rem;
  border-top: 1px solid var(--line-soft);
}}
h3.h-3 {{
  font-size: var(--fs-h3);
  margin: 2.4rem 0 0.8rem;
}}
h4.h-4 {{
  font-size: var(--fs-h4);
  margin: 1.8rem 0 0.6rem;
  color: var(--fg-soft);
}}

/* 标题锚点：hover 时浮现，不占视觉重量 */
h2:hover .anchor, h3:hover .anchor, h4:hover .anchor {{ opacity: 1; }}
.anchor {{
  position: absolute; left: -1.1rem; top: 0.15em;
  opacity: 0; color: var(--fg-faint); text-decoration: none;
  font-weight: 400; font-size: 0.8em;
  transition: opacity var(--dur);
}}

p {{ margin: 0 0 var(--sp-paragraph); text-wrap: pretty; }}

strong {{ font-weight: 650; color: var(--fg); }}
em {{ font-style: italic; color: var(--fg-soft); }}

a {{
  color: var(--accent);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  transition: border-color var(--dur);
}}
a:hover {{ border-bottom-color: var(--accent); }}
a.external::after {{
  content: "↗";
  font-size: 0.75em;
  margin-left: 0.12em;
  opacity: 0.55;
}}

/* ── 列表 ───────────────────────────────────────────────────── */
ul, ol {{ margin: 0 0 var(--sp-paragraph); padding-left: 1.5rem; }}
li {{ margin-bottom: 0.35rem; }}
li > ul, li > ol {{ margin-top: 0.35rem; margin-bottom: 0; }}
li::marker {{ color: var(--fg-faint); }}

/* 任务列表 */
.contains-task-list {{ list-style: none; padding-left: 0.2rem; }}
.task-list-item {{ display: flex; align-items: flex-start; gap: 0.55rem; }}
.task-list-item input {{
  margin-top: 0.5em; accent-color: var(--accent);
  flex: 0 0 auto;
}}

/* ── 引用 / Callout ─────────────────────────────────────────── */
blockquote {{
  margin: var(--sp-block) 0;
  padding: 0.1rem 0 0.1rem 1.1rem;
  border-left: 3px solid var(--line);
  color: var(--fg-soft);
}}
blockquote p:last-child {{ margin-bottom: 0; }}

.callout {{
  margin: var(--sp-block) 0;
  padding: 0.9rem 1.1rem 0.9rem 1.1rem;
  border-left: 3px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  border-radius: 0 var(--radius) var(--radius) 0;
}}
.callout blockquote {{
  margin: 0; padding: 0; border: 0; color: var(--fg);
}}
.callout-label {{
  font-size: var(--fs-xs);
  font-weight: 700;
  letter-spacing: var(--ls-wide);
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 0.35rem;
}}
.callout-warn {{ border-left-color: var(--warn); background: color-mix(in srgb, var(--warn) 8%, transparent); }}
.callout-warn .callout-label {{ color: var(--warn); }}
.callout-ok {{ border-left-color: var(--ok); background: color-mix(in srgb, var(--ok) 7%, transparent); }}
.callout-ok .callout-label {{ color: var(--ok); }}
.callout-bad {{ border-left-color: var(--bad); background: color-mix(in srgb, var(--bad) 7%, transparent); }}
.callout-bad .callout-label {{ color: var(--bad); }}
.callout-tip {{ border-left-color: var(--accent); }}

/* ── 代码 ───────────────────────────────────────────────────── */
code {{
  font-family: var(--font-mono);
  font-size: 0.875em;
  background: var(--bg-code);
  padding: 0.12em 0.36em;
  border-radius: 3px;
  color: color-mix(in srgb, var(--accent) 78%, var(--fg));
}}

.code-block {{
  position: relative;
  margin: var(--sp-block) 0;
  background: var(--bg-code);
  border: 1px solid var(--line-soft);
  border-radius: var(--radius);
  overflow: hidden;
}}
.code-block pre {{
  margin: 0;
  padding: 1.15rem 1.2rem;
  overflow-x: auto;
  scrollbar-width: thin;
}}
.code-block pre::-webkit-scrollbar {{ height: 7px; }}
.code-block pre::-webkit-scrollbar-thumb {{ background: var(--line); border-radius: 4px; }}
.code-block code {{
  background: none; padding: 0; color: var(--fg);
  font-size: var(--fs-sm); line-height: 1.65;
  white-space: pre;
}}
.code-block.has-lang pre {{ padding-top: 2.1rem; }}

.code-lang {{
  position: absolute; top: 0; left: 0;
  padding: 0.32rem 0.75rem;
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--fg-faint);
  letter-spacing: var(--ls-wide);
  text-transform: uppercase;
  background: color-mix(in srgb, var(--bg-elev) 70%, transparent);
  border-bottom-right-radius: var(--radius);
  pointer-events: none;
}}
.code-copy {{
  position: absolute; top: 0.32rem; right: 0.5rem;
  font: inherit; font-size: var(--fs-xs);
  color: var(--fg-faint);
  background: transparent; border: 1px solid transparent;
  border-radius: 3px; padding: 0.16rem 0.45rem;
  cursor: pointer; opacity: 0;
  transition: opacity var(--dur), color var(--dur);
}}
.code-block:hover .code-copy {{ opacity: 1; }}
.code-copy:hover {{ color: var(--fg); border-color: var(--line); }}

/* ── 表格（核心差异点）──────────────────────────────────────── */
.table-wrap {{
  margin: var(--sp-block) 0;
  overflow-x: auto;
  scrollbar-width: thin;
  border: 1px solid var(--line-soft);
  border-radius: var(--radius);
  background: var(--bg-elev);
}}
.table-wrap::-webkit-scrollbar {{ height: 8px; }}
.table-wrap::-webkit-scrollbar-thumb {{ background: var(--line); border-radius: 4px; }}

table {{
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  font-size: var(--fs-sm);
  line-height: 1.55;
}}

thead th {{
  position: sticky; top: 0; z-index: 2;
  background: color-mix(in srgb, var(--bg-elev) 92%, var(--fg) 0%);
  backdrop-filter: blur(6px);
  text-align: left;
  font-weight: 650;
  font-size: var(--fs-xs);
  letter-spacing: 0.02em;
  color: var(--fg-soft);
  text-transform: none;
  padding: 0.7rem 0.9rem;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}}

tbody td {{
  padding: 0.62rem 0.9rem;
  border-bottom: 1px solid var(--line-soft);
  vertical-align: top;
}}
tbody tr:last-child td {{ border-bottom: 0; }}
tbody tr:hover td {{ background: color-mix(in srgb, var(--accent) 4%, transparent); }}

/* 数字列：右对齐 + 等宽数字（比较数字时的关键） */
th.num, td.num {{
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}}
thead th.num {{ text-align: right; }}

/* 首列略加重，作为行标识 */
tbody td:first-child {{ color: var(--fg); font-weight: 500; }}

/* ── 分割线 ─────────────────────────────────────────────────── */
hr {{
  border: 0;
  height: 1px;
  background: var(--line-soft);
  margin: 3rem 0;
}}

/* ── 图片 ───────────────────────────────────────────────────── */
img {{ max-width: 100%; height: auto; border-radius: var(--radius); display: block; margin: 0 auto; }}

/* ── 脚注 ───────────────────────────────────────────────────── */
.footnotes {{
  margin-top: 3rem; padding-top: 1.2rem;
  border-top: 1px solid var(--line-soft);
  font-size: var(--fs-sm);
  color: var(--fg-soft);
}}
.footnotes ol {{ padding-left: 1.2rem; }}

/* ── Pygments 高亮（按主题换色）─────────────────────────────── */
{pygments_css}
html[data-theme="dark"] .hl {{ color: #d8d4cf; }}
html[data-theme="dark"] .hl .k, html[data-theme="dark"] .hl .kd, html[data-theme="dark"] .hl .kn, html[data-theme="dark"] .hl .kc {{ color: #c4a7f7; }}
html[data-theme="dark"] .hl .s, html[data-theme="dark"] .hl .s1, html[data-theme="dark"] .hl .s2, html[data-theme="dark"] .hl .sb {{ color: #9dd6a8; }}
html[data-theme="dark"] .hl .c, html[data-theme="dark"] .hl .c1, html[data-theme="dark"] .hl .cm {{ color: #6f6c68; font-style: italic; }}
html[data-theme="dark"] .hl .n, html[data-theme="dark"] .hl .nv {{ color: #e6e4e0; }}
html[data-theme="dark"] .hl .mi, html[data-theme="dark"] .hl .mf {{ color: #f0b47f; }}
html[data-theme="dark"] .hl .na, html[data-theme="dark"] .hl .nb, html[data-theme="dark"] .hl .nc {{ color: #7fd3e0; }}
html[data-theme="dark"] .hl .o, html[data-theme="dark"] .hl .p {{ color: #a8a5a0; }}
html[data-theme="light"] .hl .k, html[data-theme="light"] .hl .kd, html[data-theme="light"] .hl .kn, html[data-theme="light"] .hl .kc {{ color: #6d28d9; }}
html[data-theme="light"] .hl .s, html[data-theme="light"] .hl .s1, html[data-theme="light"] .hl .s2, html[data-theme="light"] .hl .sb {{ color: #15803d; }}
html[data-theme="light"] .hl .c, html[data-theme="light"] .hl .c1, html[data-theme="light"] .hl .cm {{ color: #9a968f; font-style: italic; }}
html[data-theme="light"] .hl .na, html[data-theme="light"] .hl .nb, html[data-theme="light"] .hl .nc {{ color: #0e7490; }}
html[data-theme="light"] .hl .mi, html[data-theme="light"] .hl .mf {{ color: #b45309; }}

/* ── 响应式 ─────────────────────────────────────────────────── */
@media (max-width: 900px) {{
  .rail {{ display: none; }}
  .page {{ padding: 3rem 1.15rem 6rem; }}
  :root {{ --measure: 100%; --lh-base: 1.75; }}
  .tools {{ top: 0.6rem; right: 0.6rem; }}
}}

/* ── 打印 / 导出 PDF ────────────────────────────────────────── */
@media print {{
  .rail, .tools, #progress, .code-copy {{ display: none !important; }}
  html {{ background: #fff; }}
  body {{ background: #fff; color: #000; font-size: 11pt; --lh-base: 1.7; }}
  .page {{ padding: 0; max-width: 100%; }}
  .table-wrap, .code-block {{ break-inside: avoid; }}
  h2, h3 {{ break-after: avoid; }}
  tr {{ break-inside: avoid; }}
  a {{ color: #000; border-bottom: 0; }}
}}
</style>
</head>
<body>
<div id="progress" aria-hidden="true"></div>

<div class="tools">
  <button id="btn-font-dec" title="{decrease}" aria-label="{decrease}">A−</button>
  <button id="btn-font-inc" title="{increase}" aria-label="{increase}">A＋</button>
  <button id="btn-theme" title="{toggle_theme}" aria-label="{toggle_theme}">◐</button>
  <button id="btn-top" title="{to_top}" aria-label="{to_top}">↑</button>
</div>

<div class="shell">
  <aside class="rail">
    <p class="rail-brand">{contents}</p>
    <nav class="rail-nav">
{toc}
    </nav>
    <div class="rail-meta">
      {reading_time}
    </div>
  </aside>

  <main class="main">
    <article class="page">
{body}
    </article>
  </main>
</div>

<script>
(function () {{
  var root = document.documentElement;
  var SANS = getComputedStyle(document.body).fontFamily;

  /* 主题：跟随系统 + 手动覆盖 + 本地记忆 */
  var saved = null;
  try {{ saved = localStorage.getItem('mbb-theme'); }} catch (e) {{}}
  var prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  root.setAttribute('data-theme', saved || (prefersLight ? 'light' : 'dark'));

  document.getElementById('btn-theme').addEventListener('click', function () {{
    var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try {{ localStorage.setItem('mbb-theme', next); }} catch (e) {{}}
  }});

  /* 字号调节：写进 CSS 变量，比例全站联动 */
  var scale = 1;
  try {{ scale = parseFloat(localStorage.getItem('mbb-scale')) || 1; }} catch (e) {{}}
  function applyScale() {{
    root.style.setProperty('--fs-base', (1 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-sm', (0.875 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-xs', (0.75 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-h4', (1.25 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-h3', (1.5 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-h2', (1.8 * scale).toFixed(3) + 'rem');
    root.style.setProperty('--fs-h1', (2.2 * scale).toFixed(3) + 'rem');
    try {{ localStorage.setItem('mbb-scale', scale); }} catch (e) {{}}
  }}
  applyScale();
  document.getElementById('btn-font-inc').addEventListener('click', function () {{
    scale = Math.min(1.6, scale + 0.08); applyScale();
  }});
  document.getElementById('btn-font-dec').addEventListener('click', function () {{
    scale = Math.max(0.8, scale - 0.08); applyScale();
  }});
  document.getElementById('btn-top').addEventListener('click', function () {{
    window.scrollTo({{ top: 0, behavior: 'smooth' }});
  }});

  /* 阅读进度 */
  var bar = document.getElementById('progress');
  function onScroll() {{
    var h = document.documentElement.scrollHeight - window.innerHeight;
    bar.style.width = (h > 0 ? Math.min(100, (window.scrollY / h) * 100) : 0) + '%';
  }}
  window.addEventListener('scroll', onScroll, {{ passive: true }});
  onScroll();

  /* 目录滚动高亮（scroll spy）*/
  var links = Array.prototype.slice.call(document.querySelectorAll('.toc-link'));
  var byId = {{}};
  links.forEach(function (a) {{ byId[a.getAttribute('data-target')] = a; }});
  var heads = Array.prototype.slice.call(
    document.querySelectorAll('.page h2, .page h3, .page h4')
  );

  if ('IntersectionObserver' in window && heads.length) {{
    var visible = {{}};
    var io = new IntersectionObserver(function (entries) {{
      entries.forEach(function (en) {{ visible[en.target.id] = en.isIntersecting; }});
      for (var i = 0; i < heads.length; i++) {{
        var id = heads[i].id;
        if (visible[id]) {{
          links.forEach(function (a) {{ a.classList.remove('active'); }});
          if (byId[id]) {{
            byId[id].classList.add('active');
            var r = byId[id].getBoundingClientRect();
            if (r.top < 60 || r.bottom > window.innerHeight - 40) {{
              byId[id].scrollIntoView({{ block: 'nearest' }});
            }}
          }}
          break;
        }}
      }}
    }}, {{ rootMargin: '0px 0px -75% 0px', threshold: 0 }});
    heads.forEach(function (h) {{ io.observe(h); }});
  }}

  /* 复制代码 */
  document.querySelectorAll('.code-block').forEach(function (box) {{
    var btn = box.querySelector('.code-copy');
    if (!btn) return;
    btn.addEventListener('click', function () {{
      var code = box.querySelector('code').innerText;
      var done = function (ok) {{
        var old = btn.dataset.label || btn.textContent;
        btn.dataset.label = old;
        btn.textContent = ok ? '{copied}' : '{copy_failed}';
        setTimeout(function () {{ btn.textContent = old; }}, 1200);
      }};
      if (navigator.clipboard) {{
        navigator.clipboard.writeText(code).then(function () {{ done(true); }}, function () {{ done(false); }});
      }} else {{
        var ta = document.createElement('textarea');
        ta.value = code; document.body.appendChild(ta); ta.select();
        var ok = false;
        try {{ ok = document.execCommand('copy'); }} catch (e) {{}}
        ta.remove(); btn.focus(); done(ok);
      }}
    }});
  }});
}})();
</script>
</body>
</html>
"""


# ---------------------------------------------------------------- CLI

def main() -> int:
    ap = argparse.ArgumentParser(description="Markdown → 高保真单文件 HTML")
    ap.add_argument("source", help="输入 .md 路径")
    ap.add_argument("output", help="输出 .html 路径")
    ap.add_argument("--title", default="文档", help="兜底标题")
    ap.add_argument("--lang", default="zh-CN", help="HTML lang 属性，例如 zh-CN 或 en-US")
    args = ap.parse_args()

    src = Path(args.source)
    out = Path(args.output)
    if not src.exists():
        print(f"错误：找不到输入文件 {src}", file=sys.stderr)
        return 1

    text = src.read_text(encoding="utf-8")
    builder = Builder(title=args.title, lang=args.lang)
    html_out = builder.build(text)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html_out, encoding="utf-8")

    kb = len(html_out.encode("utf-8")) / 1024
    print(f"✓ 已生成 {out}")
    print(f"  体积 {kb:.1f} KB · 自包含 · 离线可用")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
