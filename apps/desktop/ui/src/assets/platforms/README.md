# 방송 플랫폼 로고 에셋

`<adapter id>.svg`(또는 `.png`) 파일을 이 폴더에 두면 화면의 플랫폼 표시가 그 파일로 바뀐다(`components/PlatformMark.tsx`).
adapter id: `flextv`, `youtube`, `chzzk`, `soop`, `twitch`. `custom-rtmp`는 자체 아이콘을 쓴다.

**파일을 넣기 전에** 사용 조건을 확인하고 아래 표에 출처를 기록한다. 공식 로고를 임의로 그리거나 색·비율을 바꾸지 않는다.

## 적용 정책 (2026-12-24 사용자 결정)

다섯 플랫폼 모두 실제 공식 로고를 쓴다. 플랫폼별 사전 승인이나 문의 회신을 기다리지 않는다. 색과 비율은 바꾸지 않고, 공식 제휴·인증을 뜻하는 표현을 쓰지 않는다. 화면에서는 흰 타일 위에 표시해 라이트·다크 테마에서 모두 식별되게 한다.

## 포함한 파일 (2026-12-24 내려받음, 원본 그대로 복사)

| 파일 | 출처 |
|---|---|
| `twitch.svg` | https://brand.twitch.com/uploads/Twitch-Brand.zip → `Twitch Logos/02. Glitch/01. Twitch Purple/glitch_flat_purple.svg` |
| `youtube.svg` | https://developers.google.com/static/youtube/images/youtube-small-use-icons.zip → `YouTube Icons Red/SVG/YouTube_ Icon 22px_RGB_ Red.svg` |
| `soop.svg` | https://corp.sooplive.com/download/주식회사_숲_CI_BI_Asset.zip → `CI/Digital/Symbol/SOOP_Symbol_Blue.svg` |
| `chzzk.png` (120×120) | https://chzzk.gitbook.io/chzzk/resources/brand-guides 의 사이트 아이콘(가이드 "05_아이콘"과 같은 모양). SVG 원본은 찾지 못했다 |
| `flextv.png` (512×512) | https://www.flextv.co.kr/meta/android-icon-512x512.png (서비스의 앱 아이콘). 배포용 브랜드 에셋·SVG는 찾지 못했다 |

## 공개 배포 전 검토 항목 (법률 검토 아님)

| 플랫폼 | 확인한 제한 | 검토할 것 |
|---|---|---|
| Twitch | 서비스를 지칭하는 용도 허용, 변형·결합·제휴 암시 금지. 사용은 가이드·약관 동의로 간주 (https://legal.twitch.com/legal/trademark/) | 약관 확인 |
| YouTube | 색 변경·앱 이름 결합·가장 두드러진 배치 금지, 로고는 YouTube 콘텐츠·기능으로 연결돼야 함 (https://developers.google.com/youtube/terms/branding-guidelines). RTMP 대상 표시에 적용되는지 미확인 | 브랜드 요청 승인 |
| CHZZK | 형태·색 변형 금지, "상업적인 목적으로 사용할 수 없습니다" | **상업 배포 전 사전 협의** |
| SOOP | 원형·원색 유지. 제3자 앱 사용을 허용하는 문구 없음 (https://corp.sooplive.com/company.php?page=ci) | 문의 |
| FLEXTV | 공개된 사용 조건 없음 (문의처: help@flexenm.com) | 내부 확인 |
