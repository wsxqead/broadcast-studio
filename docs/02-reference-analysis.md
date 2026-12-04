# 02. 참고 자료 조사

- 조사일: **2026-12-04**
- 조사 방법: GitHub REST API(저장소 메타데이터, 릴리스, 파일 트리), `git ls-remote`(태그 → commit 해석), 공식 위키/문서 페이지 열람. **소스 전체를 내려받거나 빌드하지 않았다.**
- 표기: ✅ 확인된 사실 / 💡 해석·설계 제안 / ❓ 미확인

## 1. 조사 대상 요약

| 프로젝트 | URL | 확인 버전 | Commit | 라이선스 | 최근 활동 | 저장소 크기(GitHub 보고값) |
|---|---|---|---|---|---|---|
| OBS Studio | https://github.com/obsproject/obs-studio | 33.0.3 (2026-11-22) | `f2aa9ce69caa7239ef26660b5889de4f53d9880e` (태그 객체 `d4ec27c7…`) / master `d6101e1a…` | GPL-2.0 (COPYING), 헤더는 GPL-2.0-or-later | 2026-12-04 push | 약 84MB(git 압축 이력) |
| obs-browser | https://github.com/obsproject/obs-browser | OBS 33.0.3이 참조하는 submodule | `08a0ada1d77b7003735823ff07cf1be1fb427ac1` | GPL-2.0 | 2026-11-17 | 약 1MB |
| obs-multi-rtmp | https://github.com/sorayuki/obs-multi-rtmp | 0.7.4.5 (2026-10-25) | `a26d9b02101ce4238bf8f10b5ae6231e7d6c15bc` | GPL-2.0 | 2026-11-18 | 약 1.5MB |
| Branch Output | https://github.com/OPENSPHERE-Inc/branch-output | 1.0.13 (2026-09-27) | `f54e1f88bc874a38d65c454256503a3ecb77a03d` | GPL-2.0 | 2026-11-29 | 약 3.2MB |
| FFmpeg | https://github.com/FFmpeg/FFmpeg | 최신 릴리스 태그 `n9.1` | (태그만 확인) | LGPL-2.1+ / 선택 구성 시 GPL | 활발 | 약 512MB |
| GStreamer | https://github.com/GStreamer/gstreamer | 안정 `1.28.9`, 개발 `1.29.2` | (태그만 확인) | 주로 LGPL-2.1+ (플러그인별 상이) | 활발 | 약 380MB |
| CEF | https://github.com/chromiumembedded/cef | OBS 33.0 사용 버전: CEF 150 / 브랜치 7871 | — | BSD 계열(❓ 정확한 파일 미확인) | 활발 | — |
| obs-websocket | https://github.com/obsproject/obs-websocket | master `bbd1ef0a…` | — | GPL-2.0 | 2026-11-24 | — |
| Streamlabs Desktop | https://github.com/streamlabs/desktop | — | — | GPL-3.0 | 활발 | — |
| obs-studio-node | https://github.com/streamlabs/obs-studio-node | — | — | GPL-2.0 | 활발 | — |
| CMake | https://github.com/Kitware/CMake | v4.5.1 (2026-11-19) | — | BSD-3-Clause | | |
| Ninja | https://github.com/ninja-build/ninja | v1.13.2 (2025-11-20) | — | Apache-2.0 | | |
| MediaMTX | https://github.com/bluenviron/mediamtx | v1.22.1 (2026-12-03) | — | MIT | 활발 | 약 11MB |
| SRS | https://github.com/ossrs/srs | v6.0-r3 (2026-10-31) | — | MIT | 활발 | |
| nginx-rtmp-module | https://github.com/arut/nginx-rtmp-module | 릴리스 없음 | — | BSD-2-Clause | 마지막 push 2024-12-24 | |

