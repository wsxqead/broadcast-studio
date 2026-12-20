# Phase 8 — Cycle 1 최종 정리 (2026-12-20)

> 상태: 구현·격리 자동 검증 완료, **소유자의 Cycle 1 종료 승인과 Cycle 2 진입 결정 대기**. 아래에서 *확인된 사실*은 이번 세션에서 직접 실행·측정한 것, *추정*은 가설, *미검증*은 하지 않은 것이다.

## 1. 상위 모델 자문 (실제 호출 기록)

| 모델 | 호출 | 주제 | 결과 |
|---|---|---|---|
| **Fable** (`Agent`, `model=fable`, 읽기 전용) | 실제 호출·응답 수신 | 전체 아키텍처(엔진, 호스트↔UI, 멀티 송출, 수명, 설정·자격 증명, 어댑터, 설치·업데이트, 유지보수, macOS, Cycle 2 제약) | 구조 변경 불필요. 소규모 수정 5건(A~E) + Cycle 2 제약 목록 |
| **Opus** (`Agent`, `model=opus`, 읽기 전용) | 실제 호출·응답 수신 | `bnum_allocs=1`, OBS 핸들·패킷 누수, WebView2 시작, 설치·제거 경로, 토큰 보호, 크래시 처리기 | 수정 권고 다수(아래 §2), 대규모 구조 변경 불필요 |
| 그 외 전부 | Sonnet 5.5 | 구현·시험·문서 | — |

두 자문 모두 대규모 구조 변경은 요구하지 않았다. 그래서 구현 전 소유자 승인이 필요한 항목은 **없다**(Fable이 "소유자 승인 필요"로 분리한 4건은 Cycle 2 이후 결정 사항이며 §6에 둔다).

## 2. 권고 분류와 반영 결과

