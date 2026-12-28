"""Phase 7 install / update / uninstall / crash runner (Git Bash / Python, no PowerShell).

ISOLATION: everything happens under --work (default <BS_TEST_ROOT>\\p7). Installs use /NOINTEGRATION (no registry entries, no
shortcuts), apps run with --data-dir <work>\\data (never %APPDATA%\\<product>), the feed server binds 127.0.0.1 only. The real
OBS folder is not read; nothing is installed system-wide. Only processes started here are ended (Popen handles).
Needs: two installers built by scripts/release/build-package.py (A = 0.1.0-dev, B = 0.1.1-dev) in --installers.

Usage: py -I run-install-test.py --installers <dir> --work <dir> [--only name,name]
Prints PASS/FAIL per check and a final line "INSTALL-TEST: n passed, m failed". Exit code = number of failures.
"""
import sys as _s
try:
    _s.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass
import sys, argparse, ctypes, glob, hashlib, json, os, re, shutil, subprocess, time, urllib.request

ap = argparse.ArgumentParser()
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(REPO, "scripts"))
import devenv  # PC-specific paths (environment -> scripts/local.env -> defaults)
ap.add_argument("--installers", default=devenv.require("BS_INSTALLER_DIR"))
ap.add_argument("--work", default=devenv.require("BS_TEST_ROOT") + "/p7")
ap.add_argument("--only", default="")
ap.add_argument("--keep", action="store_true")
args = ap.parse_args()
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
WORK = os.path.abspath(args.work)
INST = os.path.join(WORK, "Onframe")        # install folder (last component = product folder name)
DATA = os.path.join(WORK, "data")
FEED = os.path.join(WORK, "feed")
TOOL = devenv.require("BS_EXE_DIR") + "/bs-release-tool.exe"
KEY = devenv.require("BS_SIGNING_DIR") + "/dev-update.key"
SETUP = {v: glob.glob(os.path.join(args.installers, f"*-{v}-setup.exe"))[0] for v in ("0.1.0-dev", "0.1.1-dev")}
EXE = os.path.join(INST, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe")
UNINST_KEY = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\onframe-dev"
only = set(x for x in args.only.split(",") if x)
passed = failed = 0
os.makedirs(WORK, exist_ok=True)
plog = open(os.path.join(WORK, "processes.txt"), "a", encoding="utf-8")


def check(ok, what, extra=""):
    global passed, failed
    if ok:
        passed += 1
        print(f"PASS {what}")
    else:
        failed += 1
        print(f"FAIL {what} {extra}")


def sha_tree(root, skip=()):
    h = hashlib.sha256()
    if not os.path.isdir(root):
        return "(none)"
    for dp, dn, fn in os.walk(root):
        dn.sort()
        for f in sorted(fn):
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, root)
            if any(rel.startswith(s) for s in skip):
                continue
            try:
                h.update(rel.encode() + b"\0" + hashlib.sha256(open(p, "rb").read()).digest())
            except PermissionError:
                h.update(rel.encode() + b"\0locked")  # WebView2 helpers may still hold a lock file for a moment
    return h.hexdigest()[:16]


def run(cmd, purpose, timeout=300, shell=False):
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, shell=shell)
    plog.write(f"{time.strftime('%H:%M:%S')} pid={p.pid} {purpose}: {cmd if isinstance(cmd, str) else cmd[0]}\n"); plog.flush()
    try:
        out, _ = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        p.kill()
        out = b"TIMEOUT"
        p.returncode = -999
    return p.returncode, out.decode("utf-8", "replace")


def installer(setup, extra="", dest=INST, timeout=900):
    # /D= must be the last parameter and is not quoted (NSIS rule)
    return run(f'"{setup}" /S /NOINTEGRATION {extra} /D={dest}', "installer " + os.path.basename(setup), timeout, shell=True)


def reg_exists():
    return subprocess.run(["reg", "query", UNINST_KEY], capture_output=True).returncode == 0


def iso_ago(days):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - days * 86400))


def mutex_exists(name):
    k = ctypes.windll.kernel32
    h = k.OpenMutexW(0x100000, 0, name)
    if h:
        k.CloseHandle(h)  # an open handle would keep the mutex alive after the program ends
    return bool(h)


