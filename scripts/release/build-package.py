"""Builds the installer package (Phase 7, D-78). Git Bash / Python only (no PowerShell).

  py -I scripts/release/build-package.py --out <dir> [--exe <broadcast-studio-desktop.exe>] [--version <x.y.z[-suffix]>]

Inputs (from the environment/presets of THIS PC, never from tracked files):
  BS_PREVIEW   the double-click development folder (its runtime\\ holds the OBS runtime; hard links, read only here)
  CMakeUserPresets.json -> OBS_SOURCE_DIR, BS_QT_PREFIX, BS_WEBVIEW2_SDK (license texts)
Output: <out>\\<name>-<version>-setup.exe, <out>\\package-<version>\\ (what the installer contains), <out>\\symbols-<version>\\
Name, publisher, folder names and version come from apps/desktop/product.json (single source).
"""
import argparse, glob, hashlib, json, os, shutil, subprocess, sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(REPO, "scripts"))
import devenv  # PC-specific paths (environment -> scripts/local.env -> defaults)
MAKENSIS = devenv.require("BS_MAKENSIS")
VS_CRT_GLOB = devenv.require("BS_VS_CRT_GLOB")

ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--exe", default="")
ap.add_argument("--version", default="")
ap.add_argument("--vcam-id", default="", help="tests only: folder name of the virtual camera build")
ap.add_argument("--reuse-package", action="store_true", help="only run makensis on an existing package folder")
ap.add_argument("--no-compress", action="store_true", help="faster build for tests (still a valid installer, bigger)")
args = ap.parse_args()

prod = json.load(open(os.path.join(REPO, "apps/desktop/product.json"), encoding="utf-8"))
version = args.version or prod["version"]
dev = "-dev" in version
data_name = prod["name"] + (" (dev)" if dev else "")
out = os.path.abspath(args.out)
pkg = os.path.join(out, f"package-{version}")
preview = devenv.require("BS_PREVIEW")
exe = args.exe or devenv.require("BS_EXE_DIR") + "/broadcast-studio-desktop.exe"
presets = json.load(open(os.path.join(REPO, "CMakeUserPresets.json"), encoding="utf-8"))["configurePresets"][0]["cacheVariables"]
val = lambda k: presets[k]["value"]
for need in (exe, os.path.join(preview, "runtime", "bin", "64bit"), MAKENSIS, os.path.join(REPO, "apps/desktop/ui/dist/index.html")):
    if not os.path.exists(need):
        sys.exit(f"missing: {need}")

if not args.reuse_package:
    shutil.rmtree(pkg, ignore_errors=True)
    os.makedirs(pkg)
