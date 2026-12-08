# 29. 오디오 장치·믹서 고급 설정·녹화 설정 (Phase 5.4)

- 작성일: 2026-12-09. 대상: 데스크톱 앱 v0.1.0-dev, OBS 33.0.3(태그 소스 `f2aa9ce`로 API 확인)
- 상태: **구현·자동 시험 통과(로컬, 자동화 입력, 시험 톤·합성 클립)**. 실제 마이크·시스템 소리 캡처와 사람 직접 조작은 하지 않았다(§8)
- 관련 결정: D-56~D-60([11](11-decision-log.md)), 구조 [24](24-desktop-app-architecture.md), 프리셋 [26](26-preset-profile-design.md), 장면·소스 [27](27-scene-source-management.md)

## 1. 범위

| 영역 | 구현 |
|---|---|
| 장치 목록 | 입력(마이크)·재생(출력 캡처용)·모니터링 장치 목록, Windows 기본 장치(`default`). **소스를 만들지 않고** 플러그인 속성 목록으로 읽는다(장치를 열지 않음) |
| 전역 오디오 | 오디오 프리셋의 **데스크톱 오디오**·**마이크**(OBS 출력 채널 1·3, 모든 장면에서 방송). 기본값 `사용 안 함`(아무 장치도 열지 않음) |
| 장면 오디오 소스 | 오디오 입력 캡처·오디오 출력 캡처·**프로그램 오디오 캡처**(Windows 10 2004+) 추가·삭제·속성 편집. 장치는 생성 설정에 넣어 다른 장치를 먼저 열지 않음 |
| 장치 상태 | 3초마다 목록 비교 → 없는 장치는 믹서에 `장치 없음`. 재연결은 플러그인이 자동 재시도(win-wasapi `ReconnectThread`) |
| 믹서 | 실제 L/R 레벨, 볼륨, 음소거, 채널 메뉴(고급·필터·모니터링·속성/장치 설정), 상태 배지(장치 없음·모니터링·필터 수) |
| 고급 오디오 속성 | 모노, 밸런스(사인 법칙), 동기화 지연(−950~20000 ms), 모니터링 켬/끔, 트랙 1~6 |
| 오디오 필터 | 허용 목록 6종: 게인, 노이즈 억제(v2), 노이즈 게이트, 컴프레서, 리미터, 익스팬더. 추가·삭제·켜기/끄기·순서·속성(공통 속성 폼 재사용) |
| 녹화 | 폴더(프로그램 설정)·실제 폴더 선택 창, 파일 이름 규칙·충돌 시 ` (2)`, 형식 5종, 인코더(NVENC H.264/HEVC/AV1·x264 중 런타임에 등록된 것), CBR/VBR/고정 품질, 오디오 트랙 다중, 송출 인코더 공유/독립, 시작 전 폴더·쓰기·디스크 검사 |
| 저장·복원 | 장면 소스: 장면 컬렉션(`sources[].audio`, `filters`). 전역 채널: 오디오 프리셋(`channels`). 녹화: 녹화 프리셋 + `app.recordingFolder` |
| 범위 밖 | 샘플레이트 변경(재시작 필요, 48 kHz 고정), "모니터만"(OBS 33 API에 없음, §5), 영상 필터, VST·NVIDIA 오디오 효과, 녹화 분할·일시정지, 리플레이 버퍼, 키프레임 즉시 요청 |

## 2. 구조

웹 비유: `audio_source`는 **유틸 모듈**(목록 읽기·속성 변환·필터 CRUD), `GlobalAudio`는 **싱글턴 리소스 관리자**(채널 1·3에 붙는 소스), ConfigService는 **저장 계층**(프리셋 파일), React는 **폼과 표**.

