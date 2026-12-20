# Cycle 2 로드맵 검토안 (2026-12-20)

> 상태: **제안 — 소유자 승인 대기.** 번호·범위는 확정이 아니다. 제품명·로고·디자인 구현·스킬 설치는 시작하지 않았다. 표기: *확인*(이번 세션에 직접 확인), *제안*(설계 제안), *추정*, *미확정*.
> 출처: [36](36-phase8-cycle1-closure.md)의 Fable·Opus 자문 결과를 재사용했고 새 자문은 하지 않았다.

> **번호 갱신(2026-12-20, D-87)**: 이 제안의 Phase 10~18 번호·주제는 소유자가 확정한 Cycle 2 구성으로 대체되었다(Phase 9.0 기반 정비·9.1 이후 브랜드, Phase 12~16 = [10-roadmap](10-roadmap.md) "Cycle 2 제품 방향 추가"). §3 표에서 **9.0만 유효**하며 나머지 행은 참고용이다(확정 구조는 [10-roadmap](10-roadmap.md) "Phase 9.0~18 구조", 충돌 시 docs/10 우선). Phase 9.0 결과는 §8.

## 1. Cycle 1 최종 상태

- configTest 2 재검증(1회, 정상 준비 조건): 모드 1을 `--fresh`·`--dialog-file`로 먼저 실행(22/22) → 프로필 파일 읽기 전용 설정 → 모드 2 **5/5 통과**. 실제 앱·로컬 MediaMTX 3대·가짜 키, 시험 후 자격 증명 3건(해당 scope만) 정리, 읽기 전용 해제, 우리가 띄운 개발 서버 종료 확인. 작업 폴더 `I:\test-media\p20-config`.
- **회귀 결함은 발견되지 않았다.** 단 모드 2 종료 시 `bnum_allocs=1`(`late`도 1)이 다시 관찰됐다. 이미 Cycle 3으로 이관한 항목이며 해결로 처리하지 않는다(재관찰 횟수 갱신: 이번 포함 6회 중 2회).
- 지시한 이관·유지 항목(O-16 부분 완료, 이름 공간·mutex는 Cycle 2 설계, OBS 모듈 외부 접속 미확인 유지, 법률·라이선스 출시 전 필수)은 docs/10·36에 그대로 반영돼 있다.

## 2. 소유자 안 vs docs/36 §10 초안

| 소유자 안 | docs/36 대응 | 판단(제안) |
|---|---|---|
| 9 제품 전략·브랜드 | 2.1 | 일치. 경쟁 분석·타깃·차별점(전략)이 초안에 없어 추가 |
| 10 미리보기 기술 검증 | 2.2 | 일치. **디자인보다 먼저** 끝나야 하므로 9와 병행 |
| 11 디자인 시스템 | 2.3 | 일치. 선행: 9(브랜드 색·글꼴), 10(미리보기 표현 제약) |
| 12 전체 UI·UX 재설계 | 2.4 | 일치 |
| 13 멀티 플랫폼 송출 고도화 | (없음) | 신규. 아래 §3 주의 |
| 14 온보딩·마법사 | 2.4 일부 | 분리 타당 |
| 15 프리셋·작업 공간 | (없음) | 신규. 12와 범위 겹침 → 12 이후 |
| 16 외부 서비스·편의 | 2.5 | 일치. 범위 제한 필요(§3) |
| 17 패키징·홈페이지 | 2.7 | 일치 |
| 18 통합 정리 | 2.8 | 일치 |
| **(없음)** | **2.0 기반 정비** | **누락 → "Phase 9.0"으로 추가 권고** |

**제안 요약**: 10단계 구조는 유지하되 ① Phase 9를 9.0 기반 정비(엔지니어링)·9.1 전략/브랜드로 나눈다. ② Phase 10을 9와 병행하고 11의 선행 조건으로 둔다. ③ 15는 12·14가 쓰는 데이터 모델이므로 14와 묶거나 14 직후로 한다.

## 3. Phase별 목표·범위·선행·완료 기준 (제안)