if not args.reuse_package:
    # 1. runtime: the OBS runtime of the development folder without debug symbols, plus our exe
    src_rt = os.path.join(preview, "runtime")
    for dp, dn, fn in os.walk(src_rt):
        if dp == src_rt and "config" in dn:
            dn.remove("config")  # written by runs of the development folder (browser profile: history, cookies)
        for f in fn:
            # OBS's own virtual camera (and the scripts that register it under OBS's device id) is not shipped:
            # this program has its own module, and running those would take over an installed OBS's camera.
            if f.endswith(".pdb") or f.startswith(("obs-virtualcam-module", "virtualcam-install", "virtualcam-uninstall")):
                continue
            s = os.path.join(dp, f)
            d = os.path.join(pkg, "runtime", os.path.relpath(s, src_rt))
            os.makedirs(os.path.dirname(d), exist_ok=True)
            shutil.copyfile(s, d)
    shutil.copyfile(exe, os.path.join(pkg, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe"))
    # 2. app-local C++ runtime
    crt = sorted(glob.glob(VS_CRT_GLOB))
    if not crt:
        sys.exit("Visual C++ redistributable DLLs not found: " + VS_CRT_GLOB)
    for f in glob.glob(os.path.join(crt[-1], "*.dll")):
        shutil.copyfile(f, os.path.join(pkg, "runtime", "bin", "64bit", os.path.basename(f)))
    r = subprocess.run([os.path.join(pkg, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe"), "--diag-report", "--data-dir", os.path.join(out, "diag-tmp")],
                       capture_output=True, text=True, cwd=os.path.join(pkg, "runtime", "bin", "64bit"))
    if f"version: {version}\n" not in r.stdout:
        sys.exit(f"the exe does not report version {version}: package and exe versions must match\n{r.stdout[:300]}")
    # 3. UI (the development folder's assets\ are test files and stay there)
    shutil.copytree(os.path.join(REPO, "apps/desktop/ui/dist"), os.path.join(pkg, "ui"))
    # 3b. co-broadcast: the server the program runs while a room is open, its guest pages and programs
    #     (stage-desktop.ps1 put them beside the UI; the program looks for "collab" next to "ui")
    collab = os.path.join(preview, "collab")
    for need in ("bin/node.exe", "bin/livekit-server.exe", "bin/mediamtx.exe", "bin/LICENSE.node.txt",
                 "bin/LICENSE.livekit.txt", "bin/LICENSE.mediamtx.txt", "collab-server/src/server.mjs", "collab-web/dist/index.html"):
        if not os.path.exists(os.path.join(collab, need)):
            sys.exit(f"the development folder has no collab/{need}: run stage-desktop.ps1 first")
    shutil.copytree(collab, os.path.join(pkg, "collab"))
    # 4. notices + license texts
    roots = [f"deps={os.path.join(val('OBS_SOURCE_DIR'), '.deps', 'obs-deps-2026-10-23-x64', 'licenses')}",
             f"qt={os.path.join(val('BS_QT_PREFIX'), 'licenses', 'qt6')}",
             f"cef={os.path.join(val('OBS_SOURCE_DIR'), '.deps', 'cef_binary_7871_windows_x64')}",
             f"obs={val('OBS_SOURCE_DIR')}", f"webview2={val('BS_WEBVIEW2_SDK')}",
             f"nsis={os.path.dirname(MAKENSIS)}"]
    r = subprocess.run([sys.executable, "-I", os.path.join(REPO, "scripts/release/gen-notices.py"), "--runtime", os.path.join(pkg, "runtime"),
                        "--out", pkg, "--roots", *roots, "--ui", os.path.join(REPO, "apps/desktop/ui"), "--version", version])
    if r.returncode:
        sys.exit("notices failed")
    with open(os.path.join(pkg, "THIRD_PARTY_NOTICES.txt"), "a", encoding="utf-8") as n:
        n.write("\nCo-broadcast programs (collab/bin, started only while a co-broadcast room is open)\n"
                "  Node.js 22.14.0 (MIT and others) - collab/bin/LICENSE.node.txt\n"
                "  LiveKit server 1.14.1 (Apache-2.0) - collab/bin/LICENSE.livekit.txt\n"
                "  MediaMTX 1.22.1 (MIT) - collab/bin/LICENSE.mediamtx.txt\n")
# Whatever was skipped above (--reuse-package too): no run data in the installer, and no plugin that still
# downloads by itself (docs/45: the OBS build options that turn that off are set by hand).
if os.path.exists(os.path.join(pkg, "runtime", "config")):
    sys.exit("the package holds runtime/config (browser profile of development runs): rebuild it")
for plugin in ("rtmp-services", "win-capture"):
    with open(os.path.join(pkg, "runtime", "core", plugin, plugin + ".dll"), "rb") as f:
        if b"obsproject.com" in f.read():
            sys.exit(f"{plugin}.dll still has a download address: rebuild OBS with the update checks off")
# 5. file list for the uninstaller: "# version=", "F|file" lines, then "D|dir" lines (deepest first)
files, dirs = [], set()
for dp, dn, fn in os.walk(pkg):
    for f in fn:
        rel = os.path.relpath(os.path.join(dp, f), pkg)
        if rel != "install-manifest.txt":
            files.append(rel)
    for d in dn:
        dirs.add(os.path.relpath(os.path.join(dp, d), pkg))
with open(os.path.join(pkg, "install-manifest.txt"), "w", encoding="utf-8", newline="\r\n") as m:
    m.write(f"# version={version}\n")
    for f in sorted(files):
        m.write(f"F|{f}\n")
    for d in sorted(dirs, key=lambda x: (-x.count(os.sep), x)):
        m.write(f"D|{d}\n")
payload_mb = sum(os.path.getsize(os.path.join(pkg, f)) for f in files) // (1024 * 1024) + 1
# 6. symbols stay out of the installer (needed to read crash dumps)
sym = os.path.join(out, f"symbols-{version}")
os.makedirs(sym, exist_ok=True)
pdb = exe[:-4] + ".pdb"
if os.path.exists(pdb):
    shutil.copyfile(pdb, os.path.join(sym, os.path.basename(pdb)))
# 7. installer
slug = prod["installDirName"].replace(" ", "-")
setup = os.path.join(out, f"{slug}-{version}-setup.exe")
# the virtual camera's own administrator installer, carried inside the main one (installer/vcam.nsi)
camera = os.path.join(preview, "runtime", "data", "onframe-virtualcam", "onframe-virtualcam-module64.dll")
if not os.path.exists(camera):
    sys.exit(f"missing: {camera}")
camera_id = args.vcam_id or hashlib.sha256(open(camera, "rb").read()).hexdigest()[:12]
camera_setup = os.path.join(out, "vcam-setup.exe")
if subprocess.run([MAKENSIS, "/V2", f"/DPRODUCT_NAME={prod['name']}", f"/DPRODUCT_VERSION={version}", f"/DDLL={camera}",
                   f"/DDLL_ID={camera_id}", f"/DOUT_FILE={camera_setup}", os.path.join(REPO, "installer/vcam.nsi")]).returncode:
    sys.exit("makensis (virtual camera) failed")
cmd = [MAKENSIS, "/V2", f"/DVCAM_SETUP={camera_setup}", f"/DVCAM_DLL_ID={camera_id}", f"/DPRODUCT_NAME={prod['name']}", f"/DPRODUCT_VERSION={version}", f"/DPRODUCT_ID={prod['id']}-{prod['updateChannel']}",
       f"/DPUBLISHER={prod['publisher']}", f"/DINSTALL_DIR_NAME={prod['installDirName']}", f"/DDATA_NAME={data_name}",
       f"/DPACKAGE_DIR={pkg}", f"/DOUT_FILE={setup}", f"/DPAYLOAD_MB={payload_mb}",
       # the same name as product::kMutexW (apps/desktop/native/CMakeLists.txt)
       f"/DAPP_MUTEX=Local\\{prod['name'].replace(' ', '')}Desktop{'Dev' if dev else ''}"]
if args.no_compress:
    cmd.insert(1, "/DFAST")
cmd.append(os.path.join(REPO, "installer/installer.nsi"))
print("makensis ...", flush=True)
r = subprocess.run(cmd)
if r.returncode:
    sys.exit("makensis failed")
h = hashlib.sha256(open(setup, "rb").read()).hexdigest()
print(json.dumps({"installer": setup, "size": os.path.getsize(setup), "sha256": h, "payloadMB": payload_mb, "files": len(files), "version": version}, indent=1))
