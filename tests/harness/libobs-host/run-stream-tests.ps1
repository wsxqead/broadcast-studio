# Single-output RTMP tests for libobs-host against the localhost MediaMTX server.
#   stream      : 30 s stream, pulled back from the server and decoded
#   outage      : server killed at ~20 s, restarted at ~35 s -> auto reconnect, pulled again
#   stop-recon  : server killed and not restarted -> host stops while Reconnecting
#   blackhole   : server replaced by a listener that never answers -> stop during a hung reconnect
#   stream-fail : no server at all -> start must fail and clean up
# Usage: run-stream-tests.ps1 -Runtime <staged runtime> [-Only stream,outage,...]
param(
	[Parameter(Mandatory)] [string] $Runtime,
	[string[]] $Only = @('stream', 'outage', 'stop-recon', 'blackhole', 'stream-fail')
)
. "$PSScriptRoot\..\harness-env.ps1"
$runHost = Join-Path $PSScriptRoot 'run-host.ps1'
$runs = Join-Path $TestRoot 'host-runs'
$streamUrl = 'rtmp://127.0.0.1:1935/live/bs-host-a'

function Start-HostJob([string]$name, [string[]]$hostArgs) {
	Start-Job -ScriptBlock { param($s, $r, $n, $a) & $s -Runtime $r -Name $n -HostArgs $a -Quiet } -ArgumentList $runHost, $Runtime, $name, $hostArgs
}
function Pull([string]$name) {
	$flv = Join-Path $runs "$name.flv"
	& $Ffmpeg -hide_banner -loglevel error -y -rw_timeout 5000000 -i $streamUrl -t 5 -c copy $flv
	$probe = & $Ffprobe -v error -show_entries stream=codec_name,width,height,sample_rate:format=duration -of compact=p=0 $flv 2>$null
	# Separate real decoder errors from timestamp warnings. -enc_time_base:v demux
	# keeps FLV's ms timestamps: with the default 1/fps time base ffmpeg itself
	# rounds 16/17 ms steps onto one tick and warns although the packets are in
	# order (Phase 4.1 analysis, docs/25).
	$lines = @(& $Ffmpeg -hide_banner -v error -i $flv -enc_time_base:v demux -f null NUL 2>&1 | ForEach-Object { "$_" })
	$tsWarnings = @($lines | Where-Object { $_ -match 'non monotonically increasing dts' }).Count
	$decodeErrors = $lines.Count - $tsWarnings
	$frames = & $Ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of default=nw=1:nk=1 $flv
	"pull ${name}: $($probe -join ' ; ') decoded_video_frames=$frames decode_errors=$decodeErrors dts_warnings=$tsWarnings"
}
function Show([string]$name, [string]$pattern) {
	Get-Content (Join-Path $runs "$name.log") | Select-String -Pattern $pattern | ForEach-Object { '  ' + $_.Line.Substring($_.Line.IndexOf(' ') + 1) }
}
$statePattern = 'state stream|signal stream|obs_output_stop|outage scenario|stream-fail iteration|RESULT|bytes_total'

if ($Only -contains 'stream') {
	$srv = Start-TestServer
	$job = Start-HostJob 'stream' @('--scenario', 'stream', '--duration', '30')
	Start-Sleep -Seconds 12
	Pull 'stream-pull'
	Receive-Job (Wait-Job $job); Remove-Job $job
	Stop-Process -Id $srv.Id
	Show 'stream' $statePattern
}

if ($Only -contains 'outage') {
	$srv = Start-TestServer
	$job = Start-HostJob 'outage' @('--scenario', 'outage', '--duration', '60')
	Start-Sleep -Seconds 12; Pull 'outage-pull-before'
	Start-Sleep -Seconds 8; Stop-Process -Id $srv.Id; "server stopped at ~20 s"
	Start-Sleep -Seconds 15; $srv = Start-TestServer; "server restarted at ~35 s"
	Start-Sleep -Seconds 10; Pull 'outage-pull-after'
	Receive-Job (Wait-Job $job); Remove-Job $job
	Stop-Process -Id $srv.Id
	Show 'outage' $statePattern
}

if ($Only -contains 'stop-recon') {
	$srv = Start-TestServer
	$job = Start-HostJob 'stop-recon' @('--scenario', 'outage', '--duration', '60', '--stop-after-reconnecting', '5')
	Start-Sleep -Seconds 15; Stop-Process -Id $srv.Id; "server stopped at ~15 s (not restarted)"
	Receive-Job (Wait-Job $job); Remove-Job $job
	Show 'stop-recon' $statePattern
}

if ($Only -contains 'blackhole') {
	$srv = Start-TestServer
	$job = Start-HostJob 'blackhole' @('--scenario', 'outage', '--duration', '90', '--stop-after-reconnecting', '8')
	Start-Sleep -Seconds 15; Stop-Process -Id $srv.Id; "server stopped at ~15 s"
	$bh = Start-Process -FilePath 'py' -ArgumentList '-I', (Join-Path $PSScriptRoot 'blackhole-server.py'), '1935', '60' -PassThru -WindowStyle Hidden
	"blackhole listener started (accepts, never answers)"
	Receive-Job (Wait-Job $job); Remove-Job $job
	& taskkill.exe /PID $bh.Id /T /F 2>&1 | Out-Null # py launcher + python child
	Show 'blackhole' $statePattern
}

if ($Only -contains 'stream-fail') {
	& $runHost -Runtime $Runtime -Name 'stream-fail' -HostArgs @('--scenario', 'stream-fail', '--repeat', '3') -Quiet
	Show 'stream-fail' $statePattern
}
