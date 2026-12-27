#include "projector.hpp"

#include "host_log.hpp"

#include <algorithm>

#include <graphics/graphics.h>
#include <graphics/vec4.h>

#include <windowsx.h>

namespace projector {
namespace {

constexpr wchar_t kClass[] = L"BroadcastStudioProjector";
constexpr size_t kMaxWindows = 8;

struct Box {
	int x, y, cx, cy;
};

// The largest box with the picture's shape inside `area`.
Box fit(const Box &area, uint32_t w, uint32_t h)
{
	if (!w || !h)
		return area;
	const double scale = std::min(double(area.cx) / w, double(area.cy) / h);
	const int cx = std::max(1, int(w * scale)), cy = std::max(1, int(h * scale));
	return {area.x + (area.cx - cx) / 2, area.y + (area.cy - cy) / 2, cx, cy};
}

void solid(const Box &b, float r, float g, float bl)
{
	gs_effect_t *effect = obs_get_base_effect(OBS_EFFECT_SOLID);
	vec4 color;
	vec4_set(&color, r, g, bl, 1.0f);
	gs_effect_set_vec4(gs_effect_get_param_by_name(effect, "color"), &color);
	gs_viewport_push();
	gs_projection_push();
	gs_ortho(0.0f, float(b.cx), 0.0f, float(b.cy), -100.0f, 100.0f);
	gs_set_viewport(b.x, b.y, b.cx, b.cy);
	while (gs_effect_loop(effect, "Solid"))
		gs_draw_sprite(nullptr, 0, b.cx, b.cy);
	gs_projection_pop();
	gs_viewport_pop();
}

// source == nullptr: the program picture.
void picture(const Box &area, obs_source_t *source, uint32_t w, uint32_t h)
{
	if (!w || !h)
		return;
	const Box b = fit(area, w, h);
	gs_viewport_push();
	gs_projection_push();
	gs_ortho(0.0f, float(w), 0.0f, float(h), -100.0f, 100.0f);
	gs_set_viewport(b.x, b.y, b.cx, b.cy);
	if (source)
		obs_source_video_render(source);
	else
		obs_render_main_texture();
	gs_projection_pop();
	gs_viewport_pop();
}

void label(const Box &cell, obs_source_t *text)
{
	const uint32_t w = obs_source_get_width(text), h = obs_source_get_height(text);
	if (!w || !h)
		return;
	const int cy = std::max(12, cell.cy / 10);
	const int cx = std::min(cell.cx, int(double(w) * cy / h));
	const Box b{cell.x + (cell.cx - cx) / 2, cell.y + cell.cy - cy - 2, cx, cy};
	solid(b, 0.0f, 0.0f, 0.0f);
	picture(b, text, w, h);
}

// Preview and Program take one half of the window, the scene grid the other.
struct Parts {
	Box preview, program, grid;
	int columns, rows;
};

Parts parts(int w, int h, const Layout &l)
{
	const bool across = l.side == Layout::Side::Top || l.side == Layout::Side::Bottom;
	Parts p{};
	if (l.side == Layout::Side::None) {
		p.grid = {0, 0, w, h};
		p.columns = l.scenes == 4 ? 2 : l.scenes == 9 ? 3 : l.scenes == 25 ? 5 : 4;
	} else if (across) {
		const int y = l.side == Layout::Side::Top ? 0 : h - h / 2, gy = l.side == Layout::Side::Top ? h / 2 : 0;
		p.preview = {0, y, w / 2, h / 2};
		p.program = {w / 2, y, w - w / 2, h / 2};
		p.grid = {0, gy, w, l.side == Layout::Side::Top ? h - h / 2 : h - h / 2};
		p.columns = l.scenes == 18 || l.scenes == 24 ? 6 : 4;
	} else {
		const int x = l.side == Layout::Side::Left ? 0 : w - w / 2, gx = l.side == Layout::Side::Left ? w / 2 : 0;
		p.preview = {x, 0, w / 2, h / 2};
		p.program = {x, h / 2, w / 2, h - h / 2};
		p.grid = {gx, 0, w - w / 2, h};
		p.columns = l.scenes == 8 ? 2 : l.scenes == 18 ? 3 : 4;
	}
	p.rows = std::max(1, l.scenes / p.columns);
	return p;
}

Box grid_cell(int i, const Parts &p)
{
	const int cw = p.grid.cx / p.columns, ch = p.grid.cy / p.rows;
	return {p.grid.x + (i % p.columns) * cw, p.grid.y + (i / p.columns) * ch, cw, ch};
}

// Action and title safe areas (93 % and 90 % of the picture, as the preview draws them).
void safe_areas(const Box &area, uint32_t w, uint32_t h)
{
	const Box b = fit(area, w, h);
	for (const double k : {0.93, 0.90}) {
		const int cx = int(b.cx * k), cy = int(b.cy * k);
		const int x = b.x + (b.cx - cx) / 2, y = b.y + (b.cy - cy) / 2;
		solid({x, y, cx, 1}, 0.8f, 0.8f, 0.8f);
		solid({x, y + cy - 1, cx, 1}, 0.8f, 0.8f, 0.8f);
		solid({x, y, 1, cy}, 0.8f, 0.8f, 0.8f);
		solid({x + cx - 1, y, 1, cy}, 0.8f, 0.8f, 0.8f);
	}
}

// Where a client point falls on the source of an interaction window (source pixels).
bool source_point(HWND hwnd, obs_source_t *source, int x, int y, obs_mouse_event &out)
{
	RECT client{};
	GetClientRect(hwnd, &client);
	const uint32_t w = obs_source_get_width(source), h = obs_source_get_height(source);
	if (!w || !h || client.right <= 0 || client.bottom <= 0)
		return false;
	const Box b = fit({0, 0, client.right, client.bottom}, w, h);
	out.x = static_cast<int32_t>((x - b.x) * double(w) / b.cx);
	out.y = static_cast<int32_t>((y - b.y) * double(h) / b.cy);
	return out.x >= 0 && out.y >= 0 && out.x < static_cast<int32_t>(w) && out.y < static_cast<int32_t>(h);
}

uint32_t modifiers()
{
	uint32_t m = 0;
	if (GetKeyState(VK_SHIFT) < 0)
		m |= INTERACT_SHIFT_KEY;
	if (GetKeyState(VK_CONTROL) < 0)
		m |= INTERACT_CONTROL_KEY;
	if (GetKeyState(VK_MENU) < 0)
		m |= INTERACT_ALT_KEY;
	if (GetKeyState(VK_LBUTTON) < 0)
		m |= INTERACT_MOUSE_LEFT;
	if (GetKeyState(VK_MBUTTON) < 0)
		m |= INTERACT_MOUSE_MIDDLE;
	if (GetKeyState(VK_RBUTTON) < 0)
		m |= INTERACT_MOUSE_RIGHT;
	return m;
}

void send_key(obs_source_t *source, uint32_t vk, const std::string &text, bool up)
{
	std::string copy = text;
	obs_key_event e{};
	e.modifiers = modifiers();
	e.native_vkey = vk;
	e.text = copy.data();
	obs_source_send_key_click(source, &e, up);
}

OBSSourceAutoRelease text_source(const std::string &text)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_string(s, "text", text.c_str());
	OBSDataAutoRelease font = obs_data_create();
	obs_data_set_string(font, "face", "Malgun Gothic");
	obs_data_set_int(font, "size", 48);
	obs_data_set_obj(s, "font", font);
	const char *id = obs_get_latest_input_type_id("text_gdiplus");
	return OBSSourceAutoRelease(id ? obs_source_create_private(id, "projector label", s) : nullptr);
}

} // namespace