| Phase | 목표 / 구현 범위 | 선행 | 완료 기준 |
|---|---|---|---|
| **9.0 기반 정비** | 시험용/제품용 UI 번들 분리, `protocol.json` 파라미터·결과 계약 보강(UI 재작성의 고정점), UI 액션 계층, WebView2 `ProcessFailed` 복구·`BrowserProcessExited` 로그, 재연결 중단 정책, rtmp-services 업데이트 OFF(CMake 옵션) | 없음 | 계약 시험(`--selftest`·vitest) 통과, 제품 번들에 `*Test.tsx` 없음, 기존 회귀 세트 통과 |
| **9.1 전략·브랜드** | 타깃 사용자·경쟁(OBS·XSplit·PRISM) 차별점, 제품명 후보, **상표·도메인 검색(소유자·법률)**, 이름 공간(안정 id) 정책 설계 | 소유자 결정 | 포지셔닝 문서, 후보 3~5개와 검색 결과, 이름 확정은 소유자 승인 후 `product.json` 한 곳 |
| **10 미리보기 검증** | §5. PoC는 `prototypes/`에서 | 없음(9와 병행) | 방식 비교 문서 + 측정표 + 채택안 승인 |
| **11 디자인 시스템** | 토큰 확장(색·타이포·간격·모션·네이티브 선택 테두리 색 전달), 컴포넌트 라이브러리, 라이트·다크 | 9.1(브랜드), 10(표현 제약) | 토큰 외 값 직접 사용 0(린트 규칙), 컴포넌트 목록·상태 문서, 접근성 점검 |
| **12 UI·UX 재설계** | 새 레이아웃, 스튜디오 모드 배치, 독·작업 공간, 상태·오류 표현. 엔진 이벤트 구동 원칙 유지 | 10, 11 | 기존 기능 목록 전부 도달 가능(기능 대응표), UI 시나리오 시험 재통과, 스크린샷 2~4장 |
| **13 멀티 플랫폼 고도화** | 대상별 상태·오류 안내, 재연결·키 확인 UX, 어댑터 카탈로그 정비 | 12 일부 | 로컬 서버 기준 회귀. **주의: 서버 주소·요구사항은 공식 문서 확인 전 "미검증" 유지, 플랫폼 계정·OAuth 연동은 "로그인 불필요" 원칙과 충돌 → 넣는다면 선택 기능, 착수 전 소유자 승인(CLAUDE §2)** |
| **14 온보딩·마법사** | 첫 실행 흐름(대상 추가·장치·해상도·비트레이트 권장), 하드웨어 인코더 감지 활용 | 12 | 합성 환경 시험. 실제 장치·다양한 GPU 검증은 Cycle 3 |
| **15 프리셋·작업 공간** | 프리셋·작업 공간 공유·내보내기·템플릿(기존 `ConfigService` 재사용), OBS 가져오기 연계 | 12, 14 | 내보내기·가져오기 회귀, 키·URL 비밀 미포함(O-16 정책) |
| **16 외부 서비스·편의** | **범위 제한 제안**: Browser Source·Dock으로 외부 위젯 연동 편의(템플릿, 자격 증명 저장소 기반 URL 보관 = O-16 결정 후), 단축키·알림. 자체 채팅·후원·TTS 서버는 제품 범위 밖(CLAUDE §2) | 12, O-16 결정 | 범위 문서 승인, 보안 검토(URL·외부 접속) |
| **17 패키징·홈페이지** | 설치 파일 정리, 정적 홈페이지, 다운로드·문서·문의 | 9.1, L-1, O-14, O-15 | 사이트는 로컬 빌드까지. **외부 서버 개설·도메인 구매·배포는 승인 후**, 실제 설치 검증은 Cycle 3 |
| **18 통합 정리** | 회귀(영향 범위), 문서, Cycle 3 이관 목록·환경 재현 스크립트 | 전부 | Cycle 3 진입 체크리스트 |

공통: 각 Phase는 영향 범위 회귀 + 단시간 통합 검증만(장시간은 Cycle 3). 이름 공간·mutex 변경은 설치 시험이 가능해질 때(Cycle 3 또는 승인된 격리 시험)로 미루고, 9.1에서는 설계만 한다.

## 4. 기존 UI 구조의 재사용 범위와 제약

**확인한 현황**: `apps/desktop/ui/src` — `layout.css` 945줄, `theme/tokens.css` 93줄, `App.tsx` 569줄, `components/` 43개 파일(시험용 `*Test.tsx` 11개 포함).

| 구분 | 대상 | 근거 |
|---|---|---|
| **재사용** | `protocol/`(타입·명령), `state/store`(엔진 이벤트 구동), `i18n`(ko/en), `theme/tokens.css`(라이트·다크 구조), `app/context`, `useOcclusion`·`usePending` 훅, 호스트 전부 | docs/36 §9, CLAUDE §4·§11 |
| **새로 작성** | `layout.css`, 컴포넌트 레이아웃·시각 표현 | docs/36 §9 |
| **조건부** | 스튜디오 모드·독 배치(호스트 미리보기 좌/우 절반 규칙, D-72·73), 소스·필터 패널(속성은 `source_properties` 기술자로 생성하므로 화면 하드코딩 금지) | CLAUDE §4 |

