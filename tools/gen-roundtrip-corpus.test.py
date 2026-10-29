#!/usr/bin/env python3
"""`gen-roundtrip-corpus.py` 的测试。

    python3 tools/gen-roundtrip-corpus.test.py

## 为什么这个脚本需要自己的测试

CI 里已经有一道门禁（`ci.yml` 的 `Corpus is in sync with its generator`）：
重新生成一遍，再 `git diff --exit-code -- tests/roundtrip/`。

它防的是**漂移**（有人手改了语料，或改了生成器忘了重新生成），这道防线是有效的。
但它**有一个够不着的地方**：

> 重新生成会产出**同样的字节**，所以 diff 干净、门禁全绿 ——
> 哪怕生成器产出的东西根本不是它自己声明的那样。

这不是假设。写这份测试时就抓到一个活的例子：
`long_line(index, width=4000)` 声明造 4000 字符的超长行，实际只产出 **222 字符**
（`filler` 自己只有 216 字符，切片被它卡住）。于是 `long-lines.md` 这个
"超长行（压测）"场景**静默地不存在** —— 3322 字节的文件里全是 222 字符的行，
而 CI 的 regenerate+diff 一路绿灯。

所以这份测试守的是**"生成器忠于自己的声明"**这一层，与那道漂移门禁互补：

| 守什么 | 在哪 |
|---|---|
| 语料与生成器一致（防漂移） | `ci.yml` 的 regenerate + `git diff`；本地版见 `TestInSync` |
| **生成器与自己的声明一致**（防"声明归声明"） | 本文件 |

## 两条贯穿的原则

1. **期望值要有独立来源。** 校验编码不要写 `data == text.encode(enc)` ——
   那是拿被测代码算一遍再比一遍。改用**已知字节锚点**（`'中'.encode('gbk')`
   是 `d6 d0`）与**反向性质**（"传统编码的语料必须不是合法 UTF-8"）。
2. **"名义"要真的成立。** 一个叫 `mixed-eol-utf8.md` 的文件里必须真的三种行尾齐全，
   且主流是 CRLF；否则清单里那个 `mixed: True` 是一句空话。
"""

from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
GENERATOR = Path(__file__).resolve().parent / "gen-roundtrip-corpus.py"


