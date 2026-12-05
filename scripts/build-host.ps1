# Configures/builds libobs-host with the "local" CMake user preset and stages
# a runtime folder from the OBS rundir.
# Usage: build-host.ps1 -Cmake <cmake.exe> -ObsRundir <...\rundir\RelWithDebInfo> -RuntimeDest <dir>
#                       [-RuntimeProfile full|no-qt] [-BrowserDll <obs-browser.dll>]
param(
	[Parameter(Mandatory)] [string] $Cmake,
	[Parameter(Mandatory)] [string] $ObsRundir,
	[Parameter(Mandatory)] [string] $RuntimeDest,
	[ValidateSet('full', 'no-qt')] [string] $RuntimeProfile = 'full',
	[string] $BrowserDll = ''
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
Push-Location $repo
try {
	& $Cmake --preset local | Out-Null
	if ($LASTEXITCODE -ne 0) { throw 'configure failed' }
	$out = & $Cmake --build --preset local --parallel 2 2>&1
	$out | Select-String -Pattern ': (error|warning) ' | ForEach-Object { $_.Line.Trim() }
	if ($LASTEXITCODE -ne 0) { throw 'build failed' }
	$cache = Get-Content (Join-Path $repo 'CMakeUserPresets.json') -Raw | ConvertFrom-Json
	$binaryDir = $cache.configurePresets[0].binaryDir
	$exes = @(
		(Join-Path $binaryDir 'prototypes\libobs-host\RelWithDebInfo\libobs-host.exe'),
		(Join-Path $binaryDir 'prototypes\multistream-host\RelWithDebInfo\multistream-host.exe'))
	& (Join-Path $PSScriptRoot 'stage-host-runtime.ps1') -ObsRundir $ObsRundir -HostExe $exes -Dest $RuntimeDest -RuntimeProfile $RuntimeProfile -BrowserDll $BrowserDll
} finally {
	Pop-Location
}
