# 08. 로컬 개발 환경 조사와 구성 계획

> **2026-12-05 갱신 (Phase 1 실측)**: 아래 §2·§4는 Phase 0 시점(설치 전) 조사이다. 현재 설치 상태는 다음과 같다.
>
> | 도구 | 상태 | 위치 / 버전 |
> |---|---|---|
> | VS Build Tools 2026 | ✅ 설치 | `I:\devtools\VS\18\BuildTools`, 18.12.1, MSVC 14.44.35207(v143) + 14.52.37025(v145), ATL |
> | Windows SDK | ✅ 설치 | `C:\Program Files (x86)\Windows Kits\10`, 10.0.26100.0 (1.68GB, C:에 고정) |
> | CMake | ✅ portable | `I:\devtools\cmake-4.4.4\bin\cmake.exe` (PATH 미등록) |
> | MediaMTX | ✅ portable | `I:\devtools\mediamtx\v1.22.1`, 설정 `I:\devtools\mediamtx\config\local-rtmp.yml` |
> | FFmpeg(ffprobe, 검증용) | ✅ portable | `I:\devtools\ffmpeg\ffmpeg-n9.1-latest-win64-lgpl-9.1\bin` (LGPL 빌드, FFmpeg-Builds) |
> | OBS 33.0.3 소스 / 빌드 | ✅ | `I:\references\obs-studio` (f2aa9ce6) / `I:\build\obs-studio-33.0.3` |
>
> 실제 디스크: I: 약 13.1GB(references 3.22, devtools 5.34, build 2.90, caches 1.52, test-media 0.08), C: Windows SDK 1.68GB + VS Installer 0.17GB. Phase 0 추정치(I: 25~45GB, C: 5~10GB)보다 작았다.
> 추가 발견: 기본 마이크(입력 장치) 없음, `python` 명령은 Store 별칭(`py` 사용), cmd `NoDefaultCurrentDirectoryInExePath=1`.
> 상세: [12-phase1-execution-log.md](12-phase1-execution-log.md), 재현 절차: [13-windows-build-guide.md](13-windows-build-guide.md)

- 조사일: 2026-12-04
- 조사 방법: 읽기 전용 명령(PowerShell `Get-CimInstance`, `Get-Command`, 레지스트리 조회, 각 도구 `--version`). **설치·제거·환경변수 변경·관리자 권한 작업은 하지 않았다.**

## 1. 하드웨어 / OS

| 항목 | 결과 |
|---|---|
| OS | Windows 11 Home, 10.0.26300 (빌드 26300), 64-bit |
| CPU | 12th Gen Intel Core i7-12700K — 12코어 / 20스레드 (Intel 내장 그래픽 탑재 모델이나 OS에 비활성 상태: 비디오 컨트롤러 목록에 없음) |
| GPU | NVIDIA GeForce GTX 1060 3GB, 드라이버 582.28 (WMI 32.0.15.8228) |
| GPU 인코더 | NVENC 1엔진, H.264/HEVC, AV1 미지원 (NVIDIA 지원표) |
| 메모리 | 16 GB |
| PowerShell | Windows PowerShell 5.1 (PowerShell 7 미설치), 실행 정책 Bypass |
| Long Path | 활성(`LongPathsEnabled=1`) |
| WSL | 미설치 |
| WebView2 Runtime | 158.0.4370.45 설치됨 |
| OBS Studio (설치본) | 31.0.1 (`C:\Program Files\obs-studio`) — 참고·비교용, **변경 금지** |

### 디스크

| 드라이브 | 장치 | 종류 | 여유 | 비고 |
|---|---|---|---|---|
| C: | SHGP31-500GM | NVMe SSD | **74.1 GB** | OS, 이 저장소(OneDrive 폴더) |
| I: | GIGABYTE GP-GSM2NE3512GNTD | NVMe SSD | **265.1 GB** | **개발 작업 공간 1순위 후보** |
| H: | Seagate ST8000DM004 | SATA HDD | 6,061.7 GB | 대용량 보관용(빌드에는 느림) |
| E: / F: | WDC WD10EZEX | SATA HDD | 5.6 / 26.0 GB | 여유 부족 |
| D: | WDC WD10EZEX | — | 0.1 GB | 시스템 예약 |