**기술 제약**(CLAUDE·docs/24 기준, 확인된 것)
1. 미리보기는 자식 HWND라 HTML 위에 그려진다(airspace). 둥근 모서리·그림자·블러·변환 애니메이션을 영상 위에 올릴 수 없다.
2. 팝업·메뉴·툴팁은 `useOcclusion`으로 사각형을 등록해야 하고, 모달이 열리면 미리보기를 숨긴다. 새 디자인의 모든 떠 있는 요소가 이 규칙을 지켜야 한다.
3. 스튜디오 모드 Preview/Program은 한 창의 좌/우 절반(두 번째 캔버스·인코더 금지).
4. 독은 별도 WebView2 프로필, 브리지·주입 금지(외부 페이지는 비신뢰).
5. 시험 하네스가 빌드된 `dist`의 쿼리 파라미터를 쓰므로 번들 분리(9.0) 전에 시험 컴포넌트를 빼면 시험이 깨진다. UI 파일 수정은 개발 서버 시나리오 중 금지(HMR), vitest는 `I:\` 대문자 경로.
6. 새 명령은 C++ 목록·TS 목록·`protocol.json` 3곳 동시 수정 후 `--selftest`·`npm test`.

## 5. 미리보기 영상 + 웹 UI 합성 검증 방향 (제안·추정 포함)

**문제**: 영상은 OBS 그래픽(D3D11) 스왑체인, UI는 WebView2. 서로 다른 윈도라 합성이 안 된다.

| 안 | 개요 | 장점 | 단점·위험 |
|---|---|---|---|
| A. 현 구조 유지(HWND + 사각형 제외) | 디자인이 "영상은 사각 프레임" 규칙을 수용 | 이미 검증됨, 위험 최소 | 영상 위 오버레이·둥근 모서리 불가 |
| B. WebView2 Composition + 공유 텍스처 | 영상을 공유 D3D 텍스처로 내보내 DirectComposition 비주얼로 WebView2와 같은 트리에서 합성 | UI와 자연스러운 합성 | libobs 쪽 텍스처 공유 가능 여부 *미확인*, 동기화·장치 손실·수명 위험(libobs 수명 규칙 D-18~22), 큰 구조 변경 → 비교 문서·승인 필요 |
| C. 투명 오버레이 창 | 영상 HWND 위에 클릭 통과·레이어드 창으로 UI 일부 표시 | 구조 변경 작음 | 창 순서·포커스·DPI·다중 모니터 복잡, 취약 *추정* |
| D. 프레임을 웹 캔버스로 전달 | 픽셀 복사 | 구현 단순 | 지연·CPU/GPU 비용 큼 *추정*, 미리보기 품질 저하 |

**검증 순서(제안)**: ① 디자인이 실제로 필요로 하는 효과 목록(Phase 9.1·11 초안과 대조)을 먼저 정한다 → 필요 없으면 A로 종료. ② 필요하면 `prototypes/`에 B의 최소 PoC(공유 텍스처 1장 → Composition 표시)와 C를 비교한다. ③ 측정: 프레임 지연, 드롭, CPU/GPU, 시작·종료 수명(종료 시 누수·크래시), 입력·포커스(편집기 드래그), 스튜디오 모드 2분할, 모달·팝업 겹침, DPI 100·150%. 다중 모니터·고DPI 실장비는 Cycle 3. ④ 채택안은 비교 문서 + 소유자 승인 후에만 제품 코드(`core/` 두 벌 금지, 승격 시 docs/17 §8 기준 재설계).
**안전망**: 어떤 결과든 디자인 시스템은 A에서도 성립하게(영상 프레임은 "액자" 표현) 설계해 10의 지연이 11~12를 막지 않게 한다.

## 6. 디자인 스킬 후보 검토 (설치·실행 없음, 웹 검색 결과 기준)

**한계(사실)**: 검색 요약만 봤고 각 저장소의 SKILL.md·스크립트·훅 원문은 읽지 않았다. 별 수·설치 수는 집계 사이트마다 달라(예: unslop 31.6k vs 1.9k) **신뢰하지 않는다**. 마지막 갱신일은 집계 사이트의 표기일 뿐 직접 확인하지 않았다. 설치 전 저장소를 격리 폴더에 받아 원문을 읽어야 한다(CLAUDE §8: 설치는 승인 후).

| 후보 | 출처(확인한 범위) | 기능 | 현재 프로젝트 적합성 | 위험·메모 |
|---|---|---|---|---|
| **impeccable** | [pbakaus/impeccable](https://github.com/pbakaus/impeccable), Apache-2.0, 제작자 Paul Bakaus, [impeccable.style](https://impeccable.style) | `/impeccable` 하위 20여 개 명령(audit·polish·harden·animate 등), 로컬 규칙 검출기(LLM·API 키 불필요), PRODUCT.md·DESIGN.md 기반 맥락 | **높음**: React UI 감사·디자인 시스템 문서화(Phase 11~12) | 명령 수 23/24로 출처마다 다름(버전 변동). 한 목록에 "보안 검사 1/3 통과" 표기 → 원문 검토 필수. 웹 중심 가정이 데스크톱 앱에 맞는지 *미확인* |
| **hallmark** | [Nutlope/hallmark](https://github.com/nutlope/hallmark), MIT, Nutlope(Together AI) | build·audit·redesign·study, 테마·"Floor" 규칙, 브라우저 린트(sloplint), 선택적 편집 훅 | 중간: audit·study(경쟁 제품 DNA 추출)가 유용. 마케팅·웹 편향 | 포크 다수(공식 저장소만 사용). 훅·브라우저 린트는 실행 코드 → 검토. 테마 수 20/50 불일치 |
| **Taste Skill** | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill), MIT | `design-taste-frontend`, 디자인 읽기 + 3개 다이얼, 회사 웹사이트 생성, **Stop 훅이 헤드리스 Chrome으로 페이지를 띄워 검사** | 앱: 낮음 / **Phase 17 홈페이지: 중간** | 훅이 세션 종료를 막고 브라우저를 실행 → 시험 환경 보호 규칙(§13)과 충돌 소지. 병합 파생본(h3nryprod01 등)은 출처 불투명 |
| **huashu-design** | [alchaincyf/huashu-design](https://github.com/alchaincyf/huashu-design) (원본, v3.4, 포크 다수) | HTML 프로토타입·슬라이드·애니메이션·MP4·92개 스타일 | 낮음~중간: 초기 시안 탐색(Phase 9.1·11)에만 | 원본 SKILL.md는 중국어(영문·한글 비공식 포팅 존재), 스크립트·자산 대용량, 라이선스 *미확인*, 범위가 우리 제품 밖(PPTX·SNS 이미지) |
| **unslop** | 같은 이름이 6개 이상: [heydamir/unslop](https://github.com/heydamir/unslop)(가장 많이 인용), marcosnovo, claudiusararu, SalvatoreCampagnese 등 | AI스러운 UI 징후 탐지·수정 패스(간격·색·타이포 등), 일부는 점수화 스크립트·GitHub Action | 중간: 후반 품질 점검용 | **어느 저장소인지 확정 필요**, 라이선스 각각 *미확인*. 포크·동명 저장소 혼동이 공급망 위험 |
| **ai-design-skills** | 동명 2개: [Owl-Listener](https://github.com/Owl-Listener/ai-design-skills)(AI 제품 설계: 상호작용·평가·에이전트), [elayadesign](https://github.com/elayadesign/ai-design-skills)(랜딩 페이지 1종) | 위 설명대로 | 낮음: 우리는 AI 제품이 아니며 랜딩은 Phase 17 일부뿐 | 어느 쪽인지 소유자 확인 필요 |

**이미 설치된 스킬(확인, 추가 설치 불필요)**: `design-skills:*`(design-systems, design-critique, accessibility-audit, ux-strategy, ux-writing, interaction-design, journey-mapping, ux-research, design-ops, design-elevation), `frontend-design:frontend-design`. 위 후보 중 ai-design-skills 계열·cuellarfr 계열과 **기능이 겹친다**.

**제안**
1. **지금 설치 0건.** Phase 9.1(전략)은 설치된 `ux-strategy`·`ux-research`·`journey-mapping`, Phase 11은 `design-systems`, Phase 12는 `design-critique`·`interaction-design`·`accessibility-audit`·`ux-writing`으로 시작한다.
2. **우선 도입 후보 1순위 = impeccable**(Phase 11 직전). 절차: 격리 폴더에 받기(읽기만) → SKILL.md·검출기·훅·`npx` 설치 경로 원문 검토 → 특정 commit hash 고정 → 승인 후 프로젝트 범위(전역 아님)로 설치. 자동 갱신·플러그인 마켓 자동 추적은 쓰지 않는다.
3. 2순위 hallmark(audit/study 한정), Taste Skill은 Phase 17 홈페이지에서만 재검토, huashu·unslop·ai-design-skills는 필요가 생길 때까지 보류.
4. 공통 조건: 훅(자동 실행)이 있는 스킬은 훅을 끈 채 평가, 헤드리스 브라우저·외부 전송 없음 확인, 우리 CLAUDE.md §11(지시 없이 디자인 작업으로 범위 확대 금지)을 스킬이 덮어쓰지 못하게 문서에 우선순위를 명시.

## 7. 승인이 필요한 결정

1. §2의 단계 구성(9.0/9.1 분리, 10 병행, 15 위치) 승인.
2. Phase 13의 플랫폼 연동 범위(OAuth 같은 계정 연동은 선택 기능으로 넣을지, 아예 제외할지).
3. Phase 16 범위를 "Browser Source·Dock 연동 편의"로 한정할지.
4. Phase 10 착수 조건: 디자인이 영상 위 효과를 필요로 하는지 먼저 확인(§5-①).
5. 디자인 스킬: §6-제안 2의 "격리 폴더 읽기 검토" 진행 승인(다운로드는 소용량이나 CLAUDE §8상 승인 사항).
6. 기존 미결: O-16 저장소 이전 방식, 이름 공간 변경 시점, L-1·L-2.

## 8. Phase 9.0 기반 정비 결과 (2026-12-20)

표기: **실제 테스트**(실제 앱·빌드) / **모의·단위 테스트**.

| 항목 | 결과 | 검증 |
|---|---|---|
| 시험용/제품용 번들 분리 | 시험 시나리오·진단을 `src/testing/TestLayer.tsx` 한 곳으로 모아 `lazy` 로 로드. **제품 빌드(`npm run build`)에는 `*Test.tsx`·TestLayer 청크가 없다.** 시험 번들은 `npm run build:test` → `dist-test/`(git 제외). 개발 서버는 기존대로 모든 시험 사용. 쿼리 파라미터는 제품 빌드에서 읽지 않는다(`app/testBuild.ts`) | 실제 빌드: dist에 시험 문자열 없음(남은 것: SourcePanel의 개발 전용 이벤트 리스너 문자열 1개, 실행되지 않음). 실제 앱: 개발 서버 `sceneTest=1` 47/48 — 실패 1건은 자격 증명 쓰기 error 8(§ 아래), **마무리에서 원인 확정: 코드 회귀 아님, 자격 증명 저장소 용량 고갈(시험 환경 문제) — "9.0 마무리 3"** |
| `protocol.json` 계약 | 101개 명령 전부에 `contracts`(params 타입·필수/선택, result 요약, 제한값·핸들러 위치 notes) 추가. 초안은 서브 에이전트(Sonnet)가 C++ 핸들러에서 추출했고 UI 호출부와 대조(불일치 없음 보고). 3곳(중첩 속성 기술자, `source.transformAction` 동작 이름, 단축키 필드)은 상세 미전개 | 모의: vitest 52개 통과(계약 개수·타입 문자열·UI 리터럴 호출부 매개변수 대조), 실제 호스트 `--selftest` 0 failure(명령마다 contract 존재 확인 추가) |
| UI 액션 계층 | `app/actions.ts`(`createActions(run)`) + 컨텍스트 `actions`. 장면·전환·송출·녹화 정지·오디오·스튜디오 19개 의도. ControlBar·OutputPanel·AudioMixer·StudioBar·ScenePanel 이전. **나머지 컴포넌트(약 100곳 `run`/`request` 호출)는 미이전** — 점진 이전 | vitest: 액션이 계약에 없는 명령·매개변수를 보내지 않음. tsc·eslint 0 |
| WebView2 `ProcessFailed` 복구 | 렌더러(kind 1·3): 페이지 `Reload`. 브라우저 프로세스(kind 0): 200 ms 뒤 환경·컨트롤러 재생성(독은 별도 프로필이라 재적재 안 함). 5분에 3회 예산 초과 시 복구하지 않고 오류 기록(송출·녹화는 계속). 무응답(kind 2)은 기록만 — **WebView2/Edge 프로세스를 호스트가 임의로 종료하지 않는다.** `BrowserProcessExited` 로그(종료 종류·PID) 추가. 시험용 `--simulate-ui-crash render\|browser`(개발 빌드 전용, DevTools `Page.crash`/`Browser.crash`로 우리 UI 브라우저만 1회) | **실제 앱** 2회: render → `process failed kind 1` → 페이지 재적재 → 정상 종료 `bnum_allocs=0`; browser → `kind 0`·`exited (FAILED)` → 새 컨트롤러 → `UI recovered` → 정상 종료. **재적재 후 UI가 실제로 다시 그려지는지는 화면으로 확인하지 않음**(미리보기는 계속 그려짐: frames 1434) |
| 재연결 중단 정책 | **코드 변경 없음, 분석만.** libobs 33.0.3 `obs_output_signal_stop`/`can_reconnect` 소스 확인: 재연결은 `retry_count≠0`이고 최초 종료 코드가 DISCONNECTED일 때 시작되며, **일단 재연결 중이면 SUCCESS 외 모든 오류 코드(키 거부 포함)도 `retry_count`까지 계속 재시도**한다. `reconnect_cb`는 libobs 내부 전용이라 호스트가 쓸 수 없다. 현재 호스트 정책 = 프로필 `maxRetries`(기본 25)·`retryDelaySec`(기본 2)와 30초 초과 감시 로그(보고 전용). 사용자 정지는 재연결 중에도 동작 | 소스 확인만(동작 시험 없음). **결정(2026-12-20, D-89): 현재 엔진 동작 유지, 영구 인증 오류와 일시 네트워크 오류 구분·호스트 측 재연결 제한은 Phase 13에서 구현 가능성 검토. 9.0에서 엔진 수정 없음** |
| rtmp-services 업데이트 OFF | **적용 완료(2026-12-20 소유자 승인, D-89) — 아래 "9.0 마무리 2" 참조.** (승인 전 분석:) 소스(`plugins/rtmp-services/CMakeLists.txt`)와 OBS 빌드 캐시 확인: `ENABLE_SERVICE_UPDATES=ON`이라 우리가 불러오는 `rtmp-services` 모듈은 로드 시 `https://obsproject.com/obs2_update/rtmp-services` 갱신 확인을 한다(런타임 트래픽은 직접 관측하지 않음, 소스 근거). 끄려면 OBS 빌드 트리(`I:\build\obs-studio-33.0.3`)에서 이 옵션을 OFF로 재구성·`rtmp-services` 재빌드해야 하며 이는 기존 개발 환경 변경이다(CLAUDE §8). 대안: 자체 `rtmp_custom`만 등록(큰 변경) | 미실시 |

