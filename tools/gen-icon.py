#!/usr/bin/env python3
"""生成 MarkdownBuddy 的图标源图。

## 为什么手写 PNG 而不是用 Pillow

图标是一次性构建产物，为它引入 Pillow（以及连带的一堆二进制轮子）不值得。
PNG 的最小可用写法就是 IHDR + IDAT + IEND，用标准库 `zlib` 压缩扫描行即可 ——
三十行代码换掉一个图像库依赖。

## 为什么颜色要从令牌里读

图标的陶红色就是 `--mb-color-accent`。如果这里再写一遍十六进制，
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
FALLBACK = {"accent": "#98432f", "bg": "#fbf8f1", "bgSubtle": "#f1ede4"}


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
    # A compact serif m. The three feet stay separate at 16 px.
    pixels = bytearray(SIZE * SIZE * 4)
    for py in range(SIZE):
        y = py + 0.5
        for px in range(SIZE):
            x = px + 0.5
            i = (py * SIZE + px) * 4
            blend_into(pixels, i, accent, rounded_rect_coverage(x, y, 65, 65, 959, 959, 202))
            if not (145 < x < 880 and 280 < y < 742):
                continue
            ink = rounded_rect_coverage(x, y, 166, 337, 300, 394, 10)
            for stem in (255, 498, 741):
                ink = max(ink, rounded_rect_coverage(x, y, stem - 54, 455 if stem > 255 else 337, stem + 54, 701, 6))
                ink = max(ink, rounded_rect_coverage(x, y, stem - 96, 678, stem + 96, 730, 10))
            if y < 480:
                for center in (381, 624):
                    outer = 157 - (((x - center) * 1.04) ** 2 + (y - 480) ** 2) ** 0.5
                    inner = (((x - center + 9) * 1.13) ** 2 + (y - 480) ** 2) ** 0.5 - 83
                    ink = max(ink, min(1.0, outer + 0.5, inner + 0.5))
            blend_into(pixels, i, page, ink)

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
