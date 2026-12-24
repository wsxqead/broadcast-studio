# Captures one UI state of the desktop app (Phase 5.2). Runs the app with the
# Vite dev UI at ?shot=<Shot>, waits, captures ONLY windows of the process this
# script started (PID checked, window class checked) with PrintWindow, then
# closes the app. No screen copy, no other program's windows are touched
# (CLAUDE.md §13).
#   -Shot addSource|menu|props   main window capture
#   -Shot fileDialog|export      waits for the native file dialog (#32770) of our
#                                process, captures it, cancels it (WM_CLOSE)
# Requires `npm run dev` in apps/desktop/ui.
param(
	[Parameter(Mandatory)] [string] $Preview,
	[Parameter(Mandatory)] [string] $Shot,
	[Parameter(Mandatory)] [string] $Out,      # PNG path
	[Parameter(Mandatory)] [string] $Settings, # settings folder (test copy)
	[int] $WaitMs = 6000,
	[int] $DevPort = 5173,       # dev server port (a second server can serve a baseline copy)
	[int] $ClientWidth = 0,      # >0: resize OUR main window so its client area is this many CSS px (Phase 12 layout checks)
	[int] $ClientHeight = 0,
	[string] $Query = '',        # extra URL query, e.g. '&obsDir=...'
	[string[]] $ExtraArgs = @()  # extra app arguments, e.g. --obs-config-dir <synthetic folder>
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class BsWin {
	public delegate bool EnumProc(IntPtr h, IntPtr l);
	[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
	[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
	[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
	[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int h2, uint flags);
	[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
	[DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
	[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
	[DllImport("user32.dll")] public static extern IntPtr PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
	public static List<IntPtr> Windows(uint pid, string cls) {
		var list = new List<IntPtr>();
		EnumWindows((h, l) => {
			uint p; GetWindowThreadProcessId(h, out p);
			if (p == pid && IsWindowVisible(h)) {
				var sb = new StringBuilder(256); GetClassName(h, sb, 256);
				if (sb.ToString() == cls) list.Add(h);
			}
			return true;
		}, IntPtr.Zero);
		return list;
	}
}
'@

function Save-Window([IntPtr] $h, [string] $path) {
	$r = New-Object BsWin+RECT
	[void][BsWin]::GetWindowRect($h, [ref] $r)
	$bmp = New-Object System.Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
	$g = [System.Drawing.Graphics]::FromImage($bmp)
	$dc = $g.GetHdc()
	$ok = [BsWin]::PrintWindow($h, $dc, 2) # PW_RENDERFULLCONTENT
	$g.ReleaseHdc($dc); $g.Dispose()
	$bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
	return $ok
}

$exe = Join-Path $Preview 'runtime\bin\64bit\broadcast-studio-desktop.exe'
$log = [IO.Path]::ChangeExtension($Out, '.log')
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$appArgs = @('--qt', '--dev-url', "http://127.0.0.1:$DevPort/?shot=$Shot$Query", '--settings-dir', $Settings, '--webview-data', "$Settings-webview", '--log', $log) + $ExtraArgs
$p = Start-Process -FilePath $exe -ArgumentList $appArgs -WorkingDirectory (Split-Path $exe) -PassThru
try {
	$main = $null
	for ($i = 0; $i -lt 100 -and -not $main; $i++) {
		Start-Sleep -Milliseconds 200
		$main = [BsWin]::Windows([uint32]$p.Id, 'BroadcastStudioMainWindow') | Select-Object -First 1
	}
	if (-not $main) { throw "main window of pid $($p.Id) not found: stopping (no capture)" }
	if ($ClientWidth -gt 0 -and $ClientHeight -gt 0) {
		# Only the window of the process this script started (PID + class checked above).
		$scale = [BsWin]::GetDpiForWindow($main) / 96.0
		$wantW = [int]($ClientWidth * $scale); $wantH = [int]($ClientHeight * $scale)
		$flags = 0x0002 -bor 0x0004 -bor 0x0010 # SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE
		[void][BsWin]::SetWindowPos($main, [IntPtr]::Zero, 0, 0, $wantW, $wantH, $flags)
		$o = New-Object BsWin+RECT; $c = New-Object BsWin+RECT
		[void][BsWin]::GetWindowRect($main, [ref] $o); [void][BsWin]::GetClientRect($main, [ref] $c)
		$dw = ($o.Right - $o.Left) - $c.Right; $dh = ($o.Bottom - $o.Top) - $c.Bottom
		[void][BsWin]::SetWindowPos($main, [IntPtr]::Zero, 0, 0, $wantW + $dw, $wantH + $dh, $flags)
		"window resized to client ${ClientWidth}x${ClientHeight} css px (dpi scale $scale)"
	}
	Start-Sleep -Milliseconds $WaitMs
	if ($Shot -in 'fileDialog', 'export') {
		$dlg = $null
		for ($i = 0; $i -lt 50 -and -not $dlg; $i++) {
			$dlg = [BsWin]::Windows([uint32]$p.Id, '#32770') | Select-Object -First 1
			if (-not $dlg) { Start-Sleep -Milliseconds 200 }
		}
		if (-not $dlg) { "file dialog of pid $($p.Id): NOT shown" } else {
			"file dialog of pid $($p.Id): shown (hwnd $dlg), PrintWindow $(Save-Window $dlg $Out)"
			Start-Sleep -Milliseconds 300
			[void][BsWin]::PostMessage($dlg, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE = cancel
			Start-Sleep -Milliseconds 800
		}
	} else {
		"main window of pid $($p.Id) (hwnd $main), PrintWindow $(Save-Window $main $Out)"
	}
} finally {
	if (-not $p.HasExited) {
		$m = [BsWin]::Windows([uint32]$p.Id, 'BroadcastStudioMainWindow') | Select-Object -First 1
		if ($m) { [void][BsWin]::PostMessage($m, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
		if (-not $p.WaitForExit(60000)) { Stop-Process -Id $p.Id -Force }
	}
}
Select-String -Path $log -Pattern 'DEVSHOT|MEASURE|bnum_allocs=' | ForEach-Object { $_.Line -replace '^\d+ \[HOST\] ', '' }
