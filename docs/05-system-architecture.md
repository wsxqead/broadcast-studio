# 05. 시스템 아키텍처 초안

- 작성일: 2026-12-04
- 상태: **설계 제안(초안).** 미디어 엔진은 libobs, UI는 미정을 가정한다([03](03-technology-comparison.md)). 실측 전이므로 수치는 모두 추정.

> 원래 계획의 `06-system-architecture`, `07-media-engine`, `08-video-pipeline`, `09-audio-pipeline`, `11-platform-integration`, `14-local-storage-security`를 통합했다. 엔진이 확정되지 않은 상태에서 각각을 분리하면 내용 없이 중복만 생기기 때문이다. Phase 2 이후 내용이 커지면 분리한다.

## 1. 설계 원칙

1. **엔진은 계정·서버와 무관하게 동작한다.** Platform Adapter가 없어도 "서버 URL + 키"만으로 송출 가능.
2. **UI는 엔진을 직접 만지지 않는다.** 모든 조작은 Application Controller의 명령으로, 모든 상태 변화는 이벤트로 전달한다. → UI 기술 교체 가능, 테스트 가능.
3. **libobs 의존은 Engine Adapter 계층에 가둔다.** 나머지 코드는 libobs 헤더를 include하지 않는다.
4. **출력 하나의 실패가 다른 출력·엔진 전체로 번지지 않는다.**
5. 모듈은 실제로 다른 책임과 생명주기를 가질 때만 분리한다. 아래 22개 영역은 "책임의 이름"이지 22개의 프로젝트/DLL이 아니다.

## 2. 모듈 구성과 책임

```text
┌──────────────────────────── Application UI ─────────────────────────────┐
│  (WebView2+React 또는 Qt)  장면/소스 편집, 믹서, 송출 대시보드, 설정, Dock 배치 │
└──────────────▲ 이벤트(상태)                     │ 명령(Command)──────────────┘
               │                                ▼
┌──────────────────────── Application Controller ─────────────────────────┐
│ 명령 검증·실행, 상태 스토어(단일 진실 원천), 이벤트 발행, 설정 저장 트리거      │
│  ├ Scene/Source Manager     장면 컬렉션 모델 ↔ 엔진 객체 동기화            │
│  ├ Audio Mixer (제어)        볼륨/음소거/모니터링/필터 설정                 │
│  ├ Output Manager           Encoder Manager / Multistream / Recording   │
│  ├ Platform Adapter (선택)   플랫폼별 서버 목록, 권장 설정, (장래) OAuth     │
│  └ Browser Dock Manager     Dock 창 생명주기, 세션 분리                   │
└──────────────▲────────────────────────────────┬─────────────────────────┘
               │ libobs 시그널 → 내부 이벤트      │ libobs C API 호출
┌──────────────┴──────── Engine Adapter (libobs 래퍼) ───────▼─────────────┐
│ 객체 생명주기(참조 카운트), 스레드 경계 처리, 오류 변환                       │
└──────────────────────────────┬──────────────────────────────────────────┘
                               ▼
┌──────────────────── Media Engine = libobs + 플러그인 DLL ─────────────────┐
│ Video Capture(win-capture, win-dshow) · Audio Capture(win-wasapi)         │
│ Scene graph · Filters · Transitions · Browser Source(obs-browser/CEF)     │
│ Encoders(NVENC/QSV/AMF/x264, AAC) · Outputs(RTMP/RTMPS, 파일)             │
└───────────────────────────────────────────────────────────────────────────┘
공통: Local Storage · Secure Storage · Diagnostics(로그/통계) · Crash Recovery · Localization
배포: Installer · Updater (앱 외부 프로세스)
```

| 영역 | 책임 | libobs 채택 시 구현 주체 |
|---|---|---|
| Application UI | 화면 표시, 사용자 입력 → 명령 변환 | 자체 |
| Application Controller | 명령 처리, 상태 관리, 이벤트, 저장 | 자체 (핵심) |
| Media Engine | 렌더링, 오디오, 인코딩, 출력 | libobs |
| Video / Audio Capture | 장치 열거·캡처 | libobs 플러그인 (설정 UI는 자체) |
| Scene / Source Manager | 장면 컬렉션 데이터 모델, 엔진 동기화 | 자체 (엔진 객체는 libobs) |
| Audio Mixer | 볼륨/미터/모니터링 제어 | 제어는 자체, 처리는 libobs |
| Encoder Manager | 인코더 생성·공유·해제, 세션 한도 관리 | 자체 |
| Output / Multistream / Recording Manager | 출력 생명주기, 재연결 감시, 통계 | 자체 ([06](06-multistream-design.md)) |
| Platform Adapter | 플랫폼별 차이(서버 URL, 권장 비트레이트, RTMPS 여부) | 자체, 플랫폼마다 데이터 위주 |
| Browser Source | 웹 오버레이 렌더링 | obs-browser |
| Browser Dock | 송출 미포함 웹 패널 | 자체 ([07](07-browser-integration.md)) |
| Local Storage | 설정·장면 컬렉션 저장 | 자체 |
| Secure Storage | 스트림 키·토큰 보호 | 자체 (Windows DPAPI/Credential Manager) |
| Diagnostics | 로그, 통계, 시스템 정보 | 자체 + libobs 로그 |
| Crash Recovery | 비정상 종료 감지, 설정 복구 | 자체 |
| Installer / Updater | 설치, 업데이트 | 기존 도구 활용 (Phase 7) |
| Localization | ko/en 문자열 | 자체 (UI 기술에 따름) |

