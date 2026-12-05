# 16. Phase 2 실행 기록 — 독립 libobs Host 기술 검증

- 기간: 2026-12-05 (14:38 Phase 1 이후 ~ 16:20)
- 대상: OBS 33.0.3 (`f2aa9ce6`), 빌드 `I:\build\obs-studio-33.0.3` (RelWithDebInfo)
- 표기: ✅ 실제 실행·독립 확인 / ⚠ 동작하지만 제약 있음 / ❌ 실패 / ⚪ 미검증
- 모든 결과는 **이 PC의 실제 장치**에서 얻었고, 송출은 **localhost MediaMTX**(외부 플랫폼 아님)다.

## 1. 사전 작업

### 1-1. Git 동기화 (O-8) ✅

| 확인 | 결과 |
|---|---|
| 동기화 전 HEAD | `e197b745` |
| remote | `origin https://github.com/wsxqead/broadcast-studio.git` |
| 원격 main (`ls-remote`, fetch 후 `origin/main`) | `30bae50d87a8fb60c4c5e0f79531790b7902aace` (예상과 일치, 추가 변경 없음) |
| `30bae50`의 부모 | `e197b745` 하나 → 정상적인 직계 후속 커밋 |
| 백업 | `I:\caches\git-sync-backup-2026-12-05\worktree` + `sha256-before.txt` (20개 파일) |
| 실행 | `git fetch origin` → `git reset --mixed 30bae50` (`--hard`, `clean` 미사용) |
| 동기화 후 | HEAD `30bae50`, 작업 파일 20개 SHA-256 동기화 전후 **완전 일치**, 수정 8 + 신규 4로 표시 |

### 1-2. 테스트 도구 보존 (O-7) ✅

- `I:\test-media\harness` → `tests/harness/obs-reference/` (+ 공용 파일은 `tests/harness/`)
- 개인 경로 제거: 모든 경로를 `tests/harness/local.env.ps1`(git 제외)의 환경변수로 주입. MediaMTX 로그는 작업 디렉터리 상대 경로로 변경
- 재현 확인: 저장소 버전으로 full 시나리오 재실행 → h264 High 1920x1080 60fps 715프레임, 디코딩 오류 0, 오디오 −12.0/−24.0/−91.0 dB (Phase 1과 동일)
- 추적 파일 내 개인 경로·계정 정보 검사: 없음(예시 파일의 일반 안내 문구 제외)

## 2. 자체 프로그램

| 항목 | 값 |
|---|---|
| 소스 | `prototypes/libobs-host/` (C++20, 7개 소스 쌍 + 매니페스트) |
| 빌드 | CMake 프리셋 `windows-x64-base`(VS 18 2026, v143 14.44, SDK 26100) + 로컬 `CMakeUserPresets.json` |
| 산출물 | `I:\build\broadcast-studio\prototypes\libobs-host\RelWithDebInfo\libobs-host.exe` (452 KB) |
| 경고 | 최종 빌드 경고 0 (초기 `fopen` C4996 2건 → `fopen_s`로 수정). OBS 헤더는 `SYSTEM` include(`/external:W0`)로 분리 |
| CRT | 모든 구성 `/MD` (OBS와 동일) |
| OBS 의존 | `obs.lib`(import), OBS 헤더(`obs.h`, `obs.hpp`), 생성 헤더 `obsconfig.h`. **`obs64.exe`·OBS 프론트엔드 코드·Qt 미사용** |

## 3. 실험 결과 (L-1 ~ L-9)

### L-1 초기화·모듈 로딩 ✅ (실패 1회 후 해결)

| 실행 | 결과 | 원인 / 조치 |
|---|---|---|
| 01 | ❌ `0xC0000409` 크래시 | 모든 core 모듈 로드 → `frontend-tools`(Qt UI 플러그인)가 `obs_frontend_get_main_window()` null 상태에서 Qt 위젯 생성 시도 → 치명 오류 |
| 02 | ✅ | **`obs_add_safe_module()` 허용 목록**으로 필요한 15개 모듈만 로드 |

