@echo off
rem Plays what a local test server receives, with ffplay (read-only).
setlocal
set "T=%~1"
if "%T%"=="" set /p "T=Target to watch (A, B or C): "
if /i "%T%"=="A" set "PORT=1935"
if /i "%T%"=="B" set "PORT=1936"
if /i "%T%"=="C" set "PORT=1937"
if not defined PORT (
  echo unknown target "%T%"
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\servers.ps1" watch %T% %PORT%
