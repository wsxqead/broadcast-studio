"""Corresponding source for a build that is given to others (GPL, WP5): this repository's build inputs and the
patched OBS source the shipped obs*.dll were built from. Makes a local zip; it publishes nothing.

  py -I scripts/release/build-source-bundle.py --out <dir> [--obs-source <patched OBS source>]

Only tracked (or new, not ignored) files of the source folders go in: no docs, no local settings, no keys.
"""
import argparse, hashlib, json, os, subprocess, sys, zipfile

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
TOP = ("apps/desktop/", "core/", "cmake/", "installer/", "licenses/", "patches/", "scripts/", "CMakeLists.txt",
       "CMakePresets.json", "README.md")

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--obs-source", default="", help="the folder build-libobs-onframe.ps1 built from (<source>-onframe)")
a = ap.parse_args()
if not a.obs_source:
    presets = json.load(open(os.path.join(REPO, "CMakeUserPresets.json"), encoding="utf-8"))["configurePresets"][0]["cacheVariables"]
    a.obs_source = presets["OBS_SOURCE_DIR"]["value"].rstrip("/\\") + "-onframe"
version = json.load(open(os.path.join(REPO, "apps/desktop/product.json"), encoding="utf-8"))["version"]
if not os.path.isfile(os.path.join(a.obs_source, "libobs", "obs.h")):
    sys.exit("patched OBS source not found: " + a.obs_source)

git = ["git", "-C", REPO, "ls-files", "--cached", "--others", "--exclude-standard", "-z"]
files = [f for f in subprocess.run(git, capture_output=True, check=True).stdout.decode("utf-8").split("\0")
         if f and f.startswith(TOP) and os.path.basename(f) not in ("local.env", "CMakeUserPresets.json") and "__pycache__" not in f]
os.makedirs(a.out, exist_ok=True)
target = os.path.join(a.out, f"onframe-{version}-source.zip")
obs = 0
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
    for f in files:
        p = os.path.join(REPO, f)
        if os.path.isfile(p):
            z.write(p, "onframe/" + f)
    for dp, dn, fn in os.walk(a.obs_source):
        dn[:] = [d for d in dn if d not in (".git", ".deps", "build_x64", "build_x86")]
        for f in fn:
            p = os.path.join(dp, f)
            z.write(p, "obs-studio/" + os.path.relpath(p, a.obs_source).replace("\\", "/"))
            obs += 1
h = hashlib.sha256(open(target, "rb").read()).hexdigest()
print(json.dumps({"bundle": target, "size": os.path.getsize(target), "sha256": h, "repoFiles": len(files), "obsFiles": obs}, indent=1))
