# OBS 33.0.3 libobs 패치(Onframe 전용)

Onframe이 함께 배포하는 `obs.dll`(0001·0002)과 `obs-outputs.dll`(0003·0004), `obs-browser.dll`(0005), `obs-ffmpeg.dll`(0006·0007), `vlc-video.dll`(0008)에 적용하는 최소 수정입니다. 설치된 OBS와 원본 소스(`C:\bsdev\references\obs-studio`), 원본 빌드는 수정하지 않습니다. libobs는 GPL-2.0-or-later이므로 배포할 때 이 패치도 대응 소스에 포함해야 합니다.

## 적용 방법

```powershell
pwsh -NoProfile -File scripts/build-libobs-onframe.ps1
```

원본 소스를 `<source>-onframe`에 복사해 패치를 적용하고, `<build>-onframe`에서 `libobs`·`obs-outputs`·`obs-browser`·`obs-ffmpeg` 대상을 빌드합니다. `scripts/stage-desktop.ps1`이 네 DLL을 `runtime`에 넣습니다. 패치가 바뀌었는데 다시 빌드하지 않았으면 배치가 중단됩니다.

## 패치

### 0001-end-data-capture-thread-join.patch — 종료 스레드 회수

- **증상:** 출력을 중지할 때마다 끝난 스레드 핸들 1개와 이벤트 핸들 1개가 남는다.
- **원인:** `end_data_capture_thread()`가 끝나면서 `end_data_capture_thread_active`를 스스로 꺼서, 다음 시작·해제 때 `pthread_join`을 건너뛴다. w32-pthreads는 join이나 detach를 해야 스레드의 핸들과 cancel 이벤트를 닫는다.
- **수정:** 플래그는 스레드를 회수하는 쪽만 끈다. 회수와 생성은 새 mutex `end_data_capture_mutex`로 직렬화해 두 스레드의 동시 join을 막는다. 자기 자신이면 join 대신 detach한다. 스레드 생성에 실패하면 플래그를 끈다.
- **영향:** `struct obs_output`(libobs 내부 헤더)에 필드 1개가 늘었다. 공개 헤더·export는 그대로다. 스레드는 다음 시작·해제 때 회수되므로 출력 객체당 최대 1쌍이 남는다.

### 0002-pause-divided-encoder.patch — FPS 분주 인코더의 일시정지 재개

- **증상:** 프레임 속도를 나눈 비텍스처(soft NVENC·x264) 인코더는 일시정지 후 재개하면 영상이 다시 나오지 않을 수 있다.
- **원인:** 재개 시각(`ts_end`)을 기본 프레임 간격으로 잡는데, 이 인코더는 N번째 프레임만 받으므로 `ts == ts_end`가 일치하지 않을 수 있다.
- **수정:** `get_closest_v_ts()`가 인코더의 분주 간격(N × 프레임 간격) 위의 시각을 고른다. 분주 1이면 원본과 같다.
- **영향:** 분주 N일 때 일시정지·재개가 반영되기까지 최대 약 2N+1 프레임이 걸린다.
- **앱 쪽 조건:** 일시정지한 지 `(2N+1) × 프레임 간격`이 지나기 전에 재개·중지하면 일시정지 구간이 비어 오디오가 계속 막힌다(원본에도 있는 결함이며 구간이 N배로 넓어진다). `core/output/output_session.cpp`의 `wait_past_pause()`가 이 시간만큼 기다린다. 이 대기 없이 libobs만 쓰면 안 된다.
- **제한:** 출력에 비디오 인코더가 여러 개이고 분주나 연결 시점이 서로 다르면 뒤쪽 인코더는 재개되지 않을 수 있다(경계를 첫 인코더 격자로만 잡는다). Onframe은 출력당 비디오 인코더가 1개라 해당하지 않는다. 텍스처 인코더는 원본에서도 모든 프레임을 보므로 이 패치가 필요하지 않고, 반영만 조금 늦어진다.

### 0003-rtmp-send-thread-join.patch — RTMP 송출 스레드 회수

