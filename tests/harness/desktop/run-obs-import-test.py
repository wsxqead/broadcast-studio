"""Phase 6.2 OBS settings import runner (Git Bash / Python, no PowerShell).

Builds a SYNTHETIC OBS configuration folder (fake profile, scene collections with secrets, missing media, an
unsupported plugin source, a damaged file), starts the app with --obs-config-dir pointing at it (the real OBS folder
is never read), runs ?obsImportTest=<mode>, and afterwards checks:
  - the synthetic OBS folder is byte-for-byte unchanged (SHA-256 before/after),
  - no fake secret (stream key, URL token) appears in the settings folder or the host log,
  - the recording and the stream received back from the local server show the imported scene,
  - the saved presets (read from disk) carry the converted values.
Only processes started here are ended (Popen handles). Servers bind to 127.0.0.1 (preview folder configs).

Usage: py -I run-obs-import-test.py --mode 1|2 --work <dir> [--fresh] [--purge-after]
Env:   BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN, BS_UI_DIR
"""
import sys as _s
try:
    _s.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass
import argparse, glob, hashlib, json, os, re, shutil, subprocess, threading, time, urllib.parse

ap = argparse.ArgumentParser()
ap.add_argument("--mode", type=int, default=1)
ap.add_argument("--work", required=True)
ap.add_argument("--fresh", action="store_true")
ap.add_argument("--purge-after", action="store_true")
ap.add_argument("--timeout", type=int, default=240)
args = ap.parse_args()
PREVIEW, MTX, FFBIN, UI = (os.environ[k] for k in ("BS_PREVIEW", "BS_MEDIAMTX_EXE", "BS_FFMPEG_BIN", "BS_UI_DIR"))
FFMPEG = os.path.join(FFBIN, "ffmpeg.exe")
EXE = os.path.join(PREVIEW, "runtime", "bin", "64bit", "broadcast-studio-desktop.exe")
WORK = os.path.abspath(args.work)
SET = os.path.join(WORK, "settings")
OBS = os.path.join(WORK, "fake-obs")
LOG = os.path.join(WORK, f"obsImportTest-{args.mode}.log")
FAKE_KEY, FAKE_TOKEN = "FAKE-KEY-SECRET-12345", "SECRETTOKEN"
os.makedirs(os.path.join(WORK, "recordings"), exist_ok=True)
procs, plog = {}, open(os.path.join(WORK, "processes.txt"), "a", encoding="utf-8")


def start(name, cmd, cwd, purpose, stderr=subprocess.DEVNULL):
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.DEVNULL, stderr=stderr)
    procs[name] = p
    plog.write(f"{time.strftime('%H:%M:%S')} pid={p.pid} {name}: {cmd[0]} ({purpose})\n"); plog.flush()
    return p


def stop(name):
    p = procs.pop(name, None)
    if p and p.poll() is None:
        subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)  # our own process tree only


# ---------------------------------------------------------------- the synthetic OBS folder
def item(name, uuid, x=0, y=0, sx=1, sy=1, **kw):
    d = {"name": name, "source_uuid": uuid, "id": 1, "pos": {"x": x, "y": y}, "scale": {"x": sx, "y": sy}, "rot": 0.0, "align": 5, "bounds_type": 0,
         "bounds_align": 0, "bounds": {"x": 0.0, "y": 0.0}, "bounds_crop": False, "crop_left": 0, "crop_top": 0, "crop_right": 0, "crop_bottom": 0,
         "visible": True, "locked": False, "group_item_backup": False}
    d.update(kw)
    return d


def src(id_, name, uuid, settings=None, **kw):
    d = {"id": id_, "versioned_id": id_, "name": name, "uuid": uuid, "settings": settings or {}, "volume": 1.0, "muted": False, "mixers": 255,
         "monitoring_type": 0, "balance": 0.5, "sync": 0, "flags": 0, "enabled": True, "filters": []}
    d.update(kw)
    return d


def scene(name, uuid, items):
    return src("scene", name, uuid, {"id_counter": len(items), "items": items})


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w", encoding="utf-8", newline="").write(text)