| # | 권고(출처) | 심각도 | 분류 | 결과 |
|---|---|---|---|---|
| 1 | 설치·제거의 `RMDir /r`이 junction을 따라가는지(Opus 미확인, Fable C) | **high(실측)** | Phase 8 | **확인됨: NSIS 3.11 `RMDir /r`는 junction을 따라가 바깥 폴더 파일까지 삭제**(격리 시험). `installer/safe_rmdir.nsh`(재분석 지점은 링크만 제거) 작성, `RMDir /r` 11곳 전부 교체, 격리 시험 통과 |
| 2 | 내보내기에 토큰 노출(O-16, Fable D·Opus 5) | high | Phase 8 | **부분 반영**: 내보내기 시 Browser Source URL의 비밀로 보이는 부분만 `REDACTED`로 치환(§3). 자격 증명 저장소로 URL 이전은 **미반영**(§5) |
| 3 | obs-browser JS 오류가 전체 URL을 `desktop.log`에 남김(Opus 5) | medium | Phase 8 | libobs 로그 처리기에서 모든 URL을 `scheme://host[:port]`로 축소. 자체 시험 4건 통과 |
| 4 | 크래시 처리기 마지막 `host_log`가 잠금을 잡음(Fable B·Opus 6-1) | medium | Phase 8 | 제거(`OutputDebugStringA`로 대체). 덤프·txt는 그 전에 기록됨 |
| 5 | CRT 종료 경로·스택 오버플로(Opus 6-2·3) | low | Phase 8 | `invalid_parameter`·`purecall`·`terminate`·`SIGABRT`를 같은 처리기로 연결, 스택 보장 64 KB 설정. `__fastfail`·힙 손상은 WER에 맡김(문서화) |
| 6 | `--dev-url` 제한 없음(Fable A) | medium | Phase 8 | 배포 빌드에서는 무시, 개발 빌드는 루프백(`127.0.0.1`·`localhost`)만 |
| 7 | `bnum_allocs=1` 진단(Opus 1) | low | Phase 8(진단만) | 프로세스 끝에서 `late bnum_allocs` 한 번 더 기록. 결과는 §4 |
| 8 | IntegrationTest·ProfileTest lint | — | Phase 8 | 0 오류(§3) |
| 9 | 시험 컴포넌트가 제품 번들에 포함(Fable E) | low | **Cycle 2** | 자동 시험 하네스가 빌드된 `dist`를 쿼리 파라미터로 쓰므로 지금 빼면 시험이 깨짐. 정적 모드에서는 호스트가 URL을 정해 실행 경로가 없음(추정). Cycle 2의 "시험용/제품용 번들 분리"로 이관 |
| 10 | `BrowserProcessExited` 대기·종료 후 경과 시간 로그(Opus 3) | low~medium | **미반영 → Cycle 2** | WebView2 종료 순서를 바꾸는 변경이라 시험 없이 넣지 않음. WebView2 시작 재현 시험(`webview-launch-stress.py`)과 함께 Cycle 2 초기 |
| 11 | WebView2 `ProcessFailed` 복구(Opus 3) | medium | Cycle 2 | 렌더러 Reload·브라우저 재생성 |
| 12 | 짧은 연결 반복 시 재연결 중단·키 확인 안내(Opus 2) | low~medium | Cycle 2 | 패킷 누수 상한을 줄이고 사용성도 개선 |
| 13 | mutex·데이터 이름 공간을 안정 id로(Fable 5, Opus 4) | medium | **Cycle 2** | 설치 프로그램이 같은 mutex 이름으로 실행 중 앱을 감지하고, 현재 설치 시험이 금지돼 검증할 수 없어 **변경하지 않음**. 현황: 개발 빌드(`-dev`)는 `…(dev)` 폴더·자격 증명 접두사로 이미 분리, 같은 mutex를 공유(동시 실행 불가 = 보수적) |
| 14 | 설치 폴더 이름 접미사 엄격 확인(Opus 4) | low | Cycle 2 | 미반영(제거 목록 검증이 이미 있음) |
| 15 | rtmp-services·win-capture 자동 접속(Opus 2) | medium(정책) | 문서화 | §7. rtmp-services는 CMake 옵션 OFF를 Cycle 2에, win-capture는 OBS 소스 수정이라 장기 후보 |
| 16 | OBS 핸들·패킷 누수 패치 | low | 장기 후보(OBS 소스 수정, 승인 필요) | 현 구조 유지(D-33 분석이 소스와 일치함을 Opus가 재확인) |
| 17 | 별도 프로세스 덤프 도우미 | low | 장기 후보 | — |
| 18 | `protocol.json` 파라미터·결과 계약 보강, 액션 계층 | medium | Cycle 2 초기 | UI를 새로 쓸 때 유일한 고정점 |
| 19 | 미리보기 표시 경로(Composition) 변경 | high | **소유자 결정(Cycle 2 초기)** | §6 |

## 3. 변경 내용과 검증 (실제/모의 구분)

**변경 파일(이번 세션 Phase 8)**: `apps/desktop/native/src/url_redact.{hpp,cpp}`(신규), `config_service.cpp`(내보내기), `main.cpp`(`--dev-url`, late bnum, 자체 시험), `crash_report.cpp`, `core/media/host_log.{hpp,cpp}`, `CMakeLists.txt`, `installer/safe_rmdir.nsh`(신규), `installer/installer.nsi`, `ui/src/components/IntegrationTest.tsx`·`ProfileTest.tsx`(lint).

**O-16 정책(설계 제안 → 구현한 부분)**
- 로컬 파일 URL·`http(s)` 아닌 URL은 건드리지 않는다. 정상 위젯 URL(`?theme=dark&size=3`)은 **그대로**다(자체 시험).
- 내보내기 사본에서만(저장소 캐시가 아닌 깊은 복사본) 다음을 `REDACTED`로 치환: `user:pass@`, 이름이 `token·secret·passw·apikey·signature·session·bearer·credential·private·access·auth`를 포함하거나 `key·sig·code·sid·otp·pwd·jwt·ticket·pass`와 같은 매개변수의 값, 값이 24자 이상 영숫자 혼합 토큰인 매개변수·fragment, 경로의 24자 이상 영숫자 혼합 세그먼트. 이름이 `design`·`keyboard` 같은 정상 매개변수는 오탐하지 않는다.
- 내보낸 파일에 `maskedUrls`(치환한 소스 수)를 적고 로그에는 개수만 남긴다. 가져오면 해당 소스는 사용자가 URL을 다시 입력해야 한다.
- **한계(사실)**: 경로 토큰의 판별은 휴리스틱이다(짧은 토큰·단어형 토큰은 놓칠 수 있음). 로컬 컬렉션·독 설정 파일에는 URL이 평문으로 남는다(OBS와 같은 신뢰 수준). CEF·WebView2 프로필(History·캐시)에도 남는다 — 제거 시 "데이터 삭제"로 처리.
- 독 URL은 이미 로그에 origin만 쓰고 `user:pass@`를 거부한다. 독 설정은 내보내기 대상이 아니다.

