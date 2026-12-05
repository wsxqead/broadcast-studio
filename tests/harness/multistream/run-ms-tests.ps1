# Phase 3 multistream tests against 2-3 localhost MediaMTX servers.
# Each block starts its servers, runs multistream-host in a background job,
# waits for "READY <scenario>", injects faults, pulls streams back from the
# servers in parallel and checks continuity/decoding, then cleans up.
# Usage: run-ms-tests.ps1 -Runtime <staged runtime> [-Only shared,independent,...]
param(
	[Parameter(Mandatory)] [string] $Runtime,
	[string[]] $Only = @('shared', 'independent', 'individual', 'add-remove', 'outage', 'blackhole', 'blackhole-force',
		'stall', 'partial', 'races', 'exit-fault', 'sessions'),
	[int] $Repeat = 1
)
. "$PSScriptRoot\..\harness-env.ps1"
. "$PSScriptRoot\ms-common.ps1"

$keyLines = 'RESULT|SHARED|INDEPENDENT|BLACKHOLE|STALL|PARTIAL|RACE|SESSIONS|EXIT-FAULT|WATCHDOG|stale event|returned after|cycle|encoder manager drops|main loop max gap|teardown done|worker .* joined|state [A-Z]#\d+: .* -> (Failed|Reconnecting|Streaming)'

function Finish($job, [string]$name) {
	$line = Receive-Job (Wait-Job $job); Remove-Job $job
	$line | Select-Object -Last 1
	Show-HostLog $name $keyLines
}

if ($Only -contains 'shared') {
	"=== M-1 shared encoder: A and B, same 1080p60 NVENC profile"
	$srv = Start-Servers 0, 1
	$job = Start-MsHost $Runtime 'ms-shared' @('--scenario', 'shared', '--duration', '30')
	if (Wait-Ready 'ms-shared' 'shared') {
		$a0 = Get-ServerBytes 0 'A'; $b0 = Get-ServerBytes 1 'B'
		$pa = Start-Pull 'shared-A' 0 'A' 20; $pb = Start-Pull 'shared-B' 1 'B' 20
		Test-Pull $pa; Test-Pull $pb
		$a1 = Get-ServerBytes 0 'A'; $b1 = Get-ServerBytes 1 'B'
		"server bytes received during pull window: A=$($a1 - $a0) B=$($b1 - $b0)"
	}
	Finish $job 'ms-shared'
	Stop-Servers $srv
}

if ($Only -contains 'independent') {
	"=== M-6 independent encoders: A 1080p60 6000k, B 720p30 3000k"
	$srv = Start-Servers 0, 1
	$job = Start-MsHost $Runtime 'ms-independent' @('--scenario', 'independent', '--duration', '30')
	if (Wait-Ready 'ms-independent' 'independent') {
		$pa = Start-Pull 'indep-A' 0 'A' 20; $pb = Start-Pull 'indep-B' 1 'B' 20
		Test-Pull $pa; Test-Pull $pb
	}
	Finish $job 'ms-independent'
	Stop-Servers $srv
}

if ($Only -contains 'individual') {
	"=== M-2/M-5 individual start/stop on a shared encoder (B pulled across A's stop/restart)"
	$srv = Start-Servers 0, 1
	$job = Start-MsHost $Runtime 'ms-individual' @('--scenario', 'individual', '--repeat', "$Repeat") 600
	if (Wait-Ready 'ms-individual' 'individual') {
		$pb = Start-Pull 'individual-B' 1 'B' 30 # covers A stop (8 s) + A alone + A restart
		Test-Pull $pb
	}
	Finish $job 'ms-individual'
	Stop-Servers $srv
}

if ($Only -contains 'add-remove') {
	"=== M-7 add/remove destination C while A streams (shared and independent profiles alternate)"
	$srv = Start-Servers 0, 2
	$job = Start-MsHost $Runtime 'ms-add-remove' @('--scenario', 'add-remove', '--repeat', "$([Math]::Max(4, $Repeat))") 600
	if (Wait-Ready 'ms-add-remove' 'add-remove') {
		$pa = Start-Pull 'addrem-A' 0 'A' 40
		Test-Pull $pa
	}
	Finish $job 'ms-add-remove'
	Stop-Servers $srv
}