| 위치 | 역할 |
|---|---|
| `core/audio/audio_source.*` | 장치 목록(`obs_get_source_properties` → `device_id` 목록), 모니터링 장치(`obs_enum_audio_monitoring_devices`), 고급 속성 읽기·쓰기·JSON 검증, 필터 허용 목록·CRUD·저장/복원, 자체 시험 8건 |
| `core/audio/global_audio.*` | 전역 채널: `obs_source_create_private`(장치 id를 생성 설정에) + `obs_set_output_source(1|3)`, 상태 저장/복원 |
| `core/audio/audio_mixer.*` | 채널 정보에 역할·소스 종류·고급 속성·필터 수·장치 id 추가 |
| `core/scene/scene_catalog.*` | 오디오 종류 3개 제공(보류 해제), 생성 설정(`initial`), 컬렉션에 `audio`·`filters` 저장/복원, 독립 복제 시 복사 |
| `core/encoder/encoder_manager.*` | AV1, CBR/VBR/CQ(플러그인 이름 대문자), 트랙별 오디오 인코더(같은 키 공유) |
| `core/output/output_session.*` | 형식 → 출력(`ffmpeg_muxer`·`mp4_output`·`mov_output`) + muxer 설정, 다중 오디오 트랙 |
| `apps/desktop/native/src/engine_controller.*` | 명령(`audio.devices/setAdvanced`, `filter.*`, `recording.check`), 장치 폴링, 녹화 시작 검사·파일 이름 |
| `apps/desktop/native/src/config_service.*` | 녹화·오디오·송출 프리셋 필드 검증, 전역 채널 상태 저장(바뀐 경우만), `recordingFolder`, 스트림 프리셋 참조 무결성 |
| `apps/desktop/native/src/credential_store.*`, `main.cpp` | 시험 키 식별(주석)·scope 한정 정리(`--purge-credentials`), 목록(`--list-credentials`) |
| UI `AudioMixer`, `AudioAdvancedDialog`, `FilterPanel`, `AudioDeviceSettings`, `RecordingSettings`, `AddSourceDialog`, `ControlBar` | 믹서 메뉴·고급 표·필터 패널(떠 있는 패널 + occlusion)·장치/녹화 폼·녹화 정보 |
| UI `AudioTest.tsx` | 실제 호스트 시나리오(`?audioTest=1|2`) |

## 3. 명령·이벤트 (프로토콜 v1에 추가)

| 명령 | 파라미터 → 결과 |
|---|---|
| `audio.devices` | → `{inputs, outputs, monitoring: [{id, name}], processCapture, monitoringAvailable}` (목록을 새로 읽음) |
| `audio.setAdvanced` | `{id, monitoring?, mono?, balance?, syncOffsetMs?, tracks?: [{track}]}` (하나라도 틀리면 미적용) |
| `filter.list` | `{sourceId}` → `{sourceId, filters: [{name, type, typeName, enabled, supported}], types: [{id, name, available}]}` |
| `filter.add` / `filter.remove` | `{sourceId, type, name}` / `{sourceId, name}` → 필터 목록 |
| `filter.update` | `{sourceId, name, enabled?, index?, newName?}` → 필터 목록 |
| `recording.check` | `{folder?}` → `{folder, absolute, exists, writable, freeBytes, totalBytes, isDefault, defaultFolder}` |
| `source.get/setProperties`, `source.pressButton` | 선택 파라미터 `filter`: 그 필터의 속성(같은 공통 폼·검증). 전역 채널 자체의 속성 변경은 거부(`global_device`, 장치는 오디오 프리셋에서) |
| `settings.get/set` | `recordingFolder`(빈 값 = 기본 폴더, 절대 경로만, 녹화 중 변경 거부) |

| 이벤트 | 내용 |
|---|---|
| `audio.devicesChanged` | 채널 목록 + `global{desktop, mic}` + `monitoringDevice` + `devices` (장치 목록·전역 장치가 바뀔 때) |
| `filter.changed` | `{sourceId, filters}` |

채널 JSON 추가 필드: `role, sourceType, monitoring, mono, balance, syncOffsetMs, tracks, filters, device{id, name, status}`. 녹화 출력 JSON: `format, folder, audioTracks, encoderName, profile`. 능력(`capabilities.videoEncoders`): 런타임이 등록한 영상 인코더. 거부 사유 키 추가: `rec_busy, rec_folder, rec_not_writable, rec_disk_full, rec_name_taken, rec_start_failed, rec_format, format_codec, encoder_unavailable, global_device`.

## 4. 녹화 (D-58, D-59)

