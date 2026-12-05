@echo off
rem Stops only the MediaMTX test servers that Launch-Multistream.cmd started
rem (process ids recorded in servers\pids.txt). Other programs are not touched.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\servers.ps1" stop
pause
