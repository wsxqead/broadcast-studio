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

## 9. 새 PC(다른 Windows PC) 개발 환경 구성 가이드 (Phase 18, D-114)

> **상태: 절차 문서화만 했다. 다른 PC에서 실제로 실행·검증하지 않았다**(2026-12-21 작성, 집 PC에서 확인 가능한 범위만 점검). 새 PC에서 처음 따라 할 때 막히는 곳은 이 절에 되돌려 적는다. 개요·Cycle 3 계획: [43](43-phase18-cycle2-closure-cycle3-plan.md).

### 9.1 원칙

- **경로**: ASCII만, 공백 없음, OneDrive 밖. 드라이브 문자는 자유. 권장 배치는 `<D>:\projects\broadcast-studio`(저장소), `<D>:\devtools`, `<D>:\references`, `<D>:\build`, `<D>:\caches`, `<D>:\test-media` (이 배치면 `scripts/local.env` 없이도 스크립트가 경로를 찾는다. 다른 배치면 아래 9.4).
- 개발 도구는 **시스템 PATH에 넣지 않고** 전체 경로로 실행한다(CLAUDE.md §8). 관리자 권한이 필요한 것은 VS Build Tools와 WebView2 Runtime뿐이다.
- **저장소에 개인 경로·인증정보를 쓰지 않는다**: 아래 3개 파일은 git 제외 대상이다 — `CMakeUserPresets.json`, `tests/harness/local.env.ps1`, `scripts/local.env`.
- 이 절의 버전은 집 PC에서 **확인한 값**이다. 새 PC에서 다른 버전을 쓰면 OBS 빌드와 어긋날 수 있으므로 같은 버전을 쓰고, 바꾸면 결과를 기록한다.

### 9.2 필요한 것 (집 PC 실측)

| 항목 | 버전·위치(집 PC) | 용도 | 확보 방법 |
|---|---|---|---|
| Git | (설치본) | 저장소 | 기존 |
| Visual Studio Build Tools | 18.12, MSVC **14.44.35207(v143)** + 14.52(v145), ATL, `I:\devtools\VS\18\BuildTools` | 컴파일 | §1-1 (관리자 승인, 수 GB) |
| Windows SDK | 10.0.26100.0 (C:에 고정, 약 1.7 GB) | 헤더·라이브러리 | §1-1에 포함 |
| CMake | 4.4.4 portable, `devtools\cmake-4.4.4` | 빌드 생성 | §1-2 |
| OBS 33.0.3 소스 | `references\obs-studio` (commit `f2aa9ce6`), `.deps` 포함 약 3.3 GB | libobs 소스·**Qt 6·CEF 등 의존성(`.deps`)** | §2 (clone + 첫 configure 때 약 650 MB 다운로드) |
| OBS 33.0.3 빌드 | `build\obs-studio-33.0.3`, 약 8 GB(제품 빌드 포함) | libobs·런타임 | §3~4 (약 8분, RAM 16 GB 기준 병렬 2) |
| WebView2 SDK | NuGet `Microsoft.Web.WebView2` **1.0.4370.26** 풀어 둔 폴더, `devtools\webview2-sdk\1.0.4370.26` | UI 호스트 | NuGet 공식 패키지 다운로드(약 10 MB, 해시 확인) |
| WebView2 **Runtime** | Evergreen (Windows 11 기본 포함이 일반적 — **새 PC 확인 필요**) | 실행 시 UI | 없으면 Microsoft 공식 설치 |
| Node.js / npm | v24.0.0 / 11.3.0 (집 PC는 nvm 사용) | UI 빌드·시험, 웹사이트(Node 20+) | 같은 메이저 권장 |
| Python | 3.13.0, 실행은 `py`(Store의 `python` 별칭은 쓰지 않음) | 릴리스·시험 스크립트 | 확인만 |
| NSIS | 3.11 portable, `devtools\nsis-3.11` | 설치 프로그램(WP5에서 필요) | 공식 zip |
| MediaMTX | v1.22.1 portable | 로컬 송출 시험 서버(127.0.0.1만) | §6 |
| FFmpeg·ffprobe | n9.1 LGPL 빌드 | 녹화 검증 | §6~7 |
| 디스크 | 집 PC I: 실측 합계 약 **24 GB**(devtools 5.5, references 3.3, build 8.5, caches 1.9, test-media 5.0) + C: 약 2 GB | | **새 PC 권장 여유 30 GB 이상 [추정]**. test-media는 새 PC에서 처음부터 쌓이므로 작게 시작 |

대용량 다운로드·도구 설치는 **용량·위치를 먼저 보고하고 승인 후** 진행한다(CLAUDE.md §8).

### 9.3 순서

