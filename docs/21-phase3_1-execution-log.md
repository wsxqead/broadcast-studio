# 21. Phase 3.1 실행 기록 — 엔진 문제 조사 및 직접 실행 환경

- 기간: 2026-12-05 (19:5x ~)
- 표기: ✅ 실측 / ⚠ 제약 / ❌ 실패 / ⚪ 미검증 / (추정) 실측으로 확정하지 못한 해석
- 실험 환경: 이 PC, OBS 33.0.3(`f2aa9ce6`) 빌드 트리, 최소 런타임, localhost MediaMTX. 외부 플랫폼 접속 없음, 가짜 키

## 1. 작업 저장소와 결정 반영

| 항목 | 결과 |
|---|---|
| 작업 저장소 | `I:\projects\broadcast-studio` (`.git` 존재, `main` = `origin/main` = `30bae50`, 미커밋 변경 24항목) |
| OneDrive 원본 | `30bae50`에서 변경 없음(작업 트리 깨끗). 읽기만 했고 수정·삭제하지 않음 |
| Phase 3 결과 | 핵심 기술 검증 승인(소유자). 제품 수준 안정성 의미 아님 — 기존 미검증 항목 유지 |
| O-11 | 정지 최대 약 30초를 알려진 제약으로 수용(D-32). 코드: 상태 정보에 `state_elapsed_s` 추가(UI가 "종료 중 N초" 표시 가능). Watchdog 보고 전용 유지, 강제 종료 없음 |
| O-12 | 진단 도구 다운로드 승인을 받았으나 **다운로드하지 않았다**. 프로세스 내부 진단으로 종류·발생 지점까지 확정할 수 있었기 때문(D-35). 관리자 권한 사용 없음 |

## 2. 진단 방법

| 도구 | 동작 원리 | 한계 |
|---|---|---|
| 핸들 스냅샷 (`diag_handles`) | 문서화된 `PssCaptureSnapshot`으로 자기 프로세스의 모든 핸들 종류·이름·스레드 정보를 찍고, 실험 전후를 비교. 남은 스레드 핸들은 `GetThreadDescription`으로 **스레드 이름**을 읽음(libobs `os_set_thread_name`이 `SetThreadDescription`을 호출) | 커널 핸들 추적(비공개 API, 클래스 32)은 켜졌지만 이 PC에서 생성 스택이 모두 비어 있어 사용하지 못함 |
| 할당 추적 (`diag_allocs`, `--track-allocs`) | obs.dll이 부르는 CRT `_aligned_malloc/_aligned_realloc/_aligned_free`의 import 주소를 **프로세스 메모리에서만** 바꿔 할당마다 호출 스택을 기록, `obs_shutdown` 뒤 남은 블록을 출력. DbgHelp + OBS 빌드의 PDB로 함수·줄 번호 확인 | 진단 실행 전용. libobs가 이미 DbgHelp를 초기화해 두므로 그 인스턴스를 재사용 |
| 실험 반복 (`--scenario handle-probe`) | 실험마다 워밍업 2회 → 스냅샷 → N회 반복 → 1.8초 대기 + destroy queue 비움 → 스냅샷 | 1.8초 뒤에도 정리되지 않은 것만 "남은 핸들"로 셈 |

웹 비유: 서버 프로세스의 열린 파일·소켓 목록(`lsof`)을 요청 전후로 비교하고, 남은 것의 "소유 워커 이름"으로 범인을 찾은 것.

## 3. 핸들 증가 원인 (O-12) ✅ 원인 확정 — OBS 내부

### 3-1. 실험 결과 (`diag-handle-probe`, 반복 20회 / 이름 확인 `diag-handle-probe-4`, 반복 10회)

