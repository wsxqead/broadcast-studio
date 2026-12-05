# 13. Windows 빌드 가이드 — OBS 33.0.3 원본 빌드와 로컬 송출 시험

- 작성일: 2026-12-05 (Phase 1에서 실제로 성공한 절차)
- 대상: 이 저장소 소유자가 같은 PC 또는 새 PC에서 같은 결과를 재현할 때
- 실제 기록: [12-phase1-execution-log.md](12-phase1-execution-log.md)

> 경로는 이 PC 기준이다. 다른 PC에서는 `I:\`를 원하는 드라이브로 바꾸되, **ASCII 문자만 있고 공백이 없으며 OneDrive 밖에 있는 경로**를 쓴다.

## 0. 전체 그림 — 각 도구가 하는 일

웹 개발로 비유하면 다음과 같다.

| 단계 | 도구 | 하는 일 | 웹 비유 |
|---|---|---|---|
| 컴파일러 | MSVC (`cl.exe`) | C/C++ 소스를 기계어 `.obj`로 변환 | `tsc`가 TS를 JS로 변환 |
| 링커 | `link.exe` | `.obj`와 `.lib`를 묶어 `.exe`/`.dll` 생성 | 번들러가 모듈을 하나로 묶음 |
| Windows SDK | 헤더·라이브러리 | Windows API(`windows.h`, D3D11 등) 선언과 연결 정보 | `@types/node` + 런타임 바인딩 |
| MSBuild | VS 프로젝트 실행기 | `.vcxproj`를 읽어 컴파일러/링커를 순서대로 호출 | `npm run build`가 실행하는 태스크 러너 |
| CMake | 빌드 생성기 | `CMakeLists.txt` → `.sln`/`.vcxproj` 생성 | `package.json` + 빌드 설정을 생성하는 도구 |
| CMake Preset | `CMakePresets.json` | 미리 정한 옵션 묶음(`windows-x64`) | 이름 붙은 `npm` 스크립트 |
| obs-deps / Qt / CEF | 미리 빌드된 의존성 | FFmpeg, x264, Qt UI, Chromium 등 | `node_modules` (미리 컴파일된 네이티브 패키지) |

**toolset**: 같은 Visual Studio 안에 여러 버전의 컴파일러를 나란히 설치할 수 있다. OBS 33.0.3은 VS 2026 안의 **v143 14.44** 컴파일러를 쓰도록 고정되어 있다(Node의 `.nvmrc`로 버전을 고정하는 것과 비슷).

**Debug / Release / RelWithDebInfo**: Debug는 최적화를 끄고 디버깅 정보를 넣으며, 디버그 전용 런타임(`VCRUNTIME140D.dll`)을 쓴다. Release는 최적화를 켠다. RelWithDebInfo는 최적화를 켜고 디버깅 정보(`.pdb`)도 만든다. OBS 공식 빌드 프리셋은 RelWithDebInfo다.

## 1. 필수 도구 설치 (관리자 승인 필요)

### 1-1. Visual Studio Build Tools 2026

공식 부트스트래퍼: `https://aka.ms/vs/18/stable/vs_buildtools.exe`
(⚠ `aka.ms/vs/18/release/...`는 잘못된 링크로 Bing 페이지가 받아진다)

다운로드 후 Microsoft 서명을 확인한다.

```powershell
Get-AuthenticodeSignature .\vs_buildtools.exe   # Status = Valid, Microsoft Corporation
```

설치 명령 (일반 PowerShell → UAC 승인):

```powershell
& 'I:\devtools\_downloads\vs\vs_buildtools.exe' `
  --installPath 'I:\devtools\VS\18\BuildTools' `
  --path cache='I:\caches\vs-packages' `
  --path shared='I:\devtools\VS\Shared' `
  --add Microsoft.VisualStudio.Workload.VCTools `
  --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
  --add Microsoft.VisualStudio.Component.VC.14.44.17.14.x86.x64 `
  --add Microsoft.VisualStudio.Component.VC.ATL `
  --add Microsoft.VisualStudio.Component.VC.14.44.17.14.ATL `
  --add Microsoft.VisualStudio.Component.Windows11SDK.26100
```

| 구성 요소 | 이유 |
|---|---|
| `Workload.VCTools` | C++ 빌드 기본(MSBuild, 핵심 C++ 도구) |
| `VC.Tools.x86.x64` | VS 2026 기본 최신 컴파일러(v145). OBS x86 하위 빌드가 사용 |
| `VC.14.44.17.14.x86.x64` | **OBS 프리셋이 지정한 v143 14.44 컴파일러** |
| `VC.ATL`, `VC.14.44.17.14.ATL` | OBS 위키가 요구하는 ATL(두 toolset용) |
| `Windows11SDK.26100` | 프리셋의 `version=10.0.26100.0` |

