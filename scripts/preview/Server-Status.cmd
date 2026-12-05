@echo off
rem Shows what each local test server is receiving (MediaMTX API on 127.0.0.1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\servers.ps1" status
pause
