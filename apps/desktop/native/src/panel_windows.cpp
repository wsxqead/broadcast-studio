#include "panel_windows.hpp"

#include "host_log.hpp"
#include "protocol.hpp"

#include <algorithm>

namespace {

constexpr int kDefaultW = 360; // CSS px at 96 dpi
constexpr int kDefaultH = 480;
constexpr int kMinW = 240;
constexpr int kMinH = 160;
constexpr UINT kRemoveMessage = WM_APP + 1;
constexpr DWORD kStyle = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME;

} // namespace

const wchar_t *PanelWindows::kClassName = L"BroadcastStudioPanelWindow";

bool PanelWindows::allowed(const std::string &panel)
{
	for (const char *p : {"channels", "scenes", "sources", "mixer", "controls", "stats"})
		if (panel == p)
			return true;
	return false;
}

bool PanelWindows::register_class(HWND owner)
{
	static bool done = false;
	if (done)
		return true;
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = &PanelWindows::proc;
	wc.hInstance = GetModuleHandleW(nullptr);
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
	wc.lpszClassName = kClassName;
	wc.hIcon = owner ? reinterpret_cast<HICON>(GetClassLongPtrW(owner, GCLP_HICON)) : nullptr;
	if (!RegisterClassExW(&wc) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS)
		return false;
	done = true;
	return true;
}

void PanelWindows::init(HWND owner, WebViewHost::Config base, MessageFn on_message, EventFn on_event)
{
	owner_ = owner;
	base_ = std::move(base);
	base_.simulate_ui_crash.clear(); // test switches belong to the main UI only
	base_.simulate_failure = 0;
	on_message_ = std::move(on_message);
	on_event_ = std::move(on_event);
}

PanelWindows::Rect PanelWindows::default_rect() const
{
	const UINT dpi = owner_ ? GetDpiForWindow(owner_) : 96;
	RECT o{};
	GetWindowRect(owner_, &o);
	Rect r;
	r.width = MulDiv(kDefaultW, static_cast<int>(dpi), 96);
	r.height = MulDiv(kDefaultH, static_cast<int>(dpi), 96);
	const int cascade = MulDiv(32, static_cast<int>(dpi), 96) * static_cast<int>(windows_.size());
	r.x = o.left + (o.right - o.left - r.width) / 2 + cascade;
	r.y = o.top + (o.bottom - o.top - r.height) / 2 + cascade;
	return r;
}

// A rectangle whose title bar can still be grabbed on some monitor stays as it is (clamped in size).
// Otherwise the window is centred on the main window's monitor (monitor unplugged, resolution changed).
PanelWindows::Rect PanelWindows::fit(const Rect &want) const
{
	const UINT dpi = owner_ ? GetDpiForWindow(owner_) : 96;
	Rect r = want;
	r.width = std::max(r.width, MulDiv(kMinW, static_cast<int>(dpi), 96));
	r.height = std::max(r.height, MulDiv(kMinH, static_cast<int>(dpi), 96));
	const int strip_h = MulDiv(40, static_cast<int>(dpi), 96);
	const int strip_min_w = MulDiv(120, static_cast<int>(dpi), 96);
	RECT strip{r.x, r.y, r.x + r.width, r.y + strip_h};
	HMONITOR mon = MonitorFromRect(&strip, MONITOR_DEFAULTTONULL);
	bool ok = false;
	if (mon) {
		MONITORINFO mi = {sizeof(mi)};
		RECT inter{};
		if (GetMonitorInfoW(mon, &mi) && IntersectRect(&inter, &strip, &mi.rcWork))
			ok = (inter.right - inter.left) >= strip_min_w && (inter.bottom - inter.top) >= strip_h / 2;
		if (ok) {
			r.width = std::min<int>(r.width, mi.rcWork.right - mi.rcWork.left);
			r.height = std::min<int>(r.height, mi.rcWork.bottom - mi.rcWork.top);
			return r;
		}
	}
	HMONITOR home = MonitorFromWindow(owner_, MONITOR_DEFAULTTONEAREST);
	MONITORINFO mi = {sizeof(mi)};
	GetMonitorInfoW(home, &mi);
	const int ww = mi.rcWork.right - mi.rcWork.left;
	const int wh = mi.rcWork.bottom - mi.rcWork.top;
	r.width = std::min(r.width, ww);
	r.height = std::min(r.height, wh);
	r.x = mi.rcWork.left + (ww - r.width) / 2;
	r.y = mi.rcWork.top + (wh - r.height) / 2;
	host_log::info("panel window: the saved position is on no monitor, moved to the main window's monitor");
	return r;
}