**검증**

| 항목 | 종류 | 결과 |
|---|---|---|
| 호스트 빌드(`RelWithDebInfo`) | 실제 빌드 | 성공 |
| 네이티브 `--selftest`(새 `url_redact`·`origin_only` 시험 포함) | 모의(단위) | `total: 0 failure(s)` |
| UI `tsc` / `eslint .` / `vitest` | 실제 | 오류 0 / 오류·경고 0 / 47/47 |
| NSIS `RMDir /r` junction 실측 | 격리(임시 폴더, 시스템 변경 없음) | 기존: 링크 바깥 파일 **삭제됨**. `SafeRmDir`: 일반 트리·읽기 전용 파일·중첩 junction·루트가 junction·없는 경로 모두 통과, 링크 대상 4곳 무손상 |
| 설치 프로그램 컴파일(`build-package.py --no-compress`) | 실제 빌드(설치는 하지 않음) | 성공. 배포 파일 전체 분류(THIRD_PARTY_NOTICES) 검사 통과 |
| 스튜디오 모드 1 / 2 (`run-studio-test.py`, 실제 앱·로컬 서버·녹화) | 실제(로컬) | 31/31 · 7/7, 프레임 PASS, `bnum_allocs=0` |
| 설정 `configTest` 1 (실제 앱, 내보내기·가져오기 포함) | 실제(로컬) | 22/22, `bnum_allocs=0` |
| 설정 `configTest` 2 | 실제(로컬) | 최초 3/5(읽기 전용 준비 생략, 시험 환경 누락). **정상 준비 후 재검증(2026-12-20, 1회): 5/5**, 회귀 없음. 종료 시 `bnum_allocs=1` 재관찰(Cycle 3 이관 항목) |

**하지 않은 것**: 설치 프로그램의 실제 설치·업그레이드·롤백·제거 재시험(시스템 변경 금지 지시), 실제 플랫폼 송출, 장시간·고부하 시험, 스크린샷 촬영.

**시험 중 사고 1건(보고)**: 첫 `configTest` 실행에서 `--dialog-file` 인자를 빠뜨려 실제 파일 저장·열기 대화상자가 떴을 수 있다(결과는 22/22 중 21, 대화상자 취소로 1건 실패). 이후 정식 인자로 다시 실행했다. 사용자 설정·다른 프로그램은 건드리지 않았다(작업 폴더는 `I:\test-media\p8-config`).

## 4. 기술 부채 재평가

- **`bnum_allocs=1`**: 이번 세션 종료 시 측정 5회(스튜디오 1·2, `configTest` 1 두 번, 2) 중 4회 0, **1회 1**(첫 `configTest` 실행 — 대화상자 취소로 비정상 시나리오). 그 1회에서 `late bnum_allocs=1`이 **프로세스 끝까지 0으로 돌아오지 않았다** → "종료 직후 측정 경합"(Opus 가설 2)은 **그 실행에서는 아니었다**(사실). 남은 가설은 obs-browser/CEF 종료 경합(추정). 원인 **미확정**, 해결로 처리하지 않음. 정식 재현·UMDH는 Cycle 3(IFEO 레지스트리 변경이라 승인 필요).
- **OBS 정지 지연·핸들·패킷**: D-32~34 유지. Opus가 소스로 재확인(send_thread가 `stop_event`를 reset해 join 조건이 거짓이 됨 → 출력을 새로 만들어도 완화 안 됨). 사용자 정지 1,000회에 핸들 수천 개 수준(추정)이라 수용. 패킷 누수는 "서버가 publish를 받은 직후 끊는" 경로에서만, 재연결 25회 상한으로 수 MB(추정).
- **WebView2 시작**: 정책(허용 목록 2회 재시도, 원인 기록) 타당. 보완은 §2의 10~11.
- **개발 전용 코드 분리**: `*Test.tsx` 11개가 UI 번들에 포함(쿼리 파라미터로만 활성). 호스트의 개발 전용 옵션은 `-dev` 버전·비배포 빌드에서만 동작(`--dev-url` 포함 이번에 정리). 패키지에 시험 파일 `browser-qt-test.html` 포함(Cycle 2에서 분리).

