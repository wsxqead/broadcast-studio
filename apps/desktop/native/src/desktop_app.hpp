#pragma once

// Main window of the desktop app: hosts the UI WebView and the native
// preview, routes protocol messages, drives timers and the close sequence.
// Everything here runs on the main (UI) thread. Engine threads only push to
// the event queue, which wakes this window with a posted message.

#include "config_service.hpp"
#include "dock_host.hpp"
#include "engine_controller.hpp"
#include "event_queue.hpp"
#include "hotkeys.hpp"
#include "preview_host.hpp"
#include "webview_host.hpp"

#include <memory>
#include <string>
#include <vector>

#include <windows.h>

struct AppOptions {
	std::wstring ui_dir;
	std::wstring dev_url;
	std::wstring webview_data_dir;
	std::wstring dock_data_dir; // browser docks: a separate WebView2 user data folder (Phase 5.5)
	std::string assets_dir;
	std::string recordings_dir;
	bool browser = true;
	bool qt_app = false;
	int simulate_webview_failure = 0; // test only (mock of WebView2 start-up failures, docs/32)
	int exit_after_ms = 0; // test automation: close (forced) this long after the engine is ready
	std::wstring settings_dir; // empty: %APPDATA%\<product>\settings
	std::wstring dialog_file;  // test automation: answer export/import file dialogs with this path
};

class DesktopApp {
public:
	explicit DesktopApp(AppOptions options);
	~DesktopApp();

	bool create();
	int exit_code() const { return exit_code_; }

private:
	static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam);
	LRESULT on_message(UINT msg, WPARAM wparam, LPARAM lparam);

	void init_engine();
	void on_web_message(const std::string &json);
	LPCWSTR on_preview_pointer(const PreviewHost::Pointer &p);
	void emit(const char *event, obs_data_t *data);
	void drain_events();
	void layout();
	void request_close(bool forced);
	void begin_shutdown();
	void tick_shutdown();
	void finish_shutdown();
	bool handle_hotkey_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	void apply_hotkeys(); // from the settings at startup

	AppOptions options_;
	EventQueue queue_;
	PreviewHost preview_;
	WebViewHost web_;
	std::unique_ptr<EngineController> engine_;
	std::unique_ptr<ConfigService> config_;
	DockHost docks_;           // after config_: destroyed first (its windows are children of hwnd_)
	hotkeys::Service hotkeys_;
	struct PendingFileCommand {
		int64_t id;
		std::string cmd;
		std::string profile_id;
		// dialog.openFile (Phase 5.2: path properties)
		std::string mode;   // open | save | dir
		std::string filter; // libobs/Qt style "Images (*.png *.jpg);;All Files (*.*)"
		std::string default_path;
	};
	std::vector<PendingFileCommand> pending_files_;
	void run_file_command();
	void run_open_dialog(const PendingFileCommand &pf);
	HWND hwnd_ = nullptr;
	uint64_t seq_ = 0;
	bool web_ready_ = false;
	bool shutting_down_ = false;
	bool finished_ = false;
	ULONGLONG shutdown_started_ms_ = 0;
	ULONGLONG ready_at_ms_ = 0;
	int exit_code_ = 0;
};