def load_generator():
    """按路径加载生成器（文件名带连字符，import 不了）。"""
    spec = importlib.util.spec_from_file_location("gen_roundtrip_corpus", GENERATOR)
    if spec is None or spec.loader is None:  # pragma: no cover
        raise RuntimeError(f"加载不了 {GENERATOR}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gen = load_generator()

# 语料名清单**冻死在这里**。少一个场景是最难发现的失败模式：清单和目录会
# 一起变少，两边依然"一一对应"，所有门禁全绿，只是不再考那件事了。
# 改这份清单应当是一次有意识的编辑。
EXPECTED_NAMES = frozenset(
    {
        "lf-utf8.md",
        "crlf-utf8.md",
        "cr-utf8.md",
        "mixed-eol-utf8.md",
        "bom-lf-utf8.md",
        "bom-crlf-utf8.md",
        "utf16le-bom-crlf.md",
        "utf16be-bom-lf.md",
        "gbk-crlf.md",
        "gb18030-lf.md",
        "big5-lf.md",
        "no-trailing-newline.md",
        "long-lines.md",
        "empty.md",
        "only-newlines.md",
        "tabs-and-trailing-ws.md",
        "reference-links.md",
        "gfm-table-lf.md",
        "annotated-lf.md",
        "global-state-lf.md",
    }
)

# 每个条目**声明**的字段。`name` / `bytes` 不在这里 —— 它们由 `main()`
# 从文件名与字节数**算出来**，不属于声明。把保留键混进声明是有害的：
# 清单条目用 `{"name": ..., "bytes": ..., **expectation}` 组装，
# expectation 里的同名字段会**静默覆盖**真实值。
REQUIRED_KEYS = frozenset(
    {"encoding", "legacy", "hasBom", "eol", "mixed", "lossless", "autoSaveAllowed"}
)

# 每个语料的**独立**解码口径，供"声明的行尾/编码真成立"这类断言使用。
# 之所以不写成 `data.decode(expectation["encoding"])`：GBK/GB18030/Big5 三份的
# `encoding` 声明就是 `None`（"交给探测器"），而 UTF-16 两份在生成侧写的是
# `utf-16-le` / `utf-16-be`。这里改用 `utf-16`，让它**自己读 BOM 判断字节序** ——
# 于是"字节序对不对"由两个独立来源交叉验证，而不是拿生成器的参数自证。
# 这份表与 `EXPECTED_NAMES` 同类：是一处**有意识维护**的独立事实清单。
CODECS = {
    "lf-utf8.md": "utf-8",
    "crlf-utf8.md": "utf-8",
    "cr-utf8.md": "utf-8",
    "mixed-eol-utf8.md": "utf-8",
    "bom-lf-utf8.md": "utf-8-sig",
    "bom-crlf-utf8.md": "utf-8-sig",
    "utf16le-bom-crlf.md": "utf-16",
    "utf16be-bom-lf.md": "utf-16",
    "gbk-crlf.md": "gbk",
    "gb18030-lf.md": "gb18030",
    "big5-lf.md": "big5",
    "no-trailing-newline.md": "utf-8",
    "long-lines.md": "utf-8",
    "empty.md": "utf-8",
    "only-newlines.md": "utf-8",
    "tabs-and-trailing-ws.md": "utf-8",
    "reference-links.md": "utf-8",
    "gfm-table-lf.md": "utf-8",
    "annotated-lf.md": "utf-8",
    "global-state-lf.md": "utf-8",
}


def case_map():
    """`cases()` 变成 {文件名: (字节, 清单条目)}。"""
    return {name: (data, expectation) for name, data, expectation in gen.cases()}


# ---------------------------------------------------------------------------
# long_line：本轮修掉的那个真缺陷
# ---------------------------------------------------------------------------


class TestLongLine(unittest.TestCase):
    def test_长度恰等于声明的宽度(self):
        # 这一条就是那个缺陷的照妖镜：改成 filler 修好之前，它返回 222。
        for index in range(1, 6):
            with self.subTest(index=index):
                self.assertEqual(len(gen.long_line(index)), 4000)

    def test_宽度可指定且精确(self):
        for width in (200, 1000, 4000):
            with self.subTest(width=width):
                self.assertEqual(len(gen.long_line(1, width=width)), width)

    def test_是一条没有断点的单行(self):
        line = gen.long_line(3)

        self.assertNotIn("\n", line)
        self.assertNotIn("\r", line)
        self.assertNotIn("\t", line)

    def test_宽度装不下前缀时明确报错而不是悄悄返回半截(self):
        with self.assertRaises(ValueError):
            gen.long_line(1, width=2)

    def test_长行语料真的用上了这个宽度(self):
        # 有了上面的单测还不够：要钉住"cases() 真的调用了它"，
        # 否则 long-lines.md 可以是任何长度而单测依然全绿。
        data, _ = case_map()["long-lines.md"]
        lines = data.decode("utf-8").split("\n")

        longest = max(len(line) for line in lines)
        self.assertEqual(longest, 4000, f"最长行只有 {longest} 字符，压测场景没生效")


# ---------------------------------------------------------------------------
# build / build_lines：行尾与 BOM 的字节语义
# ---------------------------------------------------------------------------


class TestBuilders(unittest.TestCase):
    def test_三种行尾逐字节正确(self):
        for eol, expected in ((gen.LF, b"a\nb"), (gen.CRLF, b"a\r\nb"), (gen.CR, b"a\rb")):
            with self.subTest(eol=repr(eol)):
                self.assertEqual(gen.build(["a", "b"], eol=eol), expected)

    def test_build_lines_能做到逐行不同行尾(self):
        # `"\n".join` 表达不出"这一行 CRLF、那一行 LF"，混合行尾只能这么造。
        data = gen.build_lines([("a", gen.CRLF), ("b", gen.LF), ("c", gen.CR)])

        self.assertEqual(data, b"a\r\nb\nc\r")

    def test_最后一行给空行尾就是结尾没有换行(self):
        self.assertEqual(gen.build_lines([("a", gen.LF), ("b", "")]), b"a\nb")

    def test_bom_加在最前且不进正文(self):
        for bom, encoding in (
            (gen.BOM_UTF8, "utf-8"),
            (gen.BOM_UTF16_LE, "utf-16-le"),
            (gen.BOM_UTF16_BE, "utf-16-be"),
        ):
            with self.subTest(encoding=encoding):
                data = gen.build(["标题"], eol=gen.LF, encoding=encoding, bom=bom)

                self.assertTrue(data.startswith(bom))
                text = data[len(bom) :].decode(encoding)
                self.assertEqual(text, "标题")
                self.assertNotIn("\ufeff", text, "BOM 字符漏进了正文")

    def test_空输入产出零字节(self):
        self.assertEqual(gen.build([], eol=gen.LF), b"")


# ---------------------------------------------------------------------------
# 编码：期望值用已知锚点，不用被测代码自证
# ---------------------------------------------------------------------------


class TestEncodings(unittest.TestCase):
    def test_传统编码的语料确实不是合法_utf8(self):
        # 反向性质。如果它们恰好是合法 UTF-8，那"传统编码探测"这个场景就是空的，
        # 而所有测试照样绿。
        cases = case_map()
        for name in ("gbk-crlf.md", "gb18030-lf.md", "big5-lf.md"):
            with self.subTest(name=name):
                data, _ = cases[name]
                with self.assertRaises(UnicodeDecodeError):
                    data.decode("utf-8")

    def test_utf16_语料的字节序锚点(self):
        cases = case_map()

        le, _ = cases["utf16le-bom-crlf.md"]
        self.assertEqual(le[:2], b"\xff\xfe", "UTF-16LE 的前导 BOM 不对")
        self.assertEqual(le[2:4], b"#\x00", "UTF-16LE 的字节序不对")

        be, _ = cases["utf16be-bom-lf.md"]
        self.assertEqual(be[:2], b"\xfe\xff", "UTF-16BE 的前导 BOM 不对")
        self.assertEqual(be[2:4], b"\x00#", "UTF-16BE 的字节序不对")

    def test_gbk_的已知字节锚点(self):
        # `'中'.encode('gbk') == b'\xd6\xd0'` 是外部事实（GBK 码表），不是本仓库
        # 算出来的，所以它够格当锚点。先钉码表本身：万一环境里的 codec 被动过，
        # 下面那条对语料的断言就毫无意义。
        self.assertEqual("中".encode("gbk"), b"\xd6\xd0")

        # 但语料正文里**没有**"中"字（正文是"往返语料 · 简体"）。锚点必须落在
        # 正文真有的字上，否则这条断言测的是"语料里有没有中字"，而不是编码。
        # "往"的 GBK 码是 cd f9，同样是外部事实。
        self.assertEqual("往".encode("gbk"), b"\xcd\xf9")
        data, _ = case_map()["gbk-crlf.md"]

        self.assertIn(b"\xcd\xf9", data, "正文里连'往'都没有，语料是不是被换过？")

    def test_utf8_bom_语料的锚点(self):
        data, _ = case_map()["bom-lf-utf8.md"]

        self.assertTrue(data.startswith(b"\xef\xbb\xbf"))

    def test_声明的编码与字节实际解码一致(self):
        # 清单里写的编码名必须真能解出正文，否则清单是猜的。
        cases = case_map()
        for name, codec in (
            ("lf-utf8.md", "utf-8"),
            ("gbk-crlf.md", "gbk"),
            ("gb18030-lf.md", "gb18030"),
            ("big5-lf.md", "big5"),
        ):
            with self.subTest(name=name):
                data, _ = cases[name]
                text = data.decode(codec)

                self.assertIn("往返", text)


# ---------------------------------------------------------------------------
# cases()：名义必须真的成立
# ---------------------------------------------------------------------------


class TestCases(unittest.TestCase):
    def test_名清单冻结(self):
        actual = {name for name, _, _ in gen.cases()}

        self.assertEqual(
            actual,
            EXPECTED_NAMES,
            "语料集合变了。少一个场景是最难发现的失败模式 —— "
            "如果是故意的，请同时更新这份清单。",
        )

    def test_解码口径表与语料清单一一对应(self):
        # 少一项 → 新用例会 KeyError（够响了，但信息不友好）；
        # 多一项 → 静默作废。两个方向都焊死。
        self.assertEqual(set(CODECS), set(EXPECTED_NAMES))

    def test_没有重名(self):
        names = [name for name, _, _ in gen.cases()]

        self.assertEqual(len(names), len(set(names)), "有重名，后面的会覆盖前面的")

    def test_清单条目的键不许撞上由主流程计算的两个字段(self):
        # 清单条目是 `{"name": name, "bytes": len(data), **expectation}`。
        # `**expectation` 在**后面**展开 —— 所以 expectation 里一旦混进
        # `name` 或 `bytes`，它会**静默覆盖**真实的文件名与字节数，
        # 而且清单照样生成成功、结构照样"合法"。这里把它焊死。
        #
        # （"清单里的 bytes 是否等于磁盘上的真实字节数"由 TestMain 检验 ——
        # 那种交叉验证需要真的写出文件，不能只在内存里比。）
        for name, _, expectation in gen.cases():
            with self.subTest(name=name):
                self.assertNotIn("name", expectation, "expectation 里的 name 会覆盖真实文件名")
                self.assertNotIn("bytes", expectation, "expectation 里的 bytes 会覆盖真实字节数")

    def test_每个条目都有全部必需键(self):
        for name, _, expectation in gen.cases():
            with self.subTest(name=name):
                self.assertEqual(set(expectation), REQUIRED_KEYS)

    def test_传统编码必须禁止自动保存(self):
        # 这是产品规则，不是可选装饰：非 UTF-8 默认不许自动保存。
        for name, _, expectation in gen.cases():
            with self.subTest(name=name):
                if expectation["legacy"]:
                    self.assertFalse(
                        expectation["autoSaveAllowed"],
                        f"{name} 是传统编码却允许自动保存",
                    )

    def test_混合行尾语料真的三种行尾齐全(self):
        data, expectation = case_map()["mixed-eol-utf8.md"]

        self.assertTrue(expectation["mixed"])
        self.assertGreater(data.count(b"\r\n"), 0, "没有 CRLF")
        # CR 的个数要把 CRLF 里的那部分减掉。
        without_crlf = data.replace(b"\r\n", b"")
        self.assertGreater(without_crlf.count(b"\r"), 0, "没有独立的 CR")
        self.assertGreater(without_crlf.count(b"\n"), 0, "没有独立的 LF")
        # 主流是 CRLF，否则 `eol: CRLF` 这个声明就是错的。
        self.assertGreater(data.count(b"\r\n"), without_crlf.count(b"\n") + without_crlf.count(b"\r"))

    def test_三个边界语料名副其实(self):
        cases = case_map()

        self.assertEqual(cases["empty.md"][0], b"", "empty.md 不是 0 字节")
        self.assertEqual(cases["only-newlines.md"][0].strip(b"\r\n"), b"", "only-newlines.md 里有内容")
        self.assertFalse(cases["no-trailing-newline.md"][0].endswith(b"\n"))
        self.assertFalse(cases["no-trailing-newline.md"][0].endswith(b"\r"))

    def test_表格语料名副其实(self):
        """这份语料必须**真的**排得不齐 —— 否则它守不住任何东西。

        正文里那张表是排齐的（`| 甲 | 12 | 第一项 |`）。"保存时重新对齐表格"
        这种写法作用在**排齐**的表上会产出**同样的字节**，于是逐字节门禁照样全绿，
        而它本该守住的那件事根本没被考到。这与 `long_line()` 那条教训同源：
        **语料本身必须真的具备它声称的那个性质。**
        """
        data, _ = case_map()["gfm-table-lf.md"]
        text = data.decode("utf-8")

        # 1) 转义竖线：恰好一处，且不是被二次转义过的 `\\|`。
        self.assertEqual(text.count("\\|"), 1, "转义竖线不见了")
        self.assertNotIn("\\\\|", text, "竖线被二次转义了")

        # 2) 零宽格（两个挨着的竖线）：阅读态会补出这一格，源码里没有它的位置。
        self.assertIn("| 丁 ||", text, "零宽格那一段不见了")

        # 3) 参差：表体比表头宽。
        self.assertIn("| 1 | 2 | 3 |", text, "参差那一行不见了")

        # 4) 排得不齐：**第一张表**里至少有两行的管道符**列位置**不同。
        def pipe_columns(line: str) -> tuple[int, ...]:
            return tuple(index for index, ch in enumerate(line) if ch == "|")

        blocks: list[list[str]] = []
        current: list[str] = []
        for line in text.split("\n"):
            if line.startswith("|"):
                current.append(line)
            elif current:
                blocks.append(current)
                current = []
        if current:
            blocks.append(current)

        self.assertGreaterEqual(len(blocks), 2, f"表格块数不对：{len(blocks)}")
        self.assertGreater(
            len({pipe_columns(line) for line in blocks[0]}),
            1,
            "第一张表每一行的管道符位置都一样 —— 它是排齐的，重整它看不出来",
        )

        # 5) md-fs 那条用例按这个标记做替换，它必须**只出现一次**：
        #    `str::replace` 替换**全部**，出现两次会让"只动那一段"的跨度断言失去意义。
        self.assertEqual(text.count("长备注占位"), 1, "替换标记不唯一")

    def test_批注语料名副其实(self):
        """这份语料必须**真的**把六种形状都放进去（T11e）。

        与 `test_表格语料名副其实` 同源：一个叫 `annotated-lf.md` 的文件里
        如果只有一条行内注释，它守不住任何东西 —— 而往返门禁照样全绿。
        逐条钉住，缺哪一种就红。
        """
        data, _ = case_map()["annotated-lf.md"]
        text = data.decode("utf-8")

        # 1) 行内的（注释两侧都有正文 ⇒ 剥完两侧的空白不许被吃掉）。
        self.assertIn("正文中间<!-- 这一条两侧都是字 -->，", text, "行内批注不见了")
        # 2) 段末的（注释压在段落右端 ⇒ 暴露出来的尾空白要收掉）。
        self.assertIn("压在段末<!-- 尾空白要被吃掉 -->\n", text, "段末批注不见了")
        # 3) 标题里的（会污染锚点 `id`，最容易漏）。
        self.assertIn("## 标题里的批注<!-- 锚点不许被污染 -->", text, "标题里的批注不见了")
        # 4) 列表项 / 引用块 / 表格单元格（各走一条渲染路径）。
        self.assertIn("- 列表项里的批注<!-- 这一项要复核 -->", text, "列表项里的批注不见了")
        self.assertIn("> 引用块里的批注<!-- 引文有疑问 -->", text, "引用块里的批注不见了")
        self.assertIn("| 甲 | 12<!-- 数字要核 --> |", text, "表格单元格里的批注不见了")
        # 5) 未闭合的 `<!--` —— 它**不是**注释，必须原样保留。
        self.assertIn("：<!-- 未闭合\n", text, "未闭合的 `<!--` 不见了")
        # 6) 代码块里的注释是**内容**，不许被动。
        self.assertIn("<!-- 这是要展示的代码 -->", text, "代码块里的注释不见了")

        # ⚠️ 闭合的注释必须**恰好 7 条** = **6 条批注** + **1 条在代码块里**（那是内容）。
        # 多一条说明上面某个断言写的是别处，少一条说明有一种形状没进来。
        # 这一条是"逐条都对上了但整体不对"的兜底 —— 而 7 这个数刻意**不是** 6，
        # 因为它把"代码块里那条也是闭合注释"这件事一起钉住了：
        # 渲染侧必须剥 6 条、留 1 条。
        self.assertEqual(text.count("-->"), 7, "闭合的注释条数不对（6 条批注 + 1 条代码内容）")

    def test_正文覆盖了_6_2_点名的语法(self):
        # §6.2 点名的：表格 / 嵌套列表 / 围栏代码块 / 数学公式 / 行内 HTML / 引用式链接。
        # 少一样，"能往返"就只是"能往返一段散文"。
        text = gen.build(gen.body_simplified(), eol=gen.LF).decode("utf-8")

        self.assertIn("| ---", text, "没有表格分隔行")
        self.assertIn("\n  - ", text, "没有嵌套列表")
        self.assertIn("```rust", text, "没有围栏代码块")
        self.assertIn("$$", text, "没有块级公式")
        self.assertIn("<kbd>", text, "没有行内 HTML")
        self.assertIn("[plan]:", text, "没有引用式链接定义")

    def test_繁体正文能被_big5_表示(self):
        # Big5 表示不了的字符会在 encode 时抛 —— 这条顺便证明繁体正文选字是安全的。
        data, _ = case_map()["big5-lf.md"]

        self.assertIn("往返語料", data.decode("big5"))

    def test_声明的行尾与实际字节一致(self):
        """清单给每个文件都声明了 `eol`，必须核对它**真的**成立。

        这是最容易漏的一类：`crlf-utf8.md` 若被改成用 LF 构造，
        它考的东西就从"Windows 逐行还原 CRLF"变成了"又一个 LF 基准"，
        而当时所有用例照样全绿 —— 只有这条断言会红。
        """
        cases = case_map()
        eol_bytes = {"LF": "\n", "CRLF": "\r\n", "CR": "\r"}
        for name, (data, expectation) in cases.items():
            if expectation["mixed"] or not data:
                continue  # 混合行尾另有专门用例；空文件没有行尾可言
            with self.subTest(name=name):
                text = data.decode(CODECS[name])
                declared = eol_bytes[expectation["eol"]]
                # 把声明的行尾整段删掉后，不许再剩下任何 CR / LF。
                residue = text.replace(declared, "")
                self.assertNotIn("\r", residue, f"{name} 里有声明之外的行尾（CR）")
                self.assertNotIn("\n", residue, f"{name} 里有声明之外的行尾（LF）")

    def test_生成是确定性的(self):
        first = [(name, data) for name, data, _ in gen.cases()]
        second = [(name, data) for name, data, _ in gen.cases()]

        self.assertEqual(first, second, "两次生成结果不同，产物哈希就不能当门禁")


# ---------------------------------------------------------------------------
# main()：清理孤儿、拒绝重名
# ---------------------------------------------------------------------------


class TempCorpus(unittest.TestCase):
    """把生成目标指向临时目录 —— 测试绝不写仓库里的真语料。

    用 `main(corpus_dir, manifest)` 的注入缝，而不是 monkeypatch 模块全局量。
    全局量那条路还有一个额外的好处值得记下：它逼出了 `main()` 里
    `CORPUS_DIR.relative_to(REPO_ROOT)` 的崩溃 —— 生成器指向仓库外时，
    **成功路径的最后一句日志**会抛 `ValueError`。缝一开，那个缺陷就显形了。
    """

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name) / "corpus"
        self.manifest = Path(self._tmp.name) / "corpus.json"
        self.addCleanup(self._tmp.cleanup)

    def run_generator(self):
        return gen.main(corpus_dir=self.dir, manifest=self.manifest)