| 실험 | 반복당 남은 핸들 | 종류 |
|---|---|---|
| E0 대조(아무것도 안 함) | 0 | — |
| E1 우리 작업 스레드(`SerialWorker`) 생성·실행·join | 0 | — |
| E2 service 생성·해제 | 0 | — |
| E3 output 생성·해제 | 0 | — |
| E4 인코더 쌍 생성·해제(시작 안 함) | 0 | — |
| E5 output+service+encoder 연결, 시그널 연결, 시작 안 함 | 0 | — |
| E6 `OutputSession` 추가·제거(작업 스레드 포함) | 0 | — |
| **E7 단일 출력: 시작 → 1초 송출 → 정지** | **+2.0** | Thread 1 + Event 1. 스레드 이름 **`rtmp-stream: send_thread`**, 10/10 이미 종료된 스레드 |
| E8 단일 출력: 시작 실패(서버 없음) → Failed | 0 | — |
| **E9 두 출력, 인코더 공유: 시작 → 1초 → 둘 다 정지** | **+5.5~5.7** | `send_thread` 2개분(19/20) + **이름 없는 종료된 스레드 1개/반복** + 이벤트. 그 외 Section·Semaphore·Timer 각 1개(반복과 무관한 1회성) |
| E10 단일 출력: Streaming 직후 즉시 정지 | +2.0 | E7과 같음 |
| libobs 초기화 → 종료 (`idle --handle-lifetime`) | 1회 +227 | 로드된 DLL·COM·스레드풀의 1회성 자원(종료된 스레드 아님, 반복 증가 아님) |

Phase 3에서 관찰한 "시작·정지 1회당 약 2.8~3.5개"는 출력 1개당 2개(`send_thread`) + 공유·독립 구성에 따라 추가되는 1~2개로 설명된다.

### 3-2. 원인 (OBS 33.0.3 소스 대조)

w32-pthreads의 스레드 1개는 **스레드 핸들 + cancelEvent(이벤트) 2개 핸들**을 가지며, `pthread_join` 또는 detach된 스레드의 종료 시에만 닫힌다(`deps/w32-pthreads/ptw32_threadDestroy.c`). 남은 핸들 = Thread 1 + Event 1과 정확히 일치한다.

1. **`rtmp-stream: send_thread`** (`plugins/obs-outputs/rtmp-stream.c`)
   - 사용자 정지에서는 `send_thread`가 스스로 detach하지 않는다(`if (!stopping(stream)) pthread_detach(...)`). 나중에 누군가 join해 줄 것을 기대한다.
   - 그런데 스레드 끝에서 `os_event_reset(stream->stop_event)`를 하므로 `stopping()`이 거짓이 된다.
   - `rtmp_stream_destroy`는 `if (stopping(stream) && !connecting(stream)) pthread_join(send_thread)` 조건이라 join하지 않는다. `active`도 이미 거짓이라 두 번째 join 경로도 타지 않는다.
   - 결과: 정상 정지 1회마다 join도 detach도 안 된 스레드 1개.
2. **이름 없는 스레드 (추정: `end_data_capture_thread`, `libobs/obs-output.c`)**
   - 이 스레드는 끝에서 `end_data_capture_thread_active = false`로 바꾸고, `obs_output_destroy`는 그 값이 참일 때만 join한다. 스레드가 destroy보다 먼저 끝나면 정리되지 않는다.
   - 공유 인코더에서 **마지막이 아닌 출력**의 정지는 인코더를 멈추지 않으므로 이 스레드가 빨리 끝나 경합에서 진다 → E9에서만 반복당 1개. 마지막 출력은 인코더 정지로 오래 걸려 join된다.
   - 스레드 이름이 없어 이름으로 확정하지 못했다(같은 시작 주소의 다른 pthread일 가능성을 배제하지 못함). 다만 패턴(공유 2출력에서만 반복당 1개)과 코드가 일치한다.
3. 업스트림: OBS master(2026-12-05 조회, raw.githubusercontent.com)에도 `send_thread` 끝부분과 `rtmp_stream_destroy`의 join 조건이 같은 코드로 남아 있다(직접 확인한 원문 범위). `end_data_capture_thread` 쪽은 조회 도구의 요약으로만 같다고 보고됨(원문 확인 못 함). 관련 수정 커밋 제목은 찾지 못했다.

### 3-3. 우리 코드에서 할 수 있는 것과 한 것

- 우리 코드(작업 스레드, 세션, 인코더 관리, 실패 경로)는 0개로 **누수 없음**을 실측했다(E1~E6, E8).
- OBS가 소유한 스레드 핸들을 우리가 찾아 닫는 우회는 하지 않았다: pthread 내부 구조를 깨고, 나중에 OBS가 같은 핸들을 닫으면 이중 해제가 된다(D-33, 강제 해제 금지 원칙).
- output 객체를 재사용해도 `stopping()` 조건 때문에 해결되지 않는다(코드 분석).
- 영향(추정): 정지 1회당 핸들 2~4개 + 종료된 스레드의 커널 객체·pthread 관리 구조체. 1,000회 시작·정지 시 약 2,000~4,000 핸들. 60분 송출처럼 시작·정지가 없는 동안에는 늘지 않는다(Phase 3 §12).
- 대응 선택지: 수용(현재) / 업스트림 이슈·PR / 로컬 패치(원본 수정 승인 필요) → O-13.

