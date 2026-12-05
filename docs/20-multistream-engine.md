# 20. 멀티 송출 엔진 설계 — 구조, 인코더 공유, 상태, 스레드, 장애 격리

> Phase 4 (2026-12-05): 이 문서가 설명하는 엔진 코드(`event_queue`, `host_log`, `obs_runtime`, `encoder_manager`, `output_session`, `serial_worker`, `multistream_controller`)는 `prototypes/`에서 `core/`(정적 라이브러리 `bs_core`)로 옮겨졌다. 내용은 그대로 유효하다([22](22-product-structure-review.md) §6).

- 작성일: 2026-12-05 (Phase 3)
- 대상 코드: `prototypes/multistream-host/` (PoC). 실제 검증 결과: [19](19-phase3-execution-log.md)
- 표기: ✅ Phase 3에서 실측 / 💡 설계 판단 / ⚠ 제약 / ❓ 미확인

## 1. 한눈에 보기

```text
메인 스레드 ───────────────────────────────────────────────────────────────
  MultistreamController            (대상 등록·제거, start_all/stop_all, 이벤트 분배, tick)
    ├─ OutputSession "A" ──┐       (상태 머신·통계·Watchdog — 메인 스레드에서만 변경)
    ├─ OutputSession "B" ──┼── SerialWorker 스레드 (대상마다 1개: obs_output_start/stop/해제)
    └─ OutputSession "C" ──┘
  EncoderManager                   (프로필 키로 인코더 생성·공유, 사용자 추적)
  EventQueue  ◀── libobs 시그널 콜백(여러 내부 스레드) + 작업 스레드의 host.* 이벤트
```

💡 웹 비유: `OutputSession`은 대상마다 하나씩 있는 "작업 큐가 붙은 API 클라이언트", `EventQueue`는 Redux store로 들어가는 action 큐, 메인 스레드는 reducer가 도는 단일 이벤트 루프다.

## 2. 도메인 개념

| 개념 | 구현 | 담는 것 |
|---|---|---|
| Output Destination | `struct Destination` | id, 표시 이름, 서버 URL, **스트림 키(로그 금지)**, `EncoderProfile`, 재연결 정책(횟수·간격), 활성화 여부 |
| Output Session | `OutputSession` + `SessionRuntime` | 세대 번호(generation), libobs output·service, 인코더 참조, 시그널 연결, 상태, 시작/정지 시각, 통계, 마지막 오류 |
| Encoder Profile | `struct EncoderProfile` | 인코더 종류, 크기, FPS 분주, 비트레이트, rate control, keyint, preset, GPU/CPU 스케일, 오디오 코덱·비트레이트·트랙 |
| Encoder Manager | `EncoderManager` | 키별 인코더, 사용자(대상) 집합, 생성 실패 처리 |
| Output Manager | `OutputSession`(대상별) | 개별 시작·종료, 상태, 재연결, 통계, 자원 정리 |
| Multistream Controller | `MultistreamController` | 전체 시작·종료, 추가·제거, 결과 집계 |

💡 개념은 분리했지만 클래스는 필요한 만큼만 만들었다(Output Manager = 대상별 `OutputSession`).

### 세대(generation) — 늦게 도착한 이벤트 차단

같은 대상을 다시 시작하면 **새 libobs output 객체**와 새 세대 번호를 만든다. 시그널 바인딩에 세대를 넣어 두고, 현재 세대와 다르면 "stale event dropped"로 버린다. 정리 후 같은 세대의 이벤트는 "late event ignored". ✅ 실측에서 정리 직후 `deactivate`가 늦게 도착하는 경우가 확인되었고 상태를 오염시키지 않았다.

## 3. 인코더 공유

### 공유 조건 (✅ 구현)

영상과 오디오를 **각각** 키로 비교한다.

- 영상 키: `종류 | 크기 | FPS분주 | 비트레이트 | rate control | keyint | preset | 스케일 방식`
- 오디오 키: `aac | 비트레이트 | 트랙`

비트레이트만 같다고 공유하지 않는다. 예: A 1080p60 6000k와 B 720p30 3000k는 영상은 따로, 오디오(AAC 160k)는 공유한다(✅ `audio_same=true`).

### libobs 동작 (✅ 소스 + 실측)

- 인코더는 출력마다 콜백을 하나씩 등록하고, **마지막 콜백이 빠질 때만** 정지·shutdown한다(`obs-encoder.c` `obs_encoder_stop`의 `last`).
- 실측
  - A 정지 후에도 공유 인코더가 `active=true, users=[B]`로 유지되고 B 재수신에 끊김이 없었다.
  - A를 재시작하면 같은 인코더에 다시 붙었다.
  - NVENC 세션은 공유 시 1개, 독립 인코더 2개일 때 2개였다.
