# Phase 7 — 설치·업데이트·진단 (2026-12-20)

> **2026-12-28 갱신(WP5):** 제품 이름·폴더·자격 증명 접두사·mutex는 `Onframe`이다([D-127](11-decision-log.md)). 아래의 `Broadcast Studio` 표기는 작성 당시 이름이다. 현재 설치 검증 결과는 [45 §1.31](45-wp2-results-followup.md).

> 상태 표기: **확인된 사실**(이 PC에서 실행해 본 것) / **설계**(이 문서의 선택) / **미확정·미검증**. 모든 시험은 개발용 서명 키와 로컬(127.0.0.1) 피드, 격리 폴더에서만 했다. 외부 배포·인증서 구매·실제 서버는 없다.

## 0. 요약

| 항목 | 결과 |
|---|---|
| 설치 프로그램 | NSIS 3.11, 사용자 단위, `Broadcast-Studio-<버전>-setup.exe`(개발용 이름 유지). 신규 설치·업그레이드·제거·되돌리기·중단 복구 구현 |
| 업데이트 | 확인 → 내려받기(진행률) → 검증 → 사용자 확인 후 설치. ECDSA P-256 서명된 정보 + SHA-256. 검증 실패·변조·만료·재전송·다른 키·리다이렉트·손상 파일 거부 |
| 보호 | 송출·녹화 중 설치 거부(호스트가 적용 시점에 확인), 설치 폴더 읽기 전용 취급, 사용자 데이터 별도 폴더, 제거는 설치 목록만 삭제 |
| 진단 | 미니 덤프(최신 5개/30일), 이전 실행 비정상 종료 안내, `--diag-report`. 외부 전송 없음 |
| 고지 | `THIRD_PARTY_NOTICES.txt` 자동 생성(배포 파일 전체 분류, 미분류면 빌드 실패) + 라이선스 원문 폴더 |
| 미검증 | 실제 시스템 등록(레지스트리·바로가기)·설정 앱에서의 제거·실제 서버/https·Authenticode·릴리스 키·streaming 중 거부 경로·NSIS 화면 흐름(사람) — §10 |

## 1. 설치 도구 선정 (D-76)

| 후보 | 장점 | 단점 | 판정 |
|---|---|---|---|
| **NSIS 3.11** | 포터블 zip(설치·레지스트리·PATH 변경 없음), 사용자 단위·무음 설치·제거·바로가기·`/D=`·플러그인 없이 시스템 호출 가능, 2.3 MB | 스크립트 언어가 낮은 수준(디버깅이 힘듦), MSI 정책 배포 불가 | **선정** |
| Inno Setup 6 | 문법 쉬움, 기능 풍부 | 도구 자체가 설치 프로그램 실행(HKCU 기록)을 요구 → CLAUDE §8과 충돌 소지 | 대안 |
| WiX 4+ (MSI) | 기업 배포 표준 | .NET SDK 필요(이 PC 없음), 복잡 | 보류 |
| MSIX | 현대적, 업데이트 내장 | 서명 필수, 시험용 인증서 신뢰 등록이 시스템 변경, 일반 Win32 앱의 파일 접근 제약 | 보류 |

제품명·게시자·버전·폴더 이름은 `apps/desktop/product.json` **한 곳**에서 읽는다(CMake → `product.hpp`, 패키지 스크립트 → NSIS `/D` 정의). 브랜드·로고·설치 화면 디자인은 Cycle 2.

설치 도구 다운로드 기록: `https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip`, 2026-12-20, 2,361,546 바이트, SHA-256 `c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1`(공식 게시 해시와 대조하지 못함 — **미검증**), 위치 `I:\devtools\_downloads\nsis\`·`I:\devtools\nsis-3.11\`.

## 2. 설치 구조와 사용자 데이터 (D-78)

```
<설치 폴더>\Broadcast Studio\          (기본 %LOCALAPPDATA%\Programs\Broadcast Studio; 항상 이 이름의 하위 폴더)
  runtime\bin\64bit\broadcast-studio-desktop.exe + OBS 런타임 DLL + 앱 로컬 VC++ 런타임
  runtime\core\…  runtime\data\…         ui\  assets\  licenses\  THIRD_PARTY_NOTICES.txt
  install-manifest.txt                  (첫 줄 "# version=…", 이어서 F|파일 … D|폴더(깊은 것부터))
  uninstall.exe   previous\             (직전 버전 1개)   install-state.txt(업그레이드 중에만)
