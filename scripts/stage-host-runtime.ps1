# Assembles a runtime folder for libobs-host from an OBS build rundir.
# libobs resolves ../../data/libobs and ../../core/<module> relative to the
# working directory, so the host must live in <Dest>\bin\64bit.
#
# Profiles:
#   full    - every DLL/EXE from the OBS bin\64bit except obs64.exe (Qt DLLs included)
#   no-qt   - like full but without Qt6*.dll and Qt plugin folders
#
# Usage: stage-host-runtime.ps1 -ObsRundir <...\rundir\RelWithDebInfo> -HostExe <libobs-host.exe>
#                               -Dest <runtime dir> [-RuntimeProfile full|no-qt] [-BrowserDll <obs-browser.dll>]
param(
	[Parameter(Mandatory)] [string] $ObsRundir,
	[Parameter(Mandatory)] [string[]] $HostExe, # one or more host executables
	[Parameter(Mandatory)] [string] $Dest,
	[ValidateSet('full', 'no-qt')] [string] $RuntimeProfile = 'full',
	[string] $BrowserDll = ''
)
$ErrorActionPreference = 'Stop'

$srcBin = Join-Path $ObsRundir 'bin\64bit'
$dstBin = Join-Path $Dest 'bin\64bit'
if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
New-Item -ItemType Directory -Force $dstBin | Out-Null

# OBS frontend-only files the host never needs
$exclude = @('obs64.exe', 'obs64.pdb')
Get-ChildItem $srcBin -File | Where-Object {
	$exclude -notcontains $_.Name -and -not ($RuntimeProfile -eq 'no-qt' -and $_.Name -like 'Qt6*')
} | Copy-Item -Destination $dstBin
Get-ChildItem $srcBin -Directory | Where-Object { $RuntimeProfile -ne 'no-qt' } | ForEach-Object {
	Copy-Item -Recurse $_.FullName (Join-Path $dstBin $_.Name) # Qt plugin folders (platforms, styles, ...)
}

Copy-Item -Recurse (Join-Path $ObsRundir 'core') (Join-Path $Dest 'core')
New-Item -ItemType Directory -Force (Join-Path $Dest 'data') | Out-Null
Copy-Item -Recurse (Join-Path $ObsRundir 'data\libobs') (Join-Path $Dest 'data\libobs')

if ($BrowserDll) {
	Copy-Item -Force $BrowserDll (Join-Path $Dest 'core\obs-browser\obs-browser.dll')
	"replaced core\obs-browser\obs-browser.dll with $BrowserDll"
}

foreach ($exe in $HostExe) {
	Copy-Item $exe $dstBin
	$pdb = [IO.Path]::ChangeExtension($exe, '.pdb')
	if (Test-Path $pdb) { Copy-Item $pdb $dstBin }
}

$size = (Get-ChildItem $Dest -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
"staged profile=$RuntimeProfile at $Dest ({0:N0} MB)" -f $size
