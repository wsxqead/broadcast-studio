#pragma once

#include <atomic>
#include <cstdint>
#include <string>

#include <windows.h>

struct obs_display;

// Minimal Win32 top-level window whose client area is rendered by libobs
// through obs_display (GPU swap chain on the HWND, no frame copies to the
// CPU). Validation only: no UI controls.
class PreviewWindow {
public:
	PreviewWindow() = default;
	~PreviewWindow();
	PreviewWindow(const PreviewWindow &) = delete;
	PreviewWindow &operator=(const PreviewWindow &) = delete;

	bool create(int width, int height, const wchar_t *title);
	bool attach_display();
	// Removes the draw callback and destroys the swap chain. Must run before
	// obs_shutdown() and before the HWND is destroyed.
	void destroy_display();
	void destroy_window();

	void resize_client(int width, int height);
	void minimize();
	void restore();

	// Grabs the on-screen client area (window brought to top first) as a BMP.
	bool save_screenshot(const std::string &path);

	HWND hwnd() const { return hwnd_; }
	uint64_t frames_drawn() const { return frames_drawn_.load(); }
	bool close_requested() const { return close_requested_.load(); }
	bool is_minimized() const { return IsIconic(hwnd_) != FALSE; }

private:
	static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	static void draw(void *param, uint32_t cx, uint32_t cy);

	HWND hwnd_ = nullptr;
	obs_display *display_ = nullptr;
	std::atomic<uint64_t> frames_drawn_{0};
	std::atomic<bool> close_requested_{false};
};
