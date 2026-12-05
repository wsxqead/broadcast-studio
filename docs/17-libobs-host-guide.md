# 17. 독립 libobs Host 구현 가이드 — 객체 생명주기와 스레드 모델

> Phase 4 (2026-12-05): 이 문서가 설명하는 엔진 코드(`event_queue`, `host_log`, `obs_runtime`, `encoder_manager`, `output_session`, `serial_worker`, `multistream_controller`)는 `prototypes/`에서 `core/`(정적 라이브러리 `bs_core`)로 옮겨졌다. 내용은 그대로 유효하다([22](22-product-structure-review.md) §6).

- 작성일: 2026-12-05
- 대상 코드: `prototypes/libobs-host/` (PoC)
- 대상 독자: 웹·백엔드 경험이 있고 C++/네이티브 경험은 기초인 개발자
- 표기: ✅ Phase 2에서 실제로 확인 / 💡 설계 해석·제안

## 1. 전체 그림

```text
main()  ─ Host (시나리오 실행기, 메인 스레드)
          ├─ ObsRuntime        libobs 프로세스 전체 수명 (obs_startup ~ obs_shutdown)
          ├─ EventQueue        엔진 스레드 → 메인 스레드 이벤트 전달
          ├─ OutputController  인코더·출력 소유, 출력 상태 머신, 정지 작업 스레드
          ├─ SceneBuilder      소스·장면·전환 소유
          └─ PreviewWindow     Win32 창 + obs_display
```

💡 웹 비유: `ObsRuntime`은 Express 앱의 `app.listen()`~`server.close()`, `EventQueue`는 Node 이벤트 루프의 작업 큐, `OutputController`의 상태 머신은 Redux reducer(상태 변경은 한 곳에서만), libobs 시그널은 서버가 푸시하는 WebSocket 이벤트에 해당한다.

## 2. 파일별 역할

| 파일 | 하는 일 | 웹 비유 |
|---|---|---|
| `host_log.*` | libobs 로그 핸들러(`base_set_log_handler`)와 Host 로그를 한 파일·stdout으로. mutex로 스레드 안전 | 공용 logger 미들웨어 |
| `obs_runtime.*` | 초기화 순서, 모듈 허용 목록, 레지스트리 열거, 종료와 누수 수(`bnum_allocs`) | 앱 부트스트랩/셧다운 |
| `event_queue.*` | 콜백이 이벤트를 넣고 즉시 반환, 메인 스레드를 `PostThreadMessage`로 깨움 | `queueMicrotask` + 이벤트 루프 |
| `output_controller.*` | 인코더·서비스·출력 생성, 시그널 연결, 상태 머신, 정지 작업 스레드, 통계 | API 클라이언트 + 상태 reducer |
| `scene_builder.*` | 테스트 장면·소스·전환 생성/조작/해제 | DOM 트리 구성·제거 |
| `preview_window.*` | Win32 창, `obs_display` draw 콜백, 크기·최소화 처리, 화면 캡처 | `<canvas>` + resize 핸들러 |
| `main.cpp` | 명령행, 시나리오, 메시지 펌프(`pump_until`), 종료 순서 | 테스트 러너 |
| `libobs-host.manifest` | Per-Monitor V2 DPI 인식 선언 | `<meta name="viewport">` |

## 3. 초기화 순서 (✅ OBS 33.0.3 실측)

```text
1. base_set_log_handler()              # startup 로그부터 받으려면 가장 먼저
2. obs_startup(locale, module_config_dir, nullptr)
3. obs_reset_video(&ovi)               # graphics_module="libobs-d3d11", NV12, 709, partial
4. obs_reset_audio2(&oai)              # 48 kHz stereo (오디오는 이후 재설정 불가)
5. obs_add_safe_module(name) × N       # core 모듈 허용 목록
6. obs_load_core_modules()             # 33.0 이후. obs_load_all_modules()는 deprecated no-op
7. obs_post_load_modules()
```

- 작업 디렉터리는 `<런타임>\bin\64bit`여야 한다: `..\..\data\libobs`(셰이더), `..\..\core\<모듈>\<모듈>.dll`(플러그인)을 상대 경로로 찾는다.
- **허용 목록이 필요한 이유**: obs.dll에 컴파일된 core 모듈 목록에 Qt UI 플러그인(`frontend-tools`)이 들어 있고, 이 플러그인은 Qt 프론트엔드 없이 초기화되면 프로세스를 죽인다(run 01). 허용 목록 밖 모듈은 DLL이 로드되지 않는다.
- 일부 단계가 실패해도 `ObsRuntime` 소멸자가 `obs_shutdown()`을 호출한다(초기화 실패 10회 반복 누수 0).

