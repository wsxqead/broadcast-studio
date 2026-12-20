# 33. Phase 6.1 — 스튜디오 모드 (2026-12-20)

표기: **[확인]** 실행으로 확인한 사실, **[설계]** 설계 결정, **[미확정]** 원인·검증이 안 된 것, **[미검증]** 하지 않은 시험. 결정은 D-72·D-73([11](11-decision-log.md)).

## 1. 무엇을 만들었나

일반 모드와 스튜디오 모드를 전환한다. 스튜디오 모드에서는 **Preview**(준비 중인 장면)와 **Program**(실제 방송·녹화 화면)이 분리된다.

- 장면 목록을 누르면 Preview만 바뀐다. 방송·녹화 화면은 **전환** 버튼(또는 단축키)을 눌러야 바뀐다. 기존 장면 전환 효과·시간 설정을 그대로 쓴다.
- Preview에서 소스 추가·삭제·표시·이동·크기·자르기·회전을 편집한다(기존 미리보기 편집기·소스 목록·변형 패널이 그대로 Preview 장면에 적용된다).
- 모든 송출 대상과 녹화는 지금까지처럼 **Program(캔버스)** 만 인코딩한다. 엔진·출력 구조는 바꾸지 않았다.
- 전환이 끝나면 Preview가 이전 Program 장면으로 바뀐다("전환 후 교체", 기본 켬, 끌 수 있음). 끄면 Preview가 방송 장면과 같아져 이후 편집이 바로 방송에 반영된다(UI가 경고).
- 모드·Preview 장면·교체 옵션은 **장면 컬렉션 파일**(`studio` 항목)에 저장되고 재실행 시 복원된다.

웹 비유: Program은 운영(production) 사이트, Preview는 스테이징. 같은 DB(=공유 소스)를 쓰면 스테이징에서 데이터를 바꿀 때 운영에도 보인다는 점까지 같다(§4).

## 2. 설계 [설계]

| 항목 | 선택 | 이유 |
|---|---|---|
| Program | 기존 채널 0의 **전환 소스**(Phase 5.5) 그대로 | 출력·녹화·멀티 송출은 메인 텍스처만 읽으므로 수정 불필요(엔진 재작성 금지) |
| Preview 렌더 | 미리보기 `obs_display`의 **왼쪽 절반**에 Preview 장면 소스를 `obs_source_video_render`로 직접 그림, 오른쪽 절반에 `obs_render_main_texture`(Program) | 비디오 믹스·인코더·출력에 아무것도 추가되지 않음 → GPU·인코딩 부담 없음, 출력에 Preview가 섞일 길이 없음 |
| Preview 활성화 | 장면 소스에 `obs_source_inc_showing`(스튜디오 모드가 켜져 있는 동안) | 활성(active)이 아니라 표시(showing)라서 소스가 그려지고 갱신되지만 **오디오는 방송에 섞이지 않는다** |
| 창 | 기존 미리보기 HWND 1개를 안에서 좌/우로 나눔(6 px 간격) | UI가 예약하는 사각형·airspace 처리(D-45)·모달 숨김이 그대로 유효. UI는 위에 "Preview / Program" 이름 줄만 그린다 |
| 편집 대상 | `SceneCatalog::edit_scene_id()` = 스튜디오 모드면 Preview, 아니면 Program | 편집기·소스 목록·`source.list` 기본값·브라우저 소스 상호작용이 한 곳의 정의를 따름 |
| 오른쪽(Program) 절반 | 읽기 전용: 편집기에 hover 해제만 전달, 선택·드래그 없음 | Program을 실수로 편집하지 않게 |
| `scene.select` | 스튜디오 모드에서는 Preview 지정(엔진에서 처리) | 장면 목록·미리보기 우클릭 메뉴·**단축키 `scene.select`** 모두 같은 규칙 |

대안(기각):
- **Preview용 두 번째 캔버스/비디오 믹스**: 프레임마다 장면을 한 번 더 합성해 GPU·메모리가 늘고, OBS 33의 Canvas API는 문서가 뒤처져 있다. 직접 그리는 쪽이 같은 결과를 더 싸게 낸다.
- **Preview 장면 복제**(OBS "장면 복제" 옵션): 소스까지 복제하면 공유 문제는 사라지지만 브라우저·캡처 소스가 둘로 늘어 자원이 두 배가 되고 속성 변경이 둘로 나뉜다. 필요하면 후속 옵션으로.
- **Preview/Program 별도 창 2개**: UI 배치·airspace 사각형·마스킹을 둘씩 관리해야 한다.