## 5. 이번에 하지 않은 O-16 항목 (소유자 결정 필요)

Opus는 "브라우저 소스·독 URL 전체를 `credential_store`에 두고 설정에는 `urlRef`+origin만" 저장하도록 권고했다. 반영하지 않은 이유: ① 장면 컬렉션은 엔진 상태 전체를 저장·로드하므로 소스 저장/로드 경로를 가로채야 해 변경 범위가 크고, ② 자격 증명 blob 한도(약 2560바이트, **미확인**)와 URL 상한 2048자의 관계를 확인해야 하며, ③ "기존 설정 자동 이전 금지" 원칙상 이전 방식이 결정 사항이다. 현재 보호는 내보내기·로그까지다. 결정 후보: (a) 현 상태 유지(OBS와 같은 로컬 평문), (b) 독만 참조 방식, (c) 전체 참조 방식(Cycle 2 기능). 또 OBS 가져오기 변환기가 `token`·`key` 쿼리를 **삭제**하는 동작(D-75)은 정상 URL을 망가뜨릴 수 있으나 보안 쪽으로 틀리는 방향이라 유지했다.

## 6. 소유자 결정이 필요한 항목

1. **미리보기 표시 경로**: 지금은 자식 HWND라 영상 위에 둥근 모서리·그림자·블러·변환 애니메이션을 올릴 수 없다(Fable, 확인된 구조 제약). 디자인이 이를 요구하면 WebView2 Composition + 공유 텍스처 실험을 Cycle 2 초기에 별도 비교 문서로 진행(승인 후). 사각형 제약을 받아들이면 현 구조 유지.
2. **데이터·자격 증명·mutex 이름 공간**을 표시 이름이 아닌 안정 id로(제품명 변경 시 설정 위치 변경 방지). 설치 시험 재개 후 설치 프로그램과 함께 변경.
3. **macOS**: 착수 시점에만 결정(§9).
4. **O-16 자격 증명 저장소 이전**(§5), **O-13 OBS 패치/업스트림 보고**, **L-1·L-2 라이선스**.

## 7. OBS 내부의 외부 접속 (문서화, 확인된 사실 — Opus가 OBS 33.0.3 소스에서 확인, 우리는 재확인하지 않음)

- `win-capture`는 시작할 때마다 `obsproject.com`에 백그라운드로 접속한다(`ENABLE_COMPAT_UPDATES` 정의가 코드에서 쓰이지 않아 무조건 실행). 종료 시 그 HTTP 스레드를 join하므로 네트워크가 느리면 종료가 늦어질 수 있다.
- `rtmp-services`는 `ENABLE_SERVICE_UPDATES`(기본 ON)로 서비스 목록 갱신 접속을 한다.
- 우리 제품 정책("자동 확인·외부 전송 없음", D-79)과 어긋나므로 정식 출시 전 처리가 필요하다. rtmp-services는 CMake 옵션 OFF(우리 쪽 빌드 설정, Cycle 2), win-capture는 OBS 소스 수정(승인 필요)이다. **방화벽 로그·패킷 캡처로 실제 접속 여부는 이번에 확인하지 않았다(미검증)**.

## 8. 배포 준비 정리 (결정용, 실제 배포·키 생성·구매·서버 개설 없음)

