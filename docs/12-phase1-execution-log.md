# 12. Phase 1 실행 기록

- 시작: 2026-12-04 23:06
- 목적: Windows 네이티브 개발 환경 구성, OBS 33.0.3 원본 빌드·실행 검증, MediaMTX 로컬 송출 검증
- 표기: ✅ 실제 수행·확인 / ⏳ 대기(사용자 조치 필요) / ❌ 실패 / ⚪ 미검증

## 0. 기준값

| 시점 | C: 여유 | I: 여유 | 비고 |
|---|---|---|---|
| 2026-12-04 23:06 (시작) | 72.86 GB | 265.11 GB | 사용 가능 RAM 3.5 GB / 15.7 GB (다른 프로그램 실행 중) |
| 2026-12-04 23:12 (다운로드 후) | 72.86 GB | 264.75 GB | `I:\references` 57.1 MB, `I:\devtools` 277.3 MB |

중단 기준: C: 여유 25 GB 미만 예상 시 중단.

## 1. 저장소 이전 ✅

방식: **복사(robocopy)** 후 검증. 원본은 삭제하지 않았다(사용자 확인 전까지 보존).

```powershell
robocopy "%USERPROFILE%\OneDrive\바탕 화면\<...>\broadcast-studio" "I:\projects\broadcast-studio" /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /XJ
```

| 비교 항목 | 원본 (OneDrive) | 사본 (I:) |
|---|---|---|
| HEAD | `e197b745daedbb3de9d9e583b6d1983fa5e1b6a3` | 동일 |
| remote | `origin https://github.com/wsxqead/broadcast-studio.git` | 동일 |
| branch | `main` → `origin/main` | 동일 |
| `git status --porcelain -uall` | `M README.md` + untracked 15개 | 동일(문자열 비교 일치) |
| 파일 수 / SHA-256 | 65개 (.git 포함) | 65개 전부 경로·해시 일치 |
| `git fsck` | dangling blob 17개(커밋되지 않은 임시 객체, 무해) | 동일 |

- OneDrive "클라우드 전용" 파일 없음 확인(복사 누락 위험 없음).
- 2026-12-05 확인: 복사 이후(2026-12-04 23:56) **사용자가 OneDrive 원본에서 Phase 0 문서를 커밋·push**함(`30bae50 feat: 최근 갱신` = `origin/main`). I: 사본 HEAD는 `e197b74`. `30bae50`의 16개 파일 중 8개는 I: 파일과 해시 동일, 나머지 8개(CLAUDE.md, README.md, docs 01·06·08·09·10·11)는 I:에서 Phase 1 내용으로 갱신된 것. 정리 방법은 [11](11-decision-log.md) O-8.
- **이전 이후 모든 문서 수정은 `I:\projects\broadcast-studio`에서만 한다.** 원본은 이전 시점 상태로 고정된다.

## 2. 개발 도구 버전 결정 ✅

### 불일치와 해결

| 자료 | 내용 |
|---|---|
| OBS 33.0.3 `CMakePresets.json` | generator `Visual Studio 18 2026`, `toolset v143,version=14.44`, SDK `10.0.26100.0` |
| OBS 공식 위키 (최신) | VS 2026 18.7.0+, MSVC v145, Windows 11 SDK 10.0.26100.0+, C++ ATL, CMake 4.2+ (4.4.4 권장) |
| OBS 33.0.3 CI (`.github/workflows/build-project.yaml`) | Windows 빌드 러너 `windows-2025-vs2026`, `cmake --preset windows-ci-x64` (= windows-x64 상속, 같은 toolset) |
| GitHub 러너 이미지 `Windows2025-VS2026-Readme.md` (runner-images commit `9484dc67`, 2026-11-27) | VS Enterprise 2026 18.12, **`VC.Tools.x86.x64`(최신 v145) + `VC.14.44.17.14.x86.x64`(v143 14.44) 나란히 설치**, `VC.ATL`, `Windows11SDK.26100`, CMake 4.5.0 |
| Microsoft 공식 구성요소 목록 (VS 2026 Build Tools) | `Microsoft.VisualStudio.Workload.VCTools`의 **권장 구성요소에 `VC.14.44.17.14.x86.x64`(MSVC v143 14.44) 포함**. `VC.14.44.17.14.ATL` 별도 제공 |