int multiview_cell(int x, int y, int w, int h, const Layout &layout)
{
	const Parts p = parts(w, h, layout);
	for (int i = 0; i < layout.scenes; ++i) {
		const Box b = grid_cell(i, p);
		if (x >= b.x && x < b.x + b.cx && y >= b.y && y < b.y + b.cy)
			return i;
	}
	return -1;
}

std::vector<Monitor> monitors()
{
	std::vector<Monitor> out;
	EnumDisplayMonitors(
		nullptr, nullptr,
		[](HMONITOR monitor, HDC, LPRECT, LPARAM param) -> BOOL {
			MONITORINFO info{};
			info.cbSize = sizeof(info);
			if (GetMonitorInfoW(monitor, &info))
				reinterpret_cast<std::vector<Monitor> *>(param)->push_back(
					{info.rcMonitor, (info.dwFlags & MONITORINFOF_PRIMARY) != 0});
			return TRUE;
		},
		reinterpret_cast<LPARAM>(&out));
	return out;
}

struct Projectors::Window {
	Projectors *owner = nullptr;
	HWND hwnd = nullptr;
	obs_display_t *display = nullptr;
	Type type = Type::Program;
	OBSWeakSource source; // Type::Source and Interact
	PickFn picked;
	Layout layout;
	bool tracking_leave = false;
	wchar_t high_surrogate = 0;

