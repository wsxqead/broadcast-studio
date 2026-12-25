"""Phase 5.6 integration runner (Git Bash / Python, no PowerShell).

Starts (and records PID, image path and purpose of every process it starts):
  3 local MediaMTX servers (127.0.0.1 only, from the preview folder), the Vite dev server,
  the desktop app running ?integrationTest=<mode>, and ffmpeg receivers.
It follows the host log for "UI: INTEG ..." markers written by components/IntegrationTest.tsx:
  CAPTURE <label> <sec> <targets>   -> ffmpeg pulls those targets back from the servers (rtmp read)
  KILL|RESTART <A|B|C>              -> stops / starts its OWN server process of that target
  FILE <label> <path>               -> a recording to analyse afterwards
  DONE                              -> the scenario finished
While it runs it samples process metrics (app + its child tree, MediaMTX, GPU) into metrics.csv.
Afterwards it analyses captures and recordings and writes summary.txt (+ summary.json).
Only processes started here are ever terminated (by the Popen handle); nothing is killed by name or port.

Usage: py -I run-integration.py --mode 1|2 --work <dir> [--minutes N] [--analyze-only]
Env:   BS_PREVIEW (staged preview folder), BS_MEDIAMTX_EXE, BS_FFMPEG_BIN, BS_UI_DIR (apps/desktop/ui)
"""
import sys as _s
try:
    _s.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass
import argparse, ctypes, json, os, re, shutil, socket, statistics, subprocess, sys, threading, time
from ctypes import wintypes as wt

ap = argparse.ArgumentParser()
ap.add_argument("--mode", type=int, default=1)
ap.add_argument("--minutes", type=int, default=60)
ap.add_argument("--work", required=True)
ap.add_argument("--speed", type=int, default=1, help="dry runs only: divides the soak intervals")
ap.add_argument("--analyze-only", action="store_true")
ap.add_argument("--timeout-extra", type=int, default=600)
args = ap.parse_args()

PREVIEW = os.environ["BS_PREVIEW"]
MTX = os.environ["BS_MEDIAMTX_EXE"]
FFBIN = os.environ["BS_FFMPEG_BIN"]
UI_DIR = os.environ["BS_UI_DIR"]
FFMPEG, FFPROBE = os.path.join(FFBIN, "ffmpeg.exe"), os.path.join(FFBIN, "ffprobe.exe")
EXE = os.path.join(PREVIEW, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe")
WORK = os.path.abspath(args.work)
CAP = os.path.join(WORK, "captures")
LOG = os.path.join(WORK, f"integrationTest-{args.mode}.log")
PORTS = {"A": 1935, "B": 1936, "C": 1937}
KEYS = {"A": "bs-ms-A", "B": "bs-ms-B", "C": "bs-ms-C"}
SRV = {"A": 0, "B": 1, "C": 2}
os.makedirs(CAP, exist_ok=True)

procs = {}      # name -> Popen (ours)
proc_log = open(os.path.join(WORK, "processes.txt"), "a", encoding="utf-8")
events = open(os.path.join(WORK, "events.txt"), "a", encoding="utf-8")


def ev(text):
    line = f"{time.strftime('%H:%M:%S')} {text}"
    events.write(line + "\n"); events.flush()


def start(name, cmd, cwd, purpose, **kw):
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)
    procs[name] = p
    proc_log.write(f"{time.strftime('%H:%M:%S')} pid={p.pid} image={cmd[0]} purpose={purpose}\n"); proc_log.flush()
    return p


def stop(name):
    p = procs.get(name)
    if p and p.poll() is None:
        p.terminate()
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()


# ------------------------------------------------------------------ process metrics (ctypes, no extra packages)
k32 = ctypes.windll.kernel32
psapi = ctypes.windll.psapi


class PE32(ctypes.Structure):
    _fields_ = [("dwSize", wt.DWORD), ("cntUsage", wt.DWORD), ("th32ProcessID", wt.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
                ("th32ModuleID", wt.DWORD), ("cntThreads", wt.DWORD), ("th32ParentProcessID", wt.DWORD), ("pcPriClassBase", wt.LONG),
                ("dwFlags", wt.DWORD), ("szExeFile", ctypes.c_wchar * 260)]


class PMC(ctypes.Structure):
    _fields_ = [("cb", wt.DWORD), ("PageFaultCount", wt.DWORD), ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t), ("PrivateUsage", ctypes.c_size_t)]


