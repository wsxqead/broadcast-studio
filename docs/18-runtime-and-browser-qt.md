# 18. 최소 런타임 의존성과 Browser Source의 Qt 의존성 검증

- 작성일: 2026-12-05
- 근거: Host 실행 중 `EnumProcessModules`로 기록한 실제 적재 DLL(`loaded_module`), dumpbin, OBS 33.0.3 소스
- 표기: ✅ 실측 / 💡 해석·제안 / ❓ 미확인

## 1. 런타임 구성 비교 (✅)

| 런타임 | 크기 | 녹화 | 송출 | Browser Source | Qt DLL |
|---|---|---|---|---|---|
| full (OBS rundir에서 obs64.exe만 제외) | 858 MB | ✅ | ✅ | ✅ | 있음 |
| no-qt (full − Qt) | 828 MB | (미실행) | (미실행) | ❌ obs-browser 로드 실패 | 없음 |
| **minimal** (실측 기반) | **202 MB** | ✅ | ✅ | 제외 | 없음 |

full 런타임 크기 구성: `bin\64bit` 149 MB, `core` 709 MB(그중 `core\obs-browser` = CEF **457 MB**), `data\libobs` 1 MB 미만.

## 2. 실제로 적재된 파일 (여러 시나리오 합집합, ✅)

| 분류 | 파일 |
|---|---|
| libobs | `obs.dll`, `libobs-d3d11.dll`, `libobs-winrt.dll`(WGC), `w32-pthreads.dll`, `zlib.dll` |
| FFmpeg (OBS 빌드, GPL 구성) | `avcodec-62`, `avformat-62`, `avutil-60`, `avdevice-62`, `avfilter-11`, `swscale-9`, `swresample-6` |
| 코덱·프로토콜 | `libx264-164.dll`, `srt.dll`, `librist.dll`, `libcurl.dll` |
| core 모듈 (허용 15개) | image-source, nv-filters, obs-ffmpeg, obs-filters, obs-nvenc, obs-outputs, obs-qsv11, obs-text, obs-transitions, obs-x264, rtmp-services, text-freetype2, win-capture, win-dshow, win-wasapi |
| 브라우저 사용 시 | `core\obs-browser\obs-browser.dll`, `libcef.dll`, `chrome_elf.dll`, **`obs-frontend-api.dll`, `Qt6Core.dll`, `Qt6Gui.dll`, `Qt6Widgets.dll`** |
| 시스템 | `d3d11`, `dxgi`, `nvEncodeAPI64`(NVIDIA 드라이버), VC++ 런타임(`VCRUNTIME140`, `MSVCP140` 등) 외 약 150개 |

DLL로 적재되지 않지만 **필요한** 파일:
- `obs-nvenc-test.exe`, `obs-qsv-test.exe`, `obs-amf-test.exe`: 하드웨어 인코더 지원 여부를 **하위 프로세스**로 검사(드라이버 크래시 격리)
- `obs-ffmpeg-mux.exe`: `ffmpeg_muxer` 출력이 쓰는 별도 muxer 프로세스(이번 `mp4_output`은 미사용, 향후 대비 유지)
- `core\obs-browser\obs-browser-page.exe` 및 CEF 리소스(`*.pak`, `locales`, `icudtl.dat`, snapshot 파일): CEF 하위 프로세스
- `data\libobs\*.effect`: 셰이더

필요 없던 파일(full 기준): `obs64.exe`, `obs-scripting.dll`, `lua51.dll`, `libobs-opengl.dll`, `datachannel.dll`(obs-webrtc 미사용), `Qt6Network/Svg/Xml.dll`, Qt 플러그인 폴더(`platforms`, `styles`, `imageformats`, `iconengines`).

## 3. core 모듈 정책 (✅ 소스 + 실측)

1. 목록은 빌드 시 obs.dll에 컴파일된다(이번 빌드 27개). 목록에 있는 모듈의 DLL 파일이 **없으면** 그 지점에서 core 모듈 로드가 중단된다(`obs-core-modules-loader-win.c`의 `break`).
2. 허용 목록(`obs_add_safe_module`)은 목록 밖 모듈의 DLL을 로드하지 않는다. 그러나 **파일 존재 확인은 먼저** 하므로 파일은 있어야 한다.
3. minimal 런타임은 비허용 모듈 폴더에 `<모듈>.dll` 파일 하나씩만 두었다(의존 DLL·데이터 없음) → 정상 동작.
4. 💡 제품에서는 (a) 필요 없는 모듈을 빌드 옵션으로 끈 libobs 빌드를 쓰고(`ENABLE_AJA`, `ENABLE_DECKLINK`, `ENABLE_VST`, `ENABLE_WEBSOCKET`, `ENABLE_VLC`, `ENABLE_COREAUDIO_ENCODER` 옵션 존재 확인, 축소 빌드는 미실행), (b) `frontend-tools`처럼 끌 수 없는 모듈은 허용 목록으로 건너뛰는 방식이 현실적이다.