def build_fake_obs():
    shutil.rmtree(OBS, ignore_errors=True)
    prof = os.path.join(OBS, "basic", "profiles")
    write(os.path.join(prof, "TestProfile", "basic.ini"),
          "[General]\nName=Test Profile\n\n[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX=1280\nOutputCY=720\nFPSType=1\nFPSInt=30\n\n[Audio]\nSampleRate=48000\n\n"
          "[Output]\nMode=Advanced\nFilenameFormatting=%CCYY-%MM-%DD %hh-%mm-%ss\n\n[AdvOut]\nEncoder=jim_hevc_nvenc\nTrackIndex=1\nTrack1Bitrate=192\n"
          "RecFormat2=mkv\nRecEncoder=none\nRecTracks=1\nRecFilePath=D:\\\\OBS\\\\Rec\n")
    write(os.path.join(prof, "TestProfile", "streamEncoder.json"), json.dumps({"bitrate": 4500, "keyint_sec": 2, "rate_control": "CBR"}))
    write(os.path.join(prof, "TestProfile", "service.json"),
          json.dumps({"type": "rtmp_custom", "settings": {"server": "rtmp://127.0.0.1:1935/live", "key": FAKE_KEY, "use_auth": False}}))
    write(os.path.join(prof, "SimpleProfile", "basic.ini"),
          "[General]\nName=Simple Profile\n\n[Video]\nBaseCX=1280\nBaseCY=720\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=59.94\n\n[Audio]\nSampleRate=44100\n\n"
          "[Output]\nMode=Simple\n\n[SimpleOutput]\nStreamEncoder=x264\nVBitrate=3000\nABitrate=128\nRecFormat2=mp4\nRecQuality=Small\nRecEncoder=x264\nFilePath=D:\\\\OBS\\\\Simple\n")
    write(os.path.join(prof, "SimpleProfile", "service.json"), json.dumps({"type": "rtmp_common", "settings": {"service": "Twitch", "server": "auto", "key": FAKE_KEY}}))
    sc = os.path.join(OBS, "basic", "scenes")
    show = {
        "name": "Show", "current_scene": "Main", "scene_order": [{"name": "Main"}, {"name": "Lower"}], "current_transition": "Fade", "transition_duration": 400,
        "transitions": [], "modules": {"scripts-tool": [{"path": "C:/obs/evil.py"}]},
        "sources": [
            scene("Main", "u-main", [
                item("bg", "u-bg", locked=True), item("logo", "u-logo", 40, 40), item("Grp", "u-grp", 100, 100),
                item("web", "u-web", 0, 600, 1, 1), item("media", "u-media", 800, 0), item("Lower", "u-lower", 0, 0, 0.5, 0.5, visible=False),
                item("label", "u-label", 900, 900), item("ndi", "u-ndi", 0, 0)]),
            scene("Lower", "u-lower", [item("label", "u-label", 10, 10), item("bg", "u-bg")]),
            src("group", "Grp", "u-grp", {"items": [item("shape", "u-shape", 5, 5)]}),
            src("color_source_v3", "bg", "u-bg", {"color": 4278190335, "width": 1920, "height": 1080},
                filters=[{"id": "crop_filter", "name": "Crop", "enabled": True, "settings": {"left": 4}}, {"id": "nvidia_audiofx_filter", "name": "VST", "enabled": True, "settings": {}}]),
            src("color_source_v3", "shape", "u-shape", {"color": 4294901760, "width": 200, "height": 200}),
            src("image_source", "logo", "u-logo", {"file": "C:/definitely/missing/logo.png"}),
            src("browser_source", "web", "u-web", {"url": f"https://overlay.invalid/w?theme=dark&token={FAKE_TOKEN}&lang=ko", "width": 800, "height": 200}),
            src("ffmpeg_source", "media", "u-media", {"is_local_file": True, "local_file": "C:/definitely/missing/clip.mp4"}),
            src("text_gdiplus_v3", "label", "u-label", {"text": "한글 라벨", "font": {"face": "Arial", "size": 48}}),
            src("ndi_source", "ndi", "u-ndi", {"ndi_source_name": "PC (cam)"}),
        ]}
    write(os.path.join(sc, "Show.json"), json.dumps(show, ensure_ascii=False))
    full = {"name": "Full", "current_scene": "S", "sources": [
        scene("S", "f-s", [item("bg", "f-bg")]), src("color_source_v3", "bg", "f-bg", {"color": 4278255360, "width": 1920, "height": 1080})],
        # OBS saves its global devices beside "sources", not inside it.
        "DesktopAudioDevice1": src("wasapi_output_capture", "Desktop Audio", "f-da", {"device_id": "default"}, volume=0.5),
        "AuxAudioDevice1": src("wasapi_input_capture", "Mic/Aux", "f-mic", {"device_id": "default"}, muted=True)}
    write(os.path.join(sc, "Full.json"), json.dumps(full))
    cap = {"name": "Capture", "current_scene": "C", "sources": [
        scene("C", "c-s", [item("screen", "c-1"), item("win", "c-2"), item("cam", "c-3")]),
        src("monitor_capture", "screen", "c-1", {"monitor": 0}), src("window_capture", "win", "c-2", {"window": "Calc:CalcFrame:calc.exe"}),
        src("dshow_input", "cam", "c-3", {"video_device_id": "Cam:\\\\?\\usb#vid"})]}
    write(os.path.join(sc, "Capture.json"), json.dumps(cap))
    write(os.path.join(sc, "Damaged.json"), "{ this is not json at all")