- 출력 `stop` 신호 직후에도 인코더가 잠시 `active=true`로 남는다(인코더 정지가 비동기). 그래서 관리자 참조를 놓아도 세션 런타임이 참조를 쥐고 있다가 **작업 스레드에서 마지막으로 해제**한다. ✅ 모든 시나리오 `bnum_allocs=0`(예외는 §7).

### 참조의 두 종류

| 참조 | 누가 | 의미 |
|---|---|---|
| libobs 참조 | `SessionRuntime::video_encoder`(OBSEncoder), `EncoderManager::Entry::encoder` | 객체 수명. 0이 되면 libobs가 파괴 |
| 관리 장부 | `Entry::users` (대상 id 집합) | "누가 이 인코더를 원했나". 비면 관리자 항목 삭제 → 관리자의 libobs 참조만 해제 |

💡 직접 만든 사용자 수로 libobs 객체 수명을 추정하지 않는다. 실제 파괴는 libobs 참조가 결정한다.

### 대상별 해상도·FPS (✅ 실측, [19](19-phase3-execution-log.md) §4)

| 항목 | 방법 | 결과 |
|---|---|---|
| 비트레이트·preset·keyint | 인코더 설정 | ✅ |
| 해상도 (NVENC) | `obs_encoder_set_scaled_size` + **`obs_encoder_set_gpu_scale_type`(GPU 스케일)** | ✅ 1280x720 수신 |
| 해상도 (NVENC, CPU 스케일) | `set_scaled_size`만 | ❌ **스케일 미적용** — libobs가 비텍스처 인코더로 전환(`CPU scaling enabled, falling back to non-texture encoder`)한 뒤 서버가 1920x1080을 받음. 경고 외 오류 없음 |
| 해상도 (x264) | `set_scaled_size` (CPU 스케일) | ✅ |
| FPS | `obs_encoder_set_frame_rate_divisor` (정수 분주) | ✅ 60→30. ⚠ 60→25 같은 비정수 비율은 불가(캔버스 FPS의 약수만) |
| 서로 다른 캔버스(가로·세로) | `obs_view`/Canvas API 필요 | 이번 단계 제외 |

→ 💡 규칙: NVENC/HEVC는 해상도가 다르면 **항상 GPU 스케일**(`EncoderProfile::gpu_scale = true` 기본). 대상별 FPS는 캔버스 FPS의 약수만 제공한다(캔버스 60이면 60/30/20/15...).

### 세션 한도 (✅ 이 PC 실측)

GTX 1060 3GB, 드라이버 582.28: **독립 NVENC 인코더 8개까지 동시 동작**, 9번째부터 `NVENC Error: Too many concurrent sessions`로 그 대상만 Failed, 기존 8개는 송출 유지. NVIDIA 지원표(Phase 0 조회)의 "GeForce 12"와 다르다 → 하드코딩하지 않고 실패를 대상별 오류로 처리한다. 다른 GPU에 일반화하지 않는다.

## 4. 출력 상태 머신 (✅ 실측 전이)

```text
 start()        "starting"(start 호출 중 동기)      "start"
Idle ──▶ Starting ─────────▶ Connecting ─────────────▶ Streaming ◀──┐
  ▲         │                    │  stop code≠0                │     │ reconnect_success
  │         │ start false        ▼                    "reconnect"     │
  │         └──────────────▶  Failed ◀─── 재시도 소진(stop code≠0) ─ Reconnecting
  │                            │ start() 재시도 허용                   │
  └── "stop" code 0 ◀── Stopping ◀── stop()  (어느 활성 상태에서든) ◀──┘
```

| 전이 | 확인 |
|---|---|
| Idle→Starting→Connecting→Streaming | ✅ (start→Streaming 7~20 ms, localhost) |
| Connecting→Failed | ✅ 도달 불가 서버: 약 2초 뒤 `stop code=-2` |
| Streaming→Reconnecting→Streaming | ✅ 서버 재시작 3회 |
| Reconnecting→Stopping→Idle | ✅ (블랙홀이면 27초) |
| Streaming→Stopping→Idle | ✅ |
| Failed→Starting | ✅ 재시도 허용 |
| Stopping 중 중복 정지 | ✅ 무시 |
| Stopping 중 시작 | ✅ 거절 ("previous session still releasing" 또는 상태 거절) |
| Starting 중 정지 | ✅ `force_stop` 경로(§6) 58.6 ms에 Idle |
| 이전 세션의 늦은 이벤트 | ✅ 버림 |

"요청 성공 ≠ 송출 성공": `start()`가 true여도 상태는 Starting이며, `start` 시그널이 와야 Streaming이다. 테스트는 여기에 서버 재수신까지 확인했다.

## 5. 스레드·작업 모델