## 4. Browser Source의 Qt 의존성 (L-6)

### 실험 결과

| 실험 | 결과 | 근거 |
|---|---|---|
| (A) Qt DLL 없는 런타임 + OBS 기본 obs-browser | ❌ `LoadLibrary failed ... obs-browser.dll: The specified module could not be found` → `browser_source` 없음 | run 20 |
| (B) Qt DLL 있는 런타임 + 기본 obs-browser, **QApplication 없음** | ✅ 렌더링 동작: 투명 배경·CSS 애니메이션·카운터가 녹화에 포함, 종료 후 CEF 하위 프로세스 0, `bnum_allocs=0` | run 21, 녹화 프레임 확인 |
| (C) `-DENABLE_BROWSER_PANELS=OFF` 별도 빌드 | ❌ **컴파일 실패**: `obs-browser-source.cpp(25)`, `browser-client.cpp(26)` — `'QApplication': No such file or directory` | `I:\build\obs-studio-33.0.3-nopanels`, `I:\build\logs\obs-nopanels-build.log` |

### 원인 (✅ 소스)

- `plugins/obs-browser/obs-browser-source.cpp:25`, `browser-client.cpp:26`: `#include <QApplication>`이 조건 없이 들어 있다.
- `browser-client.cpp:311-312`: 툴팁 처리에서 `QCoreApplication::instance()->thread()`와 `QToolTip::showText`를 **조건 없이** 사용한다.
- `plugins/obs-browser/CMakeLists.txt:49`: `OBS::frontend-api`를 항상 링크. Qt 링크(`Qt::Widgets`)와 include 경로는 `ENABLE_BROWSER_PANELS`일 때만 추가 → 옵션을 끄면 헤더를 찾지 못한다.
- 결론: **OBS 33.0.3에서 `ENABLE_BROWSER_PANELS=OFF`는 Qt 의존을 제거하지 못하고 빌드 자체가 깨진다.** Phase 1의 가설(D-16)은 틀렸다.

### 위험

- (B) 구성에서 웹페이지가 **툴팁**(예: `title` 속성 위에 마우스)을 요청하면 `QCoreApplication::instance()`가 null이라 크래시할 수 있다(❓ 재현 미실시). 오프스크린 소스는 일반적으로 마우스 입력이 없지만, "상호작용" 기능을 만들면 발생할 수 있다.
- `obs-frontend-api.dll`이 필요하다(Qt 의존 없음, 콜백 미등록 시 오류 로그만 남김: `Tried to call obs_frontend_add_event_callback with no callbacks!`).

### 대안과 제품 영향

| 대안 | 내용 | 장점 | 비용·위험 |
|---|---|---|---|
| 1. Qt DLL 3개 동봉 (현재 동작 확인) | Qt6Core/Gui/Widgets를 런타임에만 포함, UI는 WebView2 | 원본 무수정, 즉시 가능 | 배포 +수십 MB(❓ 정확한 크기 미측정), Qt **LGPLv3 고지·교체 가능성 의무**, 툴팁 null 위험 |
| 2. 1 + Host에 최소 `QApplication` 생성 | 툴팁 위험 제거 | 작은 코드 | Host가 Qt 이벤트 루프와 공존해야 함(❓ Win32 루프와 통합 방식 검증 필요) |
| 3. obs-browser 소규모 패치 유지 | 툴팁·include를 조건부로 | Qt 완전 제거 | **원본 수정 = 별도 승인 필요**, OBS 업그레이드마다 패치 유지 |
| 4. 업스트림 기여 | 3을 OBS에 제안 | 장기적으로 이상적 | 채택 여부·시기 불확실 |
| 5. 자체 CEF 오프스크린 소스 플러그인 | obs-browser 미사용 | 완전 통제 | 큰 작업량(CEF 통합·공유 텍스처·오디오), GPL/BSD 검토 |

💡 판단: **Qt 의존이 남아도 WebView2 UI 방향을 폐기할 이유는 아니다.** Qt는 "Browser Source 플러그인의 런타임 의존 DLL"로 한정되고, UI·이벤트 루프·미리보기는 Qt 없이 동작함을 확인했다. Phase 4 UI 결정 시 "Qt DLL 동봉(대안 1·2)"을 기본 경로로 비교표에 포함한다.

## 5. 기타 런타임 주의 (✅)

- **DPI 매니페스트 필수**: Per-Monitor V2 선언이 없으면 DXGI 디스플레이 캡처가 0x0(1회 실패 후 확인).
- **셰이더 캐시 공용 경로**: `libobs-d3d11`이 `%ProgramData%\obs-studio\shader-cache`를 고정 사용. 설치된 OBS와 공유(알려진 제약, O-6).
- **module config 경로**: `obs_startup`의 두 번째 인자. 이번에는 `..\..\config\libobs-host`(런타임 기준). obs-browser의 CEF 캐시 등 플러그인 설정이 여기에 저장된다(❓ 실제 생성 파일 미조사).
- **VC++ 런타임**: `VCRUNTIME140/140_1`, `MSVCP140/140_1/140_2`는 시스템(System32)에서 적재됨. 💡 배포 시 VC++ 재배포 패키지 포함 또는 app-local 배치 필요.