1. **사전 점검(읽기 전용)**: 드라이브·여유 공간, 기존 설치(VS·Node·Python·Git·WebView2 Runtime) 확인, 저장소 위치 결정, 모니터 수·배율·GPU·드라이버 버전 기록(WP0 기준선). 이미 설치된 것은 바꾸지 않는다.
2. 저장소 clone → 위치 `<D>:\projects\broadcast-studio`.
3. §1(VS Build Tools, CMake), §2(OBS 소스), §3~4(OBS 빌드)를 이 문서 순서로. 경로의 `I:`를 새 드라이브로 바꾼다.
4. WebView2 SDK 폴더 준비, `apps/desktop/ui`에서 `npm ci`.
5. `CMakeUserPresets.example.json`을 `CMakeUserPresets.json`으로 복사해 4개 경로(`OBS_SOURCE_DIR`, `OBS_BUILD_DIR`, `BS_WEBVIEW2_SDK`, `BS_QT_PREFIX`)와 `binaryDir`를 고친다. `BS_QT_PREFIX`는 `<OBS 소스>\.deps\obs-deps-qt6-<날짜>-x64`이며 **날짜는 `.deps` 안의 실제 폴더 이름**을 확인해 적는다.
6. `tests/harness/local.env.example.ps1` → `local.env.ps1` (OBS rundir·MediaMTX·FFmpeg·테스트 루트). PowerShell 시험 스크립트용.
7. 필요하면 `scripts/local.env.example` → `scripts/local.env` (9.4).
8. 호스트 빌드: `<cmake> --preset local` 후 `<cmake> --build --preset local --target broadcast-studio-desktop bs-release-tool --parallel 4`.
9. UI 빌드: `cd apps/desktop/ui && npm run build`.
10. **desktop-preview 생성**: `scripts\stage-desktop.ps1 -Dest <BS_PREVIEW 폴더>` (UI 빌드 포함, `-SkipUiBuild` 가능). 런타임은 OBS 빌드의 NTFS **하드 링크**라서 OBS 빌드와 같은 볼륨이어야 하고, 다른 볼륨이면 `-Copy`(용량 증가). PowerShell 실행 정책이 막으면 우회하지 말고 소유자에게 알린다. 더블클릭 실행은 `scripts\desktop\Launch.cmd`, 위치는 환경 변수 `BS_PREVIEW`. 자세한 내용은 `scripts/desktop/README.md`.
11. 기준선: `bash scripts/desktop/tools/build-and-selftest.sh`(빌드+`--selftest` 요약), `cd apps/desktop/ui && npm test`(대문자 드라이브 경로에서), 웹사이트 `cd apps/website && node build.mjs && node check.mjs`.
12. 결과(통과·실패·소요 시간·경로 차이)를 WP0 기록으로 남긴다.

### 9.4 `scripts/local.env` — Python·Git Bash 스크립트의 경로 (선택)

`scripts/devenv.py`가 `환경변수 → scripts/local.env → 기본값` 순으로 경로를 정한다. 확인: `py -I scripts/devenv.py` (해석된 값 표시, 비밀 없음). 기본값은 9.1의 권장 배치(`<드라이브>\devtools` 등)를 따르고 `binaryDir`는 `CMakeUserPresets.json`의 `local` 프리셋에서 읽는다.

| 키 | 의미 |
|---|---|
| `BS_DEVTOOLS` | cmake-*, nsis-*, VS가 있는 폴더 |
| `BS_BUILD_DIR` | CMake binary dir |
| `BS_CMAKE`, `BS_MAKENSIS`, `BS_VS_CRT_GLOB` | 도구 경로(없으면 `BS_DEVTOOLS`에서 찾음) |
| `BS_PREVIEW`, `BS_EXE_DIR`, `BS_INSTALLER_DIR`, `BS_SIGNING_DIR`, `BS_TEST_ROOT` | 산출물·시험 위치 |

### 9.5 집 PC ↔ 새 PC 차이에서 조심할 것

- 빌드 산출물·`.pdb`·설치본·테스트 녹화(`test-media`)는 **복사하지 않고** 새 PC에서 다시 만든다(경로가 박혀 있을 수 있음).
- 개발 서명 키(`<빌드>\signing`)는 새 PC에서 새로 만든다. 자격 증명 관리자(스트림 키 등)는 PC별이며 옮겨지지 않는다 — 시험에는 가짜 키.
- 설정·작업 공간은 `%APPDATA%`에 PC별로 생긴다. 시험은 `--settings-dir`·`--data-dir`로 격리한다.
- 모니터 수·배율이 다르므로 패널 창 위치·미리보기 좌표 관련 시험 결과는 PC별로 기록한다.
- 새 PC의 보안 소프트웨어가 `bs-*.exe`·MediaMTX를 차단할 수 있다(**미확인**). 차단 시 예외 등록은 소유자 승인 사항.
- 이 절차를 따르다 생긴 문제는 §8 표에 추가한다.

### 9.6 두 번째 PC 적용 기록 — Visual Studio 2022만 있는 경우 (WP0, 2026-12-22)

- 확인: VS 2022 17.14에 MSVC **14.44.35207(v143)**·ATL·SDK 10.0.26100.0이 있으면 작은 시험 프로젝트가 `Visual Studio 17 2022` 생성기로 빌드된다. CMake는 설치본 4.1.1을 그대로 썼다.
- 설정: git 제외 파일 `CMakeUserPresets.json`의 `local` 프리셋에 `"generator": "Visual Studio 17 2022"`를 넣어 덮어쓴다(추적 파일 변경 없음). `scripts/local.env`에는 `BS_DEVTOOLS`와 `BS_VS_CRT_GLOB`(VS 설치 폴더의 VC143 CRT)만 적었다.
- OBS 33.0.3: 공식 `windows-x64` 프리셋은 VS 2026 생성기다. 태그의 `compilerconfig.cmake`에는 VS 버전 검사가 없고 SDK 10.0.20348 이상만 요구하므로, `-G "Visual Studio 17 2022" -A x64,version=10.0.26100.0 -T v143,version=14.44`를 직접 지정하는 방법이 후보다.
- 결과(같은 날): 위 방법(`cmake --preset windows-x64 -G "Visual Studio 17 2022" -B <빌드>`)으로 **OBS 33.0.3 RelWithDebInfo와 Onframe 호스트 빌드 성공**(원본 수정 없음). VS 2026 Build Tools는 필요하지 않았다.
- 주의: Git Bash에서 `_CL_=/MP4`를 넘기면 MSYS가 경로로 바꿔 `C1083: 'Files/Git/MP4'`와 `'C:/Program'` 오류가 난다. `export MSYS2_ENV_CONV_EXCL='_CL_'`를 함께 지정한다.
