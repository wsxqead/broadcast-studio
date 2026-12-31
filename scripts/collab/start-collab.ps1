# Starts the co-broadcast server by hand (the app starts its own while a room is open; this is for tests and
# for the "connect to a running server" mode). Ctrl+C or stop-collab.ps1 ends it.
# Usage: start-collab.ps1 [-Data <folder>] [-CopyKey]
param(
	[string] $Data = (Join-Path $env:USERPROFILE 'OnframeCollabServer'),
	[switch] $CopyKey
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not (Test-Path (Join-Path $repo 'apps\collab-web\dist\index.html'))) {
	throw 'build the guest pages first: npm install; npm run build (in apps\collab-web)'
}
New-Item -ItemType Directory -Force $Data | Out-Null
$secrets = Join-Path $Data 'secrets.json'
if ($CopyKey -and (Test-Path $secrets)) {
	(Get-Content -Raw $secrets | ConvertFrom-Json).hostKey | Set-Clipboard
	Write-Host 'host key copied to the clipboard'
}
& node (Join-Path $repo 'apps\collab-server\src\server.mjs') --data $Data
