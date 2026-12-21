#!/bin/bash
# Builds the desktop host + release tool and runs --selftest from the staged runtime. Prints result lines only.
set -e
cd "$(dirname "$0")/../../.."
. scripts/devenv.sh
CM=$BS_CMAKE
$CM --build --preset local --target broadcast-studio-desktop bs-release-tool --parallel 4 2>&1 | grep -E "error|FAILED" || true
RT="$BS_PREVIEW/runtime/bin/64bit"
cp "$BS_EXE_DIR/broadcast-studio-desktop.exe" "$RT/"
LOG=${TMPDIR:-/tmp}/bs-selftest.log
"$RT/broadcast-studio-desktop.exe" --selftest "$(pwd)/apps/desktop/protocol/protocol.json" --log "$(cygpath -m "$LOG")" >/dev/null 2>&1 || true
grep -E "FAIL|SELFTEST (total|result|update|crash)" "$LOG" | grep -v " pass " | tail -12
