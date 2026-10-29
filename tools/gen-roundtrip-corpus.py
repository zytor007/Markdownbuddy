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
| `global-state-lf.md` | **跨块状态**：同名标题的锚点去重 + 脚注首次引用顺序 + 引用定义集合（改一处、别处会不会跟着变） |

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


def body_table_ragged() -> list[str]:
    """一份**刻意排得不齐**的 GFM 表格。

    ## 为什么非要另造一份，正文里不是已经有表格了吗

    正文里那张表是**排齐**的（`| 甲 | 12 | 第一项 |`，管道符两侧各一个空格）。
    于是"重新对齐表格"这种写法作用在它上面**产出同样的字节** —— 逐字节门禁
    照样全绿，而门禁要守的那件事**根本没被考到**。这与 `long_line()` 那条
    教训同源：**语料本身必须真的具备它声称的那个性质**。

    ## 这份里每一处都是非规范写法

    * 管道符两侧空格数不一致（有的没有空格）
    * 分隔行的对齐冒号与空格都乱放（`|:--|:-:|  ---  |`）
    * 一格里带**转义的竖线** `\\|`
    * 有一行是**零宽格**（`| 丁 ||`，中间那格源码里没有位置）
    * 有一行表体比表头**宽**（参差）
    * 一格里有连续空格

    只要保存路径上有任何一处"顺手把表排齐"，字节就会变。
    """
    return [
        "# 表格 · 刻意排得不齐",
        "",
        "这张表故意不对齐：任何一处重新对齐都会改变字节。",
        "",
        "| 名称 |数量|  说明  |",
        "|:--|:-:|  ---  |",
        "| 甲 | 12 | 第一项 |",
        "| 乙 |7|第二项|",
        "| 丙 | 128 |含 \\| 转义的竖线|",
        "| 丁 ||",
        "| 己 | 99 |长备注占位|",
        "",
        "下面这张表体比表头宽：",
        "",
        "| a | b |",
        "|---|---|",
        "| 1 | 2 | 3 |",
        "",
        "结束。",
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


def body_annotated() -> list[str]:
    """带**行内批注**的正文（`docs/04` §3 T11e）。

    批注的持久化形态是"**紧跟锚点文本之后**的一条 HTML 注释"：

        被批注的文本<!-- 批注内容 -->

    这份语料刻意把**六种形状**都放进来，因为它们的处理路径各不相同：

    * **行内的**（注释夹在正文中间）—— 删掉之后两侧的空白**不许**被吃掉；
    * **段末的** —— 注释压在段落右端，暴露出来的尾空白要按 markdown 的规则收掉；
    * **标题里的** —— 它同时会污染标题锚点（`id`），是最容易漏的一处；
    * **列表项 / 引用块 / 表格单元格里的** —— 各走一条渲染路径
      （`hidden` 段落 / 嵌套块 / `inline` 分支）；
    * **未闭合的 `<!--`** —— 它**不是**注释，必须原样保留；
    * **代码块里的 `<!-- … -->`** —— 那是**内容**，一个字都不许动
      （渲染侧靠"围栏是单个 `fence` token"天然排除，不靠源码扫描）。

    这份语料是给 `md-fs` 的**往返**用的（逐字节存取一致）。
    渲染侧的判据不在这里，在 `packages/md-render/src/comment.test.ts` 与
    `apps/desktop/src/editor/annotation.test.ts`。
    """
    return [
        "# 带批注的正文",
        "",
        "行内的批注夹在正文中间<!-- 这一条两侧都是字 -->，删掉它两个空格都要留下。",
        "",
        "这一条的批注压在段末<!-- 尾空白要被吃掉 -->",
        "",
        "## 标题里的批注<!-- 锚点不许被污染 -->",
        "",
        "- 列表项里的批注<!-- 这一项要复核 -->",
        "",
        "> 引用块里的批注<!-- 引文有疑问 -->",
        "",
        "| 列 | 值 |",
        "| --- | --- |",
        "| 甲 | 12<!-- 数字要核 --> |",
        "",
        "未闭合的 `<!-- 不是注释` 必须原样保留：<!-- 未闭合",
        "",
        "代码块里的注释是内容，不许被动：",
        "",
        "```html",
        "<!-- 这是要展示的代码 -->",
        "```",
        "",
    ]


def body_global_state() -> list[str]:
    """**跨块状态**的正文（`docs/04` §3 T14 第五批）。

    这一份考的不是"能不能渲染"，而是**"改一处、别处会不会跟着变"**。
    它把 T14 里三样跨块输入中的两样从**合成用例**升到**语料级**：

    | 机制 | 在哪儿 | 改了会怎样 |
    |---|---|---|
    | **标题锚点去重** | 三个 `## 参数` | 第一个改名 ⇒ 后面两个的 `id` 从 `参数-1` / `参数-2` 变回 `参数` / `参数-1`，而它们**一个字都没改** |
    | **脚注首次引用顺序** | 先 `[^b]` 再 `[^a]`，定义却是 `a` 在前 | 调换引用顺序 ⇒ 正文里的数字 `1` / `2` **整个对调**，`href` / `id` 不变 |
    | **引用定义集合** | `[规格][spec]` / `[方案][plan]` | 改定义的地址 ⇒ 用到它的段落**字节不变、树变了** |

    三条的共同点是**症状静默**：没有任何一条会报错，只会"别处没跟着变"。
    `incremental/globals.test.ts` 的健全性判据在**这份语料**上跑的就是这件事 ——
    少了指纹里对应的那一样，反例会当场出现。

    ⚠️ 三个 `## 参数` 的正文刻意写成**三句不同的话**：如果写成一样，
    "第二段的 id 变了"与"第二段的内容没变"就分不开，判据会看起来绿、其实没钉住。
    ⚠️ 脚注标签取 `a` / `b` 而**不是** `1` / `2`：标签与序号同值时，
    "序号来自顺序"和"序号来自标签"这两件事混成一件（同 `block-isolation.test.ts` 的注）。
    """
    return [
        "# 跨块状态",
        "",
        "这一份语料的每一段都依赖**别的段**，所以它考的是\"改一处、别处会不会跟着变\"。",
        "",
        "## 参数",
        "",
        "第一段引用 [规格][spec]，第二段引用 [方案][plan]。",
        "",
        "## 参数",
        "",
        "同名标题拿的是 `参数-1` 这个锚点；把上面那一个改名，这一段的 `id` 会跟着变。",
        "",
        "## 参数",
        "",
        "第三个同名标题是 `参数-2`。三段文字**各不相同**，只有锚点是一串的。",
        "",
        "## 脚注",
        "",
        "先引用 [^b]，再引用 [^a]，最后再引用一次 [^b]。",
        "",
        "## 脚注的顺序",
        "",
        "上面那一段的顺序与下面的**定义顺序相反** —— 显示序号按首次引用顺序算。",
        "",
        "[plan]: ./docs/02-实施方案.md \"实施方案\"",
        "[spec]: https://example.com/spec",
        "",
        "[^a]: 第一条定义",
        "[^b]: 第二条定义",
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
    """造一条**长度恰为 `width`**、没有自然断点的超长行。

    ⚠️ `filler` 必须**先重复够长再切片**。此前写的是
    `filler[: width - len(head)]`，而 `filler` 自己只有 216 字符 ——
    切片被它卡住，于是声明 4000 的行实际只有 222 字符，
    "超长行（压测）"这个场景**静默地不存在**。
    而 CI 的"重新生成 + git diff"抓不住它：重新生成会产出同样的 222 字符，
    diff 干净、门禁全绿 —— 那道门禁只能证明"语料忠于生成器"，
    证明不了"生成器忠于自己的声明"。用例见 `gen-roundtrip-corpus.test.py`。
    """
    head = f"第 {index} 段："
    unit = "这是一段很长的中文内容用来撑满一行并测试换行与滚动行为"
    if width <= len(head):
        raise ValueError(f"width={width} 装不下前缀「{head}」（{len(head)} 字符）")
    filler = (unit * ((width - len(head)) // len(unit) + 1))[: width - len(head)]
    return head + filler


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
        (
            "gfm-table-lf.md",
            build(body_table_ragged(), eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "annotated-lf.md",
            build(body_annotated(), eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
        (
            "global-state-lf.md",
            build(body_global_state(), eol=LF),
            {"encoding": "UTF-8", "legacy": False, "hasBom": False, "eol": "LF", "mixed": False,
             "lossless": True, "autoSaveAllowed": True},
        ),
    ]


def main(corpus_dir: Path | None = None, manifest: Path | None = None) -> int:
    """生成全部语料与清单，返回进程退出码。

    `corpus_dir` / `manifest` 可注入，默认就是仓库里的位置。有这个缝不是
    为了好看：没有它，测试只能去 monkeypatch 模块全局量（而且还得绕过下面
    那句 `relative_to` —— 它一度让"指向仓库外"直接抛 `ValueError`）。
    测试要能把产物写进临时目录，否则它就得去写仓库里的真语料，
    一旦真有漂移，测试会顺手把漂移"修好"从而掩盖它。
    """
    corpus_dir = CORPUS_DIR if corpus_dir is None else corpus_dir
    manifest = MANIFEST if manifest is None else manifest

    corpus_dir.mkdir(parents=True, exist_ok=True)
    manifest.parent.mkdir(parents=True, exist_ok=True)

    # 先清掉旧产物，免得改了文件名之后仓库里留着孤儿文件，
    # 而清单已经不认识它们了（那会让测试静默少覆盖一批场景）。
    for stale in corpus_dir.glob("*"):
        if stale.is_file():
            stale.unlink()

    entries: list[dict[str, object]] = []
    seen: set[str] = set()

    for name, data, expectation in cases():
        if name in seen:
            raise SystemExit(f"语料名重复：{name}（后面的会覆盖前面的）")
        seen.add(name)

        (corpus_dir / name).write_bytes(data)
        # ⚠️ `**expectation` 在 `name` / `bytes` **之后**展开：清单条目里的
        # 这两个字段由这里算出来，绝不是从 expectation 里带进来的。
        # expectation 一旦混进同名字段就会**静默覆盖**真实文件名与字节数 ——
        # 用例 `test_清单条目的键不许撞上由主流程计算的两个字段` 焊住这一点。
        entries.append({"name": name, "bytes": len(data), **expectation})

    entries.sort(key=lambda entry: str(entry["name"]))

    manifest.write_text(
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

    if corpus_dir.is_relative_to(REPO_ROOT):
        shown: Path | str = corpus_dir.relative_to(REPO_ROOT)
    else:
        # 这是**成功路径**上的一句日志。产物写到仓库外是完全合法的
        # （测试就会这么做），不许因为路径不在仓库里就崩在 `relative_to` 上。
        shown = corpus_dir
    print(f"生成 {len(entries)} 份语料 → {shown}")
    for entry in entries:
        print(f"  {entry['name']:<26} {entry['bytes']:>8} B  {entry['encoding'] or '(探测)'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
