# _reference — 참고 소스 확보 정책

이 디렉터리는 **참고 전용**이다. 제품 소스와 섞지 않는다.

## 규칙

1. 이 `README.md`만 Git으로 추적한다(`.gitignore`: `/_reference/*`, `!/_reference/README.md`).
2. 참고 소스는 **수정하지 않는다.** LICENSE·저작권 표시를 보존한다.
3. 참고 소스의 코드를 제품 코드로 복사하지 않는다. 필요하면 라이선스 검토 후 결정 기록([docs/11-decision-log.md](../docs/11-decision-log.md))을 남긴다.
4. 다운로드 전 크기와 디스크 여유를 확인하고, 대용량은 사전 승인 후 받는다.
5. 특정 태그/commit 기준으로 받고, 아래 표에 기록한다.
6. 이 저장소는 OneDrive 동기화 폴더 안에 있으므로, **대용량 소스는 `I:\dev\reference\`에 두고 여기에는 위치만 기록**하는 것을 기본으로 한다. 작은 저장소는 여기에 둬도 된다.

## 확보 계획 (Phase 0 시점: 아무것도 받지 않음)

조사일 2026-12-04. 크기의 "GitHub 보고값"은 압축 Git 이력 크기이며 실제 작업 트리 크기와 다르다.

| 이름 | 저장소 | 기준 | Commit | 라이선스 | GitHub 보고 크기 | 확보 방법 (제안) | 위치 (제안) | 상태 |
|---|---|---|---|---|---|---|---|---|
| obs-studio | https://github.com/obsproject/obs-studio | 태그 `33.0.3` | `f2aa9ce69caa7239ef26660b5889de4f53d9880e` | GPL-2.0-or-later | ~84 MB | `git clone --depth 1 --branch 33.0.3 --recurse-submodules --shallow-submodules` (Phase 1 빌드 겸용) 또는 릴리스 `OBS-Studio-33.0.3-Sources.tar.gz`(16.7MB, 읽기 전용 참고 시) | `I:\dev\reference\obs-studio-33.0.3` | 미확보 |
| obs-browser | https://github.com/obsproject/obs-browser | OBS 33.0.3 submodule | `08a0ada1d77b7003735823ff07cf1be1fb427ac1` | GPL-2.0 | ~1 MB | obs-studio submodule로 함께 확보 | (obs-studio 하위 `plugins/obs-browser`) | 미확보 |
| obs-multi-rtmp | https://github.com/sorayuki/obs-multi-rtmp | 태그 `0.7.4.5` | `a26d9b02101ce4238bf8f10b5ae6231e7d6c15bc` | GPL-2.0 | ~1.5 MB | `git clone --depth 1 --branch 0.7.4.5` | `_reference/obs-multi-rtmp` | 미확보 |
| obs-branch-output | https://github.com/OPENSPHERE-Inc/branch-output | 태그 `1.0.13` | `f54e1f88bc874a38d65c454256503a3ecb77a03d` | GPL-2.0 | ~3.2 MB | `git clone --depth 1 --branch 1.0.13` | `_reference/obs-branch-output` | 미확보 |

받지 않기로 한 것(현 단계):
- OBS 전체 Git 이력: upstream 변경 추적이 필요해질 때까지 불필요.
- obs-deps / Qt / CEF 바이너리: OBS 빌드 시 자동 다운로드되므로 별도 확보하지 않음.
- FFmpeg / GStreamer 소스(각 수백 MB): C안을 택하지 않는 한 불필요.
- Streamlabs Desktop / obs-studio-node: D안 구조 확인이 필요해지면(Phase 4 PoC 전) 검토.

## 확보 후 기록 방법

확보 시 위 표의 `상태`를 `확보 (YYYY-MM-DD, 실제 디스크 사용량)`로 갱신하고, `git -C <경로> rev-parse HEAD` 결과가 표의 commit과 같은지 확인한다.
