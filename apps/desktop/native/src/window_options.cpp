#include "window_options.hpp"

#include "host_log.hpp"

#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x00000011
#endif

namespace window_options {

namespace {

bool hidden = false;
HWINEVENTHOOK hook = nullptr;

DWORD priority_class(const std::string &name)
{
	if (name == "High")
		return HIGH_PRIORITY_CLASS;
	if (name == "AboveNormal")
		return ABOVE_NORMAL_PRIORITY_CLASS;
	if (name == "Normal")
		return NORMAL_PRIORITY_CLASS;
	if (name == "BelowNormal")
		return BELOW_NORMAL_PRIORITY_CLASS;
	if (name == "Idle")
		return IDLE_PRIORITY_CLASS;
	return 0;
}

void apply_to(HWND h)
{
	DWORD process = 0;
	GetWindowThreadProcessId(h, &process);
	if (process != GetCurrentProcessId() || GetAncestor(h, GA_ROOT) != h)
		return;
	const DWORD want = hidden ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE;
	DWORD now = WDA_NONE;
	if (GetWindowDisplayAffinity(h, &now) && now == want)
		return;
	SetWindowDisplayAffinity(h, want); // refused for some system windows (tooltips): nothing to do
}

BOOL CALLBACK each_window(HWND h, LPARAM)
{
	apply_to(h);
	return TRUE;
}

void CALLBACK window_shown(HWINEVENTHOOK, DWORD, HWND h, LONG object, LONG child, DWORD, DWORD)
{
	if (h && object == OBJID_WINDOW && child == CHILDID_SELF)
		apply_to(h);
}

} // namespace

bool valid_priority(const std::string &name)
{
	return priority_class(name) != 0;
}

bool set_priority(const std::string &name)
{
	const DWORD value = priority_class(name);
	if (!value)
		return false;
	if (GetPriorityClass(GetCurrentProcess()) == value)
		return true;
	const bool ok = SetPriorityClass(GetCurrentProcess(), value) != 0;
	host_log::info("process priority: %s%s", name.c_str(), ok ? "" : " refused by Windows");
	return ok;
}

bool capture_exclusion_supported()
{
	// Build 19041 (Windows 10 2004): the first with WDA_EXCLUDEFROMCAPTURE.
	OSVERSIONINFOEXW v = {sizeof(v)};
	v.dwBuildNumber = 19041;
	const ULONGLONG mask = VerSetConditionMask(0, VER_BUILDNUMBER, VER_GREATER_EQUAL);
	return VerifyVersionInfoW(&v, VER_BUILDNUMBER, mask) != 0;
}

void set_hidden_from_capture(bool value)
{
	value = value && capture_exclusion_supported();
	if (value == hidden)
		return;
	hidden = value;
	if (hidden && !hook)
		hook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, nullptr, window_shown, GetCurrentProcessId(), 0,
				       WINEVENT_OUTOFCONTEXT);
	else if (!hidden && hook) {
		UnhookWinEvent(hook);
		hook = nullptr;
	}
	EnumWindows(each_window, 0);
	host_log::info("windows hidden from screen capture: %s", hidden ? "on" : "off");
}

bool hidden_from_capture()
{
	return hidden;
}

void set_topmost(HWND hwnd, bool on)
{
	SetWindowPos(hwnd, on ? HWND_TOPMOST : HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
}

void Fullscreen::cover(HWND hwnd)
{
	MONITORINFO mi = {sizeof(mi)};
	if (!GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi))
		return;
	const RECT &r = mi.rcMonitor;
	SetWindowPos(hwnd, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top,
		     SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

void Fullscreen::set(HWND hwnd, bool on)
{
	if (on == active_)
		return;
	if (on) {
		if (!GetWindowPlacement(hwnd, &placement_))
			return;
		style_ = GetWindowLongPtrW(hwnd, GWL_STYLE);
		active_ = true;
		// Restored first: a maximized window keeps its frame offsets when only the style changes.
		if (IsZoomed(hwnd))
			ShowWindow(hwnd, SW_RESTORE);
		SetWindowLongPtrW(hwnd, GWL_STYLE, style_ & ~static_cast<LONG_PTR>(WS_OVERLAPPEDWINDOW));
		cover(hwnd);
	} else {
		active_ = false;
		SetWindowLongPtrW(hwnd, GWL_STYLE, style_ | WS_VISIBLE);
		SetWindowPlacement(hwnd, &placement_);
		SetWindowPos(hwnd, nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
	}
}

} // namespace window_options
