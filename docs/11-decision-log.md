# 11. 결정 기록 (Decision Log)

기록 규칙: 항목을 삭제하지 않는다. 결정이 바뀌면 새 항목을 추가하고 기존 항목의 상태를 `대체됨(→ D-n)`으로 변경한다.

상태: `제안` / `확정` / `보류` / `대체됨`

| ID | 날짜 | 주제 | 내용 | 근거 | 상태 |
|---|---|---|---|---|---|
| D-1 | 2026-12-04 | 문서 구조 | 요청된 21개 문서 대신 내용이 있는 12개 문서로 통합. 내용이 커지면 분리 | 빈 문서 대량 생성 금지, 엔진 미확정 상태에서 분리 시 중복 | 제안 |
| D-2 | 2026-12-04 | 미디어 엔진 | libobs(OBS 33.x, 특정 태그 고정) 1순위. 프론트엔드 포크(A안)는 하지 않음 | [03](03-technology-comparison.md) §2, 멀티 송출 요소가 libobs에서 입증됨 | 제안 (L-1 결정에 종속) |
| D-3 | 2026-12-04 | UI 기술 | WebView2 + C++ 호스트 1순위, Qt Widgets 대안. Phase 4 진입 시 PoC로 확정 | [03](03-technology-comparison.md) §3 | 보류 |
| D-4 | 2026-12-04 | 구조 원칙 | UI ↔ Controller는 명령/이벤트 인터페이스, libobs 의존은 Engine Adapter로 한정 | UI 교체 가능성, 테스트 용이성 | 제안 |
| D-5 | 2026-12-04 | 프로세스 모델 | 1차는 단일 프로세스(스레드 분리). 엔진 프로세스 분리는 실측 후 | 크로스 프로세스 미리보기 복잡도 | 제안 |
| D-6 | 2026-12-04 | 로컬 테스트 서버 | MediaMTX | Windows 단일 실행 파일, MIT, 활발 | 제안 |
| D-7 | 2026-12-04 | 작업 위치 | 대용량 소스·빌드는 OneDrive 밖 I: 드라이브 ASCII 경로 | OneDrive 동기화, 한글/공백 경로, C: 여유 74GB | 제안 (소유자 확인 필요) |
| D-8 | 2026-12-04 | 비밀정보 | 스트림 키·토큰은 DPAPI/Credential Manager. 설정 JSON에는 참조 ID만 | [05](05-system-architecture.md) §10 | 제안 |
| D-9 | 2026-12-04 | 외부 코드 | GPL 플러그인(obs-multi-rtmp, Branch Output)은 동작 원리만 참고, 코드 복사 금지 | 라이선스 정책 미정 | 확정 (요구사항) |
| D-10 | 2026-12-04 | 저장소 위치 | `I:\projects\broadcast-studio`로 복사 이전(해시 검증). OneDrive 원본은 사용자 확인 전까지 보존·미수정 | Phase 1 지시, D-7 | 확정 |
| D-11 | 2026-12-04 | 빌드 도구 | **VS Build Tools 2026(18.12.1) + MSVC v143 14.44(프리셋 고정) + v145(최신) + ATL + Windows SDK 10.0.26100**, CMake **4.4.4** portable | OBS 33.0.3 `CMakePresets.json`, CI 러너 `windows-2025-vs2026` 구성, Microsoft 구성요소 목록, OBS 위키 ([12](12-phase1-execution-log.md) §2) | 확정 (Phase 1에서 빌드 성공) |
| D-12 | 2026-12-05 | 빌드 병렬도 | MSBuild `--parallel 2` × `_CL_=/MP2` (RAM 16GB) | 실측 여유 RAM 최저 2.18GB, 8분 빌드 | 확정 (조정 가능) |
| D-13 | 2026-12-05 | OBS 기능 검증 방식 | 원본 무수정 OBS + portable 설정 템플릿 + 내장 Lua 하네스 + ffprobe 독립 검증 | GUI 직접 조작 불가, 재현 가능성 | 확정 (Phase 1 한정 테스트 도구) |
| D-14 | 2026-12-05 | 스레드 규칙 | 엔진/tick 스레드에서 UI 스레드를 동기 대기하는 호출 금지 | Phase 1 하네스 교착 2건 실측 ([12](12-phase1-execution-log.md) §10) | 제안 (Phase 2 설계 반영) |
| D-15 | 2026-12-05 | libobs 모듈 로딩 | 33.0 이후 `obs_load_core_modules()`/`obs_load_plugins()` 사용, `obs_load_all_modules()` 사용 금지(deprecated, no-op) | `libobs/obs.h:590`, `obs-module.c:570` | 제안 |
| D-16 | 2026-12-05 | Browser Source 경로 | 자체 앱은 obs-browser를 `ENABLE_BROWSER_PANELS=OFF`로 빌드해 Qt 의존 제거 시도 + `obs-frontend-api.dll`(콜백 미등록) 동봉 | dumpbin 의존성, obs-browser CMake ([14](14-libobs-standalone-analysis.md) §1) | **대체됨(→ D-20)**: 패널 off 빌드가 컴파일 실패 |
| D-17 | 2026-12-05 | PoC 위치·성격 | 기술 검증 코드는 `prototypes/`에 두고 제품 코드와 분리. 제품 디렉터리 구조는 아직 확정하지 않음 | Phase 2 지시 | 확정 |
| D-18 | 2026-12-05 | core 모듈 로딩 | `obs_add_safe_module()` 허용 목록으로 필요한 모듈만 로드. 비허용 모듈 DLL 파일은 런타임에 존재해야 함 | 전체 로드 시 `frontend-tools`가 Host 크래시, 33.0.3 로더는 파일 누락 시 중단 ([16](16-phase2-execution-log.md) L-1) | 확정 (Phase 2 실측) |
| D-19 | 2026-12-05 | 객체 수명·종료 | 장면은 해제 전 `obs_source_remove()`(Canvas 참조 해제), 종료 전 `while (obs_wait_for_destroy_queue())`, 디스플레이는 shutdown·창 파괴 전에 제거, `obs_output_stop()`은 작업 스레드에서 호출 | 이중 파괴 크래시·23초 블로킹 실측 ([17](17-libobs-host-guide.md) §4~6) | 확정 (Phase 2 실측) |
| D-20 | 2026-12-05 | Browser Source 현재 경로 | 원본 무수정 상태에서는 **Qt6Core/Gui/Widgets DLL을 런타임에 동봉**하고 QApplication 없이 obs-browser 사용(동작 확인). 툴팁 null 위험 대응(최소 QApplication 또는 패치)은 Phase 5 전 결정 | [18](18-runtime-and-browser-qt.md) §4 | 제안 |
| D-21 | 2026-12-05 | Host CRT·toolset | OBS와 같은 v143 14.44, 모든 구성 `/MD` | DLL 경계 CRT 혼합 방지 | 확정 |
| D-22 | 2026-12-05 | DPI | 실행 파일 매니페스트에 Per-Monitor V2 선언 | 없으면 DXGI 디스플레이 캡처 실패(실측) | 확정 |
| D-23 | 2026-12-05 | Browser Source Qt (O-9) | Qt6Core/Gui/Widgets DLL을 Browser Source 내부 런타임 의존성으로 포함. 제품 UI는 WebView2 후보 유지. 최소 QApplication·이벤트 루프 공존·예외 상황은 별도 시제품에서 검증(Q-1~Q-7) | 소유자 결정, [18](18-runtime-and-browser-qt.md) §6 | 확정 (D-20 구체화) |
| D-24 | 2026-12-05 | core 모듈 축소 (O-10) | 보류. 현재 런타임(최소 203 MB / 전체 864 MB)과 허용 목록 방식 유지 | 소유자 결정 | 확정 |
| D-25 | 2026-12-05 | 멀티 송출 작업 모델 | **대상별 전용 직렬 작업 스레드**(start/stop/해제), 상태 변경은 메인 스레드만 | 블랙홀 27초 블로킹 중 다른 대상 제어 정상(실측). 공용 단일 스레드는 격리 실패, 공용 풀은 블로킹 작업이 풀을 점유 ([20](20-multistream-engine.md) §5) | 확정 (Phase 3 실측) |
| D-26 | 2026-12-05 | 세션 세대 | 시작마다 새 libobs output 객체 + 세대 번호, 다른 세대의 이벤트는 버림 | 늦은 이벤트 실측 | 확정 |
| D-27 | 2026-12-05 | 연결 전 정지 | Starting/Connecting 상태의 정지는 `obs_output_force_stop` | `obs_output_stop`은 active 이전에 no-op → 연결 성공 시 송출이 계속됨(소스 확인) | 확정 |
| D-28 | 2026-12-05 | Watchdog | 보고 전용(정지 5초·연결 15초·재연결 30초). 강제 정지·스레드 종료·강제 destroy 하지 않음 | force_stop도 같은 30초 join(실측), 동시 호출은 이중 join | 확정 |
| D-29 | 2026-12-05 | 인코더 공유 키 | 영상(종류·크기·분주·비트레이트·RC·keyint·preset·스케일 방식)과 오디오(코덱·비트레이트·트랙)를 별도 키로 비교 | 비트레이트만으로 공유 판단 금지(지시) | 확정 |
| D-30 | 2026-12-05 | NVENC 스케일 | 해상도가 다른 NVENC/HEVC 프로필은 **GPU 스케일 기본**. 대상별 FPS는 캔버스 FPS의 정수 분주만 제공 | CPU 스케일 시 서버가 원본 해상도를 받음(실측) | 확정 |
| D-31 | 2026-12-05 | 공개 저장소 | `30bae50`의 계정 이름 노출은 기록만 하고 이력 변경·force push 하지 않음. 인증정보 노출 없음 | 지시 | 확정 |
| D-32 | 2026-12-05 | 정지 지연 (O-11) | 최대 약 30초 정지 지연을 **알려진 제약으로 수용**. OBS·librtmp 수정 없음, 출력별 작업 스레드 유지, Watchdog 보고 전용, 강제 종료·강제 해제 금지. 상태 정보에 "현재 상태 경과 시간"(`state_elapsed_s`)을 두어 UI가 종료 진행과 경과 시간을 표시할 수 있게 함. "30초 이내 종료 보장"이라고 표현하지 않는다 | 소유자 결정(Phase 3.1) | 확정 |
| D-33 | 2026-12-05 | 핸들 증가 (O-12) | 원인 확정: OBS 내부 스레드 2종이 끝난 뒤 join·detach 되지 않음(`rtmp-stream: send_thread`, `end_data_capture_thread`). 우리 코드 원인 아님 → 코드 수정 없음, **알려진 제약으로 기록**. OBS 핸들(스레드 핸들 등)을 우리가 직접 닫는 우회는 하지 않음(소유권 침범, 이중 해제 위험) | [21](21-phase3_1-execution-log.md) §3 실측 + 33.0.3 소스, 업스트림 master 동일 코드 | 확정 |
| D-34 | 2026-12-05 | 연결 직후 끊김 할당 누수 | 원인 확정: obs-outputs `send_thread`가 큐에서 꺼낸 영상 패킷을 `send_headers()` 실패(또는 `handle_socket_read()` 실패) 경로에서 해제하지 않음. 우리 코드 원인 아님 → 수정 없음, 재현 조건과 함께 기록 | [21](21-phase3_1-execution-log.md) §4 할당 스택 실측 | 확정 |
| D-35 | 2026-12-05 | 진단 도구 | 핸들 조사는 Sysinternals Handle 대신 **프로세스 내부 진단**(문서화된 `PssCaptureSnapshot` + 스레드 이름)으로 수행. 다운로드·관리자 권한 불필요. 할당 추적은 진단 실행에서만 obs.dll의 CRT 할당 함수 import를 메모리에서 가로채 호출 스택 기록(디스크의 OBS 파일·소스 무수정, 기본 실행에서는 꺼짐) | 승인된 다운로드를 쓰지 않고도 종류·발생 지점까지 확정 가능 | 확정 |
| D-36 | 2026-12-05 | 직접 실행 환경 | Phase 완료마다 사용자가 더블클릭으로 실행할 수 있는 폴더를 제공. Phase 3.1은 `I:\build\broadcast-studio\preview`(런타임은 OBS 빌드 파일 하드 링크, 추가 용량≈0). 생성 스크립트 `scripts/stage-preview.ps1`, 런처 템플릿 `scripts/preview/` | 소유자 지시 | 확정 |
| D-37 | 2026-12-05 | 제품 소스 구조 | `apps/desktop/*` + `core/*` 후보 구조를 [22](22-product-structure-review.md)에 검토만 기록. 프로토타입은 이동하지 않음. Phase 4에서 확정 | 소유자 지시 | 제안 |
| D-38 | 2026-12-05 | 개발 사이클·제품 방향 | 개인 독립 범용 송출 소프트웨어(회사·플랫폼 비종속). **Cycle 1(Phase 0~8)**: 엔진·멀티 송출·기본 UI·제작 기능·외부 도우미(표준 Browser Source/Dock)·범용 플랫폼·설치/업데이트 → 기능 완성 내부 개발 버전. **Cycle 2(Phase 8 이후)**: 제품명·브랜드·로고·디자인 시스템, UI·UX 전면 재설계, 고유 기능, 성능·호환성, 공식 홈페이지, 외부 테스트·정식 출시. 로드맵 재구성: 기존 Phase 7(배포 및 품질 검증)을 Phase 7(설치 및 업데이트)·Phase 8(기능 완성 내부 버전)로 나누고 다운로드 페이지는 Cycle 2로 이동. Cycle 1은 UI 교체 대비 분리 원칙(디자인 토큰, 브랜드 문자열 단일 정의, 플랫폼 UI 비침투, 플랫폼 계정 비강제) 준수. `broadcast-studio`는 저장소 이름이며 제품명 아님 | 소유자 지시 | 확정 |