> Phase 4 결과(2026-12-05): Q-1~Q-5·Q-7 실측 완료, Q-6은 시작·종료 반복만. QApplication 없이 툴팁 → 크래시 확인, 기본 실행에 최소 QApplication(D-42). [23](23-phase4-execution-log.md) §8.

## 6. O-9 결정 반영: Qt 통합 설계 결정과 검증 계획 (2026-12-05, Phase 3)

> 소유자 결정(O-9): **Qt DLL을 Browser Source의 내부 런타임 의존성으로 포함하는 방식을 우선 채택**한다. 제품 UI 후보(WebView2 + React + TypeScript)는 유지한다. obs-browser 원본 수정과 자체 CEF 플러그인 개발은 하지 않는다. 이번 단계는 설계와 검증 계획까지만 진행하며, 실제 Qt 통합 실험은 별도 시제품 단계에서 한다.

### 6-1. 설계 결정

| 항목 | 결정 | 근거 |
|---|---|---|
| Qt의 위치 | Browser Source(obs-browser) 전용 **런타임 의존 DLL**. 제품 UI·엔진 코드는 Qt API를 쓰지 않음 | §4 실험: QApplication 없이도 렌더링 동작 |
| 포함 DLL | `Qt6Core.dll`, `Qt6Gui.dll`, `Qt6Widgets.dll` (+ 필요 시 `platforms/qwindows.dll`, ❓ 툴팁 등 위젯 생성 시 필요 여부 확인) | §2 실제 적재 목록 |
| QApplication | **최소 QApplication을 메인(UI) 스레드에 1개 생성하는 안을 1순위로 검증**. 툴팁(`QToolTip`)·`QCoreApplication::instance()` null 위험 제거 목적 | `browser-client.cpp:311-312` |
| 이벤트 루프 공존 | Qt의 Windows 이벤트 디스패처는 Win32 메시지 큐 위에서 동작한다(💡 일반 지식, ❓ 실측 필요). 1안: 기존 Win32 루프(`PeekMessage/DispatchMessage`) 유지 + 주기적 `QCoreApplication::processEvents()`. 2안: `QApplication::exec()`를 메인 루프로 쓰고 Win32/WebView2 창을 그 안에서 운용 | 둘 다 실측 후 선택 |
| 종료 순서 | 출력 정지 → libobs 소스 해제 → `obs_shutdown`(obs-browser 언로드 시 CEF 종료) → **그 다음** QApplication 파괴 | CEF 종료 중 Qt 객체 접근 가능성 대비(❓ 순서 실측 필요) |

### 6-2. 검증 계획 (별도 시제품 단계)

| ID | 실험 | 성공 기준 |
|---|---|---|
| Q-1 | Host에 최소 QApplication 추가 + Win32 루프 공존 | 미리보기·이벤트·송출 회귀 없음, 메인 루프 지연 증가 없음 |
| Q-2 | 툴팁 유발 페이지(`title` 속성 + 상호작용 입력 주입) | QApplication 없음 → 크래시 재현 여부 기록, QApplication 있음 → 크래시 없음 |
| Q-3 | 팝업(`window.open`), JS dialog(`alert/confirm/prompt`) | 프로세스 안정, 대화상자 정책 기록(차단/무시) |
| Q-4 | 브라우저 소스 오디오(WebAudio/`<audio>`) | 녹화·송출에 포함, 레벨 측정 |
| Q-5 | CEF·Qt 정상 종료 | `obs-browser-page.exe` 잔존 0, `bnum_allocs` 기록, 종료 시간 |
| Q-6 | 반복(브라우저 소스 생성·삭제 50회, 앱 시작·종료 10회) | 메모리·핸들·프로세스 추세 |
| Q-7 | WebView2 UI와 공존(같은 프로세스) | 두 Chromium 계열(CEF, WebView2) 메모리 합계 측정 |

### 6-3. 라이선스·배포 의무 기록 (법률 검토 아님)

- Qt 6 (Core/Gui/Widgets): **LGPLv3**. 동적 링크, Qt 소스(수정 포함) 제공 또는 서면 제안, 사용자가 Qt를 교체·재링크해 실행할 수 있어야 함(설치 정보), 라이선스 고지. GPL 전용 Qt 모듈은 사용하지 않는다(❓ 사용 모듈의 라이선스 재확인).
- CEF: BSD 계열 + Chromium 서드파티 고지(credits) 동봉.
- obs-browser·libobs: GPL-2.0-or-later. GPL 결합 판단은 [04](04-license-analysis.md)의 결론과 같다.
- 배포 시 `THIRD_PARTY_NOTICES`에 Qt 버전(6.11.1, obs-deps 2026-10-23), CEF 버전(150.0.7871.287)과 소스 위치를 기록한다(Phase 7).