## 4. 시작 직후 연결 종료 시 할당 누수 ✅ 원인 확정 — OBS 내부

### 4-1. 재현

| 조건 | 결과 |
|---|---|
| 서버 A를 Streaming 0.26초 후 종료(`exit-fault`, 서버만 종료) — Phase 3 3회 + Phase 3.1 4회 | **7/7** `bnum_allocs=1`, `Total frames output: 1`, `WriteN, RTMP send error 10054` |
| 사용자 정지를 Streaming 300 ms 후 요청(`early-disconnect --repeat 3`) | 0 (3회) |
| 서버 종료를 3초 뒤에 (Phase 3) | 0 |

### 4-2. 할당 위치 (`diag-early-kill-4`, 심볼 적용)

```
1 block, 19,844 bytes (실행마다 19,025~20,164 bytes = 첫 키프레임 크기)
 #0 obs.dll!bmalloc (bmem.c:110)
 #1 obs.dll!darray_ensure_capacity (darray.h:108)
 #3 obs.dll!array_output_write (array-serializer.c:35)
 #4 obs.dll!serialize_avc_data (obs-avc.c:85)
 #5 obs.dll!obs_parse_avc_packet (obs-avc.c:101)
 #6 obs-outputs.dll!rtmp_stream_data (rtmp-stream.c:1879)
 #7 obs.dll!send_interleaved (obs-output.c:1757)
 #9 obs.dll!send_first_video_packet (obs-encoder.c:1342)
 #11 obs.dll!gpu_encode_thread (obs-video-gpu-encode.c:194)
```

### 4-3. 원인

- `rtmp_stream_data`가 첫 영상 패킷(키프레임)을 FLV용으로 복사해 큐에 넣는다(위 스택).
- `send_thread`는 큐에서 패킷을 꺼낸 뒤 처음이면 `send_headers()`를 보낸다. 서버가 이미 끊었으면 **헤더 전송이 실패하고 `break`** — 이때 꺼내 둔 패킷을 해제하지 않는다. 같은 모양으로 `send_packet()`도 `handle_socket_read()` 실패 시 패킷 해제 전에 `return -1` 한다.
- 스레드 끝의 `free_packets()`는 큐에 **남은** 패킷만 해제하므로, 이미 꺼낸 1개가 남는다.
- 정상 송출 중 끊김은 `RTMP_Write` 이후(해제 후) 실패하므로 누수가 없다 → "시작 직후(헤더 전송 시점)"에만 생긴다.
- 업스트림 master에도 두 경로가 같은 코드로 남아 있다(원문 확인 범위).

### 4-4. 검토한 다른 가능성 (요청 항목)

| 가능성 | 판정 |
|---|---|
| 초기화 도중 종료 경쟁 / 비동기 종료 | 아님: 사용자 정지 300 ms 조건은 0, 서버 측 끊김에서만 발생 |
| Output·Service 참조, Encoder 참조 | 아님: 남은 블록은 참조 카운트 객체가 아니라 패킷 데이터 버퍼 1개 |
| 이벤트 콜백 생명주기, 이전 세대 이벤트 | 아님: 할당 스택이 인코더 스레드 → obs-outputs 데이터 경로 |
| destroy queue, 재연결 작업 | 아님: destroy queue 대기 후에도 남고, 할당은 재연결 이전(첫 패킷) |

최소 재현 시나리오: RTMP 출력 시작 → 서버가 publish를 수락한 직후(첫 패킷 전송 전) 연결을 끊는다 → 출력 종료 → `obs_shutdown` 후 `bnum_allocs=1`. 하네스: `run-ms-tests.ps1 -Only exit-fault`와 같은 절차에서 `READY` 즉시 서버 A 종료(블랙홀 없이도 재현).

우리 코드 수정: 없음(D-34). 영향: 이런 끊김 1회당 키프레임 1개(약 20 KB, 비트레이트에 비례).

## 5. 직접 실행 환경 ✅ (실제 실행)