class TestMain(TempCorpus):
    def test_清掉孤儿文件(self):
        # 改了文件名之后，仓库里会留着旧文件，而清单已经不认识它们了 ——
        # 那会让测试静默覆盖一批**不存在的场景**。
        self.dir.mkdir(parents=True, exist_ok=True)
        orphan = self.dir / "已经删掉的语料.md"
        orphan.write_bytes(b"stale")

        self.run_generator()

        self.assertFalse(orphan.exists(), "孤儿语料没有被清掉")
        self.assertEqual(
            {path.name for path in self.dir.iterdir()},
            set(EXPECTED_NAMES),
        )

    def test_重名会报错而不是静默覆盖(self):
        self.dir.mkdir(parents=True, exist_ok=True)
        original = gen.cases
        duplicated = original() + [original()[0]]
        gen.cases = lambda: duplicated
        self.addCleanup(lambda: setattr(gen, "cases", original))

        with self.assertRaises(SystemExit):
            self.run_generator()

    def test_清单结构与写入的语料一致(self):
        self.run_generator()

        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        self.assertEqual(manifest["cases"], sorted(manifest["cases"], key=lambda e: e["name"]))
        for entry in manifest["cases"]:
            with self.subTest(name=entry["name"]):
                on_disk = (self.dir / entry["name"]).read_bytes()
                self.assertEqual(entry["bytes"], len(on_disk))

    def test_清单标题写明勿手改(self):
        self.run_generator()

        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        self.assertIn("请勿手改", manifest["_comment"])


