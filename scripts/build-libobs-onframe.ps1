# Builds Onframe's libobs (obs.dll), obs-outputs.dll, obs-browser.dll, obs-ffmpeg.dll and vlc-video.dll: the pinned OBS source plus patches\obs-<version>\*.patch.
# The OBS source and its build folder are only read. The patched copy and its build live next to them with the
# suffix "-onframe". An installed OBS is never touched. See patches\obs-33.0.3\README.md.
# Paths come from tests/harness/local.env.ps1 (BS_OBS_RUNDIR) and the OBS build's CMakeCache.txt.
# Usage: build-libobs-onframe.ps1
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
. (Join-Path $repo 'tests\harness\harness-env.ps1')
. (Join-Path $PSScriptRoot 'obs-patch-common.ps1')

$o = Get-OnframeObsPaths
$cache = @{}
foreach ($line in Get-Content (Join-Path $o.Build 'CMakeCache.txt')) {
	if ($line -match '^([A-Za-z0-9_]+)(?::([A-Z]+))?=(.*)$') { $cache[$Matches[1]] = $Matches[3] }
}
$source = $cache['CMAKE_HOME_DIRECTORY']
if (-not (Test-Path (Join-Path $source 'libobs\obs-output.c'))) { throw "OBS source not found: $source" }

# A fresh copy every time (changed files are copied back first), without the prebuilt dependencies.
robocopy $source $o.PatchedSource /MIR /XD (Join-Path $source '.deps') (Join-Path $source 'build_x86') /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
foreach ($patch in $o.Patches) {
	git -C $o.PatchedSource apply --whitespace=nowarn $patch.FullName
	if ($LASTEXITCODE -ne 0) { throw "patch does not apply: $($patch.Name) (see patches README: OBS version change)" }
}

# Same options as the OBS build it replaces a DLL of.
$options = @($cache.Keys | Where-Object { $_ -match '^(ENABLE_|CMAKE_PREFIX_PATH$|CEF_ROOT_DIR$|VIRTUALCAM_GUID$)' } |
		ForEach-Object { "-D$_=$($cache[$_])" })
$cmake = if ($env:BS_CMAKE) { $env:BS_CMAKE } else { $cache['CMAKE_COMMAND'] }
& $cmake -S $o.PatchedSource -B $o.PatchedBuild -G $cache['CMAKE_GENERATOR'] -A $cache['CMAKE_GENERATOR_PLATFORM'] -T $cache['CMAKE_GENERATOR_TOOLSET'] @options
if ($LASTEXITCODE -ne 0) { throw 'configure failed' }
& $cmake --build $o.PatchedBuild --config RelWithDebInfo --target libobs obs-outputs obs-browser obs-ffmpeg vlc-video --parallel 4
if ($LASTEXITCODE -ne 0) { throw 'patched build failed' }
foreach ($dll in $o.Dll, $o.OutputsDll, $o.BrowserDll, $o.FfmpegDll, $o.VlcDll) { if (-not (Test-Path $dll)) { throw "not built: $dll" } }
Set-Content -Path $o.Stamp -Value $o.PatchHash -Encoding ascii
"Onframe libobs: $($o.Dll), obs-outputs.dll, obs-browser.dll, obs-ffmpeg.dll, vlc-video.dll (patches $($o.Patches.Count), $($o.PatchHash.Substring(0, 16)))"
