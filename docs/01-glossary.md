# 01. 핵심 용어 해설

웹/백엔드 개발 경험을 기준으로 네이티브·영상 처리 용어를 설명한다. 각 항목은 **무엇인가 → 웹에서 비슷한 것 → 이 프로젝트에서 왜 중요한가** 순서다.

> 웹 비유는 이해를 돕기 위한 것이며 정확히 같은 개념은 아니다.

## 실행 환경과 빌드

### Native Application (네이티브 응용프로그램)
- 운영체제 위에서 CPU 기계어로 직접 실행되는 프로그램. 브라우저나 Node.js 같은 런타임이 코드를 해석해 주지 않는다.
- 웹 비유: 브라우저 탭이 아니라 `node.exe` 자체를 만드는 것에 가깝다.
- 중요성: 화면 캡처, 게임 후킹, GPU 직접 제어, 저지연 오디오는 브라우저 샌드박스 밖에서만 가능하다. 그래서 방송 엔진은 반드시 네이티브 코드다. (UI는 웹 기술이어도 된다 — [03](03-technology-comparison.md))

### DLL (Dynamic-Link Library)
- 실행 중에 불러오는 코드 묶음 파일(`.dll`). 여러 프로그램이 공유하거나, 프로그램이 필요할 때 로드한다.
- 웹 비유: 런타임에 `import()`하는 npm 패키지의 빌드 결과물. 다만 언어 수준이 아니라 **기계어 수준**에서 연결된다.
- 중요성: OBS 플러그인은 DLL이다. 라이선스에서 "동적 링크"는 DLL로 연결하는 것을 의미한다. **DLL로 분리했다고 GPL 의무가 사라지지 않는다** ([04](04-license-analysis.md)).

### SDK (Software Development Kit)
- 특정 플랫폼/하드웨어 기능을 쓰기 위한 헤더 파일, 라이브러리, 도구, 문서 묶음. 예: Windows SDK, NVIDIA Video Codec SDK.
- 웹 비유: AWS SDK, Firebase SDK.

### ABI (Application Binary Interface)
- 컴파일된 코드끼리 맞물리는 규칙(함수 호출 방식, 구조체 메모리 배치 등). API가 "소스코드 수준 약속"이라면 ABI는 "기계어 수준 약속"이다.
- 웹 비유: JSON 스키마 호환성. 필드 순서·타입이 바뀌면 기존 클라이언트가 깨지듯, 구조체 필드가 바뀌면 다시 컴파일하지 않은 DLL이 깨진다.
- 중요성: OBS 플러그인은 특정 libobs 버전과 ABI가 맞아야 로드된다. C++은 컴파일러 버전마다 ABI가 달라질 수 있어 **같은 MSVC 계열로 빌드**해야 한다. libobs가 C API를 쓰는 이유가 ABI 안정성 때문이다.

### CMake
- C/C++ 프로젝트의 빌드 설정 생성기. `CMakeLists.txt`를 읽어 Visual Studio 솔루션이나 Ninja 빌드 파일을 만든다. 직접 컴파일하는 도구가 아니라 "빌드 시스템을 만드는 도구"다.
- 웹 비유: `package.json` + webpack/vite 설정을 합친 것. `CMakePresets.json`은 미리 정의된 `npm run` 스크립트 묶음과 비슷하다.
- 확인된 사실: OBS 33.0.3은 `cmake --preset windows-x64` 방식으로 빌드한다(공식 위키, 2026-12-04 확인).

### MSVC / Visual Studio / Build Tools
- MSVC: Microsoft의 C/C++ 컴파일러(`cl.exe`). Visual Studio는 IDE, Build Tools는 IDE 없이 컴파일러만 설치하는 패키지.
- Windows 네이티브 프로젝트(특히 OBS)는 사실상 MSVC가 표준이다.

## UI와 브라우저

### Qt
- C++ 크로스플랫폼 UI 프레임워크. 버튼·창·레이아웃(Qt Widgets) 또는 선언형 UI(QML/Qt Quick)를 제공하며 네트워크, 파일, 스레드 등 유틸리티도 포함한다.
- 웹 비유: React + 컴포넌트 라이브러리 + 런타임 유틸을 한 덩어리로 가진 C++ 프레임워크. QML은 JSX/CSS와 비슷한 선언형 언어.
- 중요성: OBS Studio의 UI가 Qt 6 Widgets다(OBS 33.0.3 의존성: Qt 6.11.1). 라이선스가 LGPLv3/GPL/상용으로 나뉜다([04](04-license-analysis.md)).

