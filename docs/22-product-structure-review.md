# 22. 제품 소스 구조 검토 (Phase 4 확정 전 검토안)

- 작성일: 2026-12-05 (Phase 3.1)
- 상태: **설계 제안**. 확정은 Phase 4에서 한다(D-37). 이번에는 코드를 옮기지 않는다.
- 판단 기준: [17](17-libobs-host-guide.md) §8 "가져갈 것/버릴 것", [20](20-multistream-engine.md)의 멀티 송출 규칙, [05](05-system-architecture.md)의 계층 구조

## 1. 왜 지금 나누는가

Phase 2~3 코드는 **검증용 프로토타입**이다. 시나리오 러너, 고정 테스트 장면, 진단 코드가 엔진 코드와 같은 실행 파일에 섞여 있다. Phase 4부터는 실제 UI가 엔진을 부르므로, "제품에 들어갈 코드"와 "실험 코드"를 디렉터리로 분리해야 리뷰·테스트·라이선스 고지가 쉬워진다.

웹 비유: 지금은 `scripts/poc-*.js` 안에 API 클라이언트와 실험 코드가 같이 있는 상태다. Phase 4에서는 `packages/core`(재사용 라이브러리), `apps/web`(화면), `tools/`(실험·진단)로 나누는 모노레포 정리에 해당한다.

## 2. 후보 구조

```
apps/desktop/native/   C++ 호스트 실행 파일: 창, WebView2(또는 Qt) 호스팅, 메시지 루프, GPU 미리보기 창, 명령/이벤트 브리지
apps/desktop/ui/       React + TypeScript 화면 (WebView2 안). 엔진을 직접 부르지 않고 명령/이벤트로만 통신
core/engine/           libobs 수명주기: 초기화 순서, 모듈 허용 목록, 종료 순서, 이벤트 큐 (core/media 후보를 이 이름으로 제안)
core/scene/            장면·소스·아이템 관리 (OBS 33 Canvas 규칙 포함)
core/audio/            믹서, 볼륨·음소거, 모니터링
core/encoder/          인코더 프로필·공유 판단·수명 관리 (EncoderManager)
core/output/           출력 세션 1개의 상태 머신, 직렬 작업 스레드, 통계, Watchdog
core/multistream/      대상 등록·전체 제어·장애 격리 (MultistreamController)
core/recording/        녹화 출력 (Phase 2 녹화 경로 정리)
core/events/           엔진 이벤트 타입과 큐 (UI 브리지가 JSON으로 직렬화)
prototypes/            기술 검증용 (그대로 유지, 제품 빌드에 포함하지 않음)
tools/diagnostics/     Phase 3.1 진단 코드(핸들·할당 추적) — 제품 빌드와 분리
scripts/ tests/ docs/
```

`core/media`와 `core/engine`: 요청 후보의 `core/media`는 "libobs를 감싸는 계층" 의미로 이해했다. 이름은 Phase 4에서 정하되, **libobs API를 직접 include하는 곳을 `core/*`로 한정**하고 `apps/*`는 libobs 헤더를 보지 않게 하는 규칙을 제안한다(D-4 Engine Adapter 원칙).

## 3. 현재 코드 분류