k32.OpenProcess.restype = wt.HANDLE


def snapshot():
    s = k32.CreateToolhelp32Snapshot(2, 0)
    out = {}
    e = PE32(); e.dwSize = ctypes.sizeof(e)
    ok = k32.Process32FirstW(s, ctypes.byref(e))
    while ok:
        out[e.th32ProcessID] = (e.th32ParentProcessID, e.szExeFile, e.cntThreads)
        ok = k32.Process32NextW(s, ctypes.byref(e))
    k32.CloseHandle(s)
    return out


def tree(root, snap):
    kids, todo = {root}, [root]
    while todo:
        p = todo.pop()
        for pid, (ppid, _, _) in snap.items():
            if ppid == p and pid not in kids:
                kids.add(pid); todo.append(pid)
    return kids


def proc_stats(pid):
    h = k32.OpenProcess(0x1000 | 0x0400, False, pid)  # QUERY_LIMITED + QUERY
    if not h:
        return None
    c, ex, kr, us = (wt.FILETIME() for _ in range(4))
    k32.GetProcessTimes(h, ctypes.byref(c), ctypes.byref(ex), ctypes.byref(kr), ctypes.byref(us))
    cpu = ((kr.dwHighDateTime << 32 | kr.dwLowDateTime) + (us.dwHighDateTime << 32 | us.dwLowDateTime)) / 1e7
    m = PMC(); m.cb = ctypes.sizeof(m)
    psapi.GetProcessMemoryInfo(h, ctypes.byref(m), m.cb)
    hc = wt.DWORD()
    k32.GetProcessHandleCount(h, ctypes.byref(hc))
    k32.CloseHandle(h)
    return cpu, m.WorkingSetSize, m.PrivateUsage, hc.value


def gpu_stats():
    try:
        o = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,utilization.encoder,memory.used", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=10).stdout.strip().split(",")
        return [x.strip() for x in o]
    except Exception:
        return ["", "", ""]


NCPU = os.cpu_count() or 1
stop_sampler = threading.Event()
app_pid = [0]
last_descendants = {}


def sampler():
    csv = open(os.path.join(WORK, "metrics.csv"), "w", encoding="utf-8")
    csv.write("t_s,group,procs,threads,handles,cpu_pct_of_machine,working_set_mb,private_mb,gpu_util,gpu_enc,gpu_mem_mb\n")
    prev = {}
    t0 = time.time(); next_gpu = 0; gpu = ["", "", ""]
    while not stop_sampler.wait(15):
        now = time.time()
        snap = snapshot()
        groups = {}
        if app_pid[0] in snap:
            for pid in tree(app_pid[0], snap):
                name = snap[pid][1].lower()
                g = "app" if pid == app_pid[0] else ("browser-source" if "obs-browser-page" in name else ("webview2" if "msedgewebview2" in name else "other-child"))
                groups.setdefault(g, []).append(pid)
                last_descendants[pid] = name
        for n, p in procs.items():
            if n.startswith("mediamtx") and p.poll() is None:
                groups.setdefault("mediamtx", []).append(p.pid)
        if now >= next_gpu:
            gpu = gpu_stats(); next_gpu = now + 15
        for g, pids in groups.items():
            thr = hnd = ws = pv = 0; cpu = 0.0
            for pid in pids:
                st = proc_stats(pid)
                if not st:
                    continue
                c, w, pr, h = st
                thr += snap.get(pid, (0, "", 0))[2]; hnd += h; ws += w; pv += pr
                if pid in prev:
                    cpu += (c - prev[pid][0]) / max(1e-6, now - prev[pid][1])
                prev[pid] = (c, now)
            csv.write(f"{now - t0:.0f},{g},{len(pids)},{thr},{hnd},{100 * cpu / NCPU:.1f},{ws / 1048576:.0f},{pv / 1048576:.0f},{gpu[0]},{gpu[1]},{gpu[2]}\n")
        csv.flush()
    csv.close()


