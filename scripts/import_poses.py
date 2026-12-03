"""
把 art/zodiac/gen/raw/<id>_<pose>/ 下生成的姿势图，批量抠图并归一成
public/pet/zodiac/<id>_<pose>.webp，同时输出一张对照条图方便人工验收。

用法：
    python scripts/import_poses.py                # 处理全部
    python scripts/import_poses.py tiger dragon   # 只处理指定生肖
"""
from __future__ import annotations

import pathlib
import sys

from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from cutout_pose import cutout, normalize  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[1]
RAW = ROOT / "art" / "zodiac" / "gen" / "raw"
OUT = ROOT / "public" / "pet" / "zodiac"
PREVIEW = ROOT / ".tmpv"
POSES = ["walk", "run", "sleep", "play"]


def checker(size: int) -> Image.Image:
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    for y in range(0, size, 17):
        for x in range(0, size, 17):
            c = (255, 255, 255, 255) if ((x // 17) + (y // 17)) % 2 == 0 else (216, 222, 232, 255)
            bg.paste(c, (x, y, x + 17, y + 17))
    return bg


def main() -> None:
    want = set(sys.argv[1:])
    if not RAW.exists():
        raise SystemExit(f"没有生成目录：{RAW}")
    PREVIEW.mkdir(exist_ok=True)

    jobs = sorted([d for d in RAW.iterdir() if d.is_dir()])
    for d in jobs:
        sid, _, pose = d.name.rpartition("_")
        if want and sid not in want:
            continue
        raws = sorted(d.glob("*.png"))
        if not raws:
            continue
        im = normalize(cutout(raws[-1]), 480)
        dst = OUT / f"{sid}_{pose}.webp"
        im.save(dst, "WEBP", quality=88, method=6)
        print(f"{dst.name:22s} {im.width}x{im.height} {dst.stat().st_size // 1024}KB")

    # 每个生肖输出一张四姿势对照条，棋盘格背景用来验抠图边缘
    sids = sorted({d.name.rpartition("_")[0] for d in jobs})
    for sid in sids:
        if want and sid not in want:
            continue
        cells = []
        for pose in POSES:
            p = OUT / f"{sid}_{pose}.webp"
            if not p.exists():
                continue
            im = Image.open(p).convert("RGBA")
            im.thumbnail((320, 320), Image.LANCZOS)
            cell = checker(340)
            cell.alpha_composite(im, ((340 - im.width) // 2, (340 - im.height) // 2))
            cells.append(cell.convert("RGB"))
        if cells:
            out = Image.new("RGB", (340 * len(cells), 340), (255, 255, 255))
            for i, c in enumerate(cells):
                out.paste(c, (i * 340, 0))
            out.save(PREVIEW / f"strip_{sid}.png")
            print("preview", PREVIEW / f"strip_{sid}.png")


if __name__ == "__main__":
    main()
