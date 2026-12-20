# CLAUDE.md — broadcast-studio 개발 규칙

이 파일은 Claude Code 세션이 이 저장소에서 작업할 때 지켜야 할 원칙이다. 작업 시작 전에 반드시 읽는다.

## 1. 프로젝트 요약

- 범용 방송 송출 프로그램(OBS Studio, XSplit, PRISM Live Studio와 같은 범주)을 **독립 제품**으로 개발한다. 특정 회사나 방송 플랫폼에 종속되지 않는 개인 독립 소프트웨어다.
- `broadcast-studio`는 **개발 저장소 이름이며 최종 제품명이 아니다.**
- 개발은 세 사이클이다(D-38, D-71): **Cycle 1(Phase 0~8)** = 기능적으로 완성된 내부 개발 버전(기능 완성도·안정성, Phase 8은 기능 마무리·필수 회귀·Cycle 2 진입 준비), **Cycle 2(Phase 8 이후)** = 제품명·브랜드·디자인 시스템, UI·UX 전면 재설계, 고유 기능, 성능·자원 최적화, 홈페이지, 사용자 지원(장시간 안정성 시험 없음, 영향 범위 회귀는 유지), **Cycle 3(Cycle 1·2 완료 후, 별도 PC)** = 신규 PC 설치 검증, 종합 회귀, 장시간 송출·녹화, 누수 검증, 하드웨어·다중 모니터·고DPI·실제 플랫폼·실제 장치 검증, 알파·베타, 정식 출시. 상세는 [docs/10-roadmap.md](docs/10-roadmap.md).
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
- 제품 코드(Phase 4~): 엔진은 `core/`(정적 라이브러리 `bs_core`, prototypes도 같은 것을 링크 — 엔진 두 벌 금지), 데스크톱 앱은 `apps/desktop/native`(C++ 호스트, UI 디자인 요소 없음)와 `apps/desktop/ui`(React+TS, 레이아웃·문구·테마). UI↔호스트는 `apps/desktop/protocol/protocol.json` 계약의 명령·이벤트로만 통신하고, 명령을 추가하면 C++ 목록·TS 목록·protocol.json을 함께 고친 뒤 `--selftest`와 `npm test`를 돌린다. UI는 응답이 아니라 엔진 이벤트로 상태를 바꾼다. 구조와 개발 방법: [docs/24](docs/24-desktop-app-architecture.md).
- 데스크톱 앱 알려진 제약(Phase 4·4.1 실측, [docs/23](docs/23-phase4-execution-log.md), [docs/25](docs/25-phase4_1-execution-log.md)): 네이티브 미리보기는 HTML 위에 그려진다(airspace, CSS z-index로 해결되지 않음). 메뉴·툴팁·팝오버 등 떠 있는 UI는 반드시 `useOcclusion`으로 사각형을 등록하고(호스트가 미리보기 윈도 영역에서 잘라냄, D-45), 모달 대화상자가 열리면 미리보기를 숨긴다. QApplication 없이 Browser Source 툴팁이 뜨면 크래시한다(`--qt`로 회피). UI 테스트(vitest)는 대문자 드라이브 경로(`I:\`)에서 실행한다.
- 설정·프리셋(Phase 5.1, D-46): 설정 파일은 호스트의 `ConfigService`·`SettingsStore`만 읽고 쓴다(UI는 명령만). 스트림 키는 `credential_store`(Windows 자격 증명 관리자)에만 두고 설정 파일·로그·이벤트·내보내기에 쓰지 않는다. 자동 시험은 `--settings-dir`로 별도 폴더를 쓴다.
- 장면·소스(Phase 5.2, D-48~51, [docs/27](docs/27-scene-source-management.md)): 장면·소스는 `core/scene/SceneCatalog`만 만들고 지우며, 컬렉션은 엔진 상태 전체를 엔진이 로드한 컬렉션 id에 저장한다. 장면·소스 id는 한 공간. 속성 편집은 `source_properties`(obs_properties 기술자 + 검증)로만 하고 소스별 화면을 하드코딩하지 않는다. 버튼·소스 종류는 허용 목록. 개인 화면·카메라 캡처 소스는 자동 시험에서 만들지 않는다. `obs_data_first`는 참조를 올리므로 끝까지 순회하지 않으면 `obs_data_item_release`.
- 브라우저 독·필터·전환·단축키(Phase 5.5, D-61~66, [docs/30](docs/30-browser-dock-extensions.md)): 독은 `DockHost`만 만들고 UI와 **다른 WebView2 사용자 데이터 폴더**를 쓴다. 독 WebView에 메시지 브리지·호스트 객체·스크립트 주입을 추가하지 않는다(외부 페이지 = 비신뢰). 독 로그에는 출처(scheme://host)만 쓴다. 필터는 `core/scene/source_filters` 허용 목록(오디오·영상, 대상 종류 검사)만. 전환 중 장면 선택은 마지막 1개 대기, 전환 끝내기는 `obs_transition_set`(force_stop은 신호만). 전역 단축키는 사용자가 켠 것만 등록하고 종료 시 해제. UI 파일 수정은 개발 서버 시나리오 실행 중에 하지 않는다(HMR이 시험을 다시 시작시킴).
- 자동 시험 입력(Phase 5.6, D-67): `diag.previewInput` 자동 드래그 중 실제 마우스 메시지는 버린다. 편집기 시험이 비결정적으로 실패하면 대기·재시도로 덮지 말고 `FOREIGN pointer` 로그부터 본다. 시험은 Git Bash `tests/harness/desktop/run-ui-test.sh`(PowerShell 불필요).
- 스튜디오 모드(Phase 6.1, D-72·73, [docs/33](docs/33-phase6_1-studio-mode.md)): Program = 채널 0 전환 소스(송출·녹화는 캔버스만 읽음, 출력 구조 변경 금지), Preview는 미리보기 창 왼쪽 절반에만 직접 렌더한다(두 번째 캔버스·인코더 추가 금지). 편집 대상 장면은 `SceneCatalog::edit_scene_id()` 한 곳에서만 정의하고 편집기·소스 목록·상호작용이 이를 따른다. 스튜디오 모드의 `scene.select`는 Preview 지정이고 Program은 `studio.transition`만 바꾼다. 소스를 공유하면 속성·필터·오디오 변경이 Program에 반영되므로 `live`·`shared` 표시를 유지한다.
- OBS 설정 가져오기(Phase 6.2, D-74·75, [docs/34](docs/34-phase6_2-obs-import.md)): OBS 폴더는 읽기 전용, 변환기(`obs_import`)는 디스크에 쓰지 않고 저장은 `ConfigService::handle_obs`가 기존 검증·원자적 저장·롤백으로 **새 항목만** 만든다. 스트림 키·비밀 값·스크립트·플러그인은 가져오지 않고, 허용 목록 밖 소스·필터는 보고만 하며, 가져오는 동안 주소·경로를 열지 않는다. UI는 파일/폴더 이름만 보내고 호스트가 다시 훑어 연다. 자동 시험은 합성 OBS 폴더와 `--obs-config-dir`만 쓰고 **실제 OBS 설정은 승인 없이 열지 않는다**. 로그에는 개수만 쓴다.
- 플랫폼 어댑터·송출 대상(Phase 6, D-69, [docs/32](docs/32-phase6-platform-adapters.md)): 플랫폼별 지식은 `native/src/platform_adapters.cpp`(카탈로그 + `preset.check` 검사)에만 둔다. 송출은 항상 서버 주소 + 스트림 키(`rtmp_custom`)이고 플랫폼 계정·OAuth를 요구하지 않는다. 공식 문서로 확인하지 못한 서버 주소·비트레이트·요구사항은 임의로 넣지 않고 "미검증"으로 표시한다(현재 서버 주소는 어느 플랫폼도 기본값 없음). 서버 주소에 `user:pass@`·`?`·`#`·공백 금지(키가 설정·내보내기·로그로 새는 것 방지). RTMPS 인증서 검증은 항상 켜져 있고 끄는 옵션을 만들지 않는다. 실제 외부 플랫폼 송출은 사용자 승인 없이 하지 않는다.
- WebView2 시작(Phase 6.0, D-70, [docs/32 §1](docs/32-phase6-platform-adapters.md)): 초기화 실패는 단계(`runtime-check`·`environment`·`controller`)와 HRESULT를 기록하고, 런타임 미설치와 초기화 실패를 구분한다. 재시도는 허용 목록의 일시적 HRESULT만 최대 2회(로그에 원인 유지)이며 무조건 재시도로 원인을 숨기지 않는다. 이전 실행 로그는 `desktop.log.prev`로 보존한다. 사용자 데이터·쿠키·자격 증명·WebView2/Edge 프로세스를 임의로 지우거나 종료하지 않는다. 시작 안정성 시험: `tests/harness/desktop/webview-launch-stress.py`.
- 설치·업데이트·진단(Phase 7, D-76~D-82, [docs/35](docs/35-phase7-install-update.md)): 설치 프로그램은 `installer/installer.nsi`(NSIS 3.11, `I:\devtools\nsis-3.11`), 패키지는 `scripts/release/build-package.py`로 만들고 이름·게시자·버전은 `apps/desktop/product.json` 한 곳에서만 읽는다. **설치형(`install-manifest.txt` 존재)의 프로그램 폴더에는 쓰지 않는다**(로그·WebView2·플러그인 설정·덤프·업데이트는 `%LOCALAPPDATA%`, 설정은 `%APPDATA%`). 업데이트 신뢰는 서명된 매니페스트(`update_verify`, ECDSA P-256/CNG)만 근거로 하며, 검증 로직을 약화하거나 우회 옵션을 만들지 않는다. 개발 키는 `BS_RELEASE_BUILD=OFF` 빌드에만 컴파일되고 개인 키는 저장소에 두지 않는다(`I:\build\broadcast-studio\signing`). 자동 확인·외부 전송은 없다(확인은 사용자 클릭, 덤프·로그 전송 기능 금지). 업데이트 적용은 송출·녹화 중 호스트가 거부한다. 제거는 설치 목록의 파일만 지우고, **NSIS `RMDir /r`는 junction을 따라가 바깥 파일을 지우므로(Phase 8 실측, D-83) 쓰지 않고 `safe_rmdir.nsh`의 `SafeRmDir`만 쓴다.** 시험은 `tests/harness/desktop/run-install-test.py`(`/NOINTEGRATION`, `--data-dir`, 127.0.0.1)만으로 하고 **실제 레지스트리·바로가기·시스템 설치가 필요한 시험은 승인 후**. 개발 전용 옵션(`--update-e2e`, `--simulate-crash`, `--update-installer-args`)은 `-dev` 버전에서만 동작한다.
- `prototypes/`는 기술 검증용 PoC다. 제품 코드로 승격할 때는 [docs/17-libobs-host-guide.md](docs/17-libobs-host-guide.md) §8의 "가져갈 것/버릴 것"을 기준으로 다시 설계한다.
- libobs(OBS 33.0.3) 사용 규칙(Phase 2 실측, [docs/11-decision-log.md](docs/11-decision-log.md) D-18~D-22): core 모듈은 `obs_add_safe_module` 허용 목록으로만 로드, 장면은 해제 전 `obs_source_remove`, 종료 전 `while (obs_wait_for_destroy_queue())`, `obs_output_stop`은 작업 스레드에서, 엔진 콜백에서 UI 동기 대기 금지, 실행 파일에 Per-Monitor V2 DPI 매니페스트, OBS와 같은 toolset·`/MD` CRT.
- 멀티 송출 규칙(Phase 3 실측, D-25~D-30, [docs/20-multistream-engine.md](docs/20-multistream-engine.md)): 대상별 직렬 작업 스레드에서만 start/stop, 상태는 메인 스레드에서만 변경, 시작마다 새 output + 세대 번호, 연결 전(Starting/Connecting) 정지는 `force_stop`, stop과 force_stop 동시 호출 금지, Watchdog은 보고 전용, NVENC 해상도 변경은 GPU 스케일, 대상별 FPS는 캔버스 FPS의 정수 분주만. "송출 유지"는 상태 로그가 아니라 **서버 재수신 검사**로 판정한다.
- OBS 내부 알려진 제약(Phase 3.1 실측, D-32~D-34, [docs/21](docs/21-phase3_1-execution-log.md)): 정지 최대 약 30초(수용, "30초 이내 보장" 표현 금지), 송출 정지마다 OBS 내부 스레드 핸들 잔류, 연결 직후 끊김 시 패킷 1개 미해제. OBS 소유 핸들·객체를 우리 코드가 대신 닫거나 해제하지 않는다.
- 각 Phase 완료 시 문서·자동 시험 결과와 함께 **사용자가 더블클릭으로 실행할 수 있는 프로그램**을 제공하고 실제 실행 스크린샷(우리 프로그램 창만, 개인 화면 제외)을 남긴다(D-36, `scripts/stage-preview.ps1`).
- OBS API는 온라인 문서보다 **고정한 태그(33.0.3)의 소스**를 기준으로 확인한다(33.0에서 모듈 로딩·Canvas 등 변경이 있었고 문서가 뒤처져 있다).
- 테스트 경로는 `tests/harness/local.env.ps1`, 빌드 경로는 `CMakeUserPresets.json`(둘 다 git 제외)에만 둔다. 공통 파일에 개인 경로를 쓰지 않는다(공개 저장소).

- 위젯 URL(Phase 8, D-84, [docs/36](docs/36-phase8-cycle1-closure.md)): Browser Source·독 URL은 비밀일 수 있다. 내보내기는 `url_redact`로 비밀 부분만 가리고, 로그에는 URL 전체를 쓰지 않는다(libobs 로그 처리기가 origin만 남김). 정상 URL을 임의로 바꾸지 않는다.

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
- 시험 자동화(2026-12-09): 사용자 승인 없이 실제 마우스 커서를 옮기거나 사용자 키보드·다른 프로그램 입력을 조작하지 않는다. `taskkill /IM node.exe`처럼 이름으로 프로세스를 일괄 종료하지 않는다(node·python·WebView2 등). 시험이 만든 프로세스는 PID·실행 경로·용도를 기록하고 그 PID만 종료한다. 포트 번호만으로 소유권을 판단하지 않는다. PowerShell 실행 제한은 우회하지 않고 Git Bash·Python(`py`)을 쓴다.

## 9. Git과 배포

Git 스테이징·커밋·푸시는 **프로젝트 소유자가 직접 관리한다**(2026-12-05, 모든 Phase에 적용).

- Claude Code가 하는 일: 소스 분석·작성, 파일 생성·수정, 빌드, 테스트, 문서 작성·갱신, 변경사항 검토, `git status`/`git diff`/`git log` 등 **읽기 전용 조회**, 최종 결과 보고.
- 하지 않는 일(사용자가 그 작업을 명시적으로 요청한 경우만 예외): `git add`, `git commit`, `git push`, `git pull`, `git reset`, `git rebase`, `git merge`, `git clean`, `git mv`/`git rm`, 강제 checkout, 브랜치 생성·변경, 이력 변경, 원격 설정 변경, GitHub 공개 여부 변경. 파일 이동은 일반 파일 이동으로 하고 Git 반영은 소유자가 한다.
- 작업 시작 전 현재 브랜치·HEAD·`git status`를 읽기 전용으로 확인하고, 기존 사용자 변경사항을 삭제하거나 덮어쓰지 않는다.
- 작업 종료 후 생성·수정·삭제한 파일 목록과 최종 Git 상태만 보고한다(커밋 구성 준비는 요청이 있을 때만).
- VS Code, Claude Code, SourceTree는 모두 `I:\projects\broadcast-studio`를 사용한다.
- 릴리스 생성, 외부 배포, 외부 서버 생성, 유료 서비스 신청, 외부 이슈 등록(OBS 업스트림 포함)을 하지 않는다.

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

## 12. 개발 효율화 (2026-12-06, 토큰·컨텍스트 절약)

토큰 절약을 이유로 실제 구현, 코드 품질, 보안, 필수 테스트를 생략하지 않는다.

**읽기·범위**
- CLAUDE.md와 현재 작업에 직접 필요한 결정 사항(docs/11)·문서·소스만 확인한다. 이전 단계의 문서 전체와 실행 로그를 다시 읽지 않는다.
- 확정된 기술·결정과 검증된 기능을 특별한 이유 없이 다시 분석하지 않는다. 같은 파일·명령 결과를 반복 조회하지 않는다.
- 작업 범위를 임의로 넓히지 않는다. 독립적인 작업은 묶어서 처리한다.

**세션 관리**
- 독립적인 개발 단계(Phase)가 끝나면 인계 정보는 기존 문서(docs/10 현재 단계, 해당 Phase 문서의 결과 절)에 간결하게 남기고, 별도 인계 문서를 반복 생성하지 않는다.
- 완료 보고 끝에 다음 단계 시작 전 `/clear`를 권장한다.

**모델·서브 에이전트** (2026-12-09)
- 기본 개발 모델은 Sonnet(분석·설계·구현·빌드·테스트·회귀·문서). 모델 변경·설정은 소유자가 관리한다.
- Opus는 복잡한 아키텍처 결정, 해결 어려운 엔진 오류, 메모리·스레드 문제, 반복되는 비결정적 오류, 중요한 보안 구조 검토, 기존 설계의 근본 변경에만 **자문**으로 쓴다(원인 분석·방향 제시까지, 구현·검증은 Sonnet). 호출·전환은 **사용자 승인 후**, 먼저 현재 문제·재현 조건·확인된 사실·관련 파일·시도한 방법·해결되지 않은 이유·자문 요청을 간결히 정리해 보고한다. 전체 재분석·일반 구현을 맡기지 않는다.
- 서브 에이전트는 몇 번의 도구 호출로 끝나는 작업에는 쓰지 않고, 같은 문제를 여러 모델이 중복 분석하지 않는다. 단순 탐색·요약은 Haiku, 일반 개발은 Sonnet. Opus 서브 에이전트는 자동 생성하지 않는다.
- 모델 절약을 이유로 필수 검증·보안 검토를 생략하지 않는다. 독립적인 다음 작업은 새 세션에서 시작한다.

**테스트·도구 출력**
- 테스트는 변경 영향 범위와 핵심 회귀 중심. 엔진·공통 기능을 바꾸면 필요한 회귀는 생략하지 않는다. 전체 통합 검증은 Phase 5.6·Phase 8 등 필요한 시점에 한다.
- **장시간 안정성 시험은 Cycle 3으로 이관**(D-68 갱신, D-71). Cycle 1~2에서는 기능 검증과 단시간 통합 검증만 하고, 20분 이상 고부하 시험은 사용자 승인 없이 실행하지 않으며 여러 고부하 시험을 동시에 실행하지 않는다. 합성 시험 음원을 실제 스피커로 내지 않고(청취는 사용자 직접 확인), 불필요한 인코딩·병렬 FFmpeg를 피하며, 통과한 시험을 변경 근거 없이 반복하지 않는다. CPU 부하 발생 도구로 PC를 달구지 않는다. 8시간·24시간 시험은 Cycle 3에서도 필수가 아니다(필요할 때만). 중단·단축된 시험은 실제 수행 시간과 결과를 그대로 기록하고 통과로 처리하지 않는다(Phase 5.6 60분 시험 = 약 4.5분 중단). 진행 중인 시험을 끊을 때는 PID를 확인한 우리 앱 창에 `WM_CLOSE` wParam=1을 보낸다. 치명 결함·보안·데이터 손상·명백한 누수는 발견 즉시 수정한다. 출처 불명 자격 증명(22개)은 삭제하지 않는다.
- 장시간 시험은 스크립트가 진행 상황과 결과를 파일에 기록하게 하고 백그라운드로 실행한다. 완료 알림 전에 상태를 반복 조회하지 않는다.
- 성공 로그는 요약(결과 줄만)해서 보고, 실패한 경우에만 필요한 부분을 확인한다.
- 스크린샷은 핵심 화면 2~4장, 실제로 확인이 필요한 경우에만 연다.

**문서·보고**
- 새 문서보다 기존 문서 갱신을 우선한다. 반복 실행 기록과 장문 보고를 줄인다.
- 완료 보고는 구현 기능, 검증 결과, 실패·미검증 사항, 변경 파일, 실행 방법, 다음 작업 중심으로 간결하게 쓴다.

## 13. 테스트 환경 보호 (GUI 자동화)

Phase 4.1에서 다른 프로그램 창을 이동·캡처한 사고가 있었다. 재발 방지:

- 창 제목만으로 테스트 대상을 판단하지 않는다. **직접 실행한 프로세스의 PID와 그 창의 HWND(창 클래스 포함)**를 확인한 뒤에만 조작한다.
- 테스트 대상 프로그램에 속한 창만 조작한다. 다른 프로그램의 창을 이동·크기 변경·포커스 변경하지 않는다.
- 전체 데스크톱·화면 영역 캡처(CopyFromScreen 등)를 하지 않는다. 캡처는 대상 창 자체(PrintWindow)만.
- 테스트 대상 확인에 실패하면 그 자동화 작업을 중단한다(추측으로 진행하지 않음).
