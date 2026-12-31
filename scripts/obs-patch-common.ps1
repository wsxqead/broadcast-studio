# Where Onframe's patched OBS binaries (obs.dll, obs-outputs.dll, obs-browser.dll, obs-ffmpeg.dll) live. Dot-sourced by build-libobs-onframe.ps1 and stage-desktop.ps1,
# after harness-env.ps1 (BS_OBS_RUNDIR = <OBS build>\rundir\<config>).
function Get-OnframeObsPaths {
	$build = Split-Path (Split-Path ([IO.Path]::GetFullPath($env:BS_OBS_RUNDIR)) -Parent) -Parent
	if ((Split-Path $build -Leaf) -notmatch '(\d+\.\d+\.\d+)$') { throw "OBS build folder without a version in its name: $build" }
	$version = $Matches[1]
	$patches = @(Get-ChildItem (Join-Path (Split-Path $PSScriptRoot -Parent) "patches\obs-$version") -Filter *.patch | Sort-Object Name)
	if (-not $patches) { throw "no patches for OBS $version" }
	$hash = ($patches | ForEach-Object { (Get-FileHash $_.FullName -Algorithm SHA256).Hash }) -join ''
	$source = (Get-Content (Join-Path $build 'CMakeCache.txt') | Where-Object { $_ -like 'CMAKE_HOME_DIRECTORY:*' }) -replace '^[^=]*=', ''
	$patchedBuild = "$build-onframe"
	[pscustomobject]@{
		Build         = $build
		PatchedSource = [IO.Path]::GetFullPath("$source-onframe")
		PatchedBuild  = $patchedBuild
		Patches       = $patches
		PatchHash     = $hash
		Dll           = Join-Path $patchedBuild 'libobs\RelWithDebInfo\obs.dll'
		OutputsDll    = Join-Path $patchedBuild 'plugins\obs-outputs\RelWithDebInfo\obs-outputs.dll'
		BrowserDll    = Join-Path $patchedBuild 'plugins\obs-browser\RelWithDebInfo\obs-browser.dll'
		FfmpegDll     = Join-Path $patchedBuild 'plugins\obs-ffmpeg\RelWithDebInfo\obs-ffmpeg.dll'
		VlcDll        = Join-Path $patchedBuild 'plugins\vlc-video\RelWithDebInfo\vlc-video.dll'
		Stamp         = Join-Path $patchedBuild 'onframe-patches.sha256'
	}
}

# Puts the patched DLLs into a staged runtime. Refuses a missing or outdated build: without the patches a
# divided encoder cannot resume from a pause.
function Copy-OnframeLibobs([string]$RuntimeDir) {
	$o = Get-OnframeObsPaths
	if (-not (Test-Path $o.Dll) -or -not (Test-Path $o.OutputsDll) -or -not (Test-Path $o.BrowserDll) -or -not (Test-Path $o.FfmpegDll) -or -not (Test-Path $o.VlcDll) -or -not (Test-Path $o.Stamp) -or (Get-Content $o.Stamp -Raw).Trim() -ne $o.PatchHash) {
		throw 'patched libobs is missing or older than patches\: run scripts\build-libobs-onframe.ps1'
	}
	$files = @{ 'bin\64bit' = $o.Dll; 'core\obs-outputs' = $o.OutputsDll; 'core\obs-browser' = $o.BrowserDll; 'core\obs-ffmpeg' = $o.FfmpegDll; 'core\vlc-video' = $o.VlcDll }
	foreach ($folder in $files.Keys) {
		foreach ($built in $files[$folder], [IO.Path]::ChangeExtension($files[$folder], '.pdb')) {
			$target = Join-Path $RuntimeDir (Join-Path $folder (Split-Path $built -Leaf))
			if (-not (Test-Path (Split-Path $target -Parent))) { throw "not in the staged runtime: $folder" }
			if (Test-Path $target) { Remove-Item -Force $target } # drop the hard link first: never write through it
			Copy-Item $built $target
		}
	}
}
