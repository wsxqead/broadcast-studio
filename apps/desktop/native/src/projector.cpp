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
constexpr int kColumns = 4; // scene cells: two rows of four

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

Box grid_cell(int i, int w, int h)
{
	const int cw = w / kColumns, ch = h / 4;
	return {(i % kColumns) * cw, h / 2 + (i / kColumns) * ch, cw, ch};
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

int multiview_cell(int x, int y, int w, int h)
{
	for (int i = 0; i < kColumns * 2; ++i) {
		const Box b = grid_cell(i, w, h);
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
	OBSWeakSource source; // Type::Source
	PickFn picked;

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

bool Projectors::open(Type type, obs_source_t *source, const std::wstring &title, int monitor, PickFn picked)
{
	if (windows_.size() >= kMaxWindows || (type == Type::Source && !source))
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
				for (size_t i = 0; i < state.scenes.size() && i < kColumns * 2; ++i) {
					OBSSourceAutoRelease text = text_source(state.scenes[i].name);
					labels.emplace_back(text.Get());
				}
		}
		if (w->type == Type::Multiview || w->type == Type::Preview) {
			std::vector<OBSSource> drawn;
			if (state.preview)
				drawn.push_back(state.preview);
			if (w->type == Type::Multiview)
				for (size_t i = 0; i < state.scenes.size() && i < kColumns * 2; ++i)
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
	if (w->type == Type::Source) {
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
	const int width = all.cx, height = all.cy;
	const Box preview{0, 0, width / 2, height / 2}, program{width / 2, 0, width - width / 2, height / 2};
	const auto inset = [](const Box &b) { return Box{b.x + 3, b.y + 3, std::max(1, b.cx - 6), std::max(1, b.cy - 6)}; };
	solid(preview, 0.1f, 0.7f, 0.2f);
	solid(inset(preview), 0.0f, 0.0f, 0.0f);
	if (s.preview)
		picture(inset(preview), s.preview, obs_source_get_width(s.preview), obs_source_get_height(s.preview));
	solid(program, 0.85f, 0.15f, 0.15f);
	solid(inset(program), 0.0f, 0.0f, 0.0f);
	picture(inset(program), nullptr, ovi.base_width, ovi.base_height);
	for (size_t i = 0; i < s.scenes.size() && i < kColumns * 2; ++i) {
		const Cell &cell = s.scenes[i];
		const Box b = grid_cell(static_cast<int>(i), width, height);
		if (cell.id == s.program_id)
			solid(b, 0.85f, 0.15f, 0.15f);
		else if (cell.id == s.preview_id)
			solid(b, 0.1f, 0.7f, 0.2f);
		else
			solid(b, 0.25f, 0.25f, 0.25f);
		solid(inset(b), 0.0f, 0.0f, 0.0f);
		if (cell.scene)
			picture(inset(b), cell.scene, obs_source_get_width(cell.scene), obs_source_get_height(cell.scene));
		if (i < w->labels.size() && w->labels[i])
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
		const int cell = multiview_cell(GET_X_LPARAM(lparam), GET_Y_LPARAM(lparam), client.right, client.bottom);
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
