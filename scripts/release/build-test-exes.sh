#!/bin/bash
# Builds the host twice for the update tests: normal version (0.1.0-dev) and a pretend newer one (0.1.1-dev),
# and leaves the normal build configured. Output: <installer dir>/exe-<version>/
set -e
CM=I:/devtools/cmake-4.4.4/bin/cmake.exe
OUT=${1:-I:/build/broadcast-studio/installer}
EXE=I:/build/broadcast-studio/apps/desktop/native/RelWithDebInfo
cd "$(dirname "$0")/../.."
for v in 0.1.1-dev ""; do
  $CM -S . -B I:/build/broadcast-studio -DBS_VERSION_OVERRIDE=$v >/dev/null
  $CM --build --preset local --target broadcast-studio-desktop --parallel 4 2>&1 | grep -E "error|FAILED" || true
  name=${v:-0.1.0-dev}
  mkdir -p "$OUT/exe-$name"
  cp $EXE/broadcast-studio-desktop.exe $EXE/broadcast-studio-desktop.pdb "$OUT/exe-$name/"
done
echo built
