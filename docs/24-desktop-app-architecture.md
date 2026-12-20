# 24. 데스크톱 앱 구조와 개발 방법 (Phase 4)

- 작성일: 2026-12-05. 대상 버전: v0.1.0-dev (임시 이름 "Broadcast Studio", D-38)
- 상태: **구현·실측 완료(로컬)**. 실행 기록과 검증은 [23](23-phase4-execution-log.md), UI 기술 선정 근거는 23 §2

## 1. 전체 구조

```text
┌─────────────────────────── 하나의 프로세스: broadcast-studio-desktop.exe ───────────────────────────┐
│  메인(UI) 스레드: Win32 메시지 루프                                                                     │
│   ├─ 메인 창 (desktop_app.cpp)                                                                          │
│   │   ├─ WebView2 자식 창 ── React UI (apps/desktop/ui)        ← 화면·입력·표시 전부                       │
│   │   └─ 미리보기 자식 창 (preview_host.cpp) ── obs_display    ← GPU가 직접 그림, JS로 영상 안 보냄         │
│   ├─ 프로토콜 (protocol.cpp)  JSON 명령 ↔ 응답 / 이벤트                                                  │
│   └─ EngineController (engine_controller.cpp) ── bs_core                                               │
│        ObsRuntime · SceneCatalog · AudioMixer · EncoderManager · MultistreamController(A/B/C, REC)    │
│  libobs 스레드(그래픽·오디오·인코더·출력) ── EventQueue(복사 후 즉시 반환) ──▶ 메인 창에 PostMessage   │
│  출력별 작업 스레드(SerialWorker): start/stop/release                                                   │
│  (선택) QApplication: --qt 일 때만, Qt DLL 지연 로드                                                    │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
  자식 프로세스: msedgewebview2.exe(UI), obs-browser-page.exe(Browser Source의 CEF)
```

웹 비유: C++ 호스트 = 백엔드 서버, React UI = 프론트엔드 SPA, 프로토콜 = 내부 REST/WebSocket API. 다른 점은 둘이 **같은 프로세스·같은 메인 스레드** 위에 있고, 네트워크 대신 `window.chrome.webview.postMessage`로 통신한다는 것이다.

## 2. 소스 위치

| 경로 | 역할 | 비고 |
|---|---|---|
| `core/` → `bs_core` | 엔진 계층: libobs 수명, 이벤트 큐, 인코더 공유, 출력 세션(송출·녹화), 멀티 송출, 장면, 오디오 | prototypes도 같은 라이브러리를 링크(엔진 한 벌) |
| `apps/desktop/native/` | Win32 + WebView2 호스트, 미리보기, 프로토콜, 명령 실행 | UI 색·배치 없음 |
| `apps/desktop/ui/` | React + TypeScript + Vite | 레이아웃·문구·테마 전부 |
| `apps/desktop/protocol/protocol.json` | 명령·이벤트·오류 코드 계약 | C++(`--selftest`)와 TS(`npm test`)가 모두 검사 |
| `apps/desktop/product.json` | 제품명·버전 단일 정의 | CMake와 Vite가 읽음 |
| `scripts/stage-desktop.ps1`, `scripts/desktop/` | 더블클릭 실행 폴더 생성, 런처 | 개인 경로는 git 제외 설정에서 읽음 |
| `tests/harness/assets/browser-qt-test.html` | Browser Source·Qt 실험 페이지 | 외부 리소스 없음 |

[22](22-product-structure-review.md)의 권장 구조 중 **실제로 필요한 것만** 만들었다: `core/{events,media,encoder,output,multistream,scene,audio}`. 녹화는 별도 모듈 없이 `OutputSession`의 `kind="record"`로 같은 상태 머신·작업 스레드를 쓴다(`core/recording`은 만들지 않음).

## 3. 명령·이벤트 프로토콜 (v1)

```jsonc
// UI → 호스트
{"v":1,"type":"req","id":7,"cmd":"output.start","params":{"id":"A"}}
// 호스트 → UI (요청에 대한 답: "받아들였다"까지만 의미)
{"v":1,"type":"res","id":7,"ok":true,"result":{}}
{"v":1,"type":"res","id":7,"ok":false,"error":{"code":"rejected","message":"output is Stopping"}}
// 호스트 → UI (실제 엔진 상태 변화)
{"v":1,"type":"evt","event":"output.stateChanged","seq":42,"data":{"id":"A","session":3,"state":"Connecting",...}}
```

