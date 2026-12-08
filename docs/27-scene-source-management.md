# 27. 장면·소스 관리 (Phase 5.2)

- 작성일: 2026-12-06. 대상: 데스크톱 앱 v0.1.0-dev, OBS 33.0.3(고정 태그 소스로 API 확인)
- 상태: **구현·자동 시험 통과(로컬, 모의 입력)**. 사람이 직접 조작한 검증은 아직 없음(§7)
- 관련 결정: D-48~D-51([11](11-decision-log.md)), 구조 [24](24-desktop-app-architecture.md), 설정 저장 [26](26-preset-profile-design.md)

## 1. 범위

| 영역 | 구현 |
|---|---|
| 장면 | 생성·삭제·이름 변경·복제·순서 변경, 방송 화면 장면 선택, 마지막 장면·다른 장면 안에 들어 있는 장면 삭제 거부, 재실행 복원 |
| 소스 | 추가(새 소스 / 기존 소스 공유), 제거, 이름 변경, 복제(공유 / 독립), 표시·숨김, 잠금, 순서 변경, 속성 편집, 중첩 장면 순환 참조 방지, 저장·복원 |
| 소스 종류 | 디스플레이·윈도우·게임 캡처, 영상 캡처 장치, 이미지, 미디어 파일, 텍스트(GDI+), 색상, 브라우저, 장면. 오디오 입력·출력 캡처는 Phase 5.2에서 목록에만 있었고(`deferred`) Phase 5.4에서 생성 가능(+ 프로그램 오디오 캡처, [29](29-audio-recording.md)) |
| GUI | 장면·소스 패널 버튼(+ − ⚙ ▲ ▼), 우클릭 메뉴, 소스 유형 선택, 공통 속성 편집 패널, 삭제 확인, 오류 안내(번역된 사유) |
| 범위 밖 | 미리보기에서 마우스로 이동·크기 조절(Phase 5.3), 오디오 장치 관리(5.4), 필터·전환 효과 선택 |

## 2. 구조

웹 비유: `SceneCatalog`가 **DB + 도메인 서비스**, 프로토콜 명령이 **REST API**, React 패널이 **화면**이다. 화면은 응답이 아니라 `scene.changed` 이벤트(엔진에서 다시 읽은 값)로 다시 그린다.

| 위치 | 역할 |
|---|---|
| `core/scene/scene_catalog.*` | 장면·입력 소스 소유(앱 id → libobs 객체), CRUD, 공유·독립 복제, 순환 검사, 컬렉션 문서 ↔ libobs 상태 변환(`load`/`save`) |
| `core/scene/source_properties.*` | `obs_properties` → JSON 기술자, 변경값 검증 후 `obs_source_update` 한 번, 허용 목록 버튼 |
| `core/audio/audio_mixer.*` | `remove` 추가(소스 삭제 시 미터 해제) |
| `core/media/obs_runtime.*` | `start(..., locale)` 선택 인자(기본 en-US, 기존 호출 호환) |
| `apps/desktop/native/src/engine_controller.*` | `scene.*`/`source.*` 명령 처리, 믹서 동기화, `collection_json()`(저장용), 고정 콘텐츠 처리(시계·이동 애니메이션)를 카탈로그 조회로 변경 |
| `apps/desktop/native/src/config_service.*` | 컬렉션 저장을 **엔진 상태 전체 직렬화**로 교체, 엔진이 로드한 컬렉션 id에 저장, 읽기 전용 컬렉션이면 구조 편집 거부 |
| `apps/desktop/native/src/desktop_app.*` | `dialog.openFile`(파일·폴더 선택), `diag.log`(개발 모드 전용), libobs 언어 설정 |
| `apps/desktop/ui/src/components/` | `ScenePanel`, `SourcePanel`, `AddSourceDialog`, `PropertiesPanel`, `ui/Prompt`(이름·확인 대화상자), 진단 `SceneTest`·`DevShot` |
| `apps/desktop/ui/src/app/modal.ts` | 컴포넌트가 연 모달 대화상자 등록 → 미리보기 숨김(D-43 유지) |

### 2.1 명령(프로토콜 v1에 추가)