- ✅ GitHub "latest release" API는 obs-browser에 대해 2018년의 `1.31`을 반환한다. obs-browser는 별도 릴리스가 아니라 OBS 본체의 submodule commit으로 버전이 관리되므로 **OBS 태그가 참조하는 commit을 기준으로 삼아야 한다.**
- ❓ 저장소 크기는 GitHub API의 `size` 값(압축된 Git 이력 기준)이다. 실제 clone 후 작업 트리 크기와 다르다.

## 2. OBS Studio 33.0.3 구조 분석

### 2.1 저장소 최상위 구성 (✅ 33.0.3 태그 기준)

```text
libobs/            핵심 엔진 (C API) — 장면, 소스, 오디오, 인코더, 출력, 플러그인 로더
libobs-d3d11/      Windows Direct3D 11 그래픽 백엔드
libobs-opengl/     Linux/macOS OpenGL 백엔드
libobs-metal/      macOS Metal 백엔드
libobs-winrt/      Windows Graphics Capture 등 WinRT 기능
frontend/          OBS Studio Qt UI 응용프로그램 (과거 UI/ 디렉터리)
  ├─ api/          obs-frontend-api (플러그인이 UI와 상호작용하는 API)
  ├─ docks/ widgets/ dialogs/ settings/ wizards/ importers/ updater/ oauth/ ...
plugins/           기능 플러그인 (각각 DLL)
deps/              내부 보조 라이브러리, libdshowcapture(submodule)
shared/            공용 코드
cmake/ build-aux/ test/ docs/
```

### 2.2 Windows 관련 플러그인 (✅ `plugins/` 목록)

| 플러그인 | 역할 |
|---|---|
| `win-capture` | 디스플레이/윈도우/게임 캡처 (게임 캡처는 DLL 인젝션 후킹 방식) |
| `win-dshow` | 웹캠, 캡처보드 (DirectShow) |
| `win-wasapi` | 마이크, 시스템 오디오, 프로그램별 오디오 캡처 |
| `obs-nvenc` | NVIDIA NVENC 인코더 |
| `obs-qsv11` | Intel Quick Sync 인코더 |
| `obs-ffmpeg` | FFmpeg 기반 인코더(AMD AMF 포함)·미디어 소스·녹화 muxer |
| `obs-x264` | CPU 인코더 |
| `obs-outputs` | RTMP/RTMPS 송출, FLV 출력 |
| `obs-webrtc` | WHIP 송출 |
| `obs-filters`, `nv-filters` | 크로마키, 색보정, 마스크, 노이즈 억제/게이트, 컴프레서, 리미터 등 |
| `obs-transitions` | 장면 전환 |
| `image-source`, `obs-text`, `text-freetype2`, `vlc-video` | 이미지/슬라이드쇼, 텍스트, VLC 미디어 |
| `obs-browser` | Browser Source(CEF) + Qt 기반 Browser Panel/Dock |
| `obs-websocket` | 외부 원격 제어 |
| `rtmp-services` | 플랫폼별 서버 목록·권장 설정 데이터 |
| `frontend-tools` | 자동 장면 전환, 출력 타이머 등 UI 의존 도구 |

💡 이 구성은 OBS Studio 앱을 쓰지 않고 **libobs + 필요한 플러그인 DLL만 가져다 써도 장기 기능 범위 대부분(캡처, 필터, 인코더, 송출)을 엔진 수준에서 확보할 수 있다는 의미**다. 단, `frontend/`가 하는 일(장면 컬렉션 저장, 프로필, 출력 관리, 미리보기 편집, Dock 시스템)은 자체 구현해야 한다.

### 2.3 빌드 요구사항 (✅ 공식 위키 "Build Instructions For Windows", 2026-12-04 열람)

