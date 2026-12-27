#include "preview_host.hpp"

#include "host_log.hpp"

#include <obs.hpp>

#include <windowsx.h>

#include <shellapi.h>

#include <algorithm>
#include <cmath>
#include <string>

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

// Scale of the fixed modes in window pixels per canvas pixel (OBS "Canvas" and "Output" preview scaling).
float fixed_scale(int mode)
{
	obs_video_info ovi = {};
	if (mode == 2 && obs_get_video_info(&ovi) && ovi.base_width)
		return static_cast<float>(ovi.output_width) / ovi.base_width;
	return 1.0f;
}

// The fitted picture, enlarged around the window centre and moved by the pan offset.
View zoomed(View v, const PreviewHost::Zoom &z)
{
	if (z.mode && v.scale > 0) { // a fixed size, whatever the window
		const float k = fixed_scale(z.mode) / v.scale;
		PreviewHost::Zoom as = z;
		as.mode = 0;
		as.zoom = k;
		return zoomed(v, as);
	}
	const int cx = static_cast<int>(v.cx * z.zoom), cy = static_cast<int>(v.cy * z.zoom);
	v.x += (v.cx - cx) / 2 + static_cast<int>(z.x);
	v.y += (v.cy - cy) / 2 + static_cast<int>(z.y);
	v.cx = cx;
	v.cy = cy;
	v.scale *= z.zoom;
	return v;
}

// Studio mode: the window is split in two halves with a small gap; the canvas is
// letterboxed in each (x already in window coordinates).
constexpr int kStudioGap = 6;

// The two parts of the window in studio mode: Preview ("left", above when vertical) and Program.
void studio_halves(uint32_t cx, uint32_t cy, bool vertical, RECT &left, RECT &right)
{
	const LONG w = static_cast<LONG>(cx), h = static_cast<LONG>(cy), gap = kStudioGap / 2;
	if (vertical) {
		const LONG half = h / 2;
		left = {0, 0, w, half > gap ? half - gap : half};
		right = {0, half + gap, w, half + gap + left.bottom};
		return;
	}
	const LONG half = w / 2;
	left = {0, 0, half > gap ? half - gap : half, h};
	right = {half + gap, 0, std::max<LONG>(w, half + gap + 1), h};
}

View fit_in(const RECT &area, uint32_t base_w, uint32_t base_h)
{
	View v = fit(static_cast<uint32_t>(std::max<LONG>(1, area.right - area.left)),
		     static_cast<uint32_t>(std::max<LONG>(1, area.bottom - area.top)), base_w, base_h);
	v.x += area.left;
	v.y += area.top;
	return v;
}

// Draws the part of a picture (base_w x base_h, placed at `v`) that lies inside `area`: a zoomed
// Preview half never paints over the Program half.
template<typename Render> void draw_clipped(const View &v, const RECT &area, uint32_t base_w, uint32_t base_h, Render render)
{
	const int x0 = std::max<int>(v.x, area.left), y0 = std::max<int>(v.y, area.top);
	const int x1 = std::min<int>(v.x + v.cx, area.right), y1 = std::min<int>(v.y + v.cy, area.bottom);
	if (x1 <= x0 || y1 <= y0 || v.cx <= 0 || v.cy <= 0)
		return;
	const float kx = static_cast<float>(base_w) / v.cx, ky = static_cast<float>(base_h) / v.cy;
	gs_ortho((x0 - v.x) * kx, (x1 - v.x) * kx, (y0 - v.y) * ky, (y1 - v.y) * ky, -100.0f, 100.0f);
	gs_set_viewport(x0, y0, x1 - x0, y1 - y0);
	render();
}

