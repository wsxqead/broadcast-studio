# Real (registered) install of the package on this PC, checked and removed again. Run it in your own terminal:
#   pwsh -NoProfile -File verify-registered-install.ps1 -Setup <Onframe-x-setup.exe> -Work <new folder>
# It refuses to start when the program is already installed or running. The installed program is only run with
# --data-dir inside -Work, so your settings are not read or written. Silent uninstall keeps user data.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Work)
$ErrorActionPreference = 'Stop'
$script:pass = 0; $script:fail = 0
function Test-Item2([bool]$Ok, [string]$What) {
    if ($Ok) { $script:pass++; "PASS $What" } else { $script:fail++; "FAIL $What" }
}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\onframe-dev'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\Onframe'
$start = Join-Path ([Environment]::GetFolderPath('Programs')) 'Onframe.lnk'
$desk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Onframe.lnk'
if ((Test-Path $key) -or (Test-Path $dir) -or (Test-Path $start) -or (Test-Path $desk)) { "Already installed: nothing was changed."; exit 2 }
if (Get-Process broadcast-studio-desktop -ErrorAction SilentlyContinue) { "The program is running: close it first. Nothing was changed."; exit 2 }
$old = Join-Path $env:APPDATA 'Broadcast Studio (dev)\settings\app.json'
$new = Join-Path $env:APPDATA 'Onframe (dev)'
$oldHash = if (Test-Path $old) { (Get-FileHash $old).Hash } else { '' }
$newBefore = Test-Path $new
New-Item -ItemType Directory -Force $Work | Out-Null

$p = Start-Process $Setup -ArgumentList '/S' -Wait -PassThru
Test-Item2 ($p.ExitCode -eq 0) "installer exits 0 (got $($p.ExitCode))"
$exe = Join-Path $dir 'runtime\bin\64bit\broadcast-studio-desktop.exe'
try {
    Test-Item2 (Test-Path $exe) "program in $dir"
    $reg = Get-ItemProperty $key -ErrorAction SilentlyContinue
    Test-Item2 ($reg.DisplayName -eq 'Onframe' -and $reg.Publisher -eq 'Onframe') "listed in Apps: $($reg.DisplayName) $($reg.DisplayVersion) ($($reg.Publisher))"
    Test-Item2 (Test-Path $start) 'Start menu shortcut'
    "INFO desktop shortcut: $(Test-Path $desk)"
    $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($start)
    Test-Item2 ($sc.TargetPath -eq $exe) 'shortcut points at the installed program'
    $log = Join-Path $Work 'run.log'
    $a = @('--qt', '--data-dir', "`"$(Join-Path $Work 'data')`"", '--log', "`"$log`"", '--exit-after-ms', '8000')
    $r = Start-Process $exe -ArgumentList $a -WorkingDirectory (Split-Path $exe) -Wait -PassThru
    Test-Item2 ($r.ExitCode -eq 0 -and (Select-String -Path $log -Pattern 'RESULT ok app=desktop' -Quiet)) "installed program starts and exits cleanly (exit $($r.ExitCode))"
    Test-Item2 (Select-String -Path $log -Pattern 'layout: installed=1' -Quiet) 'runs as an installed copy'
}
finally {
    $un = Join-Path $dir 'uninstall.exe'
    if (Test-Path $un) {
        # _?= keeps the uninstaller in place so that waiting for it means it has finished
        $u = Start-Process $un -ArgumentList "/S _?=$dir" -Wait -PassThru
        Test-Item2 ($u.ExitCode -eq 0) "uninstaller exits 0 (got $($u.ExitCode))"
        Remove-Item $un -ErrorAction SilentlyContinue
        if ((Test-Path $dir) -and -not (Get-ChildItem $dir -Force)) { Remove-Item $dir }
    }
}
Test-Item2 (-not (Test-Path $key)) 'uninstall removes the Apps entry'
Test-Item2 (-not (Test-Path $start) -and -not (Test-Path $desk)) 'uninstall removes the shortcuts'
Test-Item2 (-not (Test-Path $dir)) 'uninstall removes the program folder'
$now = if (Test-Path $old) { (Get-FileHash $old).Hash } else { '' }
Test-Item2 ($now -eq $oldHash -and (Test-Path $new) -eq $newBefore) 'your existing settings were not touched'
"REGISTERED-INSTALL: $script:pass passed, $script:fail failed"
exit $script:fail
