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
            math = markup = documents = None
        else:
            math = probe_math(t)
            markup = probe_markup(t)
            documents = probe_documents(t)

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

    if args.write:
        facts = {
            "_note": "本文件由 tools/probe-typst.py --write 生成，是 escape.ts / math.ts 两张表以及 typst.ts 产物形态的事实来源。改代码里的表或产物形状之前先重跑探针。",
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
        }
        FACTS_PATH.write_text(
            json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"已写入 {FACTS_PATH.relative_to(REPO_ROOT)}")

    clean = (
        not esc_fail
        and all(section is None or not section["bad"] for section in (math, markup, documents))
    )
    return 0 if clean else 1


if __name__ == "__main__":
    sys.exit(main())
