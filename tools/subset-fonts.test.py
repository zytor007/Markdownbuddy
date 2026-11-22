#!/usr/bin/env python3
"""`subset-fonts.py` 的测试。

    python3 tools/subset-fonts.test.py

## 为什么这个脚本需要自己的测试

`--check` 那道门禁守的是"产物在不在、对不对"，它是有效的。但它有**两个够不着
的地方**：

1. **它不验字表。** 字表是纯函数算出来的，产物只要体积落在区间里、字体名还在，
   门禁就绿 —— 哪怕字表把二级汉字也扫了进去（四个文件从 5.56MB 涨到 9.6MB），
   或者漏掉了几百个一级汉字（正文出现豆腐块）。
2. **它没被验过"会红"。** 一条从没红过的门禁与没有门禁是一回事。

所以这份测试守两层：**字表忠于声明的口径**，以及**`check()` 在六种坏产物上
真的会报错**（缺文件 / 太小 / 文件头不对 / 体积超限 / 名字被剥掉 / 两个字重对调）。

## 期望值的来源

不写 `assert chars == 算一遍(chars)` —— 那是拿被测代码算一遍再比一遍。
这里用三类独立口径：

* **已知字节锚点**：`'中'.encode('gb2312')` 是 `d6 d0`，`'啊'` 是一级字的第一个
  （`b0 a1`）—— 这是 GB2312 标准本身，不是本仓库的代码；
* **标准的常数**：一级汉字 3755 个、二级汉字 3008 个（GB2312 的规定）；
* **反向性质**：二级汉字**一个都不能在**字表里（这是本脚本的有意口径，
  改回全集会让体积涨 4.2MB，必须有人先看见这条红）。
"""

from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent


