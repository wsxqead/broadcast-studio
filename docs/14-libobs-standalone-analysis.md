# 14. libobs 독립 응용프로그램 구성 분석

- 작성일: 2026-12-05
- 근거: OBS 33.0.3 소스(`I:\references\obs-studio`, commit `f2aa9ce6`), Phase 1 빌드 산출물(`I:\build\obs-studio-33.0.3`), 소스 내 공식 문서 `docs/sphinx/*.rst`
- 표기: ✅ 소스·산출물로 확인 / 💡 설계 제안·해석 / ❓ Phase 2에서 실험으로 확인 필요
- **이 문서는 분석이다. 독립 libobs 프로그램은 아직 구현하지 않았다.**

> ### Phase 2 실험 결과에 따른 정정 (2026-12-05)
> Phase 2에서 자체 Host(`prototypes/libobs-host`)로 실험한 결과, 아래 분석 중 일부가 틀렸거나 보완이 필요했다. 원문은 기록으로 남기고, 현재 판단은 이 상자와 [16](16-phase2-execution-log.md)~[18](18-runtime-and-browser-qt.md)을 기준으로 한다.
>
> | 원래 분석 | 실험 결과 |
> |---|---|
> | §1-4: `ENABLE_BROWSER_PANELS=OFF`로 obs-browser의 Qt 의존 제거 가능 | ❌ **틀림.** 33.0.3 소스가 `<QApplication>`을 조건 없이 포함해 컴파일 실패. 현재는 Qt DLL 3개를 동봉하면 QApplication 없이 동작 ([18](18-runtime-and-browser-qt.md) §4) |
> | §4: 빌드에 포함된 core 모듈을 전부 배포하거나 옵션으로 끈다 | ⚠ 보완: 전부 로드하면 `frontend-tools`(Qt UI)가 **Host를 크래시**시킨다. `obs_add_safe_module()` 허용 목록이 필수. 비허용 모듈도 DLL 파일은 있어야 함 |
> | §5: 초기화 → 사용 → release → `obs_shutdown` | ⚠ 보완: OBS 33 Canvas API 때문에 장면은 **`obs_source_remove()`** 해야 캔버스 참조가 풀리고, 파괴는 비동기라 **`while (obs_wait_for_destroy_queue())`** 후 종료해야 크래시가 없다 |
> | §6: HWND만 있으면 미리보기 가능 | ✅ 맞음. 단 **Per-Monitor V2 DPI 매니페스트**가 없으면 DXGI 디스플레이 캡처가 0x0 |
> | §9 L-8: OBS 원본 "memory leaks 1~2" | Host에서는 모든 시나리오 `bnum_allocs=0` |
> | (신규) | `obs_output_stop()`은 재연결 중이면 재연결 스레드를 join하며 **최대 23.3초 블로킹**(응답 없는 서버 실측) → 작업 스레드에서 호출 |

## 1. 결론 요약

1. ✅ `obs.dll`(libobs)은 **Qt에 의존하지 않는다.** 의존성은 FFmpeg DLL 5개, zlib, w32-pthreads, Windows 시스템 DLL, VC 런타임뿐이다.
2. ✅ OBS Studio UI(`obs64.exe` + `frontend/`)가 없어도 libobs와 core 플러그인으로 캡처·합성·인코딩·송출이 가능한 구조다. Phase 1에서는 원본 OBS 안의 Lua 스크립트로 libobs API(`obs_transition_start`, `obs_source_set_volume`, `obs_output_*` 통계)를 직접 호출해 동작을 확인했다.
3. ⚠ **OBS 33.0에서 모듈 로딩 API가 바뀌었다.** `obs_load_all_modules()`는 `OBS_DEPRECATED`로 표시된 빈 함수가 되었고(`libobs/obs.h:590`, `libobs/obs-module.c:570`), 1st-party 모듈은 `obs_load_core_modules()`를 써야 한다. 그런데 공식 문서 `frontends.rst`는 아직 옛 API를 설명한다. → **공식 문서보다 고정한 태그의 소스를 기준으로 삼아야 한다.**
4. ⚠ `obs-browser`는 `obs-frontend-api`를 항상 링크하고, 기본 빌드에서는 Qt6 Widgets도 링크한다(`ENABLE_BROWSER_PANELS=ON`). 💡 자체 앱에서는 CMake 옵션 `ENABLE_BROWSER_PANELS=OFF`로 빌드하고(소스 수정 아님), Qt에 의존하지 않는 `obs-frontend-api.dll`을 함께 두는 방식이 유력하다. (❓ Phase 2 검증)
5. ⚠ 스레드 교훈(실측): 엔진 tick 스레드에서 UI 스레드를 동기 대기하면 교착이 생긴다 → 자체 앱의 명령/이벤트 구조([05](05-system-architecture.md) §5~6)에서 **엔진 스레드는 UI를 절대 동기 대기하지 않는다**를 규칙으로 둔다.

