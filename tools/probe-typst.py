#!/usr/bin/env python3
"""Typst 转义 / 数学映射两件事的探针。

**为什么需要一个真二进制来跑**：转义表和 TeX→Typst 的符号表都是"从知识里写出来
的规则"。这类规则的错法极其安静 —— 映射出一个 Typst 不存在的名字，编译才报错；
而转义漏了一个字符，产物只是排版乱或者字变了。所以两样都得**跑一遍**再下结论
（工作约定 14），探针的产物就是代码里那两张表的**唯一来源**。

    python3 tools/probe-typst.py --typst /path/to/typst        # 只跑，打印报告
    python3 tools/probe-typst.py --typst /path/to/typst --write # 同时写 facts.json
    python3 tools/probe-typst.py                                # 没有二进制：报错 + 非零退出

没给 `--typst` 时会试 `TYPST_BIN` 环境变量和 `PATH` 上的 `typst`。**找不到就报错退出**，
不许安静地算通过（"只在发版才跑的判据等于没跑过"是反过来的同一件事：
"跑不起来却算通过"更坏）。

## ⚠️ 换 Typst 版本时必须重跑，而且差异要**人工看一遍**再落盘

这份探针的产物是代码里那两张表的唯一来源，而它**没有**任何自动重跑机制
（二进制不在仓库里、CI 也没有）。所以升级上游时：

1. 先把 `crates/md-typst/vendor.json` 的 `version` 改成新版本号；
2. 用**新版本的真二进制**重跑一次本探针（`--typst <新二进制> --write`）；
3. **把 diff 逐行看一遍**，确认每一条差异都是"上游真的改了"而不是"我们的表写错了"；
4. 两条哈希也要一起重量（`crates/md-typst/vendor.json` 里的 `sha256` / `binarySha256`，
   见那个文件的 `_binarySha256Source`）。

⚠️ 第 2 步**不能省**：`cargo test -p md-typst` 有一条判据会把清单版本与事实表的
`typstVersion` 对起来，所以"改了版本号却没重跑探针"会**当场变红** —— 但它挡不住
"上游改了转义集而版本号没变"那一种，那一种只有重跑才看得见。
"""

from __future__ import annotations

import argparse
import base64
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
FACTS_PATH = REPO_ROOT / "packages" / "md-export" / "src" / "export" / "typst-facts.json"
FIXTURES_PATH = REPO_ROOT / "packages" / "md-export" / "src" / "export" / "fixtures.json"
TAG = re.compile(r"<[^>]+>")

# 1×1 的透明 PNG。图块那几条要真能解码，所以探针得在现场放一张**真图**。
DOT_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)

# 标记形态的探针：**产物里真的写了这些形状**，所以每一格都要过两关 ——
# 编译得过，而且渲染出来的文本是我们想要的那些字。
#
# 只看"编译得过"会漏掉一整类错误：`---` 在 Typst 里是**破折号**，编译完全正常，
# 而产物里少了一条分隔线、多了一个 —。所以每格都带 `want`（必须出现的字）与
# `avoid`（绝不能出现的字）。
MARKUP_SHAPES: list[tuple[str, str, list[str], list[str]]] = [
    ("标题一级", "= 标题\n", ["标题"], []),
    ("标题三级", "=== 三级\n", ["三级"], []),
    ("段落", "一段话。\n", ["一段话。"], []),
    ("加粗", "*粗*\n", ["粗"], ["*"]),
    ("斜体", "_斜_\n", ["斜"], ["_"]),
    ("删除线", "#strike[删]\n", ["删"], []),
    ("行内代码", "`code`\n", ["code"], ["`"]),
    # 内容里有**一个**反引号时，定界符要 **3** 个（`N=2` 会报 unclosed raw text ——
    # 这条实测差异写在 `typst.ts` 的 `inlineCode()` 头注里）。
    ("行内代码带反引号", "``` a`b ```\n", ["a`b"], []),
    ("链接", '#link("https://example.com")[文字]\n', ["文字"], []),
    ("上标", "#super[2]\n", ["2"], []),
    ("下标", "#sub[2]\n", ["2"], []),
    ("脚注", "#footnote[注]\n", ["注"], []),
    ("无序列表", "- 甲\n- 乙\n", ["甲", "乙"], ["-"]),
    ("有序列表", "+ 甲\n+ 乙\n", ["甲", "乙"], ["+"]),
    ("枚举起始序号", "#enum(start: 3)[丙]\n", ["丙"], []),
    ("分隔线", "#line(length: 100%)\n", [], ["—", "-"]),
    # 陷阱留证：Markdown 的 `---` 直接写进 Typst 会变成**破折号**（编译正常）。
    # 这一格期望的就是那个破折号 —— 它证明"`---` 不能用"，而不是"我们能这么写"。
    ("分隔线陷阱（--- 是破折号）", "---\n", ["—"], []),
    ("引用", "#quote(block: true)[引用]\n", ["引用"], []),
    ("提示框", '#quote(block: true, attribution: "注")[提示]\n', ["提示", "注"], []),
    ("代码块", '#raw("let a = 1;", lang: "js", block: true)\n', ["let a = 1;"], []),
    (
        "表格",
        '#table(\n  columns: (auto, auto),\n  align: (left, right),\n'
        "  table.header([左], [右]),\n  [1], [2],\n)\n",
        ["左", "右", "1", "2"],
        [],
    ),
    ("行内公式", "$x^2$\n", ["x"], ["$"]),
    ("显示公式", "$ frac(1, 2) $\n", [], ["$"]),
    ("图片", '#image("dot.png")\n', [], []),
    # `figure(…)` 的实参是**代码模式** ⇒ 里面那个 `image(…)` **不带** `#`。
    ("图与图注", '#figure(image("dot.png"), caption: [图注])\n', ["图注"], []),
    # `link(…)[…]` 的方括号里**回到标记模式** ⇒ 里面那个 `#image(…)` **要带** `#`。
    (
        "图与图注与链接",
        '#figure(link("https://example.com")[#image("dot.png")], caption: [图注])\n',
        ["图注"],
        [],
    ),
    # 去掉内层 `#` 的写法：编译得过，但渲染成**字面量** `image("dot.png")`。
    # 这一格期望那些字面量 —— 它证明"内层必须有 `#`"，而且证明**编译通过不等于对**。
    (
        "图与图注与链接（内层漏 # 会变成字面量）",
        '#figure(link("https://example.com")[image("dot.png")], caption: [图注])\n',
        ["image(", "dot.png"],
        [],
    ),
    ("可见降级块", '#block(stroke: 0.4pt, inset: 6pt)[\n  公式未能转换：\n  #raw("x")\n]\n', ["公式未能转换"], []),
    ("可见行内降级", '#box(stroke: 0.4pt, inset: 3pt)[原始 HTML]\n', ["原始 HTML"], []),
    ("任务列表", "- ☑ 甲\n- ☐ 乙\n", ["甲", "乙", "☑", "☐"], []),
    ("转义后的正文", "\\# \\* \\_ \\` \\$ \\< \\@ \\~ \\- \\/ \\= \\' \\\" \\[ \\]\n", ["#", "*", "_", "`", "$", "<", "@", "~", "-", "/", "=", "'", '"', "[", "]"], []),
]