| 형식 | libobs 출력 | 비정상 종료 시 | 코덱 |
|---|---|---|---|
| **MKV (새 프리셋 기본값)** | `ffmpeg_muxer` → `obs-ffmpeg-mux.exe` | 쓴 데까지 재생 가능(형식 특성) | H.264/HEVC/AV1 + AAC |
| MP4 (하이브리드, Phase 5.1 프리셋 기본) | `mp4_output` | 녹화 중 조각 형식 → 정지 때 일반 MP4로 마무리 | H.264/HEVC/AV1 |
| 조각 MP4 | `ffmpeg_muxer` + `movflags=frag_keyframe+empty_moov+delay_moov` | 조각 단위 보존 | H.264/HEVC/AV1 |
| MOV (하이브리드) | `mov_output` | MP4와 같음 | H.264/HEVC (AV1 거부) |
| 조각 MOV | `ffmpeg_muxer` + 같은 movflags | 조각 단위 보존 | H.264/HEVC (AV1 거부) |

- 출력 id·movflags는 OBS 33.0.3 프론트엔드(`frontend/utility/AdvancedOutput.cpp`)와 같은 값을 확인해 썼다. "비정상 종료 시"는 형식의 설계상 특성이며 **이번에 강제 종료 실험은 하지 않았다**(미검증, §8).
- **인코더**: `녹화 전용 설정`(종류·해상도·FPS 분주·CBR/VBR/CQ·키프레임·오디오 비트레이트) 또는 `송출 대상과 같은 설정`(그 송출 프리셋의 영상 설정을 복사 → 인코더 키가 같아 `EncoderManager`가 실행 중인 인코더를 공유, D-29 방식 그대로). NVENC가 지원하지 않는 코덱은 런타임에 등록되지 않으므로 목록에 없다(이 PC: NVENC H.264·HEVC·x264. obs-nvenc 로그 `AV1 supported: false` → AV1 미등록, 시험에서 `encoder_unavailable` 거부 확인).
- **품질**: CBR(비트레이트), VBR(최대 1.5배), 고정 품질(NVENC `CQP`/x264 `CRF`, 1~51). 플러그인 이름은 대문자(`CBR`/`VBR`/`CQP`, x264 `CRF`). Phase 5.3까지 송출에 보내던 소문자 `cbr`은 같은 CBR 모드지만 H.264의 버퍼링 SEI가 빠졌다(nvenc.c는 `"CBR"` 대소문자 구분) → 대문자로 통일(송출도 해당, 재수신 디코드 오류 0 확인).
- **오디오 트랙**: 녹화는 고른 트랙마다 AAC 인코더 하나(트랙별 키로 공유)를 출력 트랙 0..n에 붙인다. 송출 대상은 프리셋의 트랙 1개(기본 1). 소스가 어느 트랙에 들어갈지는 고급 오디오 속성의 트랙 체크.
- **폴더**: 프리셋이 아니라 프로그램 설정(`app.recordingFolder`) — 프리셋을 내보내도 개인 경로가 따라가지 않는다(docs/26 원칙). 시작할 때 폴더 생성 → 쓰기 시험(닫으면 지워지는 임시 파일) → 남은 공간 **500 MB 미만 거부, 5 GB 미만 경고**.
- **파일 이름**: `strftime` 규칙 + 형식의 확장자, 같은 이름이 있으면 ` (2)`, ` (3)` …(최대 999).
- 녹화 중에는 녹화 프리셋·폴더 변경 거부(`recording_on`). 정지 직후 세션 해제 중의 시작 요청은 `rec_busy`(곧 다시 시도).

## 5. 오디오 장치·모니터링·필터 (D-56, D-57)

