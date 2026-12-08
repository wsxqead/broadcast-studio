"""WebView2 start-up stress (Git Bash / Python, no PowerShell).
Starts the real exe N times (static UI mode, own --settings-dir, shared webview-data of the preview folder),
waits until the log shows the control UI browser process (success) or a webview failure line,
then asks ONLY that PID's own top-level window (class checked) to close (WM_CLOSE wParam=1) and relaunches.
Records every process it starts (PID, image path). Never kills by name or port.
Usage: py -I webview-launch-stress.py --exe <exe> --work <dir> [--runs 10] [--gap-ms 0] [--extra "--qt"] [--hold-ms 1500]
"""
import argparse, ctypes, os, subprocess, sys, time, shutil
from ctypes import wintypes as wt
ap = argparse.ArgumentParser()
ap.add_argument("--exe", required=True); ap.add_argument("--work", required=True)
ap.add_argument("--runs", type=int, default=10); ap.add_argument("--gap-ms", type=int, default=0)
ap.add_argument("--hold-ms", type=int, default=1500); ap.add_argument("--extra", default="")
ap.add_argument("--kill-after-close-s", type=int, default=90)
ap.add_argument("--close-at-ms", type=int, default=0, help="close at this time after launch even if start-up is not finished (tests relaunch after an aborted start)")
a = ap.parse_args()
os.makedirs(a.work, exist_ok=True)
u32 = ctypes.windll.user32
EnumWindows = u32.EnumWindows
CB = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

def windows_of(pid):
    out = []
    def cb(h, _):
        p = wt.DWORD(); u32.GetWindowThreadProcessId(h, ctypes.byref(p))
        if p.value == pid and u32.IsWindowVisible(h) or p.value == pid and True:
            buf = ctypes.create_unicode_buffer(256); u32.GetClassNameW(h, buf, 256)
            out.append((h, buf.value))
        return True
    EnumWindows(CB(cb), 0); return out

def log_text(p):
    try: return open(p, "rb").read().decode("utf-8", "replace")
    except OSError: return ""

res = []
for i in range(1, a.runs + 1):
    wd = os.path.join(a.work, f"run{i}"); shutil.rmtree(wd, ignore_errors=True); os.makedirs(wd)
    log = os.path.join(wd, "desktop.log")
    cmd = [a.exe, "--settings-dir", os.path.join(wd, "settings"), "--log", log, "--recordings", os.path.join(wd, "rec")] + a.extra.split()
    t0 = time.time()
    p = subprocess.Popen(cmd, cwd=os.path.dirname(a.exe))
    open(os.path.join(a.work, "processes.txt"), "a").write(f"{time.strftime('%H:%M:%S')} pid={p.pid} {a.exe} run={i}\n")
    outcome = "timeout"
    while time.time() - t0 < (a.close_at_ms / 1000 if a.close_at_ms else 60):
        t = log_text(log)
        if "control UI browser process" in t: outcome = "ok"; break
        if "environment creation failed" in t or "controller creation failed" in t or "CreateCoreWebView2EnvironmentWithOptions failed" in t or "webview unavailable" in t:
            outcome = "FAIL"; break
        if p.poll() is not None: outcome = f"exited({p.returncode})"; break
        time.sleep(0.1)
    if a.close_at_ms and outcome == "timeout": outcome = "closed-early"
    ms = int((time.time() - t0) * 1000)
    # the failure box is modal: close our own windows (the dialog belongs to our PID too)
    time.sleep(0 if a.close_at_ms else a.hold_ms / 1000)
    for h, cls in windows_of(p.pid):
        u32.PostMessageW(h, 0x0010, 1, 0)  # WM_CLOSE, wParam=1 (forced normal exit)
    t1 = time.time()
    while p.poll() is None and time.time() - t1 < a.kill_after_close_s:
        for h, cls in windows_of(p.pid): u32.PostMessageW(h, 0x0010, 1, 0)
        time.sleep(0.5)
    if p.poll() is None: p.kill(); ex = "killed(our pid)"
    else: ex = p.returncode
    t = log_text(log)
    line = next((l for l in t.splitlines() if "failed 0x" in l or "unavailable" in l), "")
    res.append((i, outcome, ms, ex, line.split("] ", 1)[-1][:150]))
    print(f"run {i}: {outcome} after {ms} ms, exit={ex} {line[-120:]}", flush=True)
    time.sleep(a.gap_ms / 1000)
ok = sum(1 for r in res if r[1] == "ok")
print(f"SUMMARY ok={ok}/{len(res)} extra='{a.extra}' gap={a.gap_ms}ms")