EXPORT_NODE_EXPRS = """
import { readFileSync } from 'node:fs';
import { renderDocument } from './packages/md-render/src/index.ts';
import { exportTypst } from './packages/md-export/src/index.ts';
const fixtures = JSON.parse(readFileSync('packages/md-export/src/export/fixtures.json', 'utf8'));
const out = {};
for (const [name, markdown] of Object.entries(fixtures)) {
  if (name.startsWith('_')) continue;
  out[name] = exportTypst(renderDocument(markdown).nodes).source;
}
console.log(JSON.stringify(out));
"""

# 转义探针的候选集合 —— 与 `escape.ts` 文件头记录的实测范围一致。
ESCAPE_CANDIDATES = list("\\#[]*_`$<>@~-+/=!&%(){}:;,?'\"|^")

# 四种形态：只看行中会漏掉一半（`*` `_` 只在配对时变脸，`-` `+` `/` `=` 只在行首 + 空格）。
ESCAPE_SHAPES = [
    ("mid", "X\\{c}Y\n", "X{c}Y\n", "X{c}Y"),
    ("pair", "X\\{c}Y\\{c}Z\n", "X{c}Y{c}Z\n", "X{c}Y{c}Z"),
    ("line", "\\{c}Y\n", "{c}Y\n", "{c}Y"),
    ("spaced", "\\{c} Y\n", "{c} Y\n", "{c} Y"),
]

NODE_EXPRS = """
import { MATH_SYMBOLS, MATH_SPACING, MATH_UNARY, MATH_BINARY, MATH_ANNOTATED, MATH_PHANTOM, MATH_BLACKBOARD } from './packages/md-export/src/export/math.ts';
const out = { symbol: [], spacing: [], unary: [], binary: [], annotated: [], phantom: [], blackboard: [] };
for (const v of new Set(Object.values(MATH_SYMBOLS))) out.symbol.push(v);
for (const v of new Set(Object.values(MATH_SPACING))) out.spacing.push(v);
for (const v of new Set(Object.values(MATH_UNARY))) out.unary.push(v);
for (const v of new Set(Object.values(MATH_BINARY))) out.binary.push(v);
for (const v of new Set([...MATH_ANNOTATED])) out.annotated.push(v);
for (const v of new Set(Object.values(MATH_BLACKBOARD))) out.blackboard.push(v);
out.phantom.push(MATH_PHANTOM);
console.log(JSON.stringify(out));
"""


def find_typst(explicit: str | None) -> str | None:
    for candidate in (explicit, os.environ.get("TYPST_BIN")):
        if candidate:
            path = Path(candidate).expanduser()
            if path.is_file() and os.access(path, os.X_OK):
                return str(path)
            print(f"::error::指定的 Typst 不是可执行文件：{candidate}")
            return None
    return shutil.which("typst")


def text_of(body: str) -> str:
    return html.unescape(TAG.sub("", body)).strip()


def embedded_fonts(page) -> list[str]:  # noqa: ANN001 - pypdf 的 PageObject
    """一页里嵌入的字体名（`/BaseFont`，含 `DescendantFonts` 里那些）。

    这是"中文用的确实是随包字体"的**唯一**硬判据。⚠️ 别拿"文本抽得到中文"
    当判据 —— 实测字体名不存在时 Typst 只打一行 warning、退出码 0，系统拿别的
    字体兜了底，中文照样抽得出来。
    """
    names: set[str] = set()
    resources = page.get("/Resources")
    if resources is None:
        return []
    fonts = resources.get("/Font")
    if fonts is None:
        return []
    for _key, ref in fonts.items():
        obj = ref.get_object()
        base = obj.get("/BaseFont")
        if base is not None:
            names.add(str(base))
        for descendant in obj.get("/DescendantFonts") or []:
            base = descendant.get_object().get("/BaseFont")
            if base is not None:
                names.add(str(base))
    return sorted(names)


