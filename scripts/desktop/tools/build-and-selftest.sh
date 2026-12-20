#!/bin/bash
# Builds the desktop host + release tool and runs --selftest from the staged runtime. Prints result lines only.
set -e
CM=I:/devtools/cmake-4.4.4/bin/cmake.exe
cd "$(dirname "$0")/../../.."
$CM --build --preset local --target broadcast-studio-desktop bs-release-tool --parallel 4 2>&1 | grep -E "error|FAILED" || true
RT="${BS_PREVIEW:-I:/build/broadcast-studio/desktop-preview}/runtime/bin/64bit"
cp I:/build/broadcast-studio/apps/desktop/native/RelWithDebInfo/broadcast-studio-desktop.exe "$RT/"
LOG=${TMPDIR:-/tmp}/bs-selftest.log
"$RT/broadcast-studio-desktop.exe" --selftest "$(pwd)/apps/desktop/protocol/protocol.json" --log "$(cygpath -m "$LOG")" >/dev/null 2>&1 || true
grep -E "FAIL|SELFTEST (total|result|update|crash)" "$LOG" | grep -v " pass " | tail -12
