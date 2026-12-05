# Shared helpers for multistream-host tests. Dot-source after harness-env.ps1:
#   . "$PSScriptRoot\..\harness-env.ps1"; . "$PSScriptRoot\ms-common.ps1"
# Servers: index 0/1/2 -> RTMP 127.0.0.1:1935/1936/1937 (A/B/C). Keys are
# fake test keys "bs-ms-<id>"; MediaMTX publishes them as path live/bs-ms-<id>.

$MsRuns = Join-Path $TestRoot 'ms-runs'
New-Item -ItemType Directory -Force $MsRuns | Out-Null
$RunHost = Join-Path $HarnessRoot 'libobs-host\run-host.ps1'

function Start-Servers([int[]]$Indexes) {
	$procs = @{}
	foreach ($i in $Indexes) { $procs[$i] = Start-TestServer -Index $i }
	return $procs
}

function Stop-Servers($procs) {
	foreach ($p in $procs.Values) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -ErrorAction SilentlyContinue } }
}

# Runs multistream-host in a background job; returns the job.
function Start-MsHost([string]$Runtime, [string]$Name, [string[]]$HostArgs, [int]$TimeoutS = 300) {
	# Remove the previous run's log first: otherwise Wait-Ready can match its
	# old "READY" line before the new host truncates the file (Phase 3.1: the
	# fault was injected before A connected and A hit the blackhole).
	Remove-Item (Get-HostLog $Name) -ErrorAction SilentlyContinue
	Start-Job -ScriptBlock {
		param($runHost, $rt, $n, $a, $t)
		& $runHost -Runtime $rt -Name $n -HostArgs $a -ExeName 'multistream-host.exe' -TimeoutS $t -Quiet
	} -ArgumentList $RunHost, $Runtime, $Name, $HostArgs, $TimeoutS
}

function Get-HostLog([string]$Name) { Join-Path $TestRoot "host-runs\$Name.log" }

# Waits until the host logs "READY <what>" (the point where the script injects a fault).
function Wait-Ready([string]$Name, [string]$What, [int]$TimeoutS = 60) {
	$log = Get-HostLog $Name
	$sw = [Diagnostics.Stopwatch]::StartNew()
	while ($sw.Elapsed.TotalSeconds -lt $TimeoutS) {
		if ((Test-Path $log) -and (Select-String -Path $log -Pattern "\[HOST\] READY $What" -Quiet)) { return $true }
		Start-Sleep -Milliseconds 300
	}
	Write-Warning "READY $What not seen within $TimeoutS s"
	return $false
}

function Wait-LogLine([string]$Name, [string]$Pattern, [int]$TimeoutS = 60) {
	$log = Get-HostLog $Name
	$sw = [Diagnostics.Stopwatch]::StartNew()
	while ($sw.Elapsed.TotalSeconds -lt $TimeoutS) {
		if ((Test-Path $log) -and (Select-String -Path $log -Pattern $Pattern -Quiet)) { return $true }
		Start-Sleep -Milliseconds 300
	}
	return $false
}

# MediaMTX marks a path "available" only after the first keyframe/track info
# (about 2-3 s after the publisher connects); a reader that comes earlier is
# rejected ("no stream is available"). Wait for the API to report it online.
function Wait-PathOnline([int]$Index, [string]$Id, [int]$TimeoutS = 15) {
	$sw = [Diagnostics.Stopwatch]::StartNew()
	while ($sw.Elapsed.TotalSeconds -lt $TimeoutS) {
		try {
			$r = Invoke-RestMethod -Uri "http://127.0.0.1:$(9997 - 10 * $Index)/v3/paths/get/live/bs-ms-$Id" -TimeoutSec 2
			if ($r.online) { return $true }
		} catch { }
		Start-Sleep -Milliseconds 300
	}
	return $false
}

