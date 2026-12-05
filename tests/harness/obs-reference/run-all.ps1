# Reproduces the Phase 1 reference results with the unmodified OBS build:
# full scenario, recording matrix, outage/reconnect, then verifies every
# recording with ffprobe/ffmpeg.
. "$PSScriptRoot\..\harness-env.ps1"
$runner = Join-Path $PSScriptRoot 'run-obs-test.ps1'

& $runner -Mode full -ObsProfile 'BS-1080p60-nvenc' -RunName 'ref-full-1080p60-nvenc' -WithServer
foreach ($p in 'BS-1080p30-nvenc', 'BS-720p60-nvenc', 'BS-720p30-nvenc', 'BS-1080p60-hevc', 'BS-1080p60-x264', 'BS-720p30-x264') {
	& $runner -Mode record -ObsProfile $p -RunName ('ref-record-' + $p.Substring(3)) -TimeoutS 90
}
& (Join-Path $PSScriptRoot 'run-outage-test.ps1') -RunName 'ref-outage-1080p60-nvenc'

# Verify recordings reported by each run's OBS log
Get-ChildItem (Join-Path $TestRoot 'runs') -Directory -Filter 'ref-*' | ForEach-Object {
	$log = Join-Path $_.FullName 'obs.log'
	if (-not (Test-Path $log)) { return }
	$line = Select-String -Path $log -Pattern 'recording stopped, file=' | Select-Object -Last 1
	if (-not $line) { return }
	$file = $line.Line -replace '.*file=', ''
	"== $($_.Name)"
	if ($_.Name -like '*full*') {
		# tone: full volume 0-6 s, 0.25 volume 6-9 s, muted 9-12 s
		& (Join-Path $HarnessRoot 'verify-recording.ps1') -File $file -AudioWindows '1:4', '6.5:2', '9.5:2'
	} else {
		& (Join-Path $HarnessRoot 'verify-recording.ps1') -File $file
	}
}
