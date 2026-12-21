#!/bin/bash
# Source from other Git Bash scripts:  . "$(dirname "$0")/<rel>/scripts/devenv.sh"
# Exports BS_CMAKE, BS_BUILD_DIR, BS_PREVIEW, BS_EXE_DIR, BS_INSTALLER_DIR ... resolved by scripts/devenv.py
# (environment -> scripts/local.env -> defaults). Contains no drive letters of its own.
_bs_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
_bs_py="${BS_PYTHON:-}"
if [ -z "$_bs_py" ]; then
  for c in py python3 python; do command -v "$c" >/dev/null 2>&1 && { _bs_py=$c; break; }; done
fi
eval "$("$_bs_py" -I "$_bs_repo/scripts/devenv.py" --sh)"
unset _bs_py _bs_repo c
