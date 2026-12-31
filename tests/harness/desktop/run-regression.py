#!/usr/bin/env python3
"""Runs the desktop regression and judges it from the whole output, not only the exit codes.

Usage: py -I run-regression.py <base folder> [suite prefix ...]
Env:   BS_PREVIEW, BS_EXE (the built exe the preview must match), BS_MEDIAMTX_EXE, BS_FFMPEG_BIN, BS_OBS_SRC,
       BS_OBS_BUILD, BS_VCAM_BUILD, BS_VCVARS, BS_PYTHON_NEW, BS_INSTALLED (preview for verify-update)

Every run gets its own new folder <base>/run-<time>, so no suite sees an earlier run's state. Each suite's full
output is kept in logs/. A suite fails on a non-zero exit, on any FAIL line, on a count below the total, or
when it printed no result at all. Failed results are appended to <base>/failures.jsonl and never removed:
a later run that passes does not erase them. A failed run folder gets a KEEP file (see clean-test-media.py).
"""
import glob
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
H = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(H, "..", "..", ".."))
UI = os.path.join(REPO, "apps", "desktop", "ui")
BASH = os.environ.get("BS_BASH", r"C:\Program Files\Git\bin\bash.exe")

# FAIL lines: "FAIL name" of the node scripts, "XXXTEST FAIL name" of the UI tests (also inside their logs).
FAIL_LINE = re.compile(r"(?:^|\s)(?:[A-Z0-9]+TEST )?FAIL(?:ED)?\b[ :].*")
COUNTS = re.compile(r"(?:passed=|RESULT\D{0,20}?)(\d+)\s*/\s*(\d+)")


