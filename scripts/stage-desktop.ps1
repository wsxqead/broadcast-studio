# Builds the double-click development folder of the desktop app (Phase 4):
#   <Dest>\runtime   full OBS runtime (Browser Source + Qt DLLs), NTFS hard
#                    links to the OBS build (almost no extra space) + the app exe
#   <Dest>\ui        built React UI (npm run build)
#   <Dest>\assets    test pattern, tone, local browser test page
#   <Dest>\servers   localhost-only MediaMTX configs, <Dest>\tools  scripts
# Paths come from tests/harness/local.env.ps1 and CMakeUserPresets.json (git-ignored).
# Usage: stage-desktop.ps1 -Dest <folder> [-SkipUiBuild] [-Copy]
param(
	[Parameter(Mandatory)] [string] $Dest,
	[switch] $SkipUiBuild,
	[switch] $Copy
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
. (Join-Path $repo 'tests\harness\harness-env.ps1')

$preset = Get-Content (Join-Path $repo 'CMakeUserPresets.json') -Raw | ConvertFrom-Json
$binaryDir = $preset.configurePresets[0].binaryDir
$exe = Join-Path $binaryDir 'apps\desktop\native\RelWithDebInfo\broadcast-studio-desktop.exe'
if (-not (Test-Path $exe)) { throw "not built yet: $exe" }

$ui = Join-Path $repo 'apps\desktop\ui'
if (-not $SkipUiBuild) {
	Push-Location $ui
	try { & npm run build | Out-Host; if ($LASTEXITCODE -ne 0) { throw 'UI build failed' } } finally { Pop-Location }
}
if (-not (Test-Path (Join-Path $ui 'dist\index.html'))) { throw 'UI not built (apps\desktop\ui\dist)' }

New-Item -ItemType Directory -Force $Dest | Out-Null
$stageArgs = @{ ObsRundir = $env:BS_OBS_RUNDIR; HostExe = @($exe); Dest = (Join-Path $Dest 'runtime'); RuntimeProfile = 'full' }
if (-not $Copy) { $stageArgs.HardLink = $true }
& (Join-Path $PSScriptRoot 'stage-host-runtime.ps1') @stageArgs

$uiDest = Join-Path $Dest 'ui'
if (Test-Path $uiDest) { Remove-Item -Recurse -Force $uiDest }
Copy-Item -Recurse (Join-Path $ui 'dist') $uiDest

$assets = Join-Path $Dest 'assets'
New-Item -ItemType Directory -Force $assets | Out-Null
foreach ($f in 'test-pattern.png', 'tone-1khz.wav') { Copy-Item (Join-Path $TestRoot "assets\$f") $assets -Force }
# Phase 5.4 sync check clip (tests/harness/make-sync-clip.ps1); optional for normal use.
$clip = Join-Path $TestRoot 'assets\sync-flash.mkv'
if (Test-Path $clip) { Copy-Item $clip $assets -Force }
Copy-Item (Join-Path $repo 'tests\harness\assets\browser-qt-test.html') $assets -Force

$tpl = Join-Path $PSScriptRoot 'desktop'
# Onframe's virtual camera filter (registered by the user, never by staging).
$vcam = Join-Path $Dest 'runtime\data\onframe-virtualcam'
New-Item -ItemType Directory -Force $vcam | Out-Null
Copy-Item (Join-Path $TestRoot '..\build\broadcast-studio\apps\desktop\native\virtualcam\RelWithDebInfo\onframe-virtualcam-module64.dll') $vcam -Force
# Embeddable Python for .py scripts (PSF license, its LICENSE.txt goes with it). Never the Python of this PC.
$python = if ($env:BS_PYTHON_EMBED) { $env:BS_PYTHON_EMBED } else { Join-Path $TestRoot '..\runtimes\python-3.12.10-embed' }
$pythonDest = Join-Path $Dest 'runtime\data\python-embed'
if (Test-Path (Join-Path $python 'python312.dll')) {
	New-Item -ItemType Directory -Force $pythonDest | Out-Null
	Copy-Item (Join-Path $python '*') $pythonDest -Recurse -Force
}
Copy-Item (Join-Path $tpl '*.cmd') $Dest -Force
Copy-Item (Join-Path $tpl 'README.md') $Dest -Force
New-Item -ItemType Directory -Force (Join-Path $Dest 'tools'), (Join-Path $Dest 'logs'), (Join-Path $Dest 'recordings') | Out-Null
Copy-Item (Join-Path $tpl 'tools\launch.ps1') (Join-Path $Dest 'tools') -Force
$prev = Join-Path $PSScriptRoot 'preview'
Copy-Item (Join-Path $prev 'tools\servers.ps1') (Join-Path $Dest 'tools') -Force
foreach ($c in 'Stop-Test-Servers.cmd', 'Server-Status.cmd', 'Watch-Stream.cmd') { Copy-Item (Join-Path $prev $c) $Dest -Force }
$utf8 = New-Object Text.UTF8Encoding $false
$envText = "# Written by scripts/stage-desktop.ps1 for this PC (not in the repository).`r`n" +
	"`$MediaMtxExe = '$($env:BS_MEDIAMTX_EXE)'`r`n`$FfplayExe = '$(Join-Path $env:BS_FFMPEG_BIN 'ffplay.exe')'`r`n"
[IO.File]::WriteAllText((Join-Path $Dest 'tools\preview.env.ps1'), $envText, $utf8)
$base = Get-Content -Raw (Join-Path $repo 'tests\harness\mediamtx-local-rtmp.yml')
foreach ($i in 0, 1, 2) {
	$dir = Join-Path $Dest "servers\srv$i"
	New-Item -ItemType Directory -Force $dir | Out-Null
	$text = $base -replace 'rtmpAddress: 127\.0\.0\.1:1935', "rtmpAddress: 127.0.0.1:$(1935 + $i)" -replace 'apiAddress: 127\.0\.0\.1:9997', "apiAddress: 127.0.0.1:$(9997 - 10 * $i)"
	[IO.File]::WriteAllText((Join-Path $dir 'mediamtx.yml'), $text, $utf8)
}
"desktop folder ready: $Dest"
