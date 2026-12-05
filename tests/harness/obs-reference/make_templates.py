"""Write OBS portable-config templates for the Phase 1 test runs.

Usage: make_templates.py <output_dir> <test_root> <lua_script>
  output_dir  where the obs-studio/ template folder is written
  test_root   folder holding assets/ and receiving recordings/
  lua_script  path of bs-test.lua registered in the scene collection
OBS INI files treat backslashes as escapes, so every path is written with '/'.
"""
import json
import sys
from pathlib import Path

root = Path(sys.argv[1]) / "obs-studio"
TEST_ROOT = Path(sys.argv[2]).resolve().as_posix()
LUA_SCRIPT = Path(sys.argv[3]).resolve().as_posix()
LAST_VERSION = (33 << 24) | (0 << 16) | 3  # LIBOBS_API_VER of 33.0.3

(root).mkdir(parents=True, exist_ok=True)
(root / "global.ini").write_text(
    "[General]\n"
    f"LastVersion={LAST_VERSION}\n"
    "EnableAutoUpdates=false\n", encoding="utf-8")
(root / "user.ini").write_text(
    "[General]\n"
    "FirstRun=true\n"
    "ConfirmOnExit=false\n"
    "\n[Basic]\n"
    "Profile=BS-1080p60-nvenc\nProfileDir=BS-1080p60-nvenc\n"
    "SceneCollection=BS-Test\nSceneCollectionFile=BS-Test\n"
    "\n[BasicWindow]\n"
    "WarnBeforeStartingStream=false\nWarnBeforeStoppingStream=false\nWarnBeforeStoppingRecord=false\n",
    encoding="utf-8")

profiles = {
    "BS-1080p60-nvenc": (1920, 1080, 60, "nvenc"),
    "BS-1080p30-nvenc": (1920, 1080, 30, "nvenc"),
    "BS-720p60-nvenc": (1280, 720, 60, "nvenc"),
    "BS-720p30-nvenc": (1280, 720, 30, "nvenc"),
    "BS-1080p60-hevc": (1920, 1080, 60, "nvenc_hevc"),
    "BS-1080p60-x264": (1920, 1080, 60, "x264"),
    "BS-720p30-x264": (1280, 720, 30, "x264"),
}
for name, (w, h, fps, enc) in profiles.items():
    d = root / "basic" / "profiles" / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "basic.ini").write_text(
        f"[General]\nName={name}\n"
        "\n[Output]\nMode=Simple\nReconnect=true\nRetryDelay=2\nMaxRetries=25\n"
        f"FilenameFormatting={name} %CCYY-%MM-%DD %hh-%mm-%ss\n"
        f"\n[SimpleOutput]\nFilePath={TEST_ROOT}/recordings\nRecFormat2=hybrid_mp4\n"
        f"VBitrate=6000\nABitrate=160\nStreamEncoder={enc}\nRecQuality=Stream\n"
        "NVENCPreset2=p5\nPreset=veryfast\n"
        f"\n[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX={w}\nOutputCY={h}\n"
        f"FPSType=1\nFPSInt={fps}\n"
        "\n[Audio]\nSampleRate=48000\nChannelSetup=Stereo\n", encoding="utf-8")
    (d / "service.json").write_text(json.dumps({
        "type": "rtmp_custom",
        "settings": {"server": "rtmp://127.0.0.1:1935/live", "key": "bs-test-a", "use_auth": False},
    }, indent=2), encoding="utf-8")

ASSETS = f"{TEST_ROOT}/assets/"


def src(kind, name, settings):
    return {"id": kind, "versioned_id": kind, "name": name, "settings": settings, "enabled": True,
            "muted": False, "volume": 1.0}


def item(name, item_id, x, y, scale=1.0):
    return {"name": name, "id": item_id, "visible": True, "locked": False, "rot": 0.0, "align": 5,
            "pos": {"x": x, "y": y}, "scale": {"x": scale, "y": scale}, "bounds_type": 0}


def scene(name, items):
    return {"id": "scene", "versioned_id": "scene", "name": name,
            "settings": {"items": items, "id_counter": len(items), "custom_size": False}}


sources = [
    src("color_source_v3", "BS Color", {"color": 0xFF603020, "width": 1920, "height": 1080}),
    src("image_source", "BS Image", {"file": ASSETS + "test-pattern.png"}),
    src("browser_source", "BS Browser", {"is_local_file": True, "local_file": ASSETS + "browser-test.html",
                                         "width": 640, "height": 360}),
    src("text_gdiplus_v3", "BS Text", {"text": "broadcast-studio Phase 1 test"}),
    src("ffmpeg_source", "BS Tone", {"is_local_file": True, "local_file": ASSETS + "tone-1khz.wav",
                                      "looping": True}),
    src("monitor_capture", "BS Display", {}),
    src("window_capture", "BS Window", {}),
    scene("BS Test Pattern", [item("BS Color", 1, 0, 0), item("BS Image", 2, 80, 180, 0.75),
                              item("BS Browser", 3, 1220, 180), item("BS Text", 4, 80, 900),
                              item("BS Tone", 5, 0, 0)]),
    scene("BS Capture Check", [item("BS Display", 1, 0, 0, 0.5), item("BS Window", 2, 960, 0, 0.5)]),
]

scenes = root / "basic" / "scenes"
scenes.mkdir(parents=True, exist_ok=True)
(scenes / "BS-Test.json").write_text(json.dumps({
    "name": "BS-Test",
    "current_scene": "BS Test Pattern",
    "current_program_scene": "BS Test Pattern",
    "current_transition": "Fade",
    "transition_duration": 300,
    "sources": sources,
    "scene_order": [{"name": "BS Test Pattern"}, {"name": "BS Capture Check"}],
    "DesktopAudioDevice1": {"id": "wasapi_output_capture", "versioned_id": "wasapi_output_capture",
                            "name": "Desktop Audio", "settings": {"device_id": "default"}, "muted": True},
    "AuxAudioDevice1": {"id": "wasapi_input_capture", "versioned_id": "wasapi_input_capture",
                        "name": "Mic/Aux", "settings": {"device_id": "default"}, "muted": True},
    "modules": {"scripts-tool": [{"path": LUA_SCRIPT, "settings": {}}]},
}, indent=2), encoding="utf-8")
print("templates written to", root)
