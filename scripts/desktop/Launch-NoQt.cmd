@echo off
rem Experiment only: same as Launch.cmd but WITHOUT the QApplication.
rem Known result (Phase 4): hovering the tooltip box of the browser source
rem page crashes the program (obs-browser calls Qt with no QApplication).
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\launch.ps1"