**결론**: 위키와 프리셋은 서로 모순되지 않는다. **VS 2026에 v143 14.44 toolset을 "추가로" 설치**하는 것이 OBS 33.0.3이 실제로 CI에서 빌드되는 구성이다. 프리셋이 14.44를 지정하므로 실제 컴파일은 v143 14.44로 이루어지고, v145(최신)는 VS 2026 기본 도구로 함께 설치된다.

### 확정 버전

| 도구 | 선택 | 근거 |
|---|---|---|
| Visual Studio | **Build Tools for Visual Studio 2026** (채널 `aka.ms/vs/18/stable`) | 프리셋 generator가 VS 18 2026. IDE 없이 컴파일러만 설치해 용량 절감. IDE(Community)는 디버깅 필요 시 추가 검토 |
| MSVC toolset | v143 **14.44** (+ v145 최신) | 프리셋 `toolset v143,version=14.44`, CI 러너 구성 |
| ATL | `VC.ATL`(최신) + `VC.14.44.17.14.ATL` | 위키가 ATL 요구. 실제 컴파일 toolset(14.44)용 ATL도 설치해 누락 방지 (💡 CI 러너에는 14.44 ATL이 목록에 없음 — 필요 여부는 빌드로 확인) |
| Windows SDK | `Windows11SDK.26100` (10.0.26100.x) | 프리셋 `version=10.0.26100.0` |
| CMake | **4.4.4** (portable zip) | 위키 권장 버전. VS 18 2026 generator 지원 확인(`cmake --help`). CI는 4.5.0 사용 — 문제 시 4.5.x로 교체 가능 |

주의: `aka.ms/vs/18/release/vs_buildtools.exe`는 **잘못된 링크**(Bing으로 리다이렉트, HTML 다운로드됨 → 삭제). 올바른 링크는 `aka.ms/vs/18/stable/vs_buildtools.exe`.

## 3. 다운로드 및 검증 ✅

| 파일 | 위치 | 검증 |
|---|---|---|
| CMake 4.4.4 | `I:\devtools\cmake-4.4.4\bin\cmake.exe` (zip 54.4MB) | 공식 `cmake-4.4.4-SHA-256.txt`와 SHA-256 일치 `bace36e9…`, `cmake --version` = 4.4.4 |
| MediaMTX v1.22.1 | `I:\devtools\mediamtx\v1.22.1\mediamtx.exe` (zip 29.1MB) | 공식 `checksums.sha256`과 일치 `6e089bab…`, `--version` = v1.22.1 |
| VS Build Tools 2026 부트스트래퍼 | `I:\devtools\_downloads\vs\vs_buildtools.exe` (6.0MB) | Authenticode **Valid**, 서명자 Microsoft Corporation, SHA-256 `ba067066…`(다운로드 URL 내 해시와 일치), ProductVersion "Visual Studio 2026". **실행하지 않음** |

시스템 PATH는 변경하지 않았다. 도구는 전체 경로로 실행한다.

## 4. OBS 소스 확보 ✅

```bash
cd /i/references
git clone --depth 1 --branch 33.0.3 --recurse-submodules --shallow-submodules https://github.com/obsproject/obs-studio.git obs-studio
```

| 항목 | 값 |
|---|---|
| 경로 | `I:\references\obs-studio` |
| HEAD | `f2aa9ce69caa7239ef26660b5889de4f53d9880e` (`git describe` = `33.0.3`, Phase 0 기록과 일치) |
| submodule | `deps/libdshowcapture/src` `88786383…` / 그 하위 `external/capture-device-support` `fe963097…` / `plugins/obs-browser` `08a0ada1…` / `plugins/obs-websocket` `e28f8497…` |
| 크기 | 57.1 MB (.git 16.7 MB), 소요 12.6초 |
| 상태 | `git status` 깨끗함(수정 없음). COPYING 및 하위 LICENSE 파일 보존 |