- 근거: OBS 33.0.3은 core 모듈 목록이 obs.dll에 컴파일되어 있고(`libobs/obs-core-modules.c`, 27개), `frontend-tools`는 끄는 빌드 옵션이 없다(`plugins/frontend-tools/CMakeLists.txt`는 Qt 필수, 조건 없음). `obs_add_disabled_module()`은 core 모듈에 적용되지 않는다(`obs-module.c` `info->type != OBS_MODULE_TYPE_CORE`). `obs_add_safe_module()`은 core 포함 모든 모듈에 적용되며, 목록 밖 모듈은 **DLL을 로드하지 않고** PE 헤더만 읽고 건너뛴다(`util/platform-windows.c` `get_plugin_info`).
- 결과(run 02): `obs_load_core_modules`=true, 모듈 15, 소스 타입 59, 인코더 20(`obs_nvenc_h264_tex`, `obs_nvenc_hevc_tex`, `obs_x264`, `ffmpeg_aac` 등), 출력 11(`mp4_output`, `rtmp_output` 등), 서비스 2. 필수 타입 14종 모두 존재. 종료 `bnum_allocs=0`.
- 사용 API: `base_set_log_handler` → `obs_startup` → `obs_reset_video`(libobs-d3d11, NV12, 709) → `obs_reset_audio2`(48 kHz stereo) → `obs_add_safe_module`×N → `obs_load_core_modules` → `obs_post_load_modules`. deprecated `obs_load_all_modules()` 미사용.

### L-2 Win32 미리보기 ✅

| 확인 | 결과 |
|---|---|
| 창 생성 + `obs_display_create(HWND)` | ✅ |
| 렌더링 | 1.5초에 44프레임 draw 콜백, 화면 캡처(BMP)에서 장면(컬러바·배경·텍스트) 확인 |
| 크기 변경 960x540 → 1280x720 | ✅ `obs_display_resize`, 비율 유지(letterbox) |
| 최소화 | `obs_display_set_enabled(false)` → 1.5초 동안 +10프레임(최소화 전환 중) 후 정지 |
| 복원 | 재개 +46프레임 / 1.5초 |
| 종료 | draw 콜백 제거 → `obs_display_destroy` → 창 파괴, 10회 반복 정상 |

- 실패와 수정: 디스플레이 캡처가 0x0 → **실행 파일 매니페스트에 Per-Monitor V2 DPI 인식 추가**로 해결(2560x1440). Host는 DXGI 방식으로 캡처(OBS 원본은 WGC 자동 선택).

### 영상 소스·장면 ✅

| 항목 | 결과 |
|---|---|
| 색상 / 이미지(1280x720) / 텍스트(GDI+) / 미디어(톤) | ✅ 생성·렌더링 |
| 디스플레이 캡처 | ✅ 2560x1440 (매니페스트 후) |
| 윈도우 캡처 | ✅ 624x321 (테스트 창 `BS-WINDOW-TEST`) |
| 위치·크기 변경 | ✅ `obs_sceneitem_set_pos/scale` |
| 표시·숨김 | ✅ visible false→true |
| 순서 | ✅ 1 → 3(top) → 1 복원 |
| 장면 전환 | ✅ `fade_transition` + `obs_transition_start` 왕복 |
| 소스 제거·재생성 | ✅ `obs_sceneitem_remove` + `obs_source_remove` + 해제 후 재생성 |
| 장면 생성·삭제 50회 | ✅ 남은 소스 0, private 171~182 MB 범위 유지 |

- 실패와 수정 (중요): 종료 시 `0xC0000005` + "Double destroy ... N source(s) were remaining". **OBS 33.0 Canvas API**: `obs_scene_create()`는 장면을 메인 캔버스에 등록하고 캔버스가 참조를 가진다(`obs-scene.c:1796`). `obs_source_remove()`를 호출해야 캔버스에서 빠진다(`obs-source.c:975`). 참조만 해제하면 장면이 남아 자식 소스를 붙잡고 → `obs_shutdown`이 강제 파괴 → 이후 지연 해제 시 이중 파괴로 크래시. 장면에 `obs_source_remove()` 추가로 해결. 또한 OBS 프론트엔드처럼 `while (obs_wait_for_destroy_queue())`로 파괴 큐가 빌 때까지 기다린 뒤 종료.

### 오디오 ✅ / ⚪

| 항목 | 결과 |
|---|---|
| 오디오 초기화 | ✅ 48 kHz stereo |
| 톤 소스(ffmpeg_source, 장면에 포함 → 채널 0 믹스) | ✅ |
| 볼륨 0.25 / 음소거 | ✅ 녹화 구간별 max −12.0 → −24.0 → −91.0 dB |
| 시스템 오디오·마이크 장치 소스 | ⚪ 이번 Host에서는 생성하지 않음(개인 음성 보호, 마이크 장치 없음). Phase 1 원본 OBS에서 장치 초기화만 확인됨 |
| 브라우저 소스 오디오 | ⚪ 오디오가 있는 테스트 페이지를 만들지 않음 |

### L-3 NVENC·인코더·녹화 ✅

ffprobe 독립 검증(전체 디코딩 오류 0, 오디오 AAC 48 kHz stereo). 녹화 12초, 6 Mbps CBR, keyint 2초, `mp4_output`(Hybrid MP4).

