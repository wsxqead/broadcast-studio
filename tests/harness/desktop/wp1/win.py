"""WP1 window helper. Usage: py -I win.py <pid> list | move <hwnd> x y w h | max <hwnd> | restore <hwnd> | shot <hwnd> <png>
Only visible top-level windows of <pid> are listed or changed (CLAUDE.md §13). Output is JSON, physical pixels."""
import sys
sys.dont_write_bytecode = True  # no __pycache__ in the repo
import ctypes, json, os, sys
from ctypes import wintypes as wt

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from shot import capture  # PrintWindow of one window, no screen copy

u = ctypes.windll.user32
u.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
ENUM = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)


def text(fn, h):
    b = ctypes.create_unicode_buffer(256)
    fn(h, b, 256)
    return b.value


def rect(h):
    r = wt.RECT()
    u.GetWindowRect(h, ctypes.byref(r))
    return [r.left, r.top, r.right - r.left, r.bottom - r.top]


def pid_of(h):
    p = wt.DWORD()
    u.GetWindowThreadProcessId(h, ctypes.byref(p))
    return p.value


def top_windows(pid):
    out = []

    def cb(h, _):
        if pid_of(h) == pid and u.IsWindowVisible(h):
            out.append(h)
        return True
    u.EnumWindows(ENUM(cb), 0)
    return out


def children(h):
    out = []

    def cb(c, _):
        if u.IsWindowVisible(c):
            out.append({"class": text(u.GetClassNameW, c), "rect": rect(c)})
        return True
    u.EnumChildWindows(h, ENUM(cb), 0)
    return [c for c in out if c["class"].startswith("BroadcastStudio")]