- Windows 10 1909 이상 또는 Windows 11, x64 전용
- **Visual Studio 2026 (18.7.0 이상)** + Windows 11 SDK 10.0.26100.0 이상 + C++ ATL + MSVC v145
- Git for Windows
- **CMake 4.2 이상** (4.5.0-rc1은 알려진 문제가 있어 위키는 4.4.4 권장)
- 명령: `git clone --recursive` → `cmake --preset windows-x64` → `cmake --build --preset windows-x64`
- 실행 파일: `build_x64\rundir\<Config>\bin\64bit\obs64.exe`

✅ `CMakePresets.json`의 `windows-x64` 프리셋: generator `Visual Studio 18 2026`, `architecture x64,version=10.0.26100.0`, **`toolset v143,version=14.44`**, `ENABLE_BROWSER=true`.
❓ 위키는 MSVC v145를 요구하는데 프리셋은 v143 14.44 toolset을 지정한다. VS 2026에서 v143 14.44 toolset 구성요소를 별도로 설치해야 하는지 **Phase 1에서 확인 필요**.

✅ 의존성은 CMake 설정 단계에서 자동 다운로드된다 (`CMakePresets.json`의 `dependencies`):

| 의존성 | 버전 | 출처 |
|---|---|---|
| obs-deps (prebuilt) | `2026-10-23` | https://github.com/obsproject/obs-deps/releases |
| Qt6 (prebuilt) | `2026-10-23` 빌드, Qt **6.11.1** | 위와 동일 |
| CEF | `7871` revision 2 | https://cdn-fastly.obsproject.com/downloads |

✅ obs-deps의 FFmpeg 빌드 스크립트(`deps.ffmpeg/99-ffmpeg.ps1`): FFmpeg **8.1.2**, 구성 옵션에 **`--enable-gpl --enable-version3`**, `--enable-libx264`, `--enable-libsrt`, `--enable-librist`, `--enable-shared` 등. → OBS가 배포하는 FFmpeg DLL은 **GPLv3 조건 빌드**다 ([04](04-license-analysis.md)).

✅ OBS 33.0 변경점 중 관련 항목(33.0.0 릴리스 노트): CEF 127 → 150 업데이트, **플러그인 로딩 구조 전면 개편**(1st-party는 `core` 폴더, 3rd-party 구 경로는 34.0까지만 지원). 💡 → OBS 내부 구조는 메이저 버전마다 크게 바뀐다. 포크(A안) 유지 비용의 근거.

### 2.4 libobs 사용 흐름 (💡 소스 구조와 공식 문서 docs.obsproject.com 기준 요약, 실제 호출 검증은 Phase 2)

```text
obs_startup(locale, module_config_path, profiler)       엔진 초기화
obs_reset_video(&ovi)   그래픽 모듈(libobs-d3d11), 캔버스 해상도, FPS, 출력 포맷 설정
obs_reset_audio(&oai)   샘플레이트, 채널
obs_load_all_modules() / obs_post_load_modules()          플러그인 DLL 로드
obs_source_create("monitor_capture", ...)                 소스 생성
obs_scene_create() / obs_scene_add()                      장면 구성
obs_set_output_source(0, scene_source)                    송출 채널에 장면 연결
obs_display_create(&gs_init_data{hwnd...})                미리보기: 네이티브 창(HWND)에 렌더링
obs_video_encoder_create("obs_nvenc_h264_tex"...)         인코더 생성 (ID는 버전별 확인 필요)
obs_audio_encoder_create("ffmpeg_aac"...)
obs_service_create("rtmp_custom", {server, key})          송출 대상
obs_output_create("rtmp_output"...)                       출력 생성
obs_output_set_video_encoder / set_audio_encoder / set_service
obs_output_start / obs_output_stop                        송출 시작/종료
... 모든 객체 release → obs_shutdown()
```

