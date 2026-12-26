# Starts one long soak (8, 12 or 24 hours) on a copy of a staged program, so a later build does not change what is
# being tested. Records and streams to three local targets (127.0.0.1 only). Keeps the PC from sleeping while it runs.
# Stop safely: create the file named STOP in the work folder shown at start. Evidence (samples.csv, soak.log,
# program logs) stays there;
# build.json names the binaries under test, summary.json the results (resources, frames, reconnects, errors, exit).
# Usage: run-soak.ps1 -Hours 8 [-Stage <staged folder>]
param(
	[Parameter(Mandatory)][ValidateSet(8, 12, 24)][int]$Hours,
	[string]$Stage
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\harness-env.ps1')
if (-not $Stage) { $Stage = Join-Path $env:BS_TEST_ROOT 'wp3\stage-final' }
if (-not (Test-Path (Join-Path $Stage 'runtime\bin\64bit\broadcast-studio-desktop.exe'))) { throw "No staged program in $Stage" }

# The test uses fixed ports, so nothing else of this kind may be running.
if (Get-Process broadcast-studio-desktop, mediamtx -ErrorAction SilentlyContinue) { throw 'Onframe or MediaMTX is already running.' }

$work = Join-Path $env:BS_TEST_ROOT ("wp3\soak-{0}h-{1:yyyyMMdd-HHmmss}" -f $Hours, (Get-Date))
$copy = "$work-program"
# 5 GB free is the test's own stop limit; leave room for the program copy and the recordings.
$free = (Get-PSDrive ([IO.Path]::GetPathRoot($work).Substring(0, 1))).Free
if ($free -lt 40GB) { throw ("Only {0:N0} GB free; a long run needs 40 GB." -f ($free / 1GB)) }
robocopy $Stage $copy /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "copy failed ($LASTEXITCODE)" }

Add-Type -Namespace Onframe -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
[void][Onframe.Power]::SetThreadExecutionState([uint32]'0x80000001') # continuous + system required
try {
	$env:BS_PREVIEW = $copy.Replace('\', '/')
	"Work folder: $work"
	"Stop safely: New-Item -ItemType File '$work\STOP'"
	node (Join-Path $PSScriptRoot 'soak.mjs') $work hold --minutes ($Hours * 60) --targets 3 --complex
	$code = $LASTEXITCODE
} finally {
	[void][Onframe.Power]::SetThreadExecutionState([uint32]'0x80000000')
}
"Finished with exit code $code. Results: $work"
exit $code
