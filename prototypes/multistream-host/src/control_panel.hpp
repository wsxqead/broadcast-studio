#pragma once

// Phase 3.1 direct-run aid (not product UI): a plain Win32 window with a few
// buttons and a read-only status table, so the multistream engine can be
// tried without typing console commands. Buttons only queue the same text
// commands the console uses ("start A", "stop-all", ...); the main thread
// executes them. The product UI is Phase 4 work.

#include <functional>
#include <string>

#include <windows.h>

class ControlPanel {
public:
	using CommandFn = std::function<void(const std::string &)>;

	ControlPanel() = default;
	~ControlPanel();
	ControlPanel(const ControlPanel &) = delete;
	ControlPanel &operator=(const ControlPanel &) = delete;

	bool create(const wchar_t *title, CommandFn on_command);
	void set_status(const std::string &text); // monospace table, UTF-8
	void destroy();
	bool close_requested() const { return close_requested_; }
	HWND hwnd() const { return hwnd_; }

private:
	static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);

	HWND hwnd_ = nullptr;
	HWND status_ = nullptr;
	HFONT font_ = nullptr;
	HFONT mono_ = nullptr;
	CommandFn on_command_;
	std::string last_status_;
	bool close_requested_ = false;
};
