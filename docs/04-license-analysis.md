# 04. 라이선스 및 배포 정책 분석

- 작성일: 2026-12-04
- **이 문서는 법률 자문이 아니다.** 공개 자료와 일반적 해석을 기술적 판단에 쓰기 위해 정리한 것이며, 배포 전 반드시 별도 법률 검토를 받아야 한다.
- 프로젝트 자체 라이선스는 **미정**이다. 이 문서는 선택지를 정리할 뿐 결정하지 않는다.
- 표기: ✅ 원문/공식 자료로 확인 / 💡 일반적 해석 / ❓ 확인 필요

## 1. 핵심 결론 먼저

1. ✅ libobs, OBS 플러그인, obs-browser, obs-multi-rtmp, Branch Output은 모두 **GPL-2.0(-or-later)**이다.
2. 💡 libobs를 링크(정적·동적 무관)하여 배포하는 프로그램은 일반적으로 GPL의 "결합 저작물"로 해석된다. 즉 **제품 전체 소스를 GPL 호환 조건으로 공개해야 할 가능성이 높다.**
3. 💡 **"프로세스를 분리하고 IPC로 통신하면 GPL을 피할 수 있다"는 단정은 하지 않는다.** FSF는 프로세스 간 통신이 긴밀하고 복잡한 내부 데이터 구조를 공유하면 하나의 프로그램으로 볼 수 있다는 입장이다. libobs 전용으로 설계된 엔진 프로세스와 UI는 이 경계에 걸릴 위험이 높다.
4. ✅ OBS가 배포하는 FFmpeg는 `--enable-gpl --enable-version3`로 빌드된다(obs-deps 2026-10-23). 💡 이 FFmpeg를 함께 배포하면 결합물은 **GPLv3 조건**을 따라야 한다(OBS 코드는 "v2 or later"라 v3와 결합 가능).
5. 💡 따라서 libobs 기반(A/B/D안)을 택하면 실질적으로 **GPLv3 호환 오픈소스 배포**가 전제가 된다. 폐쇄형 제품을 원하면 C안 + LGPL 구성만 가능하다.
6. 소스 공개 여부와 별개로, **OBS의 이름·로고는 사용할 수 없다**(상표, §6).

## 2. 구성요소별 라이선스

| 구성요소 | 라이선스 | 확인 근거 | 배포 시 주요 의무 |
|---|---|---|---|
| OBS Studio / libobs | GPL-2.0-or-later | ✅ COPYING, `libobs/obs.h` 헤더 (33.0.3) | 전체 대응 소스 제공, 라이선스 사본, 수정 사실 고지 |
| OBS 1st-party 플러그인 | GPL-2.0 계열 | ✅ 저장소 COPYING (파일별 헤더는 ❓) | 동일 |
| obs-browser | GPL-2.0 | ✅ GitHub 라이선스 표기 | 동일 |
| obs-multi-rtmp, Branch Output | GPL-2.0 | ✅ LICENSE | 코드 차용 시 동일 의무. **현재는 참고만 하고 코드를 복사하지 않는다** |
| obs-websocket | GPL-2.0 | ✅ | 동일 |
| FFmpeg (OBS 빌드) | GPL v3 (구성 옵션 결과) | ✅ obs-deps `99-ffmpeg.ps1` 구성 옵션 | GPL 소스 제공, 구성 명령 공개 |
| FFmpeg (LGPL 빌드) | LGPL-2.1-or-later | ✅ ffmpeg.org/legal.html | 동적 링크, FFmpeg 소스·diff·configure 줄 제공, About/EULA 고지, 역공학 금지 조항 금지, GPL 라이브러리(x264 등) 미사용 |
| x264 | GPL-2.0 | 💡 일반 지식, ❓ 원문 미확인 | GPL |
| Qt 6 (대부분 모듈) | LGPLv3 / GPL / 상용 | ✅ qt.io LGPL 의무 페이지 | LGPLv3: 동적 링크 권장, Qt 소스(수정 포함) 제공, 사용자가 Qt를 교체·재링크하여 실행할 수 있어야 함(설치 정보), 라이선스 고지 |
| Qt 일부 애드온 모듈 | GPLv3 / 상용 전용 | ✅ qt.io가 "일부는 GPL 전용"이라고 명시. ❓ **모듈 목록 미확인** (Qt Charts, Qt Virtual Keyboard 등이 해당한다고 알려져 있으나 6.11 기준 재확인 필요) | 사용 시 앱이 GPL |
| CEF | BSD 계열 | 💡 일반 지식, ❓ LICENSE 원문 미확인 | 고지. 단 **Chromium 내부의 수많은 서드파티 라이선스 고지** 필요(credits 파일) |
| WebView2 런타임 | Microsoft 소프트웨어 라이선스 | ❓ 배포 조건 문서 미확인 | Evergreen 런타임 사용 시 재배포 조건 확인 |
| NVIDIA Video Codec SDK / nv-codec-headers | SDK 라이선스 / MIT(헤더) | ❓ 미확인 | OBS는 헤더 방식 사용 추정 — Phase 1 확인 |
| Intel VPL (oneVPL) | MIT | ❓ obs-deps `70-vpl.ps1` 존재만 확인 | 고지 |
| AMD AMF | MIT 계열 헤더 | ❓ 미확인 | 고지 |
| GStreamer core/base/good | LGPL-2.1-or-later | 💡 일반 지식 | LGPL 의무. **ugly/bad 플러그인은 GPL 또는 특허 문제 가능** |
| MediaMTX (테스트 서버) | MIT | ✅ | 개발용 도구, 제품에 포함하지 않음 |