## 2. 개발 도구 현황

| 도구 | 상태 | 버전 / 경로 | 필요성 |
|---|---|---|---|
| Git | ✅ 설치 | 2.45.1.windows.1 | 필수 |
| Visual Studio 2026 / Build Tools | ❌ 없음 (vswhere 없음, VS 디렉터리 없음) | — | **필수 (OBS 빌드: 18.7.0+)** |
| MSVC (`cl.exe`) | ❌ 없음 | — | 필수 |
| Windows SDK | ❌ 없음 (`Windows Kits` 디렉터리 없음) | — | 필수 (10.0.26100.0+) |
| CMake | ❌ 없음 | — | 필수 (4.2+, 위키 권장 4.4.4, 최신 4.5.1) |
| Ninja | ❌ 없음 | — | 선택 (OBS 프리셋은 VS generator 사용) |
| Qt | ❌ 없음 | — | OBS 빌드 시 obs-deps가 자동 다운로드. 별도 설치 불필요 |
| Python | ✅ py 런처 | 3.13(기본), 3.12, 3.10 | 보조 스크립트용 |
| `python` 명령 | ⚠ Microsoft Store 별칭(stub)에 연결됨 — 실행 시 실제 Python이 아님 | `...\WindowsApps\python.exe` | `py`를 사용하거나 별칭 해제(사용자 설정) |
| Node.js | ✅ nvm4w 관리 | v24.0.0, npm 11.3.0 | 웹 UI 선택 시 사용 |
| .NET | 런타임만 존재, SDK 없음 | — | 불필요(현재) |
| winget / Chocolatey | ✅ | winget v1.29.380 / choco 2.2.2 | 설치 수단 |
| LLVM / clang-format | ❌ | — | OBS 기여 시만 필요(VS 2026 18.7에 포함) |
| Rust | ❌ | — | Tauri 선택 시만 |
| VC++ 재배포 패키지 | 2008~2022(v14.51) 설치 | — | 실행용, 빌드 도구 아님 |

## 3. 발견된 위험 요소