- **증상:** RTMP 송출을 정상 중지할 때마다 스레드·이벤트 핸들이 1개씩 남는다.
- **원인:** `send_thread`가 끝나며 `stop_event`를 초기화해, 해제·재시작 코드가 `stopping()`을 거짓으로 보고 join하지 않는다.
- **수정:** `send_thread_joinable`을 원자 교환으로 가져간 쪽만 join 또는 detach한다(스레드는 마지막에 스스로 detach, 해제·재시작은 join). 스레드를 만든 뒤 연결이 실패하는 경로는 `send_thread_abort`로 스레드를 끝내고, `socket_thread`(저지연 옵션)와 소켓도 정리한다.
- **전제:** `init_connect`가 이전 `send_thread`를 기다린다. "reconnect"·"stop" 시그널 처리기가 `send_thread` 위에서 동기로 중지를 부르면 안 된다(Onframe은 큐에 넣고 바로 돌아온다).
- **확인 시험:** `wp3/rtmp-life.mjs`(일반, `--low-latency`), `soak.mjs churn`.

### 0004-rtmp-low-latency-event-close.patch — 저지연 송출의 이벤트 핸들

- **증상:** 저지연 옵션(새 소켓 루프)으로 송출하면 연결마다 이벤트 핸들 1개가 남는다.
- **원인:** `rtmp-windows.c`가 `send_backlog_event`를 만들고 닫지 않는다. 대기 중인 overlapped 알림도 반환한 함수의 스택을 가리킨 채 남는다.
- **수정:** 이벤트와 `OVERLAPPED`를 `socket_thread_windows()`가 소유한다. 어느 경로로 끝나든 대기 중인 알림을 `CancelIoEx`로 취소하고(최대 1초 대기) 이벤트를 닫는다.
- **확인 시험:** `wp3/rtmp-life.mjs --low-latency`(20회씩, 경우별 핸들 증가). 적용 전후: 시작·중지 +31→+11, 송출 중 끊김·재연결 +38→-2, publish 직후 끊김 +42→+2.

### 0005-browser-redirect-to-local-file.patch — 리디렉션으로 로컬 파일 열기 차단

- **증상:** 브라우저 소스의 웹 주소가 첫 로드에서 `http://absolute/...`로 리디렉션하면 이 PC의 파일이 화면에 그려진다(실측). UNC 경로면 다른 컴퓨터에 접속할 수 있다(코드 검토, 실측하지 않음).
- **원인:** `browser-scheme.cpp`의 요청 페이지 확인이 첫 로드(주 프레임 주소가 빈 상태)에서는 통과한다.
- **수정:** `OnBeforeBrowse`에서 리디렉션으로 로컬 파일 호스트에 가는 탐색을 취소한다. 로컬 파일 소스를 직접 여는 경로는 리디렉션이 아니라 그대로다.
- **확인 시험:** `wp4/redirect.mjs`(대조 포함).

## OBS 버전을 바꿀 때 확인할 것

- 패치가 적용되지 않으면 빌드 스크립트가 중단된다. 원본이 같은 문제를 고쳤으면 해당 패치를 제거한다.
- 0001: `end_data_capture_thread_active`, `data_capture_ending`의 사용처가 늘었는지, 종료 스레드 본문에 `active=false` 이후의 콜백·잠금이 새로 생겼는지(교착이 없다는 근거의 전제).
- 0002: `video_pause_check_internal`이 여전히 정확한 시각 일치로 재개하는지, `receive_video`가 분주 뒤의 프레임만 받는지.
- 0007: `mp_media_reset`의 첫 프레임 준비 순서가 바뀌었는지.
- 0005: `browser-scheme.cpp`의 요청 페이지 확인이 첫 로드를 어떻게 다루는지.
- 확인 시험: `tests/harness/desktop/wp3/pause-divided.mjs`, `soak.mjs churn`(핸들 증가), `netfault.mjs`(재연결).

## 고치지 않은 원본 결함(코드 검토로 확인, 표시가 없으면 실측하지 않음)

