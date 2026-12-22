"""
Window screenshots of OUR app only (CLAUDE.md §13), Python/ctypes, no PowerShell, no PIL.

  shot.py --exe <exe> --out-dir <dir> --settings <dir> [--url <dev url>] [--client WxH]
          [--first-run] [--wait-ms N] [--markers] [--timeout-s N] [--extra "args"]
          [--servers <preview folder> --mediamtx <exe>] [--purge]
  shot.py --attach-pid <pid> --out-dir <dir> [--wait-ms N]   (capture + close a window we did not start ourselves)

Starts the exe (PID known), finds ITS main window (class BroadcastStudioMainWindow, PID
checked), captures it with PrintWindow (no screen copy). Without --markers: one capture
after --wait-ms as <out-dir>/main.png, then WM_CLOSE (wParam 1) to our window.
With --markers: the app log is watched for lines "P14SHOT <name>" / "P15SHOT <name>" / "P16SHOT <name>" and a capture
<out-dir>/<name>.png is made for each; the run ends when the app exits (autoQuit scenario).
Only the processes started here are touched (the app and, with --servers, three localhost MediaMTX
servers from <preview>/servers/srv0..2). --purge removes the fake test keys of THIS settings scope.
"""
import argparse, ctypes, os, struct, subprocess, sys, time, zlib
from ctypes import wintypes

u32, g32 = ctypes.windll.user32, ctypes.windll.gdi32
u32.SetProcessDPIAware()
CLASS = "BroadcastStudioMainWindow"
PANEL_CLASS = "BroadcastStudioPanelWindow"
WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def windows_of(pid, cls):
    found = []
    def cb(h, _):
        p = wintypes.DWORD()
        u32.GetWindowThreadProcessId(h, ctypes.byref(p))
        if p.value == pid and u32.IsWindowVisible(h):
            buf = ctypes.create_unicode_buffer(256)
            u32.GetClassNameW(h, buf, 256)
            if buf.value == cls:
                found.append(h)
        return True
    u32.EnumWindows(WNDENUMPROC(cb), 0)
    return found


