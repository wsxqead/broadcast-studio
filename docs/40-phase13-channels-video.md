# 40. Phase 13 — 멀티 플랫폼 송출 고도화 · 해상도 설정 (2026-12-21, D-94~D-99)

표기: **[확인]** 공식 문서·소스·실제 실행으로 확인, **[설계]** 설계 제안, **[추정]** 설정 기반 추정, **[미검증]** 확인하지 못함. 실제 외부 플랫폼 송출·계정 로그인·토큰 발급은 하지 않았다(Cycle 3). 새 하위 Phase 없음.

## 1. 플랫폼 어댑터 (D-94)

`native/src/platform_adapters.cpp`에 플랫폼별 지식을 둔다(공통 엔진은 "서버 주소 + 스트림 키"만 안다). 카탈로그에 **공식 페이지에서 읽은 값만** 넣고, 못 읽은 값은 0/빈 문자열(미검증)로 둔다. 조사 2026-12-21(WebFetch로 공식 도메인 직접 읽기, 요약기 경유).

| 플랫폼 | 확인한 것 [확인] | 출처 | 미검증 |
|---|---|---|---|
| YouTube | 최대 4K·60fps, H.264/H.265/AV1, AAC(스테레오 128kbps), 키프레임 2초 권장·4초 초과 금지, 해상도·fps별 최소/권장 비트레이트 표(H.264 구현, AV1/H.265 표는 읽었으나 **검사 미구현**), RTMP/RTMPS(RTMPS 권장), 서버 주소는 방송별 발급 | support.google.com/youtube/answer/2853702, developers.google.com/youtube/v3/live/docs/liveStreams | 세로 방송 조건, 최대 비트레이트, SRT |
| Twitch | 1080p60 6000·1080p30 4500·720p60 4500·720p30 3000 kbps, 키프레임 2초, AAC-LC 최대 160kbps, 최대 1080p·60fps, 인제스트 목록 JSON의 RTMP/RTMPS 템플릿(`rtmps://ingest.global-contribute.live-video.net/app` 기본 주소를 **제안 값**으로만 표시, 자동 입력 안 함) | help.twitch.tv/articles/en_US/Knowledge/broadcasting-guidelines, ingest.twitch.tv/ingests | 세로(듀얼 포맷), 1440p, RTMPS 안내 문구, 최대 비트레이트, 비디오 코덱 명시 |
| SOOP | 서버 `rtmp://stream.soop.live/app/`·2000~8000kbps는 **검색 요약에서만** 확인 → 값 미사용 | (공식 페이지 직접 읽기 실패) | 전부(서버·해상도·비트레이트·키프레임·코덱) |
| CHZZK | 개발자 API에 스트림 키 조회 존재만 확인. 송출 사양 문서 없음, 도움말 접근 차단 | chzzk.gitbook.io/chzzk | 전부 |
| FLEXTV | 공개 송출 사양 없음("방송가이드" 메뉴명만 보임). 회사 내부 정보는 사용하지 않음 | www.flextv.co.kr | 전부 |
| 사용자 지정 | 서버 주소 + 키만 | — | — |

**구현**: 카탈로그 필드(`serverHint`, `protocols`, `maxFps`, `maxHeight`, `keyintRecSec`, `audioMaxKbps`, `account`)와 `check()` 규칙(Twitch 권장 비트레이트 초과·키프레임·최대 높이·fps, 오디오 상한, 세로 방송 미검증 안내, 홀수·범위, 독립 인코더 안내). 미검증 플랫폼은 규칙 없음 + "미검증" 표시. 기존 D-69 원칙(서버 기본값을 임의로 넣지 않음)은 유지: Twitch 주소는 공식 목록에서 읽은 **제안**이며 사용자가 "이 주소 사용"을 눌러야 입력된다.

## 2. 채널 추가·관리 UX (D-96)

