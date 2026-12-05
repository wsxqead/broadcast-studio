# 23. Phase 4 실행 기록 — 첫 데스크톱 GUI 프로그램 (v0.1.0-dev)

- 기간: 2026-12-05 21:2x ~ (같은 날)
- 표기: ✅ 실측 / ⚠ 제약 / ❌ 실패 / ⚪ 미검증 / (추정)
- 조작 방식 구분: **자동화 입력** = 스크립트가 WebView2 렌더 창·미리보기 창에 마우스 메시지(`PostMessage`)를 보내 버튼을 누름(사람의 실제 마우스 아님). **사람 직접 조작은 이번에 하지 않았다** → §12 사용자 확인 항목
- 모든 송출은 localhost MediaMTX(가짜 키). 로컬 RTMP 결과는 **실제 방송 플랫폼 송출 성공이 아니다**

## 0. 시작 상태와 환경

| 항목 | 값 |
|---|---|
| 저장소 / 브랜치 / HEAD | `I:\projects\broadcast-studio` / `main` / `0810cd3` (시작 시 변경 없음, Phase 3.1까지 소유자가 GitHub 반영) |
| PC (테스트 환경 정보) | Intel i7-12700K, RAM 15.7 GB(시작 시 여유 4.4 GB), NVIDIA GeForce GTX 1060 3GB(드라이버 32.0.15.8228), Windows 11 Home 10.0.26300, 모니터 1대(2560×1440, 100%) |
| 디스크 여유(시작) | C: 73 GB, I: 227.6 GB |
| 추가로 받은 것 | WebView2 SDK `Microsoft.Web.WebView2` **1.0.4370.26**(NuGet 공식, 2026-11-21 게시, 9.8 MB, 카탈로그 SHA-512 일치, 라이선스 Microsoft BSD 계열 `LICENSE.txt`) → `I:\devtools\webview2-sdk\1.0.4370.26` / npm 패키지 201개 122 MB → `apps\desktop\ui\node_modules`(git 제외), npm 캐시 `I:\caches\npm` |
| 기존 환경 | Node.js 24.0.0 / npm 11.3.0(nvm4w, **변경하지 않음**), WebView2 런타임 158.0.4370.45(OS 설치본, Evergreen) |
| npm 직접 의존성(정확한 버전 고정) | react·react-dom 19.3.1, vite 8.4.1, @vitejs/plugin-react 6.3.1, typescript **6.0.3**(7.0은 typescript-eslint가 `<6.1`만 지원해서 제외), vitest 5.1.2, eslint 10.16.0, @eslint/js 10.0.1, typescript-eslint 8.74.0, eslint-plugin-react-hooks 7.1.1, globals 17.15.0, @types/react 19.3.3, @types/react-dom 19.3.0. 모두 MIT(React·Vite·Vitest·ESLint 계열) / Apache-2.0(TypeScript) — 배포물에는 빌드된 React 코드만 들어감(React MIT 고지 필요) |

## 1. 문서 대 실제 코드 차이 (작업 전 확인)

- [22](22-product-structure-review.md)는 `core/engine` 이름을 제안했으나 지시의 `core/media`를 사용.
- [15](15-webview2-ui-poc-plan.md)의 방식 A(자식 HWND 미리보기) 그대로 구현. W-5(장면 편집 핸들)는 범위 밖.
- 실제 코드와 다른 문서 내용은 발견하지 못했다. 파일 위치가 바뀐 문서(17, 20)에는 이동 안내를 추가.

## 2. WebView2 vs Qt 비교와 선정 (D-39)

두 제품 UI를 만들지 않고, 결정에 필요한 실험만 했다: WebView2는 실제 앱 전체, Qt는 **같은 프로세스의 최소 QApplication 공존 실험**(§8). Qt Widgets로 같은 화면을 만든 비교 시제품은 **만들지 않았다**(Qt 쪽 수치는 OBS Studio 구조·공개 지식 기반 추정).

