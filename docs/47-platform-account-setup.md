# 47. 플랫폼 계정 연동 준비(YouTube·CHZZK·SOOP)

조사일 2027-01-01. **실제 서비스로는 한 번도 연동하지 않았다**(모의 서버 시험만). 계정 연동 없이도 서버 주소와 스트림 키를 직접 입력하는
RTMP(S) 송출은 그대로 된다.

## 공통 원칙

- 세 곳 모두 **사용자 본인의 개발자 앱**을 쓴다. Onframe에는 클라이언트 값이 들어 있지 않고, 입력한 값·토큰·스트림 키는 Windows 자격
  증명에만 저장되며 화면과 로그에 돌려주지 않는다.
- 로그인은 시스템 브라우저에서 하고, 결과는 이 PC의 루프백 주소로만 받는다.
- 입력 위치: 설정 → 프로필·프리셋 관리 → 송출 대상에서 서비스가 해당 플랫폼인 채널.

## YouTube

| 단계 | 내용 |
|---|---|
| 1 | Google Cloud 프로젝트를 만들고 **YouTube Data API v3**를 사용 설정 |
| 2 | OAuth 동의 화면을 구성하고 클라이언트 유형 **데스크톱 앱**을 만든다 |
| 3 | Onframe에 클라이언트 ID·보안 비밀 입력 → "브라우저에서 로그인" |
| 4 | "송출 서버·스트림 키 가져오기"(YouTube 스튜디오에 스트림이 먼저 있어야 함), 방송 목록·제목 수정 |

- 동의 화면이 **테스트** 상태(외부 사용자)이면 refresh token이 **7일** 뒤 만료된다. 그때 다시 로그인하거나 게시 상태를 바꾼다
  ([Google OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)).
