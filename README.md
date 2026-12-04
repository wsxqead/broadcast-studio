# broadcast-studio

자체 방송 PC 송출 프로그램 (개발용 저장소 이름이며 최종 제품명은 미정)

OBS Studio, XSplit Broadcaster, PRISM Live Studio와 같은 **범용 방송 송출 프로그램**을 독립 제품으로 개발하기 위한 저장소다.
특정 방송 플랫폼에 종속되지 않으며, **멀티 플랫폼 동시 송출을 기본 기능**으로 하는 Windows 데스크톱 응용프로그램을 우선 목표로 한다.

## 현재 상태

- **Phase 0 (프로젝트 초기 구성 및 기술 타당성 분석)** 진행 중
- 실제 구현 코드는 아직 없다. 기술 스택(미디어 엔진, UI 기술, 라이선스 정책)이 확정되기 전까지 `src/` 등 구현 디렉터리를 만들지 않는다.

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
| [docs/10-roadmap.md](docs/10-roadmap.md) | Phase 0~7 로드맵 |
| [docs/11-decision-log.md](docs/11-decision-log.md) | 결정 기록 및 미결정 사항 |
| [_reference/README.md](_reference/README.md) | 참고 소스 확보 정책과 계획 |

## 라이선스

프로젝트 소스 공개 정책 및 라이선스는 **미정**이다. ([docs/04-license-analysis.md](docs/04-license-analysis.md) 참고)