| 항목 | WebView2 + React (실측) | Qt Widgets (추정/근거) |
|---|---|---|
| 네이티브 GPU 미리보기 | ✅ 자식 HWND + `obs_display`, React 영역과 위치 일치(리사이즈·최대화·최소화·복원) | OBS Studio가 같은 방식(네이티브 QWidget) — 검증된 경로 |
| Airspace | ⚠ HTML 대화상자가 미리보기 아래로 가려짐(실측, 스크린샷 15) → 대화상자 동안 미리보기 숨김 | 메뉴·대화상자가 별도 최상위 창이라 문제 없음(Qt 쪽 장점) |
| 창·패널 크기 변경 | ✅ CSS Grid, `ResizeObserver` → 미리보기 재배치 | 레이아웃·도킹 위젯 기본 제공 |
| DPI | ✅ 100%만 실측. 코드: Per-Monitor V2, `RasterizationScale` 반영, `WM_DPICHANGED` 처리 | Qt 6 고DPI 자동 |
| 다중 모니터 | ⚪ 모니터 1대라 미검증 | ⚪ |
| 입력 | ✅ 버튼·슬라이더·메뉴, 미리보기 클릭·이동 → 브라우저 소스 전달 | 기본 |
| 명령·상태 전달 | ✅ JSON 메시지, 왕복 1000회 **p50 0.10 ms / p99 0.60 ms / 최대 22.3 ms** (W-2) | 함수 직접 호출(직렬화 없음) |
| Qt·CEF 공존 | ✅ QApplication + WebView2 + CEF 한 프로세스 공존(§8) | Qt가 주 루프 |
| 프론트엔드 개발 편의 | ✅ Vite HMR(네이티브 재빌드 없이 UI 수정 반영, 실측), React·TS, 테스트·lint | C++/QML 학습 필요, 빌드 주기 김 |
| 유지보수(소유자) | 웹·React 경험을 그대로 사용 | Qt·C++ UI 경험 필요 |
| 메모리 | 실측(Qt+브라우저 장면+3송출): 호스트 private 813 MB, **WebView2 프로세스 6개 작업 집합 약 367 MB**, CEF 6개 약 240 MB | UI 위젯 자체는 수십 MB 수준(추정) — WebView2만큼의 추가 프로세스 없음 |
| 런타임 크기 | 앱 exe 1.6 MB + UI 0.25 MB. WebView2 런타임은 OS 설치본(1,151 MB, 배포 안 함). 로더는 정적 링크 | Qt6 Core/Gui/Widgets 26.5 MB + 플러그인 2.9 MB(이미 Browser Source 때문에 포함) |
| 배포·라이선스 | WebView2 SDK: Microsoft BSD 계열(로더 정적 링크 고지). 런타임은 OS 구성요소. React 등 MIT | Qt LGPLv3(동적 링크·교체 가능성·소스 제공 의무) |

**선정**: WebView2 + React + TypeScript를 Cycle 1 UI로 채택. 이유는 다음과 같다.

1. 실제 엔진 연결·미리보기·종료가 모두 동작했고, 치명적인 제약이 없었다.
2. 소유자가 직접 유지보수할 수 있다.
3. HMR로 UI를 빠르게 반복할 수 있다.
4. Cycle 2의 전면 재설계 때 UI 계층만 교체하기 쉽다.

**감수하는 것**: airspace(대화상자 동안 미리보기 숨김), WebView2 메모리 약 370 MB.
**재검토 조건**: 미리보기 위에 겹쳐 그리는 편집 UI(장면 편집 핸들 W-5)를 HTML로 구현해야 할 때. 대안은 네이티브 오버레이 창이나 WebView2 composition 호스팅이다(미검증).

## 3. 구현 요약

| 영역 | 내용 |
|---|---|
| 엔진 계층 `core/` → `bs_core` | prototypes에서 이동: event_queue, host_log, obs_runtime, encoder_manager, output_session, serial_worker, multistream_controller. 신규: `SceneCatalog`(장면·아이템 목록, 전환, 표시), `AudioMixer`(볼륨·음소거·`obs_volmeter` 레벨, 콜백은 atomic만 기록) |
| core 변경 | EventQueue: 창으로 깨우기(Win32 모달 루프에서 스레드 메시지가 버려지는 문제 대비). OutputSession: `kind="record"`(mp4_output, 서비스·재연결 없음) + `set_record_path`, `Stats`에 name/kind |
| prototypes | 엔진 소스를 지우고 `bs_core` 링크. 남은 것: 테스트 장면·Win32 미리보기 창(`libobs-host-common`), 시나리오, 진단 |
| 네이티브 앱 `apps/desktop/native` | Win32 메인 창, WebView2 호스트(출처 고정·탐색 차단·팝업 차단·DevTools는 개발 모드만), 미리보기 자식 창, 프로토콜(`obs_data` JSON), EngineController(기본 장면 3개, 송출 A/B/C + 녹화, 이벤트 변환), 종료 흐름, 선택적 QApplication(지연 로드), `--selftest`·`--exit-after-ms` |
| UI `apps/desktop/ui` | React 19 + TS 6 + Vite 8, 외부 UI 라이브러리 없음. 디자인 토큰, 한국어/영어, 어두운/밝은 테마, 재사용 원소 6종, 기능 패널 8종 |
| 계약 | `apps/desktop/protocol/protocol.json` 명령 19 / 이벤트 14 / 오류 코드 8 |
| 실행 폴더 | `I:\build\broadcast-studio\desktop-preview`(`scripts/stage-desktop.ps1`) |
| 빌드 | C++ 경고 0(`/W4`), UI typecheck·lint(경고 0)·test 14개·build 통과 |

