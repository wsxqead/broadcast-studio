#pragma once

// Detached panel windows (Phase 15, D-106): a UI panel (scenes, sources, mixer,
// broadcast controls, channels) shown in its own top-level window.
//
// Each window is a second WebView2 of the same UI bundle, opened with
// ?panel=<id>. It talks to the same host over the same protocol: requests are
// answered to the window that asked, engine events are sent to every window.
// There is exactly one engine, one scene collection and one set of outputs;
// a panel window only shows and commands them. Closing a panel window never
// stops anything. The windows are owned by the main window (always above it,
// destroyed with it, no extra taskbar button).
//
// Positions are physical screen pixels. A saved rectangle that is no longer on
// any monitor (monitor unplugged, resolution change) is moved back onto the
// monitor of the main window before the window is shown.
//
// Not included: the native preview and the browser docks. They are child
// windows of the main window placed over an HTML rectangle; the preview is
// bound to the engine's display and is analysed in docs/42 §5.

#include "webview_host.hpp"

#include <obs.h>

#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include <windows.h>

class PanelWindows {
public:
	using MessageFn = std::function<void(const std::string &panel, const std::string &json)>;
	using EventFn = std::function<void(const char *event, obs_data_t *data)>;
	struct Rect {
		int x = 0, y = 0, width = 0, height = 0; // outer window rectangle, physical screen pixels
	};

	static bool allowed(const std::string &panel); // fixed allow-list of panel ids
	static const wchar_t *kClassName;

	void init(HWND owner, WebViewHost::Config base, MessageFn on_message, EventFn on_event);
	// Opens the window, or moves it when it is already open. `want` = nullptr: default place near the main window.
	bool open(const std::string &panel, const std::wstring &title, const Rect *want, Rect &actual, std::string &error);
	bool close(const std::string &panel); // by request: no panel.window event
	void close_all();                       // program shutdown: no events, nothing is restored
	void set_title(const std::string &panel, const std::wstring &title);
	void broadcast(const std::string &json);
	bool post(const std::string &panel, const std::string &json);
	bool is_open(const std::string &panel) const { return windows_.count(panel) != 0; }
	size_t count() const { return windows_.size(); }
	// Test automation: window handles (our own windows only).
	std::vector<std::pair<std::string, HWND>> list() const;
	void begin_shutdown() { closing_ = true; }

private:
	struct Win {
		PanelWindows *owner = nullptr;
		std::string id;
		HWND hwnd = nullptr;
		WebViewHost web;
		bool ready = false;
		bool in_move = false;
		bool dead = false;
	};
	static LRESULT CALLBACK proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	LRESULT on_message(Win &w, UINT msg, WPARAM wparam, LPARAM lparam);
	Rect fit(const Rect &want) const;
	Rect default_rect() const;
	void notify(Win &w, const char *state);
	void remove(const std::string &id);
	static bool register_class(HWND owner);

	HWND owner_ = nullptr;
	WebViewHost::Config base_;
	MessageFn on_message_;
	EventFn on_event_;
	std::map<std::string, std::unique_ptr<Win>> windows_;
	bool closing_ = false;
};
