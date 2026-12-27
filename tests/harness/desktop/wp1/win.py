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
    elif cmd == "close":
        u.PostMessageW(h, 0x0010, 0, 0)
    elif cmd == "restore":
        u.ShowWindow(h, 9)
    elif cmd == "shot":
        capture(h, args[1])
    else:
        sys.exit("unknown command")
    print(json.dumps(rect(h)))


main()