| 명령 | 파라미터 → 결과 |
|---|---|
| `scene.create` / `scene.rename` / `scene.duplicate` | `{name}` / `{sceneId,name}` / `{sceneId,name}` → `{sceneId}` |
| `scene.remove` / `scene.move` | `{sceneId}` / `{sceneId,index}` |
| `source.types` / `source.listAll` | 제공하는 소스 종류 / 전체 소스(공유 수 `uses` 포함) |
| `source.create` | `{sceneId,type,name,settings?}` → `{sourceId,itemId}`. `settings`는 소스가 화면에 나오기 **전에** 속성 검증 후 적용 |
| `source.addExisting` | `{sceneId,sourceId}` → `{itemId}` (공유, 중첩 장면 포함) |
| `source.remove` | `{sceneId,itemId}` → `{sourceRemoved}` |
| `source.rename` / `source.duplicate` | `{sourceId,name}` / `{sceneId,itemId,independent,name?}` → `{sourceId,itemId}` |
| `source.setLocked` / `source.move` | `{sceneId,itemId,locked}` / `{sceneId,itemId,index}`(index: 위에서부터) |
| `source.getProperties` / `source.setProperties` / `source.pressButton` | `{sourceId}` / `{sourceId,settings}` / `{sourceId,name}` → 속성 기술자(libobs에서 다시 읽음) |
| `dialog.openFile` | `{mode: open\|save\|dir, filter?, defaultPath?}` → `{path}` (취소 = `cancelled\|`) |
| `diag.log` | `{text}` 개발 모드(`--dev-url`)에서만, 시험 결과를 호스트 로그에 기록 |

장면 항목 데이터에 `sourceId, locked, isScene, uses, width, height` 추가. 이벤트는 새로 만들지 않고 `scene.changed`(장면 목록 + 방송 화면 장면의 항목)와 `source.changed`를 사용한다. 거부 사유 키: `last_scene, scene_in_use, cycle, not_duplicable, name_taken, invalid, unsupported_type, deferred_type, create_failed, limit, invalid_value, out_of_range, not_in_list, unknown_property, property_unavailable, unsupported_property, button_not_allowed, read_only`.

## 3. 장면 컬렉션 모델과 저장 (D-48)

- **진실은 엔진**: 편집은 libobs 객체에 바로 적용하고, 1초 안에 `SceneCatalog::save()`로 **컬렉션 전체**를 다시 써서 저장한다(Phase 5.1의 "표시·볼륨만 순서대로 병합"을 대체). 문서의 이름·`template`·`createdAt`은 유지.
- 저장 대상은 **엔진이 로드한 컬렉션 id**(`ContentSpec::scene_collection_id`). 프로필이 다른 컬렉션을 가리키게 바뀌는 순간에도 이전 내용이 새 컬렉션에 덮어써지지 않는다. 설정 명령 처리 전에 밀린 편집을 먼저 저장한다(복제·내보내기가 옛 내용을 복사하지 않게).
- 항목 필드(아래→위 순서): `source, x, y, scaleX, scaleY, rot, alignment, boundsType, boundsAlignment, boundsWidth, boundsHeight, cropToBounds, crop{}, visible, locked, animate?`. Phase 5.1의 `scale`도 읽는다. 변형 값은 5.3 편집기를 위해 지금부터 보존한다.
- 실행 폴더 파일은 `asset:이름`으로 저장(읽을 때 실제 경로로, 저장할 때 다시 `asset:`으로). 실측: 저장 파일에 `asset:test-pattern.png` 등으로 남음.
- **id 공간 통합**: 항목이 입력 소스와 장면을 모두 가리킬 수 있으므로 장면 id와 소스 id는 겹치면 안 된다. Phase 5.1 템플릿은 장면 `browser`와 소스 `browser`가 같은 id였다 → 로드 시 장면 id를 `browser-scene`으로 바꾼다(5.1 문서의 항목은 장면을 가리키지 않으므로 안전). 새 템플릿은 처음부터 `browser-scene`.
- **사용하지 않는 입력 소스는 남기지 않는다**: 마지막 항목을 지우면 소스도 삭제(OBS와 같은 규칙). 로드할 때도 어느 장면에도 없는 소스는 버린다(로그 기록).
- 삭제 보호: 마지막 장면 삭제 거부, 다른 장면 안에 들어 있는 장면 삭제 거부(사용하는 장면 이름 표시). 방송 화면 장면을 지우면 이웃 장면으로 **즉시 전환(cut)** 후 삭제(페이드 중 지워진 장면이 보이지 않게).
- 순환 참조: `would_cycle`이 중첩 장면 트리를 따라가 검사, libobs `obs_scene_add`도 같은 검사를 한다(이중 방어).
- 독립 복제는 설정을 **깊은 복사**해 새 소스를 만든다. `obs_source_duplicate`는 `obs_data_apply`로 중첩 객체(글꼴 등)를 공유하므로 쓰지 않았다(33.0.3 `obs-source.c` 확인). 장면 소스와 `OBS_SOURCE_DO_NOT_DUPLICATE` 소스는 독립 복제 거부(공유 복제는 가능).
- 방송·녹화 중 허용: 장면·소스 생성·삭제·이름·순서·속성 변경, 장면 전환 모두 허용. 장면 컬렉션 **전환**은 Phase 5.1 규칙대로 모든 출력 정지 후에만.
- 한도: 장면 200, 소스 1000(비정상 입력 방지).

