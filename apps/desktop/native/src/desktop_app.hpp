#pragma once

#include "account_host.hpp"
#include "collab_host.hpp"
#include "tray.hpp"
#include "window_options.hpp"
#include "bandwidth_test.hpp"
#include "encoder_test.hpp"
#include "ingest_probe.hpp"
#include "projector.hpp"

// Main window of the desktop app: hosts the UI WebView and the native
// preview, routes protocol messages, drives timers and the close sequence.
// Everything here runs on the main (UI) thread. Engine threads only push to
// the event queue, which wakes this window with a posted message.

#include "instances.hpp"
#include "config_service.hpp"
#include "dock_host.hpp"
#include "engine_controller.hpp"
#include "event_queue.hpp"
#include "hotkeys.hpp"
#include "panel_windows.hpp"
#include "preview_host.hpp"
#include "frontend_api.hpp"
#include "plugin_host.hpp"
#include "virtual_camera.hpp"
#include "remote_control.hpp"
#include "scene_switcher.hpp"
#include "script_host.hpp"
#include "update_service.hpp"
#include "webview_host.hpp"

#include <memory>
#include <string>

#include <util/platform.h>
#include <vector>

#include <windows.h>

// What the command line asks for after start-up (OBS: --startstreaming, --scene ...).
struct StartupRequest {
	bool stream = false, record = false, replay = false, virtual_camera = false, studio = false;
	bool minimize_to_tray = false, always_on_top = false;
	std::string scene, profile; // names
	bool any_action() const
	{
		return stream || record || replay || virtual_camera || studio || !scene.empty() || !profile.empty();
	}
};