# ------------------------------------------------------------------ analysis helpers
def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, **kw)


def probe_packets(path):
    o = run([FFPROBE, "-v", "error", "-show_entries", "packet=stream_index,dts_time,pts_time", "-show_entries", "stream=index,codec_type,codec_name,width,height", "-of", "json", path], text=True).stdout
    d = json.loads(o or "{}")
    st = {s["index"]: s for s in d.get("streams", [])}
    by = {}
    for p in d.get("packets", []):
        t = p.get("dts_time") or p.get("pts_time")
        if t is not None:
            by.setdefault(p["stream_index"], []).append(float(t))
    res = {}
    for i, ts in by.items():
        ts.sort()
        gaps = [b - a for a, b in zip(ts, ts[1:])]
        res[st[i]["codec_type"]] = {"codec": st[i].get("codec_name"), "packets": len(ts), "span": ts[-1] - ts[0] if ts else 0, "maxgap_ms": 1000 * max(gaps) if gaps else 0}
    return res


def decode_errors(path):
    # -enc_time_base:v demux: FLV stores milliseconds, 60/30 fps frame times (16.67/33.33 ms) would otherwise look like duplicate dts (D-47)
    return run([FFMPEG, "-v", "error", "-i", path, "-enc_time_base:v", "demux", "-f", "null", "-"], text=True).stderr.strip().splitlines()


def volume(path, mapspec=None):
    # skip the first 2 s: a receiver starts at the server's buffered keyframe, i.e. before the state change
    cmd = [FFMPEG, "-hide_banner", "-ss", "2", "-i", path] + (["-map", mapspec] if mapspec else []) + ["-vn", "-af", "volumedetect", "-f", "null", "-"]
    e = run(cmd, text=True).stderr
    m = re.search(r"max_volume: (-?[\d.]+|-inf) dB", e)
    return float(m.group(1)) if m and m.group(1) != "-inf" else -96.0


W, H = 1920, 1080