def version_of_install(d=INST):
    try:
        return open(os.path.join(d, "install-manifest.txt"), encoding="utf-8").readline().strip()
    except OSError:
        return ""


def app(extra, timeout=150, log="app.log", data=DATA):
    lg = os.path.join(WORK, log)
    if os.path.exists(lg):
        os.remove(lg)
    cmd = [EXE, "--qt", "--data-dir", data, "--log", lg] + extra
    code, out = run(cmd, "app " + " ".join(extra[:2]), timeout)
    return code, (open(lg, encoding="utf-8", errors="replace").read() if os.path.exists(lg) else "")


def make_feed(version, key=KEY, key_id="dev-1", extra=()):
    shutil.rmtree(FEED, ignore_errors=True)
    r = subprocess.run([sys.executable, "-I", os.path.join(REPO, "scripts/release/make-update.py"), "--installer", SETUP[version], "--version", version,
                        "--key", key, "--key-id", key_id, "--out", FEED, *extra], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


server = None


def serve():
    global server
    stop_server()
    server = subprocess.Popen([sys.executable, "-I", os.path.join(REPO, "scripts/release/serve-feed.py"), FEED], stdout=subprocess.PIPE, text=True)
    plog.write(f"{time.strftime('%H:%M:%S')} pid={server.pid} feed server (127.0.0.1)\n"); plog.flush()
    return int(server.stdout.readline())


def stop_server():
    global server
    if server and server.poll() is None:
        server.kill()
    server = None


def e2e(mode, port, extra=()):
    return app(["--update-e2e", mode, "--update-url", f"http://127.0.0.1:{port}/update-manifest.json",
                "--update-installer-args", "/S /NOINTEGRATION /NORELAUNCH", *extra])


def e2e_code(log):
    m = re.search(r"UPDATE-E2E error code=(\S+)", log)
    return m.group(1) if m else ("up-to-date" if "UPDATE-E2E up-to-date" in log else ("available" if "UPDATE-E2E available" in log else "?"))


def want(name):
    return not only or name in only


def wait_for(pred, secs, step=1.0):
    t = time.time()
    while time.time() - t < secs:
        if pred():
            return True
        time.sleep(step)
    return False


# refuse to run while the development app (same single-instance mutex) is open: never close somebody's window
if ctypes.windll.kernel32.OpenMutexW(0x100000, 0, "Local\\OnframeDesktopDev"):
    print("The program is running (single-instance mutex exists). Close it yourself first; this test never closes it.")
    sys.exit(99)

obs_dir = os.path.join(os.environ.get("APPDATA", ""), "obs-studio")
obs_before = sha_tree(obs_dir)
preview_rt = devenv.require("BS_PREVIEW") + "/runtime/bin/64bit"
dev_before = sorted((f, os.path.getsize(os.path.join(preview_rt, f))) for f in os.listdir(preview_rt))
smenu = os.path.join(os.environ["APPDATA"], "Microsoft", "Windows", "Start Menu", "Programs", "Onframe.lnk")
smenu_before = os.path.exists(smenu)
reg_before = reg_exists()
shutil.rmtree(WORK + "/Onframe", ignore_errors=True)
shutil.rmtree(DATA, ignore_errors=True)

try:
    if want("install"):
        print("## fresh install")
        code, out = installer(SETUP["0.1.0-dev"])
        check(code == 0, "installer A exits 0", out[:200])
        check(os.path.isfile(EXE) and os.path.isfile(os.path.join(INST, "uninstall.exe")), "program and uninstaller present")
        check(version_of_install() == "# version=0.1.0-dev", "install-manifest records the version", version_of_install())
        check(os.path.isfile(os.path.join(INST, "THIRD_PARTY_NOTICES.txt")) and os.path.isdir(os.path.join(INST, "licenses")), "notices and license folder shipped")
        check(not glob.glob(os.path.join(INST, "**", "*.pdb"), recursive=True), "no debug symbols shipped")
        check(not glob.glob(os.path.join(INST, "**", "obs-virtualcam*"), recursive=True), "OBS's virtual camera module is not shipped")
        check(not os.path.exists(os.path.join(INST, "assets")) and not os.path.exists(os.path.join(INST, "runtime", "config")), "no test files and no development run data shipped")
        check(os.path.isfile(os.path.join(INST, "runtime", "bin", "64bit", "vcruntime140.dll")), "app-local C++ runtime shipped")
        check(reg_exists() == reg_before, "/NOINTEGRATION: no registry entry written")
        check(os.path.exists(smenu) == smenu_before, "/NOINTEGRATION: no Start menu shortcut written")

    if want("run"):
        print("## installed program runs, user data stays outside the install folder")
        before = sha_tree(INST)
        code, log = app(["--exit-after-ms", "6000"])
        check(code == 0 and "RESULT ok app=desktop" in log, "installed program starts and exits cleanly", f"code={code}")
        check("layout: installed=1" in log, "installed mode detected")
        check(sha_tree(INST) == before, "install folder unchanged by a run (read-only program folder)")
        check(os.path.isfile(os.path.join(DATA, "settings", "app.json")) and os.path.isdir(os.path.join(DATA, "module-config")), "settings and plugin config are in the data folder")
        check(os.path.isdir(os.path.join(DATA, "webview-data")), "WebView2 data is in the data folder")
        code, log = app(["--selftest", os.path.join(REPO, "apps/desktop/protocol/protocol.json")])
        check(code == 0 and "SELFTEST total: 0 failure(s)" in log, "--selftest of the installed build")

    # synthetic user data that must survive every update
    os.makedirs(os.path.join(DATA, "settings"), exist_ok=True)
    marker = os.path.join(DATA, "settings", "p7-marker.json")
    open(marker, "w", encoding="utf-8").write('{"synthetic":"p7 user data","scene":"x"}')
    settings_hash = sha_tree(os.path.join(DATA, "settings"), skip=("logs",))

    if want("update-reject"):
        print("## updates that must be refused")
        for name, setup in (("tampered manifest", None), ("signature of another key", None), ("unknown key id", None), ("expired", None),
                            ("redirect", None), ("corrupted installer", None)):
            before = sha_tree(INST)
            if name == "tampered manifest":
                make_feed("0.1.1-dev")
                p = os.path.join(FEED, "update-manifest.json")
                t = open(p, encoding="utf-8").read().replace("0.1.1-dev", "9.9.9-dev", 1)
                open(p, "w", encoding="utf-8", newline="\n").write(t)
                want_code = "bad-signature"
            elif name == "signature of another key":
                other = os.path.join(WORK, "other.key")
                for f in (other, other + ".pub"):
                    if os.path.exists(f):
                        os.remove(f)
                subprocess.run([TOOL, "keygen", other, other + ".pub"], capture_output=True)
                make_feed("0.1.1-dev", key=other)
                want_code = "bad-signature"
            elif name == "unknown key id":
                make_feed("0.1.1-dev", key_id="evil-1")
                want_code = "untrusted-key"
            elif name == "expired":
                make_feed("0.1.1-dev", extra=("--issued-at", iso_ago(30), "--expires-at", iso_ago(2)))
                want_code = "expired"
            elif name == "redirect":
                make_feed("0.1.1-dev")
                open(os.path.join(FEED, "redirect.txt"), "w").write("http://127.0.0.1:9/elsewhere.json")
                want_code = "fetch-redirect"
            else:
                make_feed("0.1.1-dev")
                p = os.path.join(FEED, os.path.basename(SETUP["0.1.1-dev"]))
                b = bytearray(open(p, "rb").read())
                b[len(b) // 2] ^= 0xFF
                open(p, "wb").write(b)
                want_code = "hash-mismatch"
            port = serve()
            code, log = e2e("apply", port)
            got = e2e_code(log)
            check(got == want_code, f"refused: {name} -> {want_code}", f"got {got}")
            check("installer started" not in log, f"refused: {name}: no installer was started")
            check(sha_tree(INST) == before, f"refused: {name}: installed program untouched")
            check(not glob.glob(os.path.join(DATA, "updates", "*", "*.exe")) or want_code != "hash-mismatch", f"refused: {name}: no unverified installer kept")
        make_feed("0.1.1-dev")
        port = serve()
        code, log = e2e("check", port)
        check(e2e_code(log) == "available", "control: the genuine signed feed is accepted (check only)", log[-200:])
        make_feed("0.1.1-dev", extra=("--issued-at", iso_ago(3), "--expires-at", iso_ago(-4)))
        port = serve()
        code, log = e2e("check", port)
        check(e2e_code(log) == "replay", "refused: older signed information than one already seen (replay)", e2e_code(log))
        make_feed("0.1.0-dev")
        port = serve()
        code, log = e2e("check", port)
        check(e2e_code(log) == "up-to-date", "same version offered: nothing to do")
        stop_server()

    if want("update-apply"):
        print("## update A -> B (recording blocks it first)")
        # a fresh anti-replay floor: the replay test above left a newer one
        shutil.rmtree(os.path.join(DATA, "updates"), ignore_errors=True)
        make_feed("0.1.1-dev", extra=("--note", "synthetic note"))
        port = serve()
        code, log = e2e("gate", port)
        check("apply while recording: busy-recording" in log, "install refused while recording", log[-300:])
        check("apply: installer started" in log, "after the recording stopped the installer is started")
        stop_server()
        done = wait_for(lambda: version_of_install() == "# version=0.1.1-dev" and not os.path.exists(os.path.join(INST, "install-state.txt")), 180)
        check(done, "installer replaced the program", version_of_install())
        check(os.path.isfile(os.path.join(INST, "previous", "install-manifest.txt")) and "0.1.0-dev" in open(os.path.join(INST, "previous", "install-manifest.txt"), encoding="utf-8").readline(), "previous version kept for recovery")
        check(sha_tree(os.path.join(DATA, "settings"), skip=("logs",)) == settings_hash or os.path.exists(marker), "marker file of user data still there")
        check(open(marker, encoding="utf-8").read() == '{"synthetic":"p7 user data","scene":"x"}', "user settings file byte-identical after update")
        code, log = app(["--exit-after-ms", "6000"])
        check(code == 0 and "Onframe 0.1.1-dev starting" in log and "RESULT ok app=desktop" in log, "new version starts with the existing user data")

    if want("rollback"):
        print("## rollback to the previous version and forward again")
        unins = os.path.join(INST, "uninstall.exe")
        code, out = run(f'"{unins}" /ROLLBACK _?={INST}', "rollback", 120, shell=True)
        check(version_of_install() == "# version=0.1.0-dev", "rollback restores 0.1.0-dev", version_of_install())
        code, log = app(["--exit-after-ms", "5000"])
        check("Onframe 0.1.0-dev starting" in log and code == 0, "rolled-back program starts")
        check(open(marker, encoding="utf-8").read() == '{"synthetic":"p7 user data","scene":"x"}', "user settings intact after rollback")
        check(os.path.isfile(os.path.join(DATA, "backup", "before-0.1.0-dev", "p7-marker.json")) and os.path.isfile(os.path.join(DATA, "backup", "before-0.1.1-dev", "p7-marker.json")), "settings were backed up before the other version ran")
        run(f'"{unins}" /ROLLBACK _?={INST}', "roll forward", 120, shell=True)
        check(version_of_install() == "# version=0.1.1-dev", "second rollback swaps forward again")

    if want("installer-guards"):
        print("## installer guards")
        before = sha_tree(INST, skip=("previous",))   # a failed upgrade clears the old previous\ by design
        code, out = installer(SETUP["0.1.0-dev"])
        check(code == 3, "silent downgrade refused (exit 3)", f"code={code}")
        # a named instance holds the "-Running" mutex, which does not depend on --data-dir
        os.makedirs(os.path.join(DATA, "instances", "p7busy", "settings"), exist_ok=True)  # must exist, or only a message box opens
        running = subprocess.Popen([EXE, "--qt", "--data-dir", DATA, "--instance", "p7busy", "--log", os.path.join(WORK, "busy.log"), "--exit-after-ms", "60000"])
        plog.write(f"{time.strftime('%H:%M:%S')} pid={running.pid} running-app guard\n"); plog.flush()
        seen = wait_for(lambda: mutex_exists("Local\\OnframeDesktopDev-Running"), 40, 0.5)
        code, out = installer(SETUP["0.1.1-dev"], "/ALLOWDOWNGRADE")
        check(seen and code == 2 and running.poll() is None, "installer refuses while the program runs, and does not close it (exit 2)", f"seen={seen} code={code}")
        try:
            running.wait(timeout=90)
        except subprocess.TimeoutExpired:
            running.kill()
        check(sha_tree(INST, skip=("previous",)) == before, "downgrade refusal changed nothing")
        # file in use: an open handle inside runtime\ makes the move fail -> rolled back, exit 5
        lock = open(os.path.join(INST, "runtime", "bin", "64bit", "zlib.dll"), "rb")
        code, out = installer(SETUP["0.1.1-dev"], "/ALLOWDOWNGRADE")
        lock.close()
        check(code == 5, "upgrade with a locked file fails and is rolled back (exit 5)", f"code={code}")
        check(sha_tree(INST, skip=("previous",)) == before and not os.path.exists(os.path.join(INST, "install-state.txt")), "locked-file failure left the installation intact")
        code, log = app(["--exit-after-ms", "4000"])
        check(code == 0 and "RESULT ok" in log, "program still starts after the failed upgrade")
        # interrupted upgrade (power loss): crafted leftovers, then any installer run recovers first
        prev = os.path.join(INST, "previous")
        shutil.rmtree(prev, ignore_errors=True)
        os.makedirs(prev)
        for n in ("runtime", "ui", "assets", "licenses", "THIRD_PARTY_NOTICES.txt", "install-manifest.txt"):
            if os.path.exists(os.path.join(INST, n)):
                os.rename(os.path.join(INST, n), os.path.join(prev, n))
        os.makedirs(os.path.join(INST, "runtime"))
        open(os.path.join(INST, "runtime", "half-written.bin"), "w").write("x")
        open(os.path.join(INST, "install-state.txt"), "w").write("moving\r\n")
        code, out = installer(SETUP["0.1.1-dev"], "/ALLOWDOWNGRADE")
        check(code == 0 and version_of_install() == "# version=0.1.1-dev" and not os.path.exists(os.path.join(INST, "runtime", "half-written.bin")), "interrupted upgrade recovered, then installed", f"code={code}")
        # interrupted in the middle of the moves: only runtime and ui were moved, the file list is still in place
        prev = os.path.join(INST, "previous")
        shutil.rmtree(prev, ignore_errors=True)
        os.makedirs(prev)
        for n in ("runtime", "ui"):
            os.rename(os.path.join(INST, n), os.path.join(prev, n))
        open(os.path.join(INST, "install-state.txt"), "w").write("moving\r\n")
        code, out = installer(SETUP["0.1.1-dev"], "/ALLOWDOWNGRADE")
        check(code == 0 and os.path.isfile(EXE) and version_of_install() == "# version=0.1.1-dev", "upgrade interrupted after two moves is recovered (old runtime not deleted)", f"code={code}")
        # unsafe folders
        foreign = os.path.join(WORK, "foreign", "Onframe")
        os.makedirs(foreign, exist_ok=True)
        open(os.path.join(foreign, "keep.txt"), "w").write("not ours")
        code, out = installer(SETUP["0.1.0-dev"], dest=foreign)
        check(code == 4 and os.path.isfile(os.path.join(foreign, "keep.txt")) and len(os.listdir(foreign)) == 1, "non-empty foreign folder refused (exit 4), nothing written")
        dd = os.path.join(WORK, "a", "..", "Onframe2", "Onframe")
        code, out = installer(SETUP["0.1.0-dev"], dest=dd)
        check(code == 4 and not os.path.exists(os.path.join(WORK, "Onframe2")), "path with '..' refused (exit 4)", f"code={code}")

    if want("crash"):
        print("## crash dump and diagnostics")
        shutil.rmtree(os.path.join(DATA, "crashdumps"), ignore_errors=True)
        code, log = app(["--simulate-crash"], timeout=60)
        dumps = glob.glob(os.path.join(DATA, "crashdumps", "*.dmp"))
        check(code != 0 and len(dumps) == 1, "crash writes one dump file", f"code={code} dumps={len(dumps)}")
        if dumps:
            check(0 < os.path.getsize(dumps[0]) < 30 * 1024 * 1024, f"dump is a mini dump ({os.path.getsize(dumps[0]) // 1024} KB, not full memory)")
            side = open(dumps[0][:-4] + ".txt", encoding="utf-8").read()
            check(f"version: {version_of_install().split('=')[1]}" in side and "exception: 0xc0000005" in side and "never sent anywhere" in side, "sidecar names version, exception and the privacy note")
        check("simulating a crash" in log, "the run that crashed was the crash simulation (the handler itself writes no log line: docs/35 §7)")
        code, log = app(["--exit-after-ms", "4000"])
        check("previous-run unclean=1 dumps=1" in log, "next start notices the unclean run and the dump")
        code, log = app(["--exit-after-ms", "4000"])
        check("previous-run unclean=0" in log, "a clean run clears the unclean mark")
        code, out = run([EXE, "--diag-report", "--data-dir", DATA, "--log", os.path.join(WORK, "diag.log")], "diag-report", 30)
        check("version: 0.1.0-dev" in out or "version: 0.1.1-dev" in out, "diagnostic report prints versions", out[:120])
        check("webview2 runtime:" in out and "FAKE" not in out and "streamKey" not in out, "diagnostic report: runtime info, no settings content")

    if want("uninstall"):
        print("## uninstall: only listed files, user files and data stay")
        notours = os.path.join(WORK, "notours")
        os.makedirs(os.path.join(notours, "previous"), exist_ok=True)
        open(os.path.join(notours, "previous", "keep.txt"), "w").write("a user folder named previous")
        code, out = run(f'"{os.path.join(INST, "uninstall.exe")}" /S _?={notours}', "uninstall on a foreign folder", 120, shell=True)
        check(code == 4 and os.path.isfile(os.path.join(notours, "previous", "keep.txt")), "uninstaller refuses a folder that is not an installation (deletes nothing)", f"code={code}")
        victim = os.path.join(WORK, "victim.txt")
        open(victim, "w").write("outside the install folder")
        usernote = os.path.join(INST, "user-note.txt")
        open(usernote, "w").write("a file the user put there")
        mp = os.path.join(INST, "install-manifest.txt")
        txt = open(mp, encoding="utf-8").read()
        open(mp, "w", encoding="utf-8", newline="").write(txt + "F|..\\victim.txt\r\nF|C:\\Windows\\win.ini\r\nF|\\x\r\nD|..\r\n")
        data_before = sha_tree(os.path.join(DATA, 'settings'))
        code, out = run(f'"{os.path.join(INST, "uninstall.exe")}" /S _?={INST}', "uninstall", 300, shell=True)
        check(os.path.exists(victim), "path outside the folder in the file list was NOT deleted")
        check(os.path.exists(usernote), "a user's own file in the folder was NOT deleted")
        check(not os.path.exists(os.path.join(INST, "runtime")) and not os.path.exists(os.path.join(INST, "ui")), "program files removed")
        check(sha_tree(os.path.join(DATA, "settings")) == data_before and os.path.isdir(os.path.join(DATA, "crashdumps")), "silent uninstall keeps settings and the data folders")
        check(reg_exists() == reg_before, "uninstall did not touch the registry of a real installation")

    print("## environment protection")
    check(sha_tree(obs_dir) == obs_before, "OBS settings folder unchanged")
    check(sorted((f, os.path.getsize(os.path.join(preview_rt, f))) for f in os.listdir(preview_rt)) == dev_before, "development double-click runtime unchanged")
    check(os.path.exists(smenu) == smenu_before and reg_exists() == reg_before, "no shortcut or registry change from the whole test")
finally:
    stop_server()
    if not args.keep:
        pass
print(f"INSTALL-TEST: {passed} passed, {failed} failed")
sys.exit(failed)