위치: **`I:\build\broadcast-studio\preview`** (생성: `scripts\stage-preview.ps1 -Dest <폴더>`)

| 파일 | 내용 |
|---|---|
| `Launch.cmd` | `libobs-host --scenario view`: 움직이는 테스트 패턴 미리보기, 창 크기 변경 가능, 창을 닫을 때까지 유지 |
| `Launch-Multistream.cmd` | 로컬 서버 3대(127.0.0.1:1935/1936/1937) 시작 → `multistream-host --scenario interactive --preview --panel`. **자동 송출 없음**. 종료 시 서버도 정지 |
| `Stop-Test-Servers.cmd` | 이 폴더가 띄운 서버만(`servers\pids.txt` + 실행 파일 경로 확인) 정지 |
| `Server-Status.cmd` | 각 서버가 받은 경로·트랙·데이터 양(MediaMTX API) |
| `Watch-Stream.cmd` | 서버가 받은 스트림을 ffplay로 재생 |
| `README.md` | 직접 실행 안내 |

- 런타임: 최소 런타임 구성을 **NTFS 하드 링크**로 만들었다(`fsutil hardlink list`로 OBS rundir 파일과 같은 파일임을 확인). 목록상 203 MB지만 추가 디스크 사용은 거의 없다. 858 MB 전체 런타임은 복제하지 않았다. 실행 파일 2개만 복사본.
- 작업 디렉터리: 런처가 `runtime\bin\64bit`로 이동한 뒤 **전체 경로로** 실행한다. 1차 실패: 이 세션의 셸에서는 현재 폴더 실행 파일 검색이 꺼져 있어(`NoDefaultCurrentDirectoryInExePath`) `'libobs-host.exe' 인식 불가` → 전체 경로로 수정 후 정상.
- 제어 창(`control_panel.*`, 기술 검증용 최소 UI): Start/Stop A·B·C, Start/Stop all, Log STATS, Quit 버튼과 1초 갱신 표(상태, 상태 경과 시간, 송출 시간, kbps, 드롭, 재연결, 영상 인코더 이름·현재 공유 여부, 오디오 공유 여부, 마지막 오류). 버튼은 콘솔 명령과 같은 경로(이벤트 큐 → 메인 스레드)로 처리된다.
- 콘솔에서 사람이 입력하다가 버튼으로 종료하는 경우를 위해, 종료 시 콘솔 입력 버퍼에 Enter 1회를 넣어 입력 스레드가 `getline`에서 빠져나오게 했다(파이프 입력 방식은 Phase 3 §12-1 그대로).
- 테스트 패턴 텍스트가 기본 글꼴 크기(256)로 화면 밖으로 넘쳐 72로 지정(시각 요소만 변경, Phase 2 회귀 §7).

## 6. 실제 실행 스크린샷 ✅

위치: **`I:\build\broadcast-studio\preview\screenshots`**. 바탕화면 전체가 아니라 **우리 프로그램 창만** `PrintWindow`로 캡처했다(개인 화면 노출 없음). 런처를 실제로 실행하고, 버튼은 창에 클릭과 같은 `WM_COMMAND`를 보내 눌렀다(마우스로 직접 누른 것은 아님).

| 파일 | 내용 |
|---|---|
| `01-launch-preview.png` | `Launch.cmd` 미리보기 창(테스트 패턴, `t=5.0 s`) |
| `02-launch-preview-resized.png` | 1400×560으로 크기 변경 → 비율 유지 + 여백 |
| `03-launch-console-clean-exit.png` | 창을 닫은 뒤 콘솔: `RESULT ok scenario=view bnum_allocs=0`, `exit code 0` |
| `10-ms-panel-idle-nothing-streaming.png` | 멀티 송출 제어 창 시작 직후(모두 Idle, 자동 송출 없음) |
| `11-ms-panel-A-B-C-streaming.png` | Start all → A·B·C Streaming, A·B가 `ms_video_1` 공유(yes), C는 `ms_video_3`(no), 오디오 공유 |
| `11b-ms-panel-stop-A-only-B-C-continue.png` | Stop A → A Idle, B·C Streaming 유지 |
| `12-ms-preview-window.png` | 멀티 송출 프로그램의 미리보기 창 |
| `13-frame-received-by-server-A/B/C.png` | **서버가 실제로 받은 스트림**에서 ffmpeg로 뽑은 프레임(창 캡처 아님) |
| `13-server-status.txt` | 서버별 수신 경로·트랙(H264, MPEG-4 Audio)·데이터 양 |
| `14-ms-panel-server-A-down-A-reconnecting.png` | 서버 A 프로세스 종료 → A만 Reconnecting(재연결 1), B·C Streaming |
| `15-ms-panel-after-stop-all.png` | Stop all → 모두 Idle |
| `16-ms-console-clean-exit.png` | Quit 후 콘솔: `RESULT ok scenario=interactive bnum_allocs=0`, 테스트 서버 자동 정지 |