```

| 데이터 | 설치형 위치 | 개발 더블클릭 폴더(기존 유지) |
|---|---|---|
| 설정·프로필·프리셋·장면(`ConfigService`) | `%APPDATA%\Broadcast Studio (dev)\settings` | 동일(변경 없음) |
| 스트림 키 | Windows 자격 증명 관리자(`Broadcast Studio (dev)/…`) | 동일 |
| 로그, WebView2 데이터, 독 데이터, 플러그인 설정·캐시(`module-config`), 덤프, 업데이트 내려받기 | `%LOCALAPPDATA%\Broadcast Studio (dev)\…` | `<폴더>\logs`, `webview-data`, `browser-docks`, `runtime\config\desktop` |
| 녹화 | `%USERPROFILE%\Videos\Broadcast Studio` | `<폴더>\recordings` |

설치형 판정 = `install-manifest.txt`가 프로그램 폴더 루트에 있음. 업그레이드해도 데이터 폴더는 건드리지 않으므로 설정·장면·프로필·프리셋·자격 증명이 보존된다. `--data-dir <폴더>`는 위 모든 것을 한 폴더 아래로 옮긴다(자동 시험 전용, 실제 데이터 보호).

**알려진 위험(확인된 사실)**: 설치형 개발 버전과 더블클릭 개발 폴더는 **같은 설정 폴더(`%APPDATA%\Broadcast Studio (dev)`)와 같은 자격 증명 이름을 공유**한다(Opus 자문 지적). 개발 중에는 같은 사람이 쓰므로 그대로 두었고, 모든 자동 시험은 `--data-dir`로 격리한다. 제품명이 정해지는 Cycle 2에 설치본/개발본 이름 공간 분리를 다시 결정한다.

설치 중 발견한 결함(수정함): libobs가 `module_config_dir`(기본 `../../config/desktop`)에 obs-browser(CEF) 프로필·캐시를 **프로그램 폴더 안에** 썼다. 설치형에서는 `%LOCALAPPDATA%\…\module-config`로 옮겼다.

## 3. 설치 프로그램 동작

| 상황 | 동작 |
|---|---|
| 신규 설치 | 폴더 검증 → 복사 → `uninstall.exe`·등록(레지스트리 HKCU Uninstall, 시작 메뉴, 바탕화면) |
| 기존 버전 감지 | 설치 목록 첫 줄 또는 HKCU `InstallLocation`. 같은 버전 = 재설치, 새 버전 = 업그레이드, **낮은 버전 = 거부**(무음은 항상 거부, 대화형은 확인 대화상자(기본 아니오), `/ALLOWDOWNGRADE`로만 허용) |
| 업그레이드 | `previous\`를 비우고 → 저널 기록 → runtime·ui·assets·licenses·고지·목록을 `previous\`로 **이동**(12회 재시도, 0.5초 간격) → 새 파일 복사 → 검증(exe 존재) → 저널 삭제. 이동 실패·복사 실패 시 역순 복구 후 종료 코드 5. 전원 차단 등으로 저널이 남으면 다음 설치 실행이 먼저 복구 |
| 되돌리기 | `uninstall.exe /ROLLBACK`: 현재와 `previous\`를 맞바꿈(한 번 더 하면 원래대로) |
| 제거 | 설치 목록의 `F|`/`D|` 항목만 삭제. 항목은 상대 경로·`..`·`:`·선행 `\` 검사 후 사용, 폴더는 비재귀 `RMDir`. 사용자 파일이 남은 설치 폴더는 남김. 대화형은 "설정·로그 데이터도 삭제?"(기본 아니오), 무음은 데이터 절대 삭제 안 함. 스트림 키는 자격 증명 관리자에 남음을 안내 |
| 폴더 규칙 | 항상 `…\Broadcast Studio`로 끝남, `..` 거부, 비어 있지 않고 우리 설치도 아닌 폴더 거부(종료 코드 4), 디스크 여유 부족 거부(6) |
| 실행 중 | 앱의 단일 인스턴스 mutex가 있으면 거부(2). 업데이트 경로는 `/WAITPID=<pid>`로 앱 종료를 최대 60초 기다림 |
| WebView2 | 레지스트리로 런타임 확인, 없으면 안내(Microsoft 링크)만 표시. 번들·자동 설치 안 함 |
| OBS와 분리 | 다른 이름·다른 폴더·다른 mutex·다른 설정 폴더. OBS 설치본·설정을 읽거나 쓰지 않음 |
| 시험 전용 `/NOINTEGRATION` | 레지스트리·바로가기를 만들지 않음(제거도 자기 폴더와 일치하는 항목만 지움) |

종료 코드: 0 성공, 2 실행 중, 3 다운그레이드 거부, 4 폴더 거부, 5 업그레이드 실패(복구됨), 6 디스크 부족.

## 4. 업데이트 시스템 (D-77, D-79)

**흐름**: 도움말 → 업데이트 확인… → 주소 입력(저장은 UI 로컬 저장소, 기본 비어 있음) → [확인] → `update-manifest.json`과 `.sig` 가져오기 → 검증 → (새 버전이면) 변경 내역·크기 표시 → [내려받기] → 진행률 → 크기·SHA-256 검증 → [닫고 설치] → 호스트가 다시 검증 후 설치 프로그램 실행·앱 종료 → 설치 프로그램이 교체하고 앱을 다시 실행.

**검증 순서(`update_verify.cpp`)**: 크기 한도 → 중복 JSON 키·형식 → 서명 알고리즘·`keyId`(폐기 목록, 신뢰 키 목록) → **서명(서명된 바이트 그대로)** → `schema`, `productId`·`channel`·`platform`, `keysetVersion` → 날짜(발행 ≤ 지금+1일, 지금 < 만료, 유효 기간 ≤ 30일) → 버전(형식, 현재보다 높음, 저장된 하한 이상) → `minUpdatableFrom` → 파일 이름(영숫자·`.`·`-`·`_`, `.exe`, 경로 없음) → 해시 형식·크기 한도(2 GiB). 내려받기: 같은 출처(scheme+host+port) URL만, **리다이렉트 따르지 않음**, TLS 1.2+·인증서 검증(WinHTTP 기본), 받은 바이트가 선언 크기 초과 시 중단, `.part`로 받아 해시 통과 후 이름 변경. 통과 시 로컬에 (버전, 발행 시각) 하한 저장.

**서명 키 정책**: 개발 키(`dev-1`)는 개발 빌드에만 컴파일, 배포 빌드(`-DBS_RELEASE_BUILD=ON`)는 `usage=release` 키만 포함하며 **현재 없음 → 모든 업데이트 거부**. 개인 키는 `I:\build\broadcast-studio\signing\`(저장소 밖, 공개 저장소 대상 아님). 키 교체·폐기: `trusted-keys.json`의 `revoked`·`keysetVersion`(새 앱이 낮은 `keysetVersion` 매니페스트를 거부). 배포 키는 주 키 + 오프라인 예비 키 2개를 처음부터 내장하도록 권고(Opus) — **배포 키 생성은 외부 배포 전**.

**호스트 검사(`update.apply`)**: 설치형이 아니면 `not-installed`, 엔진 시작 중 `busy-starting`, 송출 중 `busy-streaming`, 녹화 중 `busy-recording`을 반환(UI 버튼 비활성화는 보조). 파일은 `FILE_SHARE_READ`만으로 열어 다시 해시하고 `CreateProcess`까지 핸들 유지, 명령줄은 `"<경로>" /UPDATE /WAITPID=<pid> /D=<설치 폴더>`(매니페스트 값 불포함, `/D=` 마지막).

**오류 코드(UI 문구 있음)**: `bad-signature`, `untrusted-key`, `key-revoked`, `expired`, `replay`, `hash-mismatch`, `fetch-network`, `fetch-redirect`, `download-network`, `cancelled`; 그 밖(`wrong-product`·`wrong-channel`·`wrong-platform`·`keyset-old`·`validity`·`from-future`·`too-old`·`file-name`·`hash-format`·`file-size`·`schema`·`malformed`·`size`·`signature-format`·`download-url`·`disk`·`launch`)은 일반 문구에 코드 표시.

**GitHub Releases 등과의 연동**: 피드 = 정적 파일 3개(매니페스트, 서명, 설치 파일, 같은 출처). GitHub Releases의 자산 URL은 다른 호스트로 리다이렉트되므로 지금 구조(리다이렉트 금지·같은 출처)와 **그대로는 맞지 않는다** → 매니페스트·서명·설치 파일을 같은 출처(예: GitHub Pages 또는 Releases의 고정 주소)에 두거나, 리다이렉트 허용 목록 정책을 별도 결정으로 추가해야 한다(O-14). 특정 서비스에 종속되는 코드는 없다.

## 5. 개발용 서명과 배포용 서명의 분리

| | 개발 | 배포 |
|---|---|---|
| 업데이트 정보 키 | `dev-1`(로컬 생성, 공개 키만 저장소) | 없음(외부 배포 전 오프라인 생성) |
| 컴파일 | `BS_RELEASE_BUILD=OFF` | `ON`: 개발 키 바이트가 exe에 없음 |
| Authenticode | 없음 | 미정(O-15) |
| 일반 실행 환경의 자동 적용 | 개발 폴더는 적용 거부 | 신뢰 키가 없으면 검증 단계에서 거부 |

## 6. (참고) 명령·이벤트 추가

`update.getState`·`update.check`·`update.download`·`update.cancel`·`update.apply`, `diag.crashInfo`·`diag.openCrashFolder`·`diag.ackCrash`, 이벤트 `update.state`. `app.getInfo`에 `installed`·`channel`·`crash` 추가. C++ 목록·TS 목록·`protocol.json` 일치는 `--selftest`·`npm test`가 검사한다.

## 7. 오류 진단·크래시 (D-80)

- 로그: `desktop.log`(+ 이전 실행 `desktop.log.prev`, Phase 6.0). 설치형은 `%LOCALAPPDATA%\Broadcast Studio (dev)\logs`. 시작 줄에 버전·설치형 여부·데이터 경로·이전 실행 상태가 남는다. 스트림 키·토큰은 기존 규칙대로 기록하지 않는다(업데이트 로그는 출처 scheme://host만).
- 덤프: 미처리 예외 시 `crashdumps\crash-<버전>-<시각>-<pid>.dmp` + `.txt`. 최신 5개·30일 초과 삭제. **덤프 파일은 메모리 조각(경로·이름, 드물게 스트림 키 조각)을 포함할 수 있다**: 다음 실행 때 대화상자로 알리고 폴더 열기만 제공한다. 외부 전송·복사 기능 없음. 기록이 끝나면 `EXCEPTION_CONTINUE_SEARCH`로 Windows에 넘긴다(Windows 오류 보고 설정은 사용자 환경 그대로).
- 시작 실패: WebView2 단계·HRESULT 진단(Phase 6.0) 유지. `--diag-report`가 버전·OS·WebView2 런타임·경로를 출력(설정 내용 없음).
- 기호 파일: `symbols-<버전>\*.pdb`는 설치 프로그램에 넣지 않고 빌드 출력에 보관(덤프 분석용).

## 8. 라이선스·고지·코드 서명 검토 (D-81, D-82)

**패키지 구성 요소(확인된 사실, `licenses/third-party.json`)**: OBS Studio 33.0.3(GPL-2.0-or-later, `COPYING` 원문 포함), Qt 6.11.1(오픈소스 라이선스 선택 미정), FFmpeg n8.1.2(obs-deps가 `COPYING.GPLv2`만 제공 — **GPL 빌드로 추정, 빌드 설정 미확인**), x264(GPL-2.0+), libcurl, zlib, SRT(MPL-2.0), librist, libdatachannel, LuaJIT, CEF/Chromium 150(BSD-3 + 다수, `CREDITS.html` 포함), DirectX Shader Compiler·ANGLE(CEF 배포 일부), WebView2 SDK 로더(정적 링크, 원문 포함), Microsoft VC++ 재배포 DLL(앱 로컬), npm 운영 의존성(react, react-dom). 프로그램 자체의 라이선스는 **미결정(L-1)**.

**미결정·법률 검토 필요(임의 확정 안 함)**
1. 이 프로그램은 GPL 구성 요소(OBS, x264, FFmpeg GPL 빌드)를 포함·연결하므로 배포하면 **대응 소스 제공 의무**가 따른다. 소스 공개 방식(전체 GPL 공개 vs 불가)과 회사 제공 조건의 충돌(L-1·L-2)은 소유자 결정 전까지 외부 배포 불가.
2. Qt를 LGPL-3.0으로 쓸지 GPL로 쓸지, LGPL이면 재링크 가능 고지 방식.
3. FFmpeg 실제 configure 옵션(GPL/LGPL, 비자유 코덱), 특허 라이선스가 걸린 코덱(H.264/AAC)의 배포 의무.
4. 정적으로 들어간 OBS 내부 라이브러리(librtmp, jansson 등)와 CEF의 하위 구성 요소는 개별 검증하지 않았다.
5. 설치 프로그램(NSIS) 자체와 생성물의 고지 의무(NSIS는 zlib/libpng 계열 라이선스로 알려져 있으나 이 문서에서 원문 미확인).

**Windows 코드 서명(검토만, 구매 안 함)**

| 방식 | 비용·조건 | 비고 |
|---|---|---|
| OV 인증서(CA 구매) | 연 수십~수백 달러, 신원 검증, 하드웨어 토큰 의무(2023~) | 개인 개발자는 신원 확인이 번거롭고 SmartScreen 평판은 사용량으로 쌓임 |
| EV 인증서 | 더 비쌈, 즉시 SmartScreen 신뢰 | 법인 중심 |
| Azure Artifact Signing(구 Trusted Signing) | 월 정액 구독, 지역·신원 조건 | 인증서 보관 불필요, CI 서명 가능(조건은 조사 시점 확인 필요) |
| SignPath Foundation(오픈소스 무료) | 공개 저장소·OSS 라이선스 조건 | **소스를 GPL로 공개하기로 정하면 후보**(L-1 의존) |
| 미서명 | 무료 | SmartScreen 경고, 일부 백신 오탐 |

적용 대상: 설치 프로그램, `broadcast-studio-desktop.exe`, 자체 DLL(타사 DLL은 그대로). 적용 시점: **외부 배포 직전**(Cycle 3 알파 전). 업데이트 정보 서명(D-77)은 Authenticode와 독립이므로 인증서가 없어도 업데이트 무결성 구조는 동작한다. 구매·신청은 소유자 결정·승인 사항(O-15). 위 가격·조건은 2026-12-20 시점의 **일반 지식이며 최신 확인을 하지 않았다(미검증)**.

## 9. 시험 방법

- 모의(단위): `broadcast-studio-desktop.exe --selftest …` — `update_crypto`(SHA-256 표준 벡터, 서명·검증·변조·다른 키·손상 서명·형식 오류), `update_verify`(버전 비교, 날짜, URL 규칙, 중복 키, **위조 입력 24종**), `UpdateService`(주소 거부, 미검증 상태 적용 거부, 하한 영속), `crash_report`(보관 정책, 이전 실행 계산).
- 격리 통합(실제 설치 프로그램·실제 앱·로컬 서버): `tests/harness/desktop/run-install-test.py` (Git Bash/Python). 설치는 `/NOINTEGRATION`, 앱은 `--data-dir`, 피드는 127.0.0.1 `serve-feed.py`. 앱 쪽 구동은 개발 빌드 전용 `--update-e2e check|apply|gate`(사용자가 누르는 것과 같은 코드 경로, 로그 `UPDATE-E2E …`).
- 빌드: `scripts/release/build-test-exes.sh`(0.1.0-dev와 가짜 0.1.1-dev exe), `scripts/release/build-package.py --out … --exe … --version … [--no-compress]`(시험은 `--no-compress`, 배포용은 LZMA), `scripts/release/make-update.py`(서명된 피드 생성).

## 10. 검증 결과 (2026-12-20)

**구분**: *실제* = 실제 설치 프로그램·실제 앱 프로세스·실제 파일 시스템·실제 WinHTTP/로컬 서버 / *모의* = 단위 시험·합성 입력·가짜 버전(0.1.1-dev는 같은 소스를 버전만 바꿔 빌드).

| 시험 | 종류 | 결과 |
|---|---|---|
| `--selftest` 전체(암호 vector·서명, 위조 입력 24종, URL 규칙(경로 없는 주소 거부 포함), 서비스 상태, 덤프 보관) | 모의(단위) | 0 failure |
| `npm test` 47개(프로토콜 목록 일치 포함), `tsc`, `eslint`(변경 파일) | 모의 | 통과 |
| `run-install-test.py` 전체 | **실제**(격리: `/NOINTEGRATION`, `--data-dir`, 127.0.0.1, 개발 키) | **78 passed, 0 failed** |

격리 시험이 확인한 것: 신규 설치(파일·목록·고지·앱 로컬 CRT·기호 파일 없음·레지스트리/바로가기 무변경) / 설치본 실행·정상 종료, **실행해도 프로그램 폴더 해시 불변** / `--selftest` / 거부 사례 6종(변조 매니페스트, 다른 키 서명, 모르는 keyId, 만료, 리다이렉트, 손상된 설치 파일) 각각 코드·설치 프로그램 미실행·설치본 불변·미검증 파일 미보관 / 재전송(이미 본 것보다 오래된 정보) 거부 / 같은 버전 → 최신 / **녹화 중 설치 거부**(`busy-recording`) 후 중지하고 설치 → 0.1.0-dev → 0.1.1-dev 교체, 이전 버전 보관, 사용자 설정 파일 바이트 동일, 새 버전이 기존 데이터로 시작 / 되돌리기와 다시 앞으로 / 무음 다운그레이드 거부(3) / 잠긴 파일로 인한 업그레이드 실패 → 복구(5) / 중단된 업그레이드(저널 + 부분 파일, 두 폴더만 이동된 상태) 복구 후 설치 / 외부의 비어 있지 않은 폴더·`..` 경로 거부(4) / 크래시 덤프 1개(56 KB, 전체 메모리 아님)·설명 파일·로그·다음 실행 안내·정상 실행 후 표식 해제 / `--diag-report` / 제거: 목록에 심은 `..\victim.txt`·절대 경로는 삭제되지 않고, 사용자 파일 보존, 무음 제거가 설정·데이터 폴더 보존, 설치본이 아닌 폴더에 대한 제거 거부 / OBS 설정 폴더 해시 불변, 개발 더블클릭 런타임 불변.
스크린샷: `I:\test-media\p7-shot\update-dialog.png`(실제 앱 창, PrintWindow, 업데이트 대화상자). 개발 더블클릭 폴더는 `scripts/stage-desktop.ps1`로 갱신했다(이 폴더 자체는 업데이트 대상 아님).

**시험 중 발견·수정한 결함**: ① obs-browser(CEF) 프로필이 프로그램 폴더에 기록됨 → 설치형은 `module-config`로 이동. ② 중단된 업그레이드 폴더를 "우리 폴더 아님"으로 오판해 복구 전에 거부 → 저널도 "우리 폴더" 표식으로 인정.

## 11. 미검증·남은 사항

**미검증(실제 시스템 변경이 필요해 승인 대기 — 승인 요청 사항)**: ① 실제 등록 모드 설치(HKCU Uninstall 키, 시작 메뉴·바탕화면 바로가기), 설정 → 앱에서의 제거, 바로가기로 실행. ② `/UPDATE`의 비무음(진행 화면)·설치 후 자동 재실행 경로(시험은 `/S /NORELAUNCH`로만). ③ 깨끗한 PC·WebView2 없는 PC·다른 사용자 계정·한글/공백 사용자 이름 경로(시험 경로는 공백만 있음). ④ 송출 중 거부 경로(`busy-streaming`: 같은 함수의 다른 분기, 로컬 송출 시험은 하지 않음). ⑤ 실제 https 서버(TLS 인증서 검증 경로)·프록시. ⑥ 배포 빌드(`BS_RELEASE_BUILD=ON`) 실제 빌드·"개발 키 바이트 없음" 확인(CMake 규칙·`kReleaseBuild`만 확인). ⑦ NSIS 3.11 `File` 복사 오류 시 무음 모드 동작(코드는 오류 플래그로 중단하도록 수정했으나 강제 시험 안 함). ⑧ 설치 프로그램의 LZMA 최종 빌드는 시험용(zlib) 빌드와 압축만 다름 — 최종 빌드로 설치 시험은 반복하지 않음.

**Opus 자문에서 반영하지 못했거나 일부만 반영한 것**: ① 크래시 처리기는 할당 없는 Win32 호출로 줄였으나 마지막의 로그 한 줄은 `host_log`(힙 사용 가능성)이며, 대기 스레드 방식은 구현하지 않음. ② `RMDir /r`(데이터 삭제 확인 후)이 junction/symlink를 따라가는지 NSIS 3.11 소스로 **확인하지 못함**(대화형 제거에서만, 기본 아니오). ③ 단일 실행 mutex 이름이 개발/배포 공통(`BroadcastStudioDesktopDev`) — 배포 빌드 전에 분리 필요. ④ 버전별 폴더 + 런처 방식(더 견고)은 채택하지 않음(이름 변경 + 저널로 충분하다고 판단, 백신 잠금은 재시도·복구로만 대응).

**Phase 8·이후로 넘기는 항목**: 토큰 보호 정책(O-16), 배포 키 생성·키 회전 절차 시험, Authenticode(O-15), 법률 검토(§8의 5개 항목), 업데이트 서버 선정(O-14, GitHub Releases는 리다이렉트 때문에 지금 구조와 불일치), 설치본/개발본 데이터 이름 공간 분리, 배포용 mutex 이름, 설정 스키마 상위 버전 되돌리기 보호(롤백 후 구버전이 새 스키마를 읽을 때 — 현재는 5.1의 "새 버전 파일은 읽기 전용" 규칙에 의존, 시험 안 함), Fable 종합 검토, 설치 화면 문구 다듬기(Cycle 2).

**Phase 8 갱신(2026-12-20)**: 위 junction 미확인 항목은 **실측으로 확인됨 — NSIS 3.11 `RMDir /r`는 junction을 따라가 대상 파일을 삭제한다**. 재귀 삭제를 `SafeRmDir`로 교체했다(D-83, [36](36-phase8-cycle1-closure.md)). 설치 프로그램은 컴파일만 확인했고 실제 설치·업그레이드·롤백·제거 재시험은 Cycle 3이다.

## 12. 모델 사용과 Opus 자문

| 단계 | 모델 | 내용 | 반영 |
|---|---|---|---|
| 구현 전(설계) | **Opus**(Agent, `model=opus`, 실제 호출·응답 수신) | 설치·업데이트 보안/아키텍처 설계 검토 | 제거 목록 경로 검증·비재귀 삭제, 폴더 규칙(하위 폴더·거부 목록), 명령줄 고정·`/D=` 마지막, 무음 다운그레이드 거부, 재전송 차단(하한 저장·짧은 유효기간 30일 상한), 중복 키 거부, 컴파일 시점 키 구분, 폐기 목록·`keysetVersion`, 저널·재시도·`WAITPID`·역순 복구, 디스크 여유 검사, 덤프 개인정보 고지 |
| 구현 후(코드) | **Opus**(실제 호출·응답 수신) | 업데이트 검증·실패 복구·설정 보호 코드 검토 | 롤백 실패 시 이전 버전 보존, 이동 도중 중단 복구, `/ROLLBACK` 단계별 오류 확인, 복사 오류 중단, 제거 프로그램 폴더 검증, 경로 없는 URL 거부·출처 재확인, 버전·빌드 종류 일관성 CMake 검사, 테스트 훅은 `kReleaseBuild`에서 비활성, 패키지·exe 버전 일치 검사, 크래시 처리기 할당 제거(일부) |
| 그 외 전부 | Sonnet 5.5 | 구현·시험·문서 | — |

Opus 호출은 실패하지 않았으며 모델 지정도 정상이었다. Fable 종합 검토는 Phase 8.