## 4. GUI 기능 검증 (자동화 입력, 실제 엔진)

| 시나리오(지시 §15 등) | 결과 |
|---|---|
| 실행 → 엔진 준비 | ✅ 창 표시 후 엔진 초기화 547~578 ms, `engine.ready` → UI 동기화 |
| Local A 시작 | ✅ Idle→Starting→Connecting→Streaming(로그·UI 일치) |
| Local B 추가 → 인코더 공유 | ✅ UI `ms_video_1 (공유, 오디오 공유)`, 서버 재수신 A·B 1920×1080 패킷 수 동일(509/509), 최대 간격 17 ms |
| Local C 시작 | ✅ 별도 인코더 `ms_video_3 (단독)`, 서버 재수신 1280×720, 최대 간격 34 ms |
| A 개별 정지 → B·C 유지 | ✅ 정지 299 ms, 정지 동안 B 12초 재수신 끊김 0 |
| 서버 B 장애 → 재연결 | ✅ B만 `재연결 중`(재연결 1), 그동안 C 재수신 끊김 0. 서버 복구 후 13.7초 만에 자동 재연결 성공 |
| 전체 송출 시작·종료 | ✅ (Qt 세션에서 3개 동시 송출, 재수신 A·C 정상) |
| 장면 전환 3종 | ✅ `scene select ... transition started`, UI 선택 표시는 엔진 값 |
| 소스 숨김·표시 | ✅ 미리보기에서 이미지가 사라지고 목록에 취소선(엔진 재조회 값) |
| 볼륨·음소거·레벨 | ✅ 레벨 미터 실시간(L/R·피크). 녹화 검증: 0 dB 구간 최대 −12.0 dB(톤 원본), 슬라이더 중간(−30.5 dB) 구간 −42.4 dB, 음소거 구간 −91.0 dB |
| 녹화 시작·종료 | ✅ 경과 시간·크기·경로 표시, MP4 h264 High 1920×1080 60fps, 디코딩 오류 0 |
| 녹화 + 송출 동시, 녹화 정지가 송출에 영향? | ✅ 녹화가 B의 인코더를 공유(`users=2`, 오디오 users=3). 녹화 정지 동안 B 재수신 끊김 0 |
| 응답 없는 서버(블랙홀)에서 A 정지 | ✅ UI 배지 "종료 중 8.5초…", 그동안 **B 정지·C 시작 성공**, UI 응답 유지. A 정지 22.9초(⚠ D-32) |
| 송출 중 창 닫기 | ✅ 확인 대화상자(진행 중 송출 목록) → "정지하고 종료" → 종료 0.89초, `RESULT ok bnum_allocs=0` |
| 블랙홀 연결 중 종료 | ✅ "안전하게 종료하는 중…" 대상별 경과 시간 → 25.0초 후 종료, `RESULT ok bnum_allocs=0`, 남은 프로세스 0 |
| 중복 명령 | ✅ 요청 중 버튼 비활성, 상태상 불가 명령은 `rejected`(엔진 거절) |
| 오류 표시 | ✅ 실패 시 출력 카드의 마지막 오류 + 상태 표시줄 알림 |

**발견·수정한 UI 문제 2건**

1. 장면을 바꿔도 믹서의 "현재 장면에 없음" 표시가 그대로였다 → 1초 `engine.stats`에 채널 상태를 포함하도록 수정.
2. 정지 안내 문구가 카드 높이를 바꿔 다른 대상의 버튼 위치가 움직였다(자동화 클릭이 두 번 빗나가며 발견, 사람도 겪을 수 있음) → 경과 시간을 배지에 넣고 안내는 고정 문구로 옮김.

## 5. 미리보기·창·DPI