- 52px 채널 레일 유지(레일의 `+` → 플랫폼 선택 대화상자). 큰 카드·넓은 패널로 되돌리지 않았다.
- `ChannelAddDialog`: 플랫폼 선택(텍스트 모노그램 + 확인/미검증 배지, **로고 미사용**: 사용 조건 미확인) → 연결 방식 안내(서버 주소 + 스트림 키 직접 입력, 계정 연동 가능 여부) → 이름·서버·키·인코더 방식 → 생성(`config.create` + `secret.set`). 키는 입력 즉시 비우고 자격 증명 관리자에만 저장(D-46 유지). 만든 직후 `preset.check` 결과 표시.
- 같은 플랫폼의 채널 여러 개, 채널별 독립 설정(해상도·비트레이트·키프레임·재연결·오디오 트랙).
- 채널 상세 팝오버: 이름 변경, 편집, **삭제**(프로필에서 빼고 프리셋·키 삭제, 방송 중 불가), 통계 확대(전송량·프레임·시간 추가).
- **공유/독립 인코더**: 프리셋 `video.encoderMode` = `shared`(기본, 설정이 같으면 1개 공유, D-29) | `own`(그 대상 전용). 구현은 `EncoderProfile.own_tag`(프리셋 id)가 인코더 키에 붙어 키가 유일해지는 방식 → 기존 공유 로직·출력 구조 무변경.
- 프로필당 송출 8개 한도는 기존 제약이다. 9번째는 만들어지지만 프로필에 들어가지 않던 문제를 고쳤다: `config.create`가 `addedToProfile`을 돌려주고 UI가 한도 안내·버튼 비활성.

## 3. 선택적 계정 연동 검토 (D-98 일부, **구현 안 함**)

기본 송출은 계정 없이 동작해야 하고 실제 로그인·토큰 발급은 금지이므로 **구현 가능 범위 = 조사와 승인 목록**까지. 카탈로그 `account` 필드는 `needs-app`(소유자 개발자 앱 등록 필요) / `unknown`(공개 API 미확인)이며 UI는 "이번 버전에서 사용 불가"로 안내한다. 조사 2026-12-21, 공식 도메인.

| 플랫폼 | 인증 흐름 [확인] | 시크릿 필요 | 제목·상태 API | 소유자 준비 |
|---|---|---|---|---|
| YouTube | 설치형 앱: 루프백 IP 리디렉션 + PKCE(S256). 커스텀 URI 스킴 지원 중단 | public client 취급, 토큰 교환 `client_secret` optional(**데스크톱 클라이언트가 시크릿 없이 되는지는 시험 계정 검증 필요 — 미확인**) | `liveBroadcasts.update`(제목 snippet.title ≤100자, scope `youtube`/`youtube.force-ssl`), `liveBroadcasts.list`(lifeCycleStatus), 호출당 1유닛/일 10,000 | Google Cloud 프로젝트·API 활성화·OAuth 클라이언트(데스크톱), 민감 scope 검증 심사 여부(**미확인**) |
| Twitch | public client는 Device Code 또는 PKCE만. Implicit·Client Credentials 불가. 루프백 허용 여부 **미확인** | public에서 불필요 | Modify Channel Information(`channel:manage:broadcast`, 제목 ≤140자, `game_id`), Get Streams(scope 없음), Get Stream Key(`channel:read:stream_key`) | 2FA 켠 계정으로 앱 등록(이름 유일), 심사 절차 **미확인** |
| CHZZK | Authorization Code(`/auth/v1/token`), PKCE 문서 없음 | 토큰 요청 본문에 `clientSecret` 포함 → **바이너리에 넣을 수 없어 별도 서버 없이는 불가로 판단(public client 지원 문서 없음)** | `PATCH /open/v1/lives/setting`(제목·카테고리), `GET /open/v1/lives`(방송 중 목록), `GET /open/v1/streams/key` | 개발자 센터 앱 등록, 시크릿 없는 방법 치지직 측 문의 |
| SOOP | 공식 apidoc 404, 파트너 신청·키 발급 언급(검색 스니펫) | 미확인 | 미확인 | 파트너 신청·승인(개인 개발자 가능 여부 불명) |
| FLEXTV | 공개 API 미확인 | — | — | 공식 채널 문의. 연동 불가로 두고 RTMP 수동 입력만 |

**원칙(설계)**: 토큰은 `credential_store`에만(설정·로그·내보내기 금지, 로그에는 출처만), 클라이언트 시크릿은 바이너리·저장소 금지, 외부 전송은 사용자 클릭 시에만, 계정 연동 실패가 송출을 막지 않음. **Opus 자문**: 인증 보안 구조는 구현 단계에서 필요하며 CLAUDE.md §12에 따라 사용자 승인 후 호출한다(이번에는 구현이 없어 호출하지 않음).