class Typst:
    """把编译包成一次调用 —— 每次都建临时目录，互不干扰。"""

    def __init__(self, binary: str, work: Path) -> None:
        self.binary = binary
        self.work = work
        self.counter = 0

    def compile(self, source: str) -> tuple[bool, str, str]:
        self.counter += 1
        name = f"p{self.counter}"
        typ = self.work / f"{name}.typ"
        out = self.work / f"{name}.html"
        typ.write_text(source, encoding="utf-8")
        proc = subprocess.run(
            [self.binary, "compile", "--features", "html", "-f", "html", str(typ), str(out)],
            capture_output=True, text=True,
        )
        body = out.read_text(encoding="utf-8") if out.exists() else ""
        err = next((l.strip() for l in proc.stderr.splitlines() if l.startswith("error")), "")
        return proc.returncode == 0, err, body

    def pdf(
        self, source: str, extra: list[str] | None = None
    ) -> tuple[bool, str, list[str], list[list[str]]]:
        """编译成 PDF，读回**每页文本**与**每页嵌入的字体名**。

        为什么模板那一层不能用上面的 `compile()`（HTML 输出）：实测 HTML 产物里
        没有页眉 / 页脚 / 页码，也不发射 `font-family`，而且官方自曝
        `html export is under active development and incomplete`。
        模板要验的恰好就是分页与字体 —— 只有 PDF 这一条路。

        `extra` 用来传 `--font-path`（随包字体在仓库里，不在系统字体目录）。
        """
        self.counter += 1
        name = f"p{self.counter}"
        typ = self.work / f"{name}.typ"
        out = self.work / f"{name}.pdf"
        typ.write_text(source, encoding="utf-8")
        proc = subprocess.run(
            [self.binary, "compile", "-f", "pdf", *(extra or []), str(typ), str(out)],
            capture_output=True,
            text=True,
        )
        notes = [
            l.strip()
            for l in proc.stderr.splitlines()
            if l.strip().startswith(("error", "warning"))
        ]
        pages: list[str] = []
        fonts: list[list[str]] = []
        if out.exists():
            for page in PdfReader(str(out)).pages:  # type: ignore[misc]
                pages.append(page.extract_text() or "")
                fonts.append(embedded_fonts(page))
        return proc.returncode == 0, (notes[0] if notes else ""), pages, fonts

    def pdf_lines(self, source: str) -> tuple[bool, list[tuple[str, float, float]]]:
        """编译成 PDF，读回第一页里每个文本片段的 `(文字, x, y)`。

        列表项的段落分隔在 HTML 产物与纯文本抽取里**都看不见**（字都一样），
        只有 baseline 坐标能区分"排在同一行"与"另起一段"。位置要做 cm×tm
        复合 —— Typst 把位移放在 cm 里，裸 tm 全是 0。
        """
        self.counter += 1
        name = f"p{self.counter}"
        typ = self.work / f"{name}.typ"
        out = self.work / f"{name}.pdf"
        typ.write_text(source, encoding="utf-8")
        proc = subprocess.run(
            [self.binary, "compile", "-f", "pdf", str(typ), str(out)],
            capture_output=True, text=True,
        )
        lines: list[tuple[str, float, float]] = []
        if out.exists():
            def visitor(text, cm, tm, _font, _size) -> None:  # noqa: ANN001
                t = text.strip()
                if t:
                    x = cm[0] * tm[4] + cm[2] * tm[5] + cm[4]
                    y = cm[1] * tm[4] + cm[3] * tm[5] + cm[5]
                    lines.append((t, x, y))
            PdfReader(str(out)).pages[0].extract_text(visitor_text=visitor)  # type: ignore[misc]
        return proc.returncode == 0, lines


def probe_escape(t: Typst) -> dict:
    report: dict[str, dict] = {}
    for ch in ESCAPE_CANDIDATES:
        shapes: dict[str, dict] = {}
        esc_bad: list[str] = []
        raw_bad: list[str] = []
        for name, esc_t, raw_t, want_t in ESCAPE_SHAPES:
            want = want_t.format(c=ch)
            e_ok, e_err, e_body = t.compile(esc_t.format(c=ch))
            r_ok, r_err, r_body = t.compile(raw_t.format(c=ch))
            e_same = e_ok and text_of(e_body) == want
            r_same = r_ok and text_of(r_body) == want
            shapes[name] = {
                "esc_same": e_same,
                "raw_same": r_same,
                "raw_err": r_err,
                "raw_text": text_of(r_body) if r_ok else "",
                "esc_err": e_err,
            }
            if not e_same:
                esc_bad.append(name)
            if not r_same:
                raw_bad.append(name)
        report[ch] = {
            "escaped_renders": not esc_bad,
            "bare_is_safe": not raw_bad,
            "shapes": shapes,
        }
    return report


def probe_math(t: Typst) -> dict:
    raw = subprocess.run(
        ["node", "-e", NODE_EXPRS], cwd=REPO_ROOT, capture_output=True, text=True
    )
    if raw.returncode != 0:
        print(f"::error::读不到数学符号表：{raw.stderr.strip()[:400]}")
        raise SystemExit(1)
    names = json.loads(raw.stdout)

    checks: list[tuple[str, str, str]] = []
    for value in names["symbol"]:
        checks.append((f"符号 {value}", "symbol", f"$ a {value} b $"))
    for value in names["spacing"]:
        checks.append((f"间距 {value}", "spacing", f"$ a {value} b $"))
    for value in names["unary"]:
        checks.append((f"一元 {value}", "unary", f"$ {value}(x) $"))
    for value in names["binary"]:
        checks.append((f"二元 {value}", "binary", f"$ {value}(a, b) $"))
    for value in names["annotated"]:
        checks.append((f"注记 {value}", "annotated", f"$ {value}(x, n) $"))
    for value in names["blackboard"]:
        checks.append((f"空心 {value}", "blackboard", f"$ a {value} b $"))
    for value in names["phantom"]:
        # `\phantom` 产出的是一段"数学模式里的代码表达式"，形状与前几类都不同
        checks.append((f"折叠 {value}", "phantom", "$ #hide($ x $) $"))
    # 数学模式里的代码表达式：`#h(1cm)` 里的 `cm` 是长度单位，不带 `#` 会变变量
    checks.append(("代码表达式 #h(1cm)", "code", "$ a #h(1cm) b $"))
    checks.append(("长度单位 0.2em", "code", "$ a #h(0.2em) b $"))
    # 空心字母的兜底：`\mathbb{A}` 走 `bb(A)`、`\mathbb{AB}` 走 `bb(AB)`。
    # 短名表（`MATH_BLACKBOARD`）之外的字母全落在这一条上，所以它必须被跑到 ——
    # 表里那八个短名有各自的一格，兜底路径却只有这一格。
    checks.append(("空心兜底 bb(A)", "blackboard", "$ a bb(A) b $"))
    checks.append(('空心兜底 bb("AB")', "blackboard", '$ a bb("AB") b $'))
    # 两处"实参是**字符串字面量**"的形式（`\text{}` 与 `\operatorname{}`）：
    # 它们产出的不是命令名而是一段带引号的文本，编译不过的错法与前几类不同。
    checks.append(('文本实参 "abc"', "textual", '$ a "abc" b $'))
    checks.append(('算符 op("argmax")', "op", '$ a op("argmax") b $'))

    result: dict[str, list[dict]] = {"ok": [], "bad": []}
    for label, kind, source in checks:
        ok, err, _ = t.compile(source + "\n")
        entry = {"label": label, "kind": kind, "source": source, "err": err}
        result["ok" if ok else "bad"].append(entry)
    return result


def probe_markup(t: Typst) -> dict[str, list[dict]]:
    """每一格：编译得过吗？渲染出来的字是不是我们想要的那些？"""
    result: dict[str, list[dict]] = {"ok": [], "bad": []}
    for label, source, want, avoid in MARKUP_SHAPES:
        ok, err, body = t.compile(source)
        text = text_of(body) if ok else ""
        missing = [w for w in want if w not in text]
        present = [a for a in avoid if a in text]
        entry = {
            "label": label,
            "source": source,
            "err": err,
            "text": text,
            "missing": missing,
            "unwanted": present,
        }
        result["ok" if ok and not missing and not present else "bad"].append(entry)
    return result