void draw_black(uint32_t w, uint32_t h)
{
	gs_effect_t *solid = obs_get_base_effect(OBS_EFFECT_SOLID);
	gs_eparam_t *color = gs_effect_get_param_by_name(solid, "color");
	gs_technique_t *tech = gs_effect_get_technique(solid, "Solid");
	vec4 black;
	vec4_set(&black, 0.0f, 0.0f, 0.0f, 1.0f);
	gs_effect_set_vec4(color, &black);
	gs_technique_begin(tech);
	gs_technique_begin_pass(tech, 0);
	gs_draw_sprite(nullptr, 0, w, h);
	gs_technique_end_pass(tech);
	gs_technique_end(tech);
}

} // namespace

// The part of the window the editor works on: the whole window, or the Preview half in studio mode.
struct PreviewHost::Area {
	View view;
};

PreviewHost::Zoom PreviewHost::zoom() const
{
	std::lock_guard<std::mutex> lock(zoom_mutex_);
	return zoom_;
}

void PreviewHost::set_zoom(float zoom, float pan_x, float pan_y)
{
	RECT rc{};
	if (hwnd_) {
		GetClientRect(hwnd_, &rc);
		const RECT part = edit_rect(static_cast<uint32_t>(rc.right), static_cast<uint32_t>(rc.bottom));
		rc = {0, 0, part.right - part.left, part.bottom - part.top};
	}
	obs_video_info ovi = {};
	const bool video = obs_get_video_info(&ovi);
	std::lock_guard<std::mutex> lock(zoom_mutex_);
	zoom_.zoom = std::clamp(zoom, 1.0f, 8.0f);
	// Never farther than the enlarged window edge; no offset when it fits.
	float mx = (zoom_.zoom - 1.0f) * static_cast<float>(rc.right) / 2.0f;
	float my = (zoom_.zoom - 1.0f) * static_cast<float>(rc.bottom) / 2.0f;
	if (zoom_.mode && video) { // the picture's own size against the window
		zoom_.zoom = 1.0f;
		const float s = fixed_scale(zoom_.mode);
		mx = std::max(0.0f, (ovi.base_width * s - static_cast<float>(rc.right)) / 2.0f);
		my = std::max(0.0f, (ovi.base_height * s - static_cast<float>(rc.bottom)) / 2.0f);
	}
	zoom_.x = std::clamp(pan_x, -mx, mx);
	zoom_.y = std::clamp(pan_y, -my, my);
}

void PreviewHost::zoom_at(float factor, int client_x, int client_y)
{
	RECT rc{};
	if (hwnd_) {
		GetClientRect(hwnd_, &rc);
		const RECT part = edit_rect(static_cast<uint32_t>(rc.right), static_cast<uint32_t>(rc.bottom));
		client_x -= part.left;
		client_y -= part.top;
		rc = {0, 0, part.right - part.left, part.bottom - part.top};
	}
	Zoom z = this->zoom();
	if (z.mode) { // wheel zoom goes on from a fixed size in "fit" terms
		obs_video_info ovi = {};
		if (obs_get_video_info(&ovi) && rc.right > 0 && rc.bottom > 0) {
			const float fitted = std::min(static_cast<float>(rc.right) / ovi.base_width, static_cast<float>(rc.bottom) / ovi.base_height);
			z.zoom = std::clamp(fixed_scale(z.mode) / fitted, 1.0f, 8.0f);
		}
		std::lock_guard<std::mutex> lock(zoom_mutex_);
		zoom_.mode = 0;
		zoom_.zoom = z.zoom;
	}
	const float next = std::clamp(z.zoom * factor, 1.0f, 8.0f), k = next / z.zoom;
	const float px = static_cast<float>(client_x) - rc.right / 2.0f, py = static_cast<float>(client_y) - rc.bottom / 2.0f;
	set_zoom(next, px - (px - z.x) * k, py - (py - z.y) * k);
}

void PreviewHost::set_scale_mode(int mode)
{
	{
		std::lock_guard<std::mutex> lock(zoom_mutex_);
		zoom_.mode = std::clamp(mode, 0, 2);
		zoom_.zoom = 1.0f;
	}
	set_zoom(1.0f, 0.0f, 0.0f);
}

