# Copy this file to local.env.ps1 (git-ignored) and set paths for your PC.
# Paths must be outside OneDrive and contain no spaces or non-ASCII characters.

# OBS build output (the RelWithDebInfo rundir that contains bin\64bit\obs64.exe)
$env:BS_OBS_RUNDIR = 'D:\build\obs-studio-33.0.3\rundir\RelWithDebInfo'

# Writable folder for generated assets, recordings, logs and run results
$env:BS_TEST_ROOT = 'D:\test-media'

# MediaMTX executable (localhost-only test server)
$env:BS_MEDIAMTX_EXE = 'D:\devtools\mediamtx\v1.22.1\mediamtx.exe'

# Folder that contains ffmpeg.exe and ffprobe.exe
$env:BS_FFMPEG_BIN = 'D:\devtools\ffmpeg\bin'