def on_screen_difference(h):
    """Compares screen pixels in the middle of the window with the window's own picture. Nothing is stored."""
    g = ctypes.windll.gdi32
    for fn in (u.GetDC, u.GetWindowDC):
        fn.restype = wt.HANDLE
    g.CreateCompatibleDC.restype = g.CreateCompatibleBitmap.restype = g.SelectObject.restype = wt.HANDLE
    g.GetPixel.restype = wt.DWORD
    g.GetPixel.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_int]
    g.CreateCompatibleDC.argtypes = [wt.HANDLE]
    g.CreateCompatibleBitmap.argtypes = [wt.HANDLE, ctypes.c_int, ctypes.c_int]
    g.SelectObject.argtypes = [wt.HANDLE, wt.HANDLE]
    g.DeleteObject.argtypes = g.DeleteDC.argtypes = [wt.HANDLE]
    u.PrintWindow.argtypes = [wt.HWND, wt.HANDLE, wt.UINT]
    u.ReleaseDC.argtypes = [wt.HWND, wt.HANDLE]
    x, y, w, hh = rect(h)
    screen = u.GetDC(None)
    mdc = g.CreateCompatibleDC(screen)
    bmp = g.CreateCompatibleBitmap(screen, w, hh)
    old = g.SelectObject(mdc, bmp)
    u.PrintWindow(h, mdc, 2)
    points = [(w * i // 20, hh * j // 20) for i in range(3, 18) for j in range(3, 18)]
    differ = 0
    for px, py in points:
        a, b = g.GetPixel(mdc, px, py), g.GetPixel(screen, x + px, y + py)
        differ += any(abs(((a >> s) & 255) - ((b >> s) & 255)) > 24 for s in (0, 8, 16))
    g.SelectObject(mdc, old)
    g.DeleteObject(bmp)
    g.DeleteDC(mdc)
    u.ReleaseDC(None, screen)
    return differ / len(points)


def covered_by(h):
    """Which other windows lie over the sample points of h (a screen comparison is meaningless then)."""
    u.WindowFromPoint.restype = wt.HWND
    u.WindowFromPoint.argtypes = [wt.POINT]
    u.GetAncestor.restype = wt.HWND
    u.GetAncestor.argtypes = [wt.HWND, wt.UINT]
    x, y, w, hh = rect(h)
    points = [(x + w * i // 20, y + hh * j // 20) for i in range(3, 18) for j in range(3, 18)]
    others = {}
    for px, py in points:
        top = u.GetAncestor(u.WindowFromPoint(wt.POINT(px, py)), 2)
        if top and pid_of(top) != pid_of(h):
            others[top] = others.get(top, 0) + 1
    return {"share": sum(others.values()) / len(points), "minimized": bool(u.IsIconic(h)),
            "classes": sorted({text(u.GetClassNameW, o) for o in others})}


def main():
    pid, cmd, args = int(sys.argv[1]), sys.argv[2], sys.argv[3:]
    if cmd == "list":
        print(json.dumps([{"hwnd": h, "class": text(u.GetClassNameW, h), "rect": rect(h), "max": bool(u.IsZoomed(h)),
                           "children": children(h)} for h in top_windows(pid)]))
        return
    h = int(args[0])
    if h not in top_windows(pid):
        sys.exit(f"window {h} does not belong to pid {pid}")
    if cmd == "move":
        x, y, w, hh = map(int, args[1:5])
        u.ShowWindow(h, 9)  # SW_RESTORE
        u.SetWindowPos(h, 0, x, y, w, hh, 0x0004 | 0x0010)  # NOZORDER | NOACTIVATE
    elif cmd == "max":
        u.ShowWindow(h, 3)
    elif cmd == "min":
        u.ShowWindow(h, 6)  # SW_MINIMIZE
    elif cmd == "keys":  # virtual keys to the window's thread (a popup menu reads them there)
        for vk in args[1:]:
            u.PostMessageW(h, 0x0100, int(vk), 0)
    elif cmd == "client":  # size of the drawing area
        r = wt.RECT()
        u.GetClientRect(h, ctypes.byref(r))
        print(json.dumps([r.right, r.bottom]))
        return
    elif cmd == "post":  # window messages to our own window: msg wparam x y [screen] (x, y: client pixels)
        msg, wparam, x, y = (int(v) for v in args[1:5])
        if len(args) > 5:  # wheel messages carry screen coordinates
            p = wt.POINT(x, y)
            u.ClientToScreen(h, ctypes.byref(p))
            x, y = p.x, p.y
        u.PostMessageW(h, msg, wparam, ((y & 0xFFFF) << 16) | (x & 0xFFFF))
    elif cmd == "covered":
        print(json.dumps(covered_by(h)))
        return
    elif cmd == "close":
        u.PostMessageW(h, 0x0010, 0, 0)
    elif cmd == "restore":
        u.ShowWindow(h, 9)
    elif cmd == "shot":
        capture(h, args[1])
    elif cmd == "state":  # topmost, frame, capture affinity, process priority, monitor rectangle
        affinity = wt.DWORD(0)
        u.GetWindowDisplayAffinity(h, ctypes.byref(affinity))
        k = ctypes.windll.kernel32
        k.OpenProcess.restype = wt.HANDLE
        process = k.OpenProcess(0x1000, False, pid)
        priority = k.GetPriorityClass(wt.HANDLE(process))
        k.CloseHandle(wt.HANDLE(process))

        class MI(ctypes.Structure):
            _fields_ = [("size", wt.DWORD), ("monitor", wt.RECT), ("work", wt.RECT), ("flags", wt.DWORD)]
        mi = MI(ctypes.sizeof(MI))
        u.MonitorFromWindow.restype = wt.HANDLE
        u.GetMonitorInfoW(wt.HANDLE(u.MonitorFromWindow(h, 2)), ctypes.byref(mi))
        m = mi.monitor
        print(json.dumps({"topmost": bool(u.GetWindowLongW(h, -20) & 0x8), "caption": (u.GetWindowLongW(h, -16) & 0xC00000) == 0xC00000,
                          "affinity": affinity.value, "priority": priority, "rect": rect(h), "visible": bool(u.IsWindowVisible(h)),
                          "monitor": [m.left, m.top, m.right - m.left, m.bottom - m.top]}))
        return
    elif cmd == "oncapture":  # does the screen show this window? Share of sampled points that differ from the window itself
        print(json.dumps(on_screen_difference(h)))
        return
    else:
        sys.exit("unknown command")
    print(json.dumps(rect(h)))


main()