ffplay 창(`Watch-Stream.cmd`)은 GPU 렌더링이라 `PrintWindow`로 검게 찍혀 스크린샷에서 제외했다. 같은 확인을 서버 수신 프레임 추출(13번)로 대신했다. `Watch-Stream.cmd` 자체는 실행되어 창이 열리는 것까지 확인.

## 7. 회귀 테스트 (실제 실행, 로컬 서버 = 모의 환경)

변경(통계 구조체 분리, 대화형 제어 창, 테스트 패턴 글꼴, `view` 시나리오, 진단 코드) 후 2026-12-05 20:21~20:38 전체 실행. 원문 `I:\test-media\phase3_1\regression.txt`, 재실행 `regression-rerun.txt`.

| 묶음 | 결과 |
|---|---|
| Phase 3 `run-ms-tests.ps1` 12종 | shared·independent·individual·add-remove·outage·blackhole·blackhole-force·stall·partial·races·sessions ✅ `RESULT ok`, `bnum_allocs=0`, 재수신 전부 `gaps>500ms=0`, `decode_errors=0`(outage 중 B 88초 연속, stall 중 B 58초). 공유 시 A·B 재수신 패킷 수 동일, 독립 B 1280x720. 블랙홀 정지 26.4초(⚠ D-32), 세션 한도 8/13 |
| exit-fault | ❌ 1차 `RESULT fail` → **하네스 결함 2건 발견·수정** 후 ✅ 2/2 `RESULT ok`(정지 28.0초). `bnum_allocs=1`은 §4의 알려진 OBS 누수(서버가 연결 직후 끊김)가 재현된 것 |
| cycle-all 공유 20회 | ✅ 20/20, 관리 인코더 0, 핸들 1,335 → 1,416(반복당 약 4 = 출력 2개 × `send_thread` 2 + α, §3과 일치) |
| interactive (파이프 입력) | ✅ 명령 순서 처리, 송출 중 대상 `start` 거절, `quit` 후 종료, `RESULT ok bnum_allocs=0` |
| Phase 2 init / preview(+캡처) / NVENC 1080p60 녹화 / 브라우저 소스 녹화(전체 런타임) | ✅ 모두 `RESULT ok bnum_allocs=0`. 녹화 독립 검증: h264 High 1920x1080 60fps 721프레임, 디코딩 오류 0, 오디오 구간 최대 −12.0 / −24.0 / −91.0 dB(Phase 1·2 기대값과 같음) |
| Phase 2 `run-stream-tests.ps1` | ✅ stream(재수신 1920x1080, 디코딩 오류 0) / outage(재연결 전후 재수신) / stop-recon / blackhole(정지 23.3초) / stream-fail 3회 |
| Phase 2 `run-soak.ps1 -Count 3` | ✅ init 3, sources-exit 3, churn50 1, stream 반복 — 전부 `bnum_allocs=0`, 남은 프로세스 0 |
| 직접 실행 (§5·§6) | ✅ `Launch.cmd` 1회, `Launch-Multistream.cmd` 3회 — 모두 `RESULT ok bnum_allocs=0`, 종료 후 `mediamtx`·Host 프로세스 0 |

### 7-1. 하네스 결함 (테스트 도구 쪽, 엔진 문제 아님)