| 실행 | 인코더 | 결과 |
|---|---|---|
| 10 | NVENC H.264 1280x720 30fps | h264 High, 30/1, 361프레임 |
| 10 | NVENC H.264 1920x1080 30fps | h264 High, 30/1, 361프레임 |
| 10 | NVENC H.264 1920x1080 60fps | h264 High, 60/1, 721프레임 |
| 11 | NVENC HEVC 1080p60 | hevc Main, 720프레임 |
| 11 | x264 1080p60 | h264 High, 717프레임 |
| 30 | 최소 런타임 NVENC 1080p30 | h264 High, 359프레임, 오디오 −12/−91 dB |

- 자원(1080p60, Host 프로세스, 20 논리 코어 기준, 테스트 패턴): NVENC CPU 평균 0.4% · NVENC 세션 1 · 인코더 사용률 최대 18%, HEVC 0.6% · 22%, x264 2.1% · private 최대 1.2 GB. ⚠ 정지에 가까운 테스트 패턴 기준이며 실제 게임 화면 부하가 아니다.

### L-4 단일 RTMP 송출 ✅

| 시험 | 결과 |
|---|---|
| 송출 30초 | ✅ Starting→Active→Stopping→Idle, 드롭 0, 혼잡 0. 송출 중 서버에서 재수신(ffmpeg) → h264 1920x1080 + aac 48 kHz, 137프레임 디코딩 오류 0 |
| 서버 종료→재시작 | ✅ Active→Reconnecting(재시도마다 `reconnect` 시그널)→`reconnect_success`→Active. 재연결 전·후 재수신 모두 디코딩 정상 |
| 재연결 중 정지(서버 거부 상태) | ✅ `obs_output_stop` 0.1~0.2 ms 반환, Idle |
| **재연결 중 정지(블랙홀 서버)** | ⚠ **`obs_output_stop`이 23.3초 블로킹** (재연결 스레드가 RTMP 핸드셰이크에서 멈춰 있고 `obs_output_actual_stop`이 `pthread_join`으로 기다림). 작업 스레드에서 호출했기 때문에 메인 스레드는 그동안 `stopping` 이벤트를 처리했다. 크래시 없음 |
| 서버 없음 | ✅ `obs_output_start`=true 반환 후 비동기 `stop code=-2`(CONNECT_FAILED) → Failed. 10회 반복 정상 정리 |
| 최소 런타임 송출·재연결 중 정지 | ✅ |

- 통계 관찰: 재연결 후 `obs_output_get_total_frames/bytes`가 0부터 다시 시작 → 앱이 누적 관리(첫 구현에서 재시도마다 누적해 이중 계산하는 버그 → 상태 전이 시점 스냅샷 방식으로 수정).

### 이벤트·스레드 ✅

로그에 시그널 발생 스레드와 처리 스레드를 기록(run `stream`, `stop-recon`):
- `starting`: `obs_output_start` 호출 중 **메인 스레드**에서 동기 발생
- `activate`/`start`: libobs 연결 스레드, `reconnect`: 출력 데이터 스레드, `stopping`/`stop`: 정지 작업 스레드·출력 스레드
- **모든 이벤트는 메인 스레드 한 곳에서만 처리**(EventQueue + `PostThreadMessage`)
- 정지 명령은 작업 스레드에서 실행 → 블랙홀 23초 블로킹 중에도 메인 스레드 응답 유지

### L-5 ~ L-9

| ID | 결과 |
|---|---|
| L-5 시그널 → 큐 → 메인 스레드 | ✅ (위) |
| L-6 Qt 없는 Browser Source | ⚠ **빌드 옵션만으로 불가**. 상세 [18](18-runtime-and-browser-qt.md) |
| L-7 core 모듈 축소 | ⚠ 빌드 옵션으로 aja/decklink/vst/websocket/vlc/coreaudio-encoder는 제거 가능(옵션 존재 확인, 실제 축소 빌드는 미실행). `frontend-tools`는 옵션 없음 → 허용 목록으로 건너뛰되 **파일은 존재해야 함**(없으면 이후 모듈 로드 중단). 최소 런타임에서 비허용 모듈은 DLL 파일만 두고 정상 동작 확인 |
| L-8 종료 시 누수 | ✅ 모든 정상 시나리오 `bnum_allocs=0` (아래 §4) |
| L-9 셰이더 캐시 | ⚠ Host도 `C:\ProgramData\obs-studio\shader-cache` 사용(`libobs-d3d11` 고정 경로). 이번 단계에서 새 파일 추가 없음(Phase 1과 같은 셰이더). 알려진 환경 제약으로 유지(O-6) |

## 4. 반복·종료 검증 (`tests/harness/libobs-host/run-soak.ps1`)