## 4. 공통 속성 편집 (D-49)

**동작 원리**: 플러그인은 `get_properties` 콜백으로 "이 소스의 설정 항목 목록"(종류·라벨·범위·목록 값·표시 조건)을 libobs에 알려준다. 웹에 비유하면 **JSON Schema로 폼을 자동 생성**하는 것과 같다. 호스트가 그 목록을 JSON으로 바꿔 보내고, React 폼 하나가 모든 소스의 설정 화면을 그린다.

| 단계 | 내용 |
|---|---|
| 기술자 | `obs_source_properties` → `obs_properties_apply_settings`(표시 조건 콜백 실행, 예: 브라우저 "로컬 파일"이 켜지면 URL 대신 파일 칸) → **보이는 항목만** JSON으로. 값은 `obs_data_get_*`(사용자 값 없으면 기본값) |
| 변경 | 보낸 키마다 속성을 찾아 보임·활성·지원 유형인지, 형식·범위·목록 포함 여부를 검사. 하나라도 틀리면 **아무것도 적용하지 않음**. 통과하면 `obs_source_update` 한 번 |
| 한 묶음 안의 표시 조건 | 값을 여러 차례에 나눠 받아들이며 매번 표시 조건을 다시 계산(예: `is_local_file:false`와 `url`을 한 번에 보내도 됨) |
| 응답 | 변경 후 libobs에서 다시 읽은 기술자(표시 조건이 바뀔 수 있음). 이는 낙관적 표시가 아니라 조회 결과 |
| 취소 | UI가 연 시점 값을 보관했다가 바꾼 키만 되돌림. 서로 숨기는 키(URL/파일)로 묶음이 거부되면 하나씩 되돌림. "소스 추가" 직후 취소는 추가한 항목을 제거 |

| 속성 유형 | 처리 |
|---|---|
| bool, int, float(슬라이더 포함), text(일반·여러 줄·정보), path(열기·저장·폴더), list(목록·라디오·편집 가능), color, color_alpha, font, group(일반·체크) | 지원 |
| text 비밀번호 | 값은 UI로 보내지 않음(있는지만), 새 값 입력만 |
| button | **허용 목록만**(`browser_source/refreshnocache`). 플러그인 콜백을 실행하므로 나머지는 표시만 하고 비활성 |
| button URL 형식, editable_list(미디어 재생 목록 등), frame_rate | "아직 편집할 수 없음"으로 표시, 쓰기 거부 |

- 소스 종류도 **허용 목록**(`kTypes`)으로만 만든다. 런타임에서 버전 붙은 최신 id를 찾는다(`obs_enum_input_types2`, `OBS_SOURCE_DEPRECATED`·`CAP_DISABLED` 제외). 실측: `monitor_capture, window_capture, game_capture, dshow_input, image_source, ffmpeg_source, text_gdiplus_v3, color_source_v3, browser_source`.
- 비디오 소스의 `obs_source_update`는 libobs가 **다음 프레임에 적용**한다(크기는 한 프레임 뒤에 바뀜, 실측). 설정 값은 즉시 반영.
- 대안 비교: 소스별 화면 하드코딩(10종 × 유지보수, 플러그인 변경 추적 불가) / OBS Qt 속성 위젯 재사용(Qt UI를 제품에 넣어야 하고 Cycle 2 교체 불가) / **기술자 + 공통 폼(채택)**: 플러그인이 정의한 그대로, UI 교체 쉬움. 단점: 라벨·배치가 플러그인 문구를 따르고(예: 브라우저 소스 라벨에 "OBS"가 나옴, §7), 일부 유형은 별도 UI가 필요.

## 5. GUI (현재 디자인 시스템 유지)

