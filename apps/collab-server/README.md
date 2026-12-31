# 합동 방송 서버와 참가 화면

방장 PC에서 LiveKit(통화)과 MediaMTX(외부 프로그램 입력 중계)를 함께 띄우는 작은 Node 서버입니다. 참가 화면은 [`apps/collab-web`](../collab-web)입니다.

## 평소 사용: 따로 실행할 것이 없습니다

1. Onframe 상단 메뉴에서 **합동 방송**을 엽니다.
2. **방 만들기**를 누르면 Onframe이 서버를 실행합니다. 방을 닫거나 프로그램을 끝내면 서버도 함께 종료됩니다.
3. **초대 링크 복사** → 참가자가 링크를 엽니다 → 대기 목록에서 **승인**합니다.

합동 방송을 쓰지 않는 일반 방송에서는 서버가 실행되지 않습니다. 방 종료는 방송·녹화를 멈추지 않습니다.

## 참가 방식

| 방식 | 방법 |
|---|---|
| Onframe | 합동 방송 창의 **참가** 탭에 초대 링크를 넣습니다 |
| PC·모바일 브라우저 | 초대 링크를 열고 카메라·마이크를 허용합니다. 화면 공유는 PC만 |
| OBS 등 외부 프로그램 | 링크에서 **외부 프로그램으로 참가**를 고르면 SRT·RTMP·WHIP 주소가 나옵니다. 같은 화면이 통화 화면입니다 |
| SRT 직접 연결 | 방장 창의 직접 SRT 입력 추가. 방장 PC의 해당 UDP 포트를 상대가 접속할 수 있어야 합니다 |

## 접속 범위 (중요)

기본 설정은 **이 PC 안에서만** 접속됩니다(초대 링크가 `127.0.0.1`). 다른 PC·휴대폰·인터넷에서 참가하려면 다음이 필요하며, 이번 구현에서는 설정하거나 검증하지 않았습니다.

- 참가 화면을 HTTPS로 제공(브라우저는 HTTPS가 아니면 카메라·마이크를 막습니다)
- 서버의 `bind`·`publicUrl`·`livekit.publicWsUrl`·`relay.publicHost` 설정
- 방화벽 허용과 포트 전달, NAT 환경에 따라 TURN
- 또는 서버를 외부에 두고 Onframe의 **실행 중인 서버에 연결**을 사용

### 외부 접속 조건(2026-12-31 코드 확인, 실제 원격 참가는 미검증)

| 구분 | 현재 상태 | 외부 참가에 필요한 것 |
|---|---|---|
| HTTPS | 서버는 HTTP만 연다(`node:http`) | 앞단의 HTTPS 종단(역방향 프록시 등)과 신뢰되는 인증서. 통화 신호도 `wss://`여야 한다(`publicUrl`, `livekit.publicWsUrl`) |
| 서버 주소 | `bind` 127.0.0.1 | `bind` 0.0.0.0 또는 LAN 주소, `relay.publicHost` |
| 미디어 후보 주소 | `livekit.nodeIp`가 비면 **첫 번째 네트워크 주소**. VPN이 연결돼 있으면 VPN 주소가 잡힐 수 있다 | LAN은 그 랜카드 주소, 인터넷은 공인 IP를 직접 지정 |
| 인터넷 NAT | `use_external_ip: false` | 공유기 포트 전달 7881/TCP·7882/UDP(HTTPS 포트 별도). 통신사 공유 NAT(CGNAT)면 불가 |
| TURN | 관리형 `livekit.yaml`에 TURN 설정이 **없다** | 모바일망·회사망처럼 직접 연결이 막히는 곳은 TURN이 있는 LiveKit(외부 LiveKit 설정)이나 TURN 설정 추가가 필요 |
| 외부 프로그램(SRT·RTMP·WHIP) | `bind`에서 수신, RTMP는 암호화 없음 | SRT 8890/UDP(암호 있음)를 권장. RTMP는 평문이라 인터넷에 열지 않는 것을 권장 |
| 방화벽 | 변경하지 않음 | 위 포트의 인바운드 허용(사용자 승인 후) |

별도 유료 서버 없이 시험하는 순서: ① 같은 공유기의 PC·휴대폰(HTTPS 인증서를 휴대폰에 신뢰시켜야 함) → ② 인터넷(무료 도메인·인증서와 포트 전달, 또는 사설 VPN형 서비스. 어느 쪽도 이 PC에서 확인하지 않았다).

직접 SRT 입력만 `0.0.0.0`에서 수신 대기하므로, 처음 추가할 때 Windows 방화벽 창이 뜰 수 있습니다.

## 설정

- 서버 모드: `이 PC에서 자동 실행`(기본) / `실행 중인 서버에 연결`
- 외부 LiveKit: 주소와 API 키·비밀을 넣으면 이 PC의 LiveKit 대신 사용합니다. 키와 비밀, 서버의 방장 키는 Windows 자격 증명 관리자에 저장합니다.
- 인원: 방장 포함 기본 4명, 최대값은 `limits.maxParticipants`(기본 16). 검증한 범위는 4명과 8명입니다.
- 항목 전체와 기본값: [`src/config.mjs`](src/config.mjs). 데이터 폴더의 `config.json`으로 바꿉니다.

기본 포트(모두 이 PC): API·참가 화면 7890, LiveKit 7880·7881·7882, SRT 8890, RTMP 1936, WHIP 8889·8189, 중계 API 9998. 중계 포트가 이미 사용 중이면 중계만 꺼지고 브라우저·Onframe 참가는 동작합니다.

## 손으로 실행 (시험·원격 서버 모드)

```powershell
pwsh -File scripts/collab/start-collab.ps1 -CopyKey
```

```powershell
pwsh -File scripts/collab/stop-collab.ps1
```

`-CopyKey`는 방장 키를 클립보드에 넣습니다. 데이터 폴더 기본값은 `%USERPROFILE%\OnframeCollabServer`입니다. 참가 화면은 먼저 `apps/collab-web`에서 `npm install; npm run build`로 만듭니다.

## 시험

`tests/harness/collab/`(가상 참가자: 헤드리스 Edge와 FFmpeg, 로컬 주소만). 서버 단위 시험은 `npm test`입니다.