| 규칙 | 내용 |
|---|---|
| 상태 표시 | 응답 `ok`는 "명령 접수"일 뿐이다. UI는 `output.stateChanged` 등 **이벤트로만** 상태를 바꾼다(요청을 보냈다고 성공을 표시하지 않음) |
| 허용 목록 | `protocol.json`의 명령만 처리. 그 외는 `unknown_command`. 임의 실행·파일 접근 같은 범용 통로 없음 |
| 검증 | 버전(`unsupported_version`), 봉투(`bad_request`), 파라미터 타입·범위(`invalid_params`), 대상 없음(`not_found`), 상태상 불가(`rejected`), 엔진 준비 전(`not_ready`) |
| 세대 | 출력 데이터에 `session`(시작마다 +1). UI는 더 낮은 세대의 늦은 이벤트를 무시(`mergeOutput`) — 엔진의 세대 정책과 같다 |
| 순서 | 이벤트마다 `seq`. UI는 중복·역순 이벤트를 버림 |
| 초기 동기화 | UI가 로드되면 `app.getInfo` + `engine.getState`(전체 스냅숏). 엔진이 늦게 준비되면 `engine.ready` 이벤트 후 다시 `engine.getState` |
| 고빈도 데이터 | `audio.level`은 20 Hz, React 상태가 아닌 별도 저장소(`state/levels.ts`)로 미터만 다시 그림. `output.stats`/`engine.stats`는 1 Hz |
| 출처 확인 | 네이티브는 메시지 출처 URL이 앱 origin일 때만 처리 |

명령 목록: `app.getInfo, app.quit, engine.getState, scene.list, scene.select, source.list, source.setVisible, audio.list, audio.setVolume, audio.setMuted, recording.start, recording.stop, output.list, output.start, output.stop, output.startAll, output.stopAll, preview.setBounds, diag.ping, settings.get, settings.set, workspace.get, workspace.save, config.list, config.create, config.update, config.rename, config.duplicate, config.delete, config.export, config.import, profile.apply, secret.set, secret.clear` (Phase 5.1: 설정·프리셋, [26](26-preset-profile-design.md) §11), `scene.create, scene.remove, scene.rename, scene.duplicate, scene.move, source.types, source.listAll, source.create, source.addExisting, source.remove, source.rename, source.duplicate, source.setLocked, source.move, source.getProperties, source.setProperties, source.pressButton, dialog.openFile, diag.log` (Phase 5.2: 장면·소스, [27](27-scene-source-management.md) §2.1), `editor.set, editor.select, editor.undo, editor.redo, source.getTransform, source.setTransform, source.transformAction, diag.previewInput, diag.resizeWindow, diag.checkBoxes` (Phase 5.3: 미리보기 편집기, [28](28-preview-editor.md) §3), `audio.devices, audio.setAdvanced, filter.list, filter.add, filter.remove, filter.update, recording.check` (Phase 5.4: 오디오 장치·고급 오디오·필터·녹화 폴더, [29](29-audio-recording.md) §3), `dock.list, dock.create, dock.update, dock.remove, dock.duplicate, dock.navigate, dock.setBounds, dock.clearData, dock.diag, workspace.switch, transition.list, transition.set, hotkey.get, hotkey.set` (Phase 5.5: 브라우저 독·작업 공간·장면 전환·단축키, [30](30-browser-dock-extensions.md) §2.1)
이벤트 목록: `engine.ready, engine.error, engine.stats, scene.changed, source.changed, audio.changed, audio.level, recording.stateChanged, output.stateChanged, output.stats, output.error, preview.pointer, app.closeRequested, app.shutdown, config.changed, editor.state, source.transformChanged`(`editor.state, source.transformChanged`는 Phase 5.3), `audio.devicesChanged, filter.changed`(Phase 5.4), `dock.changed, transition.changed, hotkey.triggered`(Phase 5.5)

