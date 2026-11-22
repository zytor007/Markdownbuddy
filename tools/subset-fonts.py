#!/usr/bin/env python3
"""从上游思源字体生成随包用的常用字子集。

## 为什么要有这个脚本（而不是把子集好的字体当素材直接提交了事）

上游的 `NotoSerifSC-Regular.otf` 是 **11.6MB**、四个文件加起来 40MB —— 直接随包会
把 `docs/02` §6.3 的"安装包 < 15MB"吃光。所以随包的是**子集**，而这个脚本是
"子集是怎么来的"的唯一记录。字体文件本身**提交进仓库**（它是测试夹具，见 `.gitignore`
里那一段的说明），但**没有这个脚本就没法重新生成**，也没法在换上游版本时对账。

## 字表口径（这是本脚本最需要解释的一个决定）

| 范围 | 字符数 | 为什么 |
|---|---|---|
| ASCII 可见字符 + 空格 | 95 | 代码块、英文、数字 |
| **GB2312 一级汉字**（0xB0A1–0xD7F9） | 3755 | 现代中文文档的实际用字下限 |
| GB2312 符号区 | ~700 | 全角标点、序号、罗马数字 |
| 常用但不在 GB2312 里的标点 | 23 | `…` `—` `「」` 这类 |

合计约 **4536** 个字符，四个字重加起来约 **5.4MB**。

### 为什么**不**带 GB2312 二级汉字（那 3008 个生僻字）

实测过：把二级字也带上，四个文件从 5.4MB 涨到 **9.6MB**（多 4.2MB），而
`docs/02` §6.3 的门槛是"安装包 < 15MB"—— 多出来的 4.2MB 要从安装包里挤。
所以二级字**有意**不带，代价是：

⚠️ **文档里出现二级字时，Typst 会沿字体栈回退到系统字体**（`template.ts` 的
`FONT_STACKS`：思源 → 思源 → 微软雅黑 / 苹方）。系统字体也没有时才是豆腐块。
这条回退**没有任何警告**（实测：`warning: unknown font family` 只在**整族**都
找不到时才出现，缺单个字形不报）。要不要把二级字加回来，留给发布收尾那批按
**实测的安装包体积**决定 —— 那时才有真实数字，现在只能按门槛倒推。

### 为什么要带 Bold 字重（而不是只带 Regular）

实测（`typst-facts.json` 的 `templates.fonts`）：**Typst 不会合成粗体**。
只给 Regular 时，`#text(weight: "bold")` 的产物里 `Tr` 全是 `0`（纯填充模式）、
没有任何描边操作符、也没有 warning —— 也就是说**中文加粗会静默失效**，
看上去就是普通粗细。所以四个文件（宋 / 黑 × Regular / Bold）一个都不能少。

## 用法

    # 生成（用 fontTools 4.61.1 逐字节复现，且上游 OTF 要在手边）
    python3 tools/subset-fonts.py --upstream /path/to/upstream-otf

    # 只校验产物（CI 用，不需要 fontTools）
    python3 tools/subset-fonts.py --check

上游取法（一次性，两个压缩包共 113MB）：

    curl -fL -o 14_NotoSerifSC.zip \\
      https://github.com/notofonts/noto-cjk/releases/download/Serif2.003/14_NotoSerifSC.zip
    curl -fL -o 18_NotoSansSC.zip \\
      https://github.com/notofonts/noto-cjk/releases/download/Sans2.004/18_NotoSansSC.zip
    python3 tools/subset-fonts.py --check-archives .
    unzip -j 14_NotoSerifSC.zip 'SubsetOTF/SC/NotoSerifSC-*.otf' -d upstream
    unzip -j 18_NotoSansSC.zip  'NotoSansSC-*.otf' -d upstream

## 许可

思源宋体 / 思源黑体是 **SIL Open Font License 1.1**。三义务的落点：

1. **附全文** —— `LICENSES/SIL-OFL-1.1.txt`（与本脚本同批提交）；
2. **保留字体名** —— 子集化时传 `--name-IDs='*'`，本脚本的 `--check` 会扫字节验证；
3. **不单独售卖** —— 无操作，这里只是随应用分发。
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "fonts"

#: 四个随包文件：(上游文件名, 产物文件名, 字体文件里**必须还在**的文本)。
#:
#: 第三项里前三条是 OFL 义务②的判据。它**不是**"文件名对"—— 子集化时少传
#: `--name-IDs='*'` 会把 `name` 表整张剥掉，产物照常能用、体积还更小，
#: 但版权声明与许可声明就没了，而没有任何东西会报错。
#:
#: 第四项（`Bold` / `Regular`）是**字重**的判据，加它是因为前三条拦不住一件事：
#: 同族的 Regular 与 Bold 两份文件，**族名、版权行、许可声明逐字相同** ——
#: 把两个文件的内容对调（发布脚本里复制粘贴写错一行就会发生），前三条
#: **全部照常通过**，文件名也还是对的，而后果是中文加粗静默失效（Typst 不合成
#: 粗体，见文件头）。实测 2026-09-20：`name` 表里 `Bold` 在 Bold 产物里出现 4 次、
#: 在 Regular 产物里 0 次，`Regular` 反之（3 次 / 0 次）—— 所以这一项抓得住互换。
SUBSETS: list[tuple[str, str, tuple[str, ...]]] = [
    (
        "NotoSerifSC-Regular.otf",
        "NotoSerifSC-Regular.otf",
        ("Noto Serif SC", "Adobe", "SIL Open Font License", "Regular"),
    ),
    (
        "NotoSerifSC-Bold.otf",
        "NotoSerifSC-Bold.otf",
        ("Noto Serif SC", "Adobe", "SIL Open Font License", "Bold"),
    ),
    (
        "NotoSansSC-Regular.otf",
        "NotoSansSC-Regular.otf",
        ("Noto Sans SC", "Adobe", "SIL Open Font License", "Regular"),
    ),
    (
        "NotoSansSC-Bold.otf",
        "NotoSansSC-Bold.otf",
        ("Noto Sans SC", "Adobe", "SIL Open Font License", "Bold"),
    ),
]

ARCHIVE_SHA256 = {
    "14_NotoSerifSC.zip": "c58cd035ab2adb003510846db9ec80c35b1b97755d329486c3a1e88edfe6e98e",
    "18_NotoSansSC.zip": "4d107c09ada479d3e48b6e78c83835773cbd9214bf6e12cdb7b60f8e068292ec",
}

UPSTREAM_SHA256 = {
    "NotoSansSC-Bold.otf": "c6cb5a93abaa9edc8ee7463b7ebb7f42d618d40e6ed2f7a5371c97b0b64767c0",
    "NotoSansSC-Regular.otf": "faa6c9df652116dde789d351359f3d7e5d2285a2b2a1f04a2d7244df706d5ea9",
    "NotoSerifSC-Bold.otf": "24693d48bdb9152f0a06b02af625638a1097abd6de4010ebba027f6e82710527",
    "NotoSerifSC-Regular.otf": "e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3",
}

SUBSET_SHA256 = {
    "NotoSansSC-Bold.otf": "a50dced5536cb308f3d2d162a1d95c4b39afc68c45188b855ad94b45c3275f75",
    "NotoSansSC-Regular.otf": "29efb3b463dbce299ac6a0385ff1b3b89a237780ce10352a07f06f48c7624dc8",
    "NotoSerifSC-Bold.otf": "4bbd887c85ede77da9fd2acc440bcfd553b2f7c0da565a39189510540a97f68d",
    "NotoSerifSC-Regular.otf": "b148134b86c4dd3aff995f653480daec36f6cbefa5e468ede606d38c2cf17ca9",
}

#: 四个文件加起来的上限。实测 5.4MB，留一点余量。
#:
#: 这条断言的意义不是"省空间"，是**换上游版本时会响** —— 思源字体哪天换了
#: 轮廓表达方式让子集涨到 8MB，`docs/02` §6.3 的门槛就被悄悄吃掉了。
MAX_TOTAL_BYTES = 6 * 1024 * 1024

#: 单个文件的合理区间。太小说明字表算错了，太大说明没子集成功。
MIN_FILE_BYTES = 200 * 1024
MAX_FILE_BYTES = 4 * 1024 * 1024

#: OTF / TTF 的文件魔数。
FONT_MAGIC = (b"OTTO", b"\x00\x01\x00\x00", b"true", b"ttcf")

#: 中文排版常用、但不在 GB2312 里的标点。
EXTRA_PUNCTUATION = "　、。〈〉《》「」『』【】〔〕〖〗…—–·×÷±°′″‰％‘’“”•"


def common_chars() -> list[str]:
    """随包字体要覆盖的字符集。口径见文件头那张表。"""
    chars: set[str] = set()
    chars.update(chr(code) for code in range(0x20, 0x7F))

    # GB2312 一级汉字（0xB0A1–0xD7F9 是最后一个一级汉字，后面几个码位是空的，
    # 所以靠 `decode` 抛异常来跳过，而不是靠把上界写死）。
    for hi in range(0xB0, 0xD8):
        for lo in range(0xA1, 0xFF):
            try:
                chars.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                continue

    # GB2312 的符号区（全角标点、序号、罗马数字、制表符…）。
    for hi in range(0xA1, 0xAA):
        for lo in range(0xA1, 0xFF):
            try:
                chars.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                continue

    chars.update(EXTRA_PUNCTUATION)
    return sorted(chars)


def level1_hanzi() -> list[str]:
    """GB2312 一级汉字。**单独抽出来是为了让测试能断言"二级字不在字表里"**。"""
    out: set[str] = set()
    for hi in range(0xB0, 0xD8):
        for lo in range(0xA1, 0xFF):
            try:
                out.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                continue
    return sorted(out)


def level2_hanzi() -> list[str]:
    """GB2312 二级汉字（**有意不带**，见文件头）。测试拿它做反向断言。"""
    out: set[str] = set()
    for hi in range(0xD8, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                out.add(bytes([hi, lo]).decode("gb2312"))
            except UnicodeDecodeError:
                continue
    return sorted(out)


def font_names_present(path: Path, names: list[str]) -> list[str]:
    """字体文件里找不到的名字。

    不引 fontTools：`name` 表里的字符串是 **UTF-16BE 明文**，直接扫字节就够。
    这条判据守的是 OFL 义务②（保留字体名）—— 子集化时少传一个参数就会红。
    """
    data = path.read_bytes()
    return [name for name in names if name.encode("utf-16-be") not in data]


def font_total(out_dir: Path) -> int:
    """四个产物的字节数之和（缺文件的按 0 计）。"""
    total = 0
    for _upstream, name, _must_keep in SUBSETS:
        path = out_dir / name
        if path.is_file():
            total += path.stat().st_size
    return total


def digest_problems(directory: Path, expected: dict[str, str]) -> list[str]:
    problems = []
    for name, digest in expected.items():
        path = directory / name
        if not path.is_file():
            problems.append(f"{name} 不在 {directory}")
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != digest:
            problems.append(f"{name} SHA-256 不匹配，预期 {digest}，实测 {actual}")
    return problems


def problems_of(out_dir: Path) -> list[str]:
    """产物的全部问题。**空列表 = 通过。**

    ⚠️ 这个函数单独抽出来，是为了让测试能问"红在**哪一项**上" —— 只看
    `check()` 的返回值 0/1 是**不够**的：一个坏产物常常**同时**命中好几条判据
    （截断成 1KB 的产物既"太小"、又"名字没了"），于是把其中**任意一条**判据删掉，
    返回值还是 1、用例照旧全绿 —— 那正是"判据被删了却没人发现"的形状。

    这是 T11c 的突变验证**实测**抓到的：三条判据（太小 / 文件头 / 总量）各删一条，
    `pnpm test:tools` 全绿。判据本身没坏，是**测试问的问题太粗**。
    """
    problems = digest_problems(out_dir, SUBSET_SHA256)

    for _upstream, name, must_keep in SUBSETS:
        path = out_dir / name
        if not path.is_file():
            continue

        size = path.stat().st_size
        if size < MIN_FILE_BYTES:
            problems.append(f"{name} 只有 {size} 字节，像是字表算空了")
        elif size > MAX_FILE_BYTES:
            problems.append(f"{name} 有 {size / 1048576:.1f}MB，像是没子集成功")

        head = path.read_bytes()[:4]
        if head not in FONT_MAGIC:
            problems.append(f"{name} 的文件头是 {head!r}，不是字体")

        missing = font_names_present(path, list(must_keep))
        if missing:
            problems.append(
                f"{name} 里找不到 {missing} —— 族名 / 版权行 / 许可声明（OFL 义务②）"
                "与字重标记都必须在字体里：少传 --name-IDs=* 会把 name 表整张剥掉，"
                "而同族两个字重的文件内容对调会让字重标记对不上"
                "（后果是中文加粗静默失效，没有任何别的判据会响）"
            )

    total = font_total(out_dir)
    if total > MAX_TOTAL_BYTES:
        problems.append(
            f"四个文件合计 {total / 1048576:.1f}MB，超过 {MAX_TOTAL_BYTES / 1048576:.0f}MB "
            "—— 这会吃掉 docs/02 §6.3 的'安装包 < 15MB'，先看文件头的字表口径再决定"
        )

    return problems


def check(out_dir: Path) -> int:
    """校验产物并打印。CI 走这条路，不需要 fontTools。"""
    problems = problems_of(out_dir)
    if problems:
        for problem in problems:
            print(f"::error::{problem}")
        return 1

    print(
        f"字体产物：{len(SUBSETS)} 个文件，合计 {font_total(out_dir) / 1048576:.2f}MB，"
        "版权声明、许可声明与字重标记都在。"
    )
    return 0


def generate(upstream: Path, out_dir: Path) -> int:
    pyftsubset = shutil.which("pyftsubset")
    if pyftsubset is None:
        sibling = Path(sys.executable).parent / "pyftsubset"
        pyftsubset = str(sibling) if sibling.is_file() else None
    if pyftsubset is None:
        print(
            "::error::找不到 pyftsubset（fontTools 的子集化入口）。\n"
            "  装法：<venv>/bin/python -m pip install fonttools"
        )
        return 2

    problems = digest_problems(upstream, UPSTREAM_SHA256)
    if problems:
        for problem in problems:
            print(f"::error::{problem}")
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    chars = common_chars()
    print(f"字表：{len(chars)} 个字符（一级汉字 {len(level1_hanzi())} 个）")
    # 先验证四个结果，生成中途失败时仍可使用上一次的随包字体。
    with tempfile.TemporaryDirectory(dir=out_dir) as tmp:
        staged = Path(tmp)
        text_file = staged / "characters.txt"
        text_file.write_text("".join(chars), encoding="utf-8")
        for upstream_name, out_name, _must in SUBSETS:
            src = upstream / upstream_name
            dst = staged / out_name
            proc = subprocess.run(
                [
                    pyftsubset,
                    str(src),
                    f"--text-file={text_file}",
                    f"--output-file={dst}",
                    # 中文排版要靠 OpenType 特性（标点挤压、竖排替代…），一个都不能丢。
                    "--layout-features=*",
                    # OFL 义务②：保留字体名。
                    "--name-IDs=*",
                    "--name-languages=*",
                    # CFF 的子程序在子集化后容易出问题，展开成直白的轮廓更稳。
                    "--desubroutinize",
                    "--drop-tables+=DSIG",
                ],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                print(f"::error::子集化 {upstream_name} 失败：{proc.stderr.strip()[:400]}")
                return 1
            print(
                f"  {out_name:28} {src.stat().st_size / 1048576:6.1f}MB → "
                f"{dst.stat().st_size / 1048576:.2f}MB"
            )
        if check(staged) != 0:
            return 1
        for _src, name, _must in SUBSETS:
            (staged / name).replace(out_dir / name)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 / 校验随包的中文字体子集")
    parser.add_argument("--upstream", help="上游 OTF 所在目录（生成时必需）")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="产物目录")
    parser.add_argument("--check", action="store_true", help="只校验产物，不生成")
    parser.add_argument("--check-archives", type=Path, metavar="DIR", help="校验解压前的两个上游 ZIP")
    args = parser.parse_args()

    if args.check_archives is not None:
        if args.check or args.upstream:
            parser.error("--check-archives 单独使用")
        problems = digest_problems(args.check_archives, ARCHIVE_SHA256)
        for problem in problems:
            print(f"::error::{problem}")
        if problems:
            return 1
        print("两个上游 ZIP 的 SHA-256 校验通过。")
        return 0

    out_dir = Path(args.out)

    if args.check:
        return check(out_dir)

    if not args.upstream:
        parser.error("生成时要给 --upstream（或改用 --check 只校验）")
    return generate(Path(args.upstream), out_dir)


if __name__ == "__main__":
    sys.exit(main())