	// Sources this window draws are marked as shown, so captures and pages run for them. Main thread.
	std::vector<OBSSource> showing;
	void show(std::vector<OBSSource> next)
	{
		for (auto &s : next)
			obs_source_inc_showing(s);
		for (auto &s : showing)
			obs_source_dec_showing(s);
		showing.swap(next);
	}

	std::mutex mutex; // below: written by the main thread, read by the graphics thread
	State state;
	std::vector<OBSSource> labels; // of state.scenes
};

Projectors::Projectors() = default;

Projectors::~Projectors()
{
	close_all();
}

bool Projectors::open(Type type, obs_source_t *source, const std::wstring &title, int monitor, PickFn picked,
		      const Layout &layout)
{
	if (windows_.size() >= kMaxWindows || ((type == Type::Source || type == Type::Interact) && !source))
		return false;
	const HINSTANCE inst = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc{};
	wc.cbSize = sizeof(wc);
	wc.style = CS_DBLCLKS;
	wc.lpfnWndProc = proc;
	wc.hInstance = inst;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hbrBackground = static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH));
	wc.lpszClassName = kClass;
	RegisterClassExW(&wc);

	auto w = std::make_unique<Window>();
	w->owner = this;
	w->type = type;
	w->picked = std::move(picked);
	w->layout = layout;
	if (source) {
		OBSWeakSourceAutoRelease weak = obs_source_get_weak_source(source);
		w->source = weak.Get();
	}
	const auto all = monitors();
	const bool full = monitor >= 0 && monitor < static_cast<int>(all.size());
	const RECT r = full ? all[monitor].rect : RECT{120, 120, 120 + 960, 120 + 560};
	w->hwnd = CreateWindowExW(0, kClass, title.c_str(), full ? WS_POPUP : WS_OVERLAPPEDWINDOW, r.left, r.top,
				  r.right - r.left, r.bottom - r.top, nullptr, nullptr, inst, w.get());
	if (!w->hwnd)
		return false;
	ShowWindow(w->hwnd, SW_SHOW);
	RECT client{};
	GetClientRect(w->hwnd, &client);
	gs_init_data init{};
	init.cx = std::max<LONG>(1, client.right);
	init.cy = std::max<LONG>(1, client.bottom);
	init.format = GS_BGRA;
	init.zsformat = GS_ZS_NONE;
	init.window.hwnd = w->hwnd;
	w->display = obs_display_create(&init, 0x000000);
	if (!w->display) {
		DestroyWindow(w->hwnd);
		return false;
	}
	obs_display_add_draw_callback(w->display, draw, w.get());
	if (source)
		w->show({OBSSource(source)});
	host_log::info("projector: opened (type %d, %s)", static_cast<int>(type), full ? "full screen" : "window");
	windows_.push_back(std::move(w));
	return true;
}

void Projectors::set_state(const State &state)
{
	for (auto &w : windows_) {
		std::vector<OBSSource> labels;
		if (w->type == Type::Multiview) {
			bool same = w->state.scenes.size() == state.scenes.size(); // main thread is the only writer
			for (size_t i = 0; same && i < state.scenes.size(); ++i)
				same = w->state.scenes[i].id == state.scenes[i].id && w->state.scenes[i].name == state.scenes[i].name;
			if (same)
				labels = w->labels;
			else
				for (size_t i = 0; i < state.scenes.size() && i < static_cast<size_t>(w->layout.scenes); ++i) {
					OBSSourceAutoRelease text = text_source(state.scenes[i].name);
					labels.emplace_back(text.Get());
				}
		}
		if (w->type == Type::Multiview || w->type == Type::Preview) {
			std::vector<OBSSource> drawn;
			if (state.preview)
				drawn.push_back(state.preview);
			if (w->type == Type::Multiview)
				for (size_t i = 0; i < state.scenes.size() && i < static_cast<size_t>(w->layout.scenes); ++i)
					if (state.scenes[i].scene)
						drawn.push_back(state.scenes[i].scene);
			if (drawn != w->showing)
				w->show(std::move(drawn));
		}
		std::lock_guard<std::mutex> lock(w->mutex);
		w->state = state;
		w->labels.swap(labels);
	}
}