새 명령을 추가할 때: ① `protocol.json` ② `protocol.cpp`의 목록 ③ `engine_controller.cpp`(또는 `desktop_app.cpp`) 처리 ④ `types.ts`의 목록·타입 → `npm test`와 `--selftest`가 어긋남을 잡는다.

## 4. 네이티브 GPU 미리보기 (방식 A: 자식 HWND)

1. React `PreviewArea`가 미리보기 자리 `div`의 위치·크기(CSS px)를 `ResizeObserver`로 감시해 `preview.setBounds {x,y,width,height,visible,occlusions?}`를 보낸다(같은 값이면 보내지 않음, 프레임당 1회).
2. 호스트는 WebView2의 `RasterizationScale`(모니터 DPI 배율)을 곱해 물리 픽셀로 바꾸고 미리보기 자식 창을 그 위치로 옮긴 뒤 `obs_display_resize`.
3. libobs 그래픽 스레드가 그 창의 스왑 체인(D3D11 flip model)에 직접 그린다(비율 유지 레터박스). 영상은 JS로 가지 않는다.
4. **Airspace**: 자식 HWND는 항상 WebView2 내용 위에 그려진다(CSS `z-index`로는 바꿀 수 없다). 대응은 두 가지다(Phase 4.1, D-45, 상세 [25](25-phase4_1-execution-log.md)).
   - **떠 있는 UI(메뉴·우클릭 메뉴·툴팁·팝오버)**: 컴포넌트가 `useOcclusion(ref, open)`으로 자기 사각형을 등록한다(`app/occlusion.ts`). `PreviewArea`가 미리보기와 겹치는 부분을 `occlusions`로 보내면 호스트가 그 부분을 미리보기 창의 **윈도 영역(`SetWindowRgn`)에서 잘라낸다**. 잘린 곳에서는 아래 HTML이 보이고 클릭도 HTML로 간다. 나머지 미리보기는 계속 그려진다. 새 떠 있는 UI를 만들면 반드시 `useOcclusion`을 쓴다(쓰지 않으면 미리보기 아래로 숨는다 — `?overlayTest=1`의 "unregistered" 예).
   - **창 전체를 덮는 모달 대화상자**: 미리보기를 숨긴다(`visible:false`, D-43 유지).
   - 네이티브 `<select>` 목록·`title` 툴팁·WebView2 기본 우클릭 메뉴는 Chromium이 **별도 최상위 창**으로 띄우므로 영향이 없다(등록 불필요).
   - 둘 다 미리보기 표시만 바꾸며 캔버스·인코더·출력에는 영향이 없다(실측: 메뉴 120회 여닫기 중 송출·녹화 드롭·지연 프레임 0).
5. 마우스: 미리보기 창의 이동·클릭을 캔버스 좌표로 바꾼다. 호스트(`desktop_app`)가 `preview.pointer` 이벤트(이동 제외: `kind, button, inCanvas, x, y`(캔버스), `viewX, viewY`(미리보기 안 CSS px))를 보낸다. 왼쪽 버튼·이동은 브라우저 장면에서 브라우저 소스로 전달하고(`EngineController::forward_pointer`), 오른쪽 버튼은 앱 몫이다(미리보기 우클릭 메뉴: 장면 전환·미리보기 끄기). 미리보기를 누르면 UI가 열린 메뉴를 닫는다(`bs:previewpointerdown`). **Phase 5.3**: 편집 모드에서는 왼쪽 버튼·이동을 장면 편집기(`SceneEditor`)가 받고(선택·드래그, 브라우저로 전달 안 함), 조작 모드에서만 브라우저 소스로 전달한다. 선택 테두리·손잡이는 미리보기 그리기 콜백 안에서 네이티브로 그린다(D-52, [28](28-preview-editor.md)). 미리보기를 누르면 키보드 포커스가 미리보기로 간다(방향키·Ctrl+Z/Y·Esc).
6. 미리보기 끄기(보기 메뉴·우클릭 메뉴): 미리보기 렌더링만 멈춘다(`obs_display_set_enabled(false)`). 방송·녹화는 그대로다.

## 5. 신뢰 경계와 보안

