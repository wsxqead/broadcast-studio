# Independent check of a recording with ffprobe/ffmpeg (no OBS involved).
# Prints codec, size, frame rate, frame count, duration, decodes the whole
# file, and optionally measures audio level per time window.
# Usage: verify-recording.ps1 -File rec.mp4 [-AudioWindows '1:4','6.5:2','9.5:2'] [-FramePng out.png -FrameAt 3]
param(
	[Parameter(Mandatory)] [string] $File,
	[string[]] $AudioWindows = @(),
	[string] $FramePng = '',
	[double] $FrameAt = 3
)
. "$PSScriptRoot\harness-env.ps1"

if (-not (Test-Path -LiteralPath $File)) { throw "Recording not found: $File" }

$v = & $Ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,profile,width,height,avg_frame_rate,nb_frames,bit_rate -of compact=p=0 $File
$a = & $Ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,sample_rate,channels -of compact=p=0 $File
$d = & $Ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 $File
"video: $v"
"audio: $a"
"duration_s: $d"

# Full decode: any decoding error is printed by ffmpeg at error level
$decodeErrors = & $Ffmpeg -hide_banner -v error -i $File -f null NUL 2>&1
"full_decode_errors: $(@($decodeErrors).Count)"
$decodeErrors | Select-Object -First 5 | ForEach-Object { "  $_" }

foreach ($w in $AudioWindows) {
	$ss, $t = $w -split ':'
	$lv = & $Ffmpeg -hide_banner -nostats -ss $ss -t $t -i $File -vn -af volumedetect -f null NUL 2>&1 | Select-String 'mean_volume|max_volume'
	"audio_window ss=$ss t=${t}: " + (($lv | ForEach-Object { $_.Line -replace '.*\] ', '' }) -join ' | ')
}

if ($FramePng) {
	& $Ffmpeg -hide_banner -loglevel error -y -ss $FrameAt -i $File -frames:v 1 -vf scale=960:-1 $FramePng
	"frame_png: $FramePng exists=$(Test-Path $FramePng)"
}