- 장면 패널: + 추가, − 삭제(방송 화면 장면), ▲▼ 순서. 클릭 = 방송 화면 전환, 더블클릭 = 이름 변경, 우클릭 = 이름·복제·순서·삭제.
- 소스 패널: + 추가, − 제거, ⚙ 속성, ▲▼ 순서, 행마다 잠금·표시 버튼, `공유 N`(같은 소스를 쓰는 항목 수) 배지. 우클릭 = 속성·이름·공유 복제·독립 복제·표시·잠금·맨 위/위/아래/맨 아래·제거.
- 소스 추가: 종류 타일 → "새 소스 만들기(이름)" 또는 "기존 소스 사용(공유)". 장면 종류는 다른 장면 선택. 캡처 종류는 실제 화면이 바로 나올 수 있다는 안내.
- **속성 패널은 모달이 아니다**(D-50): 창 오른쪽에 떠 있고 사각형을 occlusion으로 등록 → 편집 중에도 미리보기가 보이고 변경이 바로 보인다. 이름·삭제 확인·소스 추가 같은 모달은 기존처럼 미리보기를 숨긴다(`Dialog`가 `useModal` 등록).
- 파일·폴더 선택: 경로 속성의 "찾아보기…" → `dialog.openFile` → 호스트가 `IFileOpenDialog`/`IFileSaveDialog`(폴더는 `FOS_PICKFOLDERS`)를 WebView2 콜백 밖에서 연다. libobs 필터 문자열(Qt 형식 `설명 (*.png *.jpg);;…`)을 Win32 형식으로 변환.
- 잠금은 Phase 5.3 편집기에서 위치·크기를 고정하는 용도(Phase 5.3에서 적용, [28](28-preview-editor.md)).
- 플러그인 문구(속성 라벨, 소스 종류 이름) 언어: libobs 시작 언어를 UI 언어로(기본 `ko-KR`, D-51). 언어를 바꾸면 **재시작 후** 반영.

## 6. 검증 (2026-12-06, 자동화 입력 = 모의 테스트, 실제 엔진·실제 빌드)

시나리오는 실제 호스트에서 UI 코드가 명령을 보내고 결과를 호스트 로그에 남긴다(`?sceneTest=1|2&autoQuit=1`, `tests/harness/desktop/run-scene-test.ps1`). 영상은 실행 폴더의 시험 자료(시험 패턴 이미지, 1 kHz 톤, 로컬 HTML)만 사용, 송출은 로컬 MediaMTX(127.0.0.1).

| 항목 | 결과 |
|---|---|
| 네이티브 자체 시험 `--selftest` | 실패 0 (프로토콜 목록에 명령 19개 추가 반영) |
| UI | typecheck·lint 0, vitest 24/24(색 변환·기본 이름 시험 추가) |
| 시나리오 1(CRUD·소스·속성·참조·방송 중·반복) | **52/52**. 종류 10개 제공·오디오 2개 보류, 보류·미지원 종류 거부, 장면 생성·이름·중복 이름 거부·선택·순서, 색상(1920×1080)·이미지·텍스트·미디어(믹서 채널 추가, 피크 > −60 dB)·브라우저(640×360) **실제 출력 크기 확인**, 윈도우 캡처(창 없음)·게임 캡처("특정 창" 모드로 표시 전 설정) 생성과 속성 기술자, 목록 밖 값·범위 초과·없는 속성·잘못된 형식 거부와 "거부된 묶음은 하나도 적용 안 됨", 텍스트·글꼴 변경, 브라우저 URL/파일/너비/높이/FPS/CSS, 한 묶음 안 표시 조건 전환, 새로고침 버튼(허용 목록), 이름 변경, 공유 복제(uses 2)·독립 복제(설정 복사, 따로 변경), 표시·잠금·순서, 공유 항목 하나 제거 시 소스 유지, 장면 복제(소스 공유), 중첩 장면 추가·순환 2종 거부·장면 소스 독립 복제 거부·사용 중 장면 삭제 거부 |
| 방송·녹화 중 변경 | Local A 송출 + 녹화 중 장면 생성·삭제, 소스 추가·속성·순서·이름·제거, 장면 전환, 브라우저 CSS 변경 → 송출 `Streaming` 유지, **드롭 0**. 이 녹화 파일: 1920×1080 60 fps, 362프레임/6.03초, 디코드 오류 0 |
| 브라우저 소스 반복 | 생성·삭제 20회 정상, 종료 후 `obs-browser-page` 잔류 0, `bnum_allocs=0` |
| 시나리오 2(재실행 복원) | **10/10**: 장면 목록·순서, 방송 화면 장면, 항목 순서·중첩 장면, 색상 값, 브라우저 CSS·너비, `asset:` 경로 복원, 장면 간 공유 유지, 장면을 하나만 남기고 삭제 → 마지막 장면 삭제 거부, 남는 소스 0 |
| Phase 5.1 형식 설정 로드 | 기존 템플릿(장면·소스 id `browser` 충돌) → `browser-scene`으로 재지정, 장면 3·소스 8 로드, `bnum_allocs=0` |
| 실제 파일 대화상자 표시 | Phase 5.1 내보내기(저장 대화상자)와 5.2 "찾아보기"(열기 대화상자) 모두 **실제로 표시됨**을 확인(우리 프로세스 PID의 `#32770` 창, PrintWindow 캡처 후 취소). 이 과정에서 빈 `defaultPath`를 거부하던 결함을 발견·수정 |
| Phase 5.1 회귀(`?configTest=1`) | 22/22, 로그·내보내기에서 가짜 키 문자열 0건 |
| 엔진 회귀 | §6.1 |
| 종료 | 모든 실행에서 `RESULT ok app=desktop bnum_allocs=0` |