void PreviewHost::pan_by(float dx, float dy)
{
	const Zoom z = zoom();
	set_zoom(z.zoom, z.x + dx, z.y + dy);
}

bool PreviewHost::edit_area(uint32_t cx, uint32_t cy, Area &out) const
{
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return false;
	if (OBSSourceAutoRelease solo = solo_scene(); solo) {
		const uint32_t free_w = static_cast<uint32_t>(std::max(1, static_cast<int>(cx) - std::max(0, solo_inset_.load())));
		out.view = zoomed(fit(free_w, cy, obs_source_get_width(solo), obs_source_get_height(solo)), zoom());
	} else if (studio_.load()) {
		out.view = zoomed(fit_in(edit_rect(cx, cy), ovi.base_width, ovi.base_height), zoom());
	} else {
		out.view = zoomed(fit(cx, cy, ovi.base_width, ovi.base_height), zoom());
	}
	return true;
}

RECT PreviewHost::edit_rect(uint32_t cx, uint32_t cy) const
{
	if (!studio_.load() || solo_.load())
		return {0, 0, static_cast<LONG>(cx), static_cast<LONG>(cy)};
	RECT left, right;
	studio_halves(cx, cy, vertical_.load(), left, right);
	return left;
}

obs_source *PreviewHost::solo_scene() const
{
	if (!solo_.load())
		return nullptr;
	std::lock_guard<std::mutex> lock(preview_mutex_);
	return preview_scene_ ? obs_weak_source_get_source(preview_scene_) : nullptr;
}

void PreviewHost::set_studio(bool enabled, obs_source *preview_scene, bool solo, int solo_inset, bool vertical)
{
	vertical_.store(vertical);
	solo_.store(solo);
	solo_inset_.store(solo_inset);
	std::lock_guard<std::mutex> lock(preview_mutex_);
	if (preview_scene_) {
		obs_weak_source_release(preview_scene_);
		preview_scene_ = nullptr;
	}
	if ((enabled || solo) && preview_scene)
		preview_scene_ = obs_source_get_weak_source(preview_scene);
	studio_.store(enabled);
}

PreviewHost::~PreviewHost()
{
	destroy_display();
	destroy_window();
}

bool PreviewHost::create(HWND parent, PointerFn on_pointer, KeyFn on_key)
{
	on_pointer_ = std::move(on_pointer);
	on_key_ = std::move(on_key);
	parent_ = parent;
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
	if (hwnd_)
		DragAcceptFiles(hwnd_, TRUE);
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
	wanted_ = {x, y, width, height, visible, holes};
	if (!container_)
		place(x, y, width, height, visible, holes);
}

void PreviewHost::place(int x, int y, int width, int height, bool visible, const std::vector<RECT> &holes)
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
	set_studio(false, nullptr);
	display_ = nullptr;
	host_log::info("preview: obs_display destroyed (frames drawn %llu)",
		       static_cast<unsigned long long>(frames_drawn_.load()));
}

namespace {
constexpr const wchar_t *kContainerClass = L"OnframePreviewWindow";
}

