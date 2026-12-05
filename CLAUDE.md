# CLAUDE.md — broadcast-studio 개발 규칙

이 파일은 Claude Code 세션이 이 저장소에서 작업할 때 지켜야 할 원칙이다. 작업 시작 전에 반드시 읽는다.

## 1. 프로젝트 요약

- 범용 방송 송출 프로그램(OBS Studio, XSplit, PRISM Live Studio와 같은 범주)을 **독립 제품**으로 개발한다. 특정 회사나 방송 플랫폼에 종속되지 않는 개인 독립 소프트웨어다.
- `broadcast-studio`는 **개발 저장소 이름이며 최종 제품명이 아니다.**
- 개발은 두 사이클이다(D-38): **Cycle 1(Phase 0~8)** = 기능적으로 완성된 내부 개발 버전(디자인보다 기능 완성도·안정성), **Cycle 2(Phase 8 이후)** = 제품명·브랜드·디자인 시스템, UI·UX 전면 재설계, 고유 기능, 홈페이지, 외부 테스트·정식 출시. 상세는 [docs/10-roadmap.md](docs/10-roadmap.md).
- Windows 데스크톱 우선, 멀티 플랫폼 동시 송출이 기본 기능, 기본 기능에 로그인 불필요, 별도 중계 서버 없음.
- 현재 단계와 결정 사항: [docs/10-roadmap.md](docs/10-roadmap.md), [docs/11-decision-log.md](docs/11-decision-log.md)
- 범위와 제외 범위: [docs/00-project-overview.md](docs/00-project-overview.md)

## 2. 작업 전 확인

1. 현재 Phase와 해당 Phase의 금지 사항을 [docs/10-roadmap.md](docs/10-roadmap.md)에서 확인한다.
2. 관련 결정이 [docs/11-decision-log.md](docs/11-decision-log.md)에 이미 있는지 확인한다. 기존 결정을 뒤집을 때는 근거와 함께 새 항목을 추가한다(기존 항목은 삭제하지 않고 상태만 변경).
3. 요청이 제품 범위 밖(시청 서비스, 자체 채팅/후원/TTS 서버, 클라우드 중계, 결제 등)이면 진행 전에 알린다.

## 3. 기술 판단과 기록

- 기술 판단에는 **선정 이유, 대안, 장단점, 동작 원리**를 함께 기록한다.
- 프로젝트 소유자는 웹/백엔드/인프라 경험이 있고 C/C++, Qt, Windows 네이티브, 영상 처리, GPU 인코딩은 기초 수준이다. 설명은 웹 개발의 유사 개념과 비교하고, 용어는 [docs/01-glossary.md](docs/01-glossary.md)를 갱신하며 사용한다.
- 문서에는 **확인된 사실 / 설계 제안 / 추정치 / 미확정**을 구분해서 쓴다. 외부 자료는 URL, 조사 일자, 버전 또는 commit hash를 기록한다.
- 확인하지 않은 버전·기능을 추측으로 확정하지 않는다.
- 대규모 기술 변경(엔진 교체, UI 기술 변경, 프로세스 구조 변경) 전에는 장단점 비교 문서를 먼저 작성하고 승인을 받는다.
- 불필요한 추상화와 과도한 모듈 분리를 하지 않는다.

## 4. 구현과 검증

