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
#include <mutex>
#include <vector>

#include <windows.h>

struct obs_display;
struct obs_source;
struct obs_weak_source;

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
		// Phase 5.3 (editor): fractional canvas coordinates, also outside the
		// canvas (drags), canvas units per physical pixel, modifier keys.
		double fx, fy;
		double canvas_per_px;
		bool shift, ctrl, alt;
		// Phase 6.1 (studio mode): the pointer is over the Program half (read only, not editable).
		bool program_side = false;
	};
	// Returns the cursor to show (a system cursor id such as IDC_SIZEALL; nullptr = arrow).
	using PointerFn = std::function<LPCWSTR(const Pointer &)>;
	// Key press while the preview has the keyboard focus; true = used.
	using KeyFn = std::function<bool(int vk, bool shift, bool ctrl, bool alt)>;
	// Where the canvas is drawn (physical pixels), for the editing overlay.
	struct OverlayView {
		uint32_t cx, cy; // window size
		int x, y, w, h;  // letterboxed canvas rectangle
		float scale;     // window pixels per canvas unit
		float dpi;       // physical pixels per CSS pixel
	};
	// Called on the libobs graphics thread after the program frame is drawn.
	using OverlayFn = std::function<void(const OverlayView &)>;

	PreviewHost() = default;
	~PreviewHost();
	PreviewHost(const PreviewHost &) = delete;
	PreviewHost &operator=(const PreviewHost &) = delete;

	bool create(HWND parent, PointerFn on_pointer, KeyFn on_key);
	void set_overlay(OverlayFn fn) { overlay_ = std::move(fn); } // before attach_display
	bool attach_display(); // after libobs video is initialized
	// Physical pixel rectangle relative to the parent's client area. holes:
	// rectangles relative to the preview window (physical pixels) that are cut
	// out of it so HTML overlays above the preview stay visible.
	void set_bounds(int x, int y, int width, int height, bool visible, const std::vector<RECT> &holes = {});
	// Studio mode (Phase 6.1): the window shows two halves side by side - Preview
	// (left: the prepared scene, editable) and Program (right: what the outputs
	// get, obs_render_main_texture). Off: the whole window is Program, as before.
	// `preview_scene` (may be null) is held weakly; drawn on the graphics thread.
	// solo: the whole window shows and edits `preview_scene` at its own size (a portrait scene).
	void set_studio(bool enabled, obs_source *preview_scene, bool solo = false, int solo_inset = 0, bool vertical = false);
	bool studio() const { return studio_.load(); }
	// A source is shown for its filters only (nothing on it can be edited).
	bool key_repeat() const { return key_repeat_; } // the key being handled is held down, not pressed anew
	bool look_only() const { return solo_.load() && solo_inset_.load() >= 0; }
	// Preview zoom (1 = fit the window, up to 8x) and the offset of the picture from the centre in
	// window pixels. In studio mode it applies to the Preview half; Program always fits its half.
	struct Zoom {
		float zoom = 1.0f, x = 0.0f, y = 0.0f;
		int mode = 0; // 0 fit the window (times zoom), 1 canvas pixels 1:1, 2 output pixels 1:1
	};
	Zoom zoom() const;
	void set_zoom(float zoom, float pan_x, float pan_y); // clamped to the window
	void zoom_at(float factor, int client_x, int client_y); // the canvas point under the cursor stays
	void set_scale_mode(int mode);                         // pan is reset
	/** Files dropped onto the preview window. */
	void set_drop(std::function<void(std::vector<std::string>)> fn) { on_files_ = std::move(fn); }
	void pan_by(float dx, float dy);
	void set_dpi(double dpi) { dpi_.store(static_cast<float>(dpi > 0 ? dpi : 1.0)); }
	void destroy_display(); // before obs_shutdown and before the HWND goes
	void destroy_window();
	// WP2: the preview in its own window (resizable, on any monitor). Editing by dragging and the keys keep
	// working there; the rectangle the UI reports is remembered and used again when it comes back.
	// `on_closed` runs when the user closes that window.
	bool detach(HWND owner, const wchar_t *title, std::function<void()> on_closed, const RECT *saved = nullptr);
	bool window_rect(RECT &normal) const; // of the detached window
	HWND window() const { return container_; }
	void on_window_left(std::function<void(const RECT &)> remember) { remember_ = std::move(remember); }
	std::function<void(const RECT &)> remember_;
	void attach();
	bool detached() const { return container_ != nullptr; }

	// Test automation (development mode): the same window messages a real
	// mouse/keyboard produces, at canvas coordinates, sent to this window.
	// shift/ctrl/alt stand in for the keyboard state that sent messages cannot carry.
	bool inject_pointer(const char *kind, int button, double canvas_x, double canvas_y, bool shift, bool ctrl, bool alt);
	bool inject_key(int vk, bool shift, bool ctrl);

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
	void place(int x, int y, int width, int height, bool visible, const std::vector<RECT> &holes);
	void fill_container();
	static LRESULT CALLBACK container_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	struct Area;
	bool edit_area(uint32_t cx, uint32_t cy, Area &out) const;
	RECT edit_rect(uint32_t cx, uint32_t cy) const; // the part of the window zoom and pan work in
	void pointer(UINT msg, WPARAM wparam, LPARAM lparam);

	HWND hwnd_ = nullptr;
	obs_display *display_ = nullptr;
	PointerFn on_pointer_;
	KeyFn on_key_;
	OverlayFn overlay_;
	RECT bounds_{};
	bool visible_ = false;
	std::vector<RECT> holes_;
	HWND parent_ = nullptr, container_ = nullptr;
	std::function<void()> on_closed_;
	struct Wanted {
		int x = 0, y = 0, width = 1, height = 1;
		bool visible = false;
		std::vector<RECT> holes;
	} wanted_; // what the UI asked for last
	std::atomic<uint64_t> frames_drawn_{0};
	bool key_repeat_ = false;
	std::atomic<float> dpi_{1.0f};
	std::atomic<bool> studio_{false};
	mutable std::mutex preview_mutex_;
	obs_weak_source *preview_scene_ = nullptr; // under preview_mutex_
	std::atomic<bool> solo_{false};
	std::atomic<bool> vertical_{false}; // studio mode: Preview above Program
	std::atomic<int> solo_inset_{0}; // pixels at the right hidden by a floating panel
	std::function<void(std::vector<std::string>)> on_files_;
	mutable std::mutex zoom_mutex_;
	Zoom zoom_;
	POINT pan_from_{};
	bool panning_ = false;
	obs_source *solo_scene() const; // a new reference, or null
	LPCWSTR cursor_ = nullptr;
	bool tracking_leave_ = false;
	bool test_shift_ = false, test_ctrl_ = false, test_alt_ = false;
	// Phase 5.6 diagnostics: pointer messages that do not come from inject_pointer while an injected drag is active.
	bool injecting_ = false, injected_drag_ = false, injecting_key_ = false;
	int foreign_in_drag_ = 0;
};
