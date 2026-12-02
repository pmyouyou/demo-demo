#!/usr/bin/env python3
"""Generate placeholder Tauri icons using only the Python standard library.

The cloud builder receives no binary files, so it recreates valid PNG/ICO/ICNS
files here. The artwork is procedural and does not affect compilation.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

OUT = Path("src-tauri/icons")
OUT.mkdir(parents=True, exist_ok=True)


def png(size: int, rgb: tuple[int, int, int]) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    for _ in range(size):
        raw.append(0)  # filter type 0
        raw.extend(bytes(rgb) * size)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def ico(sizes: list[int], rgb: tuple[int, int, int]) -> bytes:
    images = [(s, png(s, rgb)) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = b""
    for size, data in images:
        entries += struct.pack(
            "<BBBBHHII",
            size if size < 256 else 0,
            size if size < 256 else 0,
            0,
            0,
            1,
            32,
            len(data),
            offset,
        )
        offset += len(data)
    return header + entries + b"".join(data for _, data in images)


def icns(rgb: tuple[int, int, int]) -> bytes:
    # One ic07 (128x128 PNG) entry is sufficient for tooling that validates the file.
    data = png(128, rgb)
    return b"icns" + struct.pack(">I", 8 + len(data)) + b"ic07" + struct.pack(">I", len(data)) + data


COLOR = (86, 156, 214)
(OUT / "32x32.png").write_bytes(png(32, COLOR))
(OUT / "128x128.png").write_bytes(png(128, COLOR))
(OUT / "icon.ico").write_bytes(ico([16, 32, 48, 64, 128, 256], COLOR))
(OUT / "icon.icns").write_bytes(icns(COLOR))
print("generated icons in", OUT)
