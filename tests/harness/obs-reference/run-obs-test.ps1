# Run the unmodified OBS 33.0.3 build in portable mode with the bs-test.lua harness.
# Usage: run-obs-test.ps1 -Mode full|record|outage -ObsProfile BS-1080p60-nvenc -RunName name
#        [-WithServer] [-OutageAtS 25 -RestoreAtS 40] [-TimeoutS 150]
# WARNING: overwrites the build's own portable config (<rundir>\config\obs-studio)
#          with the generated templates. The installed OBS (%APPDATA%) is not touched.
param(
	[Parameter(Mandatory)] [ValidateSet('full', 'record', 'outage')] [string] $Mode,
	[Parameter(Mandatory)] [string] $ObsProfile,
	[Parameter(Mandatory)] [string] $RunName,
	[switch] $WithServer,
	[int] $OutageAtS = 0,
	[int] $RestoreAtS = 0,
	[int] $TimeoutS = 150
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\harness-env.ps1"

$rundir = $env:BS_OBS_RUNDIR
$bindir = Join-Path $rundir 'bin\64bit'
$cfg = Join-Path $rundir 'config\obs-studio'
$templateRoot = Join-Path $TestRoot 'obs-reference\config-template'
$outdir = Join-Path $TestRoot "runs\$RunName"
New-Item -ItemType Directory -Force $outdir, (Join-Path $TestRoot 'recordings') | Out-Null

# Assets and templates are regenerated so the run does not depend on earlier state
& py -I (Join-Path $HarnessRoot 'make_assets.py') (Join-Path $TestRoot 'assets') | Out-Null
Copy-Item (Join-Path $HarnessRoot 'assets\browser-test.html') (Join-Path $TestRoot 'assets') -Force
& py -I (Join-Path $PSScriptRoot 'make_templates.py') $templateRoot $TestRoot (Join-Path $PSScriptRoot 'bs-test.lua') | Out-Null

foreach ($p in 'global.ini', 'user.ini', 'basic\scenes', 'basic\profiles') {
	$t = Join-Path $cfg $p
	if (Test-Path $t) { Remove-Item -Recurse -Force $t }
}
New-Item -ItemType Directory -Force $cfg | Out-Null
Copy-Item -Recurse -Force (Join-Path $templateRoot 'obs-studio\*') $cfg

$server = $null
if ($WithServer) { $server = Start-TestServer }

# Plain window used as the window-capture target (full mode only)
$testWindow = $null
if ($Mode -eq 'full') {
	$testWindow = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $HarnessRoot 'test-window.ps1') -PassThru
	Start-Sleep -Seconds 2
}

$logdir = Join-Path $cfg 'logs'
$before = @(); if (Test-Path $logdir) { $before = (Get-ChildItem $logdir).Name }

$env:BS_TEST_MODE = $Mode
$obsArgs = @('--portable', '--multi', '--disable-updater', '--disable-missing-files-check', '--profile', $ObsProfile, '--collection', 'BS-Test')
$obs = Start-Process -FilePath (Join-Path $bindir 'obs64.exe') -ArgumentList $obsArgs -WorkingDirectory $bindir -PassThru
$sw = [Diagnostics.Stopwatch]::StartNew()

$log = $null
$samples = New-Object System.Collections.Generic.List[string]
$samples.Add('t_s,obs_ws_mb,obs_private_mb,obs_cpu_pct,nvenc_sessions,gpu_enc_util,ram_free_gb')
$cores = [Environment]::ProcessorCount
$lastCpu = [TimeSpan]::Zero
$lastT = 0.0
$streamStartedAt = $null
$outageDone = $false
$restoreDone = $false
$done = $false
while ($sw.Elapsed.TotalSeconds -lt $TimeoutS) {
	Start-Sleep -Milliseconds 1000
	if ($obs.HasExited) { break }
	if (-not $log -and (Test-Path $logdir)) {
		$new = Get-ChildItem $logdir | Where-Object { $before -notcontains $_.Name } | Sort-Object LastWriteTime | Select-Object -Last 1
		if ($new) { $log = $new.FullName }
	}
	$obs.Refresh()
	$smi = (& nvidia-smi --query-gpu=encoder.stats.sessionCount,utilization.encoder --format=csv,noheader,nounits) -split ',\s*'
	$free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
	# OBS process CPU as a share of all logical cores (child CEF processes excluded)
	$t = $sw.Elapsed.TotalSeconds
	$cpu = $obs.TotalProcessorTime
	$cpuPct = if ($t -gt $lastT) { 100.0 * ($cpu - $lastCpu).TotalSeconds / (($t - $lastT) * $cores) } else { 0 }
	$lastCpu = $cpu; $lastT = $t
	# integer formats without thousands separators keep the CSV columns aligned
	$samples.Add(('{0:F0},{1:F0},{2:F0},{3:F1},{4},{5},{6:F2}' -f $t, ($obs.WorkingSet64 / 1MB), ($obs.PrivateMemorySize64 / 1MB), $cpuPct, $smi[0], $smi[1], $free))
	if ($log) {
		$text = Get-Content -Raw -LiteralPath $log -ErrorAction SilentlyContinue
		if (-not $streamStartedAt -and $text -match '\[BS-TEST\] event: streaming started') { $streamStartedAt = $sw.Elapsed.TotalSeconds }
		if ($streamStartedAt -and $OutageAtS -gt 0 -and -not $outageDone -and ($sw.Elapsed.TotalSeconds - $streamStartedAt) -ge $OutageAtS) {
			Stop-Process -Id $server.Id; $outageDone = $true
			$samples.Add("# server stopped at t=$([int]$sw.Elapsed.TotalSeconds)")
		}
		if ($outageDone -and $RestoreAtS -gt 0 -and -not $restoreDone -and ($sw.Elapsed.TotalSeconds - $streamStartedAt) -ge $RestoreAtS) {
			$server = Start-TestServer; $restoreDone = $true
			$samples.Add("# server restarted at t=$([int]$sw.Elapsed.TotalSeconds)")
		}
		if ($text -match '\[BS-TEST\] DONE') { $done = $true; break }
	}
}

$peakWs = 0; if (-not $obs.HasExited) { $obs.Refresh(); $peakWs = $obs.PeakWorkingSet64 / 1MB }
$closeResult = 'already-exited'
if (-not $obs.HasExited) {
	[void]$obs.CloseMainWindow()
	if ($obs.WaitForExit(30000)) { $closeResult = "graceful exit code=$($obs.ExitCode)" }
	else { Stop-Process -Id $obs.Id -Force; $closeResult = 'FORCED KILL after 30s (graceful close failed)' }
}
if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id }
if ($testWindow -and -not $testWindow.HasExited) { Stop-Process -Id $testWindow.Id }

Start-Sleep -Milliseconds 500
if ($log) { Copy-Item -LiteralPath $log -Destination (Join-Path $outdir 'obs.log') }
$samples | Out-File -Encoding ascii (Join-Path $outdir 'samples.csv')
@(
	"run=$RunName mode=$Mode profile=$ObsProfile"
	"harness_done=$done elapsed_s=$([int]$sw.Elapsed.TotalSeconds)"
	"close=$closeResult"
	"obs_peak_working_set_mb=$([int]$peakWs)"
) | Tee-Object -FilePath (Join-Path $outdir 'summary.txt')