이 PC 실측: 설치 화면 C: 2.11GB / 기타 8.11GB. 설치 후 `I:\devtools\VS` 4.50GB, 캐시 1.52GB, `C:\Program Files (x86)\Windows Kits` 1.68GB.
`--path cache/shared`는 **이 PC에서 처음 VS를 설치할 때만** 지정할 수 있다.

### 1-2. CMake 4.4.4 (설치 없이 압축 해제)

- `https://github.com/Kitware/CMake/releases/download/v4.4.4/cmake-4.4.4-windows-x86_64.zip`
- 같은 릴리스의 `cmake-4.4.4-SHA-256.txt`와 해시 비교 후 `I:\devtools\cmake-4.4.4`에 압축 해제
- 시스템 PATH에 추가하지 않고 전체 경로로 실행: `I:\devtools\cmake-4.4.4\bin\cmake.exe`
- 버전 근거: OBS 위키 권장(4.2 이상, 4.5.0-rc1은 문제 있음). OBS CI 러너는 4.5.0 사용

### 1-3. 설치 검증

```powershell
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -all -products * -format json
cmd /c '"I:\devtools\VS\18\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64 -vcvars_ver=14.44 >nul && cl'
#  → Microsoft (R) C/C++ ... 19.44.35230 (x64)
Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\Include"   # 10.0.26100.0
I:\devtools\cmake-4.4.4\bin\cmake.exe --version                   # 4.4.4
```

최소 CMake 프로젝트 시험(OBS와 같은 generator/toolset 조합):

```powershell
cmake -S <src> -B <build> -G "Visual Studio 18 2026" -A x64 -T "v143,version=14.44"
cmake --build <build> --config Debug
cmake --build <build> --config Release
```

`vcvarsall` 실행 시 `'vswhere.exe' is not recognized`는 무해한 경고다.

## 2. OBS 소스 받기

```bash
mkdir -p /i/references && cd /i/references
git clone --depth 1 --branch 33.0.3 --recurse-submodules --shallow-submodules https://github.com/obsproject/obs-studio.git obs-studio
git -C obs-studio rev-parse HEAD   # f2aa9ce69caa7239ef26660b5889de4f53d9880e
```

- `--depth 1`: 최신 커밋 1개만(전체 이력 불필요) → 57MB
- `--recurse-submodules --shallow-submodules`: obs-browser, obs-websocket, libdshowcapture도 함께
- **소스를 수정하지 않는다.** 확인: `git -C obs-studio status --porcelain` 결과가 비어 있어야 함

## 3. 구성 (configure)

```powershell
Set-Location I:\references\obs-studio
I:\devtools\cmake-4.4.4\bin\cmake.exe --preset windows-x64 -B I:\build\obs-studio-33.0.3
```

- `--preset windows-x64`: 공식 프리셋(VS 18 2026, toolset v143 14.44, SDK 26100, 브라우저 소스 켬)
- `-B`: 빌드 산출물을 소스 밖으로 (프리셋 기본값은 `<소스>\build_x64`)
- 처음 실행 시 의존성 약 650MB를 내려받아 `<소스>\.deps`에 풀어 3.1GB가 된다(위치는 OBS가 고정). 약 2분
- x86 하위 빌드(32비트 게임 캡처 보조)는 `<소스>\build_x86`에 생긴다(위치 고정)
- 성공 표시: 마지막에 `-- Build files have been written to: I:/build/obs-studio-33.0.3`

## 4. 빌드

```powershell
$env:_CL_ = '/MP2'     # 이 PowerShell 창에만 적용
I:\devtools\cmake-4.4.4\bin\cmake.exe --build I:\build\obs-studio-33.0.3 --config RelWithDebInfo --parallel 2
```

- 왜 병렬을 제한하나: OBS는 프로젝트마다 `/MP`(코어 수만큼 동시 컴파일)를 켠다. RAM 16GB에서 기본값으로 돌리면 수십 개의 컴파일러가 동시에 뜬다. `--parallel 2`(동시에 2개 프로젝트) × `/MP2`(프로젝트당 2개 파일)로 제한했다
- 이 PC 실측: 약 8분, 여유 RAM 최저 2.18GB. 여유가 충분하면 `--parallel 4`, `/MP4`로 늘려도 된다
- `_CL_`은 cl.exe가 명령행 **뒤에** 붙이는 환경변수(`CL`은 앞에 붙어 프로젝트 설정에 덮어써짐)

## 5. 실행 (portable 모드)

```powershell
Set-Location I:\build\obs-studio-33.0.3\rundir\RelWithDebInfo\bin\64bit
.\obs64.exe --portable --multi --disable-updater
```