- **개인 음성 보호**: 장치 목록은 플러그인 속성 함수가 `data = NULL`로 Windows 목록만 읽는다(win-wasapi `GetWASAPIPropertiesInput`). 전역 장치 기본값은 `사용 안 함`. 장치 소스는 사용자가 장치를 고른 뒤 만들며, 장치 id를 `obs_source_create` 설정에 넣어 기본 장치를 먼저 열지 않는다. 화면에 "실제 소리가 캡처된다" 안내.
- 장치 소스(장면)는 그 장면이 방송 화면일 때만 캡처한다(플러그인이 activate 때 캡처 스레드 시작). 전역 채널은 항상 활성.
- 없는 장치 id도 저장·생성은 허용(잠시 분리된 장치, 다른 PC에서 가져온 프리셋) → 상태 `not_found`, 플러그인은 `RECONNECT_INTERVAL`마다 재시도.
- **모니터링(OBS 33 실측·소스 확인)**: `obs_source_set_monitoring_type`이 deprecated되어 켬/끔(`obs_source_set_monitoring_enabled`)만 있다. 켜면 "모니터+출력"이다. "모니터만"은 API가 없어 제공하지 않는다.
- **피드백 방지**: libobs가 모니터링 장치와 같은 장치를 캡처하는 출력 캡처 소스는 모니터링하지 않는다(`OBS_SOURCE_DO_NOT_SELF_MONITOR`, `devices_match`, wasapi-output.c). 스피커로 마이크를 모니터링하는 음향 되먹임은 소프트웨어로 막을 수 없어 고급 속성 화면에 헤드폰 권장 안내.
- libobs 미터는 **음소거된 소스의 원래 레벨을 계속 보여 준다**(obs-audio-controls.c:506, OBS와 같은 동작). 실제 출력 무음은 녹화 파일로 확인(§7).
- 모니터링은 음소거를 무시하고 볼륨만 곱한다(wasapi-output.c `on_audio_playback`). 그래서 자동 시험은 볼륨 −∞ 상태에서만 모니터링을 켰다.
- 필터 순서: libobs 배열은 마지막에 추가한 것이 0번이지만 화면은 "먼저 적용되는 것이 위"로 보여 주고 `index`도 그 기준.

## 6. GUI (현재 디자인 시스템 유지, 토큰만 사용)

- 믹서: 채널 이름(전역은 `데스크톱 오디오`/`마이크`), 배지(장치 없음·모니터링·필터 n), `⋮` 메뉴(고급 오디오 속성…, 필터…, 모니터링 켜기/끄기, 속성…/장치 설정…), 머리말 `고급`, 아래쪽 전역 장치 요약 + `장치 설정…`.
- 고급 오디오 속성: 모든 채널 표(모노·밸런스·동기화 지연·모니터링·트랙 1~6), 바로 적용·저장, 모니터링 장치·피드백·트랙 안내. 모달(미리보기 숨김, D-43).
- 필터: 오른쪽 떠 있는 패널(속성·변형 패널과 번갈아 하나, occlusion으로 미리보기 유지 → 효과를 들으며 조정), 선택한 필터 설정은 공통 속성 폼(바로 적용).
- 프로필·프리셋 관리 → 오디오 탭: 데스크톱·마이크·모니터링 장치 선택, 장치 목록 새로 고침, 캡처 안내. 녹화 탭: 녹화 폴더(찾아보기·저장·기본 폴더, 남은 공간 표시) + 녹화 설정. 송출 탭: 오디오 트랙.
- 소스 추가: 오디오 입력·출력 캡처는 장치 선택, 프로그램 오디오는 추가 후 속성에서 프로그램 선택. 캡처 안내.
- 방송·녹화 제어: 형식·인코더·해상도/품질·트랙 수·공유 여부, `녹화 설정…`, 남은 공간 경고, 녹화 거부 사유 번역.
- 방송·녹화 상태에 따른 변경 가능: 녹화 프리셋·폴더는 녹화 중 비활성(호스트도 거부), 장치·필터·고급 속성은 방송 중에도 변경 가능(OBS와 같음).

## 7. 검증 (2026-12-09)

**구분**: 아래는 실제 빌드·실제 엔진·실제 GPU 인코더·실제 파일·로컬 MediaMTX(127.0.0.1, UDP 없음 확인)다. 입력은 UI 시나리오의 명령(자동화 입력)이다. 소리는 시험 톤(`tone-1khz.wav`, −12 dBFS)과 합성 클립(`sync-flash.mkv`)뿐이며 **실제 마이크·시스템 소리는 캡처하지 않았다**(장치 소스는 Windows에 없는 장치 id로만 생성).

