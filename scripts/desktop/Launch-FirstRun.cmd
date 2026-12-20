@echo off
rem First-run experience (Phase 14): a clean, separate data folder next to this file (first-run-data) so the
rem welcome screen, setup wizard and feature guide appear exactly as for a new user. Your real settings are not
rem touched. Delete the first-run-data folder to see it again. No test servers, nothing is streamed.
start "" "%~dp0runtime\bin\64bit\broadcast-studio-desktop.exe" --qt --first-run --data-dir "%~dp0first-run-data"