## 2. 개발용 파일 위치 (빌드 산출물)

| 항목 | 위치 | 용도 |
|---|---|---|
| libobs 헤더 | `I:\references\obs-studio\libobs\*.h` (`obs.h`, `obs-module.h`, `graphics/`, `util/`, `media-io/`) | 컴파일 시 include |
| 생성 헤더 | `I:\build\obs-studio-33.0.3\config\obsconfig.h` | 빌드 구성값 |
| import 라이브러리 | `I:\build\obs-studio-33.0.3\libobs\RelWithDebInfo\obs.lib` | 링크 시 `obs.dll` 연결 |
| frontend API lib | `...\frontend\api\RelWithDebInfo\obs-frontend-api.lib` | (자체 앱은 사용하지 않음) |
| 런타임 DLL | `...\rundir\RelWithDebInfo\bin\64bit\` | 실행 시 필요 |
| core 플러그인 | `...\rundir\RelWithDebInfo\core\<module>\<module>.dll` + `data\` | 캡처·인코더·출력 등 |
| libobs 데이터 | `...\rundir\RelWithDebInfo\data\libobs\` (`*.effect` 셰이더 등) | 그래픽 초기화에 필수 |

💡 **DLL과 import lib**: 웹에 비유하면 `obs.lib`는 "이 함수들이 `obs.dll`에 있다"는 타입 선언 겸 주소록이고, 실제 코드는 실행 시 `obs.dll`에서 불러온다. 링크 시점에는 `.lib`, 실행 시점에는 `.dll`이 필요하다.

💡 자체 앱 빌드 방식 후보:
- (a) OBS 빌드 트리를 그대로 두고, 자체 CMake 프로젝트가 위 헤더와 `obs.lib`를 참조한다(Phase 2 PoC에 적합).
- (b) OBS의 CMake 패키지(`find_package(libobs)`)를 install 단계로 내보내 쓴다(❓ 33.0.3에서 install export 지원 여부 확인 필요).
- 어느 쪽이든 **ABI 일치**를 위해 OBS와 같은 MSVC toolset(v143 14.44)과 같은 런타임(`/MD`)으로 빌드한다.

## 3. 런타임 최소 구성 (분석)

✅ `obs.dll` 의존성(dumpbin): `avcodec-62`, `avformat-62`, `avutil-60`, `swscale-9`, `swresample-6`, `zlib`, `w32-pthreads`, 시스템 DLL(`dxgi`, `dwmapi`, `AVRT`, `WINMM` 등), `VCRUNTIME140`, `api-ms-win-crt-*`.

💡 자체 앱 최소 배치(가설, ❓ Phase 2에서 실제로 하나씩 빼며 확인):

```text
<app>\bin\64bit\
    myapp.exe
    obs.dll, libobs-d3d11.dll, libobs-winrt.dll (WGC 캡처), w32-pthreads.dll
    avcodec-62.dll avformat-62.dll avutil-60.dll swscale-9.dll swresample-6.dll avfilter/avdevice(플러그인 필요 시)
    zlib.dll, libx264-164.dll(x264 사용 시), srt.dll/librist.dll(obs-outputs/ffmpeg 필요 시)
    obs-ffmpeg-mux.exe (녹화 muxer 보조 프로세스), obs-nvenc-test.exe 등 하드웨어 확인 보조 exe
    obs-frontend-api.dll (obs-browser 로드용, 콜백 미등록)