- ✅ `obs_display_create`는 **네이티브 창 핸들(HWND)**에 렌더링한다. 💡 따라서 UI 기술과 무관하게 "미리보기 영역에 HWND를 하나 제공"할 수 있으면 미리보기를 붙일 수 있다. 이것이 Qt가 아닌 UI(D안)도 가능한 근거이며, Streamlabs Desktop(Electron + libobs)이 실제 선례다.
- 💡 `obs-frontend-api`(`frontend/api`)는 OBS Studio 앱이 제공하는 API다. **자체 앱에서는 존재하지 않으므로**, 이 API에 의존하는 서드파티 플러그인(예: obs-multi-rtmp, 각종 Dock 플러그인)은 그대로 로드되지 않거나 기능이 깨진다. libobs API만 쓰는 소스/필터/인코더 플러그인은 동작 가능성이 높다(❓ 플러그인별 확인 필요).

## 3. obs-browser 분석

- ✅ 구성: `obs-browser-source.cpp`(Browser Source), `browser-client.cpp`/`browser-app.cpp`(CEF 연동), `obs-browser-page/`(CEF 하위 프로세스 실행 파일), `panel/`(Qt 기반 Browser Dock).
- ✅ CMake 옵션: `ENABLE_BROWSER`(CEF 필요), `ENABLE_BROWSER_PANELS`(**"Enable Qt web browser panel support"**, 기본 ON).
- 💡 의미: Browser Source 부분은 Qt 없이 빌드 가능하도록 분리되어 있고, Dock(Panel)은 Qt 위젯에 묶여 있다. **Qt를 쓰지 않는 UI를 택하면 Browser Dock은 자체 구현**(WebView2 또는 CEF 창)이 필요하다. ❓ Qt 없이 Browser Source만 로드했을 때 동작 여부는 Phase 2에서 실측.
- 💡 CEF는 멀티 프로세스 구조다(렌더러, GPU 프로세스 등). Browser Source가 많을수록 메모리 사용이 크게 증가한다.

## 4. 멀티 송출 참고 프로젝트

### 4.1 obs-multi-rtmp 0.7.4.5 (✅ `src/push-widget.cpp` 확인)

- OBS Studio Dock 플러그인. 송출 대상마다 `obs_output_create(..., "multi-output", ...)`로 **추가 출력 객체**를 만든다.
- 인코더 정책: 설정에 따라 (a) `obs_frontend_get_streaming_output()`에서 **OBS 메인 송출의 인코더를 가져와 공유**하거나, (b) `obs_video_encoder_create` / `obs_audio_encoder_create`로 **독립 인코더**를 생성한다.
- 상태: 출력 시그널 `reconnect`, `reconnect_success` 등을 구독해 UI 상태(연결 중/재연결 중)를 표시.
- 프론트엔드 이벤트(`OBS_FRONTEND_EVENT_STREAMING_STARTING` 등)로 메인 송출과 연동.
- 💡 시사점: libobs는 **하나의 인코더를 여러 출력에 연결하는 구조를 이미 지원**한다. 멀티 송출 "엔진"은 새로 만들 필요가 없고, **출력 생명주기·인코더 공유 정책·상태 관리**가 실제 구현 대상이다. 단, `obs-frontend-api`에 의존하므로 자체 앱에서 그대로 재사용할 수 없다.

### 4.2 Branch Output 1.0.13 (✅ README, `src/branch-output.cpp` 확인)

- 소스/장면의 **필터**로 붙어 그 소스의 영상만 별도 `obs_view` + `video_output`으로 분기하고, 필터마다 **전용 인코더**로 송출/녹화.
- 상태 Dock, 일괄/개별 시작·정지, 자동 재연결, 녹화 분할, 리플레이 버퍼.
- ✅ 소스 주석에 기록된 실전 문제: libobs 내부 재연결 스레드가 **TCP 연결이나 RTMP 핸드셰이크에서 멈추는(stall) 경우**가 있고, **재연결 중인 출력에 `obs_output_stop()`을 호출하면 OBS가 크래시하는 경로**가 있어 별도 감시·우회 로직(`reconnectStallDetected`, crash-safe 정지 경로)을 구현했다.
- 💡 시사점: (1) 서로 다른 캔버스/해상도 송출은 `obs_view` 분기로 가능 — 가로/세로 동시 송출의 기술적 토대. (2) **libobs 재연결 로직을 그대로 믿으면 안 되며, 출력별 감시자(watchdog)가 필요**하다. 이는 [06](06-multistream-design.md)의 설계 요구사항이 된다.