| 항목 | 결과 |
|---|---|
| 네이티브 `--selftest` | 62건 실패 0 (프로토콜 목록 일치, `audio_source` 8, 자격 증명 scope 정리 4 포함) |
| UI | typecheck·lint 0, vitest **37/37**(신규 10: 트랙·밸런스·동기화 입력·장치 선택지·필터 이름·형식 확장자·AV1/MOV·파일 이름 미리보기·store) |
| 시나리오 1 `?audioTest=1` | **66/66**: 장치 목록(입력 0·재생 2·모니터링 3, 이름 미기록), 전역 기본 off, 실제 L/R(−15.0 dB), 볼륨 −20 dB → −35.0, 음소거 상태, 밸런스 0/1(반대쪽 −96), 모노, 동기화·밸런스·트랙 범위 거부, 모니터링 켬/끔(볼륨 −∞), 필터 6종 등록 확인, 게인 −20 dB(−35.0)·끄기, 리미터 −24(피크 −24.0), 컴프레서(−15 → −30.2), 노이즈 게이트(닫힘 −96/열림 −15), 노이즈 억제 속성, 순서·이동·거부 3종, 전역 데스크톱(없는 장치 → `not_found`) 볼륨·필터가 프리셋에 저장, 오디오 입력 소스(없는 장치)·프로그램 오디오(프로그램 없음), 녹화 폴더 검사·상대 경로 거부·설정, 형식 5종 녹화, x264, CQ 20, 없는 인코더(AV1) 거부, 이름 충돌 ` (2)`, 음소거 녹화, 동기화 클립 녹화 2개, 2트랙 녹화, 인코더 공유(녹화·송출 둘 다 shared), 녹화 정지 → 송출 유지(드롭 0), 독립 인코더(shared false), 녹화 중 프리셋·폴더 변경 거부, 송출 정지 → 녹화 유지, 송출 트랙 2, 파일 아래 폴더 녹화 거부(`rec_folder`) |
| 시나리오 2(재실행) | **9/9**: 고급 속성·필터(순서·꺼짐·게인 −6 dB)·전역 채널(not_found, −6 dB, 필터 1)·꺼진 마이크·녹화 프리셋(mkv, CQ 20, 트랙 1·2)·녹화 폴더·녹화 정보 복원, 전역 장치 끄면 채널 제거 |
| 녹화 파일(ffprobe·ffmpeg) | 9개 모두 디코드 오류 0(`-enc_time_base:v demux`, D-47), 1920×1080 60 fps, 형식 5종 각각 영상 1 + 오디오 2 트랙 |
| 트랙 분리 | 2트랙 파일: 트랙 1 평균 −15.0 dB(톤), 트랙 2 −91.0 dB(무음) |
| 음소거 출력 | 톤 음소거 녹화: 최대 −91.0 dB(무음) |
| 동기화 지연 | 섬광→삑: 0 ms 설정 **6 ms**, +1000 ms 설정 **1004 ms**(차이 998 ms) |
| 송출 재수신 | 엔진 공유 시나리오 송출 중 MediaMTX에서 A·B 15초씩 수신: 1920×1080, 디코드 오류 0 |
| 회귀 | 5.3 `editorTest` 63/63·6/6, 5.2 `sceneTest` 52/52·10/10(오디오 종류 기대값을 5.4 동작으로 갱신), 5.1 `configTest` 22/22·5/5(읽기 전용 파일 해시 그대로), prototypes `multistream-host` shared·independent `RESULT ok`, 정적 UI(더블클릭 경로) 기동·종료 |
| 종료 | 모든 실행 `RESULT ok … bnum_allocs=0` |

시험 중 발견·수정:
- 재실행 시 `bnum_allocs=51`: 엔진이 마지막 오디오 설정의 채널 상태(`obs_data`)를 `obs_shutdown` 뒤까지 보관 → 장치 id만 보관하도록 수정, 이후 0.
- 녹화 정지 직후 재시작·설정 변경이 거부되는 순간(세션 해제 중): 규칙대로지만 "recording is Idle" 원문이 보였다 → `rec_busy` 번역 사유로 바꿈.
- 시험 설계 오류 2건: 음소거 미터 기대값(§5), 음소거/표시 전환으로 동기화 지연 측정(믹싱 시점 적용이라 지연이 안 보임) → 합성 클립의 섬광 대비 소리로 측정.
- 인코더 공유 녹화는 송출 중에 시작하면 **다음 키프레임부터** 기록된다(libobs obs-output.c:2237, 33.0.3에 키프레임 요청 API 없음): 2초 녹화가 0.4초. 알려진 제약(§8).

