@echo off
rem Development build of the desktop app (Phase 4). Starts the local test
rem servers (127.0.0.1 only) and the program; stops the servers when the
rem program closes. Nothing is streamed until you press a Start button.
rem --qt: minimal QApplication, required by obs-browser tooltips (Phase 4 result).
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\launch.ps1" -AppArgs "--qt"