### 4.3 OBS 기본 기능

- ✅ OBS 30 이후 "Multitrack Video(Enhanced Broadcasting)"가 있지만 이는 한 플랫폼(Twitch 등)에 여러 화질을 보내는 기능이며 **여러 플랫폼 동시 송출 기능은 아니다**(❓ 33.0 기준 세부 동작은 미확인).
- 💡 OBS Studio 본체에는 다중 플랫폼 동시 송출 UI가 없다 → 플러그인 의존. 이것이 제품의 차별점 공간이다.

## 5. Streamlabs Desktop / obs-studio-node (D안의 실제 선례)

- ✅ Streamlabs Desktop: "Free and open source streaming software built on OBS and Electron", GPL-3.0.
- ✅ obs-studio-node: "libOBS (OBS Studio) for Node.Js, Electron and similar tools", GPL-2.0.
- 💡 웹 UI(Electron) + libobs 엔진 구조가 상용 수준 제품으로 운영되고 있다는 근거. 동시에 이 제품도 GPL로 소스를 공개하고 있다는 점은 라이선스 판단의 참고가 된다([04](04-license-analysis.md)). ❓ 프로세스 구조(엔진 별도 프로세스 여부), 미리보기 구현 방식은 소스 미열람으로 **추가 조사 필요**.

## 6. FFmpeg / GStreamer / Windows Media Foundation

- FFmpeg: 코덱·muxer·프로토콜(RTMP 포함) 라이브러리. **캡처·합성·장면 관리 엔진은 아니다.** libobs도 내부적으로 FFmpeg를 사용한다.
- GStreamer: 파이프라인 기반 미디어 프레임워크. 캡처(`d3d11screencapturesrc`, `wasapi2src` 등), GPU 합성(`d3d11compositor`), 하드웨어 인코딩 요소가 있다(❓ 요소별 Windows 지원 수준은 버전별 확인 필요). 장면 편집 UI, 게임 캡처 후킹, 브라우저 소스는 제공하지 않는다.
- Windows Media Foundation / Direct3D 11 / Windows.Graphics.Capture: OS 기본 API. 가장 낮은 수준의 구성요소이며 직접 조합하면 사실상 엔진을 새로 만드는 것이다.

## 7. 공식 문서 목록

| 자료 | URL | 확인 |
|---|---|---|
| OBS 위키 | https://github.com/obsproject/obs-studio/wiki | Windows 빌드 페이지 열람 (2026-12-04) |
| OBS 개발 문서 | https://docs.obsproject.com/ | 접속 확인(리다이렉트). 세부 API 문서는 Phase 2에서 정독 |
| FFmpeg 법률 | https://ffmpeg.org/legal.html | 열람 (2026-12-04) |
| Qt LGPL 의무 | https://www.qt.io/licensing/open-source-lgpl-obligations | 열람 (2026-12-04) |
| NVIDIA 인코더 지원표 | https://developer.nvidia.com/video-encode-and-decode-gpu-support-matrix-new | 열람 (2026-12-04) |
| OBS 포럼 리소스/IP 정책 | https://obsproject.com/forum/threads/forum-resource-and-ip-policy.178569/ | 검색 결과 요약만 확인, 원문 정독 필요 |
| Microsoft Media Foundation | https://learn.microsoft.com/windows/win32/medfound/ | 미열람 |
| Direct3D 11 | https://learn.microsoft.com/windows/win32/direct3d11/ | 미열람 |
| GStreamer | https://gstreamer.freedesktop.org/ | 태그만 확인 |
