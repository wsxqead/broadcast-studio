# Local MediaMTX test servers for the preview folder (Phase 3.1 direct-run aid).
# Usage: servers.ps1 start | stop | status | watch <A|B|C> <port>
# Paths come from preview.env.ps1 next to this file (written by
# scripts/stage-preview.ps1 on this PC; it is not part of the repository).
# Servers listen on 127.0.0.1 only and have every protocol except RTMP and
# the API disabled. A server that opens a non-loopback TCP port or any UDP
# port is stopped immediately.
param(
	[Parameter(Mandatory)] [ValidateSet('start', 'stop', 'status', 'watch')] [string] $Action,
	[string] $Target = '',
	[int] $Port = 0
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'preview.env.ps1') # $MediaMtxExe, $FfplayExe
$root = Split-Path $PSScriptRoot -Parent
$serversDir = Join-Path $root 'servers'
$pidFile = Join-Path $serversDir 'pids.txt'

function Get-OurServers {
	if (-not (Test-Path $pidFile)) { return @() }
	$procs = foreach ($line in Get-Content $pidFile) {
		$p = Get-Process -Id ([int]$line) -ErrorAction SilentlyContinue
		if ($p -and $p.Path -and ($p.Path -ieq $MediaMtxExe)) { $p }
	}
	return @($procs)
}

switch ($Action) {
	'start' {
		$running = Get-OurServers
		if ($running.Count -eq 3) { 'test servers already running (pids ' + ($running.Id -join ', ') + ')'; exit 0 }
		if ($running.Count -gt 0) { $running | Stop-Process -Force; Start-Sleep -Milliseconds 500 }
		$busy = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 1935, 1936, 1937, 9997, 9987, 9977 })
		if ($busy.Count -gt 0) {
			Write-Host ('port(s) already in use by another program: ' + (($busy | ForEach-Object { "$($_.LocalPort) (pid $($_.OwningProcess))" }) -join ', '))
			Write-Host 'Close that program (or run Stop-Test-Servers.cmd) and try again.'
			exit 1
		}
		$ids = @()
		foreach ($i in 0, 1, 2) {
			$dir = Join-Path $serversDir "srv$i"
			$p = Start-Process -FilePath $MediaMtxExe -ArgumentList "`"$(Join-Path $dir 'mediamtx.yml')`"" -WorkingDirectory $dir -PassThru -WindowStyle Hidden
			$ids += $p.Id
		}
		[IO.File]::WriteAllLines($pidFile, [string[]]$ids)
		Start-Sleep -Seconds 2
		foreach ($id in $ids) {
			$p = Get-Process -Id $id -ErrorAction SilentlyContinue
			if (-not $p) { Write-Host "test server pid $id exited; see servers\srv*\mediamtx.log"; & $PSCommandPath stop; exit 1 }
			$external = @(Get-NetTCPConnection -OwningProcess $id -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -notin '127.0.0.1', '::1' })
			$udp = @(Get-NetUDPEndpoint -OwningProcess $id -ErrorAction SilentlyContinue)
			if ($external.Count -gt 0 -or $udp.Count -gt 0) {
				Write-Host 'A test server opened a non-loopback or UDP port; stopping all test servers.'
				& $PSCommandPath stop
				exit 1
			}
		}
		'test servers started on 127.0.0.1 (A:1935 B:1936 C:1937), pids ' + ($ids -join ', ')
	}
	'stop' {
		$running = Get-OurServers
		if ($running.Count -eq 0) { 'no test servers from this folder are running' }
		else { $running | Stop-Process -Force; 'stopped test servers (pids ' + ($running.Id -join ', ') + ')' }
		if (Test-Path $pidFile) { Remove-Item $pidFile }
	}
	'status' {
		foreach ($i in 0, 1, 2) {
			$name = [char](65 + $i)
			try {
				$list = Invoke-RestMethod -Uri "http://127.0.0.1:$(9997 - 10 * $i)/v3/paths/list" -TimeoutSec 2
				$items = @($list.items)
				if ($items.Count -eq 0) { "server ${name} (127.0.0.1:$(1935 + $i)): running, nothing received" }
				foreach ($it in $items) {
					$tracks = ($it.tracks -join ', ')
					"server ${name} (127.0.0.1:$(1935 + $i)): path=$($it.name) online=$($it.online) tracks=[$tracks] received={0:N1} MB readers=$(@($it.readers).Count)" -f ($it.bytesReceived / 1MB)
				}
			} catch { "server ${name} (127.0.0.1:$(1935 + $i)): not running" }
		}
	}
	'watch' {
		if (-not (Test-Path $FfplayExe)) { "ffplay not found: $FfplayExe"; exit 1 }
		$url = "rtmp://127.0.0.1:$Port/live/bs-ms-$($Target.ToUpper())"
		"playing $url (close the ffplay window or press q to stop)"
		& $FfplayExe -hide_banner -loglevel warning -x 960 -y 540 -window_title "received by test server $($Target.ToUpper())" $url
	}
}
