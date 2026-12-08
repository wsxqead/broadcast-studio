# Generates the audio sync test clip (Phase 5.4, docs/29 §7): 3 s loop, black
# 1280x720 60 fps video with a white flash at 0.5-0.6 s and a 2 kHz beep at the
# same moment (silence otherwise). Synthetic, non-sensitive (ffmpeg lavfi).
# Output: $TestRoot\assets\sync-flash.mkv (MPEG-4 Part 2 + AAC: encoders of the LGPL ffmpeg build).
# The audioTest scenario adds it as a media source, sets a sync offset, and
# the recording is measured: flash (video luma) -> beep (silencedetect).
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'harness-env.ps1')
$out = Join-Path $TestRoot 'assets\sync-flash.mkv'
New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
$ffmpeg = Join-Path $env:BS_FFMPEG_BIN 'ffmpeg.exe'
& $ffmpeg -hide_banner -v error -y `
	-f lavfi -i 'color=c=black:s=1280x720:r=60:d=3' `
	-f lavfi -i 'sine=frequency=2000:sample_rate=48000:duration=3' `
	-filter_complex "[0:v]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='between(t,0.5,0.6)'[v];[1:a]volume=volume=0:enable='not(between(t,0.5,0.6))',aformat=channel_layouts=stereo[a]" `
	-map '[v]' -map '[a]' -c:v mpeg4 -q:v 3 -g 30 -c:a aac -b:a 128k $out
if ($LASTEXITCODE -ne 0) { throw 'ffmpeg failed' }
"sync clip: $out"