struct AppOptions {
	StartupRequest startup;
	bool portable = false; // data beside the program (--portable or portable.txt)
	std::wstring ui_dir;
	std::wstring dev_url;
	std::wstring webview_data_dir;
	std::wstring dock_data_dir; // browser docks: a separate WebView2 user data folder (Phase 5.5)
	std::string assets_dir;
	std::string recordings_dir;
	bool browser = true;
	bool qt_app = false;
	bool safe_mode = false;     // --safe-mode (or "next start" in the settings): no plugins, scripts or WebSocket
	bool first_run = false;    // test automation: new-user template (one scene + welcome) even with --settings-dir (Phase 14)
	bool dev_template = false; // use the Local A/B/C development template without --settings-dir
	int simulate_webview_failure = 0; // test only (mock of WebView2 start-up failures, docs/32)
	std::string simulate_ui_crash; // dev builds only: crash the UI "render" or "browser" process once after the first load (Phase 9.0 test)
	int exit_after_ms = 0; // test automation: close (forced) this long after the engine is ready
	std::wstring settings_dir; // empty: %APPDATA%\<product>\settings
	std::wstring instance_name;    // WP2: named instance (empty = default)
	instances::Context instances;  // WP2: the other instances of this program
	ULONG_PTR window_key = 0;      // marks the main window of this instance
	std::wstring obs_dir;      // test automation: OBS configuration folder instead of %APPDATA%\obs-studio (never the real one in tests)
	std::wstring log_path;     // this run's log (diagnostic export)
	std::wstring dialog_file;  // test automation: answer export/import file dialogs with this path
	std::string account_test_base; // test automation: a loopback stand-in for the platform (127.0.0.1 only)
	std::string ingest_test_list;  // dev builds only: "name|rtmp://127.0.0.1:port/app;..." instead of Twitch's servers
	// Phase 7 (D-76~D-80)
	std::wstring updates_dir;        // downloaded installers + anti-rollback state (user-writable, outside the install folder)
	std::wstring install_dir;        // set only for an installed copy (install-manifest.txt present); updates apply only there
	std::string module_config_dir;   // libobs plugin config/cache (obs-browser profile ...); empty = ../../config/desktop (development folder)
	std::wstring crash_dir;          // crash dumps folder (shown to the user, never uploaded)
	std::string update_url;          // default manifest URL; empty = update feature unconfigured (nothing is contacted)
	std::wstring update_installer_args; // dev builds only (test automation), e.g. /NOINTEGRATION
	std::string update_e2e;          // dev builds only (test automation): check | apply | gate (see docs/35 §9)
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
	// `panel`: empty = the main UI, else the id of the detached panel window that sent it (answers go back there).
	void on_web_message(const std::string &json, const std::string &panel = {});
	void send_to(const std::string &panel, const std::string &json);
	bool handle_panel_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err, const std::string &from);
	LPCWSTR on_preview_pointer(const PreviewHost::Pointer &p);
	void emit(const char *event, obs_data_t *data);
	void drain_events();
	void layout();
	void request_close(bool forced);
	void begin_shutdown();
	bool restore_window_placement(); // WP1
	void save_window_placement();
	void show_preview_menu();
	OBSDataArray menu_items_;
	bool menu_open_ = false;
	// Tray (program settings trayEnabled / trayMinimize / trayStart)
	void update_tray();
	void show_main_window(bool show);
	void tray_menu();
	void tray_action(const char *action);
	Tray tray_;
	// Window and process options (WP2 bundle 4).
	void apply_window_options();
	bool handle_window_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	OBSDataAutoRelease window_state();
	void set_fullscreen(bool on);
	window_options::Fullscreen fullscreen_;
	bool topmost_ = false;
	OBSDataAutoRelease process_stats();
	os_cpu_usage_info_t *cpu_info_ = nullptr;
	void run_startup_request();
	bool startup_done_ = false;
	EncoderTest encoder_test_; // setup wizard
	BandwidthTest bandwidth_test_;
	IngestProbe ingest_probe_;
	std::vector<IngestServer> ingest_servers() const; // Twitch's published servers
	bool handle_encoder_test(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	bool handle_bandwidth_test(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	bool tray_start_done_ = false;
	UINT taskbar_created_ = 0;
	void update_sleep_block(); // WP1: no sleep while streaming/recording
	bool sleep_blocked_ = false;
	void tick_shutdown();
	void finish_shutdown();
	bool handle_hotkey_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	void apply_hotkeys(); // from the settings at startup
	static bool in_focus(); // one of this program's windows has the keyboard focus
	bool hotkeys_suppressed() const; // HK-03
	void apply_imported(const protocol::Request &req, obs_data_t *result); // shortcuts and docks of an OBS import
	bool frontend_tool_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	bool projector_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	projector::Projectors projectors_;
	bool handle_update_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	OBSDataAutoRelease update_state_data(); // snapshot as protocol JSON
	bool handle_instance_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	std::string update_gate_reason() const;
	UpdateService update_;
	void update_e2e_tick();   // test automation: drives check -> download -> apply without clicking
	std::string e2e_phase_;
	ULONGLONG e2e_wait_until_ = 0;

	AppOptions options_;
	EventQueue queue_;
	PreviewHost preview_;
	WebViewHost web_;
	std::unique_ptr<CollabHost> collab_; // made on first use
	std::unique_ptr<AccountHost> account_; // platform account link, made on first use
	AccountHost &account();
	bool prepare_flextv(const protocol::Request &req, const std::string &panel);
	std::unique_ptr<EngineController> engine_;
	std::unique_ptr<ConfigService> config_;
	std::unique_ptr<ScriptHost> scripts_; // exists while the engine runs
	std::filesystem::path settings_root_;
	std::unique_ptr<VirtualCamera> vcam_;
	std::unique_ptr<PluginHost> plugins_; // third-party OBS plugins the user added
	std::unique_ptr<FrontendApi> frontend_; // obs_frontend_* for scripts, browser sources and plugins
	std::unique_ptr<RemoteControl> remote_; // external control (WebSocket); exists while the engine runs
	std::unique_ptr<SceneSwitcher> switcher_; // automatic scene switching
	// A command for the engine, from the UI or an external controller.
	// A command from the frontend API or the remote control.
	bool screenshot_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	std::string diagnostic_facts() const;
	bool virtualcam_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	bool outside_command(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err,
			     bool prepared = false);
	void warn_flextv_prepare(const std::string &why);
	bool engine_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err);
	DockHost docks_;           // after config_: destroyed first (its windows are children of hwnd_)
	PanelWindows panels_;      // Phase 15: detached panel windows (owned by hwnd_)
	hotkeys::Service hotkeys_;
	struct PendingFileCommand {
		int64_t id;
		std::string cmd;
		std::string profile_id;
		// dialog.openFile (Phase 5.2: path properties)
		std::string mode;   // open | save | dir
		std::string filter; // libobs/Qt style "Images (*.png *.jpg);;All Files (*.*)"
		std::string default_path;
		std::string panel; // window that asked ("" = main UI): the answer goes back there
	};
	std::vector<PendingFileCommand> pending_files_;
	void run_file_command();
	void run_open_dialog(const PendingFileCommand &pf);
	HWND hwnd_ = nullptr;
	uint64_t seq_ = 0;
	bool web_ready_ = false;
	bool shutting_down_ = false;
	int engine_depth_ = 0; // > 0 while an engine command runs (callers from inside it are turned away)
	bool finished_ = false;
	ULONGLONG shutdown_started_ms_ = 0;
	ULONGLONG ready_at_ms_ = 0;
	int exit_code_ = 0;
};