bool PreviewHost::detach(HWND owner, const wchar_t *title, std::function<void()> on_closed, const RECT *saved)
{
	if (!hwnd_)
		return false;
	if (container_) {
		if (IsIconic(container_))
			ShowWindow(container_, SW_RESTORE);
		SetForegroundWindow(container_);
		return true;
	}
	HINSTANCE inst = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = container_proc;
	wc.hInstance = inst;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hIcon = reinterpret_cast<HICON>(GetClassLongPtrW(owner, GCLP_HICON));
	wc.hbrBackground = static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH));
	wc.lpszClassName = kContainerClass;
	RegisterClassExW(&wc);
	RECT main{};
	GetWindowRect(owner, &main);
	const UINT dpi = GetDpiForWindow(owner);
	HWND window = CreateWindowExW(0, kContainerClass, title, WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, main.left + 80, main.top + 80,
				      MulDiv(960, dpi, 96), MulDiv(580, dpi, 96), owner, nullptr, inst, this);
	if (!window)
		return false;
	// The remembered place, if its title bar is still on a monitor.
	if (saved) {
		const RECT strip{saved->left, saved->top, saved->right, saved->top + 40};
		if (MonitorFromRect(&strip, MONITOR_DEFAULTTONULL)) {
			WINDOWPLACEMENT wp = {sizeof(wp)};
			GetWindowPlacement(window, &wp);
			wp.showCmd = SW_HIDE;
			wp.rcNormalPosition = *saved;
			SetWindowPlacement(window, &wp);
			SetWindowPlacement(window, &wp); // again: another monitor scale resizes the first time
		}
	}
	container_ = window;
	on_closed_ = std::move(on_closed);
	SetWindowRgn(hwnd_, nullptr, TRUE);
	holes_.clear();
	SetParent(hwnd_, container_);
	bounds_ = {};
	visible_ = false;
	fill_container();
	ShowWindow(container_, SW_SHOWNORMAL);
	host_log::info("preview: moved to its own window");
	return true;
}

void PreviewHost::attach()
{
	if (!container_)
		return;
	HWND window = container_;
	if (RECT r{}; remember_ && window_rect(r))
		remember_(r);
	container_ = nullptr;
	SetParent(hwnd_, parent_);
	set_dpi(GetDpiForWindow(parent_) / 96.0); // the UI only reports again when its layout changes
	ShowWindow(hwnd_, SW_HIDE);
	bounds_ = {};
	visible_ = false;
	const Wanted w = wanted_;
	place(w.x, w.y, w.width, w.height, w.visible, w.holes);
	if (display_)
		obs_display_set_enabled(display_, visible_);
	DestroyWindow(window);
	host_log::info("preview: back in the main window");
}

bool PreviewHost::window_rect(RECT &normal) const
{
	WINDOWPLACEMENT wp = {sizeof(wp)};
	if (!container_ || !GetWindowPlacement(container_, &wp))
		return false;
	normal = wp.rcNormalPosition;
	return true;
}

void PreviewHost::fill_container()
{
	RECT r{};
	if (!container_ || !GetClientRect(container_, &r) || r.right <= 0 || r.bottom <= 0)
		return; // minimized
	set_dpi(GetDpiForWindow(container_) / 96.0);
	place(0, 0, r.right, r.bottom, true, {});
}

LRESULT CALLBACK PreviewHost::container_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE)
		SetWindowLongPtrW(hwnd, GWLP_USERDATA,
				  reinterpret_cast<LONG_PTR>(reinterpret_cast<CREATESTRUCTW *>(lparam)->lpCreateParams));
	auto *self = reinterpret_cast<PreviewHost *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	if (self && self->container_ == hwnd) {
		if (msg == WM_SIZE) {
			self->fill_container();
			return 0;
		}
		if (msg == WM_SETFOCUS) {
			SetFocus(self->hwnd_);
			return 0;
		}
		if (msg == WM_CLOSE) { // closing this window only brings the preview back
			auto closed = std::move(self->on_closed_);
			self->attach();
			if (closed)
				closed();
			return 0;
		}
	}
	return DefWindowProcW(hwnd, msg, wparam, lparam);
}