## 3. 사용 단계별 조건

| 단계 | 조건 |
|---|---|
| 개인 개발·연구(배포 없음) | 💡 GPL/LGPL은 **배포 시** 의무가 발생한다. 개인 PC에서 빌드·수정·실행은 자유롭다. |
| 수정한 실행 파일 배포(무료) | GPL 구성요소 포함 시 대응 소스 전체 제공 의무. "무료"라도 의무는 동일 |
| 유료 배포 | 💡 GPL은 유료 판매를 금지하지 않는다. 단 소스 제공 의무는 동일하고, 구매자는 재배포할 권리를 가진다 → 바이너리 판매 수익 모델은 사실상 어렵다 |
| 폐쇄형 소스 | libobs·GPL FFmpeg·GPL 전용 Qt 모듈 사용 시 불가로 보는 것이 안전. LGPL 구성(Qt LGPL 모듈, LGPL FFmpeg)만 쓰면 동적 링크 + 의무 이행으로 가능 |
| 외부 라이브러리 수정 | 수정한 라이브러리 소스(diff 포함) 제공. LGPLv3(Qt)는 사용자가 수정 버전으로 교체할 수 있어야 함 |
| 링크 방식 | LGPL: 동적 링크가 사실상 전제. GPL: 동적 링크여도 결합 저작물 판단 가능성 높음 |
| 외부 프로세스 분리 | 💡 독립 프로그램을 명령행·소켓으로 단순 호출하는 경우(예: 별도 배포되는 `ffmpeg.exe`를 일반 인자로 실행)는 별개 프로그램으로 볼 여지가 크다. 그러나 **전용 프로토콜로 내부 구조를 긴밀히 주고받는 엔진 프로세스는 결합물로 판단될 위험**이 있다. 회피 수단으로 설계하지 않는다 |

## 4. 코덱과 특허

- ✅ FFmpeg 법률 페이지: H.264, MPEG-4 등 표준은 특허 권리를 포함할 수 있고, 상업 제품은 라이선스 요구를 받을 수 있다(MPEG LA 등). 비상업 개인 사용은 우려가 적다고 기술.
- 💡 하드웨어 인코더(NVENC/QSV/AMF)는 GPU 제조사가 특허 라이선스를 처리했다고 흔히 설명되지만, **소프트웨어 배포자의 책임 범위는 확인되지 않았다(❓)**. AAC 오디오 인코더도 특허 검토 대상.
- 💡 AV1은 로열티 프리를 표방하는 코덱이지만 이 PC의 GTX 1060은 AV1 하드웨어 인코딩을 지원하지 않는다(✅ NVIDIA 지원표).
- 결론: **상업 배포 전 코덱 특허 검토 필요.** 오픈소스 무료 배포라도 검토 대상이다.

