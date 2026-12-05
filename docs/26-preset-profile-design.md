# 26. 프리셋·프로필 데이터 구조 설계 (Phase 5.1 구현 대상)

- 작성: 2026-12-06 (Phase 4.1)
- 상태: **확정(D-46, 2026-12-06 승인) · Phase 5.1에서 구현** — 구현 결과와 설계와 달라진 점은 §11
- 관련: [24](24-desktop-app-architecture.md)(UI↔호스트 구조), [25](25-phase4_1-execution-log.md)(Phase 4.1 기록), [20](20-multistream-engine.md)(출력·인코더 공유), D-46

이 문서의 표기: **확인된 사실**(현재 코드·실측), **설계 제안**(이번에 정하는 것), **미확정**(5.1 착수 때 확인할 것).

## 1. 현재 상태 (확인된 사실)

- 송출 대상 Local A/B/C, 장면 3개, 영상 1920×1080 60fps는 `engine_controller.cpp`에 **코드로 고정**되어 있다. 저장·복원하는 사용자 설정은 없다.
- UI 쪽에는 테마·언어·미리보기 켜짐·패널 크기(Phase 4.1)만 WebView2의 `localStorage`에 있다.
- 스트림 키는 가짜 값(`bs-ms-A` 등)이며 화면에는 `••••••`로만 표시한다.

## 2. 개념 구분

웹 서비스로 비유하면, 아래 항목은 각각 **독립된 리소스(테이블)**이고 프로필은 다른 리소스를 **ID로 참조**하는 "조합 문서"다.

| 개념 | 한 줄 정의 | 담는 것 | 담지 않는 것 |
|---|---|---|---|
| **프로그램 공통 설정** (`app`) | 프로필과 무관한 프로그램 전체 설정 | 언어, 테마, 마지막 프로필 ID, 마지막 작업 공간 ID, 로그 수준, 녹화 기본 폴더 | 방송 내용 |
| **작업 공간** (`workspace`) | 화면 배치 | 패널 크기(Phase 4.1 splitter 값), 미리보기 켜짐, 표시할 패널 | 엔진 설정 |
| **방송 프로필** (`profile`) | "이 방송 환경" 한 벌 | 영상 설정(캔버스·출력 해상도·FPS), 사용할 장면 컬렉션 ID, 송출 프리셋 ID 목록(대상별 사용 여부), 녹화 프리셋 ID, 오디오 프리셋 ID | 장면 내용 자체, 키 |
| **장면 컬렉션** (`sceneCollection`) | 장면·소스 묶음 | 장면, 소스(종류·설정), 장면 항목(위치·크기·표시), 전환 효과 | 송출·녹화 설정 |
| **송출 프리셋** (`streamPreset`) | 송출 대상 1개 | 표시 이름, 플랫폼 어댑터 ID와 어댑터 설정(서버 주소 등), 인코더 설정(코덱·비트레이트·키프레임·프리셋), 출력 해상도·FPS 분주, 오디오 비트레이트, 재연결 정책, **자격 증명 참조 ID** | 스트림 키 값 |
| **녹화 프리셋** (`recordingPreset`) | 녹화 방식 | 파일 이름 규칙, 컨테이너, 인코더(송출 인코더 공유 허용 여부 또는 자체 설정), 분할 | 폴더의 개인 경로(공통 설정의 기본 폴더 참조) |
| **오디오 프리셋** (`audioPreset`) | 오디오 장치와 채널 | 데스크톱·마이크 장치 ID, 채널별 볼륨·음소거·모니터링, 샘플레이트 | 장면별 미디어 소스 볼륨(장면 컬렉션 소유) |

### 참조 관계

```text
app ──(lastProfileId)──▶ profile ──(sceneCollectionId)──▶ sceneCollection
 │                         ├──(outputs[].streamPresetId)──▶ streamPreset ──(credentialRef)──▶ [보안 저장소]
 │                         ├──(recordingPresetId)────────▶ recordingPreset
 │                         └──(audioPresetId)────────────▶ audioPreset
 └──(lastWorkspaceId)────▶ workspace
```