- 확인되지 않은 내용을 "구현 완료" 또는 "동작함"으로 표현하지 않는다.
- **실제 테스트**(실제 장치/실제 송출/실제 빌드)와 **모의 테스트**(mock, 로컬 테스트 서버, 단위 테스트)를 구분해서 보고한다.
- 작업 후 변경 파일과 영향 범위를 보고하고, 단계별 작업 및 검증 결과를 문서에 남긴다.
- `prototypes/`는 기술 검증용 PoC다. 제품 코드로 승격할 때는 [docs/17-libobs-host-guide.md](docs/17-libobs-host-guide.md) §8의 "가져갈 것/버릴 것"을 기준으로 다시 설계한다.
- libobs(OBS 33.0.3) 사용 규칙(Phase 2 실측, [docs/11-decision-log.md](docs/11-decision-log.md) D-18~D-22): core 모듈은 `obs_add_safe_module` 허용 목록으로만 로드, 장면은 해제 전 `obs_source_remove`, 종료 전 `while (obs_wait_for_destroy_queue())`, `obs_output_stop`은 작업 스레드에서, 엔진 콜백에서 UI 동기 대기 금지, 실행 파일에 Per-Monitor V2 DPI 매니페스트, OBS와 같은 toolset·`/MD` CRT.
- 멀티 송출 규칙(Phase 3 실측, D-25~D-30, [docs/20-multistream-engine.md](docs/20-multistream-engine.md)): 대상별 직렬 작업 스레드에서만 start/stop, 상태는 메인 스레드에서만 변경, 시작마다 새 output + 세대 번호, 연결 전(Starting/Connecting) 정지는 `force_stop`, stop과 force_stop 동시 호출 금지, Watchdog은 보고 전용, NVENC 해상도 변경은 GPU 스케일, 대상별 FPS는 캔버스 FPS의 정수 분주만. "송출 유지"는 상태 로그가 아니라 **서버 재수신 검사**로 판정한다.
- OBS 내부 알려진 제약(Phase 3.1 실측, D-32~D-34, [docs/21](docs/21-phase3_1-execution-log.md)): 정지 최대 약 30초(수용, "30초 이내 보장" 표현 금지), 송출 정지마다 OBS 내부 스레드 핸들 잔류, 연결 직후 끊김 시 패킷 1개 미해제. OBS 소유 핸들·객체를 우리 코드가 대신 닫거나 해제하지 않는다.
- 각 Phase 완료 시 문서·자동 시험 결과와 함께 **사용자가 더블클릭으로 실행할 수 있는 프로그램**을 제공하고 실제 실행 스크린샷(우리 프로그램 창만, 개인 화면 제외)을 남긴다(D-36, `scripts/stage-preview.ps1`).
- OBS API는 온라인 문서보다 **고정한 태그(33.0.3)의 소스**를 기준으로 확인한다(33.0에서 모듈 로딩·Canvas 등 변경이 있었고 문서가 뒤처져 있다).
- 테스트 경로는 `tests/harness/local.env.ps1`, 빌드 경로는 `CMakeUserPresets.json`(둘 다 git 제외)에만 둔다. 공통 파일에 개인 경로를 쓰지 않는다(공개 저장소).

## 5. 라이선스와 외부 소스

- 라이선스 검토 없이 외부 소스코드를 복사하거나 이식하지 않는다. ([docs/04-license-analysis.md](docs/04-license-analysis.md))
- `_reference/`의 소스는 읽기 전용 참고 자료다. 수정하지 않으며 Git에 포함하지 않는다.
- 프로젝트 LICENSE 파일을 임의로 생성하거나 라이선스를 선택하지 않는다(소유자 결정 사항).
- OBS 등 타 제품의 이름·로고·상표를 제품 브랜딩에 사용하지 않는다.

## 6. 회사 프로젝트와의 독립성

- 회사 프로젝트의 소스코드, DB, Redis, API, 운영 서버, 계정, 인증정보, 내부 설정을 사용하거나 접근하지 않는다.
- 회사 프로젝트 파일을 수정하지 않는다.
- FLEXTV는 지원 플랫폼 중 하나일 뿐이다. 플랫폼 전용 로직은 Platform Adapter 영역에만 둔다. 공통 엔진에 특정 플랫폼 의존을 넣지 않는다.

## 7. 민감정보

- 스트림 키, OAuth 토큰, 비밀번호 등을 코드, 문서, 로그, 커밋, 터미널 출력에 남기지 않는다.
- 테스트에는 로컬 테스트 서버와 가짜 키를 사용한다. 실제 방송 플랫폼 연결과 실제 송출은 명시적 요청이 있을 때만 한다.

