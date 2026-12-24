"""Phase 6.1 studio mode runner (Git Bash / Python, no PowerShell).

Runs the ?studioTest=<mode> scenario (components/StudioTest.tsx) against the real app and
checks the RESULT frames afterwards with ffmpeg:
  - the recording (Program only: Preview-only edits must never appear),
  - what a receiver pulled back from the local Local A server while on air.
Every process it starts is kept by its Popen handle (PID, path, purpose in processes.txt) and only
those are ended; nothing is killed by name or port. Servers bind to 127.0.0.1 (preview folder configs).

Usage: py -I run-studio-test.py --mode 1|2 --work <dir> [--fresh]
Env:   BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN, BS_UI_DIR (apps/desktop/ui)
"""
import sys as _s
try:
    _s.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass
import argparse, os, re, shutil, subprocess, sys, threading, time

ap = argparse.ArgumentParser()
ap.add_argument("--mode", type=int, default=1)
ap.add_argument("--work", required=True)
ap.add_argument("--fresh", action="store_true")
ap.add_argument("--purge-after", action="store_true")  # use on the last mode of a sequence; runs on exit and on errors
ap.add_argument("--timeout", type=int, default=240)
args = ap.parse_args()
PREVIEW, MTX, FFBIN, UI = (os.environ[k] for k in ("BS_PREVIEW", "BS_MEDIAMTX_EXE", "BS_FFMPEG_BIN", "BS_UI_DIR"))
FFMPEG = os.path.join(FFBIN, "ffmpeg.exe")
EXE = os.path.join(PREVIEW, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe")
WORK = os.path.abspath(args.work)
SET = os.path.join(WORK, "settings")
LOG = os.path.join(WORK, f"studioTest-{args.mode}.log")
os.makedirs(os.path.join(WORK, "recordings"), exist_ok=True)
procs, plog = {}, open(os.path.join(WORK, "processes.txt"), "a", encoding="utf-8")


def start(name, cmd, cwd, purpose, stderr=subprocess.DEVNULL, **kw):
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.DEVNULL, stderr=stderr, **kw)
    procs[name] = p
    plog.write(f"{time.strftime('%H:%M:%S')} pid={p.pid} {name}: {cmd[0]} ({purpose})\n"); plog.flush()
    return p


def stop(name):
    p = procs.pop(name, None)
    if p and p.poll() is None:
        subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)  # our own process tree only


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, **kw)


if args.fresh and os.path.isdir(SET):
    run([EXE, "--purge-credentials", "--settings-dir", SET, "--log", os.path.join(WORK, "purge.log")])
    shutil.rmtree(SET, ignore_errors=True)
if os.path.exists(LOG):
    os.remove(LOG)

recv_path = os.path.join(WORK, f"recv-{args.mode}.flv")
state = {"recording": "", "recv": None}


def receive():
    # The server has the path only once the publisher's first frames arrived (state "Streaming" comes earlier): retry.
    for attempt in range(12):
        p = start("recv", [FFMPEG, "-y", "-loglevel", "error", "-i", "rtmp://127.0.0.1:1935/live/bs-ms-A", "-t", "15", "-c", "copy", recv_path],
                  WORK, f"receiver attempt {attempt + 1}: pulls Local A back from the local server", stderr=open(os.path.join(WORK, "recv-err.txt"), "w"))
        if p.wait() == 0:
            return
        time.sleep(0.5)


def watch():
    pos = 0
    while True:
        time.sleep(0.2)
        if not os.path.exists(LOG):
            continue
        with open(LOG, "rb") as f:
            f.seek(pos)
            data = f.read()
            pos = f.tell()
        for line in data.decode("utf-8", "replace").splitlines():
            m = re.search(r"STUDIOTEST LIVE recording=(.*)$", line)
            if m and not state["recv"]:
                state["recording"] = m.group(1).strip()
                state["recv"] = True
                threading.Thread(target=receive, daemon=True).start()
            if "STUDIOTEST RESULT" in line:
                return