if ($Only -contains 'outage') {
	"=== M-3 / scenario A+D: server A stopped and restarted 3 times while B is pulled continuously"
	$srv = Start-Servers 0, 1
	$job = Start-MsHost $Runtime 'ms-outage' @('--scenario', 'outage', '--duration', '110')
	if (Wait-Ready 'ms-outage' 'outage') {
		$pb = Start-Pull 'outage-B' 1 'B' 90
		Start-Sleep -Seconds 5
		for ($k = 1; $k -le 3; $k++) {
			Stop-Process -Id $srv[0].Id; "server A stopped (round $k)"
			Start-Sleep -Seconds 10
			$srv[0] = Start-TestServer -Index 0; "server A restarted (round $k)"
			Start-Sleep -Seconds 15
		}
		$pa = Start-Pull 'outage-A-after' 0 'A' 8
		Test-Pull $pb; Test-Pull $pa
	}
	Finish $job 'ms-outage'
	Stop-Servers $srv
}

foreach ($variant in 'blackhole', 'blackhole-force') {
	if ($Only -notcontains $variant) { continue }
	"=== M-4 / scenario C: $variant - A's reconnect hangs on a blackhole; B and C must stay controllable"
	$srv = Start-Servers 0, 1, 2
	$hang = Start-Blackhole 19360 150 # X: initial connect hangs
	$args = @('--scenario', 'blackhole', '--react-after', '5')
	if ($variant -eq 'blackhole-force') { $args += '--force-stop' }
	$name = "ms-$variant"
	$job = Start-MsHost $Runtime $name $args 300
	if (Wait-Ready $name 'blackhole') {
		$pb = Start-Pull "$variant-B" 1 'B' 20
		Stop-Process -Id $srv[0].Id; "server A stopped"
		$bh = Start-Blackhole 1935 120; "blackhole listening on A's port 1935"
		Test-Pull $pb
	}
	Finish $job $name
	foreach ($p in @($hang, $bh)) { Stop-Tree $p }
	Stop-Servers $srv
}

if ($Only -contains 'stall') {
	"=== scenario C': A through a TCP proxy that freezes the live connection; B direct"
	$srv = Start-Servers 0, 1
	$proxy = Start-StallProxy 19350 1935 25 -1 200 # freeze 25 s after proxy start, never resume
	$job = Start-MsHost $Runtime 'ms-stall' @('--scenario', 'stall', '--duration', '80')
	if (Wait-Ready 'ms-stall' 'stall') {
		$pb = Start-Pull 'stall-B' 1 'B' 60
		Test-Pull $pb
	}
	Finish $job 'ms-stall'
	Get-Content (Join-Path $MsRuns 'stall-proxy.out.txt') | Select-Object -First 6 | ForEach-Object { "  proxy: $_" }
	Stop-Tree $proxy
	Stop-Servers $srv
}

if ($Only -contains 'partial') {
	"=== start_all with one unreachable destination (B -> port 1938, nothing listens)"
	$srv = Start-Servers 0, 2
	$job = Start-MsHost $Runtime 'ms-partial' @('--scenario', 'partial', '--duration', '15')
	if (Wait-Ready 'ms-partial' 'partial') {
		$pa = Start-Pull 'partial-A' 0 'A' 8; $pc = Start-Pull 'partial-C' 2 'C' 8
		Test-Pull $pa; Test-Pull $pc
	}
	Finish $job 'ms-partial'
	Stop-Servers $srv
}

if ($Only -contains 'races') {
	"=== state races: stop while starting, duplicate requests, stale events, Failed -> Starting"
	$srv = Start-Servers 0
	$job = Start-MsHost $Runtime 'ms-races' @('--scenario', 'races') 300
	Finish $job 'ms-races'
	Stop-Servers $srv
}

if ($Only -contains 'exit-fault') {
	"=== scenario E: full shutdown while A's reconnect hangs on a blackhole"
	$srv = Start-Servers 0, 1
	$job = Start-MsHost $Runtime 'ms-exit-fault' @('--scenario', 'exit-fault', '--react-after', '4') 300
	if (Wait-Ready 'ms-exit-fault' 'exit-fault') {
		Stop-Process -Id $srv[0].Id; "server A stopped"
		$bh = Start-Blackhole 1935 120
	}
	Finish $job 'ms-exit-fault'
	Stop-Tree $bh
	Stop-Servers $srv
}

if ($Only -contains 'sessions') {
	"=== NVENC session count: independent 720p30 encoders until failure (max 13)"
	$srv = Start-Servers 0
	$job = Start-MsHost $Runtime 'ms-sessions' @('--scenario', 'sessions', '--sessions', '13', '--duration', '15') 400
	Finish $job 'ms-sessions'
	Stop-Servers $srv
}