def _load() -> object:
    spec = importlib.util.spec_from_file_location("subset_fonts", TOOLS_DIR / "subset-fonts.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sf = _load()  # type: ignore[assignment]

#: GB2312 一级汉字的标准个数。
LEVEL1_COUNT = 3755

#: GB2312 二级汉字的标准个数。
LEVEL2_COUNT = 3008


class TestCharTable(unittest.TestCase):
    """字表的口径（这是本脚本最需要被钉住的东西）。"""

    def test_一级汉字一个不少(self) -> None:
        chars = set(sf.common_chars())
        level1 = sf.level1_hanzi()

        # 标准规定的个数。
        self.assertEqual(len(level1), LEVEL1_COUNT)
        # 逐个都在字表里（不是只数个数 —— 个数对而内容错是可能的）。
        missing = [c for c in level1 if c not in chars]
        self.assertEqual(missing, [], f"字表漏了 {len(missing)} 个一级汉字，例如 {missing[:10]}")

    def test_已知字节锚点对得上(self) -> None:
        # 这两个字节来自 GB2312 标准本身，不是本仓库的代码算出来的。
        self.assertEqual("中".encode("gb2312"), b"\xd6\xd0")
        self.assertEqual("啊".encode("gb2312"), b"\xb0\xa1")  # 一级字的第一个
        chars = set(sf.common_chars())
        self.assertIn("中", chars)
        self.assertIn("啊", chars)

    def test_二级汉字一个都不能有(self) -> None:
        # 这是**有意的口径**（见脚本文件头）：带上二级字会让四个文件从 5.56MB
        # 涨到 9.6MB，吃掉 docs/02 §6.3 的"安装包 < 15MB"。
        # 谁把范围改成 0xB0–0xF8，这条当场红。
        chars = set(sf.common_chars())
        level2 = sf.level2_hanzi()
        self.assertEqual(len(level2), LEVEL2_COUNT)
        leaked = [c for c in level2 if c in chars]
        self.assertEqual(leaked, [], f"字表混进了 {len(leaked)} 个二级汉字，例如 {leaked[:10]}")

    def test_ascii_可见字符齐全(self) -> None:
        # 代码块、英文、数字全靠它。
        chars = set(sf.common_chars())
        missing = [chr(c) for c in range(0x20, 0x7F) if chr(c) not in chars]
        self.assertEqual(missing, [])

    def test_中文常用标点齐全(self) -> None:
        chars = set(sf.common_chars())
        for punct in "，。、；：？！“”‘’（）《》〈〉「」【】…—～·":
            self.assertIn(punct, chars, f"字表缺标点 {punct}")

    def test_字表规模落在预期区间(self) -> None:
        # 太小说明范围写窄了，太大说明混进了别的东西。
        # 实测口径：3755 一级汉字 + 95 ASCII + 符号区 + 23 标点 = 4536。
        size = len(sf.common_chars())
        self.assertGreater(size, 4000, f"字表只有 {size} 个字符")
        self.assertLess(size, 5200, f"字表有 {size} 个字符 —— 是不是把二级字带进来了？")

    def test_字表是排好序的(self) -> None:
        # 排序是为了让"重新生成"是**幂等**的：同样的字表每次产出同样的字节，
        # 于是 `--check` 之外还能靠 git 看出漂移。
        chars = sf.common_chars()
        self.assertEqual(chars, sorted(chars))


class TestSubsetList(unittest.TestCase):
    """四个随包文件的名单。"""

    def test_恰好四个文件(self) -> None:
        self.assertEqual(len(sf.SUBSETS), 4)

    def test_两个家族各两个字重(self) -> None:
        # 少一个字重的后果不是"少个文件"，是**那个字重静默失效**：
        # 缺 Bold 时 Typst 不会合成粗体（实测 `Tr` 全是 0、无描边、无 warning）。
        names = [out for _up, out, _keep in sf.SUBSETS]
        for family in ("NotoSerifSC", "NotoSansSC"):
            for weight in ("Regular", "Bold"):
                self.assertIn(f"{family}-{weight}.otf", names, f"少了 {family} 的 {weight}")

    def test_每个条目都要求保留版权方与许可名(self) -> None:
        # OFL 义务②的判据。少了任何一项，`--check` 就守不住"name 表被剥掉"。
        for _up, out, keep in sf.SUBSETS:
            self.assertIn("Adobe", keep, out)
            self.assertIn("SIL Open Font License", keep, out)

    def test_每条都要求与文件名一致的字重标记(self) -> None:
        # 前两条拦不住"同族两个字重的文件内容被对调"：Regular 与 Bold 的
        # 族名、版权行、许可声明**逐字相同**，对调后前两条全部照常通过，
        # 而后果是中文加粗静默失效。这条要求每条名单里带上自己那个字重。
        for _up, out, keep in sf.SUBSETS:
            weight = "Bold" if out.endswith("-Bold.otf") else "Regular"
            self.assertIn(weight, keep, out)
            other = "Regular" if weight == "Bold" else "Bold"
            self.assertNotIn(other, keep, f"{out} 同时要求了两个字重标记，这条判据就没牙了")

    def test_体积上限比四个文件的下限之和大(self) -> None:
        # 否则"每个文件都不小于下限"与"总量不超过上限"会互相矛盾，
        # 而那种矛盾的表现是"两条判据都报错"，看不出是哪边写错了。
        self.assertGreater(sf.MAX_TOTAL_BYTES, sf.MIN_FILE_BYTES * len(sf.SUBSETS))


class TestFontNamesPresent(unittest.TestCase):
    """名字扫描（不引 fontTools 的那条路）。"""

    def test_真字体里找得到该有的文本(self) -> None:
        path = sf.DEFAULT_OUT / "NotoSerifSC-Regular.otf"
        self.assertTrue(path.is_file(), f"{path} 不在 —— 先跑 tools/subset-fonts.py 生成")
        missing = sf.font_names_present(path, ["Noto Serif SC", "Adobe", "SIL Open Font License"])
        self.assertEqual(missing, [])

    def test_编造的名字会被报出来(self) -> None:
        # 反向断言：如果扫描永远返回空，上面那条就是没牙的。
        path = sf.DEFAULT_OUT / "NotoSerifSC-Regular.otf"
        missing = sf.font_names_present(path, ["Noto Serif SC", "NoSuchFoundryZZZ"])
        self.assertEqual(missing, ["NoSuchFoundryZZZ"])

    def test_宋体与黑体互不冒充(self) -> None:
        serif = sf.font_names_present(sf.DEFAULT_OUT / "NotoSerifSC-Regular.otf", ["Noto Sans SC"])
        sans = sf.font_names_present(sf.DEFAULT_OUT / "NotoSansSC-Regular.otf", ["Noto Serif SC"])
        self.assertEqual(serif, ["Noto Sans SC"])
        self.assertEqual(sans, ["Noto Serif SC"])

    def test_两个字重互不冒充(self) -> None:
        # 字重判据的独立口径（实测 2026-09-20：Bold 产物里 `Bold` 出现 4 次、
        # `Regular` 0 次；Regular 产物反之 3 次 / 0 次）。
        regular = sf.DEFAULT_OUT / "NotoSansSC-Regular.otf"
        bold = sf.DEFAULT_OUT / "NotoSansSC-Bold.otf"
        self.assertEqual(sf.font_names_present(regular, ["Regular", "Bold"]), ["Bold"])
        self.assertEqual(sf.font_names_present(bold, ["Regular", "Bold"]), ["Regular"])


class TestCheckGoesRed(unittest.TestCase):
    """`check()` 在六种坏产物上都要报错 —— 没红过的门禁等于没有门禁。"""

    def _copy_real(self, out_dir: Path, name: str = "NotoSerifSC-Regular.otf") -> Path:
        target = out_dir / name
        target.write_bytes((sf.DEFAULT_OUT / name).read_bytes())
        return target

    def _fill_rest(self, out_dir: Path) -> None:
        """把剩下的三个文件也放成合法产物（只测一个坏点时别被别的坏点干扰）。"""
        for _up, name, _keep in sf.SUBSETS:
            if not (out_dir / name).exists():
                (out_dir / name).write_bytes((sf.DEFAULT_OUT / name).read_bytes())

    def test_产物齐全时通过(self) -> None:
        # 先确认这组判据**能绿** —— 否则下面那些"会红"说明不了什么。
        self.assertEqual(sf.check(sf.DEFAULT_OUT), 0)

    def test_保留大小名称和字重的单字节变化触发哈希校验(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            path = out / "NotoSerifSC-Regular.otf"
            data = bytearray(path.read_bytes())
            data[-1] ^= 1
            path.write_bytes(data)
            problems = sf.problems_of(out)
            self.assertEqual(len(problems), 1)
            self.assertIn(f"{path.name} SHA-256 不匹配", problems[0])

    def test_缺一个文件会红(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            (out / "NotoSansSC-Bold.otf").unlink()
            self.assertEqual(sf.check(out), 1)

    def test_文件太小会红(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            # 文件头合法、但内容被截断成"字表算空了"的样子。
            (out / "NotoSansSC-Bold.otf").write_bytes(b"OTTO" + b"\x00" * 1024)
            self.assertEqual(sf.check(out), 1)

    def test_文件头不对会红(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            (out / "NotoSansSC-Bold.otf").write_bytes(b"<html>" + b"\x00" * (300 * 1024))
            self.assertEqual(sf.check(out), 1)

    def test_体积超限会红(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            # 真字体 + 补零到超限：名字都在、文件头也对，只有总量越界。
            blob = (sf.DEFAULT_OUT / "NotoSerifSC-Bold.otf").read_bytes()
            padding = b"\x00" * (sf.MAX_TOTAL_BYTES - len(blob))
            (out / "NotoSerifSC-Bold.otf").write_bytes(blob + padding)
            self.assertEqual(sf.check(out), 1)

    def test_名字被剥掉会红(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            # 体积落在合法区间、文件头也对，唯独 name 表没了 ——
            # 这正是"子集化时少传 --name-IDs=*"的后果，而它没有任何别的东西会报。
            (out / "NotoSerifSC-Regular.otf").write_bytes(b"OTTO" + b"\x00" * (300 * 1024))
            self.assertEqual(sf.check(out), 1)

    def _problems(self, out_dir: Path) -> str:
        """把 `problems_of()` 的清单拼成一段文本 —— 用来断言"红在**哪一项**上"。

        ⚠️ 只断言 `check() == 1` 是**不够**的：一个坏产物常常同时命中好几条判据
        （截断成 1KB 的产物既"太小"、又"名字没了"），于是把其中任意一条判据删掉，
        返回值还是 1、用例照旧全绿。**T11c 的突变验证实测抓到了三次**
        （太小 / 文件头 / 总量各删一条，`pnpm test:tools` 全绿）。
        """
        return " ｜ ".join(sf.problems_of(out_dir))

    def test_太小那一项的红落在体积这条判据上(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            (out / "NotoSansSC-Bold.otf").write_bytes(b"OTTO" + b"\x00" * 1024)
            self.assertIn("像是字表算空了", self._problems(out))

    def test_文件头那一项的红落在文件头这条判据上(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            (out / "NotoSansSC-Bold.otf").write_bytes(b"<html>" + b"\x00" * (300 * 1024))
            self.assertIn("不是字体", self._problems(out))

    def test_体积超限那一项的红落在总量这条判据上(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            blob = (sf.DEFAULT_OUT / "NotoSerifSC-Bold.otf").read_bytes()
            padding = b"\x00" * (sf.MAX_TOTAL_BYTES - len(blob))
            (out / "NotoSerifSC-Bold.otf").write_bytes(blob + padding)
            self.assertIn("超过", self._problems(out))

    def test_名字扫描真的能抓到被剥掉的那种产物(self) -> None:
        # 上面那条只证明"会红"，这条证明**红在名字这一项上**
        # （体积与文件头都合法，唯一的问题就是名字没了）。
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fake.otf"
            path.write_bytes(b"OTTO" + b"\x00" * (300 * 1024))
            self.assertEqual(
                sf.font_names_present(path, ["Adobe"]),
                ["Adobe"],
            )

    def test_同族两个字重被对调会红(self) -> None:
        # 发布脚本里复制粘贴写错一行就会发生：Regular 的内容被写进 Bold 的文件名。
        # 体积、文件头、族名、版权行、许可声明**全部照常通过** —— 只有字重标记对不上。
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            self._fill_rest(out)
            (out / "NotoSansSC-Bold.otf").write_bytes(
                (sf.DEFAULT_OUT / "NotoSansSC-Regular.otf").read_bytes()
            )
            self.assertEqual(sf.check(out), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
