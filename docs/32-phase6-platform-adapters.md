# 32. Phase 6 — 플랫폼 어댑터 · WebView2 시작 안정화 (2026-12-09)

표기: **[확인]** 실행·공식 문서로 확인한 사실, **[제안]** 설계, **[미확정]** 원인·검증 안 된 것. 결정은 D-69~71([11](11-decision-log.md)).

## 1. Phase 6.0 — WebView2 간헐 시작 실패 조사

증상: `Launch.cmd` 실행 시 간헐적으로 "Microsoft Edge WebView2 Runtime could not be started. The UI cannot be shown."

**[확인] 코드 사실**
- 오류 상자는 `WebViewHost`의 환경 생성(`CreateCoreWebView2EnvironmentWithOptions`)·컨트롤러 생성 콜백 실패 때 뜬다. 기존에는 상자에 HRESULT가 없었고 런타임 미설치와 초기화 실패 구분이 없었다. 로그에는 HRESULT가 있었지만 **다음 실행이 `desktop.log`를 덮어써서** 실패한 실행의 로그가 사라졌다(사용자 재현 로그 없음).
- 환경 생성 함수가 동기적으로 실패하면 `create()`가 false → 창 없이 종료(안내 없음).
- 시작 순서: `web_.create()`(비동기) 직후 `init_engine`(libobs + obs-browser/CEF 로드)이 UI 스레드에서 먼저 처리된다. 로그: `engine init begins (UI WebView ready: no, still being created)` — **WebView2 컨트롤러 생성이 진행 중인 동안 같은 프로세스에서 CEF가 초기화된다**(컨트롤러 완료는 약 0.6 s 뒤, 엔진 초기화 이후).
- UI·독 WebView2는 서로 다른 사용자 데이터 폴더(`webview-data`, `browser-docks`). 단 **자동 시험과 `Launch.cmd`가 같은 `webview-data`를 공유**한다(뮤텍스 `Local\BroadcastStudioDesktopDev`로 동시 실행은 막힘).
- 종료 중(또는 시작 직후 닫기) 컨트롤러 생성이 `0x80004004`(E_ABORT)로 끝나고, 기존 코드는 이때도 "could not be started" 오류 상자를 띄웠다 — **실제 결함(확인·수정)**이지만 사용자가 보고한 "시작 시" 증상의 원인으로는 확인되지 않았다.

**[확인] 재현 시험**(`tests/harness/desktop/webview-launch-stress.py`, 실제 exe·정적 UI·`--qt`, 직접 실행 — Launch.cmd의 PowerShell 경유는 실행하지 않음): 정상 시작·종료 직후 재실행 10/10(시작 약 1.0~1.3 s), 시작 250 ms/600 ms에 닫고 즉시 재실행 시 다음 실행 정상, Browser Dock 설정 상태 재실행(dockTest 1→2) 99/99·8/8, 중복 실행 시 두 번째는 종료 코드 2 + 실행 중인 창을 앞으로(최소화된 창 복원 확인). 부하 상태 시험은 PC 발열 우려로 하지 않았다.

**[미확정] 사용자가 겪은 간헐 실패의 원인은 확인하지 못했다.** 조용한 상태에서는 재현되지 않았다. 가설(근거 부족): ① CEF 초기화와 WebView2 컨트롤러 생성의 경합(시작 순서, 위 확인 사실), ② 이전 실행의 브라우저 프로세스가 프로필 폴더를 놓는 중, ③ 시작 시 부하·백신 검사, ④ 런타임 자동 업데이트 중. 따라서 **해결로 보고하지 않는다.** 다음 발생 시 로그만으로 단계·HRESULT를 구분할 수 있게 했다.

**[구현] 개선(D-70)**: 단계별 기록(`webview: FAILED stage=… hr=0x… (시스템 메시지) attempt=n/3 … profile folder …`, 단계별 경과 ms), 런타임 미설치(`GetAvailableCoreWebView2BrowserVersionString`)와 초기화 실패를 다른 상자 문구로 구분(HRESULT·단계·시도 횟수·로그 위치 표시), 일시적 HRESULT 허용 목록만 최대 2회 재시도(매번 원인 로그), 종료 중 중단은 오류 아님, 로그 `.prev` 보존(`desktop.log.prev`), 중복 실행은 실행 중인 창을 앞으로, 동기 실패도 안내 후 종료. 사용자 설정·쿠키·자격 증명·WebView2/Edge 프로세스는 건드리지 않는다. 독의 보안 경계(별도 환경·브리지 없음)는 변경 없음.
**[모의 시험]** `--simulate-webview-failure N`(시험 전용): N=1·2 → 재시도 후 성공(2·3번째 시도, 로그 확인), N=4 → 3회 시도 후 실패 안내, N=-1 → 런타임 미설치 안내(재시도 없음). 실제 HRESULT 재현이 아니라 경로 시험이다.
**[제안·보류] 시작 순서**: 엔진 초기화를 WebView 준비 후로 옮기는 안은 가설 검증 전이라 적용하지 않았다. 다음 실패 로그에서 `environment`/`controller` 단계와 `engine init begins` 줄을 보고 결정한다. 해결이 어렵게 이어지면 Opus 자문 대상(CLAUDE.md §12 절차: 승인 후).

