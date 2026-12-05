#include "preview_window.hpp"

#include "host_log.hpp"

#include <obs.h>

#include <algorithm>
#include <cstdio>
#include <vector>

namespace {

constexpr wchar_t kClassName[] = L"BroadcastStudioLibobsHostPreview";

void client_size(HWND hwnd, uint32_t &cx, uint32_t &cy)
{
	RECT rc = {};
	GetClientRect(hwnd, &rc);
	cx = static_cast<uint32_t>(std::max<LONG>(rc.right - rc.left, 1));
	cy = static_cast<uint32_t>(std::max<LONG>(rc.bottom - rc.top, 1));
}

} // namespace

PreviewWindow::~PreviewWindow()
{
	destroy_display();
	destroy_window();
}

bool PreviewWindow::create(int width, int height, const wchar_t *title)
{
	HINSTANCE instance = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = window_proc;
	wc.hInstance = instance;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.lpszClassName = kClassName;
	// No background brush: libobs paints the whole client area.
	RegisterClassExW(&wc); // a second registration fails harmlessly

	RECT rc = {0, 0, width, height};
	AdjustWindowRect(&rc, WS_OVERLAPPEDWINDOW, FALSE);
	hwnd_ = CreateWindowExW(0, kClassName, title, WS_OVERLAPPEDWINDOW, 60, 60, rc.right - rc.left,
				rc.bottom - rc.top, nullptr, nullptr, instance, this);
	if (!hwnd_) {
		host_log::error("CreateWindowExW failed: %lu", GetLastError());
		return false;
	}
	ShowWindow(hwnd_, SW_SHOWNORMAL);
	UpdateWindow(hwnd_);
	host_log::info("preview window created %dx%d", width, height);
	return true;
}

bool PreviewWindow::attach_display()
{
	gs_init_data info = {};
	info.window.hwnd = hwnd_;
	client_size(hwnd_, info.cx, info.cy);
	info.format = GS_BGRA;
	info.zsformat = GS_ZS_NONE;

	display_ = obs_display_create(&info, 0xFF202020);
	if (!display_) {
		host_log::error("obs_display_create failed");
		return false;
	}
	obs_display_add_draw_callback(display_, draw, this);
	host_log::info("obs_display attached %ux%u", info.cx, info.cy);
	return true;
}

void PreviewWindow::destroy_display()
{
	if (!display_)
		return;
	obs_display_remove_draw_callback(display_, draw, this);
	obs_display_destroy(display_);
	display_ = nullptr;
	host_log::info("obs_display destroyed (frames drawn: %llu)", static_cast<unsigned long long>(frames_drawn()));
}

void PreviewWindow::destroy_window()
{
	if (!hwnd_)
		return;
	DestroyWindow(hwnd_);
	hwnd_ = nullptr;
}

void PreviewWindow::resize_client(int width, int height)
{
	RECT rc = {0, 0, width, height};
	AdjustWindowRect(&rc, WS_OVERLAPPEDWINDOW, FALSE);
	SetWindowPos(hwnd_, nullptr, 0, 0, rc.right - rc.left, rc.bottom - rc.top, SWP_NOMOVE | SWP_NOZORDER);
}

void PreviewWindow::minimize()
{
	ShowWindow(hwnd_, SW_MINIMIZE);
}

void PreviewWindow::restore()
{
	ShowWindow(hwnd_, SW_RESTORE);
}