| 시나리오 | 횟수 | 결과 | 정리 시간 |
|---|---|---|---|
| 초기화 직후 종료 | 10 프로세스 | 10/10 ok, bnum 0, 남은 프로세스 0 | 840~887 ms (모듈 언로드 포함) |
| 초기화 일부 실패(잘못된 그래픽 모듈) | 10 | 10/10 의도된 fail(exit 1, `obs_reset_video` -5), bnum 0 | 5~6 ms |
| 소스 생성 후 종료 | 10 | 10/10 ok, bnum 0 | 307~414 ms |
| 장면 생성·삭제 | 1 프로세스 × 50 | ok, bnum 0, private 171~182 MB | 115 ms |
| 미리보기 생성·종료 | 10 | 10/10 ok, bnum 0 | 108~143 ms |
| 녹화 시작·정지 | 1 × 10 | 10/10 파일 360프레임·디코딩 오류 0, bnum 0 | 171 ms |
| RTMP 시작·정지 | 1 × 10 | 10/10 ok, bnum 0 | 204 ms |
| 송출 실패 후 종료 | 1 × 10 | 10/10 Failed(code -2) 정리, bnum 0 | 160 ms |
| 재연결 중 정지 후 종료 | 3 | 3/3 ok, bnum 0 | 145~203 ms |

메모리 관찰: 녹화 10회 private 605→529→530 MB, RTMP 10회 515→607→522 MB(증가 추세 없음). 핸들 수는 녹화 1216→1232, RTMP 1249→1284로 소폭 증가 — 단기 10회로는 누수 여부를 판단할 수 없음(⚪ 장시간 시험 필요).
`bnum_allocs=0`은 **libobs 할당기(bmem) 기준**이다. FFmpeg·CEF·드라이버 내부 할당, GPU 메모리는 이 수치에 포함되지 않는다.
OBS 원본의 "memory leaks: 1~2"는 Host에서 재현되지 않았다. 원인은 OBS 프론트엔드 쪽일 가능성이 있으나 분석하지 않았다.

## 5. 최소 런타임 / Browser Qt

상세: [18-runtime-and-browser-qt.md](18-runtime-and-browser-qt.md). 요약: Qt·브라우저 없는 최소 런타임 **202 MB**로 녹화·송출 동작 확인. Browser Source는 Qt DLL(Core/Gui/Widgets)이 있어야 로드되며, QApplication 없이도 렌더링은 동작(투명·애니메이션 확인).

## 6. 시스템 영향

| 항목 | 결과 |
|---|---|
| 방화벽 규칙 | 추가 없음 (MediaMTX·블랙홀 리스너 모두 127.0.0.1) |
| 남은 테스트 프로세스 | 없음 (CEF `obs-browser-page.exe` 포함, 매 실행 확인) |
| 기존 OBS 31.0.1 / `%APPDATA%\obs-studio` | 변경 없음 (오늘 수정 파일 0) |
| `C:\ProgramData\obs-studio\shader-cache` | 신규 파일 0 (Phase 1의 40개 그대로) |
| OBS 원본 소스 | 수정 없음 (`git status` 깨끗함). 단 별도 구성(`-DENABLE_BROWSER_PANELS=OFF`)이 OBS 고정 경로 `<소스>\build_x86`을 재구성함(ignore 대상) |
| 디스크 | C: 74.02 → 73.64 GB (이 작업의 C: 쓰기 확인 안 됨, 원인 미확정), I: 230.81 → 228.66 GB |
| I: 사용 | `I:\build\broadcast-studio` 1.86 GB(런타임 3종 포함), `I:\build\obs-studio-33.0.3-nopanels` 0.06 GB(빌드 실패로 부분 산출물), `I:\test-media\host-*` 0.21 GB |
| RAM | 시작 시 여유 5.1 GB, 빌드 병렬도 Phase 1과 동일(2×`/MP2`) |

## 7. 실패 및 미검증 요약

- ❌ `ENABLE_BROWSER_PANELS=OFF` 빌드 컴파일 실패 (OBS 33.0.3 소스가 Qt 헤더를 조건 없이 포함) — 원본 수정 없이는 해결 불가
- ⚪ GUI 수동 확인: 미리보기 창 실제 화면은 화면 캡처로만 확인. 사람이 직접 보는 확인은 [17](17-libobs-host-guide.md) §9 절차 제공
- ⚪ 마이크·시스템 오디오 장치 소스(Host), 브라우저 소스 오디오, 웹캠·캡처보드, QSV·AMF·AV1
- ⚪ 장시간 실행(수 시간) 메모리·핸들 추세
- ⚪ core 모듈 축소 빌드(옵션 확인만)
- ⚪ 실제 네트워크(비 localhost)에서의 재연결 지연