def frames(path, fps):
    """Full-resolution RGB frames (list of bytes)."""
    p = subprocess.Popen([FFMPEG, "-v", "error", "-i", path, "-vf", f"fps={fps},scale={W}:{H}", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    out = []
    size = W * H * 3
    while True:
        b = p.stdout.read(size)
        if len(b) < size:
            break
        out.append(b)
    p.wait()
    return out


def px(frame, x, y):
    i = (y * W + x) * 3
    return frame[i], frame[i + 1], frame[i + 2]


def is_color(c, name):
    r, g, b = c
    return {"red": r > 170 and g < 90 and b < 90, "green": g > 170 and r < 90 and b < 90, "blue": b > 170 and r < 90 and g < 90,
            "yellow": r > 170 and g > 170 and b < 100, "black": r < 90 and g < 90 and b < 90}[name]


def luma(c):
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]


BLACKS = [(100, 100), (960, 60), (1850, 1050), (100, 1050), (1850, 60), (1000, 1050)]
HANDLES = [(192, 192), (608, 192), (192, 408), (608, 408), (400, 194), (400, 406), (194, 300), (606, 300)]  # just outside item R at its start place
EXPECT = {  # label -> (frame points [(x, y, colour)], audio max_volume range or None)
    "base": ([(400, 300, "red"), (1500, 200, "green"), (500, 800, "blue")] + [(x, y, "black") for x, y in BLACKS + HANDLES], (-13.5, -10.5)),
    "move": ([(1000, 600, "red"), (400, 300, "black")] + [(x, y, "black") for x, y in BLACKS], None),
    "size": ([(1500, 520, "red"), (1700, 520, "black")], None),
    "rotate": ([(800, 640, "red"), (800, 500, "red"), (1000, 500, "black")], None),
    "crop-on": ([(1400, 200, "green"), (1600, 200, "black"), (400, 300, "red")], None),
    "crop-off": ([(1400, 200, "green"), (1600, 200, "green")], None),
    "gain-6": ([], (-19.5, -16.5)),
    "muted": ([], (-100, -70)),
    "unmuted": ([], (-13.5, -10.5)),
    "scene2": ([(960, 540, "yellow"), (400, 300, "black")] + [(x, y, "black") for x, y in BLACKS], (-13.5, -10.5)),
    "b-stopped": ([(400, 300, "red"), (1500, 200, "green")], None),
    "b-restarted": ([(400, 300, "red"), (1500, 200, "green"), (500, 800, "blue")], None),
    "after-reconnect": ([(400, 300, "red"), (1500, 200, "green"), (500, 800, "blue")], None),
}
results = []  # (ok, name, detail)


def rec(ok, name, detail=""):
    results.append((bool(ok), name, detail))
    ev(f"ANALYSIS {'PASS' if ok else 'FAIL'} {name} {detail}")


def analyze_capture(label, letter, path):
    if not os.path.exists(path) or os.path.getsize(path) < 1000:
        rec(False, f"{label}/{letter}: capture present", "missing or empty")
        return
    key = None if label.startswith("soak-") else label
    pk = probe_packets(path)
    v, a = pk.get("video"), pk.get("audio")
    rec(v and a and v["maxgap_ms"] < 1500 and a["maxgap_ms"] < 1500, f"{label}/{letter}: video+audio continuous (max gap < 1.5 s)",
        f"video {v and round(v['maxgap_ms'])}ms/{v and v['packets']}pk audio {a and round(a['maxgap_ms'])}ms/{a and a['packets']}pk {v and v['codec']}")
    errs = decode_errors(path)
    rec(not errs, f"{label}/{letter}: decodes without errors", "; ".join(errs[:2]))
    exp = EXPECT.get(key) if key else None
    if label == "fade":
        fr = frames(path, 5)
        lum = [luma(px(f, 960, 540)) for f in fr]
        mid = [l for l in lum if 30 < l < 200]
        rec(len(mid) >= 3 and lum[-1] > 200 and lum[0] < 40, f"fade/{letter}: transition frames reach the stream (blend visible)", f"{len(mid)} blended of {len(fr)}; first {lum[0]:.0f} last {lum[-1]:.0f}")
        return
    if label == "sync":
        return
    if not exp:
        return
    pts, audio = exp
    if pts:
        fr = frames(path, 2)
        usable = fr[2:] if len(fr) > 4 else fr
        bad = []
        for x, y, c in pts:
            n_ok = sum(is_color(px(f, x, y), c) for f in usable)
            if n_ok < 0.9 * len(usable):
                bad.append(f"({x},{y}) want {c} {n_ok}/{len(usable)} got {px(usable[-1], x, y)}")
        rec(usable and not bad, f"{label}/{letter}: picture as composed ({len(pts)} points)", "; ".join(bad[:3]))
        if key == "base" and label == "base":  # browser source: animated, not black
            reg = [(x, y) for x in range(1150, 1700, 110) for y in range(650, 950, 60)]
            lit = sum(luma(px(usable[-1], x, y)) > 60 for x, y in reg)
            diff = sum(abs(px(usable[0], x, y)[i] - px(usable[-1], x, y)[i]) for x, y in reg for i in range(3)) / (3 * len(reg))
            rec(lit >= 2 or diff > 3, f"{label}/{letter}: browser source output present", f"lit {lit}/{len(reg)} change {diff:.1f}")
    if audio:
        mv = volume(path)
        rec(audio[0] <= mv <= audio[1], f"{label}/{letter}: audio level {audio[0]}..{audio[1]} dB", f"max {mv}")


def analyze_sync(path):
    if not os.path.exists(path):
        rec(False, "sync: capture present")
        return
    e = run([FFMPEG, "-hide_banner", "-i", path, "-an", "-vf", "scale=16:9,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"], text=True).stdout
    flashes, prev = [], 0.0
    t = None
    for line in e.splitlines():
        m = re.search(r"pts_time:([\d.]+)", line)
        if m:
            t = float(m.group(1))
        m = re.search(r"YAVG=([\d.]+)", line)
        if m and t is not None:
            y = float(m.group(1))
            if y > 100 and prev < 40:
                flashes.append(t)
            prev = y
    s = run([FFMPEG, "-hide_banner", "-i", path, "-vn", "-af", "silencedetect=noise=-35dB:d=0.05", "-f", "null", "-"], text=True).stderr
    # A capture that ends in silence gets one more silence_end at end of file: not a beep.
    # A real beep is followed by silence again.
    marks = re.findall(r"silence_(start|end): (-?[\d.]+)", s)
    beeps = [float(v) for i, (k, v) in enumerate(marks) if k == "end" and any(n == "start" for n, _ in marks[i + 1:])]
    deltas = []
    for b in beeps:
        near = min(flashes, key=lambda f: abs(f - b), default=None)
        if near is not None and abs(near - b) < 1.0:
            deltas.append(1000 * (b - near))
    # Every beep must be in time (a mean lets errors in both directions cancel out), and at most one flash may
    # be without its beep (the capture can end inside the last one).
    ok = len(deltas) >= max(2, len(flashes) - 1) and max(map(abs, deltas)) <= 150
    rec(ok, "sync clip: flash -> beep difference in the stream (<= 150 ms)", f"{len(flashes)} flashes {len(beeps)} beeps; delta ms {[round(d) for d in deltas]}")


def analyze_recording(label, path):
    if not os.path.exists(path):
        rec(False, f"recording {label}: file present", path)
        return
    pk = probe_packets(path)
    errs = decode_errors(path)
    rec(not errs, f"recording {label}: decodes without errors", "; ".join(errs[:2]))
    rec("video" in pk and "audio" in pk and pk["video"]["maxgap_ms"] < 1500, f"recording {label}: video+audio present", json.dumps({k: [round(v['maxgap_ms']), v['packets']] for k, v in pk.items()}))
    if label.startswith("rec1"):
        t1, t2 = volume(path, "0:a:0"), volume(path, "0:a:1")
        rec(t1 > -20 and t2 < -70, f"recording {label}: audio tracks separated (track 1 tone, track 2 silent)", f"track1 {t1} track2 {t2}")


# ------------------------------------------------------------------ run
captures = []  # (label, letters, seconds)
files = {}


def capture_thread(label, sec, letters):
    ps = []
    for L in letters:
        out = os.path.join(CAP, f"{label}-{L}.flv")
        p = subprocess.Popen([FFMPEG, "-y", "-v", "error", "-i", f"rtmp://127.0.0.1:{PORTS[L]}/live/{KEYS[L]}", "-t", str(sec), "-c", "copy", out],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc_log.write(f"{time.strftime('%H:%M:%S')} pid={p.pid} image={FFMPEG} purpose=receiver {label}-{L}\n"); proc_log.flush()
        ps.append(p)
    for p in ps:
        try:
            p.wait(sec + 20)
        except subprocess.TimeoutExpired:
            p.kill()


def start_server(L):
    d = os.path.join(PREVIEW, "servers", f"srv{SRV[L]}")
    start(f"mediamtx-{L}", [MTX, "mediamtx.yml"], d, f"local test server {L} port {PORTS[L]}")


def port_free(port):
    s = socket.socket()
    try:
        s.bind(("127.0.0.1", port)); return True
    except OSError:
        return False
    finally:
        s.close()


def wait_port(port, tries=60):
    for _ in range(tries):
        s = socket.socket(); s.settimeout(0.5)
        try:
            s.connect(("127.0.0.1", port)); s.close(); return True
        except OSError:
            time.sleep(0.5)
    return False


def main():
    if args.analyze_only:
        return analysis()
    for p in (1935, 1936, 1937, 9997, 9987, 9977, 5173):
        if not port_free(p):
            sys.exit(f"port {p} is in use by another program: not touching it, stopping")
    settings = os.path.join(WORK, "settings")
    if os.path.isdir(settings):
        subprocess.run([EXE, "--purge-credentials", "--settings-dir", settings, "--log", os.path.join(WORK, "purge0.log")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=os.path.dirname(EXE))
        shutil.rmtree(settings)
    for f in (LOG,):
        if os.path.exists(f):
            os.remove(f)
    node = shutil.which("node")
    for L in "ABC":
        start_server(L)
    start("vite", [node, os.path.join(UI_DIR, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", "5173", "--strictPort"], UI_DIR, "Vite dev server for the test UI")
    if not wait_port(5173) or not all(wait_port(p) for p in PORTS.values()):
        stop_all(); sys.exit("servers did not come up")
    threading.Thread(target=sampler, daemon=True).start()
    url = f"http://127.0.0.1:5173/?integrationTest={args.mode}&autoQuit=1&minutes={args.minutes}&speed={args.speed}"
    app = start("app", [EXE, "--qt", "--dev-url", url, "--settings-dir", settings, "--webview-data", os.path.join(WORK, "webview-data"), "--log", LOG, "--recordings", os.path.join(WORK, "recordings"),
                        "--dock-data", os.path.join(WORK, "dock-data")], os.path.dirname(EXE), f"desktop app, integrationTest={args.mode}")
    app_pid[0] = app.pid
    ev(f"app pid {app.pid}")
    pos = 0
    deadline = time.time() + (args.minutes * 60 if args.mode == 2 else 900) + args.timeout_extra
    done = False
    threads = []
    while time.time() < deadline and app.poll() is None:
        time.sleep(0.5)
        if not os.path.exists(LOG):
            continue
        with open(LOG, "rb") as f:
            f.seek(pos); chunk = f.read(); pos += len(chunk)
        for line in chunk.decode("utf-8", "replace").splitlines():
            m = re.search(r"UI: INTEG (\w+) ?(.*)$", line)
            if not m:
                continue
            kind, rest = m.group(1), m.group(2).split()
            if kind == "CAPTURE":
                label, sec, letters = rest[0], int(rest[1]), list(rest[2])
                captures.append((label, letters, sec))
                t = threading.Thread(target=capture_thread, args=(label, sec, letters)); t.start(); threads.append(t)
                ev(f"capture {label} {sec}s {''.join(letters)}")
            elif kind == "KILL":
                stop(f"mediamtx-{rest[0]}"); ev(f"stopped own server {rest[0]} (pid recorded)")
            elif kind == "RESTART":
                start_server(rest[0]); ev(f"restarted own server {rest[0]}")
            elif kind == "FILE":
                files[rest[0]] = rest[1]; ev(f"recording file {rest[0]} {rest[1]}")
            elif kind in ("DONE",):
                done = True
            elif kind == "SOAK":
                ev("soak " + " ".join(rest))
    timed_out = app.poll() is None
    if timed_out:
        ev("TIMEOUT: stopping our own app process"); stop("app")
    time.sleep(3)
    for t in threads:
        t.join(60)
    # leftover check: descendants we saw (same pid, same image)
    snap = snapshot()
    left = [f"{pid}:{n}" for pid, n in last_descendants.items() if pid in snap and snap[pid][1].lower() == n and pid != app_pid[0]]
    stop_all()
    rec(not left, "after exit: no child process of the app remains", ",".join(left[:5]))
    rec(done, "scenario reached its end (INTEG DONE)", "timeout" if timed_out else "")
    analysis()


def stop_all():
    stop_sampler.set()
    for n in list(procs):
        stop(n)


def log_result():
    if not os.path.exists(LOG):
        return "no log"
    t = open(LOG, encoding="utf-8", errors="replace").read()
    res = re.findall(r"UI: INTEGTEST RESULT (.*)", t)
    fails = re.findall(r"UI: INTEGTEST FAIL (.*)", t)
    errors = [l for l in t.splitlines() if re.search(r"\[(ERROR|error)\]| error: |crash|Failed", l) and "INTEG" not in l][:15]
    alloc = re.findall(r"RESULT ok app=desktop bnum_allocs=(\d+)", t)
    return res[-1] if res else "no RESULT line", fails, errors, alloc[-1] if alloc else "no shutdown RESULT line"


def metrics_summary():
    p = os.path.join(WORK, "metrics.csv")
    if not os.path.exists(p):
        return []
    rows = [l.strip().split(",") for l in open(p, encoding="utf-8").read().splitlines()[1:]]
    out = []
    for g in sorted({r[1] for r in rows}):
        rs = [r for r in rows if r[1] == g]
        if len(rs) < 4:
            continue
        q = max(1, len(rs) // 4)
        f = lambda col, sub: statistics.mean(float(r[col]) for r in sub)
        out.append(f"{g}: samples {len(rs)} | cpu% mean {f(5, rs):.1f} max {max(float(r[5]) for r in rs):.1f} | working set MB first-quarter {f(6, rs[:q]):.0f} last-quarter {f(6, rs[-q:]):.0f} max {max(float(r[6]) for r in rs):.0f} | private MB {f(7, rs[:q]):.0f}->{f(7, rs[-q:]):.0f} | handles {f(4, rs[:q]):.0f}->{f(4, rs[-q:]):.0f} max {max(float(r[4]) for r in rs):.0f} | threads {f(3, rs[:q]):.0f}->{f(3, rs[-q:]):.0f} | procs max {max(int(r[2]) for r in rs)}")
    g = [r for r in rows if r[8] not in ("", None)]
    if g:
        out.append(f"GPU (whole machine): util mean {statistics.mean(float(r[8]) for r in g):.0f}% max {max(float(r[8]) for r in g):.0f}% | encoder mean {statistics.mean(float(r[9]) for r in g):.0f}% max {max(float(r[9]) for r in g):.0f}% | mem max {max(float(r[10]) for r in g):.0f} MB")
    return out


def analysis():
    # rebuild capture list from files when --analyze-only
    labels = {}
    for fn in os.listdir(CAP):
        m = re.match(r"(.+)-([ABC])\.flv$", fn)
        if m:
            labels.setdefault(m.group(1), []).append(m.group(2))
    order = ["base", "move", "size", "rotate", "crop-on", "crop-off", "gain-6", "muted", "unmuted", "fade", "scene2", "sync", "b-stopped", "b-restarted", "after-reconnect"]
    for lab in sorted(labels, key=lambda l: order.index(l) if l in order else 100 + len(l) + hash(l) % 1):
        for L in sorted(labels[lab]):
            path = os.path.join(CAP, f"{lab}-{L}.flv")
            if lab == "sync":
                analyze_sync(path)
            else:
                analyze_capture(lab, L, path)
    if any(c[0] == "sync" for c in captures) and "sync" not in labels:
        rec(False, "sync: capture present")
    if not files and os.path.exists(LOG):
        for m in re.finditer(r"UI: INTEG FILE (\S+) (.+)$", open(LOG, encoding="utf-8", errors="replace").read(), re.M):
            files[m.group(1)] = m.group(2).strip()
    for lab, pth in files.items():
        analyze_recording(lab, pth)
    lr = log_result()
    lines = [f"mode={args.mode} work={WORK}", f"UI scenario: {lr[0] if isinstance(lr, tuple) else lr}"]
    if isinstance(lr, tuple):
        lines += [f"  UI FAIL {x}" for x in lr[1]]
        lines.append(f"shutdown: bnum_allocs={lr[3]}")
        lines += [f"  log error line: {x[:200]}" for x in lr[2]]
    p = sum(1 for r in results if r[0])
    lines.append(f"independent analysis (servers -> ffmpeg/ffprobe): {p}/{len(results)} passed")
    lines += [f"  FAIL {n} — {d}" for ok, n, d in results if not ok]
    lines += ["metrics:"] + ["  " + x for x in metrics_summary()]
    lines += ["--- all analysis lines"] + [f"{'PASS' if ok else 'FAIL'} {n} — {d}" for ok, n, d in results]
    open(os.path.join(WORK, "summary.txt"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print("\n".join(lines[: 12 + len([1 for r in results if not r[0]])]))


def purge_own_keys():
    # Only the scope of THIS run's settings folder (app.json credentialScope); runs on exit and on errors.
    settings = os.path.join(WORK, "settings")
    if os.path.isdir(settings) and os.path.exists(EXE):
        subprocess.run([EXE, "--purge-credentials", "--settings-dir", settings, "--log", os.path.join(WORK, "purge-after.log")],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=os.path.dirname(EXE))


try:
    main()
finally:
    stop_all()
    if not args.analyze_only:
        purge_own_keys()