bool PanelWindows::open(const std::string &panel, const std::wstring &title, const Rect *want, Rect &actual, std::string &error)
{
	if (closing_) {
		error = "shutting down";
		return false;
	}
	if (!allowed(panel)) {
		error = "this panel cannot be shown in its own window";
		return false;
	}
	const Rect target = fit(want ? *want : default_rect());
	if (auto it = windows_.find(panel); it != windows_.end()) {
		Win &w = *it->second;
		SetWindowPos(w.hwnd, nullptr, target.x, target.y, target.width, target.height, SWP_NOZORDER | SWP_NOACTIVATE);
		if (!title.empty())
			SetWindowTextW(w.hwnd, title.c_str());
		actual = target;
		return true;
	}
	if (windows_.size() >= 8 || !register_class(owner_)) {
		error = "too many panel windows";
		return false;
	}
	auto w = std::make_unique<Win>();
	w->owner = this;
	w->id = panel;
	Win *raw = w.get();
	w->hwnd = CreateWindowExW(0, kClassName, title.empty() ? L"Panel" : title.c_str(), kStyle, target.x, target.y, target.width, target.height, owner_,
				  nullptr, GetModuleHandleW(nullptr), raw);
	if (!w->hwnd) {
		error = "window creation failed";
		return false;
	}
	WebViewHost::Config cfg = base_;
	cfg.query = L"?panel=" + std::wstring(panel.begin(), panel.end()); // ids are the ASCII allow-list
	const std::string id = panel;
	w->web.create(
		w->hwnd, cfg,
		[this, id](const std::string &json) {
			if (on_message_)
				on_message_(id, json);
		},
		[this, id](bool ok, HRESULT hr) {
			auto it = windows_.find(id);
			if (it == windows_.end())
				return;
			it->second->ready = ok;
			if (!ok)
				host_log::error("panel window %s: the UI could not start (hr=0x%08lx); the window stays empty, close it to dock the panel again", id.c_str(),
						static_cast<unsigned long>(hr));
			else
				host_log::info("panel window %s: UI ready", id.c_str());
		});
	windows_[panel] = std::move(w);
	RECT rc;
	GetClientRect(raw->hwnd, &rc);
	raw->web.set_bounds(rc);
	ShowWindow(raw->hwnd, SW_SHOWNOACTIVATE);
	GetWindowRect(raw->hwnd, &rc);
	actual = {rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top};
	host_log::info("panel window %s opened (%d,%d %dx%d)", panel.c_str(), actual.x, actual.y, actual.width, actual.height);
	return true;
}

void PanelWindows::notify(Win &w, const char *state)
{
	if (closing_ || !on_event_)
		return;
	RECT rc;
	if (IsIconic(w.hwnd) || !GetWindowRect(w.hwnd, &rc))
		return;
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "panel", w.id.c_str());
	obs_data_set_string(d, "state", state);
	obs_data_set_int(d, "x", rc.left);
	obs_data_set_int(d, "y", rc.top);
	obs_data_set_int(d, "width", rc.right - rc.left);
	obs_data_set_int(d, "height", rc.bottom - rc.top);
	on_event_("panel.window", d);
}