**부수 발견**: ① 호스트 크래시 처리기가 실제로 동작했다 — 스테이징 폴더(`preview`, Qt 없음)에서 새 exe를 실행하자 지연 로드 실패(0xc06d007e)로 덤프가 3개 쌓였다(`I:\build\broadcast-studio\preview\crashdumps`, 시험 환경 오류이며 제품 결함 아님, 덤프는 삭제하지 않음). 올바른 스테이징은 `desktop-preview`. ② `--fresh` 개발 서버 시험에서 `credentials: write failed for a stream preset (error 8)` 3건 — 이번 변경과 무관한 자격 증명 저장소 경로이며 원인은 마무리에서 확정(저장소 용량 고갈, 아래 "9.0 마무리 3"). ③ 시험이 만든 자격 증명은 해당 settings scope만 정리(3·2·0개).

### 9.0 마무리 (2026-12-20, 소유자 결정 D-89 — 하위 Phase 추가 없음)

**1. 재연결 정책**: 현재 엔진 동작 유지, 엔진 수정 없음. 영구 인증 오류/일시 네트워크 오류 구분과 호스트 측 재연결 제한은 **Phase 13에서 구현 가능성 검토**(`reconnect_cb`가 libobs 내부 전용이라 어려울 수 있음 — 추정).

