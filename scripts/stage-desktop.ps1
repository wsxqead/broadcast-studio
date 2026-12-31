# Builds the double-click development folder of the desktop app (Phase 4):
#   <Dest>\runtime   full OBS runtime (Browser Source + Qt DLLs), NTFS hard
#                    links to the OBS build (almost no extra space) + the app exe
#   <Dest>\ui        built React UI (npm run build)
#   <Dest>\assets    test pattern, tone, local browser test page
#   <Dest>\servers   localhost-only MediaMTX configs, <Dest>\tools  scripts
# Nothing in <Dest> is touched while a program from it is running. Everything is built in <Dest>.next and
# checked with --selftest first; only then are the old folders renamed away and the new ones moved in.
# Recordings, logs and settings in <Dest> are never replaced.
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

function Get-ProgramsUsing([string]$Folder) {
	$prefix = [IO.Path]::GetFullPath($Folder).TrimEnd('\') + '\'
	@(Get-CimInstance Win32_Process | Where-Object {
			$_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
		})
}
function Assert-NotRunning([string]$Folder) {
	$running = Get-ProgramsUsing $Folder
	if ($running) {
		throw ("not updated, a program is running from $Folder : " +
			(($running | ForEach-Object { "$($_.Name) (pid $($_.ProcessId))" }) -join ', ') + '. Close it and run this again.')
	}
}
Assert-NotRunning ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dest))
$final = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dest).TrimEnd('\') # relative to $PWD
$Dest = "$final.next"
if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }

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
. (Join-Path $PSScriptRoot 'obs-patch-common.ps1')
Copy-OnframeLibobs $stageArgs.Dest # pinned libobs with Onframe's patches\obs-* fixes

$uiDest = Join-Path $Dest 'ui'
if (Test-Path $uiDest) { Remove-Item -Recurse -Force $uiDest }
Copy-Item -Recurse (Join-Path $ui 'dist') $uiDest

# Co-broadcasting (Cycle 4): the server, its guest pages and the programs it runs. Started by the app only
# while a room is open. Skipped with a warning when a program is not on this PC.
$web = Join-Path $repo 'apps\collab-web\dist'
$node = if ($env:BS_NODE_EXE) { $env:BS_NODE_EXE } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
$livekit = if ($env:BS_LIVEKIT_EXE) { $env:BS_LIVEKIT_EXE } else { Join-Path $TestRoot '..\devtools\livekit\v1.14.1\livekit-server.exe' }
$collab = Join-Path $Dest 'collab'
if ((Test-Path (Join-Path $web 'index.html')) -and $node -and (Test-Path $livekit) -and $env:BS_MEDIAMTX_EXE) {
	New-Item -ItemType Directory -Force (Join-Path $collab 'bin'), (Join-Path $collab 'collab-server'), (Join-Path $collab 'collab-web') | Out-Null
	Copy-Item (Join-Path $repo 'apps\collab-server\src') (Join-Path $collab 'collab-server') -Recurse -Force
	Copy-Item $web (Join-Path $collab 'collab-web') -Recurse -Force
	Copy-Item $node, $livekit, $env:BS_MEDIAMTX_EXE (Join-Path $collab 'bin') -Force
	foreach ($pair in @(@($node, 'node'), @($livekit, 'livekit'), @($env:BS_MEDIAMTX_EXE, 'mediamtx'))) {
		$license = Join-Path (Split-Path $pair[0] -Parent) 'LICENSE'
		if (Test-Path $license) { Copy-Item $license (Join-Path $collab "bin\LICENSE.$($pair[1]).txt") -Force }
	}
} else {
	Write-Warning 'co-broadcast server files were not staged (web build, node, LiveKit or MediaMTX missing)'
}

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
	foreach ($file in 'python312.dll', 'python.exe') {
		$signed = Get-AuthenticodeSignature (Join-Path $python $file)
		if ($signed.Status -ne 'Valid' -or $signed.SignerCertificate.Subject -notmatch '^CN=Python Software Foundation,') {
			throw "not the signed Python from python.org: $file in $python"
		}
	}
	foreach ($module in Get-ChildItem $python -File | Where-Object { $_.Extension -in '.pyd', '.dll' }) {
		if ((Get-AuthenticodeSignature $module.FullName).Status -ne 'Valid') { throw "unsigned file in the Python folder: $($module.Name)" }
	}
	# The standard library is not signable: the hash of the one that was tested (3.12.10).
	if ((Get-FileHash (Join-Path $python 'python312.zip') -Algorithm SHA256).Hash -ne 'FB131C0EF7E35CC5250A74C8CD18744BF4115FB8163710711F3758D7DF3D1F88') { throw "python312.zip is not the tested one in $python" }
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
# The new folder must start and pass its own checks before it replaces anything.
$check = Start-Process -FilePath (Join-Path $Dest 'runtime\bin\64bit\broadcast-studio-desktop.exe') -Wait -PassThru -ArgumentList @(
	'--selftest', ('"{0}"' -f (Join-Path $repo 'apps\desktop\protocol\protocol.json')), '--log', ('"{0}"' -f (Join-Path $Dest 'logs\stage-selftest.log')))
if ($check.ExitCode -ne 0) { throw "not updated: the new build failed its self test (exit $($check.ExitCode)); it is left in $Dest" }

Assert-NotRunning $final # it may have been started while the new folder was built
New-Item -ItemType Directory -Force $final, (Join-Path $final 'logs'), (Join-Path $final 'recordings') | Out-Null
$moved = @()
foreach ($name in 'runtime', 'ui', 'collab') { # left by a run that was cut off
	$old = Join-Path $final "$name.old"
	if (-not (Test-Path $old)) { continue }
	if (Test-Path (Join-Path $final $name)) { Remove-Item -Recurse -Force $old }
	else { Rename-Item $old $name }
}
try {
	foreach ($name in 'runtime', 'ui', 'collab') {
		if (-not (Test-Path (Join-Path $Dest $name))) { continue }
		$target = Join-Path $final $name
		if (Test-Path $target) {
			Rename-Item $target "$name.old" # fails as a whole when a file in it is in use
			$moved += $name
		}
		Move-Item (Join-Path $Dest $name) $target
	}
} catch {
	foreach ($name in $moved) { # put the old folders back
		$target = Join-Path $final $name
		if (Test-Path $target) { Remove-Item -Recurse -Force $target }
		Rename-Item (Join-Path $final "$name.old") $name
	}
	throw "not updated, the old folder is kept: $_"
}
# Plugin settings and the browser source's profile (cookies, sign-ins) live under runtime\config: keep them.
$kept = Join-Path $final 'runtime.old\config'
if (Test-Path $kept) {
	$config = Join-Path $final 'runtime\config'
	if (Test-Path $config) { Remove-Item -Recurse -Force $config } # only what the self test of the new build wrote
	Move-Item $kept $config
}
foreach ($name in $moved) { Remove-Item -Recurse -Force (Join-Path $final "$name.old") }
foreach ($name in 'assets', 'servers', 'tools') {
	New-Item -ItemType Directory -Force (Join-Path $final $name) | Out-Null
	Copy-Item (Join-Path $Dest "$name\*") (Join-Path $final $name) -Recurse -Force
}
Get-ChildItem $Dest -File | Copy-Item -Destination $final -Force
Remove-Item -Recurse -Force $Dest
"desktop folder ready: $final"
