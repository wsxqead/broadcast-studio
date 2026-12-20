"""Builds apps/desktop/brand/app.ico from the Onframe app-icon geometry (Phase 11, D-92).

Pure standard library (no Pillow): the icon is a flat rounded square with the OF monogram,
rasterised with 4x4 supersampling for each size and stored as PNG entries in the ICO.
Geometry = apps/desktop/brand/app-icon.svg (rounded square 64/rx14, mark scaled .8 at 6.4,6.4).
Usage: py -I scripts/brand/make-icon.py
"""
import math, os, struct, zlib

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(REPO, "apps", "desktop", "brand", "app.ico")
BG = (0x12, 0x16, 0x1D)
FG = (0x4A, 0x67, 0xFF)
F_POLY = [(22, 14), (64, 14), (64, 23), (31, 23), (31, 32), (50, 32), (50, 41), (31, 41), (31, 52), (22, 52)]


def in_poly(x, y, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def in_round_rect(x, y, r=14.0):  # 64x64 grid
    if not (0 <= x <= 64 and 0 <= y <= 64):
        return False
    cx = min(max(x, r), 64 - r)
    cy = min(max(y, r), 64 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_mark(u, v):  # mark coordinates (64 grid)
    d = math.hypot(u - 32, v - 32)
    in_ring = 20 <= d <= 30 and not (26 <= u <= 72 and 10.5 <= v <= 26.5)
    return in_ring or in_poly(u, v, F_POLY)


def render(size, ss=4):
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            cov = bg = fg = 0
            for sy in range(ss):
                for sx in range(ss):
                    x = (px + (sx + 0.5) / ss) * 64 / size
                    y = (py + (sy + 0.5) / ss) * 64 / size
                    if in_round_rect(x, y):
                        cov += 1
                        if in_mark((x - 6.4) / 0.8, (y - 6.4) / 0.8):
                            fg += 1
                        else:
                            bg += 1
            n = ss * ss
            if cov == 0:
                row += bytes((0, 0, 0, 0))
                continue
            r = (BG[0] * bg + FG[0] * fg) // cov
            g = (BG[1] * bg + FG[1] * fg) // cov
            b = (BG[2] * bg + FG[2] * fg) // cov
            row += bytes((r, g, b, 255 * cov // n))
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
pngs = [render(s) for s in sizes]
head = struct.pack("<HHH", 0, 1, len(sizes))
off = 6 + 16 * len(sizes)
entries = b""
for s, p in zip(sizes, pngs):
    entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(p), off)
    off += len(p)
with open(OUT, "wb") as f:
    f.write(head + entries + b"".join(pngs))
print("wrote", OUT, os.path.getsize(OUT), "bytes,", len(sizes), "sizes")