def hash_tree(root):
    out = {}
    for dp, _, fns in os.walk(root):
        for fn in fns:
            fp = os.path.join(dp, fn)
            out[os.path.relpath(fp, root)] = hashlib.sha256(open(fp, "rb").read()).hexdigest()
    return out


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, **kw)


if args.mode == 1:
    if args.fresh and os.path.isdir(SET):
        run([EXE, "--purge-credentials", "--settings-dir", SET, "--log", os.path.join(WORK, "purge.log")])
        shutil.rmtree(SET, ignore_errors=True)
    build_fake_obs()
before = hash_tree(OBS)
if os.path.exists(LOG):
    os.remove(LOG)
recv_path = os.path.join(WORK, f"recv-{args.mode}.flv")
state = {"recording": "", "recv": None}


def receive():
    for attempt in range(12):  # the server has the path only once the first frames arrived
        p = start("recv", [FFMPEG, "-y", "-loglevel", "error", "-i", "rtmp://127.0.0.1:1935/live/bs-ms-A", "-t", "6", "-c", "copy", recv_path], WORK,
                  f"receiver attempt {attempt + 1}", stderr=open(os.path.join(WORK, "recv-err.txt"), "w"))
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
            m = re.search(r"OBSTEST LIVE recording=(.*)$", line)
            if m and not state["recv"]:
                state["recording"] = m.group(1).strip()
                state["recv"] = True
                threading.Thread(target=receive, daemon=True).start()
            if "OBSTEST RESULT" in line:
                return


try:
    start("vite", ["cmd", "/c", "npm", "run", "dev"], UI, "dev server for the scenario UI")
    time.sleep(4)
    for i in range(3):
        start(f"mediamtx{i}", [MTX, "mediamtx.yml"], os.path.join(PREVIEW, "servers", f"srv{i}"), "local test server (127.0.0.1)")
    time.sleep(2)
    if args.mode == 1:
        threading.Thread(target=watch, daemon=True).start()
    url = f"http://127.0.0.1:5173/?obsImportTest={args.mode}&autoQuit=1&obsDir=" + urllib.parse.quote(OBS.replace("\\", "/"), safe="")
    app = start("app", [EXE, "--qt", "--dev-url", url, "--settings-dir", SET, "--webview-data", os.path.join(WORK, "webview-data"), "--log", LOG, "--recordings", os.path.join(WORK, "recordings"),
                        "--obs-config-dir", OBS], os.path.dirname(EXE), "the app under test")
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
        # Runs on exit and on errors; only the scope of this run's settings folder.
        subprocess.run([EXE, "--purge-credentials", "--settings-dir", SET, "--log", os.path.join(WORK, "purge-after.log")],
                       stdin=subprocess.DEVNULL, capture_output=True)


def lines(pat):
    if not os.path.exists(LOG):
        return []
    return [l.split("UI: ", 1)[-1].strip() for l in open(LOG, "rb").read().decode("utf-8", "replace").splitlines() if re.search(pat, l)]


for l in lines(r"OBSTEST (FAIL|RESULT)"):
    print(l)