void Projectors::draw(void *param, uint32_t cx, uint32_t cy)
{
	// libobs graphics thread.
	auto *w = static_cast<Window *>(param);
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return;
	const Box all{0, 0, static_cast<int>(cx), static_cast<int>(cy)};
	if (w->type == Type::Program) {
		picture(all, nullptr, ovi.base_width, ovi.base_height);
		return;
	}
	if (w->type == Type::Source || w->type == Type::Interact) {
		if (OBSSourceAutoRelease source = obs_weak_source_get_source(w->source); source)
			picture(all, source, obs_source_get_width(source), obs_source_get_height(source));
		return;
	}
	std::lock_guard<std::mutex> lock(w->mutex);
	const State &s = w->state;
	if (w->type == Type::Preview) {
		if (s.preview)
			picture(all, s.preview, obs_source_get_width(s.preview), obs_source_get_height(s.preview));
		return;
	}
	const Parts p = parts(all.cx, all.cy, w->layout);
	const Box preview = p.preview, program = p.program;
	const auto inset = [](const Box &b) { return Box{b.x + 3, b.y + 3, std::max(1, b.cx - 6), std::max(1, b.cy - 6)}; };
	if (w->layout.side != Layout::Side::None) {
		solid(preview, 0.1f, 0.7f, 0.2f);
		solid(inset(preview), 0.0f, 0.0f, 0.0f);
		if (s.preview)
			picture(inset(preview), s.preview, obs_source_get_width(s.preview), obs_source_get_height(s.preview));
		solid(program, 0.85f, 0.15f, 0.15f);
		solid(inset(program), 0.0f, 0.0f, 0.0f);
		picture(inset(program), nullptr, ovi.base_width, ovi.base_height);
		if (w->layout.safe_areas) {
			safe_areas(inset(preview), ovi.base_width, ovi.base_height);
			safe_areas(inset(program), ovi.base_width, ovi.base_height);
		}
	}
	for (size_t i = 0; i < s.scenes.size() && i < static_cast<size_t>(w->layout.scenes); ++i) {
		const Cell &cell = s.scenes[i];
		const Box b = grid_cell(static_cast<int>(i), p);
		if (cell.id == s.program_id)
			solid(b, 0.85f, 0.15f, 0.15f);
		else if (cell.id == s.preview_id)
			solid(b, 0.1f, 0.7f, 0.2f);
		else
			solid(b, 0.25f, 0.25f, 0.25f);
		solid(inset(b), 0.0f, 0.0f, 0.0f);
		if (cell.scene)
			picture(inset(b), cell.scene, obs_source_get_width(cell.scene), obs_source_get_height(cell.scene));
		if (w->layout.names && i < w->labels.size() && w->labels[i])
			label(inset(b), w->labels[i]);
	}
}

void Projectors::destroy(Window *w)
{
	const auto it = std::find_if(windows_.begin(), windows_.end(), [&](const auto &p) { return p.get() == w; });
	if (it == windows_.end())
		return;
	// The display goes first: its callback and swap chain use the window.
	if (w->display) {
		obs_display_remove_draw_callback(w->display, draw, w);
		obs_display_destroy(w->display);
		w->display = nullptr;
	}
	w->show({});
	const HWND hwnd = w->hwnd;
	SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
	windows_.erase(it);
	DestroyWindow(hwnd);
}