**2. rtmp-services `ENABLE_SERVICE_UPDATES=OFF`** (실제 빌드)
- 변경 전: `CMakeCache.txt` `ENABLE_SERVICE_UPDATES:BOOL=ON`, `rtmp-services.dll` sha256 `68ab9384…bf3`(185,344 B), `obsproject.com` 문자열 1개. 백업: `I:\build\broadcast-studio\backup-rtmp-services-20261220\`(dll·pdb·변경 전 CMakeCache).
- 변경: OBS 빌드 트리(`I:\build\obs-studio-33.0.3`)를 `cmake -S I:/references/obs-studio -B … -DENABLE_SERVICE_UPDATES=OFF`로 재구성 후 `--target rtmp-services --config RelWithDebInfo`만 재빌드. **OBS 원본 소스는 수정하지 않았다**(빌드 옵션만).
- 변경 후: 캐시 `OFF`, dll sha256 `1c5c17fa…c5`, `obsproject.com` 문자열 0개(갱신 URL이 컴파일에서 빠짐 — 소스의 `#if defined(ENABLE_SERVICE_UPDATES)` 근거와 일치). 런타임 네트워크 트래픽은 관측하지 않음(미검증).
- 기존 환경 보호: 재빌드 후처리 복사가 하드링크로 묶인 런타임 사본을 제자리 덮어쓰는 것을 막으려고 **빌드 전에 rundir 사본의 하드링크를 분리**했다(내용 동일). 재빌드 후 `desktop-preview`·`runtime-full`의 dll은 변경 전 해시 그대로, 설치 패키지(`installer*`)도 건드리지 않음. 새 dll은 OBS 빌드 트리의 `plugins/…`와 `rundir/…`에만 있고, **이후 스테이징할 때부터** 제품 런타임에 들어간다(스테이징 스크립트가 rundir에서 복사 — 다음 스테이징·패키징 시 반영 확인 필요).
- 최소 회귀(실제 앱, `desktop-preview` 런타임 사본 `I:\build\broadcast-studio\p90-rtmp-verify`에서 새 dll로 교체 후 개발 서버 `sceneTest=1 --fresh`, 로컬 MediaMTX 3대·가짜 키): **52/52 통과, `bnum_allocs=0`**. 변경 전 dll 기준선도 **52/52, `bnum_allocs=0`**. 장면·소스·로컬 `rtmp_custom` 송출 경로 포함. 실제 외부 플랫폼 송출·서버 목록 갱신 비활성의 외부 관측은 하지 않음.