### CEF (Chromium Embedded Framework)
- Chromium(크롬 엔진)을 다른 프로그램 안에 넣기 위한 프레임워크. **오프스크린 렌더링**(화면에 띄우지 않고 웹페이지를 이미지/텍스처로 받기)을 지원한다.
- 웹 비유: Electron이 앱 전체를 Chromium으로 만든다면, CEF는 기존 앱 안에 Chromium 부품을 넣는다.
- 중요성: Browser Source는 웹페이지를 투명 배경 텍스처로 받아 영상에 합성해야 하므로 오프스크린 렌더링이 필수다. OBS 33.0은 CEF 150(브랜치 7871)을 사용한다.

### WebView2
- Windows에 설치된 Microsoft Edge(Chromium) 런타임을 앱 안에 띄우는 컴포넌트. 런타임이 OS에 공유 설치되어 앱 크기가 작다. 이 PC에도 설치됨(158.0.4370.45).
- 한계: 오프스크린 렌더링을 CEF처럼 지원하지 않으므로 **Browser Source용으로는 부적합**(추가 확인 필요), UI나 Browser Dock 용도로는 후보.

## GPU와 영상

### Direct3D (D3D11)
- Windows의 GPU 그래픽 API. libobs Windows 백엔드는 `libobs-d3d11`을 쓴다.
- 웹 비유: WebGL/WebGPU의 Windows 네이티브 버전.

### GPU Texture
- GPU 메모리에 있는 이미지 데이터. 합성·크기 조절·색 변환을 GPU에서 처리하려면 프레임이 텍스처 형태로 GPU에 있어야 한다.
- 중요성: 프레임을 CPU↔GPU로 복사하는 비용이 성능의 핵심이다. 1080p60 RGBA 원본 프레임은 1장 약 8.3MB, 초당 약 500MB. 이를 프로세스 간에 복사하면 CPU와 메모리 대역폭을 크게 소모한다. 그래서 "웹 UI에 미리보기를 어떻게 보여줄지"가 D안의 핵심 쟁점이 된다.

### Video Frame
- 영상의 한 장면 이미지 + 타임스탬프. 형식(RGBA, NV12, I420 등)과 색공간 정보를 가진다. 인코더는 보통 NV12 같은 YUV 형식을 입력받는다.

### Audio Sample
- 소리를 일정 간격으로 측정한 숫자 하나. 48kHz 스테레오면 초당 48,000개 × 2채널. 보통 수백~천 개 단위 버퍼로 묶어 처리한다.
- 영상과 음성은 **타임스탬프로 동기화**한다. 각각 다른 장치 시계를 쓰므로 어긋남(드리프트) 보정이 필요하고, 이것이 직접 만들기 어려운 이유 중 하나다.

### Scene Graph
- 장면을 트리 구조로 표현한 것: 장면 → 소스(아이템) → 위치/크기/회전/자르기/필터. 매 프레임 이 트리를 순회하며 GPU로 그린다.
- 웹 비유: DOM 트리 + CSS transform. 장면 중첩은 iframe/컴포넌트 재사용과 비슷하다.

### Hardware Acceleration
- 특정 작업을 CPU 대신 전용 하드웨어로 처리. 방송에서는 GPU 합성과 **전용 인코딩 회로**(NVIDIA NVENC, Intel Quick Sync, AMD AMF)가 핵심이다. NVENC는 GPU의 3D 성능과 별개의 회로라 게임 성능 저하가 작다.

## 인코딩과 송출

### Encoder
- 원본 프레임(1080p60 기준 초당 수백 MB)을 압축된 비트스트림(초당 수 Mbps)으로 바꾸는 장치/소프트웨어. H.264, HEVC, AV1 등 코덱 규격을 따른다.
- 예: x264(CPU), NVENC(NVIDIA GPU).
- 중요성: 인코더는 가장 비싼 자원이다. 같은 설정의 여러 플랫폼이 **인코더 하나를 공유**하면 비용을 크게 줄일 수 있다([06](06-multistream-design.md)).