- 데이터에 접근하는 범위를 쓰는 공개 앱은 Google 검증이 필요하다
  ([설치형 앱](https://developers.google.com/youtube/v3/live/guides/auth/installed-apps)). 본인만 쓰는 앱의 사용자 수 제한과 채널의
  라이브 사용 조건은 이번에 확인하지 않았다.

## CHZZK

출처: [인증](https://chzzk.gitbook.io/chzzk/chzzk-api/authorization), [Live](https://chzzk.gitbook.io/chzzk/chzzk-api/live),
[등록 유의점](https://chzzk.gitbook.io/chzzk/chzzk-api/tips)

| 설정 | 값 |
|---|---|
| 로그인 리디렉션 URL | `http://localhost:47621/callback` |
| 필요한 권한 | 방송 스트림키 조회, 방송 설정 조회, 방송 설정 변경 |
| Onframe에 입력 | 클라이언트 ID, 클라이언트 시크릿 |

- 앱 ID·이름에 'chzzk', '치지직', 'naver', '네이버'를 넣을 수 없다. 90일간 API 사용이 없는 앱은 삭제된다.
- **RTMP 서버 주소는 API 문서에 없다.** 스트림 키만 가져오고 서버 주소는 CHZZK 스튜디오의 값을 직접 입력한다.
- Access Token 1일, Refresh Token 30일(한 번만 사용). 30일 넘게 쓰지 않으면 다시 로그인한다.
- 확인하지 못한 것: 앱 등록 자격·심사 절차, `localhost` 리디렉션 허용 여부, PKCE(문서에 없음). 등록이 막히면 수동 입력을 쓴다.

## SOOP

출처: [시작하기](https://developers.sooplive.com/docs/api/getting-started), [인증](https://developers.sooplive.com/docs/api/auth-token),
[방송 송출](https://developers.sooplive.com/docs/api/broad-stream), [약관](https://developers.sooplive.com/terms)

| 설정 | 값 |
|---|---|
| 개발자 등록 | SOOP 계정으로 Developers 사이트에서 등록 후 애플리케이션 생성 |
| Redirect URL | Onframe 화면에 표시되는 `http://localhost:47622/callback/…`(PC마다 다름, 그대로 등록) |
| 필요한 범위 | `broad_rtmp`, `broad_info_update` |
| 승인 | 방송 송출 API는 **Consent** 분류라 별도 심사(이메일, 기능, 회사명, 개인정보처리방침 등) 필요 |
| Onframe에 입력 | 클라이언트 ID, 시크릿, 제휴 업체명(`platform_type`. 비우면 문서 예시 값 `SOOP`) |

- 문서에 `state`·PKCE·해지 API가 없다. 그래서 콜백 주소에 추측할 수 없는 경로를 붙이고, 연결 해제는 이 PC의 값만 지운다(권한 철회는 SOOP에서).
- 약관상 비밀 키와 토큰을 다른 사람에게 줄 수 없다. 본인 앱 값을 본인 PC에만 넣는다.
- 확인하지 못한 것: 개인이 심사를 통과할 수 있는지, `localhost` Redirect URL 허용 여부, `platform_type`에 넣을 정확한 값.

## 채팅 창 연결(2027-01-01)

| 플랫폼 | 지원 | 근거 |
|---|---|---|
| YouTube | 방송 목록에서 고른 방송의 채팅 창을 브라우저 도크로 연다(같은 도크를 다음 방송에 재사용). 보기·쓰기는 도크 안의 YouTube 페이지가 처리 | OBS가 쓰는 주소(`youtube.com/live_chat?is_popout=1&v=…`). 공식 도움말은 [삽입 형식](https://support.google.com/youtube/answer/2524549)만 설명한다. **실제 접속·도크 안 로그인은 미확인** |
| CHZZK | 자동 연결 없음. 브라우저 독 관리에서 사용자가 주소를 넣는다 | 문서에 채팅 페이지 주소가 없다. [채팅·세션 API](https://chzzk.gitbook.io/chzzk/chzzk-api/chat)는 있으나 별도 채팅 화면을 만드는 것은 범위 밖 |
| SOOP | 위와 같음 | 문서에 채팅 페이지 주소가 없다. [Chat SDK](https://developers.sooplive.com/docs/chatsdk/oauth)는 Consent 분류 |

## 정식 연동의 선행 조건

위의 "본인 개발자 앱" 방식은 **개발·검증용**이다. 일반 방송자가 앱을 등록하지 않고 로그인만 하려면 Onframe 명의의 앱이 필요하며, 아래는
코드로 해결할 수 없는 소유자·플랫폼의 일이다. 어느 것도 신청하거나 등록하지 않았다.

| 공통 | 내용 |
|---|---|
| 운영 주체 | 앱을 소유할 법인·담당 계정, 서비스 홈페이지(도메인), 개인정보처리방침·이용약관 |
| 배포 신뢰 | 코드 서명, 공식 배포 위치(사용자가 로그인 화면의 앱을 믿을 근거) |

| 플랫폼 | 선행 조건 | 막는 것 |
|---|---|---|
| YouTube | Onframe의 데스크톱 OAuth 클라이언트(PKCE — 현재 코드의 방식), 동의 화면 게시와 Google 검증, API 할당량 확인 | 검증 전에는 사용자·토큰 제한 |
| CHZZK | Naver와 제휴·승인, **시크릿을 앱에 넣지 않는 방법**: 플랫폼의 공개 클라이언트 지원 또는 Onframe이 운영하는 토큰 중계 서버 | 문서의 토큰 호출은 모두 `clientSecret`을 요구하고 PKCE·기기 흐름이 없다. 문의처는 [제휴 안내](https://chzzk.gitbook.io/chzzk/resources/chzzk-partnership) |
| SOOP | Onframe 앱의 Consent 심사 승인, 배포형 프로그램의 비밀 키 사용 방식에 대한 서면 확인, 필요하면 토큰 중계 서버 | 약관상 비밀 키를 남에게 줄 수 없다 |
| FLEXTV | 실제 개발 서버 적용(보류) | 공개 클라이언트 구조는 구현돼 있다 |

토큰 중계 서버는 외부 서버 비용과 사용자 토큰을 다루는 책임이 생기며, 승인 없이 만들지 않는다.

## FLEXTV

별도 작업으로 보류(실제 개발 서버 적용 전). 구현은 [45 §3.4.8](45-wp2-results-followup.md).