| 항목 | 정적 모드(기본) | 개발 모드 |
|---|---|---|
| UI 출처 | `https://app.desktop.example/` (가상 호스트 → `ui` 폴더, 웹 서버 없음, `.example`은 인터넷에서 해석되지 않는 예약 도메인) | `http://127.0.0.1:5173/` (Vite, localhost만) |
| 다른 주소 이동 | 취소(로그 기록) | 취소 |
| 새 창·팝업 | 차단 | 차단 |
| DevTools·기본 우클릭 메뉴 | 끔 | 켬 |
| CSP | 빌드 HTML에 `default-src 'self'` 등 | 없음(React 새로고침용 인라인 스크립트 필요) |
| 메시지 | 앱 origin에서 온 것만 처리 | 같음 |

Browser Dock(외부 웹페이지, Phase 5.5)은 **UI와 다른 사용자 데이터 폴더의 별도 WebView2 환경**으로 만들고 이 브리지를 연결하지 않는다(웹 메시지·호스트 객체 끔, 처리기 없음, http/https만, 권한·다운로드·외부 프로그램 차단). 상세 [30](30-browser-dock-extensions.md) §3. 정적 모드의 UI WebView는 브라우저 가속 키(F5·Ctrl+R 등)를 끈다(Phase 5.5, 새로고침으로 UI 상태를 잃지 않게).

## 6. 종료 순서

창 닫기(X)·메뉴 종료 → 송출·녹화 중이면 `app.closeRequested`로 UI가 확인 → `app.quit {confirmed:true}` → 모든 출력 정지 요청(메인 스레드는 기다리지 않음) → 1초마다 `app.shutdown` 진행 이벤트(대상별 상태·경과 시간) → 모두 정리되면 미리보기 디스플레이 해제 → 엔진 해제(작업 스레드 join, 인코더·믹서·장면, destroy queue) → `obs_shutdown` → WebView 닫기 → 창 파괴 → (있으면) QApplication 해제. 응답 없는 서버가 있으면 이 과정이 최대 약 30초 걸린다(D-32, 30초 보장 아님).

## 7. 개발 방법

### 7-1. 처음 한 번

1. [13](13-windows-build-guide.md)대로 VS Build Tools·CMake·OBS 33.0.3 빌드 준비
2. WebView2 SDK: NuGet `Microsoft.Web.WebView2` 1.0.4370.26을 받아 압축을 풀고(`.nupkg`는 zip), `CMakeUserPresets.json`의 `BS_WEBVIEW2_SDK`에 경로 지정. (선택) `BS_QT_PREFIX` = OBS 의존성의 `obs-deps-qt6-…-x64`
3. Node.js 20.19+/22.12+/24 (이 PC: 24.0.0)

### 7-2. 네이티브 빌드

```powershell
I:\devtools\cmake-4.4.4\bin\cmake.exe --preset local
I:\devtools\cmake-4.4.4\bin\cmake.exe --build --preset local --parallel 2 --target broadcast-studio-desktop
```

### 7-3. UI 개발 (C++ 재빌드 없이)

```powershell
cd apps\desktop\ui
npm install           # 최초 1회 (node_modules, git 제외)
npm run dev           # Vite: http://127.0.0.1:5173
# 다른 창에서: 실행 폴더의 Launch-DevUI.cmd  → 앱이 Vite 화면을 띄움, 저장하면 즉시 반영(HMR)
npm run typecheck; npm run lint; npm test; npm run build
```