for l in lines(r"RESULT ok app=desktop")[-1:]:
    print(l.split("] ", 1)[-1])

# ---------------------------------------------------------------- independent checks
bad = []
after = hash_tree(OBS)
print("OBS folder unchanged:", "PASS" if before == after else "FAIL")
if before != after:
    bad.append("obs folder changed")
leaks = []
for dp, _, fns in os.walk(SET):
    for fn in fns:
        data = open(os.path.join(dp, fn), "rb").read().decode("utf-8", "replace")
        for secret in (FAKE_KEY, FAKE_TOKEN):
            if secret in data:
                leaks.append((os.path.join(dp, fn), secret))
logtext = open(LOG, "rb").read().decode("utf-8", "replace") if os.path.exists(LOG) else ""
for secret in (FAKE_KEY, FAKE_TOKEN):
    if secret in logtext:
        leaks.append((LOG, secret))
print("secrets in settings folder / host log:", "PASS (none)" if not leaks else f"FAIL {leaks}")
if leaks:
    bad.append("secret leaked")


def docs(kind_dir):
    out = []
    for f in glob.glob(os.path.join(SET, "**", "*.json"), recursive=True):
        try:
            d = json.load(open(f, encoding="utf-8"))
        except Exception:
            continue
        if isinstance(d, dict) and d.get("name", "").startswith(kind_dir):
            out.append((os.path.relpath(f, SET), d))
    return out


if args.mode == 1:
    saved = {n: d for _, d in docs("OBS: ") for n in [d["name"]]}
    sp = next((d for f, d in docs("OBS: Test Profile") if "streamPreset" in f.replace("\\", "/") or "stream" in f), None)
    streams = [d for f, d in docs("OBS: Test Profile") if "service" in d]
    ok = bool(streams) and streams[0]["service"]["settings"]["server"] == "rtmp://127.0.0.1:1935/live" and streams[0]["video"]["width"] == 1280 and streams[0]["video"]["bitrateKbps"] == 4500
    print("saved stream preset values (server, 1280 wide, 4500 kbps; no key field):", "PASS" if ok and "key" not in json.dumps(streams[0]).lower().replace("keyint", "") else "FAIL")
    audios = [d for f, d in docs("OBS: Simple Profile") if "desktopDevice" in d]
    ok2 = bool(audios) and audios[0]["desktopDevice"] == "default" and audios[0]["micDevice"] == "default"
    print("saved audio preset of the global-audio import:", "PASS" if ok2 else "FAIL", [a.get("desktopDevice") for a in audios])
    recs = [d for f, d in docs("OBS: Simple Profile") if "container" in d]
    ok3 = bool(recs) and recs[0]["container"] == "mp4" and recs[0]["video"]["rateControl"] == "cqp"
    print("saved recording preset of the Simple profile (mp4, own encoder, CQP):", "PASS" if ok3 else "FAIL")
    if not (ok and ok2 and ok3):
        bad.append("saved values")

    W, H = 192, 108
    def frames(path):
        out = run([FFMPEG, "-v", "error", "-i", path, "-vf", f"fps=4,scale={W}:{H}:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).stdout
        n = W * H * 3
        return [out[i:i + n] for i in range(0, len(out) - n + 1, n)]
    def check(label, path):
        if not path or not os.path.exists(path):
            print(f"FRAMES {label}: FAIL no file {path}"); return False
        fr = frames(path)
        def px(f, x, y):
            o = (y * W + x) * 3
            return f[o], f[o + 1], f[o + 2]
        red = sum(1 for f in fr if px(f, 100, 70)[0] > 200 and px(f, 100, 70)[1] < 60 and px(f, 100, 70)[2] < 60)  # canvas (1000,700): the red bg of "Main"
        ok = len(fr) >= 8 and red >= len(fr) * 0.8
        print(f"FRAMES {label}: {'PASS' if ok else 'FAIL'} frames={len(fr)} red={red}")
        return ok
    r1 = check("recording of the imported profile", state["recording"].replace("\\", "/"))
    r2 = check("stream received back from the local server", recv_path)
    if not (r1 and r2):
        bad.append("frames")

print("OVERALL:", "PASS" if not bad else f"FAIL {bad}")