def probe_documents(t: Typst) -> dict[str, list[dict]]:
    """把语料整条走一遍管线（Markdown → 渲染树 → Typst 源码），再交给真二进制。"""
    raw = subprocess.run(
        ["node", "-e", EXPORT_NODE_EXPRS], cwd=REPO_ROOT, capture_output=True, text=True
    )
    if raw.returncode != 0:
        print(f"::error::跑不通导出管线：{raw.stderr.strip()[:600]}")
        raise SystemExit(1)
    sources = json.loads(raw.stdout)

    result: dict[str, list[dict]] = {"ok": [], "bad": []}
    for name, source in sources.items():
        ok, err, _ = t.compile(source)
        entry = {"name": name, "err": err}
        result["ok" if ok else "bad"].append(entry)
    return result


# ────────────────────────────────────────────────────────────────────────────
# 模板与版式（T11c）
# ────────────────────────────────────────────────────────────────────────────
#
# 这一段的判据**不能走 HTML 输出**（本文件上面那些探针走的就是它）。实测三件事：
#
#   * HTML 产物里**没有**页眉 / 页脚 / 页码 —— 一个字都不发射；
#   * HTML 产物**不发射** `font-family`，所以字体有没有生效在那里看不见；
#   * 官方在产物里自曝 `html export is under active development and incomplete`。
#
# 而模板这一层要验的恰好就是分页与字体。所以这里走 **PDF + pypdf**。

try:  # pypdf 只在模板这一段用得到，所以放在这里而不是文件顶。
    from pypdf import PdfReader  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover - 由 probe_templates 转成退出码 2
    PdfReader = None  # type: ignore[assignment]

#: 随包中文字体落位（由 `tools/subset-fonts.py` 从上游生成）。
FONT_DIR = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "fonts"

#: 真产物那一组的输入：一段能撑出多页的 Markdown（40 行的表 + 两章正文）。
TEMPLATE_NODE_EXPRS = """
import { renderDocument } from './packages/md-render/src/index.ts';
import { exportTypst, LAYOUT_IDS } from './packages/md-export/src/index.ts';
const rows = Array.from({ length: 40 }, (_, i) => `| ${i + 1} | 第 ${i + 1} 行 |`).join('\\n');
const md = [
  '# 第一章 概述',
  '',
  '这是一段中文正文，用来验证分页、页眉与页码是否落在该在的位置上。',
  '',
  '# 第二章 表格',
  '',
  '| 序号 | 说明 |',
  '| --- | --- |',
  rows,
  '',
].join('\\n');
const out = {};
for (const tier of ['good', 'fine']) {
  for (const layout of LAYOUT_IDS) {
    out[tier + '/' + layout] = exportTypst(renderDocument(md).nodes, {
      tier,
      layout,
      template: {
        title: '季度技术报告',
        subtitle: '三档模板与四种版式',
        author: 'MarkdownBuddy',
        date: '2026-09-20',
      },
    }).source;
  }
}
console.log(JSON.stringify(out));
"""

#: 表格行会不会被拦腰切开的探针源。
#:
#: 构造的关键：单元格里放一个**固定高度的 `#block`**，行号在它前面、尾部标记在它
#: 里面。若这一行被从中间切开，行号会留在上一页、尾部标记掉到下一页 ——
#: 于是"同一个行号出现在两页"就是铁证。
def table_source(seal: bool, rows: int = 20, wrap_whole: bool = False) -> str:
    body = "".join(
        f"  [行号{i}\\ #block(height: 1.2cm, width: 100%)[尾部标记{i}]], [值{i}],\n"
        for i in range(1, rows + 1)
    )
    rule = "#show table.cell: it => block(breakable: false, it)\n" if seal else ""
    table = (
        '#table(\n  columns: 2,\n  table.header([列A], [列B]),\n'
        "  stroke: 0.5pt,\n" + body + ")\n"
    )
    if wrap_whole:
        table = "#block(breakable: false)[\n" + table + "]\n"
    return '#set page(paper: "a4")\n' + rule + table


def torn_rows(pages: list[str]) -> list[str]:
    """行号与尾部标记落在不同页的行 —— 也就是被拦腰切开的那些。"""
    head: dict[str, int] = {}
    tail: dict[str, int] = {}
    for index, text in enumerate(pages, 1):
        for n in set(re.findall(r"行号\s*(\d+)", text)):
            head.setdefault(n, index)
        for n in set(re.findall(r"尾部标记\s*(\d+)", text)):
            tail.setdefault(n, index)
    return sorted((n for n in head if n in tail and head[n] != tail[n]), key=int)


def page_numbers(pages: list[str]) -> list[str]:
    """逐页抽出"独占一行的数字" —— 也就是页脚里的页码。"""
    out: list[str] = []
    for text in pages:
        found = re.findall(r"^\s*(\d+)\s*$", text, re.M)
        out.append(found[0] if found else "")
    return out