class TestInSync(TempCorpus):
    """CI 那道"重新生成 + git diff"门禁的本地版 —— 但**不碰仓库里的语料**。

    生成到临时目录，再与已提交的语料逐字节比。这样即使真有漂移，测试也不会
    顺手把漂移"修好"从而掩盖它。
    """

    def test_生成的语料与提交进仓库的逐字节一致(self):
        self.run_generator()

        committed = REPO_ROOT / "tests" / "roundtrip" / "corpus"
        generated = {path.name for path in self.dir.iterdir()}
        on_repo = {path.name for path in committed.iterdir() if not path.name.startswith(".")}
        self.assertEqual(generated, on_repo, "生成的语料集合与仓库里的不一致")

        for name in sorted(generated):
            with self.subTest(name=name):
                self.assertEqual(
                    (self.dir / name).read_bytes(),
                    (committed / name).read_bytes(),
                    f"{name} 与生成器不一致。请运行 tools/gen-roundtrip-corpus.py 并提交结果。",
                )

    def test_生成的清单与提交进仓库的一致(self):
        self.run_generator()

        committed = json.loads(
            (REPO_ROOT / "tests" / "roundtrip" / "corpus.json").read_text(encoding="utf-8")
        )
        generated = json.loads(self.manifest.read_text(encoding="utf-8"))

        self.assertEqual(generated, committed, "语料清单与生成器不一致")


if __name__ == "__main__":
    unittest.main(verbosity=2)
