#include "preview_host.hpp"

#include "host_log.hpp"

#include <obs.h>

#include <windowsx.h>

#include <algorithm>

namespace {

constexpr wchar_t kClassName[] = L"BroadcastStudioPreview";

void client_size(HWND hwnd, uint32_t &cx, uint32_t &cy)
{
	RECT rc;
	GetClientRect(hwnd, &rc);
	cx = static_cast<uint32_t>(std::max<LONG>(1, rc.right - rc.left));
	cy = static_cast<uint32_t>(std::max<LONG>(1, rc.bottom - rc.top));
}

// Letterbox rectangle of the canvas inside a cx*cy area.
struct View {
	int x, y, cx, cy;
	float scale;
};

View fit(uint32_t cx, uint32_t cy, uint32_t base_w, uint32_t base_h)
{
	const float scale = std::min(static_cast<float>(cx) / base_w, static_cast<float>(cy) / base_h);
	View v;
	v.cx = static_cast<int>(base_w * scale);
	v.cy = static_cast<int>(base_h * scale);
	v.x = (static_cast<int>(cx) - v.cx) / 2;
	v.y = (static_cast<int>(cy) - v.cy) / 2;
	v.scale = scale;
	return v;
}

} // namespace

PreviewHost::~PreviewHost()
{
	destroy_display();
	destroy_window();
}

bool PreviewHost::create(HWND parent, PointerFn on_pointer)
{
	on_pointer_ = std::move(on_pointer);
	HINSTANCE inst = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.style = CS_HREDRAW | CS_VREDRAW;
	wc.lpfnWndProc = window_proc;
	wc.hInstance = inst;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.lpszClassName = kClassName;
	RegisterClassExW(&wc);
	// Hidden until the UI reports where the preview area is.
	hwnd_ = CreateWindowExW(0, kClassName, L"", WS_CHILD | WS_CLIPSIBLINGS, 0, 0, 16, 16, parent, nullptr, inst, this);
	return hwnd_ != nullptr;
}

bool PreviewHost::attach_display()
{
	if (!hwnd_ || display_)
		return display_ != nullptr;
	gs_init_data info = {};
	info.window.hwnd = hwnd_;
	client_size(hwnd_, info.cx, info.cy);
	info.format = GS_BGRA;
	info.zsformat = GS_ZS_NONE;
	display_ = obs_display_create(&info, 0xFF181818);
	if (!display_) {
		host_log::error("preview: obs_display_create failed");
		return false;
	}
	obs_display_add_draw_callback(display_, draw, this);
	obs_display_set_enabled(display_, visible_);
	host_log::info("preview: obs_display attached");
	return true;
}

void PreviewHost::set_bounds(int x, int y, int width, int height, bool visible, const std::vector<RECT> &holes)
{
	if (!hwnd_)
		return;
	width = std::max(1, width);
	height = std::max(1, height);
	const RECT next{x, y, x + width, y + height};
	const bool moved = !EqualRect(&next, &bounds_);
	bounds_ = next;
	if (moved) {
		// HWND_TOP: stay above the WebView2 child (airspace rule).
		SetWindowPos(hwnd_, HWND_TOP, x, y, width, height, SWP_NOACTIVATE);
		if (display_)
			obs_display_resize(display_, static_cast<uint32_t>(width), static_cast<uint32_t>(height));
	}
	const bool holes_changed = holes.size() != holes_.size() ||
				   !std::equal(holes.begin(), holes.end(), holes_.begin(),
					       [](const RECT &a, const RECT &b) { return EqualRect(&a, &b) != FALSE; });
	if (holes_changed || (moved && !holes_.empty())) {
		holes_ = holes;
		apply_region();
	}
	if (visible != visible_) {
		visible_ = visible;
		ShowWindow(hwnd_, visible ? SW_SHOWNA : SW_HIDE);
		if (display_)
			obs_display_set_enabled(display_, visible); // no rendering while hidden
	}
}

void PreviewHost::apply_region()
{
	// The window region decides where this child window is drawn and where it
	// receives mouse input. The D3D11 flip-model swap chain of obs_display is
	// clipped by it too (verified in Phase 4.1, docs/25): inside a hole the
	// WebView2 content below is visible and gets the clicks.
	if (holes_.empty()) {
		SetWindowRgn(hwnd_, nullptr, TRUE); // whole window again
		return;
	}
	const int w = bounds_.right - bounds_.left, h = bounds_.bottom - bounds_.top;
	HRGN region = CreateRectRgn(0, 0, w, h);
	for (const RECT &r : holes_) {
		HRGN hole = CreateRectRgn(r.left, r.top, r.right, r.bottom);
		CombineRgn(region, region, hole, RGN_DIFF);
		DeleteObject(hole);
	}
	if (!SetWindowRgn(hwnd_, region, TRUE)) // the system owns the region on success
		DeleteObject(region);
}

void PreviewHost::destroy_display()
{
	if (!display_)
		return;
	obs_display_remove_draw_callback(display_, draw, this);
	obs_display_destroy(display_);
	display_ = nullptr;
	host_log::info("preview: obs_display destroyed (frames drawn %llu)",
		       static_cast<unsigned long long>(frames_drawn_.load()));
}

void PreviewHost::destroy_window()
{
	if (hwnd_) {
		DestroyWindow(hwnd_);
		hwnd_ = nullptr;
	}
}

void PreviewHost::draw(void *param, uint32_t cx, uint32_t cy)
{
	// libobs graphics thread.
	auto *self = static_cast<PreviewHost *>(param);
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return;
	const View v = fit(cx, cy, ovi.base_width, ovi.base_height);
	gs_viewport_push();
	gs_projection_push();
	gs_ortho(0.0f, static_cast<float>(ovi.base_width), 0.0f, static_cast<float>(ovi.base_height), -100.0f, 100.0f);
	gs_set_viewport(v.x, v.y, v.cx, v.cy);
	obs_render_main_texture();
	gs_projection_pop();
	gs_viewport_pop();
	self->frames_drawn_.fetch_add(1);
}

bool PreviewHost::to_canvas(LPARAM lparam, int &x, int &y) const
{
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return false;
	uint32_t cx, cy;
	client_size(hwnd_, cx, cy);
	const View v = fit(cx, cy, ovi.base_width, ovi.base_height);
	const int px = GET_X_LPARAM(lparam) - v.x;
	const int py = GET_Y_LPARAM(lparam) - v.y;
	if (px < 0 || py < 0 || px >= v.cx || py >= v.cy || v.scale <= 0.0f)
		return false;
	x = static_cast<int>(px / v.scale);
	y = static_cast<int>(py / v.scale);
	return true;
}

LRESULT CALLBACK PreviewHost::window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
	}
	auto *self = reinterpret_cast<PreviewHost *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	switch (msg) {
	case WM_ERASEBKGND:
		return 1; // libobs paints the whole client area
	case WM_MOUSEMOVE:
	case WM_LBUTTONDOWN:
	case WM_LBUTTONUP:
	case WM_RBUTTONDOWN:
	case WM_RBUTTONUP: {
		if (self && self->on_pointer_) {
			Pointer p{};
			p.kind = msg == WM_MOUSEMOVE ? "move" : (msg == WM_LBUTTONUP || msg == WM_RBUTTONUP) ? "up" : "down";
			p.button = (msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP) ? 2 : 0;
			p.view_x = GET_X_LPARAM(lparam);
			p.view_y = GET_Y_LPARAM(lparam);
			p.in_canvas = self->to_canvas(lparam, p.canvas_x, p.canvas_y);
			self->on_pointer_(p);
		}
		return 0;
	}
	default:
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	}
}