1. **이전 로그로 READY 오인**: `Wait-Ready`가 같은 이름의 이전 실행 로그에서 `READY`를 읽어, 새 Host가 로그를 열기 전에 장애를 주입했다(서버 A 종료 + 1935에 블랙홀) → A의 **첫 연결**이 블랙홀에 걸려 `Streaming` 대기 실패. 확인: 실패 중 1935 리스너가 `python`(블랙홀)이었고 MediaMTX 로그에 A 연결 없음. 수정: `Start-MsHost`가 시작 전에 이전 로그 삭제.
2. **블랙홀·프록시가 남음**: `py` 런처로 띄운 도우미를 `Stop-Process`로 끄면 런처만 죽고 자식 `python.exe`는 수명(최대 200초)까지 남는다. 블랙홀은 `SO_REUSEADDR`로 1935를 함께 잡을 수 있어 다음 시험을 오염시킬 수 있다. 수정: `Stop-Tree`(`taskkill /T`)로 프로세스 트리 종료(`run-ms-tests.ps1`, `run-stream-tests.ps1`).

Phase 3 원래 기록의 exit-fault 결과는 해당 실행 때 로그 파일이 새로 만들어져 이 경합을 타지 않은 것으로 본다(추정).

## 8. Git·SourceTree 경로 전환

| 확인 | 결과 |
|---|---|
| `.git` | `I:\projects\broadcast-studio\.git` 존재, OneDrive 사본과 별개 디렉터리 |
| 브랜치 / HEAD | `main` / `30bae50` |
| origin | `https://github.com/wsxqead/broadcast-studio.git` (OneDrive 사본과 같음) |
| origin/main 관계 | `main...origin/main` 앞섬·뒤처짐 없음. `ls-remote` 원격 `main` = `30bae50` |
| 인증 | `credential.helper=manager`(Git Credential Manager). `ls-remote` 성공. 인증 정보는 보지도 바꾸지도 않음 |
| 작업 파일 보존 | 수정 9개 + 새 파일(프로토타입·스크립트·하네스·문서) 모두 I:에 있음. OneDrive 사본은 `30bae50` 그대로(Phase 1~3 변경 없음) |
| `.gitignore` | `CMakeUserPresets.json`, `tests/harness/local.env.ps1`만 ignored로 잡힘. `_reference` 소스·빌드 산출물은 저장소 밖(I:\references, I:\build) |
| SourceTree | 3.4.18 실행 중. 북마크에 `broadcast-studio` → OneDrive 경로, **`broadcast-studio(1)` → `I:\projects\broadcast-studio`가 이미 등록됨**(2026-12-05 19:54 갱신). 다른 북마크 29개는 건드리지 않음 |

SourceTree 설정 파일(`%LOCALAPPDATA%\Atlassian\SourceTree\bookmarks.xml`)은 SourceTree가 실행 중이면 종료 시 덮어쓰므로 **직접 편집하지 않았다.** 사용자 작업(선택, 지원되는 UI 방법):

1. SourceTree 저장소 목록(Local 탭)에서 `broadcast-studio(1)`을 열어 경로가 `I:\projects\broadcast-studio`인지, "File Status"에 Phase 1~3 변경이 보이는지, "History"에 `30bae50`·`e197b74`가 있는지 확인한다.
2. 혼동을 막으려면 OneDrive 쪽 `broadcast-studio` 북마크를 우클릭 → **Remove**(목록에서만 지움, 파일·`.git`은 그대로). 또는 우클릭 → **Rename**으로 `broadcast-studio (OneDrive backup)`처럼 바꾼다.
3. `broadcast-studio(1)`을 우클릭 → **Rename** → `broadcast-studio`.
4. VS Code: `File > Open Folder` → `I:\projects\broadcast-studio`. 최근 항목의 OneDrive 경로는 쓰지 않는다. Claude Code 세션도 이 폴더에서 연다(CLAUDE.md §8에 명시).

git init·재복제·`.git` 변경·인증 변경·스테이징·커밋·push 모두 하지 않았다.

## 9. 공개 저장소 검사와 커밋 구성안

### 9-1. 검사 결과 (커밋 대상 = 추적 중 수정 9 + 새 파일 84, `.gitattributes` 포함)