void PanelWindows::remove(const std::string &id)
{
	auto it = windows_.find(id);
	if (it == windows_.end())
		return;
	Win &w = *it->second;
	HWND h = w.hwnd;
	w.dead = true;
	w.web.stop_retries();
	w.web.close(); // the WebView2 controller of this window only; the engine is untouched
	SetWindowLongPtrW(h, GWLP_USERDATA, 0);
	if (IsWindow(h))
		DestroyWindow(h);
	windows_.erase(it);
}

bool PanelWindows::close(const std::string &panel)
{
	if (!windows_.count(panel))
		return false;
	remove(panel);
	return true;
}

void PanelWindows::close_all()
{
	closing_ = true;
	while (!windows_.empty())
		remove(windows_.begin()->first);
}

void PanelWindows::set_title(const std::string &panel, const std::wstring &title)
{
	if (auto it = windows_.find(panel); it != windows_.end())
		SetWindowTextW(it->second->hwnd, title.c_str());
}

void PanelWindows::broadcast(const std::string &json)
{
	for (auto &[id, w] : windows_)
		if (w->ready)
			w->web.post_json(json);
}

bool PanelWindows::post(const std::string &panel, const std::string &json)
{
	auto it = windows_.find(panel);
	if (it == windows_.end())
		return false; // the window was closed while a dialog was open: the answer has nobody to go to
	it->second->web.post_json(json);
	return true;
}

std::vector<std::pair<std::string, HWND>> PanelWindows::list() const
{
	std::vector<std::pair<std::string, HWND>> out;
	for (const auto &[id, w] : windows_)
		out.emplace_back(id, w->hwnd);
	return out;
}

LRESULT CALLBACK PanelWindows::proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *cs = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	}
	auto *w = reinterpret_cast<Win *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	if (!w || w->dead)
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	return w->owner->on_message(*w, msg, wparam, lparam);
}

LRESULT PanelWindows::on_message(Win &w, UINT msg, WPARAM wparam, LPARAM lparam)
{
	switch (msg) {
	case WM_SIZE:
		if (wparam != SIZE_MINIMIZED) {
			RECT rc;
			GetClientRect(w.hwnd, &rc);
			w.web.set_bounds(rc);
			if (!w.in_move)
				notify(w, "moved");
		}
		return 0;
	case WM_GETMINMAXINFO: {
		auto *mmi = reinterpret_cast<MINMAXINFO *>(lparam);
		const UINT dpi = GetDpiForWindow(w.hwnd);
		mmi->ptMinTrackSize.x = MulDiv(kMinW, static_cast<int>(dpi), 96);
		mmi->ptMinTrackSize.y = MulDiv(kMinH, static_cast<int>(dpi), 96);
		return 0;
	}
	case WM_MOVE:
		if (!w.in_move)
			notify(w, "moved"); // moved by a program call; a user drag reports once when it ends
		return 0;
	case WM_ENTERSIZEMOVE:
		w.in_move = true;
		return 0;
	case WM_EXITSIZEMOVE:
		w.in_move = false;
		notify(w, "moved");
		return 0;
	case WM_DPICHANGED: {
		const RECT *r = reinterpret_cast<const RECT *>(lparam);
		SetWindowPos(w.hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
		return 0;
	}
	case WM_TIMER:
		if (wparam == WebViewHost::kRetryTimerId) {
			w.web.retry_now();
			return 0;
		}
		if (wparam == WebViewHost::kRecoverTimerId) {
			w.ready = false;
			w.web.recover_now();
			return 0;
		}
		return DefWindowProcW(w.hwnd, msg, wparam, lparam);
	case WM_CLOSE:
		// The title-bar close button docks the panel back into the main window: tell the UI,
		// then destroy this window after the current message (never from inside its own procedure).
		if (!closing_)
			notify(w, "closed");
		ShowWindow(w.hwnd, SW_HIDE);
		PostMessageW(w.hwnd, kRemoveMessage, 0, 0);
		return 0;
	case kRemoveMessage: {
		const std::string id = w.id;
		remove(id); // w is gone after this line
		return 0;
	}
	default:
		return DefWindowProcW(w.hwnd, msg, wparam, lparam);
	}
}
