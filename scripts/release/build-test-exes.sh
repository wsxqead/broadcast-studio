#!/bin/bash
# Builds the host twice for the update tests: normal version (0.1.0-dev) and a pretend newer one (0.1.1-dev),
# and leaves the normal build configured. Output: <installer dir>/exe-<version>/
set -e
cd "$(dirname "$0")/../.."
. scripts/devenv.sh
CM=$BS_CMAKE
OUT=${1:-$BS_INSTALLER_DIR}
EXE=$BS_EXE_DIR
for v in 0.1.1-dev ""; do
  $CM -S . -B "$BS_BUILD_DIR" -DBS_VERSION_OVERRIDE=$v >/dev/null
  $CM --build --preset local --target broadcast-studio-desktop --parallel 4 2>&1 | grep -E "error|FAILED" || true
  name=${v:-0.1.0-dev}
  mkdir -p "$OUT/exe-$name"
  cp $EXE/broadcast-studio-desktop.exe $EXE/broadcast-studio-desktop.pdb "$OUT/exe-$name/"
done
echo built