| 현재 파일 | 판정 | 제품 후보 위치 | 이유 / 바꿀 점 |
|---|---|---|---|
| `libobs-host/src/obs_runtime.*` | ✅ 재사용(정리 후) | `core/engine` | 초기화·허용 목록·종료·`bnum_allocs` 확인은 실측으로 검증됨. 로그 출력 방식만 제품 로거로 교체 |
| `libobs-host/src/event_queue.*` | ✅ 재사용(재설계) | `core/events` | "엔진 스레드는 복사 후 즉시 반환, 메인 스레드만 상태 변경" 규칙 유지. 깨우기를 `PostThreadMessage`에서 UI 루프에 맞는 방식으로 교체 |
| `libobs-host/src/host_log.*` | ⚠ 부분 재사용 | `core/engine` (로그 어댑터) | libobs 로그 연결·파일 공유 모드는 유지. 형식·회전·민감정보 필터는 새로 |
| `libobs-host/src/preview_window.*` | ⚠ 부분 재사용 | `apps/desktop/native` | `obs_display` 생성·크기 변경·최소화 시 비활성화·종료 순서는 그대로 필요. 창 자체는 WebView2 호스트 구조에 맞춰 다시 만든다(Airspace 검증 대상) |
| `libobs-host/src/scene_builder.*` | ❌ 실험 전용 | (지식만 `core/scene`) | 고정 테스트 장면. "장면 해제 전 `obs_source_remove`" 같은 규칙만 옮긴다 |
| `libobs-host/src/output_controller.*` | ❌ 대체됨 | — | 단일 출력용. `OutputSession`이 대체 |
| `libobs-host/src/main.cpp` | ❌ 실험 전용 | `tests/`(시나리오 아이디어) | 시나리오 러너·명령행 파서 |
| `multistream-host/src/encoder_manager.*` | ✅ 재사용 | `core/encoder` | 공유 키(D-29), GPU 스케일 기본(D-30), 사용자 추적·지연 해제 검증됨 |
| `multistream-host/src/output_session.*` | ✅ 재사용 | `core/output` | 상태 머신, 세대 번호, 연결 전 `force_stop`, 작업 스레드에서 마지막 참조 해제, `Stats` 구조체(UI 표시용, `state_elapsed_s` 포함) |
| `multistream-host/src/serial_worker.*` | ✅ 재사용 | `core/output` | 대상별 직렬 실행. 그대로 사용 가능 |
| `multistream-host/src/multistream_controller.*` | ✅ 재사용 | `core/multistream` | 전체 시작/정지, 지연 제거. 설정 저장·플랫폼 프리셋 연결은 Phase 4/6에서 추가 |
| `multistream-host/src/main.cpp` | ❌ 실험 전용 | `tests/` | 시나리오 14종 + 진단 시나리오. 자동 시험은 하네스로 유지 |
| `multistream-host/src/control_panel.*` | ❌ 실험 전용 | — | Phase 3.1 직접 실행용 Win32 버튼. 제품 UI는 Phase 4 |
| `multistream-host/src/diag_*` | 🔧 도구 | `tools/diagnostics` | 핸들 스냅샷·스레드 이름·obs.dll 할당 추적. 제품 빌드에 넣지 않는다(비공개 API 사용 포함) |
| `scripts/*`, `tests/harness/*` | ✅ 유지 | 그대로 | 빌드·런타임 배치·로컬 서버·재수신 검사·직접 실행 폴더 생성 |

요약: **재사용 6개 모듈**(engine, events, encoder, output, serial worker, multistream)이 Phase 4 엔진 계층의 출발점이다. 테스트 장면·러너·제어 창·진단은 제품 코드로 옮기지 않는다.

## 4. Phase 4에서 확인할 것

1. 위 재사용 모듈을 `core/*` 정적 라이브러리로 옮기고, 프로토타입은 그 라이브러리를 링크하게 바꿀지(중복 방지) 또는 프로토타입을 동결할지 결정
2. 명령/이벤트 인터페이스 형식(JSON 스키마)과 스레드 경계: UI 브리지 → 메인 스레드 큐 → 엔진
3. `apps/desktop/native`의 메시지 루프가 지금의 `pump_until` 역할(Win32 메시지 + 엔진 이벤트 + 100 ms tick)을 대신하는 방식
4. 라이선스: `core/*`는 libobs(GPL-2.0)에 링크된다. L-1(소스 공개 정책) 미확정 상태이므로 Phase 4에서도 **외부 코드 복사 없이** 작성한다

## 5. 하지 않은 것

- 파일 이동·이름 변경 없음(프로토타입 경로 그대로)
- CMake 구조 변경 없음

## 6. Phase 4 적용 결과 (2026-12-05, D-40)

| 검토안 | 실제 |
|---|---|
| `core/engine` (= `core/media` 후보) | `core/media`(obs_runtime, host_log) — 지시의 이름을 따름 |
| `core/events`, `core/encoder`, `core/output`, `core/multistream` | 그대로 이동(파일 이동, 동작 변경은 EventQueue 창 깨우기·OutputSession 녹화 kind·`Stats` 이름/종류 추가뿐) |
| `core/scene`, `core/audio` | 새로 작성(`SceneCatalog`, `AudioMixer`) |
| `core/recording` | 만들지 않음: 녹화는 `OutputSession` kind=record로 같은 상태 머신·작업 스레드·인코더 공유를 사용 |
| `apps/desktop/native`, `apps/desktop/ui` | 작성. 추가로 `apps/desktop/protocol/protocol.json`(계약), `apps/desktop/product.json`(제품명·버전) |
| `resources/` | 만들지 않음(필요한 리소스 없음). 테스트 자산은 `tests/harness/assets` |
| prototypes | 유지. `libobs-host-common`은 테스트 장면·Win32 미리보기 창만 남기고 엔진 부분은 `bs_core`를 링크 |

구조 설명과 개발 방법: [24](24-desktop-app-architecture.md).
