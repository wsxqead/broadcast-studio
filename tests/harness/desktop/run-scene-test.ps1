# Phase 5.2 scene/source scenario through the real desktop host (unattended).
# Runs the app with the Vite dev UI at ?sceneTest=<Mode>; the UI runs the
# scenario (components/SceneTest.tsx), writes "UI: SCENETEST ..." lines into
# the host log and quits the app. This script starts/stops the local test
# servers, waits for the exit, and summarizes the log.
# Requires: `npm run dev` in apps/desktop/ui (http://127.0.0.1:5173), a staged
# preview folder (scripts/stage-desktop.ps1).
# Usage: run-scene-test.ps1 -Preview <folder> -Mode 1|2 -Work <folder> [-Fresh] [-CleanupCredentials]
# -Test: sceneTest (5.2), configTest (5.1), editorTest (5.3), audioTest (5.4).
# -Fresh also removes the test keys of the old settings folder first (its own scope only).
param(
	[Parameter(Mandatory)] [string] $Preview,
	[Parameter(Mandatory)] [ValidateSet(1, 2)] [int] $Mode,
	[string] $Test = 'sceneTest',
	[Parameter(Mandatory)] [string] $Work,
	[switch] $Fresh,
	[string] $DialogFile = '', # answers file dialogs (configTest export/import)
	[switch] $CleanupCredentials,
	[int] $TimeoutSec = 300
)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $Preview 'runtime\bin\64bit\broadcast-studio-desktop.exe'
$settings = Join-Path $Work 'settings'
$log = Join-Path $Work "$Test-$Mode.log"
$rec = Join-Path $Work 'recordings'
$summary = Join-Path $Work "$Test-$Mode.summary.txt"
function Remove-TestKeys {
	# Phase 5.4: the app deletes the credentials of this settings folder's scope
	# (app.json credentialScope) and nothing else; result line "CREDENTIALS purged n".
	$purgeLog = Join-Path $Work 'purge.log'
	Start-Process -FilePath $exe -ArgumentList @('--purge-credentials', '--settings-dir', $settings, '--log', $purgeLog) -WorkingDirectory (Split-Path $exe) -Wait
	(Get-Content $purgeLog -Encoding utf8 | Select-String 'CREDENTIALS' | Select-Object -Last 1).Line -replace '^.*\] ', ''
}
if ($Fresh -and (Test-Path $settings)) {
	Remove-TestKeys
	Remove-Item -Recurse -Force $settings
}
New-Item -ItemType Directory -Force $Work, $rec | Out-Null
if (Test-Path $log) { Remove-Item $log }

& (Join-Path $Preview 'tools\servers.ps1') start | Out-Host
try {
	$appArgs = @('--qt', '--dev-url', "http://127.0.0.1:5173/?$Test=$Mode&autoQuit=1", '--settings-dir', $settings, '--webview-data', (Join-Path $Work 'webview-data'), '--log', $log, '--recordings', $rec)
	if ($DialogFile) { $appArgs += @('--dialog-file', $DialogFile) }
	$p = Start-Process -FilePath $exe -ArgumentList $appArgs -WorkingDirectory (Split-Path $exe) -PassThru
	if (-not $p.WaitForExit($TimeoutSec * 1000)) {
		# Our own process (started above, PID known): stop it.
		Stop-Process -Id $p.Id -Force
		throw "timeout after $TimeoutSec s (pid $($p.Id) stopped)"
	}
	Start-Sleep -Seconds 2
	# Browser source helper processes started from this runtime must be gone.
	$runtime = (Resolve-Path (Join-Path $Preview 'runtime')).Path
	$left = @(Get-Process obs-browser-page -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($runtime, 'OrdinalIgnoreCase') })
} finally {
	& (Join-Path $Preview 'tools\servers.ps1') stop | Out-Null
	# On exit and on errors: this settings folder's scope only (Phase 5.4, done by the app).
	if ($CleanupCredentials -and (Test-Path $settings)) { Remove-TestKeys | Out-Null }
}

$lines = Get-Content $log -Encoding utf8
$steps = @($lines | Select-String -Pattern 'UI: [A-Z]+TEST (PASS|FAIL) ' | ForEach-Object { $_.Line -replace '^.*UI: ', '' })
$result = ($lines | Select-String -Pattern 'UI: [A-Z]+TEST RESULT' | Select-Object -Last 1).Line -replace '^.*UI: ', ''
$allocs = ($lines | Select-String -Pattern 'RESULT ok app=desktop bnum_allocs=(\d+)' | Select-Object -Last 1)
$errors = @($lines | Select-String -Pattern '\[(ERROR|error)\]|crash' | Select-Object -First 20 | ForEach-Object { $_.Line })
$recording = ($lines | Select-String -Pattern 'UI: SCENETEST RECORDING (.+)$' | Select-Object -Last 1)
$out = @(
	"mode=$Mode exit=$($p.ExitCode)"
	$result
	"shutdown: $(if ($allocs) { $allocs.Matches[0].Value } else { 'no RESULT line' })"
	"obs-browser-page left: $($left.Count)"
	"recording: $(if ($recording) { $recording.Matches[0].Groups[1].Value } else { '-' })"
	'--- steps'
	$steps
	'--- error lines (first 20)'
	$errors
)
$out | Set-Content -Encoding utf8 $summary
$out | Select-Object -First 6

