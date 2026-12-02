#!/usr/bin/env python3
"""Restore binary runtime assets from the base64 JSON parts committed to this repo."""
from __future__ import annotations

import base64
import json
from pathlib import Path

root = Path("cloud-assets")
count = 0
for part in sorted(root.glob("*.json")):
    payload = json.loads(part.read_text(encoding="utf-8"))
    for item in payload.get("files", []):
        target = Path(item["path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(base64.b64decode(item["base64"]))
        count += 1
print(f"restored {count} binary assets")