| 항목 | 현황 | 결정에 필요한 것 |
|---|---|---|
| **O-14 업데이트 서버** | 구조는 `update-manifest.json`+`.sig`+설치 파일이면 어떤 정적 호스팅이든 가능. 클라이언트는 같은 출처·HTTPS·서명 검증 | GitHub Releases는 다운로드가 다른 호스트로 리다이렉트되어 현재 URL 규칙과 충돌(Fable: 검증을 약화하지 말고 같은 출처 정적 호스팅 권장). 후보: 자체 도메인 정적 호스팅 / CDN. 비용·가용성은 소유자 결정 |
| **O-15 Authenticode** | 미서명(D-82: 검토만). 미서명이면 SmartScreen 경고 | 후보: OV/EV 인증서 구매, Azure Artifact Signing, SignPath(오픈소스 무료, 소스 공개가 전제일 수 있음). L-1(소스 공개 여부)에 종속 |
| **배포용 키 생성·회전** | 개발 키는 `BS_RELEASE_BUILD=OFF`에만 컴파일, 개인 키는 저장소 밖 `I:\build\broadcast-studio\signing`. 도구 `bs-release-tool` 존재 | 배포 키는 **오프라인·분리 보관**, 최소 2개(현재+예비) 공개 키를 앱에 내장해 회전 가능하게 하는 절차를 정식 출시 전에 **실제로 시험**(미시험). 키 분실 시 앱 재설치 외 방법이 없다는 점을 알아야 함 |
| **THIRD_PARTY_NOTICES** | 배포 파일 전체 분류(미분류면 빌드 실패) — 이번 패키지 빌드 통과(사실) | Qt 오픈소스 라이선스 선택(LGPL 등) 미정, FFmpeg 빌드가 GPL인지 LGPL인지 확인(D-81, docs/35 §8), obs-browser·CEF 고지 점검 |
| **라이선스·소스 공개** | L-1·L-2 미결정 | libobs(GPL-2.0-or-later) 링크로 제품 전체의 공개 의무 여부 — **법률 검토 필요**(Claude는 법률 판단 불가) |
| **정식 출시 전 필수 승인** | — | L-1·L-2, 제품명·상표 검색, 개인정보 처리 방침(크래시 덤프는 전송하지 않음), O-14·O-15, 배포 키 절차, §7 외부 접속 처리, Cycle 3 전 항목 |

## 9. Cycle 1 최종 정리

**구현 기능**(Phase별, 상세는 각 실행 로그): libobs 기반 엔진·멀티 송출(인코더 공유, 대상별 FPS·해상도)·녹화, C++ 호스트 + React UI(WebView2), 설정·프리셋·프로필·자격 증명 보호, 장면·소스·속성·필터·전환·단축키, 미리보기 편집기, 오디오 믹서, 브라우저 소스·독, 스튜디오 모드, OBS 설정 가져오기, 플랫폼 어댑터(서버+키, 계정 불필요), 설치 프로그램·서명 업데이트·진단 덤프.

**해결된 주요 기술 문제**: 종료·수명 규칙(D-18~22), 멀티 송출 상태·정지 규칙(D-25~30), airspace 가림 처리(D-45), 스트림 키 평문 방지, WebView2 시작 진단·제한 재시도(D-70), 설치 롤백·서명 검증 위조 24종 거부, **(이번) 제거·롤백의 junction 추종 삭제**.

**남은 결함·제약**: `bnum_allocs=1` 간헐(미확정), OBS 내부 핸들·패킷 누수(수용), 정지 최대 약 30초(수용), 위 §2의 미반영 항목, 시험 컴포넌트의 제품 번들 포함, WebView2 `ProcessFailed` 미복구.

**실제 사용자 검증이 필요한 것**: 사람 손 조작 전반, 고DPI·다중 모니터, 실제 플랫폼 송출(서버 주소는 어느 플랫폼도 기본값 없음 = 미검증), 실제 장치(카메라·마이크), 설치 UX, 청취 확인.

