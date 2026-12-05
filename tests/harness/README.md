# tests/harness — 로컬 검증 도구

직접 작성한 테스트 도구 모음이다. 외부 코드는 포함하지 않는다(실행 시 OBS·MediaMTX·FFmpeg 바이너리를 **호출**만 한다).
모든 테스트는 **localhost**에서만 동작하고, 화면·음성은 생성한 테스트 자료만 녹화·송출한다. 스트림 키는 가짜 값(`bs-test-a`, `bs-host-a`)이다.

## 준비 (최초 1회)

1. `local.env.example.ps1`을 `local.env.ps1`로 복사하고 경로를 고친다(이 파일은 git 제외).
   - `BS_OBS_RUNDIR`: OBS 빌드 rundir (`...\rundir\RelWithDebInfo`)
   - `BS_TEST_ROOT`: 자산·녹화·로그가 생성될 폴더
   - `BS_MEDIAMTX_EXE`: MediaMTX 실행 파일
   - `BS_FFMPEG_BIN`: `ffmpeg.exe`·`ffprobe.exe` 폴더
2. Python 런처 `py`가 있어야 한다(자산 생성).

## 구성

| 파일 | 역할 |
|---|---|
| `harness-env.ps1` | 공통 환경 로더. `Start-TestServer`는 MediaMTX를 띄우고 **127.0.0.1 이외 주소나 UDP를 열면 즉시 중단**한다 |
| `mediamtx-local-rtmp.yml` | localhost 전용 MediaMTX 설정 (RTSP/HLS/WebRTC/SRT/MoQ 명시적 비활성) |
| `make_assets.py` | 컬러바 PNG, 1 kHz 톤 WAV(−12 dBFS) 생성 |
| `assets/browser-test.html` | 투명 배경 + 애니메이션 브라우저 소스 테스트 페이지 |
| `test-window.ps1` | 윈도우 캡처 대상용 빈 창(`BS-WINDOW-TEST`) |
| `verify-recording.ps1` | ffprobe/ffmpeg로 녹화 파일 독립 검증(코덱·프레임·전체 디코딩·구간별 오디오 레벨·프레임 PNG) |
| `obs-reference/` | **Phase 1** 원본 OBS 검증 재현 (아래) |
| `libobs-host/` | **Phase 2** 자체 Host 검증 (아래) |

## obs-reference (Phase 1 재현)

원본 OBS를 수정하지 않고 portable 설정 템플릿 + 내장 Lua 스크립트로 시나리오를 자동 실행한다.

```powershell
.\obs-reference\run-all.ps1        # full 시나리오 + 녹화 매트릭스 6종 + 장애/재연결 + 녹화 검증
.\obs-reference\run-obs-test.ps1 -Mode full -ObsProfile BS-1080p60-nvenc -RunName my-full -WithServer
```

⚠ `run-obs-test.ps1`은 OBS **빌드본의 portable 설정 폴더**(`<rundir>\config\obs-studio`)를 매번 덮어쓴다. 설치된 OBS(`%APPDATA%\obs-studio`)는 건드리지 않는다.

Phase 1 기대값(2026-12-05 재현 확인): full 녹화 h264 High 1920x1080 60fps, 오디오 구간 max −12.0 / −24.0 / −91.0 dB.

## libobs-host (Phase 2)

먼저 `scripts/build-host.ps1`로 Host를 빌드하고 런타임을 배치한다([prototypes/libobs-host/README.md](../../prototypes/libobs-host/README.md)).

```powershell
.\libobs-host\run-host.ps1 -Runtime <런타임> -Name init -HostArgs @('--scenario','init')
.\libobs-host\run-stream-tests.ps1 -Runtime <런타임>        # 송출/재연결/재연결 중 정지/블랙홀/실패
.\libobs-host\run-soak.ps1 -Runtime <런타임> -Count 10      # 반복·종료·누수 검증
```