## 3. 명령·상태

명령(`protocol.json`·C++·TS 3곳 동기화, `--selftest`·`npm test` 통과): `studio.get`, `studio.set {enabled?, swap?}`, `studio.setPreview {sceneId}`, `studio.transition`. 새 이벤트는 없다 — 상태는 `scene.changed`/`engine.getState`의 `scenes.studio`로 온다(UI는 응답이 아니라 이벤트로 바뀜).

`scenes.studio`: `{enabled, previewSceneId, programSceneId, swap, live, sharedCount, shared:[{name}] (최대 10)}`.

오류(reason): `studio_off`(꺼져 있음), `same_scene`(Preview=Program이라 전환 없음), `transitioning`(전환 중), `not_found`.

단축키 동작 2개 추가: `studio.toggle`, `studio.transition`(기본 배정 없음, 기존 규칙·충돌 검사 적용). 미리보기에 포커스가 있을 때의 키는 기존처럼 편집기가 먼저 받는다(Ctrl+Z 등 예약 키는 지정 불가).

## 4. Preview 편집이 Program에 미치는 범위 (핵심 제약)

libobs에서 **장면 항목(scene item)** 은 장면마다 따로이고, **소스**(입력 객체)는 하나다. 같은 소스를 두 장면이 쓰면 소스 설정·필터·오디오는 한 객체를 공유한다.

| 편집 | Program에 반영되나 | 이유 |
|---|---|---|
| Preview 장면의 항목 추가·삭제·표시/숨김·순서·위치·크기·자르기·회전·잠금 | **아니오** | 항목은 장면 소유 |
| 공유 소스의 속성(색상, 텍스트, 브라우저 URL·CSS 등)·필터·오디오 볼륨/음소거 | **예** | 소스 1개를 두 장면이 씀 |
| Preview 장면이 Program과 **같은 장면** | **예, 전부** | 같은 객체 |
| Preview 장면이 Program 장면 안에 **중첩**(장면을 소스로 사용)된 경우 | **예, 전부** | Program이 Preview 장면을 그림 |
| 소스 이름 변경 | 예(표시 이름만) | 소스 1개 |

대응 **[설계]** (복제하지 않고 **허용 + 명시**): 엔진이 매번 계산해 UI에 알린다.
- `live=true`(Preview가 Program이거나 그 안에 중첩): 경고 "이 장면의 편집은 방송·녹화에 바로 반영됩니다".
- 아니면 두 장면이 함께 쓰는 입력 소스 목록(`shared`, 중첩 장면 안까지 탐색): "공유 소스 N개 — 속성·필터·오디오 변경은 방송에도 반영, 위치·크기·표시는 영향 없음".
- 켤 때 Preview 기본값은 **Program이 아닌 장면**(목록에서 Program 다음 장면)이고, 교체 기본값이 켜져 있어 전환 직후 Preview가 안전한(방송 중이 아닌) 장면이 된다.
- 전환 중에는 "from" 장면도 화면에 그려지므로, 교체는 **전환이 끝난 뒤**(100 ms tick)에 적용한다. 그 사이 Preview는 전환 대상 장면이다.

한계 **[확인된 동작 범위]**: 공유 소스의 속성 편집을 막지는 않는다(경고만). 소스 복제 후 편집은 기존 "독립 복제"(5.2)로 할 수 있다. 오디오는 Preview 장면 소스가 방송에 섞이지 않지만, Program과 공유하는 오디오 소스는 당연히 섞인다.

## 5. 송출·녹화 중 모드 변경 [설계]

- 모드 켜기/끄기·Preview 변경·교체 옵션 변경은 **방송 중에도 허용**한다. 바뀌는 것은 미리보기 창과 편집 대상뿐이고 캔버스·인코더·출력은 건드리지 않는다.
- 전환은 기존 `transition`과 같은 규칙: 전환 중에는 `studio.transition`이 `transitioning`으로 거부된다(전환 버튼도 비활성). 전환 효과·시간 변경은 기존처럼 전환이 끝난 뒤.
- Preview 장면을 지우면 Preview는 Program으로 돌아간다(`live`로 표시). Program 장면을 지우는 기존 규칙(이웃 장면으로 즉시 컷)은 그대로.
- 컬렉션 교체·종료 시 Preview 참조(`showing`)를 장면 제거 **전에** 놓는다(D-18 규칙).

