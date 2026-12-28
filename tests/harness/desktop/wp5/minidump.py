"""Writes a minidump of a process this test started. Usage: py -I minidump.py <pid> <file> <MINIDUMP_TYPE number>"""
import ctypes, msvcrt, sys
from ctypes import wintypes

pid, path, kind = int(sys.argv[1]), sys.argv[2], int(sys.argv[3], 0)
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
dbg = ctypes.WinDLL("dbghelp", use_last_error=True)
k32.OpenProcess.restype = wintypes.HANDLE
dbg.MiniDumpWriteDump.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.HANDLE, ctypes.c_int,
                                  ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
h = k32.OpenProcess(0x0400 | 0x0010 | 0x0040, False, pid)  # query, read memory, duplicate handle
if not h:
    sys.exit(f"OpenProcess failed: {ctypes.get_last_error()}")
with open(path, "wb") as f:
    ok = dbg.MiniDumpWriteDump(h, pid, msvcrt.get_osfhandle(f.fileno()), kind, None, None, None)
sys.exit(0 if ok else f"MiniDumpWriteDump failed: {ctypes.get_last_error()}")
