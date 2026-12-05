"""Generate non-sensitive OBS test assets: color-bar PNG and a sine-tone WAV."""
import math
import struct
import sys
import wave
import zlib
from pathlib import Path

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)

# 1280x720 SMPTE-like color bars
W, H = 1280, 720
bars = [(192, 192, 192), (192, 192, 0), (0, 192, 192), (0, 192, 0),
        (192, 0, 192), (192, 0, 0), (0, 0, 192)]
rows = bytearray()
for y in range(H):
    rows.append(0)  # filter: none
    for x in range(W):
        if y < H * 2 // 3:
            r, g, b = bars[x * len(bars) // W]
        else:
            v = x * 255 // (W - 1)  # grayscale ramp
            r = g = b = v
        rows += bytes((r, g, b))


def chunk(tag, data):
    c = tag + data
    return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)


png = b"\x89PNG\r\n\x1a\n"
png += chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(bytes(rows), 9))
png += chunk(b"IEND", b"")
(out / "test-pattern.png").write_bytes(png)

# 10 s, 48 kHz, stereo, 1 kHz sine at -12 dBFS
rate, secs, freq, amp = 48000, 10, 1000.0, 10 ** (-12 / 20)
with wave.open(str(out / "tone-1khz.wav"), "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(rate)
    frames = bytearray()
    for i in range(rate * secs):
        s = int(amp * 32767 * math.sin(2 * math.pi * freq * i / rate))
        frames += struct.pack("<hh", s, s)
    w.writeframes(bytes(frames))

print("ok", sorted(p.name for p in out.iterdir()))
