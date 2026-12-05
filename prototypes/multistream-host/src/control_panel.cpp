#include "control_panel.hpp"

#include <vector>

namespace {

constexpr wchar_t kClassName[] = L"BroadcastStudioMsControlPanel";

struct Button {
	int id;
	const wchar_t *label;
	const char *command;
	int col;
	int row;
};

// Row 0: per-destination start, row 1: per-destination stop, row 2: all + status.
const Button kButtons[] = {
	{101, L"Start A", "start A", 0, 0},   {102, L"Start B", "start B", 1, 0},
	{103, L"Start C", "start C", 2, 0},   {104, L"Start all", "start-all", 3, 0},
	{111, L"Stop A", "stop A", 0, 1},     {112, L"Stop B", "stop B", 1, 1},
	{113, L"Stop C", "stop C", 2, 1},     {114, L"Stop all", "stop-all", 3, 1},
	{121, L"Log STATS", "status", 0, 2},  {122, L"Quit", "quit", 3, 2},
};

constexpr int kButtonW = 130;
constexpr int kButtonH = 32;
constexpr int kGap = 8;
constexpr int kStatusTop = kGap + 3 * (kButtonH + kGap) + 4;
constexpr int kClientW = 4 * kButtonW + 5 * kGap + 220;
constexpr int kClientH = kStatusTop + 300;

std::wstring widen(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

} // namespace

ControlPanel::~ControlPanel()
{
	destroy();
}

bool ControlPanel::create(const wchar_t *title, CommandFn on_command)
{
	on_command_ = std::move(on_command);
	HINSTANCE inst = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = window_proc;
	wc.hInstance = inst;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_BTNFACE + 1);
	wc.lpszClassName = kClassName;
	RegisterClassExW(&wc); // fails harmlessly if already registered

	RECT rc = {0, 0, kClientW, kClientH};
	const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
	AdjustWindowRect(&rc, style, FALSE);
	hwnd_ = CreateWindowExW(0, kClassName, title, style, 1060, 60, rc.right - rc.left, rc.bottom - rc.top, nullptr,
				nullptr, inst, this);
	if (!hwnd_)
		return false;

	// Fonts scaled for the window's DPI (the executable is Per-Monitor V2 aware).
	const UINT dpi = GetDpiForWindow(hwnd_);
	font_ = CreateFontW(-MulDiv(9, static_cast<int>(dpi), 72), 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0,
			    CLEARTYPE_QUALITY, 0, L"Segoe UI");
	mono_ = CreateFontW(-MulDiv(9, static_cast<int>(dpi), 72), 0, 0, 0, FW_NORMAL, 0, 0, 0, DEFAULT_CHARSET, 0, 0,
			    CLEARTYPE_QUALITY, FIXED_PITCH, L"Consolas");
	const auto scale = [dpi](int v) { return MulDiv(v, static_cast<int>(dpi), 96); };
	if (dpi != 96) {
		RECT r = {0, 0, scale(kClientW), scale(kClientH)};
		AdjustWindowRectExForDpi(&r, style, FALSE, 0, dpi);
		SetWindowPos(hwnd_, nullptr, 0, 0, r.right - r.left, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER);
	}
	for (const Button &b : kButtons) {
		HWND h = CreateWindowExW(0, L"BUTTON", b.label, WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
					 scale(kGap + b.col * (kButtonW + kGap)), scale(kGap + b.row * (kButtonH + kGap)),
					 scale(kButtonW), scale(kButtonH), hwnd_,
					 reinterpret_cast<HMENU>(static_cast<INT_PTR>(b.id)), inst, nullptr);
		SendMessageW(h, WM_SETFONT, reinterpret_cast<WPARAM>(font_), TRUE);
	}
	status_ = CreateWindowExW(WS_EX_CLIENTEDGE, L"EDIT", L"",
				  WS_CHILD | WS_VISIBLE | ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL,
				  scale(kGap), scale(kStatusTop), scale(kClientW - 2 * kGap),
				  scale(kClientH - kStatusTop - kGap), hwnd_, nullptr, inst, nullptr);
	SendMessageW(status_, WM_SETFONT, reinterpret_cast<WPARAM>(mono_), TRUE);
	ShowWindow(hwnd_, SW_SHOWNOACTIVATE);
	return true;
}

void ControlPanel::set_status(const std::string &text)
{
	if (!status_ || text == last_status_)
		return;
	last_status_ = text;
	SetWindowTextW(status_, widen(text).c_str());
}

void ControlPanel::destroy()
{
	if (hwnd_) {
		DestroyWindow(hwnd_);
		hwnd_ = nullptr;
		status_ = nullptr;
	}
	if (font_)
		DeleteObject(font_);
	if (mono_)
		DeleteObject(mono_);
	font_ = mono_ = nullptr;
}

LRESULT CALLBACK ControlPanel::window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
	}
	auto *self = reinterpret_cast<ControlPanel *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	switch (msg) {
	case WM_COMMAND:
		if (self && HIWORD(wparam) == BN_CLICKED) {
			for (const Button &b : kButtons) {
				if (b.id == LOWORD(wparam) && self->on_command_) {
					self->on_command_(b.command);
					return 0;
				}
			}
		}
		break;
	case WM_CLOSE:
		if (self)
			self->close_requested_ = true; // the main loop shuts down in order
		return 0;
	default:
		break;
	}
	return DefWindowProcW(hwnd, msg, wparam, lparam);
}