void PreviewHost::destroy_window()
{
	if (HWND window = container_) {
		container_ = nullptr;
		DestroyWindow(window); // takes the preview child with it
		hwnd_ = nullptr;
	}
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
	const float bw = static_cast<float>(ovi.base_width), bh = static_cast<float>(ovi.base_height);
	// In studio mode a source shown for its filters takes the Preview half; Program stays in view.
	if (OBSSourceAutoRelease solo = self->solo_scene(); solo && !self->studio_.load()) {
		const uint32_t sw = obs_source_get_width(solo), sh = obs_source_get_height(solo);
		if (!sw || !sh) { // no picture yet (or an audio-only source)
			self->frames_drawn_.fetch_add(1);
			return;
		}
		const uint32_t free_w = static_cast<uint32_t>(std::max(1, static_cast<int>(cx) - std::max(0, self->solo_inset_.load())));
		const View v = zoomed(fit(free_w, cy, sw, sh), self->zoom());
		gs_viewport_push();
		gs_projection_push();
		gs_ortho(0.0f, static_cast<float>(sw), 0.0f, static_cast<float>(sh), -100.0f, 100.0f);
		gs_set_viewport(v.x, v.y, v.cx, v.cy);
		draw_black(sw, sh);
		obs_source_video_render(solo);
		gs_projection_pop();
		gs_viewport_pop();
		// A source shown alone for its filters (inset >= 0) is only looked at: no editing handles.
		if (self->overlay_ && self->solo_inset_.load() < 0) {
			const OverlayView ov{cx, cy, v.x, v.y, v.cx, v.cy, v.scale, self->dpi_.load()};
			self->overlay_(ov);
		}
		self->frames_drawn_.fetch_add(1);
		return;
	}
	if (!self->studio_.load()) {
		const View v = zoomed(fit(cx, cy, ovi.base_width, ovi.base_height), self->zoom());
		gs_viewport_push();
		gs_projection_push();
		gs_ortho(0.0f, bw, 0.0f, bh, -100.0f, 100.0f);
		gs_set_viewport(v.x, v.y, v.cx, v.cy);
		obs_render_main_texture();
		gs_projection_pop();
		gs_viewport_pop();
		// Editing overlay (Phase 5.3): drawn into this window's swap chain only,
		// after the program frame, so it never reaches the canvas or the outputs.
		if (self->overlay_) {
			const OverlayView ov{cx, cy, v.x, v.y, v.cx, v.cy, v.scale, self->dpi_.load()};
			self->overlay_(ov);
		}
		self->frames_drawn_.fetch_add(1);
		return;
	}
	// Studio mode (Phase 6.1): Preview scene on the left, Program (the main texture the outputs
	// are encoded from) on the right. Both are drawn into this window's swap chain only.
	const bool look_only = self->look_only();
	// A floating filter panel covers the right edge: both halves stay left of it.
	const uint32_t free_w = look_only ? static_cast<uint32_t>(std::max(1, static_cast<int>(cx) - self->solo_inset_.load())) : cx;
	RECT left_area, right_area;
	studio_halves(free_w, cy, self->vertical_.load(), left_area, right_area);
	OBSSourceAutoRelease scene;
	{
		std::lock_guard<std::mutex> lock(self->preview_mutex_);
		if (self->preview_scene_)
			scene = obs_weak_source_get_source(self->preview_scene_);
	}
	const uint32_t lw = look_only && scene ? obs_source_get_width(scene) : ovi.base_width;
	const uint32_t lh = look_only && scene ? obs_source_get_height(scene) : ovi.base_height;
	View left = fit_in(left_area, std::max(1u, lw), std::max(1u, lh));
	if (!look_only)
		left = zoomed(left, self->zoom());
	const View right = fit_in(right_area, ovi.base_width, ovi.base_height);
	gs_viewport_push();
	gs_projection_push();
	draw_clipped(left, left_area, lw, lh, [&]() {
		draw_black(lw, lh);
		if (scene)
			obs_source_video_render(scene);
	});
	draw_clipped(right, right_area, ovi.base_width, ovi.base_height, []() { obs_render_main_texture(); });
	gs_projection_pop();
	gs_viewport_pop();
	if (self->overlay_ && !look_only) {
		const gs_rect clip{left_area.left, left_area.top, left_area.right - left_area.left, left_area.bottom - left_area.top};
		gs_set_scissor_rect(&clip);
		const OverlayView ov{cx, cy, left.x, left.y, left.cx, left.cy, left.scale, self->dpi_.load()};
		self->overlay_(ov);
		gs_set_scissor_rect(nullptr);
	}
	self->frames_drawn_.fetch_add(1);
}

