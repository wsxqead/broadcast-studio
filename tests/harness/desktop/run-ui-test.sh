#!/usr/bin/env bash
# Git Bash runner for the dev-server UI scenarios (no PowerShell). Phase 5.6.
# Usage: run-ui-test.sh <test> <mode> <workdir> [--fresh]
# Env (from your shell, nothing personal in this file):
#   BS_PREVIEW   staged preview folder (has runtime\bin\64bit\*.exe, servers\srv0..2)
#   BS_MEDIAMTX_EXE  MediaMTX binary
# Needs `npm run dev` already running in apps/desktop/ui (http://127.0.0.1:5173).
# Starts three localhost MediaMTX servers, runs the app (PID known), waits for exit,
# stops only the processes it started, prints the summary lines.
set -u
test_name=$1; mode=$2; work=$3; fresh=${4:-}
# PURGE_AFTER=1 (last mode of a sequence): on exit and on errors delete the test keys of this
# run's settings scope only (the app does it from app.json credentialScope).
cleanup_keys() {
  if [ "${PURGE_AFTER:-}" = "1" ] && [ -d "$work/settings" ]; then
    "$exe" --purge-credentials --settings-dir "$(cygpath -w "$work/settings")" --log "$(cygpath -w "$work/purge-after.log")" </dev/null >/dev/null 2>&1
  fi
}
trap cleanup_keys EXIT
exe="$BS_PREVIEW/runtime/bin/64bit/broadcast-studio-desktop.exe"
timeout_s=${TIMEOUT_S:-300}
mkdir -p "$work/recordings"
if [ "$fresh" = "--fresh" ] && [ -d "$work/settings" ]; then
  "$exe" --purge-credentials --settings-dir "$(cygpath -w "$work/settings")" --log "$(cygpath -w "$work/purge.log")" </dev/null >/dev/null 2>&1
  rm -rf "$work/settings" "$work/webview-data"
fi
log="$work/$test_name-$mode.log"; rm -f "$log"
pids=()
for i in 0 1 2; do
  ( cd "$BS_PREVIEW/servers/srv$i" && exec "$BS_MEDIAMTX_EXE" mediamtx.yml >/dev/null 2>&1 ) &
  pids+=($!)
done
sleep 2
( cd "$(dirname "$exe")" && exec "$exe" --qt --dev-url "http://127.0.0.1:5173/?$test_name=$mode&autoQuit=1" \
  --settings-dir "$(cygpath -w "$work/settings")" --webview-data "$(cygpath -w "$work/webview-data")" --log "$(cygpath -w "$log")" --recordings "$(cygpath -w "$work/recordings")" \
  ${EXTRA_ARGS:-} >/dev/null 2>&1 ) &
app=$!
waited=0
while kill -0 $app 2>/dev/null && [ $waited -lt $timeout_s ]; do sleep 1; waited=$((waited+1)); done
if kill -0 $app 2>/dev/null; then echo "TIMEOUT: stopping our app pid $app"; kill $app; fi
wait $app 2>/dev/null; code=$?
for p in "${pids[@]}"; do kill $p 2>/dev/null; done
sleep 1
echo "exit=$code"
grep -a "UI: [A-Z]*TEST RESULT" "$log" | tail -1 | sed 's/^.*UI: //'
grep -a "RESULT ok app=desktop" "$log" | tail -1 | sed 's/^.*\] //'
grep -a "EDITORTEST FAIL\|SCENETEST FAIL\|AUDIOTEST FAIL\|DOCKTEST FAIL\|CONFIGTEST FAIL" "$log" | sed 's/^.*UI: //' | head -${SHOW_FAILS:-10}
grep -a "FOREIGN\|foreign message" "$log" | sed 's/^.*\[HOST\] //' | head -30