def capture(hwnd, path):
    r = wintypes.RECT()
    u32.GetWindowRect(hwnd, ctypes.byref(r))
    w, h = r.right - r.left, r.bottom - r.top
    sdc = u32.GetWindowDC(hwnd)
    mdc = g32.CreateCompatibleDC(sdc)
    bmp = g32.CreateCompatibleBitmap(sdc, w, h)
    old = g32.SelectObject(mdc, bmp)
    ok = u32.PrintWindow(hwnd, mdc, 2)  # PW_RENDERFULLCONTENT

    class BIH(ctypes.Structure):
        _fields_ = [("s", wintypes.DWORD), ("w", wintypes.LONG), ("h", wintypes.LONG), ("pl", wintypes.WORD), ("bc", wintypes.WORD),
                    ("c", wintypes.DWORD), ("si", wintypes.DWORD), ("x", wintypes.LONG), ("y", wintypes.LONG), ("u", wintypes.DWORD), ("i", wintypes.DWORD)]
    bih = BIH(ctypes.sizeof(BIH), w, -h, 1, 32, 0, 0, 0, 0, 0, 0)
    buf = ctypes.create_string_buffer(w * h * 4)
    g32.GetDIBits(mdc, bmp, 0, h, buf, ctypes.byref(bih), 0)
    g32.SelectObject(mdc, old); g32.DeleteObject(bmp); g32.DeleteDC(mdc); u32.ReleaseDC(hwnd, sdc)
    raw = bytearray()
    data = buf.raw
    for y in range(h):
        raw.append(0)
        row = data[y * w * 4:(y + 1) * w * 4]
        rgb = bytearray(w * 3)
        rgb[0::3], rgb[1::3], rgb[2::3] = row[2::4], row[1::4], row[0::4]
        raw += rgb
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(png)
    return bool(ok), w, h


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exe", default=""); ap.add_argument("--attach-pid", type=int, default=0); ap.add_argument("--out-dir", required=True); ap.add_argument("--settings", default="")
    ap.add_argument("--url", default=""); ap.add_argument("--client", default=""); ap.add_argument("--first-run", action="store_true")
    ap.add_argument("--wait-ms", type=int, default=7000); ap.add_argument("--markers", action="store_true"); ap.add_argument("--timeout-s", type=int, default=240)
    ap.add_argument("--extra", default="")
    ap.add_argument("--servers", default=""); ap.add_argument("--mediamtx", default=""); ap.add_argument("--purge", action="store_true")
    a = ap.parse_args()
    os.makedirs(a.out_dir, exist_ok=True)
    if a.attach_pid:  # a window of a process somebody else started (e.g. Launch-FirstRun.cmd): capture once, ask it to close
        for _ in range(100):
            ws = windows_of(a.attach_pid, CLASS)
            if ws:
                break
            time.sleep(0.2)
        if not ws:
            print("no main window for that pid: stop (no capture)"); return 2
        time.sleep(a.wait_ms / 1000)
        print("main.png", capture(ws[0], os.path.join(a.out_dir, "main.png")))
        u32.PostMessageW(ws[0], 0x0010, 1, 0)
        return 0
    log = os.path.join(a.out_dir, "app.log")
    if os.path.exists(log):
        os.remove(log)
    cmd = [a.exe, "--qt", "--settings-dir", a.settings, "--log", log, "--recordings", os.path.join(a.out_dir, "rec"),
           "--webview-data", os.path.join(a.out_dir, "webview")]
    if a.url:
        cmd += ["--dev-url", a.url]
    if a.first_run:
        cmd += ["--first-run"]
    cmd += a.extra.split()
    srv = []
    if a.servers and a.mediamtx:
        for i in range(3):
            d = os.path.join(a.servers, "servers", f"srv{i}")
            srv.append(subprocess.Popen([a.mediamtx, "mediamtx.yml"], cwd=d, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        print("started local test servers pids", [s.pid for s in srv])
        time.sleep(2)
    p = subprocess.Popen(cmd, cwd=os.path.dirname(a.exe))
    print(f"started pid {p.pid}")
    try:
        main_hwnd = None
        for _ in range(100):
            time.sleep(0.2)
            ws = windows_of(p.pid, CLASS)
            if ws:
                main_hwnd = ws[0]; break
        if not main_hwnd:
            print("main window not found: stop (no capture)"); return 2
        if a.client:
            cw, ch = (int(x) for x in a.client.split("x"))
            dpi = u32.GetDpiForWindow(main_hwnd) / 96.0
            o, c = wintypes.RECT(), wintypes.RECT()
            fl = 0x0002 | 0x0004 | 0x0010
            u32.SetWindowPos(main_hwnd, 0, 0, 0, int(cw * dpi), int(ch * dpi), fl)
            u32.GetWindowRect(main_hwnd, ctypes.byref(o)); u32.GetClientRect(main_hwnd, ctypes.byref(c))
            u32.SetWindowPos(main_hwnd, 0, 0, 0, int(cw * dpi) + (o.right - o.left) - c.right, int(ch * dpi) + (o.bottom - o.top) - c.bottom, fl)
            print(f"resized to client {cw}x{ch} css px (dpi scale {dpi})")
        if not a.markers:
            time.sleep(a.wait_ms / 1000)
            print("main.png", capture(main_hwnd, os.path.join(a.out_dir, "main.png")))
            u32.PostMessageW(main_hwnd, 0x0010, 1, 0)  # WM_CLOSE, wParam 1 = force (our window)
        else:
            seen = 0
            t0 = time.time()
            while p.poll() is None and time.time() - t0 < a.timeout_s:
                time.sleep(0.25)
                try:
                    lines = open(log, "rb").read().decode("utf-8", "replace").splitlines()
                except OSError:
                    continue
                for ln in lines[seen:]:
                    tag = "P14SHOT " if "P14SHOT " in ln else "P15SHOT " if "P15SHOT " in ln else "P16SHOT " if "P16SHOT " in ln else ""
                    if tag:
                        name = ln.split(tag, 1)[1].split()[0]
                        time.sleep(0.4)
                        ws = windows_of(p.pid, CLASS)
                        if ws:
                            print(name, capture(ws[0], os.path.join(a.out_dir, name + ".png")))
                        # Phase 15: detached panel windows of OUR process (class + PID checked), one file each
                        for i, pw in enumerate(windows_of(p.pid, PANEL_CLASS)):
                            print(f"{name}-panel{i}", capture(pw, os.path.join(a.out_dir, f"{name}-panel{i}.png")))
                seen = len(lines)
        try:
            p.wait(timeout=40)
        except subprocess.TimeoutExpired:
            print("did not exit: killing our pid", p.pid); p.kill()
        print("exit", p.returncode)
        return 0
    finally:
        if p.poll() is None:
            p.kill()
        for s in srv:
            s.kill()
        if a.purge:
            subprocess.run([a.exe, "--purge-credentials", "--settings-dir", a.settings, "--log", os.path.join(a.out_dir, "purge.log")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=os.path.dirname(a.exe))


if __name__ == "__main__":  # wp1/win.py imports capture()
    sys.exit(main())
