"""Carry-over install checks on the FINAL installer (isolated: /NOINTEGRATION, own APPDATA/LOCALAPPDATA).
  py -I install-paths.py <setup.exe> <new workdir>
1. install and run under a Korean path with spaces  2. a self-signed https update address is refused
3. /UPDATE (not silent) over an installation: finishes by itself and starts the program again."""
import json, os, shutil, subprocess, sys, time

setup, work = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
here = os.path.dirname(os.path.abspath(__file__))
roaming, local = os.path.join(work, "Roaming"), os.path.join(work, "Local")
os.makedirs(roaming), os.makedirs(local)
env = dict(os.environ, APPDATA=roaming, LOCALAPPDATA=local)  # nothing of the real user folders is read or written
inst = os.path.join(work, "홍길동 사용자", "프로그램 폴더", "Onframe")
exe = os.path.join(inst, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe")
data = os.path.join(work, "데이터 폴더")
passed = failed = 0
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def check(ok, what, extra=""):
    global passed, failed
    passed, failed = passed + bool(ok), failed + (not ok)
    print(f"{'PASS' if ok else 'FAIL'} {what}" + (f" — {extra}" if extra else ""), flush=True)


def read(p):
    try:
        return open(p, encoding="utf-8", errors="replace").read()
    except OSError:
        return ""


r = subprocess.run(f'"{setup}" /S /NOINTEGRATION /D={inst}', shell=True, env=env)
check(r.returncode == 0 and os.path.isfile(exe), "installs under a Korean path with spaces", f"exit {r.returncode}")
log = os.path.join(work, "run.log")
r = subprocess.run([exe, "--qt", "--data-dir", data, "--log", log, "--exit-after-ms", "8000"], env=env, timeout=150)
check(r.returncode == 0 and "RESULT ok app=desktop" in read(log) and "layout: installed=1" in read(log), "installed program runs there and exits cleanly", f"exit {r.returncode}")

# https with a certificate nobody trusts
cert, key, slog = (os.path.join(work, n) for n in ("cert.pem", "key.pem", "tls.log"))
openssl = shutil.which("openssl") or r"C:\Program Files\Git\usr\bin\openssl.exe"
subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
                "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], check=True, capture_output=True,
               env=dict(os.environ, MSYS_NO_PATHCONV="1"))
server = subprocess.Popen([sys.executable, "-I", os.path.join(here, "..", "https-selfsigned.py"), "8443", cert, key, slog])
try:
    time.sleep(1.5)
    ulog = os.path.join(work, "tls-app.log")
    r = subprocess.run([exe, "--qt", "--data-dir", data, "--log", ulog, "--update-e2e", "check", "--update-url",
                        "https://127.0.0.1:8443/update-manifest.json"], env=env, timeout=150)
    line = next((l for l in read(ulog).splitlines() if "UPDATE-E2E error" in l), "")
    check("UPDATE-E2E error code=fetch-" in line and "REQUEST" not in read(slog), "an untrusted https certificate is refused before any request", line[-80:])
finally:
    server.kill()


def pids():
    """PIDs of the program running from this test's work folder only."""
    out = subprocess.run(["pwsh", "-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter \"Name='broadcast-studio-desktop.exe'\" | ForEach-Object { '{0}|{1}' -f $_.ProcessId, $_.ExecutablePath }"],
                         capture_output=True, text=True, encoding="utf-8").stdout
    return [int(l.split("|")[0]) for l in out.splitlines() if "|" in l and l.split("|", 1)[1].lower().startswith(work.lower())]


up = subprocess.Popen(f'"{setup}" /UPDATE /NOINTEGRATION /D={inst}', shell=False, env=env)
try:
    code = up.wait(timeout=600)
except subprocess.TimeoutExpired:
    up.kill()  # our own installer process
    code = None
check(code == 0, "/UPDATE finishes without any click", f"exit {code}")
started = []
for _ in range(60):
    started = pids()
    if started:
        break
    time.sleep(1)
check(bool(started), "the program is started again afterwards", f"pid {started}")
time.sleep(12)
for pid in started:  # only the process started from this test's folder
    helper = [sys.executable, "-I", os.path.join(here, "..", "wp1", "win.py"), str(pid)]
    for w in json.loads(subprocess.run(helper + ["list"], capture_output=True, text=True).stdout or "[]"):
        if w["class"] == "BroadcastStudioMainWindow":
            subprocess.run(helper + ["post", str(w["hwnd"]), "16", "1", "0", "0"], capture_output=True)  # WM_CLOSE, forced
for _ in range(40):
    if not pids():
        break
    time.sleep(1)
left = pids()
for pid in left:
    subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True)
check("layout: installed=1" in read(os.path.join(local, "Onframe (dev)", "logs", "desktop.log")), "the restarted program uses the (test) user folders")
print(f"INSTALL-PATHS: {passed} passed, {failed} failed")
sys.exit(failed)