**3. sceneTest 47/48 — 원인: Windows 자격 증명 저장소 용량 고갈(시험 환경 문제, 코드 회귀 아님)**
- 증거: ① 호스트와 무관한 Python `CredWriteW` 프로브(본인 소유 임시 대상, 쓰고 즉시 삭제)가 자격 증명 **461개**일 때 **모든 쓰기 error 8(ERROR_NOT_ENOUGH_MEMORY)**, 456개로 줄이자 성공. ② 같은 호스트 exe가 `--selftest`(자격 증명 쓰기 포함)는 통과, 같은 `sceneTest`가 상태에 따라 52/52(기준선, 쓰기 3건 성공) → 50/52(쓰기 2건 성공, 1건 error 8) → 47/48(3건 모두 error 8)로 **단조 악화**.
- 원인: 이 PC에는 우리 접두사(`Broadcast Studio (dev)`) 자격 증명 304개(**시험 키 표시 "test key (development template)" 282개 + 출처 불명 22개**)가 쌓여 있다. 시험이 매번 새 작업 폴더(= 새 scope)로 `--fresh` 하면 이전 scope를 정리하지 못해 시험 키가 누적되고, 다른 앱 자격 증명과 합쳐 Windows 한도(정확한 한도 종류=개수/총 크기는 **미확정**, 시험 시 총 블롭 약 260 KB·약 460개 근처)에 닿는다. 한도 아래에서는 같은 코드가 통과하므로 검증 기준 완화 없이 환경 문제로 분류.
- 조치: **사용자 자격 증명 삭제 없음.** 이번 세션이 만든 시험 키만 해당 settings scope 단위(`--purge-credentials`, 3+2+0+0+0+3개)로 정리했고 최종 개수 456(시작 시점 456). 누적된 282개 시험 키와 출처 불명 22개는 **그대로 둠** — 정리는 소유자 승인 후(제안: 시험 키 표시가 있는 항목만 scope 단위 삭제).
- 부수 관찰: 자격 증명 작업 1건이 약 200 ms(`list_mine`·`set`) — 항목이 많을 때 느림(추정: 열거 비용). 제품 결함으로 보지 않으나 사용자에게 저장 실패가 "error 8"로만 보이므로, Cycle 2 UI에서 "자격 증명 저장소가 가득 참" 안내를 검토할 만하다(미결정).
- 재발 방지 제안: 시험 하네스가 종료 시 자기 scope를 `--purge-credentials`로 정리(미구현, 승인 후).

