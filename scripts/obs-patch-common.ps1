# Where Onframe's patched libobs lives. Dot-sourced by build-libobs-onframe.ps1 and stage-desktop.ps1,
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
		Stamp         = Join-Path $patchedBuild 'onframe-patches.sha256'
	}
}

# Puts the patched obs.dll into a staged runtime. Refuses a missing or outdated build: without the patches a
# divided encoder cannot resume from a pause.
function Copy-OnframeLibobs([string]$RuntimeDir) {
	$o = Get-OnframeObsPaths
	if (-not (Test-Path $o.Dll) -or -not (Test-Path $o.Stamp) -or (Get-Content $o.Stamp -Raw).Trim() -ne $o.PatchHash) {
		throw 'patched libobs is missing or older than patches\: run scripts\build-libobs-onframe.ps1'
	}
	foreach ($name in 'obs.dll', 'obs.pdb') {
		$target = Join-Path $RuntimeDir "bin\64bit\$name"
		if (Test-Path $target) { Remove-Item -Force $target } # drop the hard link first: never write through it
		Copy-Item (Join-Path (Split-Path $o.Dll -Parent) $name) $target
	}
}
