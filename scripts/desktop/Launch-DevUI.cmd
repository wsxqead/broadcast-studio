@echo off
rem UI development: loads the UI from the Vite dev server instead of the
rem built files, so UI edits appear without rebuilding the native host.
rem First run in the repository:  cd apps\desktop\ui  then  npm run dev
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\launch.ps1" -AppArgs "--qt --dev-url http://127.0.0.1:5173/"