### 후보 비교 (💡 판단 근거 + ✅ 실측)

| 방식 | 장점 | 단점 | 판단 |
|---|---|---|---|
| A. 대상별 전용 직렬 작업 스레드 | 같은 대상의 start/stop이 자동으로 순서 보장, 한 대상 블로킹이 다른 대상과 무관, 구현 단순 | 대상 수만큼 스레드(대부분 대기) | **채택** |
| B. 대상별 직렬 큐 + 공용 스레드 풀 | 스레드 수 절약 | 블로킹 작업(최대 30초)이 풀 스레드를 점유 → 풀 고갈 시 다른 대상도 지연, 구현 복잡 | 대상이 수십 개가 아니면 이점 작음 |
| C. 공용 단일 제어 스레드 | 가장 단순 | **A의 정지 27초 동안 B·C 명령도 대기** → 장애 격리 실패 | 탈락 |

✅ 실측(블랙홀): A의 `obs_output_stop`이 27.0초 블로킹되는 동안 B 정지 361 ms, B 재시작 90 ms, C 시작 10 ms. 메인 루프 최대 지연 23 ms.

### 스레드별 책임

| 스레드 | 하는 일 | 금지 |
|---|---|---|
| 메인 | 명령 수락, 상태·통계 변경, output/service 생성, 인코더 관리, Watchdog | libobs 블로킹 호출(stop), UI 동기 대기 |
| 대상별 작업 | `obs_output_start`, `obs_output_stop`/`force_stop`, 마지막 참조 해제 | 상태 변경(결과는 `host.*` 이벤트로만 전달) |
| libobs 내부(연결·출력·인코더·그래픽) | 시그널 발생 | (우리 콜백은 이벤트 복사 후 즉시 반환) |

- output 객체 생성·연결·`set_*_encoder`는 메인 스레드에서 한다. 짧고 블로킹하지 않는 작업이다.
- 공유 인코더는 libobs 내부 mutex(`init_mutex`, `callbacks_mutex`)로 보호된다. 우리는 인코더 객체를 직접 조작하지 않고 출력에 연결만 한다.
- ✅ 이벤트 큐 누적 없음: 메인 루프가 20 ms 간격으로 비움(최대 지연 22~33 ms).

## 6. 정지·강제 정지·Watchdog (✅ 소스 분석 + 실측)

### 왜 정지가 블로킹되나

`obs_output_stop` → (재연결 중이면) `obs_output_force_stop` → `obs_output_actual_stop` → `rtmp_stream_stop` → **`pthread_join(connect_thread)`**. 연결 스레드는 RTMP 핸드셰이크 응답을 기다린다. librtmp 수신 타임아웃은 **30초 고정**이고(`librtmp/rtmp.c:479` `receiveTimeout = 30`), 송신 타임아웃은 15초다. 출력 설정으로 바꿀 수 없다.

| 상황 | 정지 시간 (실측) |
|---|---|
| 정상 송출 중 | 0.0 ms |
| 재연결 대기 중(서버가 거부) | 0.1~0.2 ms |
| **재연결 시도가 응답 없는 서버에 걸림** | **27.0~28.0 초** (30초 타임아웃의 남은 시간) |
| 최초 연결이 걸림(Connecting) + force_stop | 27.0 초 |
| 스톨(송신 중 상대가 읽기 중단) → 송신 타임아웃 후 Reconnecting → 정지 | 0.2 ms |

### 강제 정지

- `obs_output_force_stop`은 **같은 `rtmp_stream_stop`/`pthread_join`을 거치므로 블로킹을 줄이지 못한다**(✅ force_stop 변형도 27.0초).
- 이미 진행 중인 stop과 force_stop을 동시에 호출하면 같은 스레드를 두 번 join하게 되므로 **하지 않는다**. 대상별 직렬 작업 스레드가 이를 구조적으로 막는다.
- force_stop이 **필요한** 경우: **연결 중(Starting/Connecting) 정지**. 이때 출력은 아직 `active`가 아니다(`active`는 연결 성공 후 `begin_data_capture`에서 켜짐). 그래서 `obs_output_stop`은 아무것도 하지 않고 반환하고, 연결이 성공하면 그대로 송출된다. → `OutputSession::stop()`은 연결 전 상태에서 자동으로 `force_stop`을 쓴다(✅ RACE 1).
- C++ 스레드 강제 종료, detach 후 객체 해제, 시간 초과 시 강제 destroy는 하지 않는다. 작업 스레드가 끝날 때까지 세션 런타임을 유지한다.

### Watchdog (보고 전용)

| 조건 | 임계 | 동작 |
|---|---|---|
| Stopping 지속 | 5초 | `WATCHDOG ... stop overdue` 1회 기록 |
| Starting/Connecting 지속 | 15초 | `connect overdue` |
| Reconnecting 지속 | 30초 | `reconnecting for ...` |

