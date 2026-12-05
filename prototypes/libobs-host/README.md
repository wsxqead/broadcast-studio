# libobs-host (Phase 2 기술 검증용 프로토타입)

> **제품 코드가 아니다.** OBS Studio UI(`obs64.exe`) 없이 자체 C++ 프로그램에서 libobs를 직접 초기화·제어할 수 있는지 검증하기 위한 PoC다. 검증 결과는 [docs/16-phase2-execution-log.md](../../docs/16-phase2-execution-log.md), 코드 해설은 [docs/17-libobs-host-guide.md](../../docs/17-libobs-host-guide.md).

## 무엇을 하는가

콘솔 프로그램 하나가 시나리오 이름을 받아 다음을 수행하고, 결과를 `[HOST]` 접두어 로그로 남긴다.

| 시나리오 | 내용 |
|---|---|
| `init` | libobs 초기화 → core 모듈 로드(허용 목록) → 소스/인코더/출력 타입 열거 → 종료 |
| `preview` | Win32 창 + `obs_display` 미리보기, 크기 변경·최소화·복원, 장면 전환, 아이템 조작, 화면 캡처(BMP) |
| `record` | 테스트 장면 + 톤 → NVENC/HEVC/x264 + AAC → `mp4_output` 녹화 (볼륨 0.25·음소거 단계 포함), `--repeat` 반복 |
| `stream` | `rtmp_custom` + `rtmp_output`으로 localhost MediaMTX 송출, `--repeat` 반복 |
| `outage` | 송출 중 서버 장애 관찰(재연결), `--stop-after-reconnecting N`으로 재연결 중 정지 |
| `stream-fail` | 서버 없이 송출 → 실패 상태와 자원 정리 확인 |
| `scene-churn` | 장면·소스 생성/해제 반복 |
| `view` | 움직이는 테스트 패턴 미리보기 창을 사용자가 닫을 때까지 유지(송출·녹화 없음). 미리보기 폴더의 `Launch.cmd`가 사용 (Phase 3.1) |

## 빌드

선행 조건: [docs/13-windows-build-guide.md](../../docs/13-windows-build-guide.md)의 VS Build Tools 2026(v143 14.44), CMake 4.4.x, OBS 33.0.3 빌드 트리.

```powershell
# 1) 저장소 루트에서 로컬 프리셋 준비 (최초 1회)
Copy-Item CMakeUserPresets.example.json CMakeUserPresets.json   # OBS 경로와 빌드 폴더를 편집

# 2) 빌드 + 런타임 배치
.\scripts\build-host.ps1 -Cmake <cmake.exe> -ObsRundir <OBS빌드>\rundir\RelWithDebInfo -RuntimeDest <런타임 폴더>
```

- 빌드 결과: `<binaryDir>\prototypes\libobs-host\RelWithDebInfo\libobs-host.exe`
- OBS와 같은 toolset(v143 14.44)과 같은 CRT(`/MD`)를 쓴다. Debug 구성으로 빌드해도 `/MD`를 유지한다(OBS 바이너리는 RelWithDebInfo + `/MD`이므로 `/MDd`를 섞지 않기 위해).
- 경로는 `CMakeUserPresets.json`(git 제외)에만 둔다. 공통 파일에는 개인 경로가 없다.

### 런타임 배치가 필요한 이유

libobs는 **작업 디렉터리 기준 상대 경로**로 `..\..\data\libobs`(셰이더)와 `..\..\core\<모듈>\`(플러그인)을 찾는다. 그래서 실행 파일은 `<런타임>\bin\64bit\`에 있어야 하고, 그 폴더를 작업 디렉터리로 실행해야 한다.

| 스크립트 | 결과 |
|---|---|
| `scripts/stage-host-runtime.ps1 -RuntimeProfile full` | OBS rundir 전체(obs64.exe 제외) ≈ 858 MB |
| `scripts/stage-host-runtime.ps1 -RuntimeProfile no-qt` | Qt DLL 제외 ≈ 828 MB (obs-browser는 로드 실패) |
| `scripts/stage-minimal-runtime.ps1` | 실측 기반 최소 구성, Qt·브라우저 없음 ≈ 202 MB |

## 실행

```powershell
cd <런타임>\bin\64bit
.\libobs-host.exe --scenario init --log D:\test-media\host-runs\init.log
.\libobs-host.exe --scenario preview --interactive --assets D:/test-media/assets   # 창을 닫으면 종료
.\libobs-host.exe --scenario record --width 1920 --height 1080 --fps 60 --encoder nvenc --out D:/test-media/rec.mp4 --assets D:/test-media/assets
```

주요 옵션: `--assets <dir>`(test-pattern.png, tone-1khz.wav, browser-test.html), `--browser`(브라우저 소스 추가), `--capture`(디스플레이·윈도우 캡처 장면), `--encoder nvenc|hevc|x264`, `--repeat N`, `--modules a,b,c|all`(core 모듈 허용 목록), `--server`/`--key`(로컬 테스트 서버, 가짜 키), `--screenshot-prefix <path>`.

테스트 스크립트를 쓰는 편이 쉽다: [tests/harness/README.md](../../tests/harness/README.md).

## 유지할 것 / 버릴 것

[docs/17-libobs-host-guide.md](../../docs/17-libobs-host-guide.md) §8 참고. 요약: 초기화 순서·모듈 허용 목록·종료 순서·이벤트 큐·작업 스레드 정지·장면 제거 규칙은 제품 엔진 계층으로 옮길 지식이고, 시나리오 러너·고정 테스트 장면·BMP 캡처·명령행 파서는 폐기 대상이다.