bool PreviewHost::to_canvas(LPARAM lparam, int &x, int &y) const
{
	uint32_t cx, cy;
	client_size(hwnd_, cx, cy);
	Area a;
	if (!edit_area(cx, cy, a))
		return false;
	const View &v = a.view;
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
	case WM_MOUSEWHEEL:
		if (self && !self->look_only()) {
			const float notches = static_cast<float>(GET_WHEEL_DELTA_WPARAM(wparam)) / WHEEL_DELTA;
			POINT at{GET_X_LPARAM(lparam), GET_Y_LPARAM(lparam)};
			ScreenToClient(hwnd, &at);
			RECT rc{};
			GetClientRect(hwnd, &rc);
			const RECT part = self->edit_rect(static_cast<uint32_t>(rc.right), static_cast<uint32_t>(rc.bottom));
			if (self->studio_.load() && !PtInRect(&part, at))
				break; // over Program: it always fits
			if (GET_KEYSTATE_WPARAM(wparam) & MK_CONTROL)
				self->zoom_at(std::pow(1.25f, notches), at.x, at.y);
			else if (GET_KEYSTATE_WPARAM(wparam) & MK_SHIFT)
				self->pan_by(notches * 80.0f, 0.0f);
			else
				self->pan_by(0.0f, notches * 80.0f);
			return 0;
		}
		break;
	case WM_MBUTTONDOWN: // dragging with the wheel button moves a zoomed picture
		if (self) {
			self->pan_from_ = {GET_X_LPARAM(lparam), GET_Y_LPARAM(lparam)};
			self->panning_ = true;
			SetCapture(hwnd);
			return 0;
		}
		break;
	case WM_MBUTTONUP:
		if (self && self->panning_) {
			self->panning_ = false;
			ReleaseCapture();
			return 0;
		}
		break;
	case WM_DROPFILES:
		if (self && self->on_files_) {
			const HDROP drop = reinterpret_cast<HDROP>(wparam);
			std::vector<std::string> paths;
			const UINT count = DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0);
			for (UINT i = 0; i < count && i < 64; ++i) {
				wchar_t wide[2048];
				if (!DragQueryFileW(drop, i, wide, static_cast<UINT>(std::size(wide))))
					continue;
				const int n = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);
				std::string utf8(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
				if (n > 1)
					WideCharToMultiByte(CP_UTF8, 0, wide, -1, utf8.data(), n, nullptr, nullptr);
				paths.push_back(std::move(utf8));
			}
			DragFinish(drop);
			self->on_files_(std::move(paths));
			return 0;
		}
		break;
	case WM_ERASEBKGND:
		return 1; // libobs paints the whole client area
	case WM_MOUSEMOVE:
		if (self && self->panning_ && (wparam & MK_MBUTTON)) {
			const POINT now{GET_X_LPARAM(lparam), GET_Y_LPARAM(lparam)};
			self->pan_by(static_cast<float>(now.x - self->pan_from_.x), static_cast<float>(now.y - self->pan_from_.y));
			self->pan_from_ = now;
			return 0;
		}
		[[fallthrough]];
	case WM_LBUTTONDOWN:
	case WM_LBUTTONUP:
	case WM_RBUTTONDOWN:
	case WM_RBUTTONUP:
	case WM_MOUSELEAVE:
	case WM_CAPTURECHANGED:
		if (self)
			self->pointer(msg, wparam, lparam);
		return 0;
	case WM_SETCURSOR:
		if (self && LOWORD(lparam) == HTCLIENT) {
			SetCursor(LoadCursorW(nullptr, self->cursor_ ? self->cursor_ : IDC_ARROW));
			return TRUE;
		}
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	case WM_KEYDOWN:
		if (self)
			self->key_repeat_ = !self->injecting_key_ && (lparam & (1 << 30)) != 0;
		if (self && self->on_key_ &&
		    self->on_key_(static_cast<int>(wparam), self->injecting_key_ ? self->test_shift_ : (GetKeyState(VK_SHIFT) < 0 || self->test_shift_),
				  self->injecting_key_ ? self->test_ctrl_ : (GetKeyState(VK_CONTROL) < 0 || self->test_ctrl_), false))
			return 0;
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	case WM_SYSKEYDOWN:
		// Alt + key (or F10): keyboard shortcuts (Phase 5.5).
		if (self)
			self->key_repeat_ = (lparam & (1 << 30)) != 0;
		if (wparam != VK_MENU && self && self->on_key_ &&
		    self->on_key_(static_cast<int>(wparam), GetKeyState(VK_SHIFT) < 0, GetKeyState(VK_CONTROL) < 0,
				  GetKeyState(VK_MENU) < 0))
			return 0;
		[[fallthrough]];
	case WM_SYSKEYUP:
		// Alt alone is the crop / overlap modifier here, not "activate the menu".
		if (wparam == VK_MENU)
			return 0;
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	default:
		break;
	}
	return DefWindowProcW(hwnd, msg, wparam, lparam); // every "break" above lands here
}