## 4. 객체 소유권 규칙 (가장 중요)

libobs 객체는 **참조 카운트**로 관리된다. "만든 쪽이 해제"가 아니라 "참조를 얻은 쪽이 해제"다.

| 얻는 방법 | 소유? | 이 코드에서 |
|---|---|---|
| `obs_source_create`, `obs_scene_create`, `obs_*_encoder_create`, `obs_output_create`, `obs_service_create`, `obs_data_create` | 소유 (해제 책임) | `OBS...AutoRelease`에 바로 저장 (OBS 제공 `obs.hpp`) |
| `obs_get_source_by_name`, `obs_frontend_*`(이번엔 미사용) | 소유 | — |
| `obs_scene_get_source(scene)`, `obs_scene_add()`가 돌려주는 scene item, `obs_output_get_video_encoder` | **빌림** (해제 금지) | raw pointer + 주석 "borrowed" |
| 다른 스레드에 넘길 때 | 새 참조 필요 | `OBSOutput keep_alive = out->output.Get();` (copy = addref) |

`obs.hpp` 래퍼:
- `OBSSourceAutoRelease` 등: 이미 얻은 참조를 **받기만** 하고 소멸 시 release (`std::unique_ptr`과 비슷, 복사 금지)
- `OBSSource` 등(`OBSSafeRef`): 대입 시 **addref**, 소멸 시 release (`std::shared_ptr` 복사와 비슷)
- `OBSSignal`: `signal_handler_connect_ref` / 소멸 시 disconnect

⚠ 스마트 포인터만으로 안전하지 않은 사례 (✅ 실제 겪음):
1. **장면은 캔버스도 참조한다** (OBS 33 Canvas API). `obs_scene_create()`는 메인 캔버스에 등록되므로 우리 참조를 놓아도 장면이 살아 있다. → 해제 전 `obs_source_remove(obs_scene_get_source(scene))`.
2. **파괴는 비동기다.** 참조가 0이 되면 소스는 파괴 작업 스레드에 큐잉되고, 장면 파괴가 자식 소스 해제를 다시 큐잉한다. → `while (obs_wait_for_destroy_queue()) {}` 후 `obs_shutdown()`.
3. **콜백 데이터의 수명.** 시그널 콜백에 넘긴 `param` 포인터는 연결이 끊길 때까지 살아 있어야 한다 → `ManagedOutput`에서 `bindings`를 `signals`보다 **먼저 선언**(소멸은 역순이므로 연결이 먼저 끊김).

## 5. 종료 순서 (✅ 모든 반복 시험에서 `bnum_allocs=0`)

```text
1. 활성 출력 정지 요청 → 메시지 펌프를 돌리며 Idle 대기 (최대 15초)
2. OutputController::release_all  : 정지 작업 스레드 join → 시그널 해제 → 출력·서비스·인코더 해제
3. PreviewWindow::destroy_display : draw 콜백 제거 → obs_display_destroy   (창보다 먼저, shutdown보다 먼저)
4. SceneBuilder::release_all      : 채널 0 해제 → 전환 해제 → 장면 obs_source_remove → 소스 remove+해제
5. while (obs_wait_for_destroy_queue())
6. obs_shutdown() → bnum_allocs() 기록
7. 창 파괴
```

## 6. 스레드·이벤트 모델 (✅ 로그로 확인)

```text
libobs 내부 스레드들 (연결·출력·인코더·그래픽)
   │ 시그널 콜백: 데이터 복사 → EventQueue.push → PostThreadMessage → 즉시 return
   ▼
메인 스레드: pump_until() = Win32 메시지 처리 + 큐 비우기 + OutputController::handle()
   │ 상태 변경은 여기서만 (Idle/Starting/Active/Reconnecting/Stopping/Failed)
   └─ 정지 명령 → 작업 스레드에서 obs_output_stop() (블로킹 가능)
```