### 의존 방향 (허용된 것만)

```text
UI → Controller(명령/이벤트 인터페이스)
Controller → Engine Adapter, Platform Adapter, Storage, Secure Storage, Diagnostics
Engine Adapter → libobs
Platform Adapter → (네트워크: 장래 OAuth/API) — Engine을 직접 호출하지 않음
```

금지: UI → libobs 직접 호출, Engine Adapter → Platform Adapter, 공통 모듈에 플랫폼 이름 분기(`if platform == FLEXTV`).

## 3. 영상 데이터 흐름

```text
[캡처 소스]  모니터/윈도우/게임(GPU 텍스처) · 웹캠(CPU 프레임→GPU 업로드) · 브라우저(CEF 공유 텍스처)
     │
     ▼  그래픽 스레드 (FPS 주기, 예: 60Hz)
[장면 그래프 렌더링]  소스 변환·자르기·필터(셰이더) → 캔버스 텍스처 (예: 1920x1080 RGBA)
     │                 ├─▶ 미리보기: obs_display → UI가 제공한 HWND (복사 없음)
     │                 └─▶ (장래) obs_view 분기 → 세로 캔버스
     ▼
[출력 크기 조정·색 변환]  RGBA → NV12 (GPU)
     │
     ├─▶ 하드웨어 인코더(NVENC 등): GPU 텍스처 직접 전달 가능(텍스처 인코딩)
     └─▶ CPU 인코더(x264): GPU → CPU 복사(staging) 후 전달
              ▼
         [인코딩된 패킷]  ─┬─▶ RTMP 출력 A (FLV mux → 네트워크 스레드 → TCP/TLS)
                          ├─▶ RTMP 출력 B (같은 인코더 공유)
                          └─▶ 녹화 출력 (MP4/MKV mux → 파일)
```

- 💡 성능 핵심: 프레임이 GPU를 떠나지 않게 하는 것. 하드웨어 인코더 + 텍스처 인코딩이면 CPU 부담이 작다.
- 💡 인코더 공유 시 패킷을 출력마다 복사(참조)만 하므로 추가 인코딩 비용이 없다. 네트워크 업로드는 출력 수만큼 증가한다.

## 4. 음성 데이터 흐름

```text
[오디오 소스] 마이크(WASAPI 캡처) · 시스템 오디오(루프백) · 프로그램별(프로세스 루프백) · 미디어/브라우저
     │  각 소스는 자기 장치 시계로 타임스탬프
     ▼  오디오 스레드 (예: 48kHz, 1024샘플 단위)
[소스별 처리]  리샘플링 → 싱크 오프셋 → 필터(노이즈 억제/게이트/컴프레서/리미터) → 볼륨/음소거
     ▼
[믹서]  최대 6개 트랙으로 믹스 (libobs 구조), 소스별 트랙 할당
     ├─▶ 모니터링 출력 (헤드폰 장치)
     ├─▶ 레벨 미터 → UI (이벤트, 저빈도로 묶어 전송)
     └─▶ AAC 인코더 (트랙별) → 출력들
```

- 💡 영상·음성 동기화는 공통 타임스탬프 기준으로 libobs가 처리한다. 자체 코드는 "싱크 오프셋" 설정만 노출.
- 💡 레벨 미터는 초당 수십 회 갱신된다. UI가 웹이면 IPC 메시지 폭주를 피하기 위해 묶음(예: 30Hz, 모든 소스 한 메시지) 전송.

## 5. 명령·이벤트 구조

웹 개발의 "API 요청 + 서버 푸시"와 비슷하게 설계한다.

```jsonc
// 명령 (UI → Controller)
{ "id": "c-102", "type": "output.start", "payload": { "outputId": "yt-main" } }
// 응답
{ "id": "c-102", "ok": true }
// 이벤트 (Controller → UI, 비동기)
{ "type": "output.stateChanged", "payload": { "outputId": "yt-main", "state": "reconnecting", "attempt": 2 } }
```