| 항목 | 결과 |
|---|---|
| 외부 바이너리 | 없음(모두 텍스트, 200 KB 초과 파일 없음) |
| 대용량 테스트 자료 | 없음(녹화·로그·자산은 `I:\test-media`, 미리보기 폴더는 `I:\build`) |
| 개인 절대 경로 | 계정 이름이 들어간 경로 없음. `I:\...`, `C:\Program Files...` 같은 드라이브 경로는 문서에 있음(계정 정보 아님) |
| 계정 이름·이메일 | GitHub 사용자명은 원격 URL(이미 공개)로만 등장. `docs/19`에 적혀 있던 Git 작성자 이메일 값은 **이번에 삭제**(일반 표현으로 교체) |
| 인증정보·키 | 없음. 스트림 키는 가짜 테스트 값(`bs-ms-*`, `bs-host-a`, `bs-test-a`)만 |
| 회사 내부 정보 | 없음(FLEXTV는 지원 플랫폼 이름으로만, 회사 규칙 문구만) |
| 외부 코드 | 없음. OBS 헤더는 빌드 시 include만 하고 저장소에 복사하지 않음. 진단 코드의 NT 구조체 정의는 공개 자료 기반 직접 작성. MediaMTX·FFmpeg는 실행만 |
| 라이선스 | 저장소에 LICENSE 없음(소유자 결정 사항, L-1 미확정). 공개 저장소에 LICENSE가 없으면 기본적으로 저작권자 권리 유보 상태로 해석된다(법률 검토 아님) |
| Git 제외 | `CMakeUserPresets.json`, `tests/harness/local.env.ps1`(개인 경로) 정상 제외 |
| 재현성 | 빌드에는 OBS 33.0.3 빌드 트리가 필요(가이드 [13](13-windows-build-guide.md)). 경로는 예시 파일로 제공 |

추가 확인이 필요한 것(소유자 판단): 문서에 남은 드라이브 경로(`I:\...`)와 이 PC의 하드웨어 사양(`docs/08`)을 공개해도 되는지.

### 9-2. 권장 커밋 구성 (아직 스테이징·커밋하지 않음)

중간 커밋도 빌드가 깨지지 않도록 루트 `CMakeLists.txt`는 두 프로토타입이 들어가는 커밋에 함께 넣는다.

| 순서 | 파일 | 메시지(안) |
|---|---|---|
| 1 | `.gitignore`, `.gitattributes`, `CMakePresets.json`, `CMakeUserPresets.example.json`, `scripts/build-host.ps1`, `scripts/stage-host-runtime.ps1`, `scripts/stage-minimal-runtime.ps1`, `tests/harness/**` | `chore: PoC 빌드 프리셋과 로컬 검증 하네스 추가 (Phase 1~3)` |
| 2 | `CMakeLists.txt`, `prototypes/libobs-host/**`, `prototypes/multistream-host/**` | `feat(prototype): libobs-host(Phase 2)·multistream-host(Phase 3) 기술 검증 PoC와 Phase 3.1 진단·제어 창` |
| 3 | `scripts/stage-preview.ps1`, `scripts/preview/**` | `feat(preview): 더블클릭 실행 폴더 생성 스크립트와 런처 (Phase 3.1)` |
| 4 | `CLAUDE.md`, `README.md`, `docs/**` | `docs: Phase 1~3.1 실행 기록, 엔진 설계, 결정 기록, 제품 구조 검토` |

한 번에 보존하려면 위 4개를 하나로 합쳐 `feat: Phase 1~3.1 기술 검증 코드·하네스·문서 체크포인트`도 가능하다. 커밋 전 `git status`로 ignored 파일이 섞이지 않았는지 다시 확인한다.

## 10. 남은 문제·미검증

| 항목 | 상태 |
|---|---|
| 정지 최대 약 30초 | ⚠ 수용(D-32) |
| 송출 정지마다 OBS 내부 스레드 핸들 잔류 | ⚠ 원인 확정, 미수정(O-13) |
| 연결 직후 끊김 시 키프레임 1개 미해제 | ⚠ 원인 확정, 미수정(O-13) |
| 이름 없는 잔류 스레드 = `end_data_capture_thread` | (추정) 이름이 없어 확정 못 함 |
| 커널 핸들 추적의 생성 스택 | ⚪ 이 PC에서 빈 스택 — 사용 못 함 |
| 사람이 직접 마우스로 버튼 클릭·콘솔 입력 | ⚪ 버튼은 `WM_COMMAND`, 콘솔은 파이프로만 확인. 소유자 직접 확인 필요 |
| 다른 DPI(125%·150%) 모니터에서 제어 창 배치 | ⚪ 코드상 DPI 배율 적용, 이 PC 100%에서만 확인 |
| Phase 3 미검증 항목(실제 플랫폼, 60분 초과, 오디오 장치, 다른 GPU 등) | ⚪ 그대로 |
