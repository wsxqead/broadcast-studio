#pragma once

// Browser docks (Phase 5.5): user web pages (chat, alerts dashboard, ...)
// beside the control UI. They are never part of the broadcast: they are
// ordinary windows, not libobs sources.
//
// Trust boundary (docs/30 §3): docks show external pages and are untrusted.
// - Own WebView2 environment with its own user data folder (separate browser
//   process, cookies, storage) - never the control UI's environment.
// - No message bridge: web messages and host objects are disabled and no
//   handler is registered, so a page cannot reach engine commands.
// - Only http/https navigations (top level and frames); file:, data:,
//   javascript:, edge:, external protocols ... are cancelled.
// - Permissions (camera, microphone, location, notifications, ...) denied,
//   downloads cancelled, popups opened in the same dock, TLS errors never
//   ignored, single sign-on with the Windows account off, password autosave off.
// - Logs carry the origin (scheme://host) only, never paths or query strings
//   (widget URLs often carry tokens).
//
// Storage: each dock uses the profile "shared" (logins shared by every
// shared dock) or its own isolated profile (deleted with the dock).
// Placement: docked docks are child windows the UI positions (like the
// preview, with occlusion holes for floating menus); a floating dock is an
// owned top-level window. Main thread only.

#include "protocol.hpp"

#include <obs.hpp>

#include <functional>
#include <memory>
#include <string>
#include <vector>

#include <windows.h>
#include <wrl.h>

#include <WebView2.h>

class DockHost {
public:
	using EmitFn = std::function<void(const char *event, obs_data_t *data)>;
	using ChangedFn = std::function<void()>; // the definitions changed: save the workspace

	static constexpr size_t kMaxDocks = 16;

	DockHost() = default;
	~DockHost();
	DockHost(const DockHost &) = delete;
	DockHost &operator=(const DockHost &) = delete;

	void init(HWND main, std::wstring data_dir, bool dev_mode, EmitFn emit, ChangedFn changed);
	// Replaces every dock with the workspace's list (startup, workspace switch).
	void load(obs_data_array_t *defs);
	obs_data_array_t *save() const; // definitions for the workspace document (caller releases)
	static bool owns(const std::string &cmd);
	// css_scale: physical pixels per CSS pixel of the control UI.
	bool handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err, double css_scale);
	void close_all(); // shutdown: every WebView closed, windows destroyed
	size_t count() const { return docks_.size(); }
	size_t live_count() const;

private:
	struct Dock {
		DockHost *host = nullptr;
		std::string id, name, url;
		std::string storage = "shared";     // shared | isolated
		std::string hidden_policy = "keep"; // keep (page stays loaded) | unload
		std::string side = "right";         // left | right (docked column)
		bool visible = true;
		bool muted = true;
		bool floating = false;
		double size = 1.0;  // relative height in its column
		RECT float_rect{};  // floating window, screen pixels (empty = default)
		// runtime
		HWND container = nullptr;
		bool container_floating = false;
		Microsoft::WRL::ComPtr<ICoreWebView2Controller> controller;
		Microsoft::WRL::ComPtr<ICoreWebView2> webview;
		uint64_t generation = 0; // a late creation callback of an older generation is dropped
		bool creating = false;
		std::string status = "idle"; // idle|creating|loading|loaded|failed|crashed|unloaded|hidden
		std::string error;           // navigation error / failure kind
		std::string title, current_url;
		bool can_back = false, can_forward = false, audio_playing = false;
		std::string blocked; // last blocked action: scheme|download|popup|permission|certificate|external
		int blocked_count = 0;
		bool placed = false; // docked: the UI gave a rectangle in the last dock.setBounds
		RECT rect{};          // docked: main window client pixels
		std::vector<RECT> holes; // docked: occlusion holes, container coordinates
		int data_clears = 0;  // completed "clear cookies and site data" runs
		int http_status = 0;  // last main document HTTP status (0 = none)
		int messages_dropped = 0; // web messages that reached the host anyway (never processed)
	};

	Dock *find(const std::string &id) const;
	bool should_live(const Dock &d) const { return d.visible || d.hidden_policy == "keep"; }
	void ensure_environment();
	void sync(Dock &d); // create / close the WebView and the window as the definition asks
	void create_container(Dock &d);
	void create_webview(Dock &d);
	void configure(Dock &d);
	void close_webview(Dock &d, const char *status);
	void destroy(Dock &d, bool delete_profile);
	void place(Dock &d);
	void emit_changed();
	void browser_exited(); // the dock browser process is gone: every WebView must be created again
	static std::wstring profile_of(const Dock &d);
	void note_blocked(Dock &d, const char *kind, const std::wstring &uri);
	bool update(Dock &d, obs_data_t *p, protocol::Error &err);
	obs_data_t *dock_json(const Dock &d) const;
	obs_data_t *list_json() const;
	static LRESULT CALLBACK container_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);

	HWND main_ = nullptr;
	std::wstring data_dir_;
	bool dev_mode_ = false;
	EmitFn emit_;
	ChangedFn changed_;
	std::vector<std::unique_ptr<Dock>> docks_; // order = stacking order in a column
	Microsoft::WRL::ComPtr<ICoreWebView2Environment> env_;
	bool env_creating_ = false;
	std::string env_error_;
	uint32_t browser_pid_ = 0;
	bool closing_ = false;
};
