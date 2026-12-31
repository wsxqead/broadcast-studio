# Freezes or thaws the processes of one virtual participant browser (all of them share its profile folder),
# which is what a participant whose machine or network stalls looks like to the others.
param([Parameter(Mandatory)][string] $Profile, [switch] $Resume)
$api = Add-Type -Name Nt -Namespace Win -PassThru -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
$mine = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Replace('\', '/').Contains($Profile.Replace('\', '/')) })
foreach ($p in $mine) {
	$h = (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue).Handle
	if ($h) { if ($Resume) { [void]$api::NtResumeProcess($h) } else { [void]$api::NtSuspendProcess($h) } }
}
"$($mine.Count)"
