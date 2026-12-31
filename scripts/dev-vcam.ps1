<#
Registers or removes the DEVELOPMENT build of the virtual camera (run as administrator).
  pwsh -File scripts/dev-vcam.ps1 -Dll <preview>\runtime\data\onframe-virtualcam\onframe-virtualcam-module64.dll
  pwsh -File scripts/dev-vcam.ps1 -Dll <same> -Remove
The installed program's camera and this one share one class id, so only one can be registered: registering is
refused while the installed camera is there, and removing only removes a registration that points at -Dll.
#>
param([Parameter(Mandatory)][string]$Dll, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$clsid = '{DEE60473-4952-402A-B810-1C10A8B62F1A}'
$Dll = (Resolve-Path -LiteralPath $Dll).Path
$server = "Registry::HKEY_CLASSES_ROOT\CLSID\$clsid\InprocServer32"
$current = if (Test-Path -LiteralPath $server) { (Get-ItemProperty -LiteralPath $server).'(default)' }
if ($Remove) {
    if ($current -ne $Dll) { Write-Host "Not removed: the camera is registered from '$current', not from this DLL."; exit 1 }
}
elseif (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Onframe\VirtualCamera') {
    Write-Host 'Not registered: the installed Onframe virtual camera is present. Remove it first (Windows Settings > Apps).'
    exit 1
}
$arguments = @('/s') + $(if ($Remove) { '/u' }) + "`"$Dll`""
$p = Start-Process -FilePath "$env:SystemRoot\System32\regsvr32.exe" -ArgumentList $arguments -Wait -PassThru
if ($p.ExitCode) { Write-Host "regsvr32 failed ($($p.ExitCode)). Run from an administrator window."; exit 1 }
Write-Host ($(if ($Remove) { 'Removed.' } else { 'Registered.' }))