구현 중 발견·수정: `obs_data_first`가 항목 참조를 올리는데 빈 객체 확인에서 해제하지 않아 `source.create`(설정 포함) 1회마다 할당 1개가 남았다(`bnum_allocs=26` = 생성 26회와 일치) → 해제 추가 후 0.

### 6.1 엔진 회귀

`bs_core` 변경(런타임 `locale` 인자, 믹서 `remove`, 카탈로그)에 따라 전체 대상 빌드(prototypes 포함, 경고 0) 후 Phase 3 멀티 송출 시나리오 일부를 실행(`run-ms-tests.ps1 -Only shared,add-remove,outage,exit-fault`, 출력 엔진은 변경 없음): 모두 `RESULT ok`, 재수신 5건 `max_gap` 17 ms·500 ms 초과 간격 0·디코드 오류 0, `bnum_allocs=0`(exit-fault는 1 = 알려진 OBS 누수 D-34, Phase 5.1과 같음). 나머지 8개 시나리오는 출력 코드가 바뀌지 않아 이번에는 실행하지 않았다.

스크린샷(우리 프로그램 창만 PrintWindow): `I:\build\broadcast-studio\desktop-preview\screenshots\phase5_2\` — `menu.png`(소스 우클릭 메뉴, 미리보기 위 표시), `addSource.png`(소스 종류 선택), `props.png`(브라우저 속성 패널 + 미리보기 동시 표시), `fileDialog.png`·`dlg-export.png`(실제 파일 대화상자).

## 7. 미검증·알려진 제약

- **사람이 직접 조작한 검증 없음**(모든 GUI 조작은 진단 훅·명령으로 대신).
- 디스플레이 캡처·영상 캡처 장치는 자동 시험에서 **만들지 않았다**(개인 화면·카메라). 종류 목록에만 확인, 실제 출력은 미검증. 윈도우·게임 캡처는 "아무것도 잡지 않는" 설정으로 생성·속성까지만 확인, 실제 창·게임 캡처는 미검증.
- 오디오 입력·출력 캡처는 생성 거부(Phase 5.2 당시). Phase 5.4에서 생성 가능해졌고, 장치 id 없는 생성은 `invalid`로 거부된다(회귀 시나리오 기대값 갱신).
- 플러그인 문구에 "OBS"가 포함된 라벨이 있다(예: 브라우저 소스 "OBS를 통해 오디오 조절", 페이지 권한 항목). 제품 브랜딩 문제는 Cycle 2에서 라벨 덮어쓰기 표 등으로 다룬다.
- libobs 언어는 시작 시 고정(언어 변경은 재시작 후 플러그인 문구에 반영).
- 속성 패널이 열린 채 다른 곳에서 그 소스를 지우면 다음 변경 때 "찾을 수 없음" 오류가 표시된다(패널은 닫히지 않음).
- 브라우저 소스 마우스 전달은 위치·배율만 고려(회전·자르기는 5.3). → Phase 5.3에서 회전·자르기·반전 반영, 조작 모드에서만 전달([28](28-preview-editor.md)).
- `editable_list`(미디어 재생 목록, 이미지 슬라이드쇼 소스는 제공 목록에 없음)·`frame_rate` 속성 편집 미지원.
