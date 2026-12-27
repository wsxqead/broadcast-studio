#pragma once

// Window and process options of this program only (WP2 bundle 4):
// process priority, hiding our windows from screen capture, always on top and
// the fullscreen interface. Main thread only.

#include <string>

#include <windows.h>

namespace window_options {

// "High" | "AboveNormal" | "Normal" | "BelowNormal" | "Idle" (the choices OBS offers).
// Realtime is deliberately not offered: it can starve the system, including the input and audio drivers.
bool valid_priority(const std::string &name);
// Returns false when Windows refused. Only this process; child processes are not changed.
bool set_priority(const std::string &name);

// Excludes every top-level window of this process from screen capture (display and window capture through
// DWM; Windows 10 2004 or later). Windows created later are covered through a window-shown hook that exists
// only while the option is on. Popups drawn by the browser processes (drop-down lists) are not ours.
bool capture_exclusion_supported();
void set_hidden_from_capture(bool hidden);
bool hidden_from_capture();

// The main window's owned windows (panels, docks, detached preview) follow it.
void set_topmost(HWND hwnd, bool on);

// Borderless window covering the monitor the window is on; the previous placement is restored.
class Fullscreen {
public:
	bool active() const { return active_; }
	void set(HWND hwnd, bool on);
	// Placement to remember at shutdown while fullscreen is on.
	const WINDOWPLACEMENT &restore_placement() const { return placement_; }

private:
	void cover(HWND hwnd);
	bool active_ = false;
	WINDOWPLACEMENT placement_ = {sizeof(WINDOWPLACEMENT)};
	LONG_PTR style_ = 0;
};

} // namespace window_options