<app>\core\<module>\...   (빌드에 포함된 core 모듈 전부 — §4 주의)
<app>\data\libobs\...
```

- ✅ `obs-nvenc-test.exe`, `obs-qsv-test.exe`, `obs-amf-test.exe`: 하드웨어 인코더 지원 여부를 **별도 프로세스**로 검사하는 보조 실행 파일(드라이버 크래시가 본 프로그램을 죽이지 않게 하는 OBS 설계).
- ✅ `obs-ffmpeg-mux.exe`: 일부 녹화 경로에서 쓰는 별도 muxer 프로세스.
- Qt DLL(`Qt6*.dll`), `obs64.exe`, `obs-scripting.dll`, `lua51.dll`은 자체 앱에서 불필요(❓ 스크립팅을 안 쓸 경우).

## 4. 모듈(플러그인) 로딩 — 33.0 변경점

✅ core 모듈 로더(`libobs/obs-core-modules-loader-win.c`):

```c
const char *core_module_bin  = "../../core/%module%/%module%";
const char *core_module_data = "../../core/%module%/data";
// obs_core_modules[] : 빌드 시 활성화된 1st-party 모듈 목록(컴파일 시 고정)
// 하나라도 못 찾으면 blog(LOG_ERROR, "Failed to load core module %s") 후 break → 이후 모듈 로드 중단
```

- 경로는 **현재 작업 디렉터리 기준 상대 경로** → 실행 파일 위치를 작업 디렉터리로 설정해야 한다(OBS도 `bin\64bit`에서 실행).
- **목록 중 하나라도 없으면 나머지가 로드되지 않는다.** 💡 자체 앱 배포 시 (1) 빌드에 포함된 core 모듈을 전부 배포하거나 (2) 필요 없는 모듈을 CMake 옵션(`ENABLE_AJA=OFF`, `ENABLE_DECKLINK=OFF`, `ENABLE_VST=OFF`, `ENABLE_SCRIPTING=OFF` 등)으로 꺼서 libobs를 다시 빌드한다. 소스 수정 없이 가능(❓ 옵션 이름은 각 플러그인 CMakeLists에서 확인 필요).
- 서드파티 플러그인은 `obs_load_plugins(info, &err)`로 경로를 지정해 로드(프론트엔드 `PluginModuleLoader_Windows.cpp`가 `%ProgramData%\obs-studio\plugins` 등을 등록). 💡 자체 앱은 **처음에는 서드파티 플러그인을 로드하지 않는다**(보안·안정성·OBS 사용자 환경과의 충돌 방지).
- 33.0 core 모듈 37개 중 Qt·frontend-api 의존(✅ dumpbin): `aja-output-ui`, `decklink-captions`, `decklink-output-ui`, `frontend-tools`, `obs-websocket`, `obs-browser`(패널 포함 빌드), `obs-vst`(Qt만). → 자체 앱에서 제외하거나(옵션 off) obs-browser처럼 옵션으로 Qt를 뺀다.

| 모듈 | 자체 앱 필요 | 비고 |
|---|---|---|
| win-capture, win-wasapi, win-dshow | 필요 | 캡처·오디오·웹캠 |
| obs-nvenc, obs-qsv11, obs-ffmpeg(AMF 포함), obs-x264 | 필요 | 인코더 |
| obs-outputs | 필요 | RTMP/RTMPS, FLV |
| obs-filters, nv-filters, obs-transitions, image-source, obs-text, text-freetype2 | 필요 | 필터·전환·기본 소스 |
| obs-browser | 필요 | `ENABLE_BROWSER_PANELS=OFF` 검토 |
| rtmp-services | 선택 | 서비스 목록 데이터(자체 Platform Adapter로 대체 가능) |
| obs-webrtc | 선택 | WHIP |
| obs-websocket | 제외(초기) | 원격 제어는 자체 설계로. 모든 인터페이스에 바인딩되는 점도 주의 |
| frontend-tools, aja*, decklink*, obs-vst, coreaudio-encoder, vlc-video | 제외 후보 | UI 의존 또는 초기 범위 밖 |

## 5. 초기화·종료 순서 (✅ `docs/sphinx/frontends.rst` + 33.0.3 소스)

```c
obs_startup("ko-KR", module_config_path, NULL);   // 엔진 시작. module_config_path = 플러그인 설정 저장 위치
obs_reset_video(&ovi);   // graphics_module="libobs-d3d11", base/output 해상도, fps, 출력 포맷(NV12), 색공간
obs_reset_audio2(&oai);  // 48000Hz, 스테레오 (오디오는 실행 중 재설정 불가 — 문서 명시)
obs_load_core_modules(); // 33.0 이후. (obs_load_all_modules()는 no-op)
obs_post_load_modules();
// ... 장면/소스/인코더/출력 사용 ...
// 종료: 모든 출력 stop → 모든 참조 release → obs_shutdown()
// 누수 확인: bnum_allocs() > 0 이면 메모리 누수 (OBS 로그의 "Number of memory leaks")
```

- `obs_reset_video()`는 **활성 출력이 없을 때만** 가능(문서 명시) → [05](05-system-architecture.md) §7 규칙과 일치.
- ✅ `obs.h` 선언 확인: `obs_reset_audio`(465행)·`obs_reset_audio2`(466행) 둘 다 존재, `obs_load_all_modules`/`obs_load_all_modules2`는 `OBS_DEPRECATED`(590·598행), `obs_load_core_modules`(627행), `obs_load_plugins`(630행). ❓ 두 오디오 초기화 함수 중 어느 쪽을 쓸지는 Phase 2에서 OBS 프론트엔드 사용처를 보고 결정.

## 6. 미리보기 — `obs_display`와 HWND (✅ 문서)

```c
struct gs_init_data info = { .cx = w, .cy = h, .format = GS_BGRA, .zsformat = GS_ZS_NONE,
                             .window.hwnd = preview_hwnd };
