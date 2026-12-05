@echo off
rem broadcast-studio multistream test (Phase 3.1 development build, not a product)
rem 1) starts three local MediaMTX test servers (127.0.0.1 only, RTMP 1935/1936/1937)
rem 2) starts the self-built multistream host with a preview window and a control panel
rem Nothing is streamed until you press a Start button or type "start A".
rem No external platform is contacted; the stream keys are fake test keys.
setlocal
set "ROOT=%~dp0"
if not exist "%ROOT%logs" mkdir "%ROOT%logs"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\servers.ps1" start
if errorlevel 1 (
  echo Test servers could not be started. See the messages above.
  pause
  exit /b 1
)
cd /d "%ROOT%runtime\bin\64bit" || exit /b 1
echo.
echo  ================================================================
echo   Control: use the "multistream control (test)" window buttons,
echo   or type here:  start A ^| stop A ^| start-all ^| stop-all ^| status ^| quit
echo   (targets A, B, C). Close the preview or control window to exit.
echo   Watch what a server receives: Watch-Stream.cmd
echo  ================================================================
echo.
"%ROOT%runtime\bin\64bit\multistream-host.exe" --scenario interactive --preview --panel --assets "%ROOT%assets" --log "%ROOT%logs\multistream.log"
set "CODE=%ERRORLEVEL%"
echo.
findstr /c:"RESULT" /c:"teardown done" "%ROOT%logs\multistream.log"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\servers.ps1" stop
echo  exit code %CODE% (0 = clean shutdown)
pause
exit /b %CODE%