**4. 문서 정합성**: [10-roadmap](10-roadmap.md)에 **Phase 9.0~18 구조표**를 추가해 확정/제안/미정을 구분했다. 이 문서 §3의 Phase 9.1~18 행은 **참고용 제안**이며 번호·주제가 다르면 docs/10(확정)이 우선한다. Phase 구조 자체는 변경하지 않았다.

**남은 일(Phase 9.0 범위 내 미완)**: 액션 계층의 나머지 컴포넌트 이전(약 100곳, 점진 — 다음 Phase에서 해당 화면을 만질 때 이전). Phase 9.1은 자동 진입하지 않는다(소유자 진입 지시 대기).

## 9. Phase 10 미리보기 기술 검증 결과 (2026-12-21, D-91)

**범위·방법(사실)**: 코드·기존 문서 검토만 했다(`preview_host.cpp`, `PreviewArea.tsx`, `occlusion.ts`, docs/24·25·33의 기존 실측). **이번에 새로 수행한 실제 시험·빌드·측정은 없다.** 아래 "기존 실측"은 Phase 4.1 기록이며 재현하지 않았다. Opus·Fable 자문은 쓰지 않았다(판단이 "현 구조 유지"로 수렴해 고난도 판단이 아님).

**결론**: 현 구조는 Cycle 2 UI·UX 개편에 **충분하다.** 변경하지 않는다.