obs_display_t *display = obs_display_create(&info, background_color);
obs_display_add_draw_callback(display, draw_cb, ctx);   // draw_cb 안에서 obs_render_main_texture()
obs_display_resize(display, new_w, new_h);              // 창 크기 변경 시
obs_display_destroy(display);
```

- 미리보기는 **네이티브 창(HWND)에 libobs가 직접 그린다** → 영상 데이터를 UI로 복사하지 않는다.
- draw 콜백은 그래픽 스레드에서 호출된다. 편집 핸들(선택 상자, 크기 조절 점)도 이 콜백에서 `gs_*` 함수로 그린다(OBS `OBSBasicPreview` 방식, 참고만).
- 문서 주의: "같은 최상위 창 안에 display를 여러 개 두지 말 것(macOS 표시 지연)" — Windows에서는 OBS가 멀티뷰에서 여러 개 사용하지만 ❓ 성능 확인 필요.

## 7. 장면·소스·인코더·출력 (✅ Phase 1에서 원본 OBS로 동작 확인한 API)

| 작업 | API | Phase 1 확인 |
|---|---|---|
| 소스 생성 | `obs_source_create(id, name, settings, hotkeys)` | 장면 컬렉션 JSON 로드 경로로 확인(`obs_load_source`) |
| 장면 | `obs_scene_create`, `obs_scene_add`, `obs_sceneitem_set_pos/scale` | JSON 항목(`pos`, `scale`, `align`) 형식 확인 |
| 전환 | `obs_transition_start(tr, OBS_TRANSITION_MODE_AUTO, ms, dest)` | ✅ Lua에서 호출 성공 |
| 볼륨/음소거 | `obs_source_set_volume`, `obs_source_set_muted` | ✅ 녹화 파일 레벨로 검증(−12dB, 무음) |
| 크기 확인 | `obs_source_get_width/height` | ✅ |
| 속성 열거 | `obs_source_properties` → `obs_property_list_item_string` | ✅ 창/모니터 목록 |
| 인코더 | 원본 OBS SimpleOutput이 `obs_nvenc_h264_tex`, `obs_nvenc_hevc_tex`, `obs_x264`, `ffmpeg_aac` 생성 | ✅ |
| 출력 상태 | `obs_output_active`, `_reconnecting`, `_get_total_frames`, `_get_frames_dropped`, `_get_total_bytes`, `_get_congestion`, `_get_last_error` | ✅ Lua로 주기 조회 |
| 출력 시그널 | `start`, `stop`, `starting`, `stopping`, `reconnect`, `reconnect_success` (`obs_output_get_signal_handler`) | 문서 확인, 로그로 재연결 동작 확인 |

✅ 관찰: 재연결 후 `total_frames`/`total_bytes`가 0부터 다시 센다 → 누적 통계는 앱이 직접 합산.

## 8. 자체 프로그램이 OBS UI 없이 실행되기 위한 정리

1. 자체 `myapp.exe`가 작업 디렉터리를 `bin\64bit`로 맞추고 libobs 초기화(§5)
2. 미리보기용 HWND를 만들어 `obs_display` 연결(§6)
3. 장면 컬렉션은 **자체 JSON 스키마**로 저장하고, 로드 시 libobs 객체로 변환([05](05-system-architecture.md) §9). libobs의 `obs_save_sources`/`obs_load_sources` 헬퍼는 문서 저자 스스로 "만들지 말았어야 했다"고 적은 API이므로 의존하지 않는다.
4. 송출·녹화는 OBS SimpleOutput 로직(frontend 코드, GPL)을 복사하지 않고, 문서화된 libobs API로 인코더·서비스·출력을 직접 구성
5. 브라우저 소스는 obs-browser(패널 off 빌드) + `obs-frontend-api.dll`(콜백 없음)
6. Browser Dock은 자체 구현(WebView2 등, [15](15-webview2-ui-poc-plan.md))

## 9. Phase 2에서 실험할 항목

| ID | 실험 | 성공 기준 |
|---|---|---|
| L-1 | 자체 콘솔 C++ 호스트에서 `obs_startup → reset_video → reset_audio → load_core_modules` | 로그에 모듈 로드 완료, 오류 0 |
| L-2 | Win32 창 + `obs_display` 미리보기 | 색상·이미지 소스가 창에 보임 |
| L-3 | 디스플레이 캡처 + 오디오(톤 미디어 소스) + NVENC 녹화 | ffprobe·레벨 검증(Phase 1과 같은 방법) |
| L-4 | `rtmp_output` + `rtmp_custom` 서비스로 MediaMTX 단일 송출 | 서버 재수신 성공 |
| L-5 | 출력 시그널 콜백 → 이벤트 큐 → 메인 스레드 처리 | 교착 없이 상태 표시 |
| L-6 | `ENABLE_BROWSER_PANELS=OFF` 빌드 + Qt DLL 없이 obs-browser 로드 | 브라우저 소스 렌더링, Qt DLL 미적재 확인 |
| L-7 | 불필요 core 모듈 off 빌드 | 모듈 목록 축소, 로드 중단 없음 |
| L-8 | 종료 시 `bnum_allocs()` | 0 (OBS 원본은 1~2 보고됨, 원인 비교) |
| L-9 | 셰이더 캐시 위치 | `C:\ProgramData\obs-studio` 공유 문제 확인, 제품에서는 자체 경로 필요 여부 검토(libobs가 경로를 고정하므로 수정 필요 시 별도 승인) |

## 10. 라이선스 메모

- 위 구성은 libobs·플러그인(GPL-2.0-or-later)과 GPL로 빌드된 FFmpeg을 포함하므로 배포 시 GPL 의무가 적용된다([04](04-license-analysis.md)). 이번 단계는 **로컬 연구용**이며 배포하지 않는다.
- OBS frontend 코드(SimpleOutput, OBSBasicPreview 등)는 동작 이해용으로만 읽고 복사하지 않는다.
