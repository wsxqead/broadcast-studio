# 15. WebView2 + C++ Host UI 검증 계획

- 작성일: 2026-12-05
- 상태: **계획.** 아직 구현·실험하지 않았다. UI 기술 최종 선택은 Qt Widgets PoC와 비교한 뒤 결정한다([11](11-decision-log.md) D-3).
- 표기: ✅ 이 PC/소스로 확인 / 📖 일반 지식(Microsoft WebView2 공식 문서로 Phase 4 착수 전 재확인 필요) / 💡 설계 제안 / ❓ 실험 필요

## 1. 목표 구조

```text
┌──────────────── 최상위 Win32 창 (C++ Host, Per-Monitor V2 DPI) ────────────────┐
│ ┌─────────────── WebView2 (React + TypeScript UI) ───────────────────────────┐ │
│ │ 장면 목록 · 소스 목록 · 믹서 · 송출 대시보드 · 설정                          │ │
│ │   ┌──────── "미리보기 자리" <div id="preview"> (빈 영역) ────────┐         │ │
│ │   │                                                              │         │ │
│ │   └──────────────────────────────────────────────────────────────┘         │ │
│ └────────────────────────────────────────────────────────────────────────────┘ │
│   ▲ 같은 위치에 겹쳐 놓은 자식 HWND ── libobs obs_display가 직접 그림(영상 복사 0) │
└───────────────────────────────────────────────────────────────────────────────┘
JS ⇄ C++ : chrome.webview.postMessage / PostWebMessageAsJson (명령·이벤트 JSON)
C++ ⇄ libobs : 같은 프로세스, Engine Adapter (UI 스레드 ≠ 엔진 스레드)
```

✅ 이 PC에 WebView2 Runtime 158.0.4370.45 설치되어 있음(Phase 0 조사).

## 2. 항목별 방법

### 2-1. Win32 C++ 프로그램에 WebView2 연결 📖
- WebView2 SDK(NuGet `Microsoft.Web.WebView2`: 헤더 `WebView2.h`, `WebView2Loader.dll` 또는 정적 로더)를 CMake 프로젝트에 추가.
- `CreateCoreWebView2EnvironmentWithOptions` → `CreateCoreWebView2Controller(hwnd)` → `controller->put_Bounds(rect)`.
- 사용자 데이터 폴더는 앱 전용 경로(예: `%LOCALAPPDATA%\<제품>\WebView2\ui`)로 지정. **Browser Dock과 다른 폴더/프로필**을 쓴다(§2-8).
- 💡 웹 비유: Electron의 `BrowserWindow`를 C++에서 직접 만드는 것. 단 Chromium을 앱에 넣지 않고 OS에 설치된 Edge 런타임을 빌려 쓴다.

### 2-2. React/TS 빌드 산출물 로딩 📖
- 개발 중: Vite dev server(`http://localhost:5173`)를 로드 → HMR 그대로 사용(개발 모드에서만 허용).
- 배포: `SetVirtualHostNameToFolderMapping("app.local", <exe>\ui, DENY_CORS)` → `https://app.local/index.html`. `file://`를 쓰지 않는다(보안·CORS 문제).
- UI WebView는 **번들된 로컬 리소스만** 로드하고, `NavigationStarting`에서 다른 출처를 거부한다. CSP 적용.

### 2-3. C++ ↔ JavaScript 메시지 📖💡
- JS → C++: `window.chrome.webview.postMessage({id, type, payload})` → C++ `add_WebMessageReceived`.
- C++ → JS: `PostWebMessageAsJson(json)` → JS `chrome.webview.addEventListener('message', ...)`.
- 형식은 [05](05-system-architecture.md) §5의 명령/응답/이벤트 JSON. TypeScript 타입과 C++ 구조체를 한 스키마에서 생성 검토.
- `AddHostObjectToScript`(COM 객체 노출)는 쓰지 않는다 — 공격 면이 넓다.
- **영상 프레임을 JSON/Base64/메시지로 반복 전송하지 않는다**(요구사항, 기본 설계에서 제외). 예외: 저빈도 썸네일(예: 장면 목록 미리보기, ≤ 1fps)은 별도 검토.
- 오디오 미터: 30Hz 이하, 모든 소스를 한 메시지로 묶음. ❓ 메시지 처리 비용 측정.

