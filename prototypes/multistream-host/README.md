# multistream-host (Phase 3 기술 검증용 프로토타입)

> **제품 코드가 아니다.** 하나의 libobs 장면을 여러 RTMP 대상으로 동시에 송출하면서, 대상별 독립 제어·인코더 공유·장애 격리·안전한 종료가 가능한지 검증하는 PoC다. 설계 해설은 [docs/20-multistream-engine.md](../../docs/20-multistream-engine.md), 결과는 [docs/19-phase3-execution-log.md](../../docs/19-phase3-execution-log.md).

## 구성

| 파일 | 역할 |
|---|---|
| `core/encoder/encoder_manager.*` (Phase 4에 `core/`로 이동) | `EncoderProfile`(공유 판단 키) + `EncoderManager`(인코더 생성·공유·사용자 추적·해제) |
| `core/output/output_session.*` | `Destination`(대상 설정) + `OutputSession`(대상 1개의 세션·상태 머신·통계·Watchdog, 전용 작업 스레드) |
| `core/output/serial_worker.*` | 대상별 직렬 작업 스레드 (start/stop/release가 같은 대상 안에서 순서대로 실행) |
| `core/multistream/multistream_controller.*` | 대상 등록·제거, 전체 시작/종료, 이벤트 분배 |
| `src/main.cpp` | 시나리오 실행기 + 대화형 콘솔 |
| (공용) `libobs-host-common` + `bs_core` | 테스트 장면·Win32 미리보기 창(libobs-host) + 엔진 계층(`core/`: 로그, libobs 런타임, 이벤트 큐, 인코더, 출력, 멀티 송출) |

## 빌드·런타임

저장소 루트에서 (최초 1회 `CMakeUserPresets.json`, `tests/harness/local.env.ps1` 준비 — [libobs-host README](../libobs-host/README.md) 참고):

```powershell
.\scripts\build-host.ps1 -Cmake <cmake.exe> -ObsRundir <OBS빌드>\rundir\RelWithDebInfo -RuntimeDest <런타임>
# 또는 Qt·브라우저 없는 최소 런타임(약 203 MB)
.\scripts\stage-minimal-runtime.ps1 -ObsRundir <...> -HostExe <...>\libobs-host.exe,<...>\multistream-host.exe -Dest <런타임>
```

실행 파일: `<binaryDir>\prototypes\multistream-host\RelWithDebInfo\multistream-host.exe` → 런타임의 `bin\64bit\`에 배치되어야 실행된다(작업 디렉터리 기준 상대 경로로 플러그인을 찾음).

## 로컬 송출 서버

모든 서버는 127.0.0.1에만 열린다. 테스트 스크립트가 자동으로 띄우고 끈다.

| 서버 | RTMP | API | 대상 |
|---|---|---|---|
| A | 127.0.0.1:1935 | 127.0.0.1:9997 | `rtmp://127.0.0.1:1935/live`, 키 `bs-ms-A` |
| B | 127.0.0.1:1936 | 127.0.0.1:9987 | `.../1936/live`, `bs-ms-B` |
| C | 127.0.0.1:1937 | 127.0.0.1:9977 | `.../1937/live`, `bs-ms-C` |

수동으로 띄우려면: `. tests\harness\harness-env.ps1; Start-TestServer -Index 0` (1, 2도 동일). 종료는 해당 `mediamtx.exe` 프로세스 종료.

## 시나리오

```powershell
cd <런타임>\bin\64bit
.\multistream-host.exe --scenario shared --assets <BS_TEST_ROOT>/assets --log <경로>.log
```

