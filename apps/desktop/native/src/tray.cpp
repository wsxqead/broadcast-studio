#include "tray.hpp"

#include <shellapi.h>

namespace {

NOTIFYICONDATAW data_of(HWND window)
{
	NOTIFYICONDATAW d{};
	d.cbSize = sizeof(d);
	d.hWnd = window;
	d.uID = 1;
	return d;
}

} // namespace

bool Tray::add(HWND window, UINT message, const std::wstring &tip)
{
	window_ = window;
	message_ = message;
	tip_ = tip;
	NOTIFYICONDATAW d = data_of(window);
	d.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
	d.uCallbackMessage = message;
	d.hIcon = reinterpret_cast<HICON>(GetClassLongPtrW(window, GCLP_HICON));
	if (!d.hIcon)
		d.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
	wcsncpy_s(d.szTip, tip.c_str(), _TRUNCATE);
	added_ = Shell_NotifyIconW(NIM_ADD, &d) != FALSE;
	return added_;
}

void Tray::remove()
{
	if (!added_)
		return;
	NOTIFYICONDATAW d = data_of(window_);
	Shell_NotifyIconW(NIM_DELETE, &d);
	added_ = false;
}

void Tray::restore()
{
	if (!added_)
		return;
	added_ = false;
	add(window_, message_, std::wstring(tip_));
}

UINT Tray::menu(const std::vector<Item> &items) const
{
	HMENU menu = CreatePopupMenu();
	if (!menu)
		return 0;
	for (const Item &item : items)
		AppendMenuW(menu, item.id ? MF_STRING | (item.enabled ? 0u : MF_GRAYED) : MF_SEPARATOR, item.id, item.text.c_str());
	POINT at{};
	GetCursorPos(&at);
	SetForegroundWindow(window_); // so a click elsewhere closes the menu
	const UINT picked = static_cast<UINT>(
		TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON, at.x, at.y, 0, window_, nullptr));
	DestroyMenu(menu);
	return picked;
}
