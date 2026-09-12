#!/usr/bin/env python3
"""生成 MarkdownBuddy 的图标源图。

## 为什么手写 PNG 而不是用 Pillow

图标是一次性构建产物，为它引入 Pillow（以及连带的一堆二进制轮子）不值得。
PNG 的最小可用写法就是 IHDR + IDAT + IEND，用标准库 `zlib` 压缩扫描行即可 ——
三十行代码换掉一个图像库依赖。

## 为什么颜色要从令牌里读

图标的蓝色就是 `--mb-color-accent`。如果这里再写一遍十六进制，
调色板一改图标就不跟着变了 —— 那正是令牌体系要消灭的那类问题。
所以优先读 `packages/md-tokens/dist/tokens.json`；读不到时才退回内置值并**明说**，
免得"悄悄用了一份过期的颜色"。

用法：
    python3 tools/gen-icon.py
产出：
    apps/desktop/src-tauri/icons/source.png   （1024×1024 RGBA）
之后交给 `tauri icon` 生成 .icns / .ico / 各尺寸 PNG。
"""

from __future__ import annotations

import json
import struct
import sys
import zlib
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
TOKENS_JSON = REPO / "packages" / "md-tokens" / "dist" / "tokens.json"
OUT = REPO / "apps" / "desktop" / "src-tauri" / "icons" / "source.png"

SIZE = 1024

# 读不到令牌产物时的兜底值（与 tokens.ts 的 light 主题一致）。
FALLBACK = {"accent": "#2563eb", "bg": "#ffffff", "bgSubtle": "#f7f7f8"}


def load_palette() -> tuple[dict[str, str], str]:
    """返回 (调色板, 来源说明)。"""
    try:
        raw = json.loads(TOKENS_JSON.read_text(encoding="utf-8"))
        light = raw["themes"]["light"]
        return (
            {
                "accent": light["accent"],
                "bg": light["bg"],
                "bgSubtle": light["bgSubtle"],
            },
            f"packages/md-tokens/dist/tokens.json（accent={light['accent']}）",
        )
    except (OSError, KeyError, ValueError) as exc:
        print(f"  ! 读不到令牌产物（{exc.__class__.__name__}），退回内置值", file=sys.stderr)
        return dict(FALLBACK), "内置兜底值（先跑 pnpm tokens 可让它跟随令牌）"


def rgb(hex_color: str) -> tuple[int, int, int]:
    body = hex_color.lstrip("#")
    return (int(body[0:2], 16), int(body[2:4], 16), int(body[4:6], 16))


def rounded_rect_coverage(
    x: float, y: float, left: float, top: float, right: float, bottom: float, radius: float
) -> float:
    """圆角矩形在 (x,y) 处的覆盖率，1px 抗锯齿。

    用有符号距离场算，不用超采样 —— 1024² 逐像素超采样在纯 Python 里太慢。
    距离场的好处是边缘平滑程度与尺寸无关，缩到 32px 也不会有锯齿。
    """
    cx, cy = (left + right) / 2, (top + bottom) / 2
    hx, hy = (right - left) / 2 - radius, (bottom - top) / 2 - radius
    dx = abs(x - cx) - hx
    dy = abs(y - cy) - hy
    ox, oy = max(dx, 0.0), max(dy, 0.0)
    dist = (ox * ox + oy * oy) ** 0.5 + min(max(dx, dy), 0.0) - radius
    return min(max(0.5 - dist, 0.0), 1.0)


def blend_into(buf: bytearray, offset: int, src: tuple[int, int, int], alpha: float) -> None:
    """把 src 以 alpha 混合进 buf[offset:offset+4]（**原地**写入）。

    ⚠️ 不要写成 `blend(buf[offset:offset+4], ...)` —— bytearray 的切片是**副本**，
    改副本不会有任何效果，而且不报错。第一版就是这么写的，产出了一张全透明的图标，
    直到把 PNG 解出来采样才发现。所以这里坚持用偏移量写入。
    """
    if alpha <= 0:
        return
    inv = 1.0 - alpha
    buf[offset] = round(buf[offset] * inv + src[0] * alpha)
    buf[offset + 1] = round(buf[offset + 1] * inv + src[1] * alpha)
    buf[offset + 2] = round(buf[offset + 2] * inv + src[2] * alpha)
    buf[offset + 3] = round(buf[offset + 3] * inv + 255 * alpha)


