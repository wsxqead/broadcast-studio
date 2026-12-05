# Repeated start/stop and shutdown checks for libobs-host (Phase 2, L-8).
# Each case runs N separate processes (process-level repeat) or one process
# with --repeat N (in-process repeat), and records exit code, RESULT line,
# libobs leak count (bnum_allocs), teardown time, peak private memory,
# peak handle count and leftover child processes into soak-summary.csv.
# Usage: run-soak.ps1 -Runtime <staged runtime> [-Count 10] [-Only init,churn,...]
param(
	[Parameter(Mandatory)] [string] $Runtime,
	[int] $Count = 10,
	[string[]] $Only = @('init', 'init-fail', 'churn', 'preview', 'record', 'stream', 'stream-fail', 'stop-recon')
)
. "$PSScriptRoot\..\harness-env.ps1"
$runHost = Join-Path $PSScriptRoot 'run-host.ps1'
$runs = Join-Path $TestRoot 'host-runs'
$csv = Join-Path $runs 'soak-summary.csv'
if (-not (Test-Path $csv)) { 'case,run,exit,result,bnum_allocs,teardown_ms,elapsed_s,peak_private_mb,peak_handles,leftover' | Out-File -Encoding ascii $csv }

function Record([string]$case, [string]$name, [string]$line) {
	$log = Join-Path $runs "$name.log"
	$exit = if ($line -match 'exit=(-?\d+)') { $Matches[1] } else { '?' }
	$elapsed = if ($line -match 'elapsed_s=([\d.]+)') { $Matches[1] } else { '?' }
	$peak = if ($line -match 'peak_private_mb=([\d,]+)') { $Matches[1] -replace ',', '' } else { '?' }
	$handles = if ($line -match 'peak_handles=(\d+)') { $Matches[1] } else { '?' }
	$left = if ($line -match 'leftover_processes=(\d+)') { $Matches[1] } else { '?' }
	$result = (Select-String -Path $log -Pattern 'RESULT (\w+)' -ErrorAction SilentlyContinue | Select-Object -Last 1)
	$res = if ($result) { $result.Matches[0].Groups[1].Value } else { 'none' }
	$leak = (Select-String -Path $log -Pattern 'bnum_allocs=(\d+)' -ErrorAction SilentlyContinue | Select-Object -Last 1)
	$leakv = if ($leak) { $leak.Matches[0].Groups[1].Value } else { '?' }
	$td = (Select-String -Path $log -Pattern 'teardown done in (\d+) ms' -ErrorAction SilentlyContinue | Select-Object -Last 1)
	$tdv = if ($td) { $td.Matches[0].Groups[1].Value } else { '?' }
	"$case,$name,$exit,$res,$leakv,$tdv,$elapsed,$peak,$handles,$left" | Out-File -Append -Encoding ascii $csv
	"  $case $name exit=$exit result=$res bnum_allocs=$leakv teardown_ms=$tdv peak_private_mb=$peak leftover=$left"
}

function Repeat-Process([string]$case, [string[]]$hostArgs, [int]$n, [switch]$WithServer) {
	for ($i = 1; $i -le $n; $i++) {
		$srv = $null
		if ($WithServer) { $srv = Start-TestServer }
		$name = "soak-$case-$i"
		$line = & $runHost -Runtime $Runtime -Name $name -HostArgs $hostArgs -Quiet
		if ($srv -and -not $srv.HasExited) { Stop-Process -Id $srv.Id }
		Record $case $name $line
	}
}

if ($Only -contains 'init') { "== init then exit x$Count"; Repeat-Process 'init' @('--scenario', 'init') $Count }
if ($Only -contains 'init-fail') {
	"== partial init failure (invalid graphics module) x$Count"
	Repeat-Process 'init-fail' @('--scenario', 'init', '--graphics-module', 'libobs-does-not-exist') $Count
}
if ($Only -contains 'churn') {
	"== sources created then exit x$Count (process) + scene create/delete x50 (in-process)"
	Repeat-Process 'sources-exit' @('--scenario', 'scene-churn', '--repeat', '1') $Count
	Repeat-Process 'churn50' @('--scenario', 'scene-churn', '--repeat', '50') 1
}
if ($Only -contains 'preview') { "== preview create/close x$Count"; Repeat-Process 'preview' @('--scenario', 'preview') $Count }
if ($Only -contains 'record') {
	"== record start/stop x$Count (in-process)"
	Repeat-Process 'record10' @('--scenario', 'record', '--repeat', "$Count", '--duration', '12', '--out', (Join-Path $TestRoot 'host-recordings\soak-record.mp4')) 1
}
if ($Only -contains 'stream') {
	"== RTMP start/stop x$Count (in-process)"
	Repeat-Process 'stream10' @('--scenario', 'stream', '--repeat', "$Count", '--duration', '5') 1 -WithServer
}
if ($Only -contains 'stream-fail') {
	"== RTMP start failure then exit x$Count (in-process)"
	Repeat-Process 'stream-fail10' @('--scenario', 'stream-fail', '--repeat', "$Count") 1
}
if ($Only -contains 'stop-recon') {
	"== stop while reconnecting, then exit x3"
	for ($i = 1; $i -le 3; $i++) {
		$srv = Start-TestServer
		$name = "soak-stop-recon-$i"
		$job = Start-Job -ScriptBlock { param($s, $r, $n) & $s -Runtime $r -Name $n -HostArgs @('--scenario', 'outage', '--duration', '60', '--stop-after-reconnecting', '3') -Quiet } -ArgumentList $runHost, $Runtime, $name
		Start-Sleep -Seconds 10
		Stop-Process -Id $srv.Id
		$line = Receive-Job (Wait-Job $job); Remove-Job $job
		Record 'stop-recon' $name ($line | Select-Object -Last 1)
	}
}