// The messages of an interaction window go to the page of its source.
bool Projectors::interact(Window *w, UINT msg, WPARAM wparam, LPARAM lparam)
{
	OBSSourceAutoRelease source = obs_weak_source_get_source(w->source);
	if (!source)
		return false;
	const int x = GET_X_LPARAM(lparam), y = GET_Y_LPARAM(lparam);
	obs_mouse_event e{};
	switch (msg) {
	case WM_MOUSEMOVE: {
		if (!w->tracking_leave) {
			TRACKMOUSEEVENT track{sizeof(track), TME_LEAVE, w->hwnd, 0};
			w->tracking_leave = TrackMouseEvent(&track) != FALSE;
		}
		const bool inside = source_point(w->hwnd, source, x, y, e);
		e.modifiers = modifiers();
		obs_source_send_mouse_move(source, &e, !inside && GetCapture() != w->hwnd);
		return true;
	}
	case WM_MOUSELEAVE:
		w->tracking_leave = false;
		obs_source_send_mouse_move(source, &e, true);
		return true;
	case WM_LBUTTONDOWN:
	case WM_LBUTTONDBLCLK:
	case WM_LBUTTONUP:
	case WM_MBUTTONDOWN:
	case WM_MBUTTONDBLCLK:
	case WM_MBUTTONUP:
	case WM_RBUTTONDOWN:
	case WM_RBUTTONDBLCLK:
	case WM_RBUTTONUP: {
		const bool up = msg == WM_LBUTTONUP || msg == WM_MBUTTONUP || msg == WM_RBUTTONUP;
		const bool twice = msg == WM_LBUTTONDBLCLK || msg == WM_MBUTTONDBLCLK || msg == WM_RBUTTONDBLCLK;
		const int32_t button = msg >= WM_MBUTTONDOWN ? MOUSE_MIDDLE : msg >= WM_RBUTTONDOWN ? MOUSE_RIGHT : MOUSE_LEFT;
		const bool inside = source_point(w->hwnd, source, x, y, e);
		e.modifiers = modifiers();
		if (up) {
			if (GetCapture() == w->hwnd)
				ReleaseCapture();
		} else if (!inside) {
			return true;
		} else {
			SetFocus(w->hwnd);
			SetCapture(w->hwnd);
			obs_source_send_focus(source, true);
		}
		obs_source_send_mouse_click(source, &e, button, up, twice ? 2 : 1);
		return true;
	}
	case WM_MOUSEWHEEL:
	case WM_MOUSEHWHEEL: {
		POINT at{x, y}; // wheel messages carry screen coordinates
		ScreenToClient(w->hwnd, &at);
		if (!source_point(w->hwnd, source, at.x, at.y, e))
			return true;
		e.modifiers = modifiers();
		const int delta = GET_WHEEL_DELTA_WPARAM(wparam);
		obs_source_send_mouse_wheel(source, &e, msg == WM_MOUSEHWHEEL ? -delta : 0, msg == WM_MOUSEWHEEL ? delta : 0);
		return true;
	}
	case WM_SETFOCUS:
	case WM_KILLFOCUS:
		obs_source_send_focus(source, msg == WM_SETFOCUS);
		return true;
	case WM_KEYDOWN:
	case WM_KEYUP:
		send_key(source, static_cast<uint32_t>(wparam), {}, msg == WM_KEYUP);
		return true;
	case WM_CHAR: {
		// Typed text, also what an input method composed (Korean). Control characters other than Enter
		// arrive as keys already.
		const wchar_t c = static_cast<wchar_t>(wparam);
		if (c < 0x20 && c != L'\r')
			return true;
		if (IS_HIGH_SURROGATE(c)) {
			w->high_surrogate = c;
			return true;
		}
		std::wstring wide;
		if (IS_LOW_SURROGATE(c) && w->high_surrogate)
			wide = {w->high_surrogate, c};
		else
			wide = {c};
		w->high_surrogate = 0;
		char utf8[8]{};
		const int n = WideCharToMultiByte(CP_UTF8, 0, wide.c_str(), static_cast<int>(wide.size()), utf8, sizeof(utf8) - 1, nullptr, nullptr);
		if (n > 0)
			send_key(source, 0, std::string(utf8, n), false);
		return true;
	}
	default:
		return false;
	}
}

void Projectors::close_all()
{
	while (!windows_.empty())
		destroy(windows_.back().get());
}

LRESULT CALLBACK Projectors::proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		const auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	}
	auto *w = reinterpret_cast<Window *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	if (!w)
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	if (w->type == Type::Interact && interact(w, msg, wparam, lparam))
		return 0;
	switch (msg) {
	case WM_CLOSE:
		w->owner->destroy(w);
		return 0;
	case WM_KEYDOWN:
		if (wparam == VK_ESCAPE) {
			w->owner->destroy(w);
			return 0;
		}
		break;
	case WM_SIZE:
		if (w->display && LOWORD(lparam) && HIWORD(lparam))
			obs_display_resize(w->display, LOWORD(lparam), HIWORD(lparam));
		return 0;
	case WM_LBUTTONDOWN:
	case WM_LBUTTONDBLCLK: {
		if (w->type != Type::Multiview || !w->picked)
			break;
		RECT client{};
		GetClientRect(hwnd, &client);
		const int cell = multiview_cell(GET_X_LPARAM(lparam), GET_Y_LPARAM(lparam), client.right, client.bottom, w->layout);
		if (cell >= 0 && cell < static_cast<int>(w->state.scenes.size()))
			w->picked(w->state.scenes[cell].id, msg == WM_LBUTTONDBLCLK);
		return 0;
	}
	default:
		break;
	}
	return DefWindowProcW(hwnd, msg, wparam, lparam);
}

} // namespace projector
