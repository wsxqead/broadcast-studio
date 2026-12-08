"""Phase 5.6 global-shortcut conflict helper (this process owns the chord; no key is ever sent).
  hold <vk> <seconds>  register Ctrl+Alt+Shift+<vk> as a global hotkey and keep it for <seconds>
  try  <vk>            try to register it once and report whether it was free (then release)"""
import ctypes, sys, time
u = ctypes.windll.user32
mode, vk = sys.argv[1], int(sys.argv[2], 0)
MODS = 1 | 2 | 4
ok = bool(u.RegisterHotKey(None, 1, MODS, vk))
print("registered" if ok else "taken-by-another")
if mode == "hold" and ok:
    time.sleep(float(sys.argv[3]))
if ok:
    u.UnregisterHotKey(None, 1)
sys.exit(0 if ok else 3)