- 명령은 즉시 응답(수락/거부)하고, 실제 결과는 이벤트로 알린다. 송출 시작처럼 시간이 걸리는 작업이 UI를 막지 않게 하기 위함.
- 상태 스토어는 Controller에 하나만 둔다(단일 진실 원천). UI는 초기 스냅샷 + 이벤트로 자기 상태를 갱신(웹의 Redux + WebSocket 패턴과 유사).
- 💡 스키마는 TypeScript 타입과 C++ 구조체를 한 곳(JSON Schema 등)에서 생성하는 방식 검토(Phase 4).

## 6. 스레드·프로세스 모델

**1차안: 단일 프로세스(엔진+컨트롤러+UI 호스트) + CEF/WebView2 하위 프로세스**

| 스레드 | 소유 | 역할 | 주의 |
|---|---|---|---|
| UI 스레드 | UI/호스트 | 창 메시지, 사용자 입력 | 블로킹 호출 금지 |
| Controller 스레드 | 자체 | 명령 큐 처리, libobs 호출 | 출력 정지 등 오래 걸리는 호출은 별도 작업 스레드로 |
| 그래픽 스레드 | libobs | 렌더링 | 자체 코드 직접 진입 금지 |
| 오디오 스레드 | libobs | 믹싱 | 동일 |
| 인코더/출력 스레드 | libobs | 인코딩, 네트워크 | 시그널 콜백은 이 스레드에서 호출됨 → Controller 큐로 넘기기만 |
| Watchdog 스레드 | 자체 | 출력 재연결 stall 감지 | [06](06-multistream-design.md) |

- libobs 시그널 콜백 안에서 무거운 작업·libobs 재진입 호출을 하지 않는다(데드락 위험). 콜백은 "이벤트를 큐에 넣고 즉시 반환".
- **2차안(검토)**: 엔진을 별도 프로세스로 분리. UI 크래시가 방송을 끊지 않는 장점. 비용: 크로스 프로세스 미리보기, IPC 지연, 복잡도. 라이선스 회피 목적으로는 쓰지 않는다([04](04-license-analysis.md)). Phase 4 이후 UI 크래시 빈도 실측 후 결정.

## 7. GPU 자원 관리

- 그래픽 장치는 libobs가 하나의 D3D11 장치로 관리. 노트북 하이브리드 GPU에서 캡처 대상과 렌더링 GPU가 다르면 캡처 실패/복사 비용 증가 가능(❓ 이 PC는 데스크톱 단일 GPU라 Phase 7 호환성 테스트에서 별도 장비 필요).
- 해상도/FPS 변경(`obs_reset_video`)은 **모든 출력이 정지된 상태에서만** 허용. Controller가 강제한다.
- VRAM: GTX 1060 3GB는 브라우저 소스 다수 + 4K 캡처에서 부족할 수 있음 → Diagnostics에 VRAM 경고(❓ 측정 방법 조사 필요).

## 8. 생명주기

### 엔진 시작
`Controller 초기화 → 설정 로드 → obs_startup → obs_reset_video/audio → 모듈 로드 → 장면 컬렉션 복원 → UI에 스냅샷 전달`
- 모듈 로드 실패(특정 플러그인 DLL 문제)는 해당 기능만 비활성화하고 계속 진행.

### 인코더
- 출력 시작 요청 시 **필요한 설정 조합별로** 인코더를 찾고 없으면 생성(참조 카운트 +1). 출력 종료 시 -1, 0이면 해제.
- 송출 중 인코더 설정 변경: 공유 중인 인코더는 변경 불가 → UI에서 "이 인코더를 쓰는 출력 목록" 안내.

### 출력
`생성 → 서비스(서버/키) 연결 → 인코더 연결 → 시작 → (활성 ↔ 재연결) → 정지 → 해제`. 상세는 [06](06-multistream-design.md).

### 오류 시 자원 정리
- 모든 libobs 객체는 RAII 래퍼(C++ 스마트 포인터와 유사한 `OBSSourceAutoRelease` 류)로 보유해 예외·조기 반환에서도 release 보장.
- 출력 시작 실패 시: 출력 해제 → 인코더 참조 반환 → 상태 `error` 이벤트(원인 코드 포함).

### 애플리케이션 종료
1. 새 명령 거부
2. 모든 출력 정지 요청(타임아웃 설정, 예: 출력당 N초 — 값은 실측 후 결정) → 녹화 파일 정상 마무리 확인
3. 정지되지 않는 출력은 로그 기록 후 강제 진행(Branch Output이 보고한 stall 대비)
4. 장면 컬렉션·설정 저장
5. 모든 객체 release → `obs_shutdown`
6. CEF/WebView2 종료

