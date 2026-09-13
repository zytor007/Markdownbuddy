#!/usr/bin/env python3
"""`run-tests.py` 的测试。

    python3 tools/run-tests.test.py

## 为什么这个"跑测试的脚本"自己也要有测试

因为它也是一道门禁，而它有一个**特别**危险的失败模式：

> 明明一个测试都没跑，却报了通过。

`python3 -m unittest discover -s tools -p "*.test.py"` 就是这样 ——
`Ran 0 tests` 加退出码 0。这条命令本该是它的替代品，所以它至少要证明
自己不会退化成同一个东西。

## ⚠️ 每条用例都必须显式传目录

`run-tests.py` 收到目录参数才会去扫那个目录。**不传**的话它扫 `tools/`
本身 —— 那里面就有这份文件，于是它会派生一个 `run-tests.py`、把包括这份
文件在内的全套再跑一遍，**无限递归**。所以下面一律传临时目录。
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
RUNNER = TOOLS_DIR / "run-tests.py"

PASSING = """\
import unittest

class T(unittest.TestCase):
    def test_ok(self):
        self.assertTrue(True)

if __name__ == "__main__":
    unittest.main()
"""

FAILING = """\
import unittest

class T(unittest.TestCase):
    def test_bad(self):
        self.assertEqual(1, 2)

if __name__ == "__main__":
    unittest.main()
"""


def run(directory: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(RUNNER), str(directory)],
        capture_output=True,
        text=True,
        timeout=120,
    )


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def write(self, name: str, body: str) -> Path:
        path = self.dir / name
        path.write_text(body, encoding="utf-8")
        return path

    # ---------------------------------------------------------------- 正常路径

    def test_全绿的目录退出码为零(self):
        self.write("aaa.test.py", PASSING)

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("全部通过：1 个测试文件", proc.stdout)

    def test_多个文件都要跑到(self):
        self.write("aaa.test.py", PASSING)
        self.write("bbb.test.py", PASSING)

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("全部通过：2 个测试文件", proc.stdout)
        # 逐个文件的标题，证明它是**真的各跑了一遍**而不是只数了文件个数。
        self.assertIn("=== aaa.test.py ===", proc.stdout)
        self.assertIn("=== bbb.test.py ===", proc.stdout)

    # ------------------------------------------------------- 最危险的那个方向

    def test_目录里没有测试文件时判定失败(self):
        # 这条是整份文件的重点。`unittest discover` 在这里返回 0，
        # 把一个"门禁其实空了"的状态报成了全绿。
        proc = run(self.dir)

        self.assertEqual(proc.returncode, 1, "空目录必须判定失败，不许静默通过")
        self.assertIn("没有找到任何 *.test.py", proc.stdout)

    def test_不匹配命名模式的文件不算测试(self):
        # 避免"随便放个 py 文件就以为门禁有货"。只有 *.test.py 才算。
        self.write("helper.py", PASSING)

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("没有找到任何 *.test.py", proc.stdout)

    def test_目录不存在时判定失败(self):
        proc = run(self.dir / "根本不存在")

        self.assertEqual(proc.returncode, 1)
        self.assertIn("不是一个目录", proc.stdout)

    # -------------------------------------------------------------- 失败传播

    def test_有测试挂掉时退出码非零(self):
        self.write("aaa.test.py", FAILING)

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 1)
        self.assertIn("失败的测试文件：aaa.test.py", proc.stdout)

    def test_一个挂掉就报出来且不掩盖另一个(self):
        self.write("aaa.test.py", PASSING)
        self.write("bbb.test.py", FAILING)

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 1)
        self.assertIn("失败的测试文件：bbb.test.py", proc.stdout)
        # 全绿的那个不许出现在失败名单里。
        self.assertNotIn("失败的测试文件：aaa", proc.stdout)
        # 而且它**照样被跑了** —— 一个文件挂掉不该让后面的不再执行。
        self.assertIn("=== aaa.test.py ===", proc.stdout)

    def test_语法错误的测试文件也算失败而不是崩溃(self):
        self.write("aaa.test.py", "这不是 Python(\n")

        proc = run(self.dir)

        self.assertEqual(proc.returncode, 1)
        self.assertIn("失败的测试文件：aaa.test.py", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
