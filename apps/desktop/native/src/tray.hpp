#pragma once

// Notification-area icon (OBS' system tray): show/hide the window, start/stop, quit.
// The window owns it: its messages arrive at the window as `message`.

#include <windows.h>

#include <string>
#include <vector>

class Tray {
public:
	struct Item {
		UINT id;           // 0 = separator
		std::wstring text;
		bool enabled = true;
	};

	Tray() = default;
	~Tray() { remove(); }
	Tray(const Tray &) = delete;
	Tray &operator=(const Tray &) = delete;

	bool add(HWND window, UINT message, const std::wstring &tip);
	void remove();
	bool added() const { return added_; }
	// Explorer restarted: the icon has to be put back.
	void restore();
	// Shows the menu at the pointer; the chosen id, or 0.
	UINT menu(const std::vector<Item> &items) const;

private:
	bool added_ = false;
	HWND window_ = nullptr;
	UINT message_ = 0;
	std::wstring tip_;
};