⚠ `npm test`(vitest)는 **드라이브 문자가 대문자인 경로**(`I:\...`)에서 실행한다. 이 PC에서 셸 작업 경로가 소문자 `i:\`이면 vitest가 같은 모듈을 두 번 불러 모든 테스트가 `Cannot read properties of undefined (reading 'config')`로 실패했다(Phase 4 실측, 환경 문제).

### 7-4. 실행 폴더 갱신

```powershell
.\scripts\stage-desktop.ps1 -Dest I:\build\broadcast-studio\desktop-preview   # UI 빌드 + 런타임(하드 링크) + 런처
```

### 7-5. 진단 옵션

| 옵션 | 내용 |
|---|---|
| `--selftest <protocol.json>` | 네이티브 프로토콜 자체 시험(종료 코드 = 실패 수) |
| `--exit-after-ms N` | 엔진 준비 N ms 뒤 자동 종료(반복 시험) |
| `--qt` | 최소 QApplication |
| `--no-browser` | Browser Source 비활성 |
| `--dev-url URL` | 개발 모드. `?pingTest=1000`(왕복 지연 측정, 상태 표시줄에 결과), `?keepPreview=1`(대화상자에서도 미리보기 유지 — airspace 관찰용), `?overlayTest=1`(상단 바에 네이티브 `<select>`·`title` 툴팁·등록/미등록 팝오버 시험 막대, Phase 4.1), `?configTest=1|2`·`?sceneTest=1|2`·`?editorTest=1|2`(실제 호스트 시나리오, `&autoQuit=1`이면 끝나고 종료, 결과는 `diag.log`로 호스트 로그에), `?shot=addSource|menu|props|fileDialog|export`(창 캡처용 화면 열기, Phase 5.2) |
| `--log`, `--assets`, `--recordings`, `--ui-dir`, `--webview-data` | 경로 지정(기본값은 실행 폴더 기준) |
| `--dock-data DIR` | 브라우저 독 WebView2 사용자 데이터 폴더(기본 실행 폴더의 `browser-docks`, UI의 `webview-data`와 분리). `?dockTest=1|2`(Phase 5.5 시나리오, 시험 페이지 `test-pages/dock-probe.html`은 개발 서버 전용) |
| `--settings-dir DIR` | 설정 폴더(기본 `%APPDATA%\<제품명> (dev)\settings`). 시험은 별도 폴더 사용 |
| `--obs-config-dir PATH` | 시험용: OBS 설정 가져오기의 자동 탐색 위치를 이 폴더로 바꿈(시험이 실제 `%APPDATA%\obs-studio`를 열지 않게, Phase 6.2) |
| `--dialog-file PATH` | 시험용: 내보내기·가져오기·찾아보기(`dialog.openFile`) 파일 대화상자 대신 이 경로 사용 |

## 8. UI 코드 구조와 디자인 원칙(Cycle 1)

| 경로 | 내용 |
|---|---|
| `src/protocol/` | 계약 타입, 브리지(요청·응답·이벤트) |
| `src/state/` | 리듀서(엔진 이벤트 → 상태, 세대 정책), 오디오 레벨 저장소 |
| `src/components/ui/` | 재사용 원소: Button, Panel, Badge, Meter, Dialog, Menu·ContextMenu, Tooltip, Splitter (+ `ui.css`). 떠 있는 원소는 `useOcclusion` 사용(§4) |
| `src/app/occlusion.ts` | 떠 있는 UI 사각형 등록소(미리보기에서 잘라낼 영역, §4) |
| `src/app/modal.ts` | 열린 모달 대화상자 수(`Dialog`가 `useModal`로 등록) → 미리보기 숨김(Phase 5.2) |
| `src/components/PropertiesPanel.tsx` | 공통 소스 속성 폼(호스트의 `obs_properties` 기술자로 생성, 모달 아님·occlusion 등록, [27](27-scene-source-management.md) §4) |
| `src/app/layoutPrefs.ts` | 패널 크기(splitter) 저장·검증. 지금은 `localStorage`, 5.1에서 호스트의 작업 공간 설정으로 이동([26](26-preset-profile-design.md)) |
| `src/components/Workspace.tsx` | 패널 배치 + splitter(레이아웃만, 엔진·상태 로직 없음) |
| `src/components/` | 기능 패널: 장면, 소스, 미리보기, 믹서, 송출 대상, 녹화·제어, 상태 표시줄, 메뉴, 대화상자 |
| `src/theme/tokens.css` | **디자인 토큰**(색·글꼴·간격·크기·테두리). 어두운 테마 기본, 밝은 테마 준비. 컴포넌트 CSS는 토큰만 사용 |
| `src/i18n/` | 한국어 우선(`ko.ts`), 영어(`en.ts`), 키가 같은지 타입 검사 |
| `src/app/product.ts` | 제품명·버전(`product.json`) — 다른 곳에 이름을 쓰지 않음 |

외부 UI 라이브러리는 쓰지 않았다(React만). Cycle 2의 전면 재설계 때 `components/`와 토큰·레이아웃만 갈아끼우면 되고 `protocol/`, `state/`와 네이티브·엔진은 그대로 둘 수 있게 했다.
