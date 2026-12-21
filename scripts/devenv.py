"""PC-specific paths for Python / Git Bash scripts (Phase 18, D-114). One place, no drive letters in tracked scripts.

Lookup order for every key: process environment -> scripts/local.env (git-ignored, KEY=VALUE lines) -> derived default.
Derived defaults reproduce the layout of the original development PC (<drive>:\\projects\\broadcast-studio,
<drive>:\\devtools, <drive>:\\build, <drive>:\\test-media), so that PC needs no extra file.

  BS_DEVTOOLS     folder that holds cmake-*, nsis-*, VS\\ ...        default: <repo>/../../devtools
  BS_BUILD_DIR    CMake binary dir                                    default: binaryDir of preset "local" in CMakeUserPresets.json
  BS_CMAKE        cmake.exe                                           default: <BS_DEVTOOLS>/cmake-*/bin/cmake.exe, else cmake on PATH
  BS_MAKENSIS     makensis.exe                                        default: <BS_DEVTOOLS>/nsis-*/makensis.exe
  BS_VS_CRT_GLOB  glob of the VC143 CRT redistributable folder        default: <BS_DEVTOOLS>/VS/*/BuildTools/VC/Redist/MSVC/*/x64/Microsoft.VC143.CRT
  BS_PREVIEW      double-click dev folder                             default: <BS_BUILD_DIR>/desktop-preview
  BS_EXE_DIR      folder of the built broadcast-studio-desktop.exe    default: <BS_BUILD_DIR>/apps/desktop/native/RelWithDebInfo
  BS_INSTALLER_DIR installer output                                   default: <BS_BUILD_DIR>/installer
  BS_SIGNING_DIR  development signing keys (never in the repo)        default: <BS_BUILD_DIR>/signing
  BS_TEST_ROOT    test media / logs / run results                     default: <BS_DEVTOOLS>/../test-media

CLI:  py -I scripts/devenv.py            print the resolved values (no secrets)
      py -I scripts/devenv.py --sh       print `export KEY='value'` lines for `eval` in bash (see devenv.sh)
"""
import glob, json, os, shutil, sys

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
_local = None


def _read_local():
    global _local
    if _local is None:
        _local = {}
        p = os.path.join(REPO, "scripts", "local.env")
        if os.path.isfile(p):
            for line in open(p, encoding="utf-8"):
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    _local[k.strip()] = v.strip().strip('"').strip("'")
    return _local


def _first(pattern):
    hits = sorted(glob.glob(pattern))
    return hits[-1].replace("\\", "/") if hits else ""


def _preset_binary_dir():
    p = os.path.join(REPO, "CMakeUserPresets.json")
    if not os.path.isfile(p):
        return ""
    for c in json.load(open(p, encoding="utf-8")).get("configurePresets", []):
        if c.get("name") == "local" and c.get("binaryDir"):
            return c["binaryDir"].replace("\\", "/")
    return ""


def get(key, default=""):
    return os.environ.get(key) or _read_local().get(key) or default


def resolve():
    r = {}
    r["BS_DEVTOOLS"] = get("BS_DEVTOOLS", os.path.join(os.path.dirname(os.path.dirname(REPO)), "devtools").replace("\\", "/"))
    r["BS_BUILD_DIR"] = get("BS_BUILD_DIR", _preset_binary_dir())
    dt, bd = r["BS_DEVTOOLS"], r["BS_BUILD_DIR"]
    r["BS_CMAKE"] = get("BS_CMAKE", _first(dt + "/cmake-*/bin/cmake.exe") or (shutil.which("cmake") or "").replace("\\", "/"))
    r["BS_MAKENSIS"] = get("BS_MAKENSIS", _first(dt + "/nsis-*/makensis.exe"))
    r["BS_VS_CRT_GLOB"] = get("BS_VS_CRT_GLOB", dt + "/VS/*/BuildTools/VC/Redist/MSVC/*/x64/Microsoft.VC143.CRT")
    r["BS_PREVIEW"] = get("BS_PREVIEW", bd + "/desktop-preview" if bd else "")
    r["BS_EXE_DIR"] = get("BS_EXE_DIR", bd + "/apps/desktop/native/RelWithDebInfo" if bd else "")
    r["BS_INSTALLER_DIR"] = get("BS_INSTALLER_DIR", bd + "/installer" if bd else "")
    r["BS_SIGNING_DIR"] = get("BS_SIGNING_DIR", bd + "/signing" if bd else "")
    r["BS_TEST_ROOT"] = get("BS_TEST_ROOT", os.path.join(os.path.dirname(dt), "test-media").replace("\\", "/"))
    return r


def require(key):
    v = resolve()[key]
    if not v:
        sys.exit(f"{key} could not be resolved. Set it in scripts/local.env (see scripts/local.env.example) or create CMakeUserPresets.json.")
    return v


if __name__ == "__main__":
    for k, v in resolve().items():
        print(f"export {k}='{v}'" if "--sh" in sys.argv else f"{k:18} {v or '(unresolved)'}")