## 2. 플랫폼 조사 (2026-12-09)

| 플랫폼 | 확인한 것 | 출처 | 상태 |
|---|---|---|---|
| YouTube | H.264 최소/권장 비트레이트 표(해상도·fps별), 키프레임 권장 2 s·4 s 이하, 코덱 H.264/H.265/AV1, 오디오 AAC·MP3 128 kbps, RTMPS 권장. **서버 주소는 문서에 없음**(스트림 URL은 스튜디오가 방송마다 제공) | https://support.google.com/youtube/answer/2853702 , API 문서 https://developers.google.com/youtube/v3/live/docs/liveStreams (조사 2026-12-09) | 요구사항 확인 / 서버 미확인 |
| CHZZK | 공식 도움말 접근 불가(도메인 차단). 비공식 자료의 서버 주소·8000 kbps는 **사용 안 함** | — | 미검증 |
| SOOP | 공식 문서에서 서버·권장값 확인 못 함(비공식 자료만, 값이 서로 다름) | — | 미검증 |
| FLEXTV | 공개 공식 송출 요구사항 확인 못 함. 회사 내부 정보 사용 금지 | — | 미검증 |

따라서 **어느 플랫폼에도 서버 주소 기본값을 넣지 않았다**(사용자가 플랫폼 화면에서 복사). 미검증 플랫폼은 사용자 지정 송출과 동일하게 동작하고 UI에 "미검증"이 표시된다.

## 3. 구현 (Phase 6)

- `native/src/platform_adapters.{hpp,cpp}`: 카탈로그(id·이름·확인 여부·출처·조사일·안내문), `server_problem()`(주소 규칙), `check()`(발견 사항: error/warn/info). 새 플랫폼 = 카탈로그 항목 + (확인된 경우) 규칙 추가.
- 명령 `platform.list`, `preset.check {id, data?}`(읽기 전용, 초안 검사). 프리셋 저장은 `service.adapter` 허용 목록 + 주소 규칙(`sanitize`), 빈 주소는 초안 허용·시작 차단(`no_server`), 키 없음은 기존 `no_key`.
- 검사 항목: 주소 오류, 키 없음, RTMPS(인증서 항상 검증 안내)/평문 RTMP 주의, 미검증 플랫폼 안내, YouTube 비트레이트 최소·권장(해상도·fps), 키프레임 4 s 초과, 자동 재연결 꺼짐, 인코더 공유 여부(같은 설정의 다른 활성 대상 수).
- UI: 송출 대상 편집에 플랫폼 선택·확인 상태·출처·검사 결과, 송출 카드에 플랫폼 이름. 문구·스타일은 기존 디자인 토큰·i18n(ko/en). 기존 엔진(대상별 시작·정지, 장애 격리, 재연결, 인코더 공유)은 수정하지 않았다.
- 시험 전용 `?platformTest=1|2|3`, `run-rtmps-test.sh`, `poll-mtx.sh`(서버 API 표본).

## 4. 검증 결과

**[모의/로컬 서버 시험 — 실제 외부 플랫폼 아님]**

| 시험 | 결과 |
|---|---|
| platformTest 1 (카탈로그, 주소·어댑터 검증 8종 거부, 검사 14종, 시작 차단, UI 표시, A+YouTube 어댑터 송출, 죽은 대상 격리, 개별 정지) | 39/39 |
| platformTest 2 (재실행 복원, 키 보존, 정리) | 6/6 |
| 서버 재수신(MediaMTX API, `poll-mtx.sh`): Local A·어댑터 대상 모두 H264 + AAC, 수신 바이트 지속 증가(약 0.9 MB/s) | 확인 |
| RTMPS 자체 서명 인증서 서버(127.0.0.1:1938) | 연결 거부(Failed, "잘못된 SSL 인증서"), 서버에 게시자 0, 오류 문구에 키 없음 — 2/2 |
| 키 노출: config 스냅샷·오류 문구·내보내기 파일에 키 값 없음 | 확인 |
| 회귀: configTest 22/22(내보내기 대화상자 포함)·5/5, dockTest 99/99·8/8, `--selftest` 0 실패, vitest 45/45(계약 포함), `tsc` 통과 | 통과 |

**[미검증]** 실제 신뢰 인증서 RTMPS 성공 경로, YouTube·CHZZK·SOOP·FLEXTV 실제 송출, 플랫폼 서버 요구사항(CHZZK·SOOP·FLEXTV), Launch.cmd(PowerShell 경유) 실행 자체. 직접 검증 방법은 [31](31-manual-verification-checklist.md) 신규 항목. 장시간 시험은 실행하지 않았다.