1. **저장소 경로가 OneDrive 동기화 폴더 + 한글·공백 포함** (`%USERPROFILE%\OneDrive\바탕 화면\...\broadcast-studio`)
   - OneDrive는 빌드 중 생성되는 수만 개의 파일을 동기화하려 해 성능 저하·파일 잠금·충돌을 일으킬 수 있다.
   - 한글/공백 경로는 일부 C/C++ 빌드 스크립트·도구에서 문제를 일으키는 경우가 있다(💡 일반적 경험, 해당 도구별 확인 필요).
   - **권장**: 문서 저장소는 현재 위치 유지 가능. 그러나 **OBS 소스·빌드 산출물·_reference 대용량 소스·향후 C++ 빌드 디렉터리는 `I:\dev\` 같은 ASCII 경로**에 둔다. 장기적으로는 이 저장소 자체도 OneDrive 밖(예: `I:\dev\broadcast-studio`)으로 옮기는 것을 권장(소유자 결정).
2. C: 여유 74GB: Visual Studio 핵심 구성요소는 C:에 설치되는 부분이 있어 여유가 줄어든다(아래 §4).
3. GTX 1060 3GB: 개발·검증은 가능하나 VRAM이 작고 AV1 불가. 최신 GPU 호환성은 별도 장비 필요.
4. Intel 내장 GPU가 OS에 보이지 않음(BIOS 비활성 추정) → QSV 검증 불가. AMD AMF도 장비 없음.
5. 메모리 16GB: OBS 전체 빌드(병렬 컴파일) + VS + 브라우저 실행 시 빠듯할 수 있음(💡 추정).

## 4. 필요한 설치 항목 (Phase 1에서 승인 후 진행)

| 항목 | 필요 이유 | 구성요소 | 설치 방법 | 예상 디스크(💡 추정) | 위치 |
|---|---|---|---|---|---|
| Visual Studio 2026 Community (18.7+) 또는 Build Tools 2026 | C/C++ 컴파일러, 디버거, OBS 공식 요구 | "C++를 사용한 데스크톱 개발" 워크로드 + MSVC v145 + **v143 14.44 toolset(프리셋 지정 — 확인 필요)** + C++ ATL(x86/x64) + Windows 11 SDK 10.0.26100 이상 | 공식 설치 관리자(GUI) 또는 `winget` | 15~25 GB | 설치 관리자에서 설치 위치를 I:로 지정 가능하나 **공유 구성요소·SDK·캐시 일부는 C:에 설치됨** (C: 약 5~10GB 감소 예상, ❓ 실제 설치 시 확인) |
| CMake 4.4.x (위키 권장 4.4.4) | 빌드 설정 생성 | — | 공식 zip(설치 없이 압축 해제 → 사용자 PATH 또는 전체 경로 실행) | ~0.1 GB | I: 가능 |
| OBS 소스 33.0.3 (submodule 포함, shallow) | 원본 빌드 검증, libobs 획득 | `git clone --depth 1 --branch 33.0.3 --recurse-submodules --shallow-submodules` | git | 소스 ~0.3–0.5 GB (❓) | I:\dev\ |
| OBS 빌드 의존성 (자동) | obs-deps, Qt 6.11.1, CEF 7871 | CMake 설정 단계에서 자동 다운로드 | 자동 | ~2–4 GB (❓) | 빌드 트리 하위 `.deps` (I:) |
| OBS 빌드 산출물 | | RelWithDebInfo | | ~5–15 GB (❓ PDB 포함) | I: |
| MediaMTX v1.22.1 | 로컬 RTMP 테스트 서버 | 단일 실행 파일 | GitHub 릴리스 zip | <0.1 GB | I:\dev\tools |
| (선택) FFmpeg/ffprobe 정적 빌드 | 수신 스트림 검증·재생 | — | zip | ~0.2 GB | I:\dev\tools |

합계 추정: **I: 약 25~45 GB, C: 약 5~10 GB 감소.** (모두 추정치이며 Phase 1 실측으로 갱신)

### 기존 환경에 미치는 영향
- Visual Studio 설치는 VC++ 재배포 패키지·Windows SDK를 시스템 전역에 추가한다. 기존 Node(nvm4w)·Python·OBS 31.0.1 설치본에는 영향 없음(💡).
- OBS 빌드 결과는 `build_x64\rundir`에서 실행되며 설치본과 분리된다. 단 **설정 폴더(`%APPDATA%\obs-studio`)를 공유할 수 있으므로**, 빌드본 실행 시 portable 모드(❓ 33.0.3에서의 방법 확인 — `--portable` 인자 또는 `portable_mode.txt`)로 설치본 설정을 보호한다.
- 가상 카메라 설치 스크립트는 관리자 권한이 필요하므로 **실행하지 않는다.**
- 시스템 환경변수는 변경하지 않는다. CMake는 전체 경로 실행 또는 "Developer PowerShell for VS"에서 사용.

### 설치 후 검증 방법
```powershell
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -all -products * -format text
# Developer PowerShell for VS 2026 에서:
cl                      # 컴파일러 버전 출력
cmake --version         # 4.2 이상
Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\Include"   # 10.0.26100.x 존재
cmake --list-presets    # OBS 소스 디렉터리에서 windows-x64 표시
```

## 5. 권장 디렉터리 배치 (💡 제안)

```text
I:\dev\
├── broadcast-studio\          (장래 이전 시 이 저장소)
├── reference\                 _reference 대신 대용량 참고 소스 실제 위치 (선택)
│   ├── obs-studio-33.0.3\
│   └── ...
├── builds\obs-studio-33.0.3\  OBS 빌드 트리
└── tools\                     cmake, mediamtx, ffmpeg (portable)
```

`_reference/`는 저장소 안에 두되 Git 추적에서 제외한다([_reference/README.md](../_reference/README.md)). OneDrive 동기화 부담 때문에 **대용량 소스는 I:에 두고 `_reference`에는 위치 기록만** 하는 방식을 권장한다.