- 참조는 항상 **ID(UUID)**로 한다. 이름은 바꿔도 참조가 깨지지 않는다.
- 하나의 프리셋·장면 컬렉션을 여러 프로필이 함께 쓸 수 있다(예: "유튜브 1080p" 송출 프리셋을 프로필 두 개가 공유).
- 작업 공간은 프로필과 분리한다(같은 화면 배치로 다른 방송을 하는 경우가 더 흔하다). 프로필별 작업 공간이 필요하면 5.1 이후 `profile.workspaceId`(선택)를 추가한다 — **미확정**.

## 3. 저장 위치와 파일 형식 (설계 제안)

- 위치: `%APPDATA%\<제품 폴더>\` — 제품 폴더 이름은 `product.json`에서 만든다(제품명 하드코딩 금지). 개발 버전은 별도 폴더(`…-dev`)로 정식 버전과 섞이지 않게 한다.
- **엔티티 1개 = 파일 1개.** 한 파일이 손상돼도 다른 설정은 살아남는다.

```text
%APPDATA%\<제품>\
  app.json
  workspaces\<id>.json
  profiles\<id>.json
  scene-collections\<id>.json
  presets\stream\<id>.json
  presets\recording\<id>.json
  presets\audio\<id>.json
  backup\…          직전 버전(.bak)과 마이그레이션 전 원본
  corrupt\…         읽지 못한 파일 격리
