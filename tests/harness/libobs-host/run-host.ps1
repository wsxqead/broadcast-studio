# Runs libobs-host once from a staged runtime and records the result.
# Usage: run-host.ps1 -Runtime <staged runtime dir> -Name <run name> -HostArgs @('--scenario','init', ...)
#        [-TimeoutS 180] [-Quiet]
# Output: <BS_TEST_ROOT>\host-runs\<Name>.log (host + libobs log), <Name>.samples.csv,
#         and a one-line summary on stdout.
param(
	[Parameter(Mandatory)] [string] $Runtime,
	[Parameter(Mandatory)] [string] $Name,
	[string[]] $HostArgs = @(),
	[int] $TimeoutS = 180,
	[string] $ExeName = 'libobs-host.exe', # multistream tests pass multistream-host.exe
	[switch] $Quiet
)
. "$PSScriptRoot\..\harness-env.ps1"

$bin = Join-Path $Runtime 'bin\64bit'
$exe = Join-Path $bin $ExeName
$runs = Join-Path $TestRoot 'host-runs'
New-Item -ItemType Directory -Force $runs | Out-Null
$log = Join-Path $runs "$Name.log"
$stdout = Join-Path $runs "$Name.stdout.txt"

$allArgs = @('--assets', (Join-Path $TestRoot 'assets'), '--log', $log) + $HostArgs
# stderr is redirected too: FFmpeg inside libobs prints encoder statistics
# (e.g. "[aac] Qavg") to stderr, which breaks PowerShell background jobs.
$stderr = Join-Path $runs "$Name.stderr.txt"
$p = Start-Process -FilePath $exe -ArgumentList $allArgs -WorkingDirectory $bin -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$null = $p.Handle # keep the process handle so ExitCode is readable after exit
$sw = [Diagnostics.Stopwatch]::StartNew()
$samples = New-Object System.Collections.Generic.List[string]
$samples.Add('t_s,ws_mb,private_mb,cpu_pct,handles,threads,nvenc_sessions,gpu_enc_util,gpu_util,gpu_mem_used_mb')
$cores = [Environment]::ProcessorCount
$lastCpu = [TimeSpan]::Zero; $lastT = 0.0; $peakPrivate = 0; $peakHandles = 0
while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutS) {
	Start-Sleep -Milliseconds 1000
	try {
		$p.Refresh()
		if ($p.HasExited) { break }
		$t = $sw.Elapsed.TotalSeconds
		$cpu = $p.TotalProcessorTime
		$cpuPct = if ($t -gt $lastT) { 100.0 * ($cpu - $lastCpu).TotalSeconds / (($t - $lastT) * $cores) } else { 0 }
		$lastCpu = $cpu; $lastT = $t
		$smi = (& nvidia-smi --query-gpu=encoder.stats.sessionCount,utilization.encoder,utilization.gpu,memory.used --format=csv,noheader,nounits) -split ',\s*'
		$priv = $p.PrivateMemorySize64 / 1MB
		if ($priv -gt $peakPrivate) { $peakPrivate = $priv }
		if ($p.HandleCount -gt $peakHandles) { $peakHandles = $p.HandleCount }
		$samples.Add(('{0:F0},{1:F0},{2:F0},{3:F1},{4},{5},{6},{7},{8},{9}' -f $t, ($p.WorkingSet64 / 1MB), $priv, $cpuPct, $p.HandleCount, $p.Threads.Count, $smi[0], $smi[1], $smi[2], $smi[3]))
	} catch { }
}
$timedOut = -not $p.HasExited
if ($timedOut) { Stop-Process -Id $p.Id -Force }
$p.WaitForExit()
$elapsed = $sw.Elapsed.TotalSeconds
$samples | Out-File -Encoding ascii (Join-Path $runs "$Name.samples.csv")

# Leftover processes started from this runtime (e.g. CEF obs-browser-page.exe)
Start-Sleep -Milliseconds 500
$leftover = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($Runtime, [StringComparison]::OrdinalIgnoreCase) })

$result = (Select-String -Path $log -Pattern '\[HOST\] RESULT ' -ErrorAction SilentlyContinue | Select-Object -Last 1).Line
$result = if ($result) { $result.Substring($result.IndexOf('RESULT')) } else { 'RESULT (none: crashed or timed out)' }
$summary = '{0}: exit={1} timed_out={2} elapsed_s={3:N1} peak_private_mb={4:N0} peak_handles={5} leftover_processes={6} | {7}' -f $Name, $p.ExitCode, $timedOut, $elapsed, $peakPrivate, $peakHandles, $leftover.Count, $result
$summary
if ($leftover.Count -gt 0) {
	$leftover | ForEach-Object { "  leftover: $($_.Name) pid=$($_.Id)"; Stop-Process -Id $_.Id -Force }
}
if (-not $Quiet) {
	Get-Content $log | Where-Object { $_ -match '\[HOST\]' -and $_ -notmatch 'loaded_module ' } | ForEach-Object { '  ' + $_.Substring($_.IndexOf(' ') + 1) }
}
