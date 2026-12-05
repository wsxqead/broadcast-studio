#pragma once

// Native GPU preview: a child window of the main window, placed over the
// rectangle the UI reserves for it, rendered by libobs (obs_display, a D3D11
// swap chain on this HWND). Frames never go through the UI: no CPU copies,
// no images sent to JavaScript.
//
// Airspace: a child HWND is always drawn above the WebView2 content in its
// area. Two measures keep HTML overlays usable (docs/25):
//  - floating UI (menus, context menus, popovers, tooltips) reports its
//    rectangles; they are cut out of this window with a window region
//    (SetWindowRgn), so the HTML underneath is visible and clickable there
//    while the rest of the preview keeps rendering;
//  - full-window modal dialogs hide the preview (visible=false).
// Neither affects program output: only this display's rendering is clipped
// or paused, not the canvas, encoders or outputs.

#include <atomic>
#include <cstdint>
#include <functional>
#include <vector>

#include <windows.h>

struct obs_display;

class PreviewHost {
public:
	// Mouse input on the preview, called on the main thread.
	struct Pointer {
		const char *kind;   // "move", "down", "up"
		int button;         // 0 left, 2 right
		bool in_canvas;     // inside the letterboxed video area
		int canvas_x;       // canvas (base resolution) coordinates, valid when in_canvas
		int canvas_y;
		int view_x;         // physical pixels relative to the preview window
		int view_y;
	};
	using PointerFn = std::function<void(const Pointer &)>;

	PreviewHost() = default;
	~PreviewHost();
	PreviewHost(const PreviewHost &) = delete;
	PreviewHost &operator=(const PreviewHost &) = delete;

	bool create(HWND parent, PointerFn on_pointer);
	bool attach_display(); // after libobs video is initialized
	// Physical pixel rectangle relative to the parent's client area. holes:
	// rectangles relative to the preview window (physical pixels) that are cut
	// out of it so HTML overlays above the preview stay visible.
	void set_bounds(int x, int y, int width, int height, bool visible, const std::vector<RECT> &holes = {});
	void destroy_display(); // before obs_shutdown and before the HWND goes
	void destroy_window();

	HWND hwnd() const { return hwnd_; }
	uint64_t frames_drawn() const { return frames_drawn_.load(); }
	RECT bounds() const { return bounds_; }
	bool visible() const { return visible_; }
	size_t hole_count() const { return holes_.size(); }

private:
	static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	static void draw(void *param, uint32_t cx, uint32_t cy);
	bool to_canvas(LPARAM lparam, int &x, int &y) const;
	void apply_region();

	HWND hwnd_ = nullptr;
	obs_display *display_ = nullptr;
	PointerFn on_pointer_;
	RECT bounds_{};
	bool visible_ = false;
	std::vector<RECT> holes_;
	std::atomic<uint64_t> frames_drawn_{0};
};
