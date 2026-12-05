"""Continuity check of a stream recorded from the test server.

Runs ffprobe on a FLV pulled with `ffmpeg -c copy` and reports, per stream:
packet count, time span, largest gap between consecutive packets and the
number of non-increasing timestamps. A healthy 30/60 fps stream has video
gaps around 33/17 ms; a gap of seconds means the receiver saw an interruption.
Usage: analyze-flv.py <ffprobe.exe> <file.flv> [gap_threshold_ms]
"""
import json
import subprocess
import sys

ffprobe, path = sys.argv[1], sys.argv[2]
threshold = float(sys.argv[3]) if len(sys.argv) > 3 else 500.0

out = subprocess.run(
    [ffprobe, "-v", "error", "-show_entries", "packet=stream_index,pts_time,dts_time,flags",
     "-show_entries", "stream=index,codec_type,codec_name,width,height,avg_frame_rate",
     "-of", "json", path],
    capture_output=True, text=True, check=False)
data = json.loads(out.stdout or "{}")
streams = {s["index"]: s for s in data.get("streams", [])}
by_stream = {}
for p in data.get("packets", []):
    t = p.get("dts_time") or p.get("pts_time")
    if t is None:
        continue
    by_stream.setdefault(p["stream_index"], []).append(float(t))

result = {"file": path, "streams": []}
for idx, times in sorted(by_stream.items()):
    s = streams.get(idx, {})
    gaps = [b - a for a, b in zip(times, times[1:])]
    max_gap = max(gaps) * 1000 if gaps else 0.0
    result["streams"].append({
        "type": s.get("codec_type"), "codec": s.get("codec_name"),
        "size": f'{s.get("width")}x{s.get("height")}' if s.get("width") else None,
        "avg_frame_rate": s.get("avg_frame_rate"),
        "packets": len(times),
        "span_s": round(times[-1] - times[0], 3) if len(times) > 1 else 0,
        "max_gap_ms": round(max_gap, 1),
        "gaps_over_threshold": sum(1 for g in gaps if g * 1000 > threshold),
        "non_increasing": sum(1 for g in gaps if g <= 0),
    })
print(json.dumps(result))