- **작업 디렉터리가 반드시 `bin\64bit`여야 한다.** portable 설정 경로가 상대 경로 `..\..\config`로 계산된다
- 설정 저장: `...\rundir\RelWithDebInfo\config\obs-studio\` → 설치된 OBS(`%APPDATA%\obs-studio`)와 분리
- `--multi`: 다른 OBS 실행 중 경고 생략. `--disable-updater`: 자동 업데이트 끔
- 예외: **D3D11 셰이더 캐시는 portable이어도 `C:\ProgramData\obs-studio\shader-cache`(설치본과 공용)를 사용**한다
- 하지 말 것: 가상 카메라 설치 스크립트(`virtualcam-install.bat`, 관리자 필요) 실행, 설치본 설정 복사

## 6. 로컬 송출 서버 (MediaMTX)

1. `https://github.com/bluenviron/mediamtx/releases/download/v1.22.1/mediamtx_v1.22.1_windows_amd64.zip` + `checksums.sha256`으로 검증 → `I:\devtools\mediamtx\v1.22.1`
2. 설정 파일 `I:\devtools\mediamtx\config\local-rtmp.yml` (**BOM 없는 UTF-8**):

```yaml
logLevel: info
logDestinations: [stdout, file]
logFile: I:\test-media\mediamtx\logs\mediamtx.log
api: true
apiAddress: 127.0.0.1:9997
metrics: false
pprof: false
playback: false
rtsp: false
hls: false
webrtc: false
srt: false
moq: false            # v1.22.1 기본 true: 모든 인터페이스 8892/8893 개방 → 반드시 끔
rtmp: true
rtmpEncryption: "no"
rtmpAddress: 127.0.0.1:1935
authMethod: internal
authInternalUsers:
  - user: any
    pass:
    ips: ["127.0.0.1", "::1"]
    permissions:
      - action: publish
        path:
      - action: read
        path:
      - action: api
paths:
  all_others:
```

3. 실행: `I:\devtools\mediamtx\v1.22.1\mediamtx.exe I:\devtools\mediamtx\config\local-rtmp.yml` / 종료: Ctrl+C
4. 확인: `Get-NetTCPConnection -OwningProcess <pid> -State Listen` → `127.0.0.1:1935`, `127.0.0.1:9997`만 있어야 함
5. **방화벽 허용 창이 뜨면 허용하지 않는다** (설정이 맞으면 뜨지 않는다)
6. OBS 설정 → 방송: 서비스 "사용자 지정", 서버 `rtmp://127.0.0.1:1935/live`, 스트림 키 `bs-test-a`(가짜)
7. 수신 확인: MediaMTX 로그 `is publishing to path 'live/bs-test-a'`, 또는
   `ffmpeg -i rtmp://127.0.0.1:1935/live/bs-test-a -t 5 -c copy pulled.flv` 후 `ffprobe pulled.flv`

## 7. 자동 검증 하네스 (선택)

`I:\test-media\harness\` (자작 테스트 코드, 제품 코드 아님):

```powershell
py -I I:\test-media\harness\make_assets.py I:/test-media/assets
py -I I:\test-media\harness\make_templates.py I:/test-media/harness/config-template
& I:\test-media\harness\run-obs-test.ps1 -Mode full   -ObsProfile BS-1080p60-nvenc -RunName my-full -WithServer
& I:\test-media\harness\run-obs-test.ps1 -Mode record -ObsProfile BS-1080p60-hevc  -RunName my-hevc
& I:\test-media\harness\run-outage-test.ps1
```

결과: `I:\test-media\runs\<RunName>\{obs.log, samples.csv, summary.txt}`, 녹화 `I:\test-media\recordings\`.
`run-obs-test.ps1`은 **빌드본의 portable `config\obs-studio`를 매번 템플릿으로 덮어쓴다**(설치본 설정은 건드리지 않음).

## 8. 자주 만난 문제

| 증상 | 원인 | 해결 |
|---|---|---|
| VS 부트스트래퍼가 200KB HTML | 잘못된 aka.ms 링크 | `aka.ms/vs/18/stable/vs_buildtools.exe` |
| MediaMTX `value is not allowed in this context` | YAML에 BOM | BOM 없는 UTF-8 (PowerShell 5.1 `Out-File -Encoding utf8` 금지) |
| 방화벽 허용 창 | MediaMTX 기본 활성 프로토콜(MoQ 등)이 `:`(전체)에 바인딩 | 모든 `xxx: true` 토글 확인, 주소를 `127.0.0.1:`로 |
| OBS 녹화 `bad output path` | INI에서 `\t` 등 이스케이프 | 경로를 `/`로 |
| `hello.exe` 이름만으로 실행 안 됨 | `NoDefaultCurrentDirectoryInExePath=1` | `.\hello.exe` |
| 스크립트에서 OBS 멈춤 | tick 스레드에서 UI 대기 API(`obs_frontend_set_current_scene`) 호출 | libobs API(`obs_transition_start`) 사용 |