## 미결정 사항 (소유자 결정 필요)

| ID | 질문 | 선택지 | 영향 | 필요 시점 |
|---|---|---|---|---|
| L-1 | 제품 소스를 GPL 호환으로 공개할 수 있는가 | 공개 가능 / 폐쇄형 필수 / 미정 | libobs 사용 가능 여부 → 전체 방향 | 2026-12-05: 소유자 결정 "GPL 가능성 열어둠, 최종 미정". **배포 전 확정 필요** |
| L-2 | 회사 제공 조건과 GPL 공개의 충돌 여부 | 별도 확인 | L-1 | 배포 전 |
| L-3 | 유료화 가능성 | | 수익 모델 | Cycle 2(정식 출시) 전 |
| O-1 | 개발 도구 설치 승인 (VS 2026 등, I: 사용) | | Phase 1 | ✅ 2026-12-05 승인·설치 완료 |
| O-2 | 저장소를 OneDrive 밖으로 이전할지 | 이전 / 유지(대용량만 외부) | 빌드 안정성 | ✅ 이전 완료(D-10). OneDrive 원본 삭제 여부는 O-5 |
| O-5 | OneDrive 원본 폴더 삭제 여부 | 삭제 / 보관 | 혼동 방지 | ✅ 2026-12-05 결정: 백업으로 보존, 삭제·수정 금지, 활성 개발은 I:만 |
| O-6 | `C:\ProgramData\obs-studio\shader-cache`에 추가된 빌드본 캐시 40개(101.7KB) 처리 | 그대로 둠(무해한 캐시) / 목록 기준 삭제 | 설치본과 공용 위치 | ✅ 2026-12-05 결정: 유지(삭제 안 함), 알려진 환경 제약으로 기록 |
| O-9 | Browser Source Qt 의존 대응 | Qt DLL 동봉 + 최소 QApplication / obs-browser 패치 유지(원본 수정 승인 필요) / 업스트림 기여 / 자체 CEF 플러그인 | 배포 크기·LGPL 고지·유지보수 | ✅ 2026-12-05 결정: Qt DLL 포함(D-23) |
| O-10 | core 모듈 축소 libobs 빌드를 제품 기본으로 할지 | 축소 빌드 / OBS 기본 빌드 + 허용 목록 | 배포 크기, OBS 업그레이드 비용 | ✅ 2026-12-05 결정: 보류(D-24) |
| O-11 | 응답 없는 서버에서 정지·종료가 최대 약 30초 걸리는 제약 대응 | UI 안내로 수용 / libobs·obs-outputs 소켓 타임아웃 패치(원본 수정 승인 필요) / 송출을 별도 프로세스로 격리 | 앱 종료 지연, 구조 복잡도 | ✅ 2026-12-05 결정: 알려진 제약으로 수용(D-32). 별도 프로세스 격리는 Phase 5 이후 재검토 가능 |
| O-12 | 출력 시작·정지마다 핸들이 늘어나는 현상 추가 조사 | Sysinternals Handle 등 도구로 핸들 종류 확인(도구 다운로드 필요) / OBS 원본과 비교 / 수용 | 장시간·잦은 재시작 시 자원 누적 | ✅ 2026-12-05 조사 완료: OBS 내부 원인 확정(D-33). 대응(업스트림 보고·패치 승인·수용) 선택은 O-13 |
| O-13 | O-12·D-34의 OBS 내부 누수 대응 | 수용(현재) / OBS 업스트림에 이슈·PR 보고 / 로컬 패치(원본 수정 승인 필요) | 송출 시작·정지 1회당 핸들 2~4개, 연결 직후 끊김 1회당 약 20 KB | Phase 8 전(품질, D-38) |
| O-8 (✅ 2026-12-05 완료: `reset --mixed 30bae50`, 작업 파일 해시 동일) | I: 사본을 원격 `origin/main`(`30bae50`)에 맞추는 방법 | 아래 참고 | 사용자가 2026-12-04 23:56 OneDrive 원본에서 Phase 0 문서를 커밋·push함. I: 사본은 `e197b74`에 머물러 있음. `30bae50`의 파일은 I:의 Phase 0 상태와 동일(해시 비교), I:에서 다른 8개 파일은 Phase 1 갱신분 | Phase 2 착수 전 |
| O-7 (✅ 2026-12-05 완료: `tests/harness/obs-reference/`로 보존·재현 확인) | Phase 1 테스트 하네스(`I:\test-media\harness`)를 저장소에 보관할지 | 저장소 `tools/`에 보관 / I:에만 유지 | 재현성 vs "구현 디렉터리는 스택 확정 후" 원칙 | Phase 2 착수 전 |
| O-3 | QSV/AMF 검증 장비 확보 | 내장 GPU 활성화(BIOS) / 별도 장비 | 인코더 호환성 | Phase 3~7 |
| O-4 | 법률 검토 시점·방법 | | 배포 | Phase 8 전·외부 배포 전 (L-1 관련은 더 이르게, D-38) |