## 6. 저장·복원

장면 컬렉션 문서에 `"studio": {"enabled", "previewSceneId", "swap"}`. 없는 문서(옛 파일)는 꺼짐·교체 켬으로 읽는다. 저장 ID가 충돌로 바뀐 장면은 기존 `currentSceneId`와 같은 방식으로 새 ID로 매핑한다. 스튜디오 명령은 컬렉션 쓰기 가능 여부 검사 대상이 아니다(장면 선택·표시와 같은 취급: 적용되고, 쓸 수 있을 때 저장).

## 7. 검증 결과 (2026-12-20)

**실제 테스트**(실제 빌드·실제 호스트·로컬 시험 서버 3개·합성 색상 소스·자동화 입력, 사람 직접 조작 아님):

| 시험 | 결과 |
|---|---|
| `--selftest` (프로토콜 목록 일치·단축키 검증에 스튜디오 동작 2개 포함) | 0 failures |
| vitest | 47/47 (스튜디오 상태 reducer 시험 2개 추가) |
| `?studioTest=1` (`StudioTest.tsx`, 시나리오 31항목) | **31/31, 6회 실행 모두**(첫 실행 29/31: 드래그 허용오차 2 px가 너무 좁았고, "출력 유지" 검사가 시작하지 않은 Local C까지 포함한 **시험 결함** 2건 — 제품 결함 아님, 수정) |
| `?studioTest=2` (재실행 복원·Preview 장면 삭제·종료) | **7/7, 5회 실행**(첫 실행 4/7 = **제품 결함 발견**: `ConfigService::save_content_state`가 `studio` 항목을 문서에 쓰지 않아 재실행 시 꺼짐·교체 켬으로 돌아갔다 → 저장 추가 후 통과) |
| 녹화 프레임(ffmpeg, 4 fps 샘플, 53프레임, 6회 모두 PASS) | 빨강 Program 33~34프레임에 Preview에만 둔 노랑·자홍 **0프레임**, 전환 후 파랑+노랑 19프레임, 파랑→빨강 역행 0, 자홍(전환 후 Preview에만 둔 편집) **0프레임** |
| 서버에서 다시 받은 Local A(ffmpeg 수신 44~45프레임) | 동일 판정 PASS(4회; 앞의 2회는 수신기가 서버에 경로가 생기기 전에 붙어 파일 없음 → 하네스에 재시도 추가) |
| 방송 중(Local A·B + 녹화) 모드 끄기→켜기, Preview 편집, 전환, 교체 | 세 출력 모두 Streaming 유지, 드롭 0 |
| 편집기(자동 드래그)가 Preview 절반에서 선택·이동 | Preview 항목만 이동(Program 장면 항목 수 불변) |
| 정상 종료 | `RESULT ok`, `bnum_allocs=0`(아래 §8 예외 참고) |

시험 항목은 Preview ≠ Program 선택 격리, 중첩 장면 live 판정, 공유 소스 보고, 같은 장면 전환 거부, 모드 꺼짐 거부, 교체 on/off, 일반 모드 복귀 후 `scene.select` 직접 전환, 방송 중 모드 전환 등을 포함한다.

회귀 시험은 §9.

## 8. 알려진 문제·미확정

- **[미확정] `bnum_allocs=1` 간헐**: 스튜디오 시나리오(모드 1·2) 종료 시 `bnum_allocs`를 확인한 12회 중 2회가 1이었다(바이너리를 새로 스테이징한 뒤의 첫 실행들). 이후 연속 8회와, 스튜디오 모드를 켠 채 종료만 하는 시험 5회·아무것도 안 하고 종료만 하는 시험 5회는 모두 0이었고 재현되지 않았다. 해당 실행에는 D-34(연결 직후 끊김)에 해당하는 상황이 없었다(모드 2는 송출 없음). `inc/dec_showing`·약한 참조 쌍을 코드로 점검했으나 원인을 찾지 못했다. 치명 결함은 아니며 Phase 8 장시간·반복 검증에서 재평가한다.
- **[미검증]** 사람이 직접 하는 조작(Preview 절반 마우스 편집감, Program 절반 클릭 무시, 창 크기 변경·고 DPI에서 두 절반의 정렬, 전환 버튼·체크박스 사용감, 단축키 실제 입력)은 확인하지 않았다 → [31](31-manual-verification-checklist.md) 항목 31~33.
- **[미검증]** 실제 플랫폼 송출, 장시간 안정성(Cycle 3).
- Program 절반의 오버레이는 없다(편집 테두리는 Preview 절반만). 브라우저 소스 상호작용 모드는 Preview 장면의 브라우저 소스를 대상으로 한다(공유 소스면 Program에도 보임).
- Preview 절반의 색 정확도: 스크린샷 육안으로 Program과 같은 색(테스트 패턴)을 확인했을 뿐, 수치 비교는 하지 않았다(미리보기는 방송 출력이 아니다).
- 스튜디오 모드에서 장면 목록의 `−`·이동 버튼·장면 메뉴는 **Preview 장면**을 대상으로 한다.