💡 제품 UI에서는 "정지 중(서버 응답 대기, 최대 약 30초)"처럼 안내하고, 그동안 다른 대상 조작은 막지 않는다. 앱 종료도 이 시간만큼 지연될 수 있다(✅ 장애 중 종료 28.1초, 크래시 없음).
⚠ 30초보다 짧게 끊으려면 libobs/obs-outputs 수정(소켓 타임아웃 설정) 또는 **송출을 별도 프로세스로 격리**해야 한다. 이는 장기 아키텍처 검토 항목이다.

## 7. 알려진 제약 (✅ 실측)

1. NVENC + CPU 스케일은 스케일되지 않은 영상을 보낸다 → GPU 스케일 필수(§3).
2. 대상별 FPS는 캔버스 FPS의 정수 분주만 가능하다.
3. 응답 없는 서버에서 정지·종료가 최대 약 30초 블로킹된다(librtmp 고정 타임아웃).
4. 이 PC의 NVENC 동시 세션은 8개다.
5. **출력 시작·정지 1회마다 프로세스 핸들 약 2.8~3.5개가 증가**한다. 50회 반복에서 포화 없이 선형이었고, 재연결로는 증가하지 않는다. **Phase 3.1에서 원인 확정**: OBS 내부 스레드(`rtmp-stream: send_thread`, 공유 인코더에서는 `end_data_capture_thread`로 추정)가 끝난 뒤 join·detach되지 않아 스레드 핸들 + 이벤트가 남는다. 우리 코드 원인 아님(D-33, [21](21-phase3_1-execution-log.md) §3).
6. **RTMP 출력이 시작 후 약 0.3초 안에 끊기면 libobs 할당 1건이 해제되지 않는다**(`bnum_allocs=1`, 3/3 재현, 3초 뒤 끊기면 0). **Phase 3.1에서 원인 확정**: obs-outputs `send_thread`가 헤더 전송 실패 경로에서 이미 꺼낸 첫 키프레임 사본을 해제하지 않는다(D-34, [21](21-phase3_1-execution-log.md) §4).
7. 재연결 후 libobs의 `total_frames/bytes`는 0부터 다시 센다 → 누적 바이트는 앱이 계산한다(`bytes_total`).

## 8. 통계 (UI용 JSON)

`STATS {...}` 한 줄 = 대상 하나.

| 필드 | 출처 | 의미 |
|---|---|---|
| `state`, `session` | 앱 | 현재 상태, 세대 |
| `uptime_s` | 앱 계산 | 최초 Streaming 이후 시간 |
| `bytes_total` | 앱 계산(libobs 값 + 재연결 전 누적) | 이 세션 총 전송 바이트 |
| `bytes_current_connection`, `frames_current_connection` | libobs | 현재 연결 기준(재연결 시 0부터) |
| `kbps_interval` | 앱 계산 | 직전 STATS 이후 평균 전송률 |
| `dropped_frames`, `congestion` | libobs | 네트워크 원인 드롭(출력별), 혼잡도 0~1 |
| `reconnects` | 앱 계산 | 재연결 진입 횟수 |
| `connect_time_ms_libobs`, `start_to_streaming_ms` | libobs / 앱 | 연결 시간 |
| `last_stop_ms`, `last_error` | 앱 | 마지막 정지 블로킹 시간, 오류 |
| `state_elapsed_s` | 앱 | 현재 상태에 머문 시간(초). 정지가 오래 걸릴 때 "종료 중 N초" 표시용(D-32, Phase 3.1 추가) |
| `video_shared`, `audio_shared` | 앱 | 시작 시 기존 인코더를 공유했는지 |

⚠ 공유 인코더의 인코딩 통계(인코더 지연·건너뛴 프레임)와 출력별 네트워크 통계는 다르다. 위 값은 모두 **출력별**이다. 세션이 정리되면 통계가 0으로 돌아가므로, 제품에서는 마지막 세션 요약을 따로 보관해야 한다(PoC 미구현).

## 9. 제품으로 가져갈 것 / 버릴 것

| 가져갈 것 | 버릴 것 |
|---|---|
| Destination/Session/EncoderProfile 분리, 세대 번호 | 시나리오 러너, 고정 서버 주소, 콘솔 명령 파서 |
| 대상별 직렬 작업 스레드 + host.* 이벤트 | `READY` 동기화 로그(테스트 전용) |
| 연결 전 정지 = force_stop 규칙 | |
| NVENC GPU 스케일 기본값, 정수 FPS 분주 제한 | |
| 인코더 키 비교·관리 장부/libobs 참조 분리 | |
| Watchdog(보고 전용), 통계 JSON 구조 | |
