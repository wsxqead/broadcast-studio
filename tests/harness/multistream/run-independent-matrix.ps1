# Which per-destination video settings actually reach the server?
# A is always 1080p60 NVENC (canvas size/fps). B varies (NVENC uses GPU scaling unless --b-cpu-scale); the stream B sends is
# pulled back from server B and its decoded frame size and frame rate checked.
param([Parameter(Mandatory)] [string] $Runtime, [int] $Seconds = 20)
. "$PSScriptRoot\..\harness-env.ps1"
. "$PSScriptRoot\ms-common.ps1"

$variants = @(
	@{ tag = 'nvenc-720p60-cpuscale';  args = @('--b-width', '1280', '--b-height', '720', '--b-divisor', '1', '--b-cpu-scale') },
	@{ tag = 'nvenc-1080p30';          args = @('--b-width', '1920', '--b-height', '1080', '--b-divisor', '2') },
	@{ tag = 'nvenc-720p30-cpuscale';  args = @('--b-width', '1280', '--b-height', '720', '--b-divisor', '2', '--b-cpu-scale') },
	@{ tag = 'nvenc-720p60-gpuscale';  args = @('--b-width', '1280', '--b-height', '720', '--b-divisor', '1') },
	@{ tag = 'nvenc-720p30-gpuscale';  args = @('--b-width', '1280', '--b-height', '720', '--b-divisor', '2') },
	@{ tag = 'x264-720p30-cpuscale';   args = @('--b-kind', 'x264', '--b-width', '1280', '--b-height', '720', '--b-divisor', '2') }
)
foreach ($v in $variants) {
	$srv = Start-Servers 0, 1
	$name = "ms-indep-$($v.tag)"
	$job = Start-MsHost $Runtime $name (@('--scenario', 'independent', '--duration', "$($Seconds + 12)") + $v.args)
	if (Wait-Ready $name 'independent') {
		$pb = Start-Pull "indep-$($v.tag)-B" 1 'B' $Seconds
		$null = $pb.Process.WaitForExit(($Seconds + 30) * 1000)
		$frame = & $Ffprobe -v error -select_streams v:0 -read_intervals '%+#1' -show_entries frame=width,height -of csv=p=0 $pb.File | Select-Object -First 1
		$count = & $Ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=nb_read_frames -of default=nw=1:nk=1 $pb.File
		$span = (& py -I (Join-Path $PSScriptRoot 'analyze-flv.py') $Ffprobe $pb.File 500 | ConvertFrom-Json).streams | Where-Object type -eq 'video' | Select-Object -First 1
		$dur = [double]$span.span_s; $fps = if ($dur -gt 0) { [math]::Round(([double]$span.packets - 1) / $dur, 1) } else { 0 }
		"{0,-24} decoded frame size={1} frames={2} duration={3:N1}s => {4} fps" -f $v.tag, $frame, $count, [double]$dur, $fps
	}
	$line = Receive-Job (Wait-Job $job); Remove-Job $job
	"  " + ($line | Select-Object -Last 1)
	Show-HostLog $name 'falling back|GPU scal|scaling|Cannot set|INDEPENDENT A'
	Stop-Servers $srv
}