### Muxer
- 압축된 영상·음성 스트림을 하나의 컨테이너 형식으로 묶는 단계. MP4/MKV(파일), FLV(RTMP 전송용) 등.
- 웹 비유: 여러 응답 조각을 multipart로 묶는 것.

### RTMP / RTMPS
- RTMP: 방송 플랫폼 송출(Ingest)의 사실상 표준 프로토콜. TCP 위에서 FLV 형식 데이터를 전송. `rtmp://서버/앱` + 스트림 키로 인증한다.
- RTMPS: RTMP를 TLS로 암호화한 것(HTTP와 HTTPS의 관계). 스트림 키가 평문 전송되지 않는다.
- 중요성: 스트림 키는 사실상 비밀번호다. 로그·화면·설정 파일에 평문 노출되면 안 된다([05](05-system-architecture.md) 보안 항목).
- 참고: 최신 플랫폼은 Enhanced RTMP(HEVC/AV1 지원), SRT, WHIP(WebRTC) 등을 지원하기 시작했다. OBS에는 `obs-webrtc` 플러그인이 존재한다(2026-12-04 소스 트리 확인).

### IPC (Inter-Process Communication)
- 서로 다른 프로세스 간 통신. Windows에서는 Named Pipe, 공유 메모리, 소켓, COM 등이 있다.
- 웹 비유: 마이크로서비스 간 HTTP/gRPC 통신, 또는 브라우저 메인 스레드와 Web Worker의 `postMessage`.
- 중요성: UI와 엔진을 프로세스로 나누면 장애 격리는 좋아지지만, 명령/이벤트는 IPC로, 영상은 공유 텍스처나 창 임베딩으로 전달해야 한다.

### Thread
- 한 프로세스 안에서 동시에 실행되는 실행 흐름. 방송 엔진은 그래픽 스레드, 오디오 스레드, 인코더 스레드, 출력(네트워크) 스레드 등이 동시에 돈다.
- 웹 비유: Node.js는 기본적으로 단일 스레드 이벤트 루프지만, 네이티브 엔진은 진짜 병렬 스레드를 쓴다. 공유 데이터 접근 시 락(lock)이 필요하고, 실수하면 데드락·크래시가 난다.
- 중요성: UI 스레드에서 오래 걸리는 엔진 호출(예: 출력 정지)을 하면 화면이 멈춘다. libobs의 일부 호출은 블로킹될 수 있다([06](06-multistream-design.md)의 재연결 주의사항).

### libobs
- OBS Studio의 핵심 엔진 라이브러리(C 언어 API). 장면 합성, 소스/필터/전환, 오디오 믹싱, 인코더, 출력(송출/녹화), 플러그인 로딩을 담당한다. UI는 포함하지 않는다.
- 웹 비유: React DOM 없이 쓰는 렌더링 엔진 코어. OBS Studio(Qt UI)는 libobs의 "프론트엔드" 중 하나일 뿐이다.
- 라이선스: GPL 버전 2 또는 그 이후 버전(GPL-2.0-or-later). `libobs/obs.h` 헤더 문구로 확인(OBS 33.0.3, 2026-12-04).

## Phase 1에서 추가된 용어 (2026-12-05)

### Toolset (MSVC 도구 집합)
- 컴파일러·링커·표준 라이브러리 한 벌의 버전. VS 2026 안에 v145(최신)와 v143 14.44를 **나란히** 설치할 수 있다.
- 웹 비유: 한 PC에 Node 20과 22를 nvm으로 함께 두고 프로젝트마다 `.nvmrc`로 고르는 것. OBS 33.0.3은 프리셋에서 `toolset v143,version=14.44`로 고정한다.
- 중요성: C++ 라이브러리와 이를 사용하는 프로그램은 같은(또는 호환되는) toolset으로 빌드해야 ABI 문제가 없다.

### vcvarsall / Developer PowerShell
- 컴파일러 경로, include/lib 경로, SDK 버전 등을 **현재 콘솔 창에만** 설정하는 스크립트. 예: `vcvarsall.bat x64 -vcvars_ver=14.44`.
- 웹 비유: `nvm use` 또는 `source .venv/bin/activate`. 시스템 환경변수를 바꾸지 않는다.

