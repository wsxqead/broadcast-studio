# Starts the local test servers, runs the desktop app, and stops the servers
# when the app exits. Runs hidden (started by Launch*.cmd).
# -AppArgs: one string, space-separated (powershell -File passes each value as one string).
param([string] $AppArgs = "")
$argList = @($AppArgs -split " " | Where-Object { $_ })
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$exe = Join-Path $root 'runtime\bin\64bit\broadcast-studio-desktop.exe'
Add-Type -AssemblyName System.Windows.Forms

$serversOk = $true
try {
	$global:LASTEXITCODE = 0 # servers.ps1 only sets it when it fails (exit 1)
	$out = & (Join-Path $PSScriptRoot 'servers.ps1') start 2>&1
	if ($LASTEXITCODE -ne 0) { $serversOk = $false }
} catch { $serversOk = $false; $out = $_ }
if (-not $serversOk) {
	[void][Windows.Forms.MessageBox]::Show("Local test servers could not be started. The program opens, but streaming to Local A/B/C will fail.`n`n$out", 'Test servers', 'OK', 'Warning')
}
if ($argList.Count -gt 0) { $p = Start-Process -FilePath $exe -ArgumentList $argList -PassThru }
else { $p = Start-Process -FilePath $exe -PassThru } # an empty -ArgumentList is rejected
$p.WaitForExit()
& (Join-Path $PSScriptRoot 'servers.ps1') stop | Out-Null
