# Long-run multistream test: A and B share a 1080p60 NVENC encoder, C uses an
# independent 720p30 encoder (GPU scaling). Every <PullEveryMin> minutes all
# three streams are pulled back from their servers for 20 s and checked.
# Resource samples come from run-host.ps1 (<Name>.samples.csv).
# Usage: run-endurance.ps1 -Runtime <staged runtime> -Minutes 10 [-PullEveryMin 5]
param(
	[Parameter(Mandatory)] [string] $Runtime,
	[Parameter(Mandatory)] [int] $Minutes,
	[int] $PullEveryMin = 5
)
. "$PSScriptRoot\..\harness-env.ps1"
. "$PSScriptRoot\ms-common.ps1"

$name = "ms-endurance-${Minutes}min"
$srv = Start-Servers 0, 1, 2
$job = Start-MsHost $Runtime $name @('--scenario', 'endurance', '--minutes', "$Minutes") ($Minutes * 60 + 180)
if (Wait-Ready $name 'endurance' 60) {
	$started = Get-Date
	$round = 0
	while (((Get-Date) - $started).TotalMinutes -lt ($Minutes - 0.6)) {
		Start-Sleep -Seconds 30
		$elapsed = ((Get-Date) - $started).TotalMinutes
		if ($elapsed -ge $round * $PullEveryMin + 0.5 -and $elapsed -lt $Minutes - 0.6) {
			$round++
			$tag = "endur$Minutes-r$round"
			$pulls = @((Start-Pull "$tag-A" 0 'A' 20), (Start-Pull "$tag-B" 1 'B' 20), (Start-Pull "$tag-C" 2 'C' 20))
			"[{0:N1} min] round $round" -f $elapsed
			foreach ($p in $pulls) { Test-Pull $p }
		}
	}
}
$line = Receive-Job (Wait-Job $job); Remove-Job $job
$line | Select-Object -Last 1
Show-HostLog $name 'RESULT|WATCHDOG|ERROR|not streaming|Reconnecting|teardown done|main loop max gap'
Stop-Servers $srv

$s = Import-Csv (Join-Path $TestRoot "host-runs\$name.samples.csv")
$n = $s.Count
foreach ($pct in 5, 25, 50, 75, 100) {
	$i = [Math]::Min($n - 1, [int]($n * $pct / 100))
	"{0,3}% t={1}s private={2}MB ws={3}MB handles={4} threads={5} cpu={6}% nvenc_sessions={7} enc_util={8}% gpu_util={9}% gpu_mem={10}MB" -f $pct, $s[$i].t_s, $s[$i].private_mb, $s[$i].ws_mb, $s[$i].handles, $s[$i].threads, $s[$i].cpu_pct, $s[$i].nvenc_sessions, $s[$i].gpu_enc_util, $s[$i].gpu_util, $s[$i].gpu_mem_used_mb
}
# Last STATS line per destination (bytes, dropped frames, reconnects)
foreach ($id in 'A', 'B', 'C') {
	$last = Select-String -Path (Get-HostLog $name) -Pattern "STATS \{`"id`":`"$id`"" | Select-Object -Last 1
	if ($last) { "final " + $last.Line.Substring($last.Line.IndexOf('STATS')) }
}
