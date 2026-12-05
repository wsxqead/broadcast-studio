# Loads tests/harness/local.env.ps1 and validates the environment shared by
# all harness scripts. Dot-source it: . "$PSScriptRoot\..\harness-env.ps1"

$localEnv = Join-Path $PSScriptRoot 'local.env.ps1'
if (-not (Test-Path $localEnv)) {
	throw "Missing $localEnv. Copy local.env.example.ps1 to local.env.ps1 and set your paths."
}
. $localEnv

# (PowerShell variable names are case-insensitive: avoid names like $name
# that would overwrite a caller's $Name parameter when dot-sourced.)
foreach ($envVarName in 'BS_OBS_RUNDIR', 'BS_TEST_ROOT', 'BS_MEDIAMTX_EXE', 'BS_FFMPEG_BIN') {
	$envValue = [Environment]::GetEnvironmentVariable($envVarName)
	if ([string]::IsNullOrWhiteSpace($envValue)) { throw "$envVarName is not set in local.env.ps1" }
}
foreach ($p in $env:BS_MEDIAMTX_EXE, (Join-Path $env:BS_FFMPEG_BIN 'ffprobe.exe')) {
	if (-not (Test-Path $p)) { throw "Not found: $p" }
}

$HarnessRoot = $PSScriptRoot
$TestRoot = $env:BS_TEST_ROOT
$Ffmpeg = Join-Path $env:BS_FFMPEG_BIN 'ffmpeg.exe'
$Ffprobe = Join-Path $env:BS_FFMPEG_BIN 'ffprobe.exe'
$MediaMtxConfig = Join-Path $PSScriptRoot 'mediamtx-local-rtmp.yml'
$MediaMtxWorkDir = Join-Path $TestRoot 'mediamtx'
New-Item -ItemType Directory -Force $TestRoot, $MediaMtxWorkDir | Out-Null

# Starts a localhost-only MediaMTX test server. Its log (mediamtx.log) is
# written to the working directory, so the config holds no absolute paths.
# -Index 0 uses the base config (RTMP 1935, API 9997). Index i > 0 writes a
# variant into <BS_TEST_ROOT>\mediamtx\srv<i> with RTMP 1935+i and API
# 9997-10*i, so several servers can run side by side (multistream tests).
function Start-TestServer([int]$Index = 0) {
	$config = $MediaMtxConfig
	$workDir = $MediaMtxWorkDir
	if ($Index -gt 0) {
		$workDir = Join-Path $MediaMtxWorkDir "srv$Index"
		New-Item -ItemType Directory -Force $workDir | Out-Null
		$config = Join-Path $workDir 'mediamtx.yml'
		$text = (Get-Content -Raw $MediaMtxConfig) -replace 'rtmpAddress: 127\.0\.0\.1:1935', "rtmpAddress: 127.0.0.1:$(1935 + $Index)" -replace 'apiAddress: 127\.0\.0\.1:9997', "apiAddress: 127.0.0.1:$(9997 - 10 * $Index)"
		[IO.File]::WriteAllText($config, $text, (New-Object Text.UTF8Encoding $false)) # MediaMTX rejects a BOM
	}
	$p = Start-Process -FilePath $env:BS_MEDIAMTX_EXE -ArgumentList "`"$config`"" -WorkingDirectory $workDir -PassThru -WindowStyle Hidden
	Start-Sleep -Seconds 2
	$listen = @(Get-NetTCPConnection -OwningProcess $p.Id -State Listen -ErrorAction SilentlyContinue)
	$external = @($listen | Where-Object { $_.LocalAddress -notin '127.0.0.1', '::1' })
	if ($external.Count -gt 0) {
		Stop-Process -Id $p.Id
		throw "MediaMTX listens on a non-loopback address: $($external | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" })"
	}
	$udp = @(Get-NetUDPEndpoint -OwningProcess $p.Id -ErrorAction SilentlyContinue)
	if ($udp.Count -gt 0) {
		Stop-Process -Id $p.Id
		throw 'MediaMTX opened UDP endpoints; check that every protocol except RTMP is disabled.'
	}
	return $p
}