try:
    start("vite", ["cmd", "/c", "npm", "run", "dev"], UI, "dev server for the scenario UI")
    time.sleep(4)
    for i in range(3):
        start(f"mediamtx{i}", [MTX, "mediamtx.yml"], os.path.join(PREVIEW, "servers", f"srv{i}"), "local test server (127.0.0.1)")
    time.sleep(2)
    if args.mode == 1:
        threading.Thread(target=watch, daemon=True).start()
    app = start("app", [EXE, "--qt", "--dev-url", f"http://127.0.0.1:5173/?studioTest={args.mode}&autoQuit=1", "--settings-dir", SET, "--webview-data", os.path.join(WORK, "webview-data"), "--log", LOG,
                        "--recordings", os.path.join(WORK, "recordings")], os.path.dirname(EXE), "the app under test")
    t0 = time.time()
    while app.poll() is None and time.time() - t0 < args.timeout:
        time.sleep(1)
    if app.poll() is None:
        print("TIMEOUT: stopping our app")
        stop("app")
    print("exit=", app.poll())
    time.sleep(1)
    p = procs.get("recv")
    if p is not None and p.poll() is None:
        try:
            p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            pass
finally:
    for n in list(procs):
        stop(n)
    if args.purge_after and os.path.isdir(SET):
        # Only the scope of this run's settings folder (app.json credentialScope).
        subprocess.run([EXE, "--purge-credentials", "--settings-dir", SET, "--log", os.path.join(WORK, "purge-after.log")],
                       stdin=subprocess.DEVNULL, capture_output=True)


def log_lines(pat):
    if not os.path.exists(LOG):
        return []
    return [l.split("UI: ", 1)[-1].strip() for l in open(LOG, "rb").read().decode("utf-8", "replace").splitlines() if re.search(pat, l)]


for l in log_lines(r"STUDIOTEST (FAIL|RESULT)"):
    print(l)
for l in log_lines(r"RESULT ok app=desktop")[-1:]:
    print(l.split("] ", 1)[-1])
print("bnum_allocs lines:", [l.split("] ", 1)[-1] for l in log_lines(r"bnum_allocs")][-1:])

# ---------------------------------------------------------------- frame checks
W, H = 192, 108


def frames(path, fps=4):
    out = run([FFMPEG, "-v", "error", "-i", path, "-vf", f"fps={fps},scale={W}:{H}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout
    n = W * H * 3
    return [out[i:i + n] for i in range(0, len(out) - n + 1, n)]


def px(fr, x, y):
    o = (y * W + x) * 3
    return fr[o], fr[o + 1], fr[o + 2]


def cls(c):
    r, g, b = c
    if r > 200 and g < 60 and b < 60: return "red"
    if b > 200 and r < 60 and g < 60: return "blue"
    if r > 200 and g > 200 and b < 60: return "yellow"
    if r > 200 and b > 200 and g < 60: return "magenta"
    return "other"


def check(label, path):
    if not path or not os.path.exists(path):
        print(f"FRAMES {label}: FAIL no file {path}")
        return False
    fr = frames(path)
    seq = [(cls(px(f, 10, 80)), cls(px(f, 85, 45)) == "yellow", cls(px(f, 145, 75)) == "magenta") for f in fr]  # bg (x=100,y=800 canvas), yellow box, magenta box
    problems = []
    first_blue = next((i for i, s in enumerate(seq) if s[0] == "blue"), None)
    n_red = sum(1 for s in seq if s[0] == "red" and not s[1] and not s[2])
    n_blue = sum(1 for s in seq if s[0] == "blue" and s[1] and not s[2])
    if any(s[2] for s in seq): problems.append("magenta (Preview-only edit) seen")
    if any(s[0] == "red" and s[1] for s in seq): problems.append("yellow (Preview-only edit) seen on the red Program")
    if any(s[0] == "blue" and not s[1] for s in seq): problems.append("blue Program frame without the item added before the transition")
    if first_blue is not None and any(s[0] == "red" for s in seq[first_blue:]): problems.append("red after blue")
    if first_blue is None: problems.append("Program never became blue")
    if n_red < 8: problems.append(f"only {n_red} clean red frames")
    if n_blue < 8: problems.append(f"only {n_blue} clean blue+yellow frames")
    other = sum(1 for s in seq if s[0] == "other")
    if other > 6: problems.append(f"{other} unclassified frames")
    print(f"FRAMES {label}: {'PASS' if not problems else 'FAIL'} frames={len(seq)} red={n_red} blue+yellow={n_blue} transition/other={other}" + (" — " + "; ".join(problems) if problems else ""))
    return not problems


if args.mode == 1:
    ok1 = check("recording (Program)", state["recording"].replace("\\", "/"))
    ok2 = check("Local A as received from the server", recv_path)
    print("FRAMES overall:", "PASS" if ok1 and ok2 else "FAIL")
