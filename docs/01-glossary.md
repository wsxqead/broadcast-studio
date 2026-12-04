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