## 8. 사용자 환경 보호

- 대용량 다운로드, 개발 도구 설치, 전체 저장소 clone, 의존성 다운로드는 **용량·위치·영향을 먼저 보고하고 승인 후** 진행한다.
- 관리자 권한 작업, 시스템 환경변수 변경, 프로그램 설치/제거를 임의로 하지 않는다.
- 다른 프로젝트 디렉터리와 기존 개발 환경(Node/nvm, Python, OBS 설치본 등)을 변경하지 않는다.
- 작업 경로(2026-12-04 이전): 저장소 `I:\projects\broadcast-studio`(VS Code·Claude Code·SourceTree 모두 이 경로만 사용), 참고 소스 `I:\references\`, 개발 도구 `I:\devtools\`, 빌드 `I:\build\`, 캐시 `I:\caches\`, 테스트 녹화·로그 `I:\test-media\`. OneDrive 경로의 옛 사본은 사용자 확인 전까지 삭제하지 않으며 수정하지도 않는다. ([docs/12-phase1-execution-log.md](docs/12-phase1-execution-log.md))
- 개발 도구는 시스템 PATH에 추가하지 않고 전체 경로로 실행한다(예: `I:\devtools\cmake-4.4.4\bin\cmake.exe`).
- 서버형 도구(MediaMTX 등)는 실행 전에 기본 활성 기능을 모두 확인하고 localhost에만 바인딩한다. 방화벽 허용 창이 뜨면 허용하지 않는다.
- 설정 파일은 BOM 없는 UTF-8로 쓴다(PowerShell 5.1의 `Out-File -Encoding utf8`은 BOM을 붙인다).

## 9. Git과 배포

- 명시적 요청 없이 `git add`(staging), `git commit`, `git push`를 하지 않는다.
- 릴리스 생성, 외부 배포, 외부 서버 생성, 유료 서비스 신청을 하지 않는다.

## 10. 문서 언어

- 내부 문서와 README는 한국어로 작성하고, 기술 용어와 소스코드 식별자는 영어 원문을 병기한다.

## 11. Cycle 1 설계 원칙 (UI 전면 교체 대비, D-38)

Cycle 2에서 UI·UX를 전면 재설계한다. Cycle 1 코드는 **UI 계층만 바꿔 교체할 수 있게** 만든다.

- UI와 엔진 로직을 분리한다. 미디어 엔진, 애플리케이션 상태, UI 컴포넌트, 테마, 플랫폼 연동을 별도 계층으로 둔다. UI는 명령/이벤트로만 엔진과 통신한다.
- UI 컴포넌트는 재사용 가능하게 만든다. 레이아웃 변경이 방송 엔진·상태 로직에 영향을 주지 않게 한다.
- 색상·글꼴·크기·간격은 **디자인 토큰**으로 관리하고 컴포넌트에 값을 직접 쓰지 않는다. 라이트·다크 테마 확장을 고려한다.
- 제품명·브랜드 문자열·로고는 한 곳에서 정의하고 하드코딩을 최소화한다(현재 이름 `broadcast-studio`는 임시).
- 특정 플랫폼 전용 UI·로직이 공통 기능에 침투하지 않게 한다. FLEXTV는 여러 지원 플랫폼 중 하나로만 취급한다. 특정 플랫폼 계정을 강제로 요구하지 않는다.
- 외부 방송 도우미는 표준 Browser Source·Browser Dock으로 연동한다.
- OBS는 미디어 엔진·기능 구현의 **참고 대상**이다. 디자인이나 사용자 경험을 그대로 복제하지 않는다.
- Cycle 1에서는 브랜드·로고·디자인 시스템 작업을 시작하지 않는다(Cycle 2 범위). 지시 없이 디자인 작업으로 범위를 넓히지 않는다.