| 항목 | 결과 |
|---|---|
| GPU 미리보기 | ✅ 60 fps, 렌더 시간 0.2~0.4 ms, React 영역과 위치·크기 일치 |
| 창 크기 변경(1100×700) / 최대화(2560×1440) / 최소화·복원 | ✅ 미리보기 재배치·비율 유지, 최소화 중 디스플레이 비활성 |
| 대화상자와 겹침 | ✅ 기본: 대화상자 동안 숨김. ⚠ 실험(`?keepPreview=1`): 미리보기가 대화상자를 가림 = airspace 실측 |
| DPI 125%/150%, 다중 모니터 | ⚪ 미검증(시스템 배율 변경은 사용자 환경 변경이라 하지 않음, 모니터 1대) |
| 미리보기 해제 | ✅ 종료 시 `obs_display destroyed` 후 `obs_shutdown` |

## 6. 개발 모드·정적 모드

- 정적 모드: `https://app.desktop.example/index.html`(가상 호스트), Node.js 불필요, 빌드 HTML에 CSP.
- 개발 모드: `npm run dev`(Vite, 127.0.0.1:5173만 바인딩 확인) + `--dev-url` → 상단에 "dev server" 표시, 파일 저장 시 `[vite] hmr update` 확인(C++ 재빌드 없음).
- 환경 문제: 셸 작업 경로가 소문자 `i:\`일 때 vitest가 모든 테스트에서 `reading 'config'` 오류 → 대문자 `I:\` 경로에서 정상(14/14). [24](24-desktop-app-architecture.md) §7-3에 기록.

## 7. 반복 실행·자원

| 시험 | 결과 |
|---|---|
| 시작→3초→자동 종료 10회(QApplication 없음) | ✅ 10/10 종료 코드 0, `RESULT ok bnum_allocs=0`, 엔진 547~563 ms, 종료 172~235 ms, 최대 private 198~204 MB, 남은 프로세스 0 |
| 같은 시험 5회(`--qt`) | ✅ 5/5, QApplication 해제 로그 확인 |
| 자원(Qt + 브라우저 장면 + 3송출) | 호스트 CPU 전체 코어 대비 1.9%, private 813 MB, 핸들 약 2,750, GPU 17%, NVENC 사용률 19~23%(세션 2), GPU 메모리(시스템 전체) 1.99 GB, WebView2 6프로세스 약 367 MB, CEF 6프로세스 약 240 MB |
| 녹화만(브라우저 장면) | 호스트 private 576 MB, NVENC 세션 1 |
| 디스크 | 실행 폴더 목록 863 MB 중 실제 자체 파일 약 194 MB(CEF 캐시 90 MB, WebView2 프로필 43 MB, 녹화 40 MB, 실행 파일·PDB 등). 나머지는 하드 링크 |
| Windows 자원 누수 감지 | ⚠ 첫 장시간 세션(약 5분, 녹화·3송출) 중 `RADAR_PRE_LEAK_64` 이벤트 1건(Windows의 메모리 증가 휴리스틱). 원인 미분석 — Phase 8 장시간 검증 대상 |

## 8. Browser Source와 Qt 공존 (O-9, Q-1~Q-7)

로컬 테스트 페이지 `tests/harness/assets/browser-qt-test.html`(투명 배경, 애니메이션, 툴팁 영역, JS 대화상자 버튼, 팝업 버튼, WebAudio 440 Hz). 입력은 미리보기 창 → 브라우저 소스 전달 경로(자동화 `PostMessage`).

| ID | 실험 | 결과 |
|---|---|---|
| 렌더링 | 투명 배경·애니메이션·시계 | ✅ 스크린샷 04a·11a |
| Q-1 | QApplication + Win32 루프 공존 | ✅ `QTimer`가 우리 Win32 루프 안에서 발화(601 ms), 미리보기·송출·녹화·종료 회귀 없음 |
| Q-2 | 툴팁 | ❌→✅ **QApplication 없음: 툴팁 영역에 마우스를 올리자 `Qt6Core.dll` access violation(0xc0000005)으로 크래시**(Windows 이벤트 로그). QApplication 있음: Qt 툴팁 창 표시(스크린샷 11c), 크래시 없음 |
| Q-3 | `alert/confirm/prompt`, `window.open` | ✅ 크래시 없음. obs-browser가 대화상자를 표시하지 않음: alert 즉시 반환, confirm=false, prompt=null, window.open=null(팝업 차단) — QApplication 유무 무관 |
| Q-4 | 브라우저 소스 오디오 | ✅ 믹서 레벨 표시, 녹화 파일 최대 −20.0 dB(페이지 gain 0.1과 일치) |
| Q-5 | 정상 종료 | ✅ `obs_shutdown` 후 QApplication 해제, `obs-browser-page.exe` 잔존 0 |
| Q-6 | 반복 | ✅ `--qt` 시작·종료 5회. ⚪ 브라우저 소스 삭제·재생성 50회는 미실시(앱에 소스 삭제 기능 없음, Phase 5) |
| Q-7 | WebView2 + CEF 메모리 | ✅ §7 |

결정: 기본 실행에 최소 QApplication 생성(D-42, 소유자 확인 필요). obs-browser·OBS 원본은 수정하지 않음.

## 9. 회귀 (core 분리 후 Phase 2·3, 실제 실행 · 로컬 서버)

2026-12-05 22:14~22:31, 원문 `I:\test-media\phase4\regression.txt`. prototypes가 `bs_core`(이동된 엔진 + Phase 4 변경)를 링크한 상태.

| 묶음 | 결과 |
|---|---|
| Phase 3 `run-ms-tests.ps1` 12종 | ✅ 전부 `RESULT ok`. 재수신 전부 `gaps>500ms=0`, `decode_errors=0`(공유 A·B 패킷 수 동일, 독립 B 1280×720, outage 중 B 88초, stall 중 B 58초). 블랙홀 정지 27.0초(⚠ D-32), partial A=Streaming/B=Failed/C=Streaming, 세션 한도 8/13 |
| exit-fault | ✅ `RESULT ok`, `bnum_allocs=1` = 알려진 OBS 누수(D-34, 서버가 연결 직후 끊김) |
| cycle-all 공유 20회 / interactive(파이프) | ✅ 20/20 / ✅ 종료 코드 0 |
| Phase 2 init·preview(+캡처)·NVENC 1080p60 녹화·브라우저 소스 녹화 | ✅ `bnum_allocs=0`. 녹화: h264 High 1920×1080 60fps 721프레임, 디코딩 오류 0, 오디오 −11.9 / −24.0 / −91.0 dB |
| Phase 2 송출 시험 5종 / soak(init 3, sources 3, churn50, stream) | ✅ 전부 `RESULT ok`, `bnum_allocs=0`, 남은 프로세스 0 |

관찰: 일부 재수신(blackhole-force의 B 106건, stall의 B 31건, GUI 시험의 첫 A 170건)에 ffmpeg `non monotonically increasing dts` **경고**가 있었다. 디코딩 오류와 500 ms 초과 간격은 0이다. Phase 3.1 실행에서는 같은 시나리오가 0건이어서 재수신 시작 시점에 따른 차이로 추정하지만 원인은 분석하지 않았다. → **Phase 4.1에서 원인 확정**: 검사 명령이 ms 타임스탬프를 1/60초 단위로 반올림하며 생긴 부산물, 수신 패킷은 정상([25](25-phase4_1-execution-log.md) §4.1, D-47).

## 10. 실제 실행 스크린샷

위치: **`I:\build\broadcast-studio\desktop-preview\screenshots`** — 우리 프로그램 창만 `PrintWindow`로 캡처(개인 화면 없음).

| 파일 | 내용 |
|---|---|
| `01-first-launch.png` | 첫 실행 화면: 장면·소스·GPU 미리보기·오디오 믹서·송출 대상·상태 표시줄 |
| `04a-scene-browser-source.png` / `04b-source-hidden.png` | 장면 전환(브라우저 소스) / 소스 숨김 |
| `05-multistream-A-B-C.png` | 3개 송출, 인코더 공유 표시 |
| `06a-stop-A-B-C-continue.png` / `06b-server-B-down-reconnecting.png` / `06c-server-B-recovered.png` | 개별 정지 / 서버 B 장애·재연결 / 복구 |
| `07-recording-with-B-C-live.png` / `07b-recording-stopped-B-continues.png` | 녹화 중(볼륨 −30 dB) / 녹화 정지 후 송출 유지 |
| `08a-resized-1100x700.png` / `08b-maximized.png` / `08c-restored.png` | 창 크기 변경 |
| `09-settings-dialog-preview-hidden.png` | 설정 대화상자(미리보기 숨김) |
| `10a-close-confirm-while-live.png` | 송출 중 종료 확인 |
| `11a-browser-source-dialogs-noqt.png` / `11b-browser-source-qt-tooltip-hover.png` / `11c-qt-tooltip-window.png` | 대화상자·팝업 결과 / Qt 툴팁 |
| `12-qt-browser-scene-3-outputs.png` / `12b-qt-browser-scene-recording.png` | Qt + 브라우저 장면 + 3송출 / 브라우저 장면 녹화 |
| `13a-stop-A-blocked-others-controllable.png` / `13b-shutdown-progress-overlay.png` | 블랙홀 정지 중 다른 대상 조작 / 종료 진행 |
| `14-dev-mode-vite-pingtest.png` | 개발 모드 + 왕복 지연 측정 결과 |
| `15-airspace-experiment-preview-over-dialog.png` | airspace 실험 |

## 11. 알려진 문제·미검증

| 항목 | 상태 |
|---|---|
| OBS 내부 제약(정지 최대 약 30초, 송출 정지마다 스레드 핸들 잔류, 연결 직후 끊김 시 키프레임 1개 미해제) | ⚠ 유지(O-13, D-32~D-34). 확정 원인: send_thread 핸들·키프레임 누수 / 추정: 공유 인코더 시 `end_data_capture_thread`. 해결로 표현하지 않음. Phase 8에서 재평가 |
| QApplication 없이 Browser Source 툴팁 → 크래시 | ⚠ 기본 실행에 QApplication으로 회피(D-42) |
| Airspace | ⚠ 대화상자 동안 미리보기 숨김(D-43) |
| `RADAR_PRE_LEAK_64` 1건 | ⚪ 원인 미분석 → Phase 4.1 조사 [25](25-phase4_1-execution-log.md) §4.2 |
| DPI 변경·다중 모니터 | ⚪ |
| 사람의 실제 마우스·키보드 조작 | ⚪ 전부 자동화 입력 |
| 마이크·데스크톱 오디오·웹캠 | ⚪ 연결하지 않음(개인 음성·화면 보호) |
| 설정 편집·저장, 소스 추가·삭제, 장면 편집기, Browser Dock | ⚪ 범위 밖(Phase 5 이후) |
| 실제 방송 플랫폼 송출 | ⚪ 금지 사항 |

## 12. 사용자 직접 확인 항목

1. `desktop-preview\Launch.cmd` 더블클릭 → 창이 뜨고 미리보기가 움직이는지
2. 마우스로 A/B/C 시작·정지, 전체 시작·종료, 녹화 시작·종료(파일 재생)
3. 볼륨 슬라이더·음소거 → 미터와 녹화 결과
4. 장면 전환, 소스 숨김
5. 창 크기 조절·최대화, 다른 배율(125%/150%) 모니터가 있으면 창을 옮겨 보기
6. 송출 중 X 버튼 → 확인 → 종료
7. 브라우저 소스 장면에서 페이지 위 마우스(툴팁)와 버튼 클릭

## 13. Phase 5 권장 계획 (자동 진입하지 않음)

| 순서 | 항목 | 이유 |
|---|---|---|
| 1 | 소유자 직접 조작 피드백 반영(§12) + D-42(QApplication 기본) 확인 | 자동화 입력만으로 검증했다 |
| 2 | 설정 저장·복원(송출 대상 추가·편집·삭제, 키는 Windows 자격 증명 저장소 등 Secure Storage), 녹화 폴더 선택 | Phase 4 완료 조건 중 "재실행 시 설정 복원"이 남음 |
| 3 | 소스 추가·삭제·속성(이미지·텍스트·색·브라우저 URL·디스플레이/윈도우 캡처) — 브라우저 소스 삭제·재생성 반복 시험(Q-6) 포함 | 범용 송출 프로그램의 기본 |
| 4 | 장면 편집: 미리보기 위 선택·이동·크기 조절. airspace 때문에 네이티브 오버레이 또는 WebView2 composition 방식을 먼저 작은 실험으로 비교 | W-5 |
| 5 | Browser Dock(외부 URL)을 **별도 WebView**로, 제어 브리지 없이 | D-41 신뢰 경계 |
| 6 | 오디오 장치(마이크·데스크톱) — 소유자 동의 후 로컬 녹화만으로 검증 | 개인 음성 보호 |
| 7 | 필터·전환·스튜디오 모드·단축키 | 로드맵 Phase 5 |

계속 유지할 것: OBS 원본 무수정, 로컬 서버만, 매 Phase 종료 시 더블클릭 실행 폴더와 실제 스크린샷 갱신.