def build_pixels(palette: dict[str, str]) -> bytearray:
    accent = rgb(palette["accent"])
    page = rgb(palette["bg"])
    line = rgb(palette["bgSubtle"])

    # 图层：从下到上依次覆盖。每层是 (圆角矩形, 颜色)。
    # 形状刻意做得极简 —— 图标最常出现在 32px，那里只容得下"一块蓝底 + 一张白纸 +
    # 一个表格栅格"。多画一根线都会糊成一团。
    margin = SIZE * 0.09
    radius = SIZE * 0.225
    squircle = (margin, margin, SIZE - margin, SIZE - margin)

    page_left, page_top = SIZE * 0.285, SIZE * 0.215
    page_right, page_bottom = SIZE - page_left, SIZE - page_top
    page_radius = SIZE * 0.035

    # 表格栅格：3 列 × 2 行。
    grid_left, grid_right = page_left + SIZE * 0.11, page_right - SIZE * 0.11
    grid_top = page_top + SIZE * 0.30
    grid_bottom = page_bottom - SIZE * 0.135
    cols = 3
    rows = 2
    cell_gap = SIZE * 0.028
    grid_radius = SIZE * 0.014

    pixels = bytearray(SIZE * SIZE * 4)
    for py in range(SIZE):
        y = py + 0.5
        row_base = py * SIZE * 4
        for px in range(SIZE):
            x = px + 0.5
            i = row_base + px * 4

            # 1) 圆角蓝底
            a = rounded_rect_coverage(x, y, *squircle, radius)
            if a <= 0:
                continue
            blend_into(pixels, i, accent, a)

            # 2) 白色纸面
            a = rounded_rect_coverage(x, y, page_left, page_top, page_right, page_bottom, page_radius)
            blend_into(pixels, i, page, a)

            # 3) 纸面上的两个假标题条
            for bar_top, bar_bottom, bar_right_ratio in (
                (page_top + SIZE * 0.115, page_top + SIZE * 0.165, 0.62),
                (page_top + SIZE * 0.205, page_top + SIZE * 0.245, 0.44),
            ):
                a = rounded_rect_coverage(
                    x, y, grid_left, bar_top, grid_left + (grid_right - grid_left) * bar_right_ratio, bar_bottom, SIZE * 0.018
                )
                blend_into(pixels, i, accent, a * 0.92)

            # 4) 表格栅格
            cell_w = (grid_right - grid_left - cell_gap * (cols - 1)) / cols
            cell_h = (grid_bottom - grid_top - cell_gap * (rows - 1)) / rows
            for r in range(rows):
                for c in range(cols):
                    cl = grid_left + c * (cell_w + cell_gap)
                    ct = grid_top + r * (cell_h + cell_gap)
                    a = rounded_rect_coverage(x, y, cl, ct, cl + cell_w, ct + cell_h, grid_radius)
                    # 第一行当作表头，用强调色；第二行当作数据行，用浅底。
                    blend_into(pixels, i, accent if r == 0 else line, a)

    return pixels


def self_check(pixels: bytearray, palette: dict[str, str]) -> list[str]:
    """生成后自检：确认真的画上了东西。

    没有这一步的话，"全部透明"和"正常出图"在文件层面看起来都只是"一个几 KB 的 PNG"。
    第一版正是如此：脚本退出码 0、文件正常生成，但里面一个像素都没画。
    """
    problems: list[str] = []
    total = SIZE * SIZE

    opaque = sum(1 for i in range(3, len(pixels), 4) if pixels[i] > 250)
    if opaque < total * 0.5:
        problems.append(f"不透明像素只占 {opaque / total:.1%}，画布基本是空的")

    accent = rgb(palette["accent"])
    accent_hits = sum(
        1
        for i in range(0, len(pixels), 4)
        if (pixels[i], pixels[i + 1], pixels[i + 2]) == accent
    )
    if accent_hits < total * 0.01:
        problems.append(f"纯强调色的像素只有 {accent_hits} 个，前景图形可能没画上")

    page = rgb(palette["bg"])
    page_hits = sum(
        1
        for i in range(0, len(pixels), 4)
        if (pixels[i], pixels[i + 1], pixels[i + 2]) == page
    )
    if page_hits < total * 0.01:
        problems.append(f"纯纸面色的像素只有 {page_hits} 个，纸面可能没画上")

    if not problems:
        print(
            f"  自检通过：不透明 {opaque / total:.1%}、强调色 {accent_hits / total:.1%}、"
            f"纸面 {page_hits / total:.1%}"
        )
    return problems


def write_png(path: Path, pixels: bytearray) -> None:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            struct.pack(">I", len(payload))
            + tag
            + payload
            + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)
        )

    # 每行前面要有一个滤波器字节；这里统一用 0（None），因为图块少、压缩率已经够好。
    raw = bytearray()
    stride = SIZE * 4
    for y in range(SIZE):
        raw.append(0)
        raw += pixels[y * stride : (y + 1) * stride]

    ihdr = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def main() -> int:
    palette, source = load_palette()
    print(f"图标配色来源：{source}")

    pixels = build_pixels(palette)

    problems = self_check(pixels, palette)
    if problems:
        for problem in problems:
            print(f"  ✗ {problem}", file=sys.stderr)
        print("自检未通过，**不写出文件**（免得又得到一张看不出来的空图标）。", file=sys.stderr)
        return 1

    write_png(OUT, pixels)
    print(f"已生成 {OUT.relative_to(REPO)}（{SIZE}×{SIZE}，{OUT.stat().st_size} 字节）")
    print("下一步：pnpm --filter @markdownbuddy/desktop exec tauri icon src-tauri/icons/source.png")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