## 5. 고지(THIRD_PARTY_NOTICES) 구성 계획

💡 배포 시 포함할 항목 (초안):

```text
THIRD_PARTY_NOTICES/
├── README.md               포함 구성요소 목록, 버전, commit, 라이선스, 소스 위치
├── licenses/               각 라이선스 원문 (GPL-2.0, GPL-3.0, LGPL-2.1, LGPL-3.0, BSD, MIT ...)
├── chromium-credits.html   CEF/Chromium 고지 (CEF 배포물에 포함된 것 사용)
└── build-configuration/    FFmpeg configure 줄, Qt 구성, 패치 diff
```

- 프로그램 About 화면에 사용 오픈소스 목록과 라이선스 열람 기능.
- 설치 프로그램 및 다운로드 페이지에 소스 위치 안내.
- 이 구조는 **빌드 시 자동 생성**하는 방향으로 Phase 7에서 구현(수동 관리는 누락 위험).

## 6. 상표와 브랜딩

- ✅(검색 요약 수준) OBS 포럼의 리소스·IP 정책: 서드파티 앱/플러그인 브랜딩에 OBS 이름·로고 사용 금지, 이름에 "OBS"를 넣으면 공식 제품으로 오인될 가능성이 높아 제한, "for OBS"는 사안별 허용.
- ✅(보도) 2021년 Streamlabs가 "Streamlabs OBS" 명칭 사용 문제로 OBS 측 요청을 받고 명칭을 변경. 2025년 Fedora Flatpak 배포 건에서도 OBS 측이 브랜딩 제거를 요구.
- ❓ 공식 상표 정책 문서(독립 페이지)는 찾지 못했다(obsproject.com/trademark → 404). 포럼 정책 원문 정독 필요.
- 💡 정책: 제품명, 아이콘, 설치 경로, 레지스트리 키, 창 제목, 사용자 에이전트, 설정 폴더, 크래시 리포트 어디에도 OBS 명칭을 쓰지 않는다. "OBS 기반" 사실은 About/고지 문서에 **출처 표시로만** 기재. "OBS 설정 가져오기" 같은 호환 기능 설명에 사실적으로 언급하는 것은 ❓ 법률 검토 필요.
- 오픈소스 기반이어도 **자체 브랜드는 독립적으로 등록·사용 가능**하다(GPL은 상표권을 부여하지도 제한하지도 않음, 💡).

## 7. 결정이 필요한 사항 (소유자)

| ID | 질문 | 영향 |
|---|---|---|
| L-1 | 제품 소스를 GPL(v3 호환)로 공개할 수 있는가? | **엔진 선택 결정** (libobs 가능 여부) |
| L-2 | 회사 제공 조건이 GPL 공개와 충돌하는가? | 회사와의 권리 관계 확인 후 결정 (이 문서에서 판단하지 않음) |
| L-3 | 유료화 가능성을 열어둘 것인가? | GPL이면 바이너리 판매 모델 어려움, 후원/서비스 모델로 |
| L-4 | 법률 검토 시점 | 최소 외부 배포 이전(Phase 8, D-38 재구성), 권장은 Phase 1 착수 전 L-1 확정 시 |

## 8. 참고 자료 (2026-12-04 조사)

- https://github.com/obsproject/obs-studio/blob/33.0.3/COPYING
- https://ffmpeg.org/legal.html
- https://www.qt.io/licensing/open-source-lgpl-obligations
- https://doc.qt.io/qt-6/licenses-used-in-qt.html (서드파티 고지 목록, 모듈 라이선스 정보는 없음)
- https://github.com/obsproject/obs-deps/blob/2026-10-23/deps.ffmpeg/99-ffmpeg.ps1
- https://obsproject.com/forum/threads/forum-resource-and-ip-policy.178569/
- https://www.theregister.com/2021/11/18/streamlabs_drops_obs/
- https://www.gamingonlinux.com/2025/02/fedora-threatened-with-legal-action-from-obs-studio-due-to-their-flatpak-packaging