### Import Library (`.lib`)와 DLL
- `.lib`(import library)는 "이 함수는 `obs.dll`에 있다"는 연결 정보. 링크할 때 필요하고, 실행할 때는 `.dll`이 필요하다.
- 웹 비유: 빌드 시에는 타입 선언(`.d.ts`)이, 실행 시에는 실제 JS 파일이 필요한 것과 비슷.

### PDB, Debug / Release / RelWithDebInfo
- PDB: 기계어와 소스 줄을 연결하는 디버깅 정보 파일(웹의 source map과 비슷). 크래시 스택을 읽을 때 필요.
- Debug: 최적화 없음 + 디버그 런타임(`VCRUNTIME140D.dll`, 개발 PC에만 존재 → 배포 불가). Release: 최적화. RelWithDebInfo: 최적화 + PDB(OBS 공식 빌드 기본).

### Portable 모드
- 설정을 사용자 폴더(`%APPDATA%`)가 아니라 프로그램 폴더 옆(`config\`)에 저장하는 실행 방식. OBS는 `--portable`로 켜며, 설치본과 설정이 섞이지 않는다.
- 주의(Phase 1 실측): OBS의 D3D11 셰이더 캐시는 portable이어도 `C:\ProgramData\obs-studio\shader-cache`를 쓴다.

### Tick 스레드와 교착(Deadlock)
- libobs는 비디오 스레드에서 매 프레임 "tick"을 돌며 소스 상태를 갱신한다. OBS Lua 스크립트의 타이머도 이 스레드에서 실행된다.
- 교착: 스레드 A가 B를 기다리는 동안 B도 A를 기다려 둘 다 멈추는 상태. Phase 1에서 tick 스레드가 UI 스레드를 동기 대기(Qt `BlockingQueuedConnection`)하는 API를 호출해 실제로 발생했다.
- 웹 비유: 서로의 응답을 기다리는 두 서비스가 동기 HTTP 호출을 주고받다가 둘 다 타임아웃 없이 멈추는 것. 해결책도 같다 — **비동기 메시지(큐)로 바꾼다.**

## Phase 2에서 추가된 용어 (2026-12-05)

### 참조 카운트(Reference Count)와 소유/빌림
- libobs 객체는 "몇 곳이 쓰고 있는지" 숫자를 가진다. 참조를 얻으면(+1) 반드시 해제(−1)해야 하고, 0이 되면 파괴된다.
- 소유 참조: `obs_source_create` 등이 돌려준 것 → 우리가 해제. 빌린 참조: `obs_scene_get_source` 등 → 해제하면 안 됨.
- 웹 비유: 이벤트 리스너를 등록했으면 직접 `removeEventListener`해야 하는 것, 또는 DB 커넥션 풀에서 빌린 연결을 반드시 반납하는 것.

### RAII
- "객체가 만들어질 때 자원을 얻고, 사라질 때 자동으로 반납"하는 C++ 관례. `OBSSourceAutoRelease`는 변수가 범위를 벗어나면 `obs_source_release`를 자동 호출한다.
- 웹 비유: `try { ... } finally { release() }`를 언어가 자동으로 해 주는 것, JavaScript의 `using`(Explicit Resource Management).

### Canvas (OBS 33)
- 장면들을 담고 렌더링 방식을 정하는 libobs 객체. 기본 "메인 캔버스"가 있고 `obs_scene_create()`로 만든 장면은 여기에 등록된다. 캔버스도 장면을 참조하므로 장면을 지울 때는 `obs_source_remove()`가 필요하다.
- 향후 가로/세로 동시 송출(서로 다른 캔버스)의 기반이 될 수 있다(API는 문서상 "불안정").

### 파괴 큐(Destroy Queue)
- libobs는 소스를 즉시 파괴하지 않고 전용 스레드의 작업 큐에 넣어 나중에 파괴한다. 종료 전에 `obs_wait_for_destroy_queue()`로 큐가 빌 때까지 기다려야 한다.
- 웹 비유: 응답을 보낸 뒤 처리되는 백그라운드 작업 큐 — 서버를 끄기 전에 큐를 비워야 작업이 유실되지 않는다.

### 모듈 허용 목록(Safe Module List)
- `obs_add_safe_module()`로 등록한 이름의 플러그인만 로드되게 하는 libobs 기능(OBS Safe Mode가 사용). Host는 이것으로 Qt UI 플러그인 로드를 막는다.
- 웹 비유: CSP나 플러그인 allow-list.

### 애플리케이션 매니페스트 / DPI 인식
- 실행 파일에 넣는 XML 선언. "이 프로그램은 모니터별 DPI(배율)를 스스로 처리한다(Per-Monitor V2)"를 선언하면 Windows가 화면을 임의로 확대하지 않는다. 선언이 없으면 DXGI 화면 캡처가 실패했다(Phase 2 실측).
- 웹 비유: `<meta name="viewport" content="width=device-width">`가 없으면 모바일 브라우저가 페이지를 축소해 그리는 것과 비슷.

## Phase 3에서 추가된 용어 (2026-12-05)

### 인코더 공유 (Encoder Sharing)
- 같은 설정의 여러 송출 대상이 **하나의 인코더 결과(압축된 패킷)**를 함께 쓰는 것. GPU 인코딩은 한 번만 하고 네트워크 전송만 대상 수만큼 한다.
- 웹 비유: 같은 응답을 여러 클라이언트에게 보낼 때 렌더링은 한 번 하고 캐시된 결과를 각각 전송하는 것.
- 실측: 공유 시 NVENC 세션 1개, 두 서버가 받은 바이트가 정확히 같음.

### GPU 스케일 / CPU 스케일
- 영상 크기를 줄이는 작업을 GPU 셰이더로 하느냐, CPU 메모리로 복사한 뒤 CPU로 하느냐의 차이. NVENC는 GPU 텍스처를 직접 받는 "텍스처 인코더"라 GPU 스케일이 자연스럽다. CPU 스케일을 요청하면 libobs가 비텍스처 경로로 바꾸는데, 이 경로에서는 크기가 실제로 줄어들지 않았다(Phase 3 실측).

### FPS 분주 (Frame Rate Divisor)
- 캔버스가 60fps일 때 "2프레임마다 1장만 인코딩"하는 식으로 정수로 나눠 낮은 FPS를 만드는 방법. 60→30·20·15는 가능하고 60→25처럼 나누어떨어지지 않는 값은 불가능하다.

### 세션 세대 (Generation)
- 같은 송출 대상을 다시 시작할 때마다 1씩 올리는 번호. 이전 세션에서 늦게 도착한 이벤트를 새 세션 것으로 착각하지 않도록 이벤트마다 세대를 붙인다.
- 웹 비유: 검색창에서 이전 요청의 늦은 응답이 최신 결과를 덮어쓰지 않게 요청 ID를 비교하는 것(AbortController / request id).

### 직렬 작업 큐 (Serial Worker)
- 작업을 들어온 순서대로 하나씩 실행하는 전용 스레드. 송출 대상마다 하나씩 두어 같은 대상의 시작·정지는 순서가 보장되고, 한 대상이 오래 멈춰도 다른 대상은 영향을 받지 않는다.
- 웹 비유: 사용자별 메시지 큐(파티션). 한 파티션이 막혀도 다른 파티션은 계속 처리된다.

### Watchdog
- 작업이 예상보다 오래 걸리는지 감시하는 장치. 이번 설계에서는 **알리기만** 하고 강제로 끊지 않는다(강제 정지도 같은 대기를 거쳐 효과가 없고, 무리한 강제 종료는 크래시 위험이 있기 때문).

### 블랙홀 / 스톨
- 블랙홀: 연결은 받아 주지만 아무 응답도 하지 않는 서버. 스톨: 이미 연결된 상태에서 상대가 데이터를 더 이상 읽지 않는 상태. 둘 다 "서버가 꺼짐"보다 감지가 늦고 타임아웃에 의존한다.

## Phase 3.1에서 추가된 용어 (2026-12-05)

### 핸들 (Handle)
- Windows 커널 객체(스레드, 이벤트, 파일, 소켓 등)를 가리키는 프로세스별 번호. 다 쓰면 `CloseHandle`로 닫아야 커널 객체가 해제된다. 작업 관리자의 "핸들" 열이 이 개수다.
- 웹 비유: DB 커넥션 풀의 커넥션 ID. 반납(close)하지 않으면 개수만 계속 는다.

### 스레드 join / detach
- 스레드를 만든 쪽은 끝난 스레드를 `pthread_join`(끝날 때까지 기다린 뒤 정리)하거나 `pthread_detach`(끝나면 알아서 정리)해야 한다. 둘 다 하지 않으면 스레드가 끝나도 핸들과 관리 구조체가 남는다.
- 웹 비유: `Promise`를 만들고 `await`도 `.catch`도 안 한 채 참조를 버리는 것 — 실행은 끝났지만 정리가 안 된 상태가 남는다.
- Phase 3.1 실측: OBS 33.0.3의 `rtmp-stream: send_thread`와 `end_data_capture_thread`가 특정 순서에서 join도 detach도 되지 않아 송출 정지마다 스레드 핸들 + 이벤트 핸들이 남는다([21](21-phase3_1-execution-log.md) §3).

### 하드 링크 (Hard Link)
- 같은 NTFS 볼륨에서 하나의 파일 내용에 이름(경로)을 하나 더 붙이는 것. 복사가 아니므로 디스크를 더 쓰지 않는다. 한쪽 이름을 지워도 다른 이름으로 내용은 남는다.
- 웹 비유: 같은 객체를 가리키는 두 번째 참조. Phase 3.1 미리보기 런타임이 OBS 빌드 파일을 이렇게 가리킨다.

### Import 테이블 가로채기 (IAT hook, 진단 전용)
- DLL이 다른 DLL 함수(예: `_aligned_malloc`)를 부를 때 쓰는 주소표를 **메모리에서만** 바꿔, 호출을 기록용 함수로 우회시키는 기법. 파일은 바뀌지 않고 프로세스가 끝나면 사라진다.
- 웹 비유: `window.fetch`를 감싸 모든 요청을 로깅하는 몽키 패치. Phase 3.1에서 libobs 할당 누수의 호출 위치를 찾는 데만 사용(기본 실행에서는 꺼짐).

## Phase 4에서 추가된 용어 (2026-12-05)

### WebView2
- Windows에 설치된 Microsoft Edge(Chromium) 엔진을 앱 안에 창처럼 넣는 컴포넌트. 앱은 런타임을 배포하지 않고 OS의 Evergreen 런타임을 쓴다(이 PC: 158.0.4370.45).
- 웹 비유: Electron의 `BrowserWindow`와 비슷하지만 Chromium을 앱에 동봉하지 않는다.

### 가상 호스트 매핑 (Virtual Host Mapping)
- `https://app.desktop.example/` 같은 가짜 주소를 로컬 폴더에 연결해, 웹 서버 없이 빌드된 UI 파일을 `https://` 출처로 읽게 하는 WebView2 기능.

### 브리지 (Bridge) / 메시지 계약
- 웹 UI와 C++ 호스트가 주고받는 JSON 메시지 규칙(`protocol.json`). 명령(req) → 응답(res)은 "접수 여부"만, 실제 결과는 이벤트(evt)로 온다.
- 웹 비유: REST 요청은 202 Accepted만 돌려주고, 실제 상태 변화는 WebSocket 이벤트로 받는 구조.

### Airspace (공역) 문제
- 네이티브 자식 창(미리보기)은 같은 영역의 웹 콘텐츠보다 항상 위에 그려진다. 웹 쪽 메뉴·대화상자를 미리보기 위에 겹쳐 그릴 수 없다.
- 웹 비유: `<iframe>`이나 플러그인(`<embed>`)이 z-index를 무시하고 위에 뜨던 옛 브라우저 문제.

### HMR (Hot Module Replacement)
- 개발 서버(Vite)가 바뀐 소스 파일만 페이지에 다시 넣어, 새로고침이나 네이티브 재빌드 없이 화면을 바로 갱신하는 기능.

### 지연 로드 (Delay Load)
- DLL을 프로그램 시작 때가 아니라 그 DLL의 함수를 처음 부를 때 불러오는 Windows 링커 기능. Qt DLL은 `--qt`로 QApplication을 만들 때만 로드된다.

## Phase 4.1에서 추가된 용어 (2026-12-06)

### 윈도 영역 (Window Region, `SetWindowRgn`)
- 창이 실제로 그려지고 마우스를 받는 모양을 사각형이 아닌 임의 영역으로 제한하는 Win32 기능. 웹으로 치면 CSS `clip-path`를 창(HWND)에 거는 것과 비슷하다. 미리보기 자식 창에서 메뉴가 겹치는 부분을 잘라내 그 자리에 아래 HTML이 보이게 한다(D-45).

### Occlusion (가림 사각형)
- 이 프로젝트에서 "미리보기 위에 떠야 하는 HTML(메뉴·툴팁 등)이 차지하는 사각형"을 가리키는 말. UI가 등록하고(`useOcclusion`), 호스트가 미리보기 창의 윈도 영역에서 뺀다.

### 최상위 창 (Top-level window) vs 자식 창 (Child window)
- 최상위 창은 바탕화면 바로 아래의 독립 창(앱 메인 창, 팝업, 네이티브 `<select>` 목록), 자식 창은 다른 창 안에 붙은 창(미리보기, WebView2). 최상위 팝업은 항상 다른 앱 창의 자식 창보다 위에 있으므로 airspace 문제가 없다.

### Flip model 스왑 체인
- D3D11/DXGI가 그린 화면을 복사 없이 DWM(Windows 화면 합성기)에 넘기는 방식(`DXGI_SWAP_EFFECT_FLIP_DISCARD`). libobs 미리보기가 사용한다. Phase 4.1에서 이 방식도 윈도 영역에 잘린다는 것을 실측했다.

### 시간 단위 (Time base)
- 타임스탬프의 단위. FLV는 1/1000초, 60fps 영상 처리의 기본은 1/60초. 단위를 바꾸며 반올림하면 서로 다른 두 타임스탬프가 같은 값이 될 수 있다(FFmpeg 타임스탬프 경고의 원인, D-47).

### RADAR (Resource Exhaustion Detection and Resolution)
- Windows의 자원 고갈 감지 기능. 프로세스 메모리 사용량이 휴리스틱 기준을 넘으면 `RADAR_PRE_LEAK_64` 같은 보고를 남긴다. "누수 확정"이 아니라 "누수 의심 시점의 스냅숏"이다.

### Splitter
- 패널 사이의 끌기 손잡이. 끌어서 패널 크기를 바꾼다. 이 프로젝트에서는 크기를 작업 공간 설정으로 저장한다.

### 장면 항목 (Scene item)
- 장면 안에 놓인 소스 하나의 "배치"(위치·크기·회전·자르기·표시·잠금). 같은 소스를 여러 장면에 놓으면 항목은 여러 개, 소스는 하나다. 웹 비유: 소스 = 컴포넌트 정의, 항목 = 페이지에 배치한 인스턴스.

### 공유 소스 / 독립 복제
- **공유**: 같은 소스를 다른 항목으로 한 번 더 놓는 것. 속성을 바꾸면 모든 항목에 반영된다("공유 N" 배지). **독립 복제**: 설정을 깊은 복사한 새 소스. 이후 따로 바뀐다.

### 중첩 장면 (Nested scene, 장면 소스)
- 다른 장면을 하나의 소스처럼 넣는 것. 장면이 자기 자신을 (직접·간접으로) 포함하면 무한 반복이 되므로 순환 참조로 거부한다.

### obs_properties (속성 기술자)
- 플러그인이 "이 소스의 설정 항목"(종류·라벨·범위·목록·표시 조건)을 libobs에 알려주는 구조. 웹 비유: JSON Schema로 폼을 자동 생성하는 것. 이 프로젝트는 이를 JSON으로 바꿔 공통 속성 폼 하나로 모든 소스를 편집한다(D-49).

### 지연 적용 (deferred update)
- libobs는 비디오 소스의 `obs_source_update`를 다음 프레임 그래픽 처리 때 적용한다. 설정 값은 즉시 바뀌지만 크기 같은 결과는 한 프레임 뒤에 보인다.