| 시나리오 | 현 구조로 해결? | 근거·메모 |
|---|---|---|
| 팝업·메뉴·툴팁 | 예 | 사각형 등록 → `SetWindowRgn`. 기존 실측(4.1): 송출+녹화 중 메뉴 60회·우클릭 60회에서 재수신 60fps, 최대 간격 17 ms, 드롭 0 |
| 패널 크기 조절 | 예 | `ResizeObserver`→`requestAnimationFrame`→`preview.setBounds`. 영상 창이 HTML보다 최대 1프레임 늦을 수 있음(**미측정**, 시각 문제이며 송출 무관) |
| 스튜디오 모드 | 예 | 한 HWND를 좌/우로 분할(D-72), "Preview/Program" 이름 줄은 영상 밖 HTML. 변경 불필요 |
| 최초 실행 가이드(Phase 14) | 예(설계 필요) | 전체 화면 가이드는 모달로 열어 미리보기를 숨기거나(`useModal`), 코치마크를 영상 밖에 둔다. 영상 위 어둡게·강조가 꼭 필요하면 **편집 오버레이와 같은 네이티브 그리기 콜백**에서 반투명 사각형을 그린다(설계 제안, 미구현·미시험) |
| 영상 위 반투명 HTML·블러·그림자·변환 애니메이션·둥근 모서리 | **아니오(규칙으로 제외)** | 윈도 영역은 1비트 마스크라 가장자리 안티앨리어싱이 없고 반투명·블러는 불가(Win32 일반 동작, 이 프로젝트 미시험). 둥근 모서리는 `CreateRoundRectRgn`으로 가능하나 가장자리가 계단져 보임 |

**디자인 시스템 규칙(Phase 11 입력)**
1. 영상은 불투명한 프레임이다. 영상 위에 겹치는 HTML은 없는 것으로 설계하고, 겹쳐야 하면 사각형 등록 대상(불투명 배경)으로 만든다.
2. 등록 사각형은 최종 위치와 같아야 한다. 측정은 `ResizeObserver`·`resize`에서만 갱신되므로(`occlusion.ts` 확인) **영상과 겹칠 수 있는 요소에 transform·이동 애니메이션을 쓰지 않는다**(투명도 전환은 가능하나 영상은 즉시 사라진다). 현재 UI CSS에는 transition·keyframes가 없다(검색 확인).
3. 모서리 반경은 영상 프레임에서 작게 유지하고 영상에는 그림자·블러를 쓰지 않는다(액자는 영상 밖 요소로 표현).
4. 영상 위 상태 표시(배지·가이드 강조)는 영상 밖에 두거나 네이티브 그리기로 구현한다. HTML로 영상 위에 올리지 않는다.
5. 모달·전체 화면 가이드는 기존처럼 미리보기를 숨긴다. 숨기는 동안 영상 자리에는 정적 배경을 둔다.
6. 스튜디오 모드의 Preview/Program 구조(D-72·73)와 `edit_scene_id()` 규칙을 바꾸는 레이아웃을 만들지 않는다.

**미검증(남은 위험)**: ① 메뉴·팝오버가 처음 나타나는 프레임에 호스트가 구멍을 뚫기 전 1프레임 동안 영상 뒤로 가려질 가능성(4.1에서 "사람 눈 확인 필요"로 남은 항목). 문제가 보이면 UI 계층에서 `setBounds` 응답 후 표시하는 방식으로 해결 가능(설계 제안). ② 패널 드래그 중 영상 창 1프레임 지연 정도. ③ DPI 100%·150%, 다중 모니터는 Cycle 3. 이 셋은 디자인 시스템 구현(Phase 11~12) 중 해당 화면에서 눈으로 확인한다.

**PoC를 만들지 않은 이유**: 필요한 시각 효과 목록에 현 구조로 불가능하면서 필수인 항목이 없다. B안은 libobs 텍스처 공유 가능 여부가 미확인이며 송출·종료 수명 위험을 새로 만든다. 영상 품질·송출 안정성이 시각 효과보다 우선이다.