```

- 모든 파일에 공통 머리말:

```json
{
  "schema": "streamPreset",
  "version": 1,
  "id": "3f0c2a5e-6b1d-4c1e-9a77-0d9a8f1f2b10",
  "name": "Local B",
  "createdAt": "2026-12-06T01:00:00Z",
  "updatedAt": "2026-12-06T01:00:00Z"
}
```

- 송출 프리셋 예(키 값 없음, 참조만):

```json
{
  "schema": "streamPreset", "version": 1, "id": "…", "name": "Local B",
  "service": { "adapter": "custom-rtmp", "settings": { "server": "rtmp://127.0.0.1:1936/live" } },
  "credentialRef": "stream/3f0c2a5e-…",
  "video": { "encoder": "nvenc_h264", "bitrateKbps": 6000, "keyintSec": 2, "rateControl": "CBR", "width": 1920, "height": 1080, "fpsDivisor": 1, "scale": "gpu" },
  "audio": { "bitrateKbps": 160 },
  "reconnect": { "enabled": true, "retryDelaySec": 2, "maxRetries": 25 }
}
```

- 프로필 예:

```json
{
  "schema": "profile", "version": 1, "id": "…", "name": "개발 테스트",
  "video": { "baseWidth": 1920, "baseHeight": 1080, "fps": 60 },
  "sceneCollectionId": "…",
  "outputs": [ { "streamPresetId": "…", "enabled": true }, { "streamPresetId": "…", "enabled": false } ],
  "recordingPresetId": "…",
  "audioPresetId": "…"
}
```

- `service.adapter`가 플랫폼 구분의 유일한 자리다. Phase 6의 YouTube·FLEXTV·SOOP·CHZZK·Twitch는 **어댑터**(서버 목록·키 안내 제공)로 추가하고 공통 스키마에 플랫폼 전용 필드를 넣지 않는다(CLAUDE.md §6·§11).
- 인코더 공유는 지금처럼 프로필 적용 시 `EncoderProfile`(D-26)로 자동 판단한다. 프리셋에 "공유" 플래그를 두지 않는다.

### 누가 파일을 읽고 쓰는가

- **C++ 호스트만** 파일을 읽고 쓴다. UI는 프로토콜 명령으로 요청하고 결과는 이벤트로 받는다(D-41 원칙 유지). UI(WebView)가 파일 시스템에 직접 접근하지 않는다.
- Phase 4.1의 `localStorage` 값(테마·언어·미리보기·패널 크기)은 5.1에서 `app`·`workspace`로 옮기고, 첫 실행 때 한 번 가져온다.

## 4. 스트림 키·인증 정보 (설계 제안)

| 방식 | 동작 원리 | 장점 | 단점 |
|---|---|---|---|
| **Windows 자격 증명 관리자** (`CredWriteW`, generic credential) | OS가 사용자별로 암호화 보관(내부적으로 DPAPI). 웹으로 치면 브라우저의 비밀번호 저장소 | 표준 위치, 사용자가 제어판에서 보고 지울 수 있음, 구현 간단 | 항목당 2,560바이트 제한(키는 충분, 긴 OAuth 토큰은 부족할 수 있음) |
| DPAPI 파일 (`CryptProtectData`, CurrentUser) | 사용자 로그인 비밀로 암호화한 파일 | 크기 제한 없음 | 파일 관리·정리를 직접 해야 함 |
| 설정 JSON에 평문 | — | — | **사용하지 않는다** |

- 권장: **스트림 키 = 자격 증명 관리자**(대상 이름 `<제품>/stream/<presetId>`). Phase 6에서 2.5 KB를 넘는 토큰이 필요하면 그 항목만 DPAPI 파일로 저장한다.
- 프리셋 파일에는 `credentialRef`만 둔다. 키 값은 설정 파일·로그·이벤트·내보내기에 나타나지 않는다.
- UI에는 키를 **쓰기 전용**으로 다룬다: `secret.set {ref, value}`로 보내고, 읽을 때는 `hasSecret: true`와 마스킹 표시만 받는다. 호스트 로그는 이 명령의 파라미터를 기록하지 않는다.
- 프리셋 복제 시 키는 **복사하지 않는다**(새 프리셋은 "키 없음"으로 시작, 사용자가 다시 입력). 삭제 시 해당 자격 증명도 지운다.

## 5. 동작별 규칙 (설계 제안)

| 동작 | 규칙 |
|---|---|
| 생성 | 빈 값 또는 템플릿에서. 새 UUID, 이름 중복이면 "이름 (2)" |
| 이름 변경 | `name`만 바뀐다. ID·참조 유지 |
| 복제 | 새 UUID, 이름 "… 복사본". 키는 복사하지 않음. 프로필 복제는 참조만 복사(프리셋·장면 컬렉션 공유) — "깊은 복제"는 선택 옵션 |
| 삭제 | 확인 필요. 다른 항목이 참조 중이면 거부하고 참조하는 프로필 목록을 보여 준다. 사용 중(방송 중 프로필의 출력)이면 거부. 삭제한 파일은 `backup\`에 보관 |
| 선택·적용 | 프로필 적용 = 영상 재설정(`obs_reset_video`) + 장면 컬렉션 로드 + 출력 재구성. **아무 출력·녹화도 활성이 아닐 때만** 허용 |
| 재실행 복원 | `app.lastProfileId` → 없거나 손상되면 첫 번째 프로필 → 하나도 없으면 기본 프로필을 만든다. 출력은 복원해도 **자동 시작하지 않는다** |
| 내보내기 | 선택한 프로필 + 참조하는 장면 컬렉션·프리셋을 한 JSON 묶음(`{"format":"export","version":1,"items":[…]}`)으로. **인증 정보는 기본적으로 제외**(키 포함 옵션은 Cycle 1에서 만들지 않음). 로컬 파일 경로(이미지·미디어)는 목록으로 표시 |
| 가져오기 | 스키마 검사 → 모든 ID를 새 UUID로 바꾸고 참조를 다시 연결(기존 항목과 충돌 없음) → 이름 충돌은 "(2)". 키는 "키 없음" 상태로 들어온다. 없는 미디어 파일은 경고 |

### 방송 중 변경 가능 여부

호스트가 규칙을 강제하고(`rejected` 오류), UI는 같은 규칙으로 버튼을 비활성화한다.

| 변경 | 방송·녹화 중 | 이유 |
|---|---|---|
| 장면 전환, 소스 표시·설정, 볼륨·음소거 | 가능 | 지금도 가능(Phase 4 실측) |
| 이름 변경, 작업 공간·테마·언어 | 가능 | 엔진과 무관 |
| 송출 중이 **아닌** 대상의 프리셋 편집, 새 송출 프리셋 추가 | 가능 | 해당 출력만 다음 시작 때 반영(D-27: 시작마다 새 output) |
| 송출 중인 대상의 서버·키·인코더·비트레이트 | 불가(정지 후) | 출력·인코더 재생성 필요. 비트레이트 실시간 변경은 5.1 이후 검토 — **미확정** |
| 녹화 프리셋 | 녹화 중 불가, 다음 녹화부터 반영 | |
| 프로필 전환, 캔버스 해상도·FPS, 오디오 샘플레이트, 장면 컬렉션 전환 | 모든 출력·녹화 정지 후에만 | `obs_reset_video`/오디오 재설정은 활성 출력이 있으면 실패(libobs) |
| 사용 중인 프리셋·장면 컬렉션 삭제 | 불가 | 참조 무결성 |

## 6. 스키마 버전·손상 복구 (설계 제안)

- 파일마다 `version`. 호스트에 `migrate_vN_to_vN+1()` 함수를 차례로 둔다. 읽을 때 최신으로 올리고, **올리기 전 원본을 `backup\`에 보관**한 뒤 최신 형식으로 저장한다.
- 이 프로그램보다 **새 버전** 파일이면 읽기 전용으로 열고 덮어쓰지 않는다(다운그레이드 시 데이터 손실 방지).
- 저장은 원자적으로: 임시 파일에 쓰기 → `FlushFileBuffers` → `ReplaceFileW`(직전 파일은 `.bak`). 전원이 꺼져도 "옛 파일 또는 새 파일" 중 하나는 온전하다.
- 읽기 실패(JSON 오류·필수 필드 없음) → `.bak` 시도 → 그것도 실패하면 파일을 `corrupt\<이름>.<시각>.json`으로 옮기고 기본값으로 계속한다. UI에 `settings.recovered` 이벤트로 알린다. 손상 파일을 조용히 덮어쓰지 않는다.
- 모든 값은 읽을 때 검증·보정한다(Phase 4.1 `sanitizeLayout`와 같은 원칙: 알 수 없는 키 무시, 범위 밖 값은 제한).

## 7. 개발 테스트용 프리셋 분리

- 지금 코드에 고정된 Local A/B/C·테스트 장면 3개·1080p60을 **"개발 테스트" 템플릿**으로 옮긴다. 엔진 코드에는 고정 대상이 남지 않는다.
- 템플릿은 코드(또는 실행 폴더의 JSON)에 있고, 개발 실행 폴더(`desktop-preview`)에서 처음 실행할 때 "개발 테스트" 프로필을 만든다. 정식 제품의 기본 프로필은 "빈 장면 + 송출 대상 없음"이다 — **미확정**(Cycle 2 첫 실행 경험과 함께 결정).
- 가짜 키(`bs-ms-A` 등)도 일반 키와 같은 경로(자격 증명 관리자)로 저장해 실제 경로를 시험한다. 시험 후 정리 명령을 둔다.

## 8. 프로토콜 확장 초안 (5.1)

| 명령 | 설명 |
|---|---|
| `settings.get` / `settings.set` | 프로그램 공통 설정 |
| `workspace.get` / `workspace.save` | 작업 공간 |
| `profile.list` / `create` / `rename` / `duplicate` / `delete` / `apply` | 프로필 |
| `preset.list` / `create` / `update` / `rename` / `duplicate` / `delete` (`kind`: stream·recording·audio) | 프리셋 |
| `sceneCollection.list` / `create` / `rename` / `duplicate` / `delete` | 장면 컬렉션 |
| `secret.set` / `secret.clear` | 키 저장·삭제(값은 응답·로그·이벤트에 나오지 않음) |
| `config.export` / `config.import` | 내보내기·가져오기(파일 선택은 호스트의 네이티브 파일 대화상자) |

이벤트: `profile.changed`, `presets.changed`, `sceneCollections.changed`, `settings.changed`, `settings.recovered`. 명령 추가 규칙은 기존과 같다(`protocol.json` + C++ 목록 + TS 목록, `--selftest`·`npm test`).

## 9. UI 접근 (Cycle 1 수준)

- 상단 바에 현재 프로필 이름 + 전환 메뉴(방송 중이면 비활성, 이유 툴팁).
- "프로필·프리셋 관리" 대화상자: 왼쪽 목록(프로필 / 송출 / 녹화 / 오디오 / 장면 컬렉션 탭), 오른쪽 편집 폼, 아래 생성·복제·이름 변경·삭제·내보내기·가져오기. 디자인은 Cycle 2에서 다시 만든다.
- 송출 대상 패널의 각 카드는 "프로필의 출력 항목"을 보여 주고, 카드에서 프리셋 편집 대화상자로 간다.
- 대화상자는 모달이므로 미리보기는 숨겨진다(D-43). 메뉴·툴팁은 occlusion으로 미리보기 위에 표시된다(D-45).

## 10. Phase 5.1 구현 순서 제안

1. 호스트 `SettingsStore`(원자적 저장·백업·손상 격리·검증) + 단위 시험(손상 파일·새 버전 파일·전원 차단 모의)
2. 스키마 v1 정의(위 예시) + 개발 테스트 템플릿, 엔진의 고정 대상 제거
3. 자격 증명 저장(`secret.*`) + 로그 마스킹 시험
4. 프로필 적용·복원(재실행 복원, 방송 중 거부 규칙)
5. 프로토콜·UI(목록·편집·생성·복제·삭제), `localStorage` 이전
6. 내보내기·가져오기(ID 재할당, 키 제외)
7. 회귀: Phase 2·3·4 시험 + 재실행 복원 시험 + 실제 송출(로컬 서버) 재수신 검사

## 11. Phase 5.1 구현 결과 (2026-12-06)

### 구현 위치

| 파일 | 역할 |
|---|---|
| `apps/desktop/native/src/settings_store.*` | 파일 저장소: 엔티티별 파일, 원자적 저장(임시 파일 → `FlushFileBuffers` → `ReplaceFileW`, 직전본 `.bak`), 손상 시 `.bak` 복원 또는 `corrupt/` 격리, 새 버전 파일 읽기 전용, v0→v1 이전 |
| `apps/desktop/native/src/credential_store.*` | Windows 자격 증명 관리자(`CredWriteW`/`CredReadW`/`CredDeleteW`, 사용자·이 PC 한정) |
| `apps/desktop/native/src/config_service.*` | 검증·참조 무결성·방송 중 제한·개발 테스트 템플릿·엔진 적용·내보내기/가져오기 |
| `apps/desktop/native/src/engine_controller.*` | 고정 콘텐츠 제거. `ContentSpec`(영상·장면 컬렉션·출력·녹화)으로 시작, `apply`/`set_output`/`remove_output`/`set_recording`, 장면·표시·볼륨 상태(`content_state`) |
| `core/media/obs_runtime.*` `reset_video`, `core/multistream/multistream_controller.*` `remove_now` | 프로필의 캔버스 변경, 같은 id로 출력 재구성 |
| `apps/desktop/ui/src/components/ConfigManager.tsx` | 관리 화면(파일 메뉴·상단 프로필 메뉴·송출 대상 카드의 "편집"에서 열림) |

### 설계와 달라진 점·정한 세부 사항

- 저장 위치: `%APPDATA%\<제품명> (dev)\settings`(개발 버전). 시험은 `--settings-dir`로 분리한다.
- 자격 증명 대상 이름: `<제품명> (dev)/<scope>/stream/<presetId>`. `scope`는 `app.json`의 임의 값이라 설정 폴더가 다르면 키도 섞이지 않는다. 프리셋 파일에는 `credentialRef`를 두지 않는다(대상 이름은 프리셋 id에서 계산).
- 복구 알림은 별도 이벤트(`settings.recovered`) 대신 `config.list`·`config.changed` 결과의 `recovered` 목록으로 전달한다(UI 시작 전 발생하는 일이라 이벤트는 놓칠 수 있음).
- 프로토콜: 명령 15개(`settings.get/set`, `workspace.get/save`, `config.list/create/update/rename/duplicate/delete/export/import`, `profile.apply`, `secret.set/clear`)와 이벤트 `config.changed`. 거부는 `reason|detail` 메시지로 보내고 UI가 번역한다(`app/errors.ts`).
- 파일 대화상자(내보내기·가져오기)는 WebView2 콜백 밖에서 연다(모달 루프 재진입 방지). 자동 시험은 `--dialog-file`로 경로를 미리 준다.
- 장면 컬렉션은 이름 변경·복제·삭제만 한다(장면·소스 편집은 장면 편집기 단계). 장면 선택·소스 표시·볼륨·음소거는 바뀌면 1초 안에 컬렉션에 저장되어 재실행 때 복원된다.
- 오디오 프리셋은 48 kHz·장치 "연결 안 함"만 허용(장치 선택은 후속 단계).
- 프로필의 "전체 시작에 포함"(`outputs[].enabled`)이 `output.startAll` 대상을 정한다. 키가 없는 대상은 시작을 거부한다(`no_key`).
- 첫 실행(프로필 없음) 또는 사용 중 프로필을 읽을 수 없고 다른 프로필도 없으면 "개발 테스트" 템플릿을 만든다(Local A/B/C, 가짜 키는 자격 증명 관리자에 저장).
- 종료 시 설정 서비스를 `obs_shutdown` 전에 해제한다(문서가 `obs_data`라 늦게 해제하면 `bnum_allocs`에 잡힘 — 구현 중 발견·수정).

### 검증 (2026-12-06, 자동화 입력·로컬 서버·가짜 키)

| 항목 | 결과 |
|---|---|
| 자체 시험 `--selftest` | 32/32 (프로토콜 17, 설정 저장소 10: 저장·`.bak`·저장 실패 시 기존 유지·잘못된 id·손상 복원·격리·새 버전 읽기 전용·v0 이전, 자격 증명 5) |
| UI | typecheck·lint 0, vitest 22/22 |
| 시나리오 1(`?configTest=1`, 실제 호스트) | 22/22: 템플릿, 생성+프로필 추가→엔진 출력 생성, 수정, 키 없이 시작 거부, 키 저장(스냅숏에 값 없음), 이름 변경·복제(키 미복사), 참조 중 삭제 거부, 잘못된 서버 거부, 저장한 키로 실제 송출, 송출 중 수정·키 변경·프로필 전환·캔버스 변경 거부, 다른 대상은 송출 중에도 수정, 프로필에서 제거→엔진 출력 제거, 삭제(키 삭제 포함), 1280×720@30 프로필 적용·복귀, 사용 중 프로필 삭제 거부, 내보내기·가져오기(새 id, 키 없음) |
| 시나리오 2(재실행) | 5/5: 프로필·장면 복원, 읽기 전용 파일 저장 거부 → 파일 해시 그대로, 메모리 값 그대로 |
| 손상 복구 | 장면 컬렉션 손상 → `.bak`에서 복원, 원본은 `corrupt/`. 프로필 손상(백업 없음) → 격리 후 남은 프로필로 시작 |
| 키 노출 | 호스트 로그·설정 파일·내보내기 파일에서 가짜 키 문자열 0건 |
| GUI | 파일 메뉴 → 관리 화면, 송출 대상 탭(키는 입력만, "저장됨" 표시) — 스크린샷 |
| 데스크톱 회귀 | 프리셋 기반 A/B/C 전체 시작 + 녹화: B 재수신 디코드 오류 0·최대 간격 17 ms, 녹화 1128프레임/18.8초(60fps) 디코드 오류 0, 출력 지연 프레임 4(시작 직후, Phase 4와 같은 수준), 종료 `bnum_allocs=0` |
| 엔진 회귀(core 변경: `reset_video`·`remove_now`) | Phase 3 멀티 송출 12개 시나리오 모두 `RESULT ok`, 재수신 15건 디코드 오류·500 ms 초과 간격·dts 경고 0, exit-fault `bnum_allocs=1`(알려진 OBS 누수 D-34, 해결 아님). Phase 2 녹화 시나리오 `RESULT ok` |

### 미검증·남은 일

- 사람이 직접 조작한 검증, 네이티브 파일 대화상자를 실제로 띄운 내보내기·가져오기(시험은 `--dialog-file`)
- 실제 방송 플랫폼 키(외부 송출 금지), 2.5 KB 초과 토큰(Phase 6)
- 장면·소스 편집, 오디오 장치, 비트레이트 실시간 변경(후속 단계)