- `reconnect_thread`의 생명주기 경합(생성 직후 중지, detach와 join의 동시 실행, `pthread_create` 오류값 검사).
- `rtmp-stream.c`의 `connect_thread`: 연결 중 중지 때 detach와 join이 겹친다(보통은 무해). 연결 전 조기 실패 반환은 detach하지 않는다.
- `obs-output.c`: 지연 송출을 연결 중에 강제 중지하고 해제하면 종료 스레드가 회수되지 않을 수 있다.
- 중지와 연결 끊김이 겹치면 `stop_event`가 남아 다음 연결이 바로 끝날 수 있다.
- `null-output.c`의 `stop_thread`에도 비슷한 회수 누락 가능성이 있다(실측하지 않음).
- "stop"·"deactivate" 시그널 처리기 안에서 출력을 해제하면 해제 후 접근이 생긴다. Onframe 코드는 작업 스레드에서 해제해야 한다.

### 0006-media-pause-after-restart.patch — 재시작 직후의 일시정지

- **증상:** 미디어 소스를 다시 시작한 직후(자동 재시작 포함) 누른 일시정지가 사라진다. 상태는 "일시정지"인데 영상·음성은 계속 재생된다.
- **원인:** 재생 요청 뒤 재생 스레드가 나중에 처리하는 초기화(`mp_media_reset`, `mp_cache_reset`)가 `pause = false`를 써서, 그 사이에 요청한 일시정지를 덮는다.
- **수정:** `pause` 해제를 재생·정지를 요청하는 함수(`*_play`, `*_stop`)로 옮긴다.
- **부수 효과:** 반복 재생의 끝에서 일시정지한 경우에도 유지된다(원본은 풀렸다).
- **확인 시험:** `wp2/browser-media.mjs`의 "a pause right after a restart holds"(수정 전 3/3 실패).

### 0007-media-live-start-at-picture.patch — 실시간 입력은 첫 영상에서 시작

- **증상:** SRT 같은 실시간 입력(외부 프로그램 중계)을 열면 지연이 1.0~2.4초에서 시작해 그대로 유지된다. 값은 키프레임을 얼마나 기다렸는지에 따라 달라진다.
- **원인:** 중계 서버가 첫 영상 키프레임보다 소리를 먼저 보내고, 미디어 소스는 그 앞선 소리부터 재생 시계를 잡는다. 기다린 시간만큼 영상이 늦게 재생된다.
- **수정:** 로컬 파일이 아니고 영상·음성이 모두 있으면, 첫 영상 시각보다 앞선 음성 프레임을 버리고 시작한다(차이 15초 미만일 때).
- **함께 필요한 설정:** 입력 옵션 `fflags=nobuffer analyzeduration=300000`(`apps/desktop/ui/src/app/collab.ts`). 패치만으로는 분석 지연이 남는다.
- **확인 시험:** `tests/harness/collab/sync.mjs`(`BS_SYNC_RECONNECTS`). 남는 지연은 송신 쪽 키프레임 간격에 따라 달라진다.

### 0008-vlc-folder-override.patch — VLC 폴더 지정

- **대상:** `plugins/vlc-video/vlc-video-plugin.c` (`vlc-video.dll`)
- **내용:** 환경 변수 `ONFRAME_VLC_DIR`이 있으면 그 폴더의 `libvlc.dll`을 읽는다. 없으면 원본과 같이 레지스트리(`HKLM\SOFTWARE\VideoLAN\VLC`)를 읽는다.
- **확인 시험:** `tests/harness/desktop/cycle5/vlc.mjs` (`BS_VLC_DIR`에 압축 해제한 공식 VLC 폴더)

### 0009-encoder-restart-before-start.patch — 연결 중에 해제된 인코더

- **대상:** `libobs/obs-encoder.c` (`obs.dll`)
- **증상:** 출력 A가 (재)연결하는 동안 같은 영상·음성 인코더를 쓰던 마지막 다른 출력(다른 채널, 녹화)이 멈추면, A는 "송출 중"인데 아무것도 보내지 않고 중지도 끝나지 않는다. 프로그램 종료도 정상으로 끝나지 않는다.
- **원인:** 출력은 연결 전에 인코더를 초기화하고 연결 뒤에 시작한다. 그 사이 인코더가 해제되면 시작 호출이 아무것도 하지 않는다.
- **수정:** 시작할 때 해제돼 있으면 다시 초기화한다.
- **확인 시험:** `tests/harness/desktop/wp3/reconnect-shared.mjs`(서버 응답을 늦춰 그 구간을 만든다). 패치 전 0/3, 패치 후 9/9.