**정식 출시를 막는 항목**: 라이선스(L-1·L-2), 실제 Windows 설치·제거·레지스트리·바로가기·최종 LZMA 설치본 검증(Cycle 3), Authenticode·배포 키·업데이트 서버(O-14·O-15), §7 외부 접속, 제품명·브랜드.

**Cycle 2에서 재사용할 구조**: `core/`(bs_core), 호스트 `native/`, `protocol.json` 명령·이벤트 계약(유일한 고정점), 디자인 토큰(`tokens.css`, 라이트·다크), i18n(ko/en 타입 검사), `DockHost`·`ConfigService`·`SettingsStore`·`update_*`. **새로 쓸 것**: `layout.css`(945줄)와 컴포넌트 레이아웃.

**Cycle 3으로 이관할 안정성 항목**: 장시간 송출·녹화, 반복 시작·종료의 `bnum_allocs`와 UMDH, 핸들·메모리 증가, 실제 플랫폼 잘못된 키 경로(패킷 누수), 실제 설치 환경의 junction 시험, WebView2 시작 실패 재현, 방화벽 기준 외부 접속 확인.

**macOS 선행 과제(Fable)**: `core/`의 Win32 의존은 `event_queue`(HWND 깨우기)와 `host_log`뿐. 호스트는 20개 파일이 Win32를 사용. ① `EventQueue` 깨우기를 콜백으로 ② 호스트를 플랫폼 중립 로직과 OS 껍데기(창·WebView·미리보기·독·자격 증명·암호·단축키·크래시)로 분리 ③ WKWebView·NSView+Metal·Keychain·공증, macOS용 obs-browser+Qt 검증. 지금 규칙은 "core에 Win32를 더 넣지 않는다" 하나.

**Fable 종합 검토 반영**: A(`--dev-url`)·B(크래시 잠금)·C(제거 안전, 실측 결과로 확대)·D(내보내기 마스킹, 저장소 이전은 보류) 반영, E(번들 분리)·이름 공간·계약 보강은 Cycle 2. 구조 유지 권고(엔진, 멀티 송출, 어댑터, 설치·업데이트 설계)는 그대로 유지.

## 10. Cycle 2 상세 로드맵 초안 (제안만 — 제품명·브랜드·디자인·신규 기능 구현은 시작하지 않음)

| 단계 | 내용 | 선행 |
|---|---|---|
| **2.0 기반 정비** | 시험용/제품용 UI 번들 분리, `protocol.json` 파라미터·결과 계약 보강, UI 액션 계층, 이름 공간(안정 id)·mutex 정리(설치 시험 재개와 함께), WebView2 `BrowserProcessExited`·`ProcessFailed` 복구, 재연결 중단 정책, rtmp-services 업데이트 OFF | 소유자 결정 §6-2 |
| **2.1 제품명·브랜드** | 제품명 후보·상표 검색·도메인, 로고, 한 곳 정의(`product.json`) | L-3 |
| **2.2 미리보기 표시 실험** | HWND 제약 수용 여부 결정, Composition 대안 비교 문서 | 소유자 결정 §6-1 |
| **2.3 디자인 시스템** | 토큰 확장(네이티브 선택 테두리 색 전달 명령 포함), 컴포넌트 라이브러리 | 2.1 |
| **2.4 UI·UX 전면 재설계** | 새 레이아웃, 온보딩, 스튜디오 모드 배치(Preview/Program 분리 필요 시 호스트 수정) | 2.2·2.3 |
| **2.5 고유 기능** | 소유자 선정(후보: 소스별 비공개 URL 저장소, 방송 도우미 템플릿) | 2.4 |
| **2.6 성능·자원 최적화** | CPU·GPU·메모리, 시작 시간(WebView2·엔진 초기화 순서) | 2.4 |
| **2.7 홈페이지·사용자 지원** | 다운로드 페이지(O-14), 문서, 문의 경로 | L-1·O-14 |
| **2.8 Cycle 3 준비** | 재현 가능한 환경 준비 스크립트·CI(현재 `.github` 없음), 시험 목록 | — |

각 단계는 "영향 범위 회귀 + 단시간 통합 검증"만 하고 장시간 시험은 Cycle 3.