void PreviewHost::pointer(UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (injected_drag_ && !injecting_) {
		// A message that did not come from the test input arrived inside an injected drag (real mouse,
		// Windows-generated move after a layout change, capture lost). Logged so the cause is visible.
		// Phase 5.6 (D-67): confirmed cause of the editorTest flakiness. With the real cursor over the preview, real
		// WM_MOUSEMOVE messages (position = the real cursor) were mixed into the automated drag. They are dropped here;
		// this branch only runs while diag.previewInput (development mode) has an injected drag open.
		++foreign_in_drag_;
		if (foreign_in_drag_ <= 20)
			host_log::info("preview: FOREIGN pointer msg=0x%04X x=%d y=%d capture=%d fg=%d", msg,
				       static_cast<int>(GET_X_LPARAM(lparam)), static_cast<int>(GET_Y_LPARAM(lparam)),
				       GetCapture() == hwnd_ ? 1 : 0, GetForegroundWindow() == GetAncestor(hwnd_, GA_ROOT) ? 1 : 0);
		return;
	}
	if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN)
		SetFocus(hwnd_); // arrow keys, Ctrl+Z/Y and Escape go to the editor
	if (msg == WM_LBUTTONDOWN)
		SetCapture(hwnd_); // a drag continues outside the preview
	if (msg == WM_MOUSEMOVE && !tracking_leave_) {
		TRACKMOUSEEVENT t = {sizeof(t), TME_LEAVE, hwnd_, 0};
		tracking_leave_ = TrackMouseEvent(&t) != FALSE;
	}
	if (msg == WM_MOUSELEAVE)
		tracking_leave_ = false;
	if (!on_pointer_)
		return;
	Pointer p{};
	switch (msg) {
	case WM_MOUSEMOVE:
		p.kind = "move";
		break;
	case WM_LBUTTONDOWN:
	case WM_RBUTTONDOWN:
		p.kind = "down";
		break;
	case WM_LBUTTONUP:
	case WM_RBUTTONUP:
		p.kind = "up";
		break;
	case WM_MOUSELEAVE:
		p.kind = "leave";
		break;
	default:
		p.kind = "cancel"; // WM_CAPTURECHANGED
		break;
	}
	p.button = (msg == WM_RBUTTONDOWN || msg == WM_RBUTTONUP) ? 2 : 0;
	const bool positioned = msg != WM_MOUSELEAVE && msg != WM_CAPTURECHANGED;
	if (positioned) {
		p.view_x = GET_X_LPARAM(lparam);
		p.view_y = GET_Y_LPARAM(lparam);
		p.in_canvas = to_canvas(lparam, p.canvas_x, p.canvas_y);
		uint32_t cx, cy;
		client_size(hwnd_, cx, cy);
		Area a;
		if (edit_area(cx, cy, a)) {
			const View &v = a.view;
			// Studio mode: right of the Preview half (and no drag running) = Program, read only.
			p.program_side = studio_.load() && GetCapture() != hwnd_ &&
					 (vertical_.load() ? p.view_y >= static_cast<int>(cy / 2) : p.view_x >= static_cast<int>(cx / 2));
			if (v.scale > 0.0f) {
				p.fx = (p.view_x - v.x) / static_cast<double>(v.scale);
				p.fy = (p.view_y - v.y) / static_cast<double>(v.scale);
				p.canvas_per_px = 1.0 / v.scale;
			}
		}
		p.shift = (wparam & MK_SHIFT) != 0;
		p.ctrl = (wparam & MK_CONTROL) != 0;
		p.alt = GetKeyState(VK_MENU) < 0 || test_alt_;
	}
	cursor_ = on_pointer_(p);
	if (msg == WM_MOUSEMOVE)
		SetCursor(LoadCursorW(nullptr, cursor_ ? cursor_ : IDC_ARROW));
	if (msg == WM_LBUTTONUP && GetCapture() == hwnd_)
		ReleaseCapture(); // after the "up" was handled (the capture change is then a no-op)
}

