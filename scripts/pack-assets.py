#!/usr/bin/env python3
"""把 public/pet 下的二进制素材打成分包的 base64 JSON，供云端构建还原。

GitHub 上的仓库只放文本文件，图片靠这些分包搬运；`scripts/decode-assets.py`
在 CI 里反向还原。分包大小控制在 700KB 左右，单个文件提交不会过大。

用法：
    python scripts/pack-assets.py            # 重新生成 cloud-assets/
    python scripts/pack-assets.py --check    # 只校验现有分包是否覆盖全部素材
"""
from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "public" / "pet"
OUT = ROOT / "cloud-assets"
# 每个分包里 base64 文本的预算（字符数）
PART_BUDGET = 700_000


def collect() -> list[Path]:
    return sorted(p for p in SRC.rglob("*") if p.is_file())


def pack() -> None:
    files = collect()
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("part-*.json"):
        old.unlink()

    parts: list[list[dict]] = []
    current: list[dict] = []
    size = 0
    for f in files:
        b64 = base64.b64encode(f.read_bytes()).decode()
        item = {"path": f.relative_to(ROOT).as_posix(), "base64": b64}
        if current and size + len(b64) > PART_BUDGET:
            parts.append(current)
            current, size = [], 0
        current.append(item)
        size += len(b64)
    if current:
        parts.append(current)

    for i, items in enumerate(parts):
        dst = OUT / f"part-{i:03d}.json"
        dst.write_text(json.dumps({"files": items}, separators=(",", ":")), encoding="utf-8")
        print(f"{dst.name}: {len(items)} files, {dst.stat().st_size // 1024}KB")
    print(f"共 {len(files)} 个素材 → {len(parts)} 个分包")


def check() -> None:
    want = {p.relative_to(ROOT).as_posix() for p in collect()}
    got: set[str] = set()
    for part in sorted(OUT.glob("part-*.json")):
        payload = json.loads(part.read_text(encoding="utf-8"))
        got |= {f["path"] for f in payload.get("files", [])}
    missing = sorted(want - got)
    extra = sorted(got - want)
    print(f"素材 {len(want)}，分包覆盖 {len(got)}")
    if missing:
        print("缺失：", missing[:10])
    if extra:
        print("多余：", extra[:10])
    if not missing and not extra:
        print("一致")


if __name__ == "__main__":
    check() if "--check" in sys.argv else pack()