bool PreviewWindow::save_screenshot(const std::string &path)
{
	// Bring the window on top so the screen region shows our client area.
	SetWindowPos(hwnd_, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
	Sleep(300);

	RECT rc = {};
	GetClientRect(hwnd_, &rc);
	POINT origin = {0, 0};
	ClientToScreen(hwnd_, &origin);
	const int w = rc.right - rc.left;
	const int h = rc.bottom - rc.top;

	HDC screen = GetDC(nullptr);
	HDC mem = CreateCompatibleDC(screen);
	HBITMAP bmp = CreateCompatibleBitmap(screen, w, h);
	HGDIOBJ old = SelectObject(mem, bmp);
	BitBlt(mem, 0, 0, w, h, screen, origin.x, origin.y, SRCCOPY);
	SelectObject(mem, old);

	BITMAPINFOHEADER bih = {sizeof(bih)};
	bih.biWidth = w;
	bih.biHeight = -h; // top-down rows
	bih.biPlanes = 1;
	bih.biBitCount = 32;
	bih.biCompression = BI_RGB;
	std::vector<uint8_t> pixels(static_cast<size_t>(w) * h * 4);
	GetDIBits(mem, bmp, 0, h, pixels.data(), reinterpret_cast<BITMAPINFO *>(&bih), DIB_RGB_COLORS);

	DeleteObject(bmp);
	DeleteDC(mem);
	ReleaseDC(nullptr, screen);
	SetWindowPos(hwnd_, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);

	BITMAPFILEHEADER bfh = {};
	bfh.bfType = 0x4D42; // "BM"
	bfh.bfOffBits = sizeof(bfh) + sizeof(bih);
	bfh.bfSize = bfh.bfOffBits + static_cast<DWORD>(pixels.size());

	FILE *f = nullptr;
	if (fopen_s(&f, path.c_str(), "wb") != 0 || !f)
		return false;
	std::fwrite(&bfh, sizeof(bfh), 1, f);
	std::fwrite(&bih, sizeof(bih), 1, f);
	std::fwrite(pixels.data(), 1, pixels.size(), f);
	std::fclose(f);
	host_log::info("preview screenshot %dx%d saved: %s", w, h, path.c_str());
	return true;
}

LRESULT CALLBACK PreviewWindow::window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
	}
	auto *self = reinterpret_cast<PreviewWindow *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));

	switch (msg) {
	case WM_SIZE:
		if (self && self->display_) {
			if (wparam == SIZE_MINIMIZED) {
				// Nothing is visible while minimized; skip rendering the preview.
				obs_display_set_enabled(self->display_, false);
				host_log::info("preview minimized, display disabled");
			} else {
				obs_display_set_enabled(self->display_, true);
				uint32_t cx, cy;
				client_size(hwnd, cx, cy);
				obs_display_resize(self->display_, cx, cy);
				host_log::info("preview resized to %ux%u", cx, cy);
			}
		}
		return 0;
	case WM_ERASEBKGND:
		return 1; // libobs paints the client area
	case WM_CLOSE:
		// Closing is handled by the scenario loop, which tears down the
		// display before destroying the window.
		if (self)
			self->close_requested_ = true;
		return 0;
	default:
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	}
}

void PreviewWindow::draw(void *param, uint32_t cx, uint32_t cy)
{
	// Runs on the libobs graphics thread. Letterbox the base canvas into
	// the window while keeping its aspect ratio.
	auto *self = static_cast<PreviewWindow *>(param);
	obs_video_info ovi = {};
	if (!obs_get_video_info(&ovi))
		return;

	const float scale = std::min(static_cast<float>(cx) / ovi.base_width, static_cast<float>(cy) / ovi.base_height);
	const int view_cx = static_cast<int>(ovi.base_width * scale);
	const int view_cy = static_cast<int>(ovi.base_height * scale);
	const int view_x = (static_cast<int>(cx) - view_cx) / 2;
	const int view_y = (static_cast<int>(cy) - view_cy) / 2;

	gs_viewport_push();
	gs_projection_push();
	gs_ortho(0.0f, static_cast<float>(ovi.base_width), 0.0f, static_cast<float>(ovi.base_height), -100.0f, 100.0f);
	gs_set_viewport(view_x, view_y, view_cx, view_cy);
	obs_render_main_texture();
	gs_projection_pop();
	gs_viewport_pop();

	self->frames_drawn_.fetch_add(1);
}