### 2-4. `obs_display` HWND 연동 ✅(문서)💡
- C++ Host가 미리보기 전용 자식 HWND(`WS_CHILD | WS_CLIPSIBLINGS`)를 만들고 `obs_display_create(&{.window.hwnd})`([14](14-libobs-standalone-analysis.md) §6).
- JS가 `ResizeObserver`로 `#preview`의 `getBoundingClientRect()`를 측정해 `layout.preview {x,y,w,h}` 메시지 전송 → C++이 DPI 배율을 적용해 `SetWindowPos` + `obs_display_resize`.

### 2-5. 미리보기와 WebView2 배치, Airspace 문제 📖💡
- Airspace: 한 화면 영역은 한 창이 그린다. **자식 HWND(미리보기) 위에 웹 콘텐츠(드롭다운, 모달, 토스트, 컨텍스트 메뉴)를 겹쳐 그릴 수 없다.**
- 비교할 후보:

| 방식 | 설명 | 장점 | 위험 |
|---|---|---|---|
| A. 나란히 배치 (기본) | 미리보기 HWND를 WebView 위 빈 영역에 둠. 모달이 열리면 미리보기를 숨기고 마지막 프레임 스냅샷으로 대체 | 가장 단순, 성능 최고 | 모달·메뉴가 미리보기 영역에 걸릴 때 UX 처리 필요 |
| B. 투명 WebView 오버레이 | 미리보기 위에 투명 배경 WebView를 한 층 더 | 오버레이 자유도 | 자식 창 간 투명 합성 지원 여부 ❓, 입력 라우팅 복잡 |
| C. DirectComposition 합성 | WebView2 Visual Hosting(`ICoreWebView2CompositionController`) + 미리보기를 DComp 비주얼로 | 진짜 겹침 가능 | libobs-d3d11이 HWND 스왑체인을 만들므로 DComp 스왑체인 사용 시 **libobs 수정 또는 별도 렌더 경로 필요** ❓ — 원본 수정은 별도 승인 사항 |

- 💡 권장 순서: **A로 PoC → 불편이 확인되면 B/C 조사.** Streamlabs Desktop(Electron + libobs)도 네이티브 창 임베딩 방식으로 알려져 있음(❓ 소스 미확인).

### 2-6. 미리보기 위 편집 핸들, 마우스·드래그 💡
- 편집 핸들(선택 상자, 8개 크기 조절 점, 회전 점, 스냅 가이드)은 **웹이 아니라 `obs_display` draw 콜백에서 `gs_*`로 그린다** → Airspace와 무관, 영상과 픽셀 정렬이 정확.
- 마우스 입력은 미리보기 HWND의 `WM_LBUTTONDOWN/MOUSEMOVE/LBUTTONUP`을 C++이 처리: 화면 좌표 → 캔버스 좌표 변환 → 히트 테스트 → `obs_sceneitem_set_pos/scale/crop` → 변경 이벤트를 웹으로 전송(목록·속성 패널 갱신).
- 키보드(화살표로 미세 이동, Delete)는 미리보기 포커스 시 C++, 그 외는 웹.
- 💡 웹 비유: Canvas 위 드래그 편집기를 네이티브로 구현하는 것. 이 부분은 **C++ 작업량이 가장 많은 UI 영역**이며 Qt를 택해도 직접 구현해야 한다.

### 2-7. DPI 스케일링, 다중 모니터 📖💡
- 매니페스트에 Per-Monitor V2 DPI 인식. `WM_DPICHANGED`에서 창 크기 조정, WebView2는 `RasterizationScale`로 따라감.
- 웹이 보내는 CSS px × (모니터 DPI / 96) = 물리 px로 자식 HWND 배치. ❓ WebView2의 `RasterizationScale`/`BoundsMode` 설정 조합 검증.
- 창을 DPI가 다른 모니터로 옮길 때 미리보기 HWND 위치·크기 재계산, `obs_display_resize`.
- 전체 화면 프로젝터(두 번째 모니터에 출력 화면)는 별도 최상위 네이티브 창 + 별도 `obs_display`.
- ✅ 이 PC 모니터 정보: HDMI 2560x1440 1개가 어댑터 출력으로 보고됨(OBS 로그), WGC 모니터 목록 2항목(자리표시자 포함). 다중 모니터·혼합 DPI 시험에는 추가 모니터 필요.

### 2-8. Browser Dock과 Browser Source 분리 📖💡
| | UI WebView | Browser Dock | Browser Source |
|---|---|---|---|
| 엔진 | WebView2 | WebView2 (별도 Controller) | CEF(obs-browser) 오프스크린 |
| 신뢰 | 신뢰(번들 리소스) | **비신뢰**(외부 사이트) | **비신뢰** |
| 네이티브 브리지 | `postMessage` 허용 | **없음**(WebMessage 비활성) | obs-browser JS API 최소 권한 |
| 프로필/저장소 | `ui` 폴더 | 서비스별 프로필(`ICoreWebView2ControllerOptions` 프로필 이름) — 로그인 유지 | CEF 자체 캐시 |
| 송출 포함 | 아니오 | 아니오 | 예 |

