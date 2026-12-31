# Experimental minimal runtime for libobs-host (no Qt, no browser source).
# Based on the DLLs actually loaded in Phase 2 runs (loaded_module log lines).
#  - bin\64bit: libobs, graphics, FFmpeg and codec DLLs, helper EXEs that
#    libobs plugins start as child processes (encoder probes, ffmpeg muxer)
#  - core: allow-listed modules complete; every other compiled-in core module
#    keeps only its DLL file, because OBS 33.0.3 stops loading core modules at
#    the first missing file even when the module is not on the allow-list
#  - data\libobs: shaders and default effects
# -HardLink: OBS files become NTFS hard links to the rundir files instead of
#   copies (same volume only; almost no extra disk space). Host executables
#   are always copied.
# Usage: stage-minimal-runtime.ps1 -ObsRundir <...> -HostExe <libobs-host.exe> -Dest <dir> [-HardLink]
param(
	[Parameter(Mandatory)] [string] $ObsRundir,
	[Parameter(Mandatory)] [string[]] $HostExe, # one or more host executables
	[Parameter(Mandatory)] [string] $Dest,
	[switch] $HardLink
)
$ErrorActionPreference = 'Stop'

$binFiles = @(
	'obs.dll', 'libobs-d3d11.dll', 'libobs-winrt.dll', 'w32-pthreads.dll', 'zlib.dll',
	'avcodec-62.dll', 'avdevice-62.dll', 'avfilter-11.dll', 'avformat-62.dll', 'avutil-60.dll',
	'swresample-6.dll', 'swscale-9.dll', 'libx264-164.dll', 'srt.dll', 'librist.dll', 'libcurl.dll',
	'obs-nvenc-test.exe', 'obs-qsv-test.exe', 'obs-amf-test.exe', 'obs-ffmpeg-mux.exe')
$allowed = @('image-source', 'nv-filters', 'obs-ffmpeg', 'obs-filters', 'obs-nvenc', 'obs-outputs', 'obs-qsv11',
	'obs-text', 'obs-webrtc', 'obs-transitions', 'obs-x264', 'rtmp-services', 'text-freetype2', 'win-capture', 'win-dshow', 'win-wasapi', 'vlc-video')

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

if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest } # removing a hard link leaves the rundir file intact
$dstBin = Join-Path $Dest 'bin\64bit'
New-Item -ItemType Directory -Force $dstBin | Out-Null
foreach ($f in $binFiles) { Add-RuntimeFile (Join-Path $ObsRundir "bin\64bit\$f") (Join-Path $dstBin $f) }
foreach ($exe in $HostExe) { Copy-Item $exe $dstBin }

Get-ChildItem (Join-Path $ObsRundir 'core') -Directory | ForEach-Object {
	$target = Join-Path $Dest "core\$($_.Name)"
	if ($allowed -contains $_.Name) {
		Add-RuntimeTree $_.FullName $target
	} else {
		Add-RuntimeFile (Join-Path $_.FullName "$($_.Name).dll") (Join-Path $target "$($_.Name).dll")
	}
}
Add-RuntimeTree (Join-Path $ObsRundir 'data\libobs') (Join-Path $Dest 'data\libobs')

$size = (Get-ChildItem $Dest -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
"staged minimal runtime at $Dest ({0:N0} MB listed{1})" -f $size, $(if ($HardLink) { ', OBS files are hard links: almost no extra disk space' } else { '' })