의존성 다운로드 위치(소스 확인, `cmake/windows/buildspec.cmake:85`): **`<소스>\.deps`로 고정**. OBS `.gitignore` 대상이라 추적 파일은 바뀌지 않는다. 빌드 산출물은 `-B I:\build\obs-studio-33.0.3`으로 소스 밖에 둔다(계획).

## 5. MediaMTX 로컬 설정 ✅ (송출 시험은 OBS 빌드 후)

설정 파일: `I:\devtools\mediamtx\config\local-rtmp.yml`

- RTMP `127.0.0.1:1935`만, API `127.0.0.1:9997`(localhost만 권한), 나머지 RTSP/HLS/WebRTC/SRT/**MoQ** 비활성, 로그 `I:\test-media\mediamtx\logs\mediamtx.log`
- 실행: `I:\devtools\mediamtx\v1.22.1\mediamtx.exe I:\devtools\mediamtx\config\local-rtmp.yml` / 종료: 창에서 Ctrl+C 또는 프로세스 종료
- 시험 결과: 시작 → 리스너 `127.0.0.1:1935`, `127.0.0.1:9997`만 확인 → API `/v3/paths/list` 응답 정상 → 종료 정상

### 발생한 문제 2건

1. ❌→✅ PowerShell 5.1 `Out-File -Encoding utf8`이 BOM을 붙여 MediaMTX가 YAML 파싱 실패(`[2:1] value is not allowed`). BOM 없는 UTF-8로 다시 작성해 해결.
2. ⚠ **MediaMTX v1.22.1은 `moq: true`(Media over QUIC 서버)가 기본값**이며 `:8892`(TCP/UDP), `:8893`(UDP)을 **모든 인터페이스**에 연다. 첫 시험에서 이 포트가 열리면서 Windows 방화벽 허용 창이 떴고, 그 결과 **인바운드 허용 규칙 2개(TCP/UDP, Public 프로필, 프로그램 `I:\devtools\mediamtx\v1.22.1\mediamtx.exe`, 이름 "MediaMTX")가 생성됨**. 설정에 `moq: false`를 추가해 이후 실행에서는 외부 리스너가 없음을 확인. 자동 생성된 `auto.key/auto.crt` 삭제. **방화벽 규칙 삭제는 관리자 권한이 필요 → 사용자 조치 대기(⏳ U-1).**
   - 교훈: 서버 도구는 **기본 설정 파일의 모든 `xxx: true` 토글을 확인한 뒤** 실행한다. 새 버전에서 기본 활성 프로토콜이 늘어날 수 있다.

## 6. 사용자 조치 (완료)

| ID | 조치 | 결과 (2026-12-05 재검증) |
|---|---|---|
| U-1 | MediaMTX 방화벽 규칙 2개 삭제 (관리자) | ✅ `Get-NetFirewallApplicationFilter`로 mediamtx 규칙 없음 확인 |
| U-2 | VS 2026 Build Tools 설치 (UAC 승인) | ✅ 사용자 설치. 설치 화면 기준 C: 2.11GB / 기타 8.11GB / 합계 10.22GB |
| U-3 | `I:\projects\broadcast-studio` 기준 작업 | ✅ 이후 모든 작업은 I: 절대 경로로 수행 (세션은 옛 경로에서 열려 있었음) |

---

# 2026-12-05 작업 (설치 이후)

## 7. 개발 도구 설치 검증 ✅

| 항목 | 실측 |
|---|---|
| 인스턴스 | Visual Studio Build Tools 2026 **18.12.1** (18.12.12412.261), `I:\devtools\VS\18\BuildTools`, isComplete=True |
| 설치 구성요소 | `VC.Tools.x86.x64`, `VC.14.44.17.14.x86.x64`, `VC.ATL`, `VC.14.44.17.14.ATL`, `Windows11SDK.26100` (모두 18.12.12405.243) |
| MSVC 디렉터리 | `VC\Tools\MSVC\14.44.35207` (v143), `14.52.37025` (v145 최신) |
| cl 버전 | 기본 19.52.37029 / `vcvarsall x64 -vcvars_ver=14.44` → **19.44.35230** |
| Windows SDK | `C:\Program Files (x86)\Windows Kits\10\Include\10.0.26100.0` |
| MSBuild | 18.12.3.55912 |
| 실제 디스크 | `I:\devtools\VS` 4.50GB, `I:\caches\vs-packages` 1.52GB, `C:\...\Windows Kits` 1.68GB, `C:\...\Microsoft Visual Studio`(Installer) 0.17GB |
| 시스템 PATH | 변경 없음 (Machine/User PATH에 VS·CMake 경로 없음 확인) |

참고: vcvars 실행 시 `'vswhere.exe' is not recognized` 경고가 나오지만 무해(vcvars가 PATH에서 vswhere를 찾으려다 실패하는 것, 환경 설정은 정상 완료).

### 툴체인 시험 (`I:\build\toolchain-test`) ✅

| 시험 | 결과 |
|---|---|
| cl 직접 빌드 Debug (`/Od /Zi /MDd`) | ✅ 39,936 bytes, 실행 출력 `config: Debug`, `_MSC_VER=1944` |
| cl 직접 빌드 Release (`/O2 /MD /DNDEBUG`) | ✅ 10,240 bytes, `config: Release` |
| CMake `-G "Visual Studio 18 2026" -A x64 -T "v143,version=14.44"` (OBS 프리셋과 같은 조합) | ✅ `CXX compiler identification is MSVC 19.44.35230.0`, SDK 10.0.26100.0 선택 |
| CMake Debug / Release | ✅ 54,784 / 10,752 bytes. Debug만 `hello.pdb` 생성 |
| 런타임 의존성 (dumpbin) | Debug: `VCRUNTIME140D.dll`, `ucrtbased.dll` (디버그 런타임, 개발 PC에만 존재) / Release: `VCRUNTIME140.dll`, `api-ms-win-crt-*` |

주의: 이 PC는 `NoDefaultCurrentDirectoryInExePath=1`이라 cmd에서 현재 폴더의 exe를 이름만으로 실행할 수 없다(`.\hello.exe` 또는 전체 경로 필요).

## 8. OBS 33.0.3 원본 빌드 ✅

### 구성(configure)

```powershell
Set-Location I:\references\obs-studio
I:\devtools\cmake-4.4.4\bin\cmake.exe --preset windows-x64 -B I:\build\obs-studio-33.0.3
```

- 결과: 성공, 107초. I: +3.14GB(의존성), C: 변화 없음. 로그 `I:\build\logs\obs-configure.log`
- 컴파일러: x64 본 빌드 **MSVC 19.44.35230**(프리셋 toolset 14.44). 32비트 게임 캡처 보조물용 x86 하위 빌드는 **19.52.37029**(최신)로 구성됨 — 프리셋 toolset이 x86 하위 빌드에는 적용되지 않음.
- x86 하위 빌드 디렉터리는 OBS가 `<소스>\build_x86`으로 고정 (`-B`로 옮길 수 없음). OBS `.gitignore` 대상.
- 다운로드된 의존성 (`I:\references\obs-studio\.deps`, 총 3.10GB):

| 의존성 | 출처 | 크기(압축 해제) |
|---|---|---|
| obs-deps 2026-10-23 x64 / x86 | github.com/obsproject/obs-deps releases | 264MB / 12MB |
| Qt6 6.11.1 (obs-deps 2026-10-23) | 동일 | 1,085MB |
| CEF 7871 v2 (Chromium 150.0.7871.287) | cdn-fastly.obsproject.com | 1,160MB |
| zip 원본 4개 | | 649MB |

- 활성 기능(요약): Browser panels, D3D11, NVIDIA Audio/Video FX, RNNoise, SpeexDSP, Scripting(Lua/Python), User Interface. 비활성: Twitch/YouTube/Restream API 연결(키 미설정 — 정상).
- 경고: `FindDetours`, `FindLibAJANTV2` 등 author warning(개발자용, 무해).

### 빌드

```powershell
$env:_CL_ = '/MP2'   # 현재 프로세스에만 적용 (시스템 환경변수 아님)
I:\devtools\cmake-4.4.4\bin\cmake.exe --build I:\build\obs-studio-33.0.3 --config RelWithDebInfo --parallel 2
```

- 결과: **성공 (exit 0), 485초(약 8분)**, 컴파일 경고 1건, 오류 0. 로그 `I:\build\logs\obs-build.log`
- 병렬도: MSBuild 노드 2 × `/MP2` (OBS가 `cmake/windows/compilerconfig.cmake:59-60`에서 `/MP`를 켜므로 `_CL_`로 뒤에 덧붙여 제한)
- 자원(15초 간격 32회 샘플, `I:\build\logs\obs-build-resources.csv`): 여유 RAM **최저 2.18GB / 평균 3.60GB**, 커밋 최대 18.76GB, cl 프로세스 최대 12개(부모+`/MP` 자식+x86 하위 빌드), cl 작업 집합 최대 2.34GB. C: 변화 없음.
- 원본 소스 수정: **없음** (`git status --porcelain` 0건, `.deps`/`build_x86`은 ignore 대상)

### 산출물

| 항목 | 경로 |
|---|---|
| 실행 파일 | `I:\build\obs-studio-33.0.3\rundir\RelWithDebInfo\bin\64bit\obs64.exe` (ProductVersion 33.0.3) |
| 1st-party 플러그인 | `...\rundir\RelWithDebInfo\core\<plugin>\` (37 DLL, 33.0의 새 구조) |
| 데이터 | `...\rundir\RelWithDebInfo\data\{libobs,obs-scripting,obs-studio}` |
| 크기 | rundir 0.94GB (bin 231MB, core 709MB, data 19MB) / 빌드 트리 전체 2.85GB |

## 9. 독립 실행(portable) 및 설정 격리

- 실행: 작업 디렉터리를 `bin\64bit`로 두고 `obs64.exe --portable --multi --disable-updater --disable-missing-files-check`
  - 작업 디렉터리가 중요: portable 설정 경로가 `../../config`(상대 경로, `frontend/OBSApp.cpp:1757`)로 계산됨
- 설정 저장 경로: `I:\build\obs-studio-33.0.3\rundir\RelWithDebInfo\config\obs-studio\` (global.ini, user.ini, basic\profiles, basic\scenes, logs, plugin_config 등). 로그에 `Portable mode: true` 확인
- 기존 설치본 영향 확인:

| 확인 | 결과 |
|---|---|
| `C:\Program Files\obs-studio` | 31.0.1 그대로, 최신 파일 2025-03-07 |
| `%APPDATA%\obs-studio` (기존 설정·장면·프로필·스트림 키) | 오늘 수정된 파일 **0개** |
| 서드파티 플러그인 경로 (`C:\ProgramData\obs-studio\plugins`, `%APPDATA%\obs-studio\plugins`) | 존재하지 않음 → 기존 플러그인 로드 위험 없음 |
| 가상 카메라 | 등록된 CLSID는 설치본(`C:\Program Files\obs-studio\...\obs-virtualcam-module64.dll`)의 것. 이 빌드는 설치 스크립트를 실행하지 않음 |
| ⚠ **셰이더 캐시** | **portable 모드여도 libobs-d3d11이 `C:\ProgramData\obs-studio\shader-cache`를 사용**(`libobs-d3d11/d3d11-shader.cpp:255`, `os_get_program_data_path_ptr`). 첫 실행에서 **새 파일 40개(101.7KB) 추가**. 기존 154개 파일은 수정 없음(최신 날짜 2025-03-08 유지). 추가 파일 목록: `I:\test-media\runs\shader-cache-files-added-2026-12-05.txt`. 공용 위치라 임의 삭제하지 않음 |

## 10. 기능 검증 — 방법

GUI를 직접 조작할 수 없으므로 **원본 OBS를 수정하지 않고** 다음 방식으로 자동화했다. 모두 자작 테스트 코드이며 `I:\test-media\harness\`에 있다(제품 코드 아님).

| 파일 | 역할 |
|---|---|
| `make_assets.py` | 비민감 자산 생성: 컬러바 PNG(1280x720), 1kHz 사인파 WAV(−12dBFS, 10초) |
| `browser-test.html` (`I:\test-media\assets`) | 투명 배경 + 움직이는 상자 + 카운터 |
| `make_templates.py` | portable 설정 템플릿: 프로필 7종, 장면 컬렉션 `BS-Test`, `FirstRun`/`LastVersion`(자동 구성 마법사 생략), 종료 확인창 끄기 |
| `bs-test.lua` | OBS 내장 Lua 스크립트. 장면 컬렉션 `modules.scripts-tool`로 로드되어 시간표대로 장면 전환·볼륨·음소거·녹화·송출을 수행하고 `[BS-TEST]` 로그를 남김 |
| `run-obs-test.ps1` | 템플릿 복사 → OBS 실행 → `[BS-TEST] DONE` 대기(1초마다 메모리/CPU/NVENC 세션 샘플링) → `CloseMainWindow` 정상 종료 → 로그 보관(`I:\test-media\runs\<run>`) |
| `run-outage-test.ps1` | 송출 중 MediaMTX 종료·재시작 + 서버에서 스트림 재수신 |
| `test-window.ps1` | 윈도우 캡처용 빈 테스트 창(`BS-WINDOW-TEST`) |

개인정보 보호: 녹화·송출 영상은 테스트 패턴만, 오디오는 생성 톤만. 시스템 오디오·마이크는 **음소거 상태로 장치 초기화만** 확인. 디스플레이 캡처는 녹화·송출하지 않는 3초 동안만 장면에 표시해 크기만 확인. 외부 서버 전송 없음.

### 시행착오 (실패 → 원인 → 해결)

| 실행 | 증상 | 원인 | 해결 |
|---|---|---|---|
| 01 | 로그가 `User added scene` 후 정지, 창 닫기 무응답 → 30초 후 강제 종료 | 프론트엔드 이벤트 콜백(UI 스레드)에서 장면·소스를 런타임 생성 → UI 스레드 교착 추정 | 장면·소스를 장면 컬렉션 JSON에 정의(OBS 표준 방식) |
| 02 | `setup done` 후 정지 → 강제 종료 | Lua `timer_add`는 libobs **비디오 tick 스레드**에서 실행(`obs-scripting-lua.c:406`)되는데 `obs_frontend_set_current_scene`은 `WaitConnection()`(BlockingQueued)으로 UI 스레드를 기다림(`frontend/OBSStudioAPI.cpp:67-75`) → 교착 | 장면 전환을 libobs `obs_transition_start()`로 수행 |
| 03 | 녹화 실패 `Recording stopped because of bad output path` | INI 파서가 `\`를 이스케이프로 해석(`libobs/util/config-file.c:119 unescape`) → `I:\test-media`의 `\t` | 경로를 `I:/test-media/recordings`로 (OBS도 `/`로 저장) |
| 03 | 윈도우 캡처 대상 없음 | OBS는 자기 창을 목록에서 제외 | 전용 테스트 창 사용 |
| 04 | 디스플레이 캡처 0x0 | 모니터 목록 첫 항목이 자리표시자 `DUMMY`(`INVALID_DISPLAY`) | `DUMMY` 건너뜀 |
| 11 | 샘플 CSV 열 밀림 | 메모리 값 `{0:N0}` 서식의 천 단위 쉼표 | `F0` 서식으로 수정 |

> 01·02의 강제 종료는 **테스트 하네스의 교착**이 원인이며 OBS 자체 결함으로 판단하지 않는다. 다만 "UI 스레드를 기다리는 API를 엔진 스레드에서 호출하면 교착" 패턴은 자체 앱 설계(Phase 2~4)의 중요한 교훈이다 ([05](05-system-architecture.md) §6과 일치).

## 11. 기능 검증 — 결과 (실제 테스트, 이 PC 실제 장치)

### 영상

| 항목 | 결과 | 근거 |
|---|---|---|
| 디스플레이 캡처 | ✅ | WGC 방식, `BS Display` 2560x1440 (run 05) |
| 윈도우 캡처 | ✅ | BitBlt 자동 선택, `BS Window` 624x321 (run 05) |
| 이미지 소스 | ✅ | 1280x720, 녹화 프레임에서 컬러바 확인 |
| 텍스트(GDI+) | ✅ | 녹화 프레임에서 렌더링 확인 |
| 색상 소스 | ✅ | 배경색 확인 |
| 브라우저 소스 (로컬 HTML, CEF 150) | ✅ | 640x360, 녹화 프레임에서 투명 배경·애니메이션·카운터 확인 (`I:\test-media\frames\run05-t3.png`) |
| 장면 구성 / 전환 | ✅ (libobs 수준) | 장면 2개 로드, Fade 전환 `obs_transition_start` 성공 2회. **GUI 클릭 전환은 미검증** |
| 영상 미리보기 | ⚪ 화면 확인 안 함 | OBS 창은 떴으나 미리보기 화면을 사람이 보지 않음 |
| 웹캠 / 캡처보드 | ⚪ 미검증 | 장비 없음 |

### 음성

| 항목 | 결과 | 근거 |
|---|---|---|
| 시스템 오디오 장치 | ✅ | `WASAPI: Device 'Headphones(High Definition Audio Device)' [48000 Hz] initialized` |
| 마이크 장치 | ❌ 장치 없음 | `Failed GetDefaultAudioEndpoint: 80070490` — **이 PC에 기본 입력 장치가 없음** |
| 믹서 / 볼륨 / 음소거 | ✅ | 녹화 파일 구간별 `volumedetect`: 원음 max **−12.0dB**, 볼륨 0.25 → **−24.0dB**(이론 −12dB 감소와 일치), 음소거 → **−91dB(무음)** |
| 오디오 모니터링 | ⚪ 미검증 | 로그상 장치 목록만 확인 |

### 인코딩·녹화 (Hybrid MP4, 6,000kbps, ffprobe로 독립 확인)

| 실행 | 인코더 | 해상도/FPS | ffprobe | OBS 통계 | 최대 NVENC 세션 / 인코더 사용률 |
|---|---|---|---|---|---|
| 05 | NVENC H.264 | 1920x1080 / 60 | h264 High, 60/1, 6.00Mbps, 716프레임, 11.93초 | dropped 0 | 1 / 18% |
| 07 | NVENC H.264 | 1920x1080 / 30 | h264 High, 30/1, 298프레임 | dropped 0 | 1 / 10% |
| 08 | NVENC H.264 | 1280x720 / 60 | h264 High, 60/1, 596프레임 | dropped 0 | 1 / 9% |
| 09 | NVENC H.264 | 1280x720 / 30 | h264 High, 30/1, 299프레임 | dropped 0 | 1 / 7% |
| 10 | **NVENC HEVC** | 1920x1080 / 60 | **hevc Main**, 60/1, 597프레임 | dropped 0 | 1 / 22% |
| 11 | x264 | 1920x1080 / 60 | h264 High, 60/1, 600프레임 | dropped 0 | 0 / 0% |
| 12 | x264 | 1280x720 / 30 | h264 High, 30/1, 300프레임 | dropped 0 | 0 / 0% |

- NVENC 정보: `NVENC version: 13.0 (compiled) / 13.0 (driver), CUDA driver version: 13.0, AV1 supported: false`
- 사용 가능 인코더(로그): `obs_nvenc_h264_tex`, `obs_nvenc_hevc_tex`, `obs_x264`, `ffmpeg_svt_av1`, `ffmpeg_aom_av1`(CPU AV1) / 오디오 `ffmpeg_aac`, `ffmpeg_opus` 등
- CPU·메모리 비교(run 13/14, 1080p60, 녹화 구간 평균, 20 논리 코어 기준 OBS 프로세스만): NVENC **CPU 1.1%, private 673MB** / x264 veryfast **CPU 2.6%, private 1,359MB**. ⚠ 테스트 패턴은 대부분 정지 화면이라 x264 부하가 실제 게임 화면보다 훨씬 낮게 측정됨 — 실사용 비교 아님
- 녹화 파일: `I:\test-media\recordings\` (총 약 70MB)

## 12. MediaMTX 단일 RTMP 송출 (실제 로컬 송출, 외부 플랫폼 아님)

서버 설정: `I:\devtools\mediamtx\config\local-rtmp.yml` (사본 `I:\test-media\harness\mediamtx-local-rtmp.yml`). OBS 서비스: `rtmp_custom`, 서버 `rtmp://127.0.0.1:1935/live`, 키 `bs-test-a`(가짜 테스트 키).

| 항목 | 결과 | 근거 |
|---|---|---|
| 송출 시작 | ✅ | `Connection to rtmp://127.0.0.1:1935/live (127.0.0.1) successful` |
| 서버 수신 | ✅ | MediaMTX `[path live/bs-test-a] stream is available and online, 2 tracks (H264, MPEG-4 Audio)` |
| 실제 데이터 수신 | ✅ | 송출 중 서버에서 ffmpeg로 5초 재수신 → `h264 1920x1080 + aac 48kHz`, 5.02초 디코딩 가능. API `tracks2`에 H264 High 4.2 |
| 송출 유지 | ✅ | 30초 1,779프레임(≈60fps), dropped 0, congestion 0 (run 05) |
| 정상 종료 | ✅ | `User stopped the stream`, 서버 `stream unpublished` |
| 서버 종료 시 오류 처리 | ✅ | 서버 프로세스 종료 → OBS 즉시 `Disconnected`, `Reconnecting in 2.00 → 2.94 → 4.32 seconds` (지수 백오프), 연결 실패 `-2` 로그 |
| 자동 재연결 | ✅ | 서버 재시작 후 `Connection ... successful`, 이후 25초 dropped 0. 재연결 후 서버 재수신도 정상 |

관찰: 재연결 시 OBS 출력의 `obs_output_get_total_frames`·`total_bytes`가 **0부터 다시 시작**(1,576 → 102). 멀티 송출 통계는 출력 객체 값만으로 누적하면 안 됨 → [06](06-multistream-design.md) §7 반영 대상.

## 13. OBS 실행 자원 (run 05, 1080p60, NVENC 녹화+송출 시나리오)

- OBS 프로세스 최대 작업 집합 약 **496MB**, private 약 680MB (CEF 하위 프로세스 제외)
- 녹화/송출 중 NVENC 세션 1개, GPU 인코더 사용률 14~18%
- 시스템 여유 RAM 3.9~4.1GB 유지

## 14. 디스크 사용량 변화

| 시점 | C: 여유 | I: 여유 |
|---|---|---|
| 2026-12-04 23:06 (Phase 1 시작) | 72.86GB | 265.11GB |
| 2026-12-05 14:38 (VS 설치 후) | 74.30GB | 237.59GB |
| 2026-12-05 15:10 (Phase 1 종료) | 74.02GB | 230.82GB |

- C: 여유 공간은 오히려 1.2GB 늘었다. 이 작업의 C: 사용(Windows SDK 1.68GB, VS Installer 0.17GB 등)보다 다른 프로그램 활동의 영향이 더 커서 드라이브 전체 수치로는 분리할 수 없다. **C: 25GB 기준에는 근접하지 않음.**
- I: 실측 사용(이 작업 폴더 합계): references 3.22GB(.deps 3.10GB), devtools 5.34GB(VS 4.50GB), build 2.90GB, caches 1.52GB, test-media 0.08GB → **약 13.1GB**. I: 여유 감소(34.3GB)에는 이 작업과 무관한 변화(약 21GB, VS 설치 전후 사이에 발생)가 포함됨.

## 15. 남은 문제 / 미검증

- 셰이더 캐시 공용 경로 사용(§9) — 삭제 여부 사용자 결정 필요
- 종료 시 `Number of memory leaks: 2`(run 04~05; run 03은 1). 원인 미분석(하네스 Lua 참조 또는 OBS 자체). Phase 2에서 자체 호스트로 재확인
- GUI 수동 확인 항목: 미리보기 화면, 클릭 장면 전환, 믹서 UI, 오디오 모니터링
- 마이크 입력: 장치 없음 → 미검증
- 웹캠·캡처보드·QSV·AMF·AV1 하드웨어: 장비 없음