bool PreviewHost::inject_pointer(const char *kind, int button, double canvas_x, double canvas_y, bool shift, bool ctrl, bool alt)
{
	if (!hwnd_)
		return false;
	uint32_t cx, cy;
	client_size(hwnd_, cx, cy);
	Area a;
	if (!edit_area(cx, cy, a))
		return false;
	const View &v = a.view;
	const int px = static_cast<int>(std::lround(v.x + canvas_x * v.scale));
	const int py = static_cast<int>(std::lround(v.y + canvas_y * v.scale));
	const std::string k = kind;
	UINT msg = WM_MOUSEMOVE;
	if (k == "down")
		msg = button == 2 ? WM_RBUTTONDOWN : WM_LBUTTONDOWN;
	else if (k == "up")
		msg = button == 2 ? WM_RBUTTONUP : WM_LBUTTONUP;
	else if (k != "move")
		return false;
	WPARAM wp = (shift ? MK_SHIFT : 0) | (ctrl ? MK_CONTROL : 0);
	if (k == "move" && GetCapture() == hwnd_)
		wp |= MK_LBUTTON;
	test_alt_ = alt;
	if (msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN) {
		injected_drag_ = true;
		foreign_in_drag_ = 0;
	}
	injecting_ = true;
	SendMessageW(hwnd_, msg, wp, MAKELPARAM(static_cast<WORD>(static_cast<short>(px)), static_cast<WORD>(static_cast<short>(py))));
	injecting_ = false;
	test_alt_ = false;
	if (msg == WM_LBUTTONUP || msg == WM_RBUTTONUP) {
		injected_drag_ = false;
		if (foreign_in_drag_ > 0)
			host_log::info("preview: injected drag ended with %d foreign message(s)", foreign_in_drag_);
	}
	return true;
}

bool PreviewHost::inject_key(int vk, bool shift, bool ctrl)
{
	if (!hwnd_)
		return false;
	test_shift_ = shift;
	test_ctrl_ = ctrl;
	injecting_key_ = true; // only the requested modifiers count, not the real keyboard state
	SendMessageW(hwnd_, WM_KEYDOWN, static_cast<WPARAM>(vk), 0);
	injecting_key_ = false;
	test_shift_ = test_ctrl_ = false;
	return true;
}
