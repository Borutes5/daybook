#!/usr/bin/env python3
"""Draw the Daybook app icons. No third-party libraries."""

import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "icons"


def in_round_rect(u, v, x0, y0, x1, y1, r):
    if u < x0 or u > x1 or v < y0 or v > y1:
        return False
    cx, cy = u, v
    if u < x0 + r and v < y0 + r:
        cx, cy = x0 + r, y0 + r
    elif u > x1 - r and v < y0 + r:
        cx, cy = x1 - r, y0 + r
    elif u < x0 + r and v > y1 - r:
        cx, cy = x0 + r, y1 - r
    elif u > x1 - r and v > y1 - r:
        cx, cy = x1 - r, y1 - r
    else:
        return True
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r


def sample(u, v, inset):
    pine = (20, 94, 69, 255)
    cream = (247, 243, 234, 255)
    saffron = (212, 146, 58, 255)
    if in_round_rect(u, v, inset, inset - 0.01, 1 - inset, 1 - inset + 0.01, 0.055):
        if u < inset + 0.09:
            return saffron
        lines = (
            (inset + 0.16, 0.34, 0.78, 0.40),
            (inset + 0.16, 0.48, 0.70, 0.54),
            (inset + 0.16, 0.62, 0.60, 0.68),
        )
        for x0, y0, x1, y1 in lines:
            if in_round_rect(u, v, x0, y0, x1, y1, 0.018):
                return pine
        return cream
    return pine


def pixel(x, y, w, h, inset):
    acc = [0, 0, 0, 0]
    for sy in (0.25, 0.75):
        for sx in (0.25, 0.75):
            color = sample((x + sx) / w, (y + sy) / h, inset)
            for i in range(4):
                acc[i] += color[i]
    return tuple(channel // 4 for channel in acc)


def png_bytes(w, h, inset):
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw.extend(pixel(x, y, w, h, inset))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")


def write_ico(path, png, size):
    header = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack("<BBBBHHII", size, size, 0, 0, 1, 32, len(png), 22)
    path.write_bytes(header + entry + png)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    files = {
        "apple-touch-icon.png": (180, 0.16),
        "icon-192.png": (192, 0.16),
        "icon-512.png": (512, 0.16),
        "icon-maskable-512.png": (512, 0.20),
        "favicon-32.png": (32, 0.14),
    }
    for name, (size, inset) in files.items():
        data = png_bytes(size, size, inset)
        (OUT / name).write_bytes(data)
        print(f"wrote {name} ({len(data)} bytes)")
    fav = png_bytes(32, 32, 0.14)
    write_ico(ROOT / "favicon.ico", fav, 32)
    print("wrote favicon.ico")


if __name__ == "__main__":
    main()