## 4. 방송 전 사전 점검 (D-97)

`preflight.run`(읽기 전용, 네트워크 접속·속도 측정 없음)과 대화상자(방송 시작 옆 ✓ 버튼). 값은 **설정 기반 추정**이고 실측은 따로 표시한다.

- 대상별: 필수 설정(서버·키), 플랫폼 규칙 검사(`check()`), 인코더 사용 가능 여부(`obs_get_encoder_codec`), 해상도·fps·비트레이트·인코더 공유/독립.
- 전체: 송출 포함 채널 수, **예상 업로드 = 저장된 (영상+오디오) 비트레이트 합**(프로토콜 오버헤드·회선 속도·GPU 동시 세션 한도 **미반영·미측정**), **실측 업로드 = 송출 중 채널의 엔진 통계 합**(송출 중이 아니면 "-"), 영상 인코더 수·공유 그룹 수, GPU/CPU 인코더 사용, 같은 서버 주소 중복(`dup_server`), 캔버스·출력 검사(`video_rules`).
- NVENC 동시 세션 한도·GPU 성능은 확인하지 못해 경고 근거로 쓰지 않았다 **[미검증]**.

## 5. 장애·재연결 (D-98)

**libobs 33.0.3 소스 확인 [확인]**(`libobs/obs-output.c can_reconnect`, `plugins/obs-outputs/rtmp-stream.c try_connect`, `obs-defs.h`):
- 재연결 시도는 `reconnect` 신호가 **시도마다 1회** 발생 → 세션이 `reconnect_attempt`(현재 장애의 시도 횟수)를 센다. 최대 횟수는 `retryMax`(프리셋 값)로 노출, 한도를 다 쓰면 `OBS_OUTPUT_DISCONNECTED`로 Failed.
- 최초 연결 실패(`CONNECT_FAILED -2`, `BAD_PATH -1`, `INVALID_STREAM -3`)는 libobs가 이미 재연결하지 않고 Failed로 끝낸다. 방송 중 끊김(`DISCONNECTED -5`)만 재연결한다.
- `INVALID_STREAM(-3)`은 `RTMP_ConnectStream` 실패(서버가 발행을 거부)이며 **키 오류만을 뜻하지 않는다**: 직전 연결이 서버에 남아 있어도 같은 결과다. 그래서 **영구 실패(재연결 중단) 판정을 도입하지 않았다** — 재연결 중 이 코드로 재시도를 끊으면 정상 자동 복구를 해친다. `obs_output_set_reconnect_callback`이 33.0.3에 있어 OBS 원본 수정 없이도 가능하지만, **구분 근거가 없어 사용하지 않았다**(승인 요청 사항 없음).
- 구현: 마지막 libobs 종료 코드를 `errorKind`(`bad_path|connect_failed|rejected|disconnected|unsupported|no_space|encode_error|error|start_failed|encoder`)로 분류해 UI가 쉬운 문구로 안내(`rejected`는 키 오류로 단정하지 않는 문구). 개별 송출 장애는 기존 대로 대상별 세션에 격리.

## 6. 상태 모니터링

기존 `output.list` 통계를 사용: 대상별 비트레이트·송출 경과·드롭 프레임·재연결 횟수·연결 상태·인코더 공유 여부·전송량·프레임(상세는 채널 클릭 시), 전체 활성 채널 수(`n/전체`, 상단·레일). 신규 필드는 `reconnectAttempt`, `retryMax`, `stopCode`, `errorKind`. **CPU·GPU 사용량은 엔진이 측정하지 않아 표시하지 않았다**(Phase 12와 동일).

## 7. 해상도 설정 (D-95)

**확인한 기존 제한 [확인]**: 프로필 캔버스 320~3840 × 240~2160, 송출 대상 256~3840 × 144~2160(가로형 전제라 **세로 1080×1920은 되지만 2160×3840은 불가**), 캔버스 = 출력(분리 없음), fps 24/25/30/50/60, 변경은 `EngineController::apply`가 방송·녹화 중 거부.