규칙:
1. 콜백 안에서 UI·메인 스레드를 **동기 대기하지 않는다** (Phase 1 Lua 하네스 교착 2건의 교훈).
2. 메인 스레드는 libobs 작업 완료를 **무한 대기하지 않는다**. 대기가 필요하면 메시지 펌프를 돌리며 타임아웃을 둔다.
3. `obs_output_stop()`은 블로킹될 수 있다: 재연결 중이면 재연결 스레드를 `pthread_join`한다. 응답 없는 서버에서 **23.3초** 블로킹 실측. → 항상 작업 스레드에서 호출.
4. 이벤트는 `std::string`으로 복사해 소유한다(콜백 반환 후 libobs 메모리를 가리키지 않음).
5. 종료 중에는 `EventQueue::close()`로 새 이벤트를 버린다.

### 출력 상태 전이 (실제 시그널 기준)

| 상태 | 들어오는 조건 |
|---|---|
| Starting | `obs_output_start()` 호출 (`starting` 시그널은 호출 중 동기 발생) |
| Active | `start` 시그널 / `reconnect_success` |
| Reconnecting | `reconnect` 시그널 (재시도마다 반복 발생) |
| Stopping | 정지 요청 또는 `stopping` 시그널 |
| Idle | `stop` code 0 |
| Failed | `obs_output_start()`가 false, 또는 `stop` code ≠ 0 (예: -2 CONNECT_FAILED. 서버가 없을 때 start는 **true를 반환한 뒤** 비동기로 -2가 온다) |

💡 명령(start/stop)과 상태 이벤트(`signal`, `state`)를 분리해 두었으므로, 이후 WebView2 UI는 "명령 메시지 → 엔진", "상태 이벤트 → UI" 구조로 그대로 연결할 수 있다([05](05-system-architecture.md) §5).

## 7. 빌드·CRT·ABI 주의

- OBS와 **같은 toolset(v143 14.44)** 과 **같은 CRT(`/MD`)**. Debug 구성도 `/MD`로 고정(`MSVC_RUNTIME_LIBRARY=MultiThreadedDLL`). 이유: OBS 바이너리는 RelWithDebInfo + `/MD`이고, `/MDd`(디버그 CRT)를 섞으면 DLL 경계에서 서로 다른 힙·CRT 상태를 쓰게 된다.
- libobs API는 C 인터페이스라 ABI가 안정적이지만, 메모리는 할당한 쪽 함수로 해제한다(`bfree`, `obs_data_release` 등).
- OBS 헤더는 `SYSTEM` include → 우리 코드만 `/W4` 경고 대상.
- 매니페스트(Per-Monitor V2 DPI)는 필수: 없으면 DXGI 디스플레이 캡처가 0x0.

## 8. 제품으로 가져갈 것 / 버릴 것

| 가져갈 것 (Engine Adapter 계층 후보) | 버릴 것 (PoC 전용) |
|---|---|
| 초기화 순서와 모듈 허용 목록 | 시나리오 러너(`main.cpp`의 scenario_*) |
| 종료 순서(디스플레이 → 장면 remove → 파괴 큐 대기 → shutdown) | 고정 테스트 장면 구성 |
| EventQueue + 메인 스레드 단일 상태 변경 | BMP 화면 캡처 |
| 출력 상태 머신과 재연결 누적 통계 방식 | 명령행 파서, `PostThreadMessage` 기반 깨우기(제품 UI 루프에 맞춰 재설계) |
| 정지 작업 스레드 + 블로킹 시간 측정 | `loaded_module` 열거, live source 진단(디버그 빌드 옵션으로 유지 가능) |
| DPI 매니페스트 | |

## 9. 사용자가 직접 확인하는 방법

1. 런타임 배치 후 `cd <런타임>\bin\64bit`
2. `.\libobs-host.exe --scenario preview --interactive --capture --assets <BS_TEST_ROOT>/assets`
   - 창에 컬러바·텍스트가 보이는지, 창 크기를 바꾸면 비율이 유지되는지, 최소화/복원이 되는지 확인
   - 약 10초 뒤 디스플레이·윈도우 캡처 장면으로 전환됐다가 돌아옴(⚠ 이 3초 동안 **실제 화면이 창에 표시**됨, 녹화·송출은 없음)
   - 창을 닫으면 종료되고 콘솔에 `RESULT ok ... bnum_allocs=0`
3. 녹화: `--scenario record --out <경로>.mp4` 후 플레이어로 재생(약 6초 지점부터 톤 소리가 작아지고 9초부터 무음)
