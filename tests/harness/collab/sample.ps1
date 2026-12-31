# Samples the processes of one program tree (by category) and the graphics card until -Stop exists.
# Writes one JSON object per line. Only reads; nothing is changed.
param([Parameter(Mandatory)][int] $App, [Parameter(Mandatory)][string] $Out, [Parameter(Mandatory)][string] $Stop)
$cores = [Environment]::ProcessorCount
$last = @{}
$lastAt = $null
function Get-Category($p) {
	switch -Wildcard ($p.Name) {
		'broadcast-studio-desktop.exe' { 'engine' }
		'msedgewebview2.exe' { 'ui' }
		'obs-browser-page.exe' { 'browserSources' }
		'obs-ffmpeg-mux.exe' { 'recorder' }
		'node.exe' { 'server' }
		'livekit-server.exe' { 'server' }
		'mediamtx.exe' { 'server' }
		default { 'other' }
	}
}
while (-not (Test-Path $Stop)) {
	$all = Get-CimInstance Win32_Process
	$ids = @{ $App = $true }
	for ($i = 0; $i -lt 5; $i++) { foreach ($p in $all) { if ($ids.ContainsKey([int]$p.ParentProcessId)) { $ids[[int]$p.ProcessId] = $true } } }
	$mine = @($all | Where-Object { $ids.ContainsKey([int]$_.ProcessId) })
	$now = Get-Date
	$sum = @{}
	foreach ($p in $mine) {
		$c = Get-Category $p
		if (-not $sum[$c]) { $sum[$c] = @{ cpu = 0.0; privateMB = 0.0; handles = 0; threads = 0; processes = 0; vramMB = 0.0; gpu = 0.0 } }
		$time = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7
		$key = [int]$p.ProcessId
		if ($lastAt -and $last.ContainsKey($key)) { $sum[$c].cpu += [Math]::Max(0, $time - $last[$key]) / ($now - $lastAt).TotalSeconds / $cores * 100 }
		$last[$key] = $time
		$sum[$c].privateMB += $p.PrivatePageCount / 1MB
		$sum[$c].handles += $p.HandleCount
		$sum[$c].threads += $p.ThreadCount
		$sum[$c].processes += 1
	}
	try {
		$counters = (Get-Counter '\GPU Process Memory(*)\Dedicated Usage', '\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop).CounterSamples
		foreach ($s in $counters) {
			if ($s.InstanceName -notmatch '^pid_(\d+)_') { continue }
			$p = $mine | Where-Object ProcessId -eq ([int]$Matches[1]) | Select-Object -First 1
			if (-not $p) { continue }
			$c = Get-Category $p
			if ($s.Path -like '*dedicated usage*') { $sum[$c].vramMB += $s.CookedValue / 1MB } else { $sum[$c].gpu += $s.CookedValue }
		}
	} catch { }
	$card = (nvidia-smi --query-gpu=utilization.gpu,utilization.encoder,utilization.decoder,memory.used --format=csv,noheader,nounits) -split ',\s*'
	$total = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
	if ($lastAt) {
		[IO.File]::AppendAllText($Out, (@{ at = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); by = $sum; machine = @{ cpu = [int]$total; gpu = [int]$card[0]; encoder = [int]$card[1]; decoder = [int]$card[2]; vramMB = [int]$card[3] } } | ConvertTo-Json -Compress -Depth 5) + "`n")
	}
	$lastAt = $now
	Start-Sleep -Milliseconds 1000
}