# Pulls destination <id> from server <index> for <seconds> into a FLV (background process).
function Start-Pull([string]$Tag, [int]$Index, [string]$Id, [int]$Seconds) {
	if (-not (Wait-PathOnline $Index $Id)) { Write-Warning "path live/bs-ms-$Id on server $Index not online" }
	$flv = Join-Path $MsRuns "$Tag.flv"
	$url = "rtmp://127.0.0.1:$(1935 + $Index)/live/bs-ms-$Id"
	$p = Start-Process -FilePath $Ffmpeg -ArgumentList '-hide_banner', '-loglevel', 'error', '-y', '-rw_timeout', '10000000', '-i', $url, '-t', "$Seconds", '-c', 'copy', "`"$flv`"" -PassThru -WindowStyle Hidden -RedirectStandardError (Join-Path $MsRuns "$Tag.pull-err.txt")
	return [pscustomobject]@{ Tag = $Tag; File = $flv; Process = $p }
}

# Continuity + decode check of a finished pull.
function Test-Pull($pull, [int]$WaitS = 120) {
	if (-not $pull.Process.WaitForExit($WaitS * 1000)) { Stop-Process -Id $pull.Process.Id -Force; "pull $($pull.Tag): TIMEOUT" ; return }
	if (-not (Test-Path $pull.File)) { "pull $($pull.Tag): no file (exit $($pull.Process.ExitCode))"; return }
	$json = & py -I (Join-Path $PSScriptRoot 'analyze-flv.py') $Ffprobe $pull.File 500 | ConvertFrom-Json
	# -enc_time_base:v demux: keep FLV's millisecond timestamps. With the default
	# (1/fps) ffmpeg rounds 16/17 ms steps onto the same frame tick when the stream
	# starts near a rounding boundary and prints "non monotonically increasing dts"
	# although the received packets are in order (Phase 4.1 analysis, docs/25).
	$lines = @(& $Ffmpeg -hide_banner -v error -i $pull.File -enc_time_base:v demux -f null NUL 2>&1 | ForEach-Object { "$_" })
	$dts = @($lines | Where-Object { $_ -match 'non monotonically increasing dts' }).Count
	$parts = foreach ($s in $json.streams) { "$($s.type):$($s.codec) $($s.size) pkts=$($s.packets) span=$($s.span_s)s max_gap=$($s.max_gap_ms)ms gaps>500ms=$($s.gaps_over_threshold)" }
	"pull $($pull.Tag): $($parts -join ' | ') decode_errors=$($lines.Count - $dts) dts_warnings=$dts"
}

# Bytes received for a path, from the server's API (index 0 -> 9997, 1 -> 9987, 2 -> 9977).
function Get-ServerBytes([int]$Index, [string]$Id) {
	try {
		$r = Invoke-RestMethod -Uri "http://127.0.0.1:$(9997 - 10 * $Index)/v3/paths/get/live/bs-ms-$Id" -TimeoutSec 3
		return [int64]$r.bytesReceived
	} catch { return -1 }
}

function Show-HostLog([string]$Name, [string]$Pattern) {
	Get-Content (Get-HostLog $Name) | Select-String -Pattern $Pattern | ForEach-Object { '  ' + $_.Line.Substring($_.Line.IndexOf(' ') + 1) }
}

function Start-Blackhole([int]$Port, [int]$LifetimeS) {
	Start-Process -FilePath 'py' -ArgumentList '-I', (Join-Path $HarnessRoot 'libobs-host\blackhole-server.py'), "$Port", "$LifetimeS" -PassThru -WindowStyle Hidden
}

function Start-StallProxy([int]$Listen, [int]$Target, [double]$StallAfter, [double]$StallFor, [int]$LifetimeS) {
	Start-Process -FilePath 'py' -ArgumentList '-I', (Join-Path $PSScriptRoot 'tcp-stall-proxy.py'), "$Listen", "$Target", "$StallAfter", "$StallFor", "$LifetimeS" -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $MsRuns 'stall-proxy.out.txt')
}

# Stops a helper started through the 'py' launcher together with its child
# python.exe. Stop-Process on the launcher alone leaves python running (found
# in Phase 3.1: a leftover blackhole kept port 1935 with SO_REUSEADDR and
# captured the next test's connection).
function Stop-Tree($p) {
	if ($p) { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null }
}
