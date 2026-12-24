#!/usr/bin/env bash
# Phase 13 reconnect-progress test (p13Test=3): the page streams "Local B"; this script
# stops ONLY the MediaMTX process it started for srv1 after the page logs HOLD, waits,
# starts it again, and lets the page report the attempt counter. Git Bash, no PowerShell.
# Usage: run-p13-reconnect.sh <workdir> [outage_seconds]
# Env: BS_PREVIEW (staged preview folder), BS_MEDIAMTX_EXE. Needs `npm run dev` in apps/desktop/ui.
set -u
work=$1; outage=${2:-14}
exe="$BS_PREVIEW/runtime/bin/64bit/broadcast-studio-desktop.exe"
mkdir -p "$work/recordings"
log="$work/p13Test-3.log"; rm -f "$log"
pids=()
for i in 0 1 2; do
  ( cd "$BS_PREVIEW/servers/srv$i" && exec "$BS_MEDIAMTX_EXE" mediamtx.yml >/dev/null 2>&1 ) &
  pids+=($!)
done
sleep 2
( cd "$(dirname "$exe")" && exec "$exe" --qt --dev-url "http://127.0.0.1:5173/?p13Test=3&autoQuit=1" \
  --settings-dir "$(cygpath -w "$work/settings")" --webview-data "$(cygpath -w "$work/webview-data")" --log "$(cygpath -w "$log")" --recordings "$(cygpath -w "$work/recordings")" >/dev/null 2>&1 ) &
app=$!
waited=0
while kill -0 $app 2>/dev/null && [ $waited -lt 200 ]; do
  if grep -aq "P13TEST HOLD reconnect" "$log" 2>/dev/null && [ -n "${pids[1]:-}" ] && [ "${stopped:-}" != 1 ]; then
    sleep 3
    echo "stopping our MediaMTX srv1 pid ${pids[1]} for ${outage}s"
    kill "${pids[1]}"; stopped=1
    sleep "$outage"
    ( cd "$BS_PREVIEW/servers/srv1" && exec "$BS_MEDIAMTX_EXE" mediamtx.yml >/dev/null 2>&1 ) &
    pids[1]=$!
    echo "restarted srv1 as pid ${pids[1]}"
  fi
  sleep 1; waited=$((waited+1))
done
if kill -0 $app 2>/dev/null; then echo "TIMEOUT: stopping our app pid $app"; kill $app; fi
wait $app 2>/dev/null; code=$?
for p in "${pids[@]}"; do kill $p 2>/dev/null; done
sleep 1
echo "exit=$code"
grep -a "P13TEST" "$log" | sed 's/^.*UI: //' | cut -c1-200
grep -a "RESULT ok app=desktop" "$log" | tail -1 | sed 's/^.*\] //'
