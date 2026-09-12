#!/usr/bin/env python3
"""生成 round-trip 语料库。

## 为什么用生成器而不是直接提交一堆文件

语料里有 GBK / GB18030 / Big5 / UTF-16 这些**非 UTF-8** 的文件。把它们作为
二进制 blob 提交进仓库，有几个问题：

* 没人能在 code review 里看懂一个 GBK 文件被改了什么
* 换台机器想确认"这份语料到底是什么内容"需要额外的解码步骤
* 想加一个新变体（比如"GBK + 混合行尾"），只能手工造文件

所以语料由这份脚本**确定性**地生成：内容是普通 Python 字符串，编码与行尾
是显式参数，生成结果可复现。清单 `corpus.json` 也由脚本一并写出，
因此**清单永远不可能和文件对不上**。

## 每个变体都在考什么

| 文件 | 考的是 |
|---|---|
| `lf-utf8.md` | 最常见的情况：LF + UTF-8，作为基准 |
| `crlf-utf8.md` | Windows 主战场。写回时 CRLF 必须逐行还在 |
| `cr-utf8.md` | classic Mac 行尾。少见但**存在**，不能崩 |
| `mixed-eol-utf8.md` | 合并冲突后的典型样貌。必须逐行保留，**不许统一** |
| `bom-lf-utf8.md` / `bom-crlf-utf8.md` | BOM 必须原样写回，且不许进入正文 |
| `utf16le-bom-crlf.md` / `utf16be-bom-lf.md` | UTF-16 带 BOM：字节序确定，可以安全自动保存 |
| `gbk-crlf.md` | 传统编码 + Windows 行尾。自动保存必须被关闭 |
| `gb18030-lf.md` | GBK 的超集，覆盖四字节区 |
| `big5-lf.md` | 繁体，另一套传统编码 |
| `no-trailing-newline.md` | 结尾没换行。**不能被"顺手补一个"** |
| `long-lines.md` | 超长行（压测） |
| `empty.md` | 0 字节。最容易被边界判断漏掉的一种 |
| `only-newlines.md` | 只有换行，没有内容 |
| `tabs-and-trailing-ws.md` | Tab 缩进 + 行尾空格 + 两个空格造成的硬换行 |
| `reference-links.md` | 引用式链接定义块（解析器迁移时最容易出问题的一块） |

用法：

    python3 tools/gen-roundtrip-corpus.py

## 内容结构

正文刻意堆齐了实施方案 §6.2 点名要覆盖的语法：表格、嵌套列表、围栏代码块、
数学公式、行内 HTML、引用式链接。这样"能往返"就不只是"能往返一段散文"。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Final

REPO_ROOT: Final = Path(__file__).resolve().parent.parent
CORPUS_DIR: Final = REPO_ROOT / "tests" / "roundtrip" / "corpus"
MANIFEST: Final = REPO_ROOT / "tests" / "roundtrip" / "corpus.json"

CRLF: Final = "\r\n"
LF: Final = "\n"
CR: Final = "\r"

BOM_UTF8: Final = b"\xef\xbb\xbf"
BOM_UTF16_LE: Final = b"\xff\xfe"
BOM_UTF16_BE: Final = b"\xfe\xff"


def body_simplified() -> list[str]:
    """简体正文。GBK / GB18030 都能完整表示。"""
    return [
        "# 往返语料 · 简体",
        "",
        "这份文件的每一个字节都必须在保存后原样还在。",
        "",
        "## 表格",
        "",
        "| 名称 | 数量 | 说明 |",
        "| :--- | ---: | :--- |",
        "| 甲 | 12 | 第一项 |",
        "| 乙 | 7 | 第二项 |",
        "| 丙 | 128 | 第三项 |",
        "",
        "## 嵌套列表",
        "",
        "- 第一层 A",
        "  - 第二层 A-1",
        "    - 第三层 A-1-a",
        "  - 第二层 A-2",
        "- 第一层 B",
        "",
        "1. 有序第一",
        "2. 有序第二",
        "   1. 嵌套有序",
        "",
        "## 围栏代码块",
        "",
        "```rust",
        "fn main() {",
        '    println!("行尾与缩进都不能变");',
        "}",
        "```",
        "",
        "## 数学公式",
        "",
        "行内公式 $E = mc^2$ 与块级公式：",
        "",
        "$$",
        r"\int_0^\infty e^{-x^2}\,\mathrm{d}x = \frac{\sqrt{\pi}}{2}",
        "$$",
        "",
        "## 行内 HTML",
        "",
        "这一段里有 <kbd>Ctrl</kbd> + <kbd>S</kbd>，还有 <!-- 一条注释 --> 注释。",
        "",
        "## 引用式链接",
        "",
        "见 [实施方案][plan] 与 [排版规范][spec]。",
        "",
        "[plan]: ./docs/02-实施方案.md",
        "[spec]: https://example.com/spec \"规范原文\"",
        "",
        "## 引用块",
        "",
        "> 原始 Markdown 是唯一真源。",
        ">",
        "> 这一行前面有两个空格造成的硬换行。",
        "",
    ]


def body_traditional() -> list[str]:
    """繁體正文，供 Big5 使用。"""
    return [
        "# 往返語料 · 繁體",
        "",
        "這份檔案的每一個位元組都必須在儲存後原樣還在。",
        "",
        "## 表格",
        "",
        "| 名稱 | 數量 | 說明 |",
        "| :--- | ---: | :--- |",
        "| 甲 | 12 | 第一項 |",
        "| 乙 | 7 | 第二項 |",
        "",
        "## 巢狀清單",
        "",
        "- 第一層 A",
        "  - 第二層 A-1",
        "- 第一層 B",
        "",
        "## 引用區塊",
        "",
        "> 原始 Markdown 是唯一真源。",
        "",
    ]


def encode(text: str, encoding: str) -> bytes:
    return text.encode(encoding)


def build(
    lines: list[str],
    *,
    eol: str,
    encoding: str = "utf-8",
    bom: bytes = b"",
) -> bytes:
    """把行拼成指定行尾、指定编码的字节。"""
    return bom + encode(eol.join(lines), encoding)


def build_lines(rows: list[tuple[str, str]], *, encoding: str = "utf-8", bom: bytes = b"") -> bytes:
    """按**逐行**指定的行尾拼字节。

    混合行尾的语料只能这么造：`"\n".join` 表达不出"这一行 CRLF、那一行 LF"。
    最后一行给空行尾就是"结尾没有换行"。
    """
    return bom + encode("".join(f"{text}{eol}" for text, eol in rows), encoding)


def long_line(index: int, width: int = 4000) -> str:
    """造一条没有自然断点的超长行。"""
    head = f"第 {index} 段："
    filler = "这是一段很长的中文内容用来撑满一行并测试换行与滚动行为" * 8
    return head + filler[: width - len(head)]


def cases() -> list[tuple[str, bytes, dict[str, object]]]:
    """列出全部语料：(文件名, 字节, 清单条目)。"""
    simplified = body_simplified()
    traditional = body_traditional()

    # 长行语料复用同一份结构，只是把段落拉长。
    long_lines = ["# 超长行", ""]
    for index in range(1, 6):
        long_lines.append(long_line(index))
        long_lines.append("")

    return [
        (
            "lf-utf8.md",
            build(simplified, eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "crlf-utf8.md",
            build(simplified, eol=CRLF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "CRLF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "cr-utf8.md",
            build(simplified, eol=CR),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "CR", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "mixed-eol-utf8.md",
            # 故意让三种行尾交错：合并冲突后的真实样貌。
            # 9 处 CRLF / 1 处 LF / 1 处 CR → 主流是 CRLF，且必须被标记为 mixed。
            build_lines(
                [
                    ("# 混合行尾", CRLF),
                    ("", CRLF),
                    ("这一行的行尾是 CRLF。", CRLF),
                    ("这一行是 LF。", LF),
                    ("这一行是 CR。", CR),
                    ("又回到 CRLF。", CRLF),
                    ("", CRLF),
                    ("| 列 | 值 |", CRLF),
                    ("| --- | --- |", CRLF),
                    ("| 甲 | 1 |", CRLF),
                    ("", CRLF),
                ]
            ),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "CRLF", "mixed": True,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "bom-lf-utf8.md",
            build(simplified, eol=LF, bom=BOM_UTF8),
            {"encoding": "UTF-8 (BOM)", "legacy": False, "hasBom": True, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "bom-crlf-utf8.md",
            build(simplified, eol=CRLF, bom=BOM_UTF8),
            {"encoding": "UTF-8 (BOM)", "legacy": False, "hasBom": True, "eol": "CRLF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "utf16le-bom-crlf.md",
            build(simplified, eol=CRLF, encoding="utf-16-le", bom=BOM_UTF16_LE),
            {"encoding": "UTF-16LE", "legacy": False, "hasBom": True, "eol": "CRLF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "utf16be-bom-lf.md",
            build(simplified, eol=LF, encoding="utf-16-be", bom=BOM_UTF16_BE),
            {"encoding": "UTF-16BE", "legacy": False, "hasBom": True, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "gbk-crlf.md",
            build(simplified, eol=CRLF, encoding="gbk"),
            {"encoding": None, "legacy": True, "hasBom": False, "eol": "CRLF", "mixed": False,
             "lossless": True, "autoSaveAllowed": False},
        ),
        (
            "gb18030-lf.md",
            build(simplified, eol=LF, encoding="gb18030"),
            {"encoding": None, "legacy": True, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": False},
        ),
        (
            "big5-lf.md",
            build(traditional, eol=LF, encoding="big5"),
            {"encoding": None, "legacy": True, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": False},
        ),
        (
            "no-trailing-newline.md",
            # `"\n".join` 不会在末尾补换行，所以这正好就是"结尾没有换行"。
            build(["# 结尾没有换行", "", "最后一行后面什么都没有，保存后也不许被补上一个换行。"], eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "long-lines.md",
            build(long_lines, eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "empty.md",
            # 0 字节。最容易被边界判断漏掉的一种。
            build([], eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "only-newlines.md",
            build(["", "", ""], eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "tabs-and-trailing-ws.md",
            build(
                [
                    "# Tab 与行尾空白",
                    "",
                    "行尾有两个空格，它是一个硬换行。  ",
                    "这一行紧跟在硬换行之后。",
                    "",
                    "行尾有一个制表符\t",
                    "",
                    "\t制表符缩进的代码块。",
                    "\t第二行。",
                    "",
                    "  行首空格。",
                    "",
                    "行尾空格三个。   ",
                    "",
                ],
                eol=LF,
            ),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "reference-links.md",
            build(
                [
                    "# 引用式链接",
                    "",
                    "见 [实施方案][plan]、[排版规范][spec] 与 [行内式](./inline.md)。",
                    "",
                    "![图示][figure]",
                    "",
                    "[plan]: ./docs/02-实施方案.md \"实施方案\"",
                    "[spec]: https://example.com/spec",
                    "[figure]: ./img/diagram.png",
                    "",
                ],
                eol=LF,
            ),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
    ]


def main() -> int:
    CORPUS_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)

    # 先清掉旧产物，免得改了文件名之后仓库里留着孤儿文件，
    # 而清单已经不认识它们了（那会让测试静默少覆盖一批场景）。
    for stale in CORPUS_DIR.glob("*"):
        if stale.is_file():
            stale.unlink()

    entries: list[dict[str, object]] = []
    seen: set[str] = set()

    for name, data, expectation in cases():
        if name in seen:
            raise SystemExit(f"语料名重复：{name}（后面的会覆盖前面的）")
        seen.add(name)

        (CORPUS_DIR / name).write_bytes(data)
        entries.append({"name": name, "bytes": len(data), **expectation})

    entries.sort(key=lambda entry: str(entry["name"]))

    MANIFEST.write_text(
        json.dumps(
            {
                "_comment": "由 tools/gen-roundtrip-corpus.py 生成，请勿手改。",
                "cases": entries,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    print(f"生成 {len(entries)} 份语料 → {CORPUS_DIR.relative_to(REPO_ROOT)}")
    for entry in entries:
        print(f"  {entry['name']:<26} {entry['bytes']:>8} B  {entry['encoding'] or '(探测)'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