**변경**: `video_rules.{hpp,cpp}`(순수 함수 + `--selftest`) — 각 변 144(캔버스 240)~4096, 짝수, 화소 수 ≤ 4096×2160(8,847,360). 4K UHD·2160×3840 세로·3440×1440 울트라와이드 가능, 8K·4096² 거부. 프로필 `video.outputWidth/outputHeight`(없음 또는 0 = 캔버스와 동일), `aspectLock`. 캔버스 ≠ 출력이면 libobs 비디오 스레드가 한 번 스케일한다 → 경고(`extra_scale`, 비율이 다르면 `aspect_mismatch`: 화면이 늘어남). 대상별 해상도는 기존 `video.width/height`(인코더 GPU 스케일).

- 프리셋: 16:9·9:16·1:1·4:3·21:9 × SD/HD/FHD/QHD/4K(`ui/src/app/resolution.ts`, vitest), 너비·높이 직접 입력, 가로·세로 바꾸기, 비율 유지(짝수 반올림), 방향·비율 표시. 규칙은 호스트(`video.check`)가 다시 검사하고 UI는 결과만 표시.
- 하드웨어 경고는 **추정**(캔버스 Mpx/s, x264 고해상도·고fps)이며 실제 성능은 측정하지 않는다.
- 방송·녹화 중: UI는 필드를 잠그고 사유 표시, 호스트는 `on_air`로 거부(실측 확인). 미리보기는 `engine.ready` 이벤트 후 새 캔버스로 바뀐다(실제 앱에서 확인).
- 가로↔세로 전환은 장면 소스 위치를 자동 변환하지 않는다(안내 문구).

## 8. 가로·세로 동시 송출 기술 검토 (구현 안 함, **별도 결정 필요**)

이전 기록(Phase 0~3): [02 §](02-reference-analysis.md)·[03](03-technology-comparison.md)·[05](05-system-architecture.md)·[06](06-multistream-design.md)·[20](20-multistream-engine.md) — `obs_view`/Canvas 분기로 가능하다고 기록, 20에서 "이번 단계 제외".

**libobs 33.0.3 소스 확인 [확인]**(`libobs/obs.h`): `obs_canvas_create(name, ovi, flags)`, `obs_canvas_get_video`, `obs_canvas_reset_video`, `obs_canvas_set_channel`, `obs_view_create`/`obs_view_add2(view, ovi)`. 캔버스·뷰마다 **자체 `obs_video_info`(해상도·fps)** 와 `video_t`를 갖는다. `obs_encoder_set_video(enc, video_t*)`로 인코더를 그 `video_t`에 붙일 수 있다.

| 영향 | 내용 |
|---|---|
| 기술적 가능성 | 인코더·출력을 보조 캔버스의 `video_t`에 연결하면 가능 [확인: API 존재, **동작은 미시험**] |
| 장면·편집 | 보조 캔버스는 자체 장면·소스 렌더 대상 필요. 현 `SceneCatalog`·편집기·소스 목록·`edit_scene_id()`(D-72)·스튜디오 모드가 모두 **단일 캔버스**를 전제 → 대규모 변경 |
| 소스 공유 | 같은 소스를 두 캔버스에서 쓰면 필터·오디오 변경이 양쪽에 반영, 장면 항목 위치는 캔버스별 |
| 인코더 공유 | 캔버스가 다르면 `video_t`가 달라 **인코더 공유 불가**(인코더 키에 캔버스 필요, D-29 확장) → GPU 세션·부하 2배 |
| 프레임 비용 | 렌더 그래프를 캔버스마다 실행 → GPU·CPU 부하 증가(미측정) |
| 미리보기 | 미리보기·Program/Preview(D-73)는 메인 캔버스 한 개에 묶임 |
| 출력 구조 | CLAUDE.md §4(스튜디오 모드: 두 번째 캔버스·인코더 추가 금지)와 충돌 → **기존 결정을 뒤집는 근거와 승인이 필요** |
| 대안(저비용) | 세로 전용 프로필을 따로 만들어 전환하는 방식(이번 단계 구현). 같은 방송에서 가로·세로 동시 송출은 불가 |

**권고(설계)**: 다중 캔버스는 PoC(캔버스 1개 추가 + 인코더 1개 + 로컬 MediaMTX 수신 확인)로 부하·안정성을 먼저 재고 별도 승인 후 결정. 이번 단계는 단일 캔버스 가로↔세로 전환·자유 해상도까지.

## 9. 검증 (2026-12-21)

**실제 앱 + 로컬 MediaMTX 3대 + 가짜 키(모의 시험, 실제 플랫폼 아님)**, 모두 `bnum_allocs=0`:

| 시험 | 결과 |
|---|---|
| `p13Test` 1(카탈로그·해상도 규칙·호스트 검증·채널 관리·사전 점검·세로 캔버스·방송 중 변경 거부·오류 분류·UI 흐름) | 59/59 |
| `p13Test` 2(재시작 후 복원 + 정리) | 8/8 |
| `p13Test` 3(재연결 진행: 우리가 띄운 MediaMTX srv1만 14초 중지·재시작) | 5/5, 시도 1→3, 복구 후 `reconnects=1` |
| 서버 수신(ffprobe, 송출 중) | **H.264 720×1280 @30**(캔버스 1080×1920·출력 720×1280) |
| 회귀: platformTest 1·2 | 39/39·6/6 (카탈로그 단언 갱신: Twitch 추가, 미지원 어댑터 예시를 `bogus-platform`으로) |
| 회귀: configTest 1·2(`--dialog-file`, 읽기 전용 프로필) | 22/22·5/5 |
| 회귀: audioTest 1·2, sceneTest 1·2 | 66/66·9/9, 52/52·10/10 |
| `--selftest`(video_rules 포함) | 0 실패 |
| vitest·tsc·eslint | 102건 통과·오류 0 (`resolution.test.ts` 7건 신규) |
| 제품 빌드 `npm run build` | 성공, 제품 번들에 시험 컴포넌트 없음(검색 일치는 번역문 "Measured"뿐) |
| 스크린샷(우리 창만) | `I:\test-media\p13\shots\`: channelAdd·channelAddTwitch·preflight·video·portrait·portraitMain |

처음 시험에서 발견·수정한 것: 프로필 8개 한도 초과 시 조용히 누락(→ `addedToProfile` + UI 안내), 채널 삭제가 프로필 참조 때문에 거부(→ 프로필에서 먼저 제거), 시험의 정규식·선택자 오류. configTest는 `--dialog-file`·읽기 전용 프로필이 필요(docs/33 기록)한데 처음 빠뜨려 20/21·3/5가 나왔고 환경을 갖춘 뒤 22/22·5/5.

### 미검증·한계
- 실제 외부 플랫폼 송출·계정 로그인·토큰 발급, 실제 신뢰 인증서 RTMPS 경로, 플랫폼 서버가 세로 영상을 받는지.
- 사람이 직접 마우스로 조작한 체험(자동화 클릭·스크린샷만), 고DPI·다중 모니터, 라이트 테마 전 화면, 장시간 안정성(Cycle 3).
- 하드웨어 경고·예상 업로드는 추정(GPU 성능·NVENC 동시 세션 한도·회선 속도 미측정). 재연결 시험은 서버 프로세스 중지(로컬)이며 실제 네트워크 단절·서버 장애와 다를 수 있다. 세로 캔버스에서 장면 소스 자동 재배치 없음. 다중 캔버스 미구현.
- YouTube AV1/H.265 비트레이트 표는 읽었지만 검사 규칙은 H.264만.

## 10. 변경 파일

- 신규: `native/src/video_rules.{hpp,cpp}`, `ui/src/app/resolution{,.test}.ts`, `ui/src/components/{VideoSettings,ChannelAddDialog,PreflightDialog,FindingList,P13Test}.tsx`, `ui/src/i18n/p13.ts`, `tests/harness/desktop/run-p13-reconnect.sh`, 이 문서
- 수정(네이티브·core): `platform_adapters.cpp`, `config_service.{cpp,hpp}`(검증 완화·`video.check`·`preflight.run`·`addedToProfile`·인코더 방식), `engine_controller.cpp`(출력 크기 변경 감지·신규 통계 필드), `protocol.cpp`, `core/output/output_session.{hpp,cpp}`(재연결 시도·오류 분류), `core/encoder/encoder_manager.{hpp,cpp}`(`own_tag`), `native/CMakeLists.txt`, `main.cpp`(selftest)
- 수정(UI·계약): `protocol/protocol.json`, `protocol/types.ts`, `App.tsx`, `app/context.ts`, `ChannelRail.tsx`, `BroadcastBar.tsx`, `ConfigManager.tsx`, `DevShot.tsx`, `PlatformTest.tsx`, `testing/TestLayer.tsx`, `layout.css`, `i18n/{ko,en}.ts`, `state/store.test.ts`