| 시나리오 | 내용 |
|---|---|
| `shared` | A·B 같은 프로필 → 같은 영상·오디오 인코더 공유 |
| `independent` | A 1080p60 6000k, B 기본 720p30 3000k(`--b-width/--b-height/--b-divisor/--b-bitrate/--b-kind/--b-cpu-scale`) |
| `individual` | 공유 인코더에서 A/B 개별 정지·재시작 (`--repeat N`) |
| `cycle-all` | 전체 시작·종료 반복 (`--repeat N`) |
| `add-remove` | 송출 중 C 추가·제거 반복 (공유/독립 번갈아) |
| `outage` | 서버 장애 관찰(스크립트가 서버를 끄고 켬) |
| `blackhole` | A 재연결이 응답 없는 서버에 걸린 상태에서 A 정지 + B/C 제어 (`--force-stop`으로 A에 force_stop) |
| `stall` | A가 TCP 프록시를 거치고 프록시가 연결을 얼림 |
| `partial` | 한 대상이 도달 불가인 상태에서 start_all |
| `races` | 시작 직후 정지, 중복 요청, 정지 중 재시작, Failed→Starting |
| `exit-fault` | A가 재연결에 걸린 상태에서 전체 종료 |
| `endurance` | A·B 공유 + C 독립 장시간 (`--minutes N`) |
| `sessions` | 독립 NVENC 인코더를 늘려 세션 한도 확인 (`--sessions N`) |
| `interactive` | 콘솔 명령으로 직접 제어 (아래) |
| `interactive --panel` | 위와 같고 Win32 제어 창(버튼 + 1초 갱신 상태 표)을 함께 띄운다. 미리보기 폴더의 `Launch-Multistream.cmd`가 사용 (Phase 3.1) |
| `idle` | libobs 초기화 → 테스트 장면 → 종료만 (`--duration` 초). 진단 기준선 |
| `early-disconnect` | A가 Streaming이 된 뒤 `--early-stop-ms`(기본 300) 후 정지, `--repeat N` |
| `handle-probe` | **진단**(Phase 3.1, O-12): 실험 E0~E10을 반복하며 남는 핸들 종류·스레드 이름을 기록 (`--repeat N`, `--experiments E7,E9`) |

## 직접 확인 (interactive)

가장 쉬운 방법은 미리보기 폴더다: `scripts\stage-preview.ps1 -Dest <폴더>`로 만든 뒤 `Launch-Multistream.cmd`를 더블클릭(서버 3대 + 미리보기 + 제어 창, [scripts/preview/README.md](../../scripts/preview/README.md)). 아래는 수동 방법이다.

```powershell
. tests\harness\harness-env.ps1; $s = 0,1,2 | ForEach-Object { Start-TestServer -Index $_ }
cd <런타임>\bin\64bit
.\multistream-host.exe --scenario interactive --preview --assets <BS_TEST_ROOT>/assets
```

콘솔에 `start A`, `start B`, `start-all`, `stop A`, `stop-all`, `status`, `quit`을 입력한다. 미리보기 창에는 움직이는 테스트 패턴이 보이고, 콘솔에 상태 전이(`state A#1: Connecting -> Streaming`)와 10초마다 상태 요약이 찍힌다. 장애를 보려면 다른 PowerShell에서 서버 하나를 종료한다(`Stop-Process -Id $s[0].Id`) → A만 `Reconnecting`, B·C는 `Streaming` 유지. 수신 확인: `ffplay rtmp://127.0.0.1:1936/live/bs-ms-B`.

종료: `quit` 입력 후 서버 종료(`$s | Stop-Process`).

## 테스트 스크립트

[tests/harness/README.md](../../tests/harness/README.md)의 multistream 절 참고. 로그는 `<BS_TEST_ROOT>\host-runs\<이름>.log`, 재수신 파일과 분석은 `<BS_TEST_ROOT>\ms-runs\`.

## 진단 옵션 (Phase 3.1, 제품 기능 아님)

| 옵션 | 내용 |
|---|---|
| `--track-allocs` | obs.dll의 `_aligned_malloc/_aligned_realloc/_aligned_free` import를 **메모리에서만** 가로채 할당 호출 스택을 기록하고, `obs_shutdown` 뒤 남은 블록을 스택별로 출력. 심볼은 `_NT_SYMBOL_PATH`에 OBS rundir(`bin\64bit`, `core\obs-outputs`)를 주면 함수·줄 번호까지 나온다 |
| `--handle-lifetime` | 프로세스 시작 → `obs_shutdown` 후의 핸들 차이를 종류별로 출력 |

코드: `src/diag_handles.*`(PssCaptureSnapshot + 스레드 이름, 커널 핸들 추적은 이 PC에서 스택이 비어 사용하지 못함), `src/diag_allocs.*`, `src/diag_symbols.*`(DbgHelp). 결과는 [docs/21-phase3_1-execution-log.md](../../docs/21-phase3_1-execution-log.md).

## 상태 정보 (`OutputSession::stats()`)

`STATS` JSON과 제어 창 표는 같은 `Stats` 구조체에서 나온다. Phase 3.1에서 `state_elapsed_s`(현재 상태에 머문 시간)를 추가했다 — 정지가 오래 걸릴 때(최대 약 30초, D-32) UI가 "종료 중 N초"를 표시하기 위한 값이다. 제어 창의 공유 표시는 "지금 이 인코더를 쓰는 대상이 2개 이상인가"로 계산한다.