시험 방법(PowerShell 없이 Git Bash로 실행한 경우): `npm run dev`(apps/desktop/ui) + MediaMTX 3대(실행 폴더 `servers\srv*\mediamtx.yml`) → `broadcast-studio-desktop.exe --qt --dev-url "http://127.0.0.1:5173/?audioTest=1&autoQuit=1" --settings-dir <시험>\settings --log <시험>\audioTest-1.log --recordings <시험>\recordings` → 같은 폴더로 `audioTest=2` → `--purge-credentials --settings-dir <시험>\settings`. PowerShell 하네스는 `tests/harness/desktop/run-scene-test.ps1 -Test audioTest`(이번 세션에서는 실행 권한 문제로 미실행). 동기화 클립은 `tests/harness/make-sync-clip.ps1`(이번에는 같은 ffmpeg 명령을 직접 실행).

## 8. 미검증·알려진 제약

- **실제 마이크·시스템 오디오·프로그램 오디오 캡처**(소리가 실제로 들어오는지), 장치를 실제로 뽑았다 꽂았을 때의 재연결, 기본 장치 변경 추종: 미검증(개인 음성 보호, 이 PC 입력 장치 0개). 장치 없음 상태와 플러그인 재시도는 없는 id로만 확인.
- **실제 모니터링 소리**(들리는지, 피드백 방지 동작): 미검증(볼륨 −∞에서 켬/끔만).
- **비정상 종료 시 녹화 파일 상태**(형식별 복구): 강제 종료 실험 안 함. 형식 설명은 설계상 특성.
- 사람 직접 조작, 실제 폴더 선택 창 표시(시험은 `settings.set`), 고DPI.
- 노이즈 억제·익스팬더의 음향 효과(속성·추가/삭제만 확인). NVIDIA 오디오 효과 방식은 런타임 의존.
- AV1 인코더(이 GPU 미지원)와 "AV1은 MOV 불가" 규칙은 실제 인코더로 시험하지 못했다(규칙은 호스트 검증 코드·UI 단위 시험만).
- 공유 인코더 녹화는 다음 키프레임(최대 키프레임 간격)부터 기록된다.
- libobs 미터는 음소거된 소스의 레벨을 계속 표시한다(OBS와 같음).
- 샘플레이트는 48 kHz 고정(변경은 재시작 필요해 이번 범위 밖).
- 스크린샷 미제공: 창 캡처(PrintWindow) 스크립트가 PowerShell이라 이번 세션에서 실행되지 않았다(보안 정책 우회 안 함).
- 출처 불명 자격 증명 31개: `--list-credentials`로 확인한 결과 모두 이 프로그램 개발 접두사의 Phase 5.1~5.3 시험 키(주석 없음, 2026-12-06·12-08 생성, scope 10개 중 3개는 남은 시험 폴더, 7개는 폴더가 지워진 고아). **삭제하지 않았다**. 소유자가 정하면 `--purge-credentials --settings-dir <폴더>` 또는 `--scope <id>`로 scope별 정리 가능.
- `apps/desktop/ui/tsconfig.tsbuildinfo`는 빌드 산출물인데 Git에 추적 중이다. `.gitignore`에 `*.tsbuildinfo`를 추가했지만 추적 해제(`git rm --cached`)는 소유자 작업이다.
- 기존 OBS 내부 제약(D-32·D-33·D-34)은 그대로다(해결 아님).

## 9. 실행 방법

- 실행 폴더 `I:\build\broadcast-studio\desktop-preview`의 `Launch.cmd`(더블클릭).
- 믹서 `⋮` → 고급 오디오 속성 / 필터 / 모니터링. 머리말 `고급`은 모든 채널 표.
- 마이크·데스크톱 오디오: 믹서 아래 `장치 설정…` 또는 파일 → 프로필·프리셋 관리 → 오디오 탭에서 장치 선택 후 저장(**실제 소리가 캡처됨**).
- 녹화 설정: 방송·녹화 제어의 `녹화 설정…` 또는 관리 화면 → 녹화 탭(폴더·형식·인코더·품질·트랙).
- 장면에 오디오 소스: 소스 `+` → 오디오 입력/출력 캡처(장치 선택) 또는 프로그램 오디오 캡처(추가 후 속성에서 프로그램 선택).