def judge(code, texts):
    """(problems, passed, total) of one suite from its exit code and every text it produced."""
    fails, passed, total = [], 0, 0
    for text in texts:
        for line in text.splitlines():
            if FAIL_LINE.search(line) and not re.search(r"\b0 failure", line):
                fails.append(line.strip()[:300])
            found = COUNTS.search(line)
            if found:
                passed, total = max(passed, int(found[1])), max(total, int(found[2]))
    problems = sorted(set(fails))
    if code != 0:
        problems.append(f"exit code {code}")
    if total and passed < total:
        problems.append(f"{passed}/{total} passed")
    if not total and not any(re.search(r"total: 0 failure|\bok\b|RESULT", t) for t in texts):
        problems.append("no result was printed")
    return problems, passed, total


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def main():
    base = os.path.abspath(sys.argv[1]).replace("\\", "/")
    only = sys.argv[2:]
    preview = os.environ["BS_PREVIEW"]
    exe = preview + "/runtime/bin/64bit/broadcast-studio-desktop.exe"
    digest = sha256(exe)
    if os.environ.get("BS_EXE") and sha256(os.environ["BS_EXE"]) != digest:
        sys.exit("the preview exe is not the built exe: stage again before testing")
    run_dir = f"{base}/run-{time.strftime('%Y%m%d-%H%M%S')}"
    os.makedirs(run_dir + "/logs")
    env = dict(os.environ, BS_UI_DIR=UI, PYTHONUTF8="1", PURGE_AFTER="0")
    env.pop("_CL_", None)
    results = []

    def run(label, cmd, extra=None, work=None, timeout=1500):
        if only and not any(label.startswith(o) for o in only):
            return
        started = time.time()
        try:
            p = subprocess.run(cmd, env=dict(env, **(extra or {})), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=timeout)
            out, code = p.stdout + p.stderr, p.returncode
        except subprocess.TimeoutExpired:
            out, code = "RUNNER TIMEOUT", -1
        with open(f"{run_dir}/logs/{label}.log", "w", encoding="utf-8") as f:
            f.write(out)
        texts = [out]
        # The UI tests report into the program's log: read the whole log of this step.
        if work:
            for name in glob.glob(f"{work[0]}/{work[1]}"):
                with open(name, encoding="utf-8", errors="replace") as f:
                    texts.append(f.read())
        problems, passed, total = judge(code, texts)
        results.append({"suite": label, "rc": code, "passed": passed, "total": total, "problems": problems[:20],
                        "seconds": round(time.time() - started)})
        print(f"{'FAIL' if problems else 'ok  '} {label}  rc={code} {passed}/{total}  {time.time() - started:.0f}s", flush=True)
        for line in problems[:6]:
            print("       " + line[:200], flush=True)

    def ui(label, name, mode, folder, extra="", purge=False):
        work = f"{run_dir}/{folder}"
        run(label, [BASH, H.replace("\\", "/") + "/run-ui-test.sh", name, str(mode), work],
            {"EXTRA_ARGS": extra, "PURGE_AFTER": "1" if purge else "0"}, (work, f"{name}-{mode}.log"))

    # A dev server someone else started could stop in the middle of the run, leaving every UI test
    # waiting for a page that never loads.
    try:
        urllib.request.urlopen("http://127.0.0.1:5173/", timeout=2)
        sys.exit("port 5173 is in use: stop the other UI dev server first")
    except (urllib.error.URLError, OSError):
        pass

    vite = subprocess.Popen("npm run dev", cwd=UI, shell=True, env=env, stdout=open(run_dir + "/vite.log", "w"),
                            stderr=subprocess.STDOUT)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen("http://127.0.0.1:5173/", timeout=2)
                break
            except Exception:
                time.sleep(1)
        os.makedirs(run_dir + "/config")
        os.makedirs(run_dir + "/profile")
        dialog = f"--dialog-file {run_dir}/config/export.json".replace("/", "\\")
        ui("config-1", "configTest", 1, "config", extra=dialog)
        locked = glob.glob(run_dir + "/config/settings/profiles/*.json")
        for f in locked:
            os.chmod(f, stat.S_IREAD)
        try:
            ui("config-2", "configTest", 2, "config", extra=dialog, purge=True)
        finally:
            for f in locked:
                if os.path.exists(f):
                    os.chmod(f, stat.S_IWRITE | stat.S_IREAD)
        for name, tag in (("sceneTest", "scene"), ("editorTest", "editor"), ("audioTest", "audio"),
                          ("dockTest", "dock"), ("platformTest", "platform")):
            ui(f"{tag}-1", name, 1, tag)
            ui(f"{tag}-2", name, 2, tag, purge=True)
        dialog = f"--dialog-file {run_dir}/profile/export.json".replace("/", "\\")
        ui("profile-1", "profileTest", 1, "profile", extra=dialog)
        ui("profile-2", "profileTest", 2, "profile", extra=dialog, purge=True)
        for label, script in (("studio", "run-studio-test.py"), ("obsimport", "run-obs-import-test.py")):
            for mode in (1, 2):
                work = f"{run_dir}/{label}"
                run(f"{label}-{mode}", ["py", "-I", f"{H}\\{script}", "--mode", str(mode), "--work", work]
                    + (["--purge-after"] if mode == 2 else []), work=(work, f"*{mode}*.log"))
        ui("p13-1", "p13Test", 1, "p13")
        ui("p13-2", "p13Test", 2, "p13", purge=True)
        run("p13-3", [BASH, H.replace("\\", "/") + "/run-p13-reconnect.sh", f"{run_dir}/p13r"],
            work=(f"{run_dir}/p13r", "p13Test-3.log"))
        ui("p14-1", "p14Test", 1, "p14", purge=True)
        ui("p14-2", "p14Test", 2, "p14f", extra="--first-run")
        ui("p14-3", "p14Test", 3, "p14f", extra="--first-run", purge=True)
        ui("p14-4", "p14Test", 4, "p14s", extra="--first-run")
        ui("p14-5", "p14Test", 5, "p14s", extra="--first-run", purge=True)
        for mode in range(1, 6):
            ui(f"p15-{mode}", "p15Test", mode, "p15", purge=mode == 5)
        os.makedirs(run_dir + "/p16/recordings")
        for name in ("seed-a.mp4", "seed-b.mkv", "readme.txt"):
            with open(f"{run_dir}/p16/recordings/{name}", "wb") as f:
                f.write(b"seed")
        ui("p16-1", "p16Test", 1, "p16", purge=True)
        run("wp2-groups", ["node", f"{H}\\wp2\\groups.mjs", f"{run_dir}/wp2-groups"], {"BS_DEV_URL": "http://127.0.0.1:5173"})
        run("wp2-preview-window", ["node", f"{H}\\wp2\\preview-window.mjs", f"{run_dir}/wp2-preview-window"], {"BS_DEV_URL": "http://127.0.0.1:5173"})
        run("wp2-edit-canvas", ["node", f"{H}\\wp2\\edit-canvas.mjs", f"{run_dir}/wp2-edit-canvas"], {"BS_DEV_URL": "http://127.0.0.1:5173"})
        run("wp2-leftovers", ["node", f"{H}\\wp2\\leftovers.mjs", f"{run_dir}/wp2-leftovers"], {"BS_DEV_URL": "http://127.0.0.1:5173/"})
        run("wp2-multiview-hotkeys", ["node", f"{H}\\wp2\\multiview-hotkeys.mjs", f"{run_dir}/wp2-multiview-hotkeys"], {"BS_DEV_URL": "http://127.0.0.1:5173/"})
    finally:
        subprocess.run(["taskkill", "/PID", str(vite.pid), "/T", "/F"], capture_output=True)  # our own dev server
        time.sleep(3)

    work = f"{run_dir}/integ"
    run("integration-1", ["py", "-I", f"{H}\\run-integration.py", "--mode", "1", "--work", work], work=(work, "*.log"))
    for name in ("effects", "encoders", "instances", "sources", "recording", "ui", "verify", "verify-update",
                 "stinger-cases", "stinger", "network", "transition-swap", "vst", "services", "scripts", "devices",
                 "websocket", "frontend", "plugins", "vcam", "features", "vertical", "portrait-scene", "scene-filters", "item-extras", "edit-undo", "output-automation", "stream-codecs", "record-codecs", "stream-protocols", "custom-output", "environment", "audio-settings", "projectors", "record-formats", "video-settings", "remux-batch", "stream-more", "edit-scenes", "transitions", "browser-media", "browser-widgets", "environment-ops", "extensions"):
        extra = {}
        if name == "verify-update":
            if not os.environ.get("BS_INSTALLED"):
                print("skip wp2-verify-update (BS_INSTALLED is not set)")
                continue
            extra = {"BS_PREVIEW": os.environ["BS_INSTALLED"]}
        run(f"wp2-{name}", ["node", f"{H}\\wp2\\{name}.mjs", f"{run_dir}/wp2-{name}"], extra)
    run("wp3-pause-divided", ["node", f"{H}\\wp3\\pause-divided.mjs", f"{run_dir}/wp3-pause-divided"])
    run("wp3-noise", ["node", f"{H}\\wp3\\noise.mjs", f"{run_dir}/wp3-noise", "--runs", "2"])
    run("wp3-netfault", ["node", f"{H}\\wp3\\netfault.mjs", f"{run_dir}/wp3-netfault"])
    run("wp3-reconnect-shared", ["node", f"{H}\\wp3\\reconnect-shared.mjs", f"{run_dir}/wp3-reconnect-shared", "4"])
    for name in ("secrets", "imports", "redirect"):
        run(f"wp4-{name}", ["node", f"{H}\\wp4\\{name}.mjs", f"{run_dir}/wp4-{name}"])
    for name in ("features-a", "features-b", "features-ui"):
        run(f"cycle5-{name}", ["node", f"{H}\\cycle5\\{name}.mjs", f"{run_dir}/cycle5-{name}"])
    run("cycle5-flextv", ["node", f"{H}\\cycle5\\flextv.mjs", f"{run_dir}/cycle5-flextv"])
    run("cycle5-verify-render", ["node", f"{H}\\cycle5\\verify-render.mjs", f"{run_dir}/cycle5-verify-render"])
    run("cycle5-verify-protocols", ["node", f"{H}\\cycle5\\verify-protocols.mjs", f"{run_dir}/cycle5-verify-protocols"])
    run("cycle5-bandwidth", ["node", f"{H}\\cycle5\\bandwidth.mjs", f"{run_dir}/cycle5-bandwidth"])
    run("cycle5-i18n", ["node", f"{H}\\cycle5\\i18n.mjs", f"{run_dir}/cycle5-i18n"])
    if os.environ.get("BS_VLC_DIR"):  # an unpacked official VLC package
        run("cycle5-vlc", ["node", f"{H}\\cycle5\\vlc.mjs", f"{run_dir}/cycle5-vlc"])
    if os.environ.get("BS_OBS_BUILD"):
        run("wp1-multi", ["node", f"{H}\\wp1\\multi.mjs", f"{run_dir}/wp1-multi",
                          os.environ["BS_OBS_BUILD"] + "/rundir/RelWithDebInfo"])
        run("wp2-obs-real-import", ["node", f"{H}\\wp2\\obs-real-import.mjs", f"{run_dir}/wp2-obs-real-import"])

    failed = [r for r in results if r["problems"]]
    with open(run_dir + "/summary.json", "w", encoding="utf-8") as f:
        json.dump({"exe_sha256": digest, "only": only, "results": results}, f, ensure_ascii=False, indent=1)
    if failed:
        with open(base + "/failures.jsonl", "a", encoding="utf-8") as f:
            for r in failed:
                f.write(json.dumps({"run": os.path.basename(run_dir), "exe_sha256": digest[:16], **r}, ensure_ascii=False) + "\n")
        with open(run_dir + "/KEEP", "w", encoding="utf-8") as f:
            f.write("failed: " + ", ".join(r["suite"] for r in failed) + "\n")
    print(f"##### done  suites={len(results)} failed={len(failed)}  exe={digest[:16]}  {run_dir}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
