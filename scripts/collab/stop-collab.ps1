# Stops the server that start-collab.ps1 started with the same -Data folder (its LiveKit and relay go with it).
param([string] $Data = (Join-Path $env:USERPROFILE 'OnframeCollabServer'))
$ErrorActionPreference = 'Stop'
$secrets = Join-Path $Data 'secrets.json'
if (-not (Test-Path (Join-Path $Data 'server.pid'))) {
	Write-Host 'no server is running for this folder'
	return
}
$key = (Get-Content -Raw $secrets | ConvertFrom-Json).hostKey
$port = 7890
$config = Join-Path $Data 'config.json'
if (Test-Path $config) {
	$saved = (Get-Content -Raw $config | ConvertFrom-Json).port
	if ($saved) { $port = $saved }
}
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/api/admin/stop" -Headers @{ Authorization = "Bearer $key" } | Out-Null
Write-Host 'stopped'