def probe_templates(t: Typst) -> dict[str, list[dict]]:
    """模板那一层的判据：先验上游行为，再验我们自己的真产物。"""
    if PdfReader is None:
        print(
            "::error::模板探针需要 pypdf（PDF 是唯一能验分页与字体的出口）。\n"
            "  没有它就**不许算通过** —— HTML 输出里没有页眉页脚页码，也不发射 font-family。\n"
            "  装法：<venv>/bin/python -m pip install pypdf"
        )
        raise SystemExit(2)

    result: dict[str, list[dict]] = {"ok": [], "bad": []}

    def record(label: str, passed: bool, detail: str) -> None:
        result["ok" if passed else "bad"].append({"label": label, "detail": detail})

    # ── 上游行为：表格行 ───────────────────────────────────────────────────
    ok, err, pages, _ = t.pdf(table_source(seal=False))
    torn = torn_rows(pages)
    record(
        "表格行 · 不封（对照：证明这个探针抓得到）",
        ok and len(torn) > 0,
        f"页数 {len(pages)}；被切开 {torn}；{err}",
    )

    ok, err, pages, _ = t.pdf(table_source(seal=True))
    torn = torn_rows(pages)
    record(
        "表格行 · #show table.cell 封一层 ⇒ 不再被切开",
        ok and not torn,
        f"页数 {len(pages)}；被切开 {torn}；{err}",
    )

    ok, _, pages, _ = t.pdf(table_source(seal=False, wrap_whole=True))
    record(
        "表格行 · 整表包 #block(breakable: false)（陷阱：内容溢出被裁）",
        ok and len(pages) == 1,
        f"20 行塌成 {len(pages)} 页（期望 1 —— 说明内容溢出了纸面，编译却仍然成功）",
    )

    ok, err, _, _ = t.pdf('#table(columns: 2, breakable: false, [a], [b])\n')
    record(
        "table 没有 `breakable` 参数（试过就知道，别照别的引擎的习惯写）",
        not ok and "breakable" in err,
        err or "居然编译过了",
    )

    # ── 上游行为：页码 ─────────────────────────────────────────────────────
    body = "正文一。\n" * 90
    ok, _, pages, _ = t.pdf("#set page(footer: [#counter(page)])\n" + body)
    text = "".join(pages)
    record(
        "页码 · 裸 `#counter(page)` 渲染成**字面量**（不是数字）",
        ok and "counter(page)" in text and not page_numbers(pages)[0],
        f"页脚抽出 {page_numbers(pages)}；文本里有 `counter(page)`：{'counter(page)' in text}",
    )

    ok, _, pages, _ = t.pdf(
        "#set page(footer: context { align(center)[#counter(page).display()] })\n" + body
    )
    record(
        "页码 · `context { … .display() }` 才渲染成数字",
        ok and page_numbers(pages)[0] == "1",
        f"页脚抽出 {page_numbers(pages)}",
    )

    # ── 上游行为：封面 / 页眉 / 页码从 1 起 ────────────────────────────────
    cover_src = (
        "#set page(paper: \"a4\", numbering: \"1\",\n"
        "  header: context {\n"
        "    if counter(page).get().first() > 1 [ 页眉在 ]\n"
        "  })\n"
        "#page(header: none, footer: none, numbering: none)[封面页]\n"
        "#counter(page).update(1)\n"
        "正文第一页。\n#pagebreak()\n正文第二页。\n"
    )
    ok, err, pages, _ = t.pdf(cover_src)
    record(
        "封面 · #page(header: none, …) 让封面那页没有页眉",
        ok and len(pages) >= 3 and "页眉在" not in pages[0] and "页眉在" in pages[1],
        f"页数 {len(pages)}；p1 有页眉：{'页眉在' in pages[0] if pages else '?'}；{err}",
    )
    nums = page_numbers(pages)
    record(
        "封面 · 正文页码从 1 重新数（封面那页没有页码）",
        ok and nums[0] == "" and nums[1] == "1" and nums[2] == "2",
        f"逐页页码 {nums}",
    )

    # ── 上游行为：页眉里的 counter 与页脚是不是同一个值 ───────────────────
    #
    # 这一格有**两个**结论，两个都进 facts：
    #
    #   ① 在 `context { … }` 里写，页眉与页脚拿到的是**同一个值**（这是模板的写法）；
    #   ② 把 `counter(page).display()` 放进 `#grid(…)` 的**参数位置**，它会丢掉
    #      上下文，给出一个固定值 —— 页眉与页脚就此对不上，而且**没有任何警告**。
    #
    # ② 是本项目踩过的坑（`template.ts` 的页眉故意不用 grid 布局，理由就在这儿）。
    header_src = (
        "#set page(paper: \"a4\", numbering: \"1\",\n"
        "  header: context { [眉#counter(page).display()] },\n"
        "  footer: context { align(center)[脚#counter(page).display()] })\n"
        "#counter(page).update(1)\n正文。\n#pagebreak()\n正文。\n"
    )
    ok, _, pages, _ = t.pdf(header_src)
    heads = [re.search(r"眉\s*(\d+)", p) for p in pages]
    feet = [re.search(r"脚\s*(\d+)", p) for p in pages]
    same = all(h and f and h.group(1) == f.group(1) for h, f in zip(heads, feet))
    record(
        "页眉 · 在 `context { … }` 里写，页眉与页脚拿到同一个页码（模板的写法）",
        ok and same,
        "逐页 眉=" + str([h.group(1) if h else "?" for h in heads])
        + " 脚=" + str([f.group(1) if f else "?" for f in feet]),
    )

    grid_src = (
        "#set page(paper: \"a4\", numbering: \"1\",\n"
        "  header: context { if counter(page).get().first() > 1 [眉#counter(page).display()] })\n"
        "#page(header: none, footer: none, numbering: none)[封面]\n"
        "#counter(page).update(1)\n正文。\n"
    )
    ok, _, pages, _ = t.pdf(grid_src)
    heads = [re.search(r"眉\s*(\d+)", p) for p in pages]
    feet = [page_numbers(p) for p in pages]
    differs = any(
        h and f and h.group(1) != f for h, f in zip(heads, feet)
    )
    record(
        "页眉 · 陷阱：自动页脚（`numbering`）与手动 `counter` 有偏移 ⇒ 页眉里别放页码",
        ok and differs,
        "逐页 眉=" + str([h.group(1) if h else "?" for h in heads])
        + " 脚=" + str(feet),
    )

    # ── 上游行为：版式用到的几个开关 ───────────────────────────────────────
    for label, source in [
        ("底色 · #set page(fill: rgb(\"#f7f3ea\"))", '#set page(fill: rgb("#f7f3ea"))\n正文\n'),
        ("等宽数字 · #set text(features: (\"tnum\",))", '#set text(features: ("tnum",))\n1234567890\n'),
        (
            "段首缩进 · #set par(first-line-indent: (amount: 2em, all: true))",
            "#set par(first-line-indent: (amount: 2em, all: true))\n第一段。\n\n第二段。\n",
        ),
        ("目录 · #outline(title: [目录], indent: auto)", "#outline(title: [目录], indent: auto)\n= 一节\n正文\n"),
        ("标题编号 · #set heading(numbering: \"1.1\")", '#set heading(numbering: "1.1")\n= 一节\n正文\n'),
    ]:
        ok, err, pages, _ = t.pdf(source)
        record(label, ok, err or "编译通过")

    ok, _, pages, _ = t.pdf("#outline(title: [目录], indent: auto)\n= 一节\n正文\n")
    record(
        "目录 · 渲染出来的是一段有内容的目录（不是空块）",
        ok and any("目录" in p for p in pages),
        f"页数 {len(pages)}",
    )

    # ── 上游行为：字体 ─────────────────────────────────────────────────────
    #
    # 这一格是"中文 PDF 没有豆腐块"这条验收**唯一**能自动守的点。实测：
    # 字体名不存在时 Typst 只打一行 `warning: unknown font family`、**退出码 0**、
    # PDF 照常产出、中文照常抽得出来（系统拿别的字体兜了底）。
    # 也就是说 **"抽到了中文"证明不了字体对** —— 只有 PDF 里嵌入的字体名能证明。
    ok, err, pages, fonts = t.pdf('#set text(font: ("NoSuchFontFamilyXYZ",), size: 12pt)\n这是一段中文。\n')
    embedded = " ".join(name for page in fonts for name in page)
    record(
        "字体 · 字体名不存在时只有 warning、退出码仍是 0、文本照抽（静默回退）",
        ok and "unknown font family" in err and "这是一段中文" in "".join(pages),
        f"退出码 0：{ok}；warning：{err or '(无)'}；嵌入 {embedded}",
    )

    if FONT_DIR.is_dir():
        # ⚠️ `#set text(font: …)` 要的是**字体族名**（`Noto Serif SC`），不是文件名
        # （`NotoSerifSC-Regular.otf`）。传文件名**不会有任何报错** —— 只打一行
        # `unknown font family: notoserifsc-regular.otf`，然后系统拿别的字体兜底，
        # 中文照样抽得出来。这一格就是靠 PDF 里的 `/BaseFont` 把那种情况抓出来。
        ok, err, pages, fonts = t.pdf(
            '#set text(font: ("Noto Serif SC", "Noto Sans SC"), size: 12pt)\n'
            "这是一段中文。\n",
            extra=["--font-path", str(FONT_DIR)],
        )
        embedded = " ".join(name for page in fonts for name in page)
        record(
            "字体 · 随包字体真的被嵌入（判据是 PDF 里的 /BaseFont，不是「抽到了中文」）",
            ok and "Noto" in embedded,
            f"嵌入 {embedded}；{err}",
        )
    else:
        record(
            f"字体 · 随包字体目录存在（{FONT_DIR.relative_to(REPO_ROOT)}）",
            False,
            "目录不在 —— 跑 tools/subset-fonts.py 生成，或确认它没被 .gitignore 挡住",
        )

    # ── 上游行为：行距公式 ─────────────────────────────────────────────────
    #
    # §5.3 说的"行高 1.8"是 CSS 语义；Typst 的 `par.leading` 是**行间额外间距**。
    # 两者的关系不是"乘以某个系数"，而是 `行距 = 自然行高 + leading`，
    # 而自然行高**随字体变**。所以 `layout.ts` 里存的是 leading 本身。
    leading_src = (
        "#set text(size: 11pt)\n"
        "#set par(leading: 0.75em)\n"
        "#context {\n"
        "  let one = measure(block(width: 300pt)[甲]).height\n"
        "  let two = measure(block(width: 300pt)[甲#linebreak()乙]).height\n"
        "  [diff=#((two - one).pt())]\n"
        "}\n"
    )
    ok, err, pages, _ = t.pdf(leading_src)
    match = re.search(r"diff=([\d.]+)", "".join(pages))
    detail = "量不到 diff" if not match else f"leading 0.75em + 11pt 字号 ⇒ 行距 {match.group(1)}pt"
    record("行距 · 实测 `行距 = 自然行高 + leading`", ok and match is not None, f"{detail}；{err}")

    # ── 上游行为：段距取代行距 ─────────────────────────────────────────────
    #
    # `par.spacing` 在段落边界上**取代** leading，不是加在它上面。所以令牌里的
    # "段距 0"（靠缩进分段）不能直接填 `spacing: 0em` —— 那会让相邻两段叠在一起，
    # 编译、分页、导出全绿。`template.ts` 的 `parSpacingEm` 就是靠这两格才敢写成
    # `leading + 段距`。
    def para_minus_lines(spacing: str) -> float | None:
        src = (
            "#set text(size: 11pt)\n"
            f"#set par(leading: 0.8em, spacing: {spacing})\n"
            "#context {\n"
            "  let lines = measure(block(width: 300pt)[甲#linebreak()乙]).height\n"
            "  let paras = measure(block(width: 300pt)[甲\n\n乙]).height\n"
            "  [diff=#((paras - lines).pt())]\n"
            "}\n"
        )
        ok, _err, pages, _ = t.pdf(src)
        found = re.search(r"diff=([−-]?[\d.]+)", "".join(pages)) if ok else None
        return None if found is None else float(found.group(1).replace("−", "-"))

    zero = para_minus_lines("0em")
    same = para_minus_lines("0.8em")
    record(
        "段距 · 陷阱：`spacing: 0em` 让相邻两段**叠在一起**（段间比行间还近）",
        zero is not None and zero < -1,
        f"两段 − 两行 = {zero}pt",
    )
    record(
        "段距 · `spacing` 取代 leading：`spacing = leading` 时段间与行间同距",
        same is not None and abs(same) < 0.01,
        f"两段 − 两行 = {same}pt",
    )

    # ── 上游行为：列表项里的段落分隔（T11g）─────────────────────────────────
    #
    # `renderListItem` 曾把后续块用单换行接上 —— Typst 里单换行等价于空格，
    # 第二段直接排在第一段**同一行**（编译、分页、导出全绿）。这三格钉住正确
    # 形态：空行 + 缩进到内容列才是项内新段落；缩进不能省（省了段落逃出列表项，
    # 有序列表断成两截重新编号）。量法走 PDF 坐标 —— `measure()` 那种手法对列表
    # **不适用**：代码模式内容块会规范化缩进，续行语义跟着变（实测与真 PDF 矛盾）。
    list_pre = "#set text(size: 11pt)\n#set par(leading: 0.8em, spacing: 1.7em)\n"

    def pos_of(lines: list[tuple[str, float, float]]) -> dict[str, tuple[float, float]]:
        return {text: (x, y) for text, x, y in lines}

    ok, lines = t.pdf_lines(list_pre + "- 甲段\n  乙段\n")
    pos = pos_of(lines)
    merged = (
        ok and "甲段" in pos and "乙段" in pos
        and abs(pos["甲段"][1] - pos["乙段"][1]) < 0.01
        and pos["乙段"][0] > pos["甲段"][0]
    )
    record(
        "列表 · 陷阱：单换行把第二段并进第一段那一行（不是新段落）",
        merged,
        f"甲段={pos.get('甲段')} 乙段={pos.get('乙段')}（同 y 且乙在甲右边 ⇒ 并成一行）",
    )

    ok, lines = t.pdf_lines(list_pre + "- 甲段\n\n  乙段\n")
    pos = pos_of(lines)
    ok_ref, ref_lines = t.pdf_lines(list_pre + "甲段\n\n乙段\n")
    ref = pos_of(ref_lines)
    list_gap = pos["甲段"][1] - pos["乙段"][1] if "甲段" in pos and "乙段" in pos else None
    ref_gap = ref["甲段"][1] - ref["乙段"][1] if "甲段" in ref and "乙段" in ref else None
    separated = (
        ok and ok_ref and list_gap is not None and ref_gap is not None
        and abs(list_gap - ref_gap) < 0.01
        and pos["乙段"][0] == pos["甲段"][0]  # 仍在内容列（没逃出列表项）
    )
    record(
        "列表 · 空行 + 缩进到内容列 ⇒ 项内新段落（段距与顶级段落一致）",
        separated,
        f"项内段距={list_gap}pt 顶级段距={ref_gap}pt；乙段 x={pos.get('乙段', ('?',))[0]}"
        f" 甲段 x={pos.get('甲段', ('?',))[0]}",
    )

    ok, lines = t.pdf_lines(list_pre + "+ 甲段\n\n乙段\n+ 丙段\n")
    numbers = [text for text, _, _ in lines if re.fullmatch(r"\d+\.", text)]
    record(
        "列表 · 陷阱：空行不缩进 ⇒ 段落逃出列表项（有序列表断成两截重新编号）",
        ok and numbers == ["1.", "1."],
        f"编号={numbers}（期望两个 1. —— 列表断了；缩进 kept 时是 1. 2.）",
    )

    # ── 上游行为：列表项段落豁免首行缩进（T11h）─────────────────────────────
    #
    # 论文档的 first-line-indent (all: true) 会落到列表项续段上（T11g 把第二段修成
    # 真段落后才显形）。CSS 出口给 li > p 设了 text-indent: 0，Typst 出口用
    # `#show list.item` 豁免（template.ts 的 LIST_INDENT_GUARD）。这一格证明该 show rule
    # 对 markup 列表（`- …`）生效：续段回到内容列（不缩进），正文段落仍缩进 2em。
    indent_pre = (
        "#set text(size: 11pt)\n"
        "#set par(first-line-indent: (amount: 2em, all: true), leading: 0.8em, spacing: 1.5em)\n"
        "#show list.item: it => { set par(first-line-indent: 0em); it }\n"
    )
    ok, lines = t.pdf_lines(indent_pre + "正文段落\n\n- 列表首段\n\n  列表续段\n")
    pos = pos_of(lines)
    exempt = (
        ok and "列表首段" in pos and "列表续段" in pos and "正文段落" in pos
        and abs(pos["列表首段"][0] - pos["列表续段"][0]) < 0.01  # 续段不缩进
        and pos["正文段落"][0] > pos["列表首段"][0] + 1  # 正文仍缩进
    )
    record(
        "列表缩进 · #show list.item 豁免首行缩进（续段不缩、正文仍缩）",
        exempt,
        f"列表首段 x={pos.get('列表首段')} 续段 x={pos.get('列表续段')} 正文 x={pos.get('正文段落')}",
    )

    # ── 上游行为：围栏代码块不被拦腰切开（T11i）─────────────────────────────
    #
    # `typst.ts` 把代码块渲染成 `#raw("…", block: true)`，而它**默认可以跨页**：
    # 把一段 30 行代码推到页边界附近，首行留在上一页、其余掉到下一页。template.ts 的
    # CODE_BLOCK_GUARD（`#show raw.where(block: true): it => block(breakable: false, it)`）
    # 把整块封住。这两格走 **PDF 逐页文本**（看 LINE01 / LINE30 落在哪页）——
    # 跨页与否在单页坐标里看不见。填充档扫 8–18 而不押单一边界落点（边界随字体微调漂）。
    code_pre = '#set page(paper: "a4", margin: 2cm)\n#set text(size: 11pt)\n'
    code_lines = "\n".join(f"LINE{i:02d} xxxxxxxx yyyyyyyy zzzzzzzz" for i in range(1, 31))

    def code_split_fillers(guard: bool) -> list[int]:
        fillers = []
        for n in range(8, 19):
            filler = "\n\n".join(
                f"Filler {i}. " + "push the code block toward the page boundary. " * 3
                for i in range(n)
            )
            show = "#show raw.where(block: true): it => block(breakable: false, it)\n" if guard else ""
            ok, _err, pages, _fonts = t.pdf(
                code_pre + show + filler + f'\n\n#raw("{code_lines}", block: true)\n'
            )
            first = next((i for i, txt in enumerate(pages) if "LINE01" in txt), None)
            last = next((i for i, txt in enumerate(pages) if "LINE30" in txt), None)
            if ok and first is not None and last is not None and first != last:
                fillers.append(n)
        return fillers

    bad_fillers = code_split_fillers(False)
    record(
        "代码块 · 陷阱：#raw(block: true) 默认可跨页（首行与末行落在两页）",
        len(bad_fillers) > 0,
        f"无守卫观察到切开的填充档={bad_fillers}（期望非空）",
    )
    good_fillers = code_split_fillers(True)
    record(
        "代码块 · #show raw.where(block: true) 封 breakable: false ⇒ 整块不跨页",
        len(good_fillers) == 0,
        f"有守卫观察到切开的填充档={good_fillers}（期望空）",
    )

    # ── 我们自己的真产物：2 档 × 4 版式 ────────────────────────────────────
    raw = subprocess.run(
        ["node", "-e", TEMPLATE_NODE_EXPRS], cwd=REPO_ROOT, capture_output=True, text=True
    )
    if raw.returncode != 0:
        print(f"::error::跑不通模板生成：{raw.stderr.strip()[:600]}")
        raise SystemExit(1)

    for name, source in json.loads(raw.stdout).items():
        tier, _layout = name.split("/")
        ok, err, pages, fonts = t.pdf(source, extra=["--font-path", str(FONT_DIR)])
        text = "".join(pages)
        embedded = " ".join(n for page in fonts for n in page)
        nums = page_numbers(pages)

        problems: list[str] = []
        if not ok:
            problems.append(f"编译失败：{err}")
        if "Noto" not in embedded:
            problems.append(f"随包字体没被嵌入（实际 {embedded}）")
        if tier == "good":
            # 好档**没有**封面、也没有页眉 ⇒ 标题根本不该出现在产物里。
            # 它靠 `template` 那几项元信息进不去（`buildPreamble` 只在精档读它们）。
            if "季度技术报告" in text:
                problems.append("好档的产物里有封面标题（不该有 —— 好档没有封面）")
            if pages and "第一章" not in pages[0]:
                problems.append("好档的第 1 页不是正文（是不是误加了封面？）")
            if nums and nums[0] != "1":
                problems.append(f"好档第 1 页的页码是 {nums[0]!r}，期望 '1'")
        else:
            # 精档：封面占第 1 页（标题在、正文不在、没有页眉），正文从第 2 页起。
            if "季度技术报告" not in text:
                problems.append("精档的产物里没有封面标题")
            if pages and "第一章" in pages[0]:
                problems.append("精档的第 1 页是正文（封面没生成？）")
            if len(pages) < 2 or "第一章" not in pages[1]:
                problems.append("精档第 2 页没看到正文")
            if len(nums) > 1 and nums[1] != "1":
                problems.append(f"精档正文第 1 页的页码是 {nums[1]!r}，期望 '1'")

        record(f"真产物 · {name}", not problems, "；".join(problems) or f"{len(pages)} 页，页码 {nums}")

    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--typst", default=None, help="typst 可执行文件路径")
    parser.add_argument("--write", action="store_true", help="把结果写进 typst-facts.json")
    parser.add_argument("--escape-only", action="store_true")
    args = parser.parse_args()

    binary = find_typst(args.typst)
    if binary is None:
        print(
            "::error::找不到 typst 可执行文件。\n"
            "  这条判据需要一个真的二进制 —— 没有它就**不许算通过**。\n"
            "  取法：https://github.com/typst/typst/releases （单文件，解出来直接用）\n"
            "  然后 python3 tools/probe-typst.py --typst=/path/to/typst"
        )
        return 2

    version = subprocess.run(
        [binary, "--version"], capture_output=True, text=True
    ).stdout.strip()

    with tempfile.TemporaryDirectory(prefix="typst-probe-") as tmp:
        work = Path(tmp)
        # 图块那几格要真能解码，所以在编译目录里放一张 1×1 的 PNG。
        (work / "dot.png").write_bytes(DOT_PNG)
        t = Typst(binary, work)
        escape = probe_escape(t)
        if args.escape_only:
            math = markup = documents = templates = None
        else:
            math = probe_math(t)
            markup = probe_markup(t)
            documents = probe_documents(t)
            templates = probe_templates(t)

    must = [c for c, r in escape.items() if not r["bare_is_safe"]]
    harmless = [c for c, r in escape.items() if r["bare_is_safe"]]
    esc_fail = [c for c, r in escape.items() if not r["escaped_renders"]]

    print(f"Typst: {version}")
    print(f"转义：候选 {len(escape)} 格 · 必须转义 {len(must)} · 裸用无害 {len(harmless)}"
          f" · 转义还原失败 {len(esc_fail)}")
    print(f"  必须转义：{''.join(must)}")
    print(f"  裸用无害：{''.join(harmless)}")
    if esc_fail:
        print(f"  ⚠️ 转义还原失败：{esc_fail}")

    if math is not None:
        print(f"数学：检查 {len(math['ok']) + len(math['bad'])} 条 · 通过 {len(math['ok'])}"
              f" · 不通过 {len(math['bad'])}")
        for entry in math["bad"]:
            print(f"  ⚠️ {entry['label']}  {entry['source']}  → {entry['err']}")

    if markup is not None:
        print(f"标记形态：检查 {len(markup['ok']) + len(markup['bad'])} 格 · 通过 {len(markup['ok'])}"
              f" · 不通过 {len(markup['bad'])}")
        for entry in markup["bad"]:
            why = entry["err"] or (
                f"缺 {entry['missing']} / 多了 {entry['unwanted']}（实际文本 {entry['text']!r}）"
            )
            print(f"  ⚠️ {entry['label']}  {entry['source']!r}  → {why}")

    if documents is not None:
        print(f"语料端到端：检查 {len(documents['ok']) + len(documents['bad'])} 篇"
              f" · 编译通过 {len(documents['ok'])} · 不通过 {len(documents['bad'])}")
        for entry in documents["bad"]:
            print(f"  ⚠️ {entry['name']}  → {entry['err']}")

    if templates is not None:
        print(f"模板与版式：检查 {len(templates['ok']) + len(templates['bad'])} 格"
              f" · 通过 {len(templates['ok'])} · 不通过 {len(templates['bad'])}")
        for entry in templates["bad"]:
            print(f"  ⚠️ {entry['label']}  → {entry['detail']}")

    if args.write:
        facts = {
            "_note": "本文件由 tools/probe-typst.py --write 生成，是 escape.ts / math.ts 两张表、typst.ts 产物形态、以及 template.ts + layout.ts 那一层（`templates` 段）的事实来源。改代码里的表或产物形状之前先重跑探针。",
            "typstVersion": version,
            "escape": {
                "mustEscape": must,
                "harmless": harmless,
                "escapedRenders": not esc_fail,
            },
            "math": None
            if math is None
            else {"ok": [e["label"] for e in math["ok"]], "bad": math["bad"]},
            "markup": None
            if markup is None
            else {
                "ok": [e["label"] for e in markup["ok"]],
                "bad": markup["bad"],
            },
            "documents": None
            if documents is None
            else {
                "ok": [e["name"] for e in documents["ok"]],
                "bad": documents["bad"],
            },
            "templates": None
            if templates is None
            else {
                "ok": [e["label"] for e in templates["ok"]],
                "bad": templates["bad"],
            },
        }
        FACTS_PATH.write_text(
            json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"已写入 {FACTS_PATH.relative_to(REPO_ROOT)}")

    clean = (
        not esc_fail
        and all(
            section is None or not section["bad"]
            for section in (math, markup, documents, templates)
        )
    )
    return 0 if clean else 1


if __name__ == "__main__":
    sys.exit(main())
