# Assembles a runtime folder for the hosts from an OBS build rundir.
# libobs resolves ../../data/libobs and ../../core/<module> relative to the
# working directory, so the host must live in <Dest>\bin\64bit.
#
# Profiles:
#   full    - every DLL/EXE from the OBS bin\64bit except obs64.exe (Qt DLLs included)
#   no-qt   - like full but without Qt6*.dll and Qt plugin folders
# -HardLink: OBS files become NTFS hard links to the rundir files (same
#   volume only, almost no extra space). Host executables are always copied.
#   Never edit files inside a hard-linked runtime: that edits the OBS build.
#
# Usage: stage-host-runtime.ps1 -ObsRundir <...\rundir\RelWithDebInfo> -HostExe <libobs-host.exe>
#                               -Dest <runtime dir> [-RuntimeProfile full|no-qt] [-BrowserDll <obs-browser.dll>] [-HardLink]
param(
	[Parameter(Mandatory)] [string] $ObsRundir,
	[Parameter(Mandatory)] [string[]] $HostExe, # one or more host executables
	[Parameter(Mandatory)] [string] $Dest,
	[ValidateSet('full', 'no-qt')] [string] $RuntimeProfile = 'full',
	[string] $BrowserDll = '',
	[switch] $HardLink
)
$ErrorActionPreference = 'Stop'

function Add-RuntimeFile([string]$Source, [string]$Target) {
	New-Item -ItemType Directory -Force (Split-Path $Target -Parent) | Out-Null
	if ($HardLink) { New-Item -ItemType HardLink -Path $Target -Target $Source | Out-Null }
	else { Copy-Item $Source $Target }
}

function Add-RuntimeTree([string]$SourceDir, [string]$TargetDir) {
	Get-ChildItem $SourceDir -Recurse -File | ForEach-Object {
		Add-RuntimeFile $_.FullName (Join-Path $TargetDir $_.FullName.Substring($SourceDir.Length).TrimStart('\'))
	}
}

$srcBin = Join-Path $ObsRundir 'bin\64bit'
$dstBin = Join-Path $Dest 'bin\64bit'
if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest } # removing a hard link leaves the rundir file intact
New-Item -ItemType Directory -Force $dstBin | Out-Null

# OBS frontend-only files the host never needs
$exclude = @('obs64.exe', 'obs64.pdb')
Get-ChildItem $srcBin -File | Where-Object {
	$exclude -notcontains $_.Name -and -not ($RuntimeProfile -eq 'no-qt' -and $_.Name -like 'Qt6*')
} | ForEach-Object { Add-RuntimeFile $_.FullName (Join-Path $dstBin $_.Name) }
Get-ChildItem $srcBin -Directory | Where-Object { $RuntimeProfile -ne 'no-qt' } | ForEach-Object {
	Add-RuntimeTree $_.FullName (Join-Path $dstBin $_.Name) # Qt plugin folders (platforms, styles, ...)
}

Add-RuntimeTree (Join-Path $ObsRundir 'core') (Join-Path $Dest 'core')
Add-RuntimeTree (Join-Path $ObsRundir 'data\libobs') (Join-Path $Dest 'data\libobs')
if (Test-Path (Join-Path $ObsRundir 'data\obs-scripting')) { # Lua script support (WP2)
	Add-RuntimeTree (Join-Path $ObsRundir 'data\obs-scripting') (Join-Path $Dest 'data\obs-scripting')
}

if ($BrowserDll) {
	$target = Join-Path $Dest 'core\obs-browser\obs-browser.dll'
	Remove-Item -Force $target # drop the link/copy first, then copy (never write through a hard link)
	Copy-Item $BrowserDll $target
	"replaced core\obs-browser\obs-browser.dll with $BrowserDll"
}

foreach ($exe in $HostExe) {
	Copy-Item $exe $dstBin
	$pdb = [IO.Path]::ChangeExtension($exe, '.pdb')
	if (Test-Path $pdb) { Copy-Item $pdb $dstBin }
}

$size = (Get-ChildItem $Dest -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
"staged profile=$RuntimeProfile at $Dest ({0:N0} MB listed{1})" -f $size, $(if ($HardLink) { ', OBS files are hard links' } else { '' })
