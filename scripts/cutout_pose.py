"""
把生成图里的宠物抠出来，统一成 public/pet/zodiac 用的规格。

生成的图没有真正的 alpha 通道：模型会把「透明」画成白/浅灰棋盘格，或者直接给纯白底。
这里按「无彩且够亮」判定背景，并且只删掉与画面边框连通的区域，
避免把宠物身上的白色高光也挖成洞；最后收缩 1px 去掉白边。

用法：
    python scripts/cutout_pose.py <输入.png> <输出.webp> [--height 480]
"""
from __future__ import annotations

import argparse
import pathlib
from collections import deque

import numpy as np
from PIL import Image, ImageFilter


def background_mask(rgb: np.ndarray, tol: int = 12, floor: int = 196) -> np.ndarray:
    """无彩（三个通道差值小）且够亮 → 候选背景。"""
    mx = rgb.max(axis=2).astype(np.int16)
    mn = rgb.min(axis=2).astype(np.int16)
    return ((mx - mn) <= tol) & (mn >= floor)


def border_connected(mask: np.ndarray) -> np.ndarray:
    """只保留与边框连通的候选背景，宠物内部的白色高光因此不会被挖掉。"""
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    q: deque[tuple[int, int]] = deque()

    for x in range(w):
        for y in (0, h - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if mask[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                q.append((ny, nx))
    return seen


def cutout(src: pathlib.Path) -> Image.Image:
    rgb = np.array(Image.open(src).convert("RGB"))
    fg = ~border_connected(background_mask(rgb))

    alpha = Image.fromarray((fg * 255).astype(np.uint8), mode="L")
    # 先收 1px 去掉边缘混进去的白边，再轻微羽化，避免锯齿
    alpha = alpha.filter(ImageFilter.MinFilter(3))
    alpha = alpha.filter(ImageFilter.GaussianBlur(0.7))

    out = Image.fromarray(rgb).convert("RGBA")
    out.putalpha(alpha)
    return out.crop(out.split()[-1].getbbox())


def normalize(im: Image.Image, height: int = 480) -> Image.Image:
    """按高度归一，所有生肖共用同一套渲染尺寸假设。"""
    scale = height / im.height
    w = max(1, round(im.width * scale))
    return im.resize((w, height), Image.LANCZOS)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--height", type=int, default=480)
    args = ap.parse_args()

    src = pathlib.Path(args.src)
    dst = pathlib.Path(args.dst)
    dst.parent.mkdir(parents=True, exist_ok=True)

    im = normalize(cutout(src), args.height)
    im.save(dst, "WEBP", quality=88, method=6)
    print(f"{dst} {im.width}x{im.height} {dst.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
