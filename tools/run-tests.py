#!/usr/bin/env python3
"""跑 `tools/` 下全部 Python 测试。

    python3 tools/run-tests.py        # 跑 tools/ 下全部
    python3 tools/run-tests.py DIR    # 只跑 DIR 下的（测试用）

## 为什么不直接 `python3 -m unittest discover`

实测过，它在这里会**一个测试都不跑然后退出码 0**：

    $ python3 -m unittest discover -s tools -p "*.test.py"
    Ran 0 tests in 0.000s
    NO TESTS RAN            # ← 退出码 0

原因是 `discover` 从文件名推导模块名，而我们的命名是
`gen-roundtrip-corpus.test.py` —— 带连字符，不是合法标识符，于是被**静默跳过**。
"门禁跑了、全绿、其实一条没跑"是这类项目里最坏的一种失败。

所以这里显式枚举文件、逐个起子进程，任何一个非零立刻记账，
并且**一个测试文件都没找到也判定失败** —— 少跑比跑挂更危险。

`DIR` 这个可选参数就是上面那条判定的测试缝：不然"找不到测试要报错"
这句话没法被验证（用例见 `run-tests.test.py`）。**注意**：测试必须始终显式传
`DIR`，否则它会以 `tools/` 为目录、把包括自己在内的全套再跑一遍 —— 无限递归。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parent


def main(search_dir: Path | None = None) -> int:
    directory = TOOLS_DIR if search_dir is None else search_dir
    if not directory.is_dir():
        print(f"::error::{directory} 不是一个目录。")
        return 1

    tests = sorted(directory.glob("*.test.py"))
    if not tests:
        print(
            f"::error::{directory} 下没有找到任何 *.test.py —— 是路径变了还是文件被删了？\n"
            "（这条判定是刻意的：找不到测试必须报错，不许安静地算通过。）"
        )
        return 1

    failed: list[str] = []
    for path in tests:
        print(f"\n=== {path.name} ===", flush=True)
        proc = subprocess.run([sys.executable, str(path)], cwd=REPO_ROOT)
        if proc.returncode != 0:
            failed.append(path.name)

    print()
    if failed:
        print(f"::error::失败的测试文件：{'、'.join(failed)}")
        return 1
    print(f"全部通过：{len(tests)} 个测试文件")
    return 0


if __name__ == "__main__":
    target = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
    raise SystemExit(main(target))
