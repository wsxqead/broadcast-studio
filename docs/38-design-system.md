# 38. Onframe 디자인 시스템 (Phase 11, D-92)

범위: 확정된 브랜드(D-90)를 실제 제품 UI에 적용하고 공통 디자인 체계를 코드로 만들었다. **전체 화면 재배치·UX 개편은 Phase 12**, 엔진·프로토콜 변경 없음. 구현 기준 위치: `apps/desktop/ui/src/theme/`(토큰), `components/ui/`(컴포넌트), `brand/`(브랜드), `apps/desktop/brand/`(원본 에셋).

## 1. 브랜드 적용 (확인된 사실)

| 항목 | 내용 |
|---|---|
| 사용자 표시 이름 | `product.json`의 `displayName`(Onframe)·`displayNameKo`(온프레임). UI는 `brand/brand.ts`, 네이티브는 `product::kDisplayNameW`(창 제목·메시지 상자). 설치 프로그램의 바로가기·제거 목록 이름은 **미변경**(아래 §5) |
| 유지한 내부 식별자 | `name`("Broadcast Studio": 데이터 폴더·자격 증명·녹화 폴더 이름), `id`, `publisher`, `installDirName`, mutex, 저장소명, exe 이름·로그 문구. `brand.test.ts`가 변경 여부를 검사 |
| 로고 | A안 OF 모노그램: `brand/BrandMark.tsx`(단색 SVG, 테마 색 `--color-brand`), 워드마크 "Onframe"은 시스템 폰트 굵게+자간 -0.035em. 상단 막대·About에 적용 |
| 앱 아이콘 | 둥근 사각형(#12161D) + 모노그램(#4A67FF). 원본 `apps/desktop/brand/{mark,app-icon}.svg`, `app.ico`(16~256, `scripts/brand/make-icon.py`가 표준 라이브러리로 생성). exe 리소스(`native/app.rc`: 아이콘+버전 정보)·창 클래스 아이콘·웹 favicon에 사용. 아이콘 원본은 한 곳(`apps/desktop/brand/`), CDN 의존 없음 |
| 브랜드 색 | 다크 `#4A67FF`, 라이트 `#2845F5`(`--color-brand`). 흰 글자를 올리는 채움 버튼은 대비 4.5:1 이상을 위해 다크에서 `#4560F5`(`--color-accent-fill`)를 쓴다(브랜드색은 로고·포커스·선택 표식) |

## 2. 토큰 (`theme/tokens.css`)

- 색: 표면 3단+미리보기 배경, 선 2단, 텍스트 3단, 브랜드/accent(채움·글자·연한 배경·포커스), 상태(live·danger·warning·success·reconnect·info, **채움용과 글자용 분리**), 미터, 입력 배경, hover. 다크·라이트 두 테마가 **같은 토큰 집합**을 정의한다(`tokens.test.ts`가 검사).
- 타이포: 시스템 폰트(`Segoe UI Variable`/`Segoe UI`/`Malgun Gothic`, 고정폭 `Cascadia Mono`/`Consolas`). 크기 11·12·13·14, 굵기 400·500·600, 큰 제목 없음(컴팩트).
- 간격 2·4·8·12·16·24, 반경 4·6·8, 선 1px, 포커스 링 2px, 컨트롤 높이 28/22, 아이콘 16/14, 행 30.
- 사실상의 규칙: 컴포넌트 CSS에는 색·그림자·블러·그라데이션 리터럴을 쓰지 않는다(`tokens.test.ts`가 `ui.css`·`layout.css`를 검사). `--shadow-popup`은 `none`.
- 접근성: 텍스트 대비 4.5:1(주요 12쌍×2테마 자동 검사: 표면 위 텍스트·muted·accent 글자·상태 글자·채움 위 흰 글자), 포커스 링은 3:1 이상, 전역 `:focus-visible`, `prefers-reduced-motion`·`forced-colors` 대응. 비활성 텍스트는 WCAG 대비 면제 대상이라 검사하지 않는다.

## 3. 컴포넌트 (`components/ui/`)

기존 컴포넌트를 개선하고 필요한 것만 추가했다(새 UI 프레임워크·아이콘 라이브러리 없음).

| 구분 | 컴포넌트 | 비고 |
|---|---|---|
| 기존 개선 | Button(+icon, ghost), Badge, Panel, Dialog, Menu, Tooltip, Meter, Splitter | Badge는 톤마다 **고유 아이콘**(색만으로 구분 안 함). 팝업류는 불투명·무그림자·작은 반경(영상 겹침 규칙) |
| 신규 | Icon(31개, 직접 그림), IconButton(label 필수=접근 이름+툴팁), Field/TextInput/Select/Checkbox/Switch, Tabs(방향키·Home/End), Popover(사각형 등록), Notice(오류·경고·정보·성공, 아이콘+글자+띠), ListRow | 입력창·셀렉트·체크박스·슬라이더는 `theme/base.css`의 요소 선택자로 **기존 화면 전체에 즉시 적용** |
| 적용 | ConfigManager 탭을 Tabs로 교체(역할·키보드 지원), 제어·송출 대상 버튼에 아이콘, 상태 표시줄 알림에 아이콘 | 화면 구조·동작은 그대로 |

**송출 대상 영역 대비**: `ListRow`(leading·title·sub·status·actions 슬롯 + 상태 띠)는 지금의 카드 대신 컴팩트 채널 목록·아이콘 중심 목록으로 Phase 12에서 슬롯만 바꿔 쓸 수 있게 만든 것이다. **현재 송출 대상 카드는 교체하지 않았다**(전체 재배치는 Phase 12).

## 4. 미리보기 겹침 규칙 (Phase 10, D-91) 준수

메뉴·컨텍스트 메뉴·툴팁·팝오버는 모두 `useOcclusion`으로 사각형 등록, 불투명, 그림자·블러·변환 애니메이션 없음, 반경 4px. CSS에 transition·animation을 새로 넣지 않았다. 입력 반응은 색 변화뿐이다.

## 5. 라이선스·고지 (확인 결과)

- **서체**: 번들하지 않았다. 시스템 서체(Segoe UI 계열·Malgun Gothic·Cascadia Mono/Consolas)를 이름으로 참조할 뿐 재배포하지 않으므로 별도 고지 불필요(Windows 구성 요소 라이선스 하에 사용자 PC에 있는 서체). 시안(p91)에 쓰인 Schibsted Grotesk·JetBrains Mono·Pretendard는 **SIL OFL 1.1**(공식 저장소 표기 기준, **이번에 다시 확인하지 않음·파일 미취득**)이며, 번들하려면 서체 파일 다운로드(CLAUDE §8 승인 사항)와 OFL 고지 파일 동봉이 필요하다. 지금은 번들하지 않으므로 워드마크는 시스템 서체의 굵은 체로 표현된다(시안과 자형이 다름).
- **아이콘**: 외부 아이콘 세트를 쓰지 않았다. 31개 글리프는 이 프로젝트에서 직접 그린 단순 도형이며 제3자 고지 대상이 아니다. 로고·앱 아이콘도 시안 A의 기하(직접 제작)이다.
- 새 npm 의존성 없음. `licenses/third-party.json` 변경 없음.
- 상표·도메인 중복 확인은 출시 전 별도(미확인, D-87).

## 6. 검증 (2026-12-21)

| 항목 | 종류 | 결과 |
|---|---|---|
| 타입 검사 `tsc -b`, `eslint`, `vitest` | 자동(로컬) | 통과, vitest 12개 파일 91건(신규: 대비·토큰·브랜드 검사 39건) |
| 제품 빌드 `npm run build`, 시험 번들 `build:test`, 네이티브 `RelWithDebInfo` | 실제 빌드 | 성공, 제품 번들에 시험 컴포넌트 없음(`design-showcase` 0건) |
| 다크·라이트 주 화면, 공통 컴포넌트 전체(`?designTest=1`), 메뉴·팝오버 미리보기 겹침(`?popupTest=1`) | 실제 앱 창 `PrintWindow` 스크린샷 6장 | 팝업·메뉴가 영상 위에 보이고 영상이 사각형으로 잘림. 팝오버 첫 프레임 깜박임·패널 드래그 지연·DPI 150%·다중 모니터는 **눈으로 확인하지 않음**(Cycle 3) |
| 회귀: `configTest` 1(22/22)·2(5/5), `sceneTest` 1(52/52) | 실제 앱·로컬 MediaMTX·가짜 키 | 통과, `bnum_allocs=0`. 첫 시도는 `--dialog-file` 누락·읽기 전용 준비 누락(시험 환경 실수, 2026-12-20 사고와 동일)으로 실패해 정식 절차로 재실행. 시험 키는 해당 scope만 정리 |
| `rtmp-services.dll` | 파일 해시·문자열 | desktop-preview의 DLL이 **옛 해시(68ab9384…, obsproject.com 문자열 있음)였음 → 갱신 후 `1c5c17fa…`(ENABLE_SERVICE_UPDATES=OFF 빌드), `obsproject.com` 문자열 0건** |
| 미검증 | | 실제 외부 플랫폼 송출 없음, 설치 프로그램은 재빌드·재시험하지 않음 |

시험 번들 전용 쿼리: `?designTest=1`(전 컴포넌트), `?popupTest=1`(미리보기 위 팝업), `?theme=light|dark`(스크린샷 테마 고정). 스크린샷: `I:\test-media\p11\*.png`.

## 7. 남은 일 (Phase 12 이후)

- 설치 프로그램 표시 이름(바로가기·제거 목록·마법사 문구)을 Onframe으로: `installer.nsi`·`build-package.py`가 `name`을 데이터 폴더 이름에도 쓰므로 **표시 이름 인수 분리 + 설치·업데이트 시험 재실행**이 필요(실제 레지스트리·바로가기 시험은 승인 필요, CLAUDE §4). 이번에는 건드리지 않았다.
- 레이아웃 재배치, 송출 대상 컴팩트 목록, 남은 화면의 원시 `<button>`·ad-hoc 스타일 정리, 서체 번들 여부 결정.
