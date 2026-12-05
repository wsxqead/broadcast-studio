@echo off
rem broadcast-studio preview (Phase 3.1 development build, not a product)
rem Opens the self-built libobs host with a moving test pattern.
rem No OBS Studio, no streaming, no recording. Close the window to exit.
setlocal
set "ROOT=%~dp0"
if not exist "%ROOT%logs" mkdir "%ROOT%logs"
cd /d "%ROOT%runtime\bin\64bit" || goto :missing
echo.
echo  broadcast-studio preview - close the preview window to exit.
echo  Log: %ROOT%logs\preview.log
echo.
"%ROOT%runtime\bin\64bit\libobs-host.exe" --scenario view --width 1920 --height 1080 --fps 60 --assets "%ROOT%assets" --log "%ROOT%logs\preview.log"
set "CODE=%ERRORLEVEL%"
echo.
findstr /c:"RESULT" "%ROOT%logs\preview.log"
echo  exit code %CODE% (0 = clean shutdown)
pause
exit /b %CODE%
:missing
echo runtime folder not found: %ROOT%runtime\bin\64bit
pause
exit /b 1
