# broadcast-studio

자체 방송 PC 송출 프로그램 (개발용 저장소 이름이며 최종 제품명은 미정)

OBS Studio, XSplit Broadcaster, PRISM Live Studio와 같은 **범용 방송 송출 프로그램**을 독립 제품으로 개발하기 위한 저장소다.
특정 방송 플랫폼에 종속되지 않으며, **멀티 플랫폼 동시 송출을 기본 기능**으로 하는 Windows 데스크톱 응용프로그램을 우선 목표로 한다.

## 현재 상태

- Phase 0~4.1 완료, **Phase 5.1 (프리셋·설정 관리) 완료 보고 대기**. "Broadcast Studio"는 임시 개발 이름이다(제품명은 Cycle 2).
- 제품 코드: 엔진 `core/`(정적 라이브러리 `bs_core`) + 데스크톱 앱 `apps/desktop/`(Win32·WebView2 C++ 호스트 + React/TypeScript UI). 구조와 개발 방법은 [docs/24](docs/24-desktop-app-architecture.md). `prototypes/`는 기술 검증·회귀 시험용이며 같은 `bs_core`를 쓴다.
- 직접 실행(데스크톱 앱): `scripts/stage-desktop.ps1 -Dest <폴더>`로 만든 폴더의 `Launch.cmd` 더블클릭. 사용법은 [scripts/desktop/README.md](scripts/desktop/README.md). Phase 3.1 콘솔 실행 환경(`scripts/stage-preview.ps1`)은 회귀용으로 유지.

## 저장소 구조

```text
CMakeLists.txt, CMakePresets.json   전체 빌드 (개인 경로는 CMakeUserPresets.json, git 제외)
core/                               엔진 계층 bs_core: events, media(libobs 수명), encoder, output, multistream, scene, audio
apps/desktop/native/                데스크톱 앱 C++ 호스트 (Win32 + WebView2 + 네이티브 GPU 미리보기 + 명령 처리)
apps/desktop/ui/                    데스크톱 앱 UI (React + TypeScript + Vite)
apps/desktop/protocol/, product.json  UI↔호스트 메시지 계약, 제품명·버전 단일 정의
prototypes/libobs-host/             Phase 2 PoC: OBS UI 없이 libobs를 직접 제어 (+ 공용 라이브러리 libobs-host-common)
prototypes/multistream-host/        Phase 3 PoC: 여러 RTMP 대상 동시 송출, 인코더 공유, 대상별 독립 제어·장애 격리
scripts/                            빌드·런타임 배치, 실행 폴더 생성(stage-desktop.ps1 + desktop/, stage-preview.ps1 + preview/)
tests/harness/                      로컬 검증 도구 (obs-reference: Phase 1, libobs-host: Phase 2, multistream: Phase 3)
docs/                               개발 문서 (아래 표)
_reference/                         외부 참고 소스 정책 (소스 자체는 git 제외)
```

## 빠른 시작 (PoC 재현)

1. [docs/13-windows-build-guide.md](docs/13-windows-build-guide.md)로 VS Build Tools 2026·CMake·OBS 33.0.3 빌드 준비
2. `CMakeUserPresets.example.json` → `CMakeUserPresets.json`, `tests/harness/local.env.example.ps1` → `local.env.ps1` 복사 후 경로 수정
3. `scripts/build-host.ps1`로 빌드·런타임 배치 → `tests/harness/libobs-host/*.ps1`, `tests/harness/multistream/*.ps1`로 검증 ([libobs-host](prototypes/libobs-host/README.md), [multistream-host](prototypes/multistream-host/README.md))

## 문서