`run-host.ps1`은 1초마다 메모리·CPU·핸들·스레드·NVENC 세션을 샘플링하고, 종료 후 남은 하위 프로세스를 확인한다. 결과는 `<BS_TEST_ROOT>\host-runs\`에 쌓인다.
`blackhole-server.py`는 127.0.0.1에서 연결만 받고 응답하지 않는 리스너로, 재연결이 RTMP 핸드셰이크에서 멈춘 상황을 재현한다.

## multistream (Phase 3)

`multistream-host.exe`가 함께 배치된 런타임이 필요하다(`scripts/build-host.ps1`, `scripts/stage-minimal-runtime.ps1`).
서버 A/B/C = `Start-TestServer -Index 0/1/2` → RTMP 127.0.0.1:1935/1936/1937, API 9997/9987/9977 (모두 localhost, UDP·외부 리스너가 열리면 즉시 중단).

```powershell
.\multistream\run-ms-tests.ps1 -Runtime <런타임>                       # 전체 (약 12분)
.\multistream\run-ms-tests.ps1 -Runtime <런타임> -Only shared,blackhole  # 일부
.\multistream\run-independent-matrix.ps1 -Runtime <런타임>              # 대상별 해상도/FPS가 실제로 서버에 도달하는지
.\multistream\run-endurance.ps1 -Runtime <런타임> -Minutes 10           # 장시간 + 5분마다 재수신 검사
```

| 파일 | 역할 |
|---|---|
| `multistream/ms-common.ps1` | 서버 기동/정지, Host 백그라운드 실행, `READY` 대기, 재수신(`Start-Pull`, 서버 경로가 online이 될 때까지 대기), 연속성 검사(`Test-Pull`), 블랙홀·스톨 프록시 |
| `multistream/analyze-flv.py` | 재수신한 FLV의 스트림별 패킷 수·시간 범위·**최대 패킷 간격**·500 ms 초과 간격 수·역행 타임스탬프 수 |
| `multistream/tcp-stall-proxy.py` | 127.0.0.1 TCP 프록시. 지정 시각부터 읽기를 멈춰 "연결은 살아 있지만 응답 없는 서버"를 재현 |
| `multistream/run-ms-tests.ps1` | M-1~M-9 시나리오 (공유, 독립, 개별 제어, 추가·제거, 서버 장애 3회, 블랙홀, force_stop 비교, 스톨, 일부 실패, 경합, 장애 중 종료, 세션 한도) |

판정 기준: Host 로그의 `RESULT ok ... bnum_allocs=0` + 재수신 결과(`max_gap` ≈ 프레임 간격, `gaps>500ms=0`, `decode_errors=0`). 상태 로그만으로 "송출 유지"를 판단하지 않는다.

## 데스크톱 앱 시나리오 (Phase 5.2)

`apps/desktop/ui`에서 `npm run dev`(127.0.0.1:5173)를 띄우고 `scripts/stage-desktop.ps1`로 실행 폴더를 만든 뒤 실행한다. 시나리오는 UI 코드가 실제 호스트에 명령을 보내고 결과를 호스트 로그(`UI: SCENETEST ...`)에 남긴다.

```powershell
.\desktop\run-scene-test.ps1 -Preview <실행 폴더> -Mode 1 -Work <작업 폴더> -Fresh                 # 장면·소스 CRUD·속성·방송 중 편집·브라우저 반복
.\desktop\run-scene-test.ps1 -Preview <실행 폴더> -Mode 2 -Work <작업 폴더> -CleanupCredentials  # 재실행 복원 (+ 가짜 키 삭제)
.\desktop\run-scene-test.ps1 -Preview <실행 폴더> -Test configTest -Mode 1 -Work <작업 폴더> -Fresh -DialogFile <json> -CleanupCredentials  # Phase 5.1 회귀
.\desktop\run-shot.ps1 -Preview <실행 폴더> -Shot props -Out <png> -Settings <설정 폴더>   # 우리 창만 PrintWindow 캡처 (fileDialog/export: 실제 파일 대화상자 표시 확인)
```

`run-shot.ps1`은 직접 실행한 프로세스의 PID와 창 클래스(`BroadcastStudioMainWindow`, 대화상자 `#32770`)를 확인한 창만 캡처·닫는다(CLAUDE.md §13). 화면 복사는 하지 않는다.

## 결과물 위치 (git 제외)

녹화·로그·자산은 모두 `BS_TEST_ROOT` 아래에 생성된다. 저장소에는 넣지 않는다.

## Phase 3.1 진단·직접 실행

| 명령 | 내용 |
|---|---|
| `multistream-host --scenario handle-probe --repeat 20` (서버 A·B 필요) | 실험 E0~E10: 작업 스레드·service·output·encoder 생성/해제, 송출 성공 후 정지, 실패 후 정리, 공유 인코더 2출력 반복 → 남은 핸들의 종류·스레드 이름 |
| `multistream-host --scenario idle --handle-lifetime --track-allocs` | libobs 초기화·종료 자체가 남기는 핸들(1회성)과 할당 |
| `run-ms-tests.ps1`의 `exit-fault` 시나리오를 `--track-allocs`로 실행하고 `READY` 직후 서버 A 종료 | 연결 직후 끊김 할당 누수 재현 + 할당 호출 스택. 심볼: 환경변수 `_NT_SYMBOL_PATH=<rundir>\bin\64bit;<rundir>\core\obs-outputs` |
| `scripts/stage-preview.ps1 -Dest <폴더>` | 더블클릭 실행 폴더(`Launch.cmd`, `Launch-Multistream.cmd`, `Stop-Test-Servers.cmd`, `Server-Status.cmd`, `Watch-Stream.cmd`) 생성. 경로는 `local.env.ps1`·`CMakeUserPresets.json`에서 읽는다 |

결과 해석은 [docs/21-phase3_1-execution-log.md](../../docs/21-phase3_1-execution-log.md).
