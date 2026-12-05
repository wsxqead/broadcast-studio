# broadcast-studio 개발 미리보기 (Phase 3.1)

> **개발 테스트용 빌드다. 제품이 아니다.** Phase 2~3에서 만든 자체 프로그램(`libobs-host`, `multistream-host`)을 직접 실행해 보기 위한 폴더다. 실제 OBS Studio(`obs64.exe`)는 실행하지 않는다. 외부 방송 플랫폼에는 접속하지 않고, 송출 대상은 이 PC의 로컬 테스트 서버(127.0.0.1)뿐이며 스트림 키는 가짜 값이다.

## 1. 미리보기 — `Launch.cmd`

더블클릭하면 콘솔 창과 **미리보기 창**이 열린다.

- 화면: 테스트 패턴(컬러 배경 + 움직이는 이미지 + 경과 시간 텍스트). 1 kHz 테스트 톤이 장면에 포함되어 있지만 스피커로 내보내지 않는다(모니터링 없음).
- 창 크기를 자유롭게 바꿔 본다(비율 유지, 남는 영역은 검은 여백).
- **창을 닫으면** 순서대로 종료하고 콘솔에 `RESULT ok ... bnum_allocs=0`이 표시된다. 아무 키나 누르면 콘솔이 닫힌다.
- 송출·녹화는 하지 않는다.

## 2. 멀티 송출 — `Launch-Multistream.cmd`

더블클릭하면 다음이 차례로 일어난다.

1. 로컬 테스트 서버 3대(MediaMTX) 시작: A `127.0.0.1:1935`, B `:1936`, C `:1937`. 127.0.0.1 이외의 주소나 UDP를 열면 즉시 중단한다.
2. 자체 멀티 송출 프로그램 시작: **미리보기 창** + **"multistream control (test)" 제어 창** + 콘솔.
3. **아무것도 자동으로 송출하지 않는다.** 버튼을 누르거나 콘솔에 명령을 입력해야 시작한다.

| 대상 | 설정 | 인코더 |
|---|---|---|
| A | 1080p60 6000 kbps NVENC | A·B를 함께 켜면 **같은 영상·오디오 인코더 공유** |
| B | 1080p60 6000 kbps NVENC | 〃 |
| C | 720p30 3000 kbps NVENC (GPU 스케일) | 별도 영상 인코더, 오디오는 공유 |

### 제어 창 버튼

`Start A/B/C`, `Stop A/B/C`, `Start all`, `Stop all`, `Log STATS`(콘솔·로그에 JSON 통계), `Quit`.
아래 표는 1초마다 갱신된다.

| 열 | 의미 |
|---|---|
| STATE | Idle / Starting / Connecting / Streaming / Reconnecting / Stopping / Failed |
| FOR(s) | 현재 상태에 머문 시간. 응답 없는 서버에서 정지하면 **Stopping이 최대 약 30초** 걸릴 수 있다(알려진 제약 O-11). 그동안 다른 대상은 계속 제어된다 |
| UPTIME(s) | 송출 시작 후 경과 시간 |
| KBPS | 최근 1초 송출률 |
| DROP / RECON | 드롭 프레임 수 / 재연결 횟수 |
| VIDEO-ENCODER (shared) | 사용 중인 영상 인코더 이름과 공유 여부 |
| AUDIO | 오디오 인코더 공유 여부 |

### 콘솔 명령 (버튼과 같다)

```
start A      stop A      start-all      stop-all      status      quit
```

### 해 볼 만한 것

1. `Start A` → A가 `Connecting → Streaming`. `Start B` → B의 인코더 표시가 A와 같고 `(yes)`.
2. `Start C` → C는 다른 인코더(`(no)`)로 720p30 송출.
3. `Watch-Stream.cmd` → `B` 입력: 테스트 서버 B가 **실제로 받은 영상**을 ffplay로 재생한다(창을 닫거나 `q`).
4. `Server-Status.cmd`: 각 서버가 받은 데이터 양과 트랙(H264/AAC).
5. 장애 체험: 작업 관리자에서 `mediamtx.exe` 하나를 종료하면 해당 대상만 `Reconnecting`, 나머지는 `Streaming` 유지. 서버를 다시 띄우려면 프로그램을 종료한 뒤 `Launch-Multistream.cmd`를 다시 실행한다.
6. `Stop A` / `Stop all` → `Stopping → Idle`.

### 종료

- 미리보기 창이나 제어 창을 닫거나, `Quit` 버튼, 또는 콘솔에 `quit`.
- 송출 중이던 대상을 모두 정지한 뒤 순서대로 종료하고, 콘솔에 `RESULT ok ... bnum_allocs=...`와 걸린 시간을 표시한 다음 **테스트 서버도 자동으로 끈다**.
- 콘솔 창을 X로 강제로 닫았다면 `Stop-Test-Servers.cmd`로 서버를 끈다(이 폴더가 띄운 서버만 끈다).

## 3. 폴더 구성

| 경로 | 내용 |
|---|---|
| `runtime\` | 최소 런타임(Qt·브라우저 없음). OBS 빌드 파일은 **하드 링크**라 추가 디스크 사용이 거의 없다. 실행 파일 2개만 복사본 |
| `assets\` | 테스트 패턴 이미지, 테스트 톤 |
| `servers\srv0..2\` | 테스트 서버 설정(`mediamtx.yml`)과 서버 로그 |
| `logs\` | `preview.log`, `multistream.log` (실행할 때마다 덮어씀) |
| `tools\` | 서버 시작·정지·상태 스크립트, 이 PC의 도구 경로(`preview.env.ps1`) |

이 폴더는 저장소의 `scripts\stage-preview.ps1`로 다시 만들 수 있다.

## 4. 알려진 제약

- 응답 없는 서버에서 정지·종료가 최대 약 30초 걸릴 수 있다(librtmp 타임아웃, O-11).
- 송출을 시작·정지할 때마다 OBS 내부에서 핸들이 몇 개씩 남는다(O-12, 원인 확인됨 — 저장소 `docs/21-phase3_1-execution-log.md`).
- 장면 편집, 소스 추가, 오디오 장치, 설정 저장은 아직 없다(Phase 4 이후).