- Dock 보안: 새 창 → 외부 브라우저, 다운로드 차단, 권한 요청 기본 거부, `file://` 차단([07](07-browser-integration.md) §4).
- 💡 UI(WebView2)와 Source(CEF)로 Chromium이 두 종류 실행된다 → 메모리 측정 필요(❓ W-8).

## 3. PoC 단계와 성공 기준 (Phase 4 진입 시, Phase 2의 엔진 호스트 위에서)

> Phase 4 결과(2026-12-05): W-1·W-2·W-3·W-4·W-8 실측(W-2는 1000회: p50 0.10 ms / p99 0.60 ms, W-4는 대화상자 동안 미리보기 숨김), W-6은 100% 배율만, W-5는 범위 밖, W-7은 소스 2개·20 Hz로만 확인. [23](23-phase4-execution-log.md).

| ID | 단계 | 성공 기준 | 측정 |
|---|---|---|---|
| W-1 | Win32 창 + WebView2 + Vite React 페이지 | 개발 모드 HMR 동작, 배포 모드 `https://app.local` 로드 | 시작 시간 |
| W-2 | 명령/이벤트 왕복 | `ping` 1만 회 왕복 지연 측정, UI 스레드 정지 없음 | p50/p99 지연 |
| W-3 | 미리보기 자식 HWND + `obs_display` (방식 A) | 웹 레이아웃 변경·창 크기 변경 시 미리보기 위치 정확(±1px) | 리사이즈 지연 |
| W-4 | 모달 열림 시 미리보기 처리 | 모달이 미리보기를 가리지 않음(숨김/스냅샷) | — |
| W-5 | 미리보기 위 선택·이동·크기 조절(네이티브) | 소스 이동 결과가 웹 속성 패널에 반영 | 드래그 중 CPU |
| W-6 | DPI 100%/150% 전환, 모니터 간 이동 | 위치·선명도 유지 | — |
| W-7 | 오디오 미터 30Hz × 소스 10개 | UI 60fps 유지 | JS 프레임 시간 |
| W-8 | 메모리: UI WebView + Dock 2개 + Browser Source 3개 | 기록(기준 없음, Qt PoC와 비교) | 프로세스별 private MB |

**Qt PoC와의 비교 기준**: 구현 시간, 미리보기 편집 UX 품질, 메모리, 시작 시간, 소유자 유지보수 가능성, 배포 크기.

## 3-1. Phase 2 결과가 UI 결정에 주는 영향 (2026-12-05)

- ✅ libobs·미리보기(`obs_display` + Win32 HWND)·이벤트 처리·녹화·송출은 **Qt 없이** 자체 Host에서 동작한다([16](16-phase2-execution-log.md)). WebView2 + C++ Host 구조의 기술적 전제가 실측으로 확인됐다.
- ⚠ Browser Source(obs-browser)는 OBS 33.0.3에서 **Qt6Core/Gui/Widgets DLL이 있어야 로드**된다(패널 off 빌드는 컴파일 실패). QApplication 없이 렌더링은 동작한다([18](18-runtime-and-browser-qt.md) §4).
- 💡 따라서 WebView2 안도 "UI는 Qt 없음, 런타임에 Qt DLL 3개 동봉(LGPL)"이 현재 기본 형태다. Qt Widgets 안과의 비교표에 **배포 크기·LGPL 고지·툴팁 null 위험 대응**을 항목으로 추가한다.
- ✅ Per-Monitor V2 DPI 매니페스트가 필요함을 확인(§2-7과 일치).
- ✅ `obs_display` draw 콜백은 그래픽 스레드에서 실행된다 → 편집 핸들 그리기(§2-6)도 이 스레드에서, 마우스 상태 공유는 스레드 안전하게 설계해야 한다.

## 4. 미확인·위험

- WebView2 SDK 재배포 조건과 Evergreen/Fixed 런타임 정책 ❓ ([04](04-license-analysis.md) 미확인 항목)
- 방식 B(투명 오버레이)의 Windows 지원 범위 ❓
- 방식 C는 libobs 렌더 경로 변경이 필요할 수 있음 → 원본 수정은 승인 없이 하지 않음
- WebView2 + libobs 조합의 공개 선례 미확인(Phase 0과 동일)