## 9. 회귀 (변경 영향 범위 중심)

변경이 닿은 곳(장면 선택·삭제·저장, 미리보기 그리기·입력, 편집기 대상 장면, 단축키 목록, `scene.changed` 내용)에 맞춰 선정. 모두 같은 실행 방식(`tests/harness/desktop/run-ui-test.sh`, 개발 서버, 로컬 서버 3개, 자동화 입력).

| 시험 | 결과 | 종료 |
|---|---|---|
| 장면·소스 `sceneTest` 1 / 2 (5.2) | 52/52 / 10/10 | `bnum_allocs=0` |
| 미리보기 편집기 `editorTest` 1 / 2 (5.3) | 63/63 / 6/6 | `bnum_allocs=0` |
| 독·필터·전환·단축키 `dockTest` 1 / 2 (5.5) | 99/99 / 8/8 | `bnum_allocs=0` |
| 설정·프리셋 `configTest` 1 / 2 (5.1) | 22/22 / 5/5 | `bnum_allocs=0` |

주의(시험 방법): `configTest`는 내보내기 대화상자를 막으려면 `--dialog-file`(`EXTRA_ARGS`)이, 모드 2는 실행 전 프로필 파일을 읽기 전용으로 만드는 단계가 필요하다. 처음 이 둘 없이 돌려 20/21·3/5가 나왔고(시험 환경 누락, 제품 결함 아님) 갖춘 뒤 22/22·5/5로 다시 확인했다. editorTest 1에서 `FOREIGN pointer msg=0x02A3`(WM_MOUSELEAVE, 자동 드래그 중 캡처 이동) 로그 1건이 있었으나 63/63 통과(D-67 폐기 경로가 처리).

실행하지 않은 것: 오디오(`audioTest`)·플랫폼(`platformTest`)·통합 송출(`integrationTest`)·`profileTest` — 이번 변경이 닿지 않거나(오디오·플랫폼 어댑터) 장시간 시험(Cycle 3)이다.

## 10. 변경 파일

- core: `core/scene/scene_catalog.{hpp,cpp}` (스튜디오 상태, `edit_scene_id`, 전환·교체, 공유/live 계산, 저장·복원)
- 호스트: `engine_controller.{hpp,cpp}` (`studio.*`, `scenes.studio`, 편집 장면), `preview_host.{hpp,cpp}` (좌/우 분할 렌더·입력 영역), `desktop_app.cpp` (창 연결·Program 절반 입력), `scene_editor.cpp` (편집 장면), `config_service.cpp` (`studio` 저장), `hotkeys.cpp` (동작 2개), `protocol.cpp`
- 계약: `apps/desktop/protocol/protocol.json`
- UI: `components/StudioBar.tsx`(신규), `ScenePanel.tsx`, `PreviewArea.tsx`, `state/store.ts`, `protocol/types.ts`, `App.tsx`(단축키·시험 진입), `layout.css`, `i18n/ko.ts·en.ts`, 개발용 `components/StudioTest.tsx`·`DevShot.tsx`
- 시험 도구: `tests/harness/desktop/run-studio-test.py`

## 11. 실행·재현

```bash
# 더블클릭: I:\build\broadcast-studio\desktop-preview\Launch.cmd (스튜디오 모드 버튼은 미리보기 위쪽)
# 자동 시험(Git Bash): 개발 서버·서버 3개·앱·수신기를 직접 띄우고 자기가 만든 프로세스만 종료
export BS_PREVIEW=... BS_MEDIAMTX_EXE=... BS_FFMPEG_BIN=... BS_UI_DIR=...   # tests/harness/local.env.ps1 의 값
py -I tests/harness/desktop/run-studio-test.py --mode 1 --work <dir> --fresh
py -I tests/harness/desktop/run-studio-test.py --mode 2 --work <dir>
```