## 9. 로컬 설정 저장

| 데이터 | 형식 | 위치(💡 제안) |
|---|---|---|
| 앱 설정(언어, UI 배치) | JSON | `%APPDATA%\<제품명>\settings.json` |
| 장면 컬렉션 | JSON (자체 스키마, 버전 필드 포함) | `%APPDATA%\<제품명>\scenes\*.json` |
| 출력(송출 대상) 정의 | JSON — **스트림 키 제외, 키 참조 ID만** | `%APPDATA%\<제품명>\outputs.json` |
| 비밀정보 | Secure Storage | 아래 |
| 로그, 크래시 덤프 | 텍스트, minidump | `%APPDATA%\<제품명>\logs`, `crashes` (보관 개수 제한) |

- 저장은 "임시 파일에 쓰고 원자적 교체" + 직전 버전 백업 1개 → 저장 중 크래시로 장면 컬렉션 손상 방지.
- 스키마 버전 필드와 마이그레이션 함수로 향후 호환성 확보.
- 💡 OBS 설정 가져오기(Phase 5)는 OBS의 장면 컬렉션 JSON을 읽어 자체 스키마로 **변환**한다. OBS 형식을 내부 형식으로 그대로 쓰지 않는다(브랜드·버전 독립).

## 10. 스트림 키·인증정보 보호

- 스트림 키, OAuth 토큰은 **Windows DPAPI(`CryptProtectData`, 사용자 범위) 또는 Windows Credential Manager**로 암호화 저장. 💡 웹 비유: 브라우저의 비밀번호 저장소.
- 설정 JSON, 로그, 크래시 덤프, 진단 보고서, UI 이벤트 로그에 평문 키가 들어가지 않도록:
  - 키는 Secure Storage에서 출력 시작 직전에만 읽어 libobs 서비스 설정에 전달.
  - 로그 출력 전 URL의 키 부분 마스킹(예: `rtmp://host/app/****`). ❓ libobs 자체 로그가 키를 출력하는지 Phase 2에서 확인.
  - UI에는 키를 다시 보여주지 않거나 "보기" 버튼으로만.
- Browser Source/Dock의 웹 콘텐츠는 이 저장소·명령 채널에 접근할 수 없어야 한다([07](07-browser-integration.md)).
- RTMPS를 지원하는 플랫폼은 RTMPS 기본값.

## 11. Platform Adapter

- 초기: 데이터 중심. 플랫폼별 `{ 이름, 서버 목록, 프로토콜, 권장 최대 비트레이트, 키프레임 간격 요구, 지원 코덱 }`를 JSON으로 정의. 코드가 아니라 **데이터**로 플랫폼을 추가할 수 있게 한다(OBS `rtmp-services` 방식과 유사, 데이터는 직접 작성 — 복사 금지).
- 장래: OAuth 로그인, 방송 제목 설정, 채팅 Dock URL 제공 등 선택 기능. 실패해도 엔진·송출은 영향 없음.
- ❓ 각 플랫폼 공식 Ingest 사양(국내 플랫폼 포함)은 Phase 6에서 공식 문서로 확인.

## 12. Diagnostics / Crash Recovery

- 로그: 앱 로그 + libobs 로그를 세션별 파일로. 진단 보고서는 사용자가 명시적으로 내보낼 때만 생성(자동 업로드 없음 — 로그인 불필요·로컬 우선 원칙).
- 통계: 출력별 비트레이트, 드롭 프레임, 렌더 지연, 인코딩 지연, CPU/GPU/메모리.
- 크래시: minidump 생성(Windows `MiniDumpWriteDump`), 다음 실행 시 "이전 세션 비정상 종료" 안내 및 안전 모드(서드파티 플러그인·브라우저 소스 비활성 상태로 시작) 제공. 💡 OBS 33도 Safe Mode 개념을 가지고 있음(릴리스 노트 확인).

## 13. 향후 확장 고려

- 다중 캔버스(가로/세로): 출력이 "어느 캔버스의 인코더를 쓰는지"를 모델에 처음부터 포함한다(초기에는 캔버스 1개만 허용).
- SRT/WHIP: 출력 타입을 RTMP로 하드코딩하지 않고 `protocol` 필드로.
- macOS/Linux: libobs는 크로스플랫폼. UI를 WebView2로 하면 macOS/Linux에서 WKWebView/WebKitGTK로 호스트를 다시 만들어야 함(❓ Qt 대비 비용 비교 필요).
- 원격 제어 API(obs-websocket과 유사): 명령/이벤트 구조를 로컬 WebSocket으로 노출하는 확장 가능. 보안(로컬 인증) 필수.
