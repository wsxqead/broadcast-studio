#!/usr/bin/env bash
# Phase 6: samples the MediaMTX API of the three local test servers (127.0.0.1 only)
# every 2 s into <out> as "time port name ready tracks bytes". Stop it by killing its PID.
# Usage: poll-mtx.sh <out-file>
out=$1; : > "$out"
while true; do
  for pair in 1935:9997 1936:9987 1937:9977; do
    port=${pair%%:*}; api=${pair##*:}
    curl -s --max-time 1 "http://127.0.0.1:$api/v3/paths/list" 2>/dev/null | py -I -c '
import sys, json, time
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for i in d.get("items", []):
    print(time.strftime("%H:%M:%S"), sys.argv[1], i["name"], i.get("ready"), ",".join(i.get("tracks", [])), i.get("inboundBytes", i.get("bytesReceived", 0)))
' "${pair%%:*}" >> "$out"
  done
  sleep 2
done