| 문서 | 내용 |
|---|---|
| [docs/00-project-overview.md](docs/00-project-overview.md) | 제품 방향, 기능 범위, 제외 범위, 회사 프로젝트와의 관계 |
| [docs/01-glossary.md](docs/01-glossary.md) | 네이티브/영상 처리 핵심 용어 해설 (웹 개발 개념과 비교) |
| [docs/02-reference-analysis.md](docs/02-reference-analysis.md) | 참고 프로젝트 조사 (버전, commit, 라이선스, 구조) |
| [docs/03-technology-comparison.md](docs/03-technology-comparison.md) | A~D안 비교, 미디어 엔진 / UI 기술 분리 판단, 권장안 |
| [docs/04-license-analysis.md](docs/04-license-analysis.md) | 라이선스 및 배포 제약 분석 (법률 검토 아님) |
| [docs/05-system-architecture.md](docs/05-system-architecture.md) | 모듈 구조, 영상/음성 흐름, 스레드·프로세스 모델, 저장소·보안 |
| [docs/06-multistream-design.md](docs/06-multistream-design.md) | 멀티 송출 설계 |
| [docs/07-browser-integration.md](docs/07-browser-integration.md) | Browser Source / Browser Dock 설계와 보안 |
| [docs/08-development-environment.md](docs/08-development-environment.md) | 로컬 개발 환경 조사 결과와 구성 계획 |
| [docs/09-verification-plan.md](docs/09-verification-plan.md) | 로컬 RTMP 테스트 환경 및 테스트 전략 |
| [docs/10-roadmap.md](docs/10-roadmap.md) | 개발 사이클(Cycle 1: Phase 0~8, Cycle 2: 제품화)과 Phase별 로드맵 |
| [docs/11-decision-log.md](docs/11-decision-log.md) | 결정 기록 및 미결정 사항 |
| [docs/12-phase1-execution-log.md](docs/12-phase1-execution-log.md) | Phase 1 실행 기록 (설치, 빌드, 기능·송출 검증 결과) |
| [docs/13-windows-build-guide.md](docs/13-windows-build-guide.md) | OBS 원본 빌드·로컬 송출 시험 재현 가이드 |
| [docs/14-libobs-standalone-analysis.md](docs/14-libobs-standalone-analysis.md) | libobs 독립 실행 구성 분석 |
| [docs/15-webview2-ui-poc-plan.md](docs/15-webview2-ui-poc-plan.md) | WebView2 + C++ Host UI 검증 계획 |
| [docs/16-phase2-execution-log.md](docs/16-phase2-execution-log.md) | Phase 2 실행 기록 (자체 libobs Host 검증 결과·실패 기록) |
| [docs/17-libobs-host-guide.md](docs/17-libobs-host-guide.md) | 자체 Host 코드 해설, libobs 객체 생명주기, 스레드·이벤트 모델 |
| [docs/18-runtime-and-browser-qt.md](docs/18-runtime-and-browser-qt.md) | 최소 런타임 의존성, Browser Source의 Qt 의존성 검증, Qt 통합 설계·검증 계획 |
| [docs/19-phase3-execution-log.md](docs/19-phase3-execution-log.md) | Phase 3 실행 기록 (멀티 송출 검증 결과·장애·장시간·자원) |
| [docs/20-multistream-engine.md](docs/20-multistream-engine.md) | 멀티 송출 엔진 설계: 인코더 공유, 상태 전이, 스레드 모델, 정지·Watchdog 제약 |
| [docs/21-phase3_1-execution-log.md](docs/21-phase3_1-execution-log.md) | Phase 3.1 실행 기록 (핸들 증가·할당 누수 원인, 직접 실행 환경, 스크린샷, 회귀, Git·SourceTree, 커밋 구성안) |
| [docs/22-product-structure-review.md](docs/22-product-structure-review.md) | 제품 소스 구조 검토안 (재사용/실험 코드 분류) + Phase 4 적용 결과 |
| [docs/23-phase4-execution-log.md](docs/23-phase4-execution-log.md) | Phase 4 실행 기록 (WebView2·Qt 비교, GUI 검증, Browser Source·Qt 공존, 회귀, 스크린샷) |
| [docs/24-desktop-app-architecture.md](docs/24-desktop-app-architecture.md) | 데스크톱 앱 구조·프로토콜·미리보기 통합·보안 경계·개발 방법 |
| [docs/25-phase4_1-execution-log.md](docs/25-phase4_1-execution-log.md) | Phase 4.1 실행 기록 (메뉴·미리보기 겹침 원인과 해결, 레이아웃, 경고 조사, 회귀, 스크린샷) |
| [docs/26-preset-profile-design.md](docs/26-preset-profile-design.md) | 프리셋·프로필 데이터 구조 설계 (Phase 5.1 구현 대상) |
| [_reference/README.md](_reference/README.md) | 참고 소스 확보 정책과 계획 |

## 라이선스

프로젝트 소스 공개 정책 및 라이선스는 **미정**이다. ([docs/04-license-analysis.md](docs/04-license-analysis.md) 참고)
