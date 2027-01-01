#include "desktop_app.hpp"
#include "host_text.hpp"

#include "engine_hotkeys.hpp"
#include "diag_export.hpp"
#include "screenshot.hpp"

#include "crash_report.hpp"

#include "host_log.hpp"
#include "product.hpp"
#include "protocol.hpp"
#include "trusted_keys.hpp"

#include <sstream>
#include <obs.h>

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>

#include <commdlg.h>
#include <cstring>
#include <shellapi.h>
#include <shobjidl.h>

namespace {
std::wstring widen(const std::string &s);
} // namespace

namespace {

constexpr wchar_t kClassName[] = L"BroadcastStudioMainWindow";
constexpr UINT kInitEngineMessage = WM_APP + 10;
constexpr UINT kRemoteMessage = WM_APP + 14; // external control -> UI thread
constexpr UINT kFrontendMessage = WM_APP + 15;
constexpr UINT kPreviewMenuMessage = WM_APP + 16;
constexpr UINT kTrayMessage = WM_APP + 17;
constexpr UINT kCollabMessage = WM_APP + 18; // co-broadcast: request finished / next piece of the call feed
constexpr UINT kAccountMessage = WM_APP + 19; // platform account: a request finished
constexpr size_t kLogTail = 200 * 1024;
constexpr UINT kUpdateMessage = WM_APP + 13; // UpdateService worker -> UI thread
constexpr UINT_PTR kTimerTick = 1;   // 100 ms: watchdog, state diff, animation
constexpr UINT_PTR kTimerLevels = 2; // 50 ms: audio levels
constexpr UINT_PTR kTimerStats = 3;  // 1 s: engine/output stats, shutdown progress
constexpr UINT_PTR kTimerPush = 40; // held push-to-talk keys

std::string narrow(const std::wstring &w)
{
	const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n), '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
	return s;
}

} // namespace

DesktopApp::DesktopApp(AppOptions options) : options_(std::move(options)), queue_(GetCurrentThreadId()) {}

DesktopApp::~DesktopApp()
{
	os_cpu_usage_info_destroy(cpu_info_);
}

bool DesktopApp::create()
{
	HINSTANCE inst = GetModuleHandleW(nullptr);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = window_proc;
	wc.hInstance = inst;
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hbrBackground = CreateSolidBrush(RGB(11, 14, 19)); // --color-bg (dark), shown until the UI paints
	wc.lpszClassName = kClassName;
	wc.hIcon = static_cast<HICON>(LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR));
	wc.hIconSm = static_cast<HICON>(LoadImageW(inst, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR));
	if (!wc.hIcon)
		wc.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
	RegisterClassExW(&wc);

	const std::wstring title = std::wstring(product::kDisplayNameW) + L"  v" + product::kVersionW + L"  (development build)" +
				   (options_.instance_name.empty() ? L"" : L"  —  " + options_.instance_name);
	// Initial size in physical pixels for the primary monitor's DPI.
	const UINT dpi = GetDpiForSystem();
	const int w = MulDiv(1440, static_cast<int>(dpi), 96), h = MulDiv(900, static_cast<int>(dpi), 96);
	hwnd_ = CreateWindowExW(0, kClassName, title.c_str(), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, CW_USEDEFAULT,
				CW_USEDEFAULT, w, h, nullptr, nullptr, inst, this);
	if (!hwnd_)
		return false;
	SetPropW(hwnd_, L"BsInstance", reinterpret_cast<HANDLE>(options_.window_key));
	queue_.set_wake_window(hwnd_);

	// Settings (Phase 5.1): read before the engine so the active profile decides its content.
	const std::string product = narrow(product::kNameW);
	const bool dev_build = std::wstring(product::kVersionW).find(L"-dev") != std::wstring::npos;
	ConfigService::Env env;
	if (!options_.settings_dir.empty()) {
		env.root = options_.settings_dir;
	} else {
		wchar_t appdata[MAX_PATH] = L".";
		if (!GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH))
			wcscpy_s(appdata, L".");
		env.root = std::filesystem::path(appdata) /
			   (std::wstring(product::kNameW) + (dev_build ? L" (dev)" : L"")) / L"settings";
	}
	env.assets_dir = options_.assets_dir;
	env.credential_prefix = product + (dev_build ? " (dev)" : "");
	env.obs_dir = options_.obs_dir;
	env.dev_build = dev_build;
	// Phase 14: the development template (Local A/B/C) only for automated/own-folder runs or when asked for.
	// A named instance is a normal user's instance although it has its own settings folder.
	env.dev_template = !options_.first_run && !options_.portable &&
			   ((options_.instance_name.empty() && !options_.settings_dir.empty()) || options_.dev_template);
	// The template shows test files, which an installed copy does not carry.
	std::error_code asset_ec;
	env.dev_template = env.dev_template &&
			   std::filesystem::exists(std::filesystem::path(std::u8string(env.assets_dir.begin(), env.assets_dir.end())) /
							   "test-pattern.png",
						   asset_ec);
	settings_root_ = env.root;
	config_ = std::make_unique<ConfigService>(env, [this](const char *event, obs_data_t *data) { emit(event, data); });
	config_->load();

	{
		UpdateService::Config uc;
		uc.updates_dir = options_.updates_dir;
		uc.current_version = narrow(product::kVersionW);
		uc.product_id = product::kId;
		uc.channel = product::kChannel;
		uc.dev_build = dev_build;
		uc.notify_hwnd = hwnd_;
		uc.notify_msg = kUpdateMessage;
		if (!options_.updates_dir.empty())
			update_.init(uc);
	}

	preview_.set_drop([this](std::vector<std::string> paths) {
		if (!engine_ || !engine_->ready())
			return;
		protocol::Request req;
		req.cmd = "source.addFiles";
		req.params = obs_data_create();
		OBSDataArrayAutoRelease list = obs_data_array_create();
		for (const std::string &path : paths) {
			OBSDataAutoRelease one = obs_data_create();
			obs_data_set_string(one, "path", path.c_str());
			obs_data_array_push_back(list, one);
		}
		obs_data_set_array(req.params, "paths", list);
		OBSDataAutoRelease result;
		protocol::Error err;
		if (!engine_command(req, result, err))
			host_log::info("preview: dropped files not added (%s)", err.message.c_str());
	});
	preview_.create(
		hwnd_, [this](const PreviewHost::Pointer &p) { return on_preview_pointer(p); },
		[this](int vk, bool shift, bool ctrl, bool alt) {
			if (!alt && engine_ && engine_->ready() && !engine_->filter_preview_active() && engine_->editor().key(vk, shift, ctrl))
				return true;
			// Phase 5.5: a key the editor did not use may be a keyboard shortcut.
			// A held key edits again and again (nudging) but runs a shortcut once.
			if (preview_.key_repeat())
				return false;
			if (hotkeys_.on_preview_key(static_cast<UINT>(vk), shift, ctrl, alt))
				return true;
			if (vk != VK_F11 || shift || ctrl || alt)
				return false;
			set_fullscreen(!fullscreen_.active());
			return true;
		});

	// Phase 5.5: keyboard shortcuts (global ones only when the user turned them on).
	hotkeys_.init(hwnd_, [this](const hotkeys::Binding &b, const char *source) {
		if (hotkeys_suppressed()) {
			host_log::info("hotkeys: %s ignored (focus setting)", hotkeys::chord(b).c_str());
			return;
		}
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "action", b.action.c_str());
		obs_data_set_string(d, "arg", b.arg.c_str());
		obs_data_set_string(d, "source", source);
		host_log::info("hotkeys: %s -> %s (%s)", hotkeys::chord(b).c_str(), b.action.c_str(), source);
		emit("hotkey.triggered", d);
	});
	apply_hotkeys();
	// Browser docks: their own WebView2 environment; the definitions are the active workspace's.
	docks_.init(
		hwnd_, options_.dock_data_dir, !options_.dev_url.empty(),
		[this](const char *event, obs_data_t *data) { emit(event, data); },
		[this]() {
			if (config_) {
				OBSDataArrayAutoRelease defs = docks_.save();
				config_->save_workspace_docks(defs);
			}
		});

	WebViewHost::Config cfg;
	cfg.user_data_dir = options_.webview_data_dir;
	cfg.simulate_failure = options_.simulate_webview_failure;
	cfg.simulate_ui_crash = options_.simulate_ui_crash;
	cfg.ui_dir = options_.ui_dir;
	cfg.dev_url = options_.dev_url;
	// Phase 15: detached panel windows use the same UI bundle and user data folder (one origin, shared settings).
	panels_.init(
		hwnd_, cfg, [this](const std::string &panel, const std::string &json) { on_web_message(json, panel); },
		[this](const char *event, obs_data_t *data) { emit(event, data); });
	if (!web_.create(
		    hwnd_, cfg, [this](const std::string &json) { on_web_message(json); },
		    [this](bool ok, HRESULT hr) {
			    web_ready_ = ok;
			    if (!ok) {
				    const auto &f = web_.failure();
				    host_log::error("webview unavailable: stage=%s hr=0x%08lx attempts=%d runtime_missing=%d: the UI cannot be shown",
						    f.stage.c_str(), static_cast<unsigned long>(hr), f.attempts, f.runtime_missing ? 1 : 0);
				    if (!shutting_down_ && !finished_) {
					    wchar_t text[768];
					    if (f.runtime_missing)
						    swprintf_s(text, L"The Microsoft Edge WebView2 Runtime is not installed (0x%08lX).\nInstall the Evergreen runtime, then start the program again.",
							       static_cast<unsigned long>(hr));
					    else
						    swprintf_s(text, L"The WebView2 Runtime is installed but could not be started.\nStage: %S, error 0x%08lX, tries: %d.\nStarting the program again usually helps. Details: logs\\desktop.log (the previous run is kept as desktop.log.prev).",
							       f.stage.c_str(), static_cast<unsigned long>(hr), f.attempts);
					    MessageBoxW(hwnd_, text, product::kDisplayNameW, MB_ICONERROR);
				    }
			    }
			    layout();
			    if (ok && web_.recovering()) {
				    // Phase 9.0: the UI browser was recreated; the docks run in their own browser and were not lost.
				    host_log::info("webview: UI recovered");
			    } else if (ok && config_) {
				    // Docks appear once the UI places them (dock.setBounds).
				    OBSDataArrayAutoRelease defs = config_->workspace_docks();
				    docks_.load(defs);
			    }
		    }))
		return false;

	ShowWindow(hwnd_, restore_window_placement() ? SW_SHOWMAXIMIZED : SW_SHOWDEFAULT);
	UpdateWindow(hwnd_);
	apply_window_options();
	layout();
	SetTimer(hwnd_, kTimerTick, 100, nullptr);
	SetTimer(hwnd_, kTimerLevels, 50, nullptr);
	SetTimer(hwnd_, kTimerStats, 1000, nullptr);
	// Start the engine after the window is on screen (init blocks ~1 s).
	PostMessageW(hwnd_, kInitEngineMessage, 0, 0);
	return true;
}

void DesktopApp::init_engine()
{
	// Evidence for the start-up ordering question (docs/32): is the UI WebView ready yet?
	host_log::info("engine init begins (UI WebView ready: %s)", web_ready_ ? "yes" : "no, still being created");
	engine_ = std::make_unique<EngineController>(queue_, [this](const char *event, obs_data_t *data) {
		emit(event, data);
	});
	EngineConfig cfg;
	cfg.assets_dir = options_.assets_dir;
	cfg.recordings_dir = options_.recordings_dir;
	cfg.instance = narrow(options_.instance_name);
	if (!options_.module_config_dir.empty())
		cfg.module_config_dir = options_.module_config_dir; // installed copy: plugin config/cache outside the program folder
	cfg.browser = options_.browser;
	cfg.qt_app = options_.qt_app;
	cfg.product_name = narrow(product::kDisplayNameW); // user-visible name in the test scene text (Phase 14); identifiers keep kNameW
	cfg.product_version = narrow(product::kVersionW);
	// Plugin texts (property labels, source type names) follow the UI language
	// chosen when the program starts (libobs keeps one locale until shutdown).
	const std::string lang = config_ ? config_->language() : std::string();
	cfg.locale = lang == "en" ? "en-US" : lang == "ja" ? "ja-JP" : lang == "zh-CN" || lang == "zh-TW" ? lang : "ko-KR";
	if (config_)
		config_->startup_audio(cfg);
	const auto t0 = GetTickCount64();
	ContentSpec content;
	std::string spec_error;
	const bool spec_ok = config_->active_spec(content, spec_error);
	if (!spec_ok)
		host_log::error("settings: no usable profile (%s)", spec_error.c_str());
	// The frontend functions exist before any module or script asks for them.
	FrontendApi::Host frontend;
	frontend.call = [this](const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err) {
		return outside_command(cmd, params, result, err);
	};
	frontend.source_ref = [this](const std::string &id) { return engine_ ? engine_->scene_source_ref(id) : nullptr; };
	frontend.transition_ref = [this] { return engine_ ? engine_->transition_ref() : nullptr; };
	frontend.transition_ms = [this] { return engine_ ? engine_->transition_ms() : 0; };
	frontend.wake = [hwnd = hwnd_] { PostMessageW(hwnd, kFrontendMessage, 0, 0); };
	frontend.window = hwnd_;
	frontend_ = std::make_unique<FrontendApi>(std::move(frontend));
	if (config_ && config_->app_flag("safeModeNext")) {
		options_.safe_mode = true; // once
		config_->clear_app_flag("safeModeNext");
	}
	if (options_.safe_mode)
		host_log::info("safe mode: plugins, scripts and the WebSocket server are off for this run");
	plugins_ = std::make_unique<PluginHost>(settings_root_ / L"plugins.json");
	if (!options_.safe_mode)
		engine_->set_module_loader([this] { plugins_->load_all(); });
	const bool ok = spec_ok && engine_->start(cfg, content);
	if (ok)
		vcam_ = std::make_unique<VirtualCamera>(settings_root_ / L"virtualcam.json");
	config_->attach(engine_.get());
	if (ok) {
		// Phase 5.3: finished editor edits are saved like command edits; the
		// editing overlay is drawn in the preview display callback (graphics thread).
		scripts_ = std::make_unique<ScriptHost>(settings_root_ / L"scripts.json");
		if (!options_.safe_mode)
			scripts_->start(); // after the sources exist, so a script finds them
		remote_ = std::make_unique<RemoteControl>(
			settings_root_ / L"websocket.json",
			[this](const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err) {
				return outside_command(cmd, params, result, err);
			},
			[hwnd = hwnd_] { PostMessageW(hwnd, kRemoteMessage, 0, 0); });
		if (!options_.safe_mode)
			remote_->start();
		switcher_ = std::make_unique<SceneSwitcher>(
			settings_root_ / L"scene-switcher.json",
			[this](const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err) {
				return outside_command(cmd, params, result, err);
			});
		frontend_->loaded();
		engine_->editor().set_changed_callback([this]() {
			if (config_)
				config_->content_changed();
		});
		preview_.set_overlay([this](const PreviewHost::OverlayView &ov) {
			// engine_ outlives the display (destroy_display runs before the engine is released).
			SceneEditor::View v;
			v.cx = ov.cx;
			v.cy = ov.cy;
			v.x = ov.x;
			v.y = ov.y;
			v.w = ov.w;
			v.h = ov.h;
			v.scale = ov.scale;
			v.dpi = ov.dpi;
			engine_->editor().draw(v);
		});
		// Studio mode (Phase 6.1): the preview window shows Preview and Program side by side.
		engine_->set_studio_view([this](bool enabled, obs_source_t *scene, bool solo, int inset, bool vertical) {
			preview_.set_studio(enabled, scene, solo, static_cast<int>(inset * web_.rasterization_scale()), vertical);
		});
		preview_.attach_display();
	}
	host_log::info("engine start %s in %llu ms", ok ? "ok" : "FAILED", GetTickCount64() - t0);
	OBSDataAutoRelease d = obs_data_create();
	if (ok) {
		ready_at_ms_ = GetTickCount64();
		emit("engine.ready", d);
	} else {
		obs_data_set_string(d, "message", engine_->start_error().c_str());
		emit("engine.error", d);
	}
}

LPCWSTR DesktopApp::on_preview_pointer(const PreviewHost::Pointer &p)
{
	// Edit mode: the scene editor takes the input (selection, drags). Interaction
	// mode: left button and moves go to the browser source under the pointer.
	LPCWSTR cursor = nullptr;
	bool used = false;
	if (p.program_side && engine_ && engine_->ready()) {
		// Studio mode: the Program half is read only. The editor only loses its hover; nothing is selected or dragged.
		SceneEditor::Input in;
		in.kind = "leave";
		engine_->editor().pointer(in);
	}
	if (!p.program_side && engine_ && engine_->ready() && !engine_->filter_preview_active()) {
		SceneEditor::Input in;
		in.kind = p.kind;
		in.button = p.button;
		in.x = p.fx;
		in.y = p.fy;
		in.canvas_per_px = p.canvas_per_px;
		in.dpi = web_.rasterization_scale();
		in.shift = p.shift;
		in.ctrl = p.ctrl;
		in.alt = p.alt;
		const SceneEditor::Result r = engine_->editor().pointer(in);
		used = r.handled;
		switch (r.cursor) {
		case SceneEditor::Cursor::Move:
			cursor = IDC_SIZEALL;
			break;
		case SceneEditor::Cursor::SizeWE:
			cursor = IDC_SIZEWE;
			break;
		case SceneEditor::Cursor::SizeNS:
			cursor = IDC_SIZENS;
			break;
		case SceneEditor::Cursor::SizeNWSE:
			cursor = IDC_SIZENWSE;
			break;
		case SceneEditor::Cursor::SizeNESW:
			cursor = IDC_SIZENESW;
			break;
		case SceneEditor::Cursor::Rotate:
			cursor = IDC_HAND;
			break;
		case SceneEditor::Cursor::Crop:
			cursor = IDC_CROSS;
			break;
		case SceneEditor::Cursor::Arrow:
			break;
		}
	}
	const bool positioned = std::strcmp(p.kind, "leave") != 0 && std::strcmp(p.kind, "cancel") != 0;
	const bool forwarded = !used && !p.program_side && positioned && engine_ && engine_->ready() && p.in_canvas &&
			       engine_->forward_pointer(p.kind, p.canvas_x, p.canvas_y, p.button);
	if (!positioned || std::strcmp(p.kind, "move") == 0)
		return cursor; // moves are not sent to the UI (volume)
	// preview.pointer: canvas coordinates (scene editing) and the position in
	// the preview area in CSS pixels (e.g. where to open a context menu).
	const double s = web_.rasterization_scale();
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "kind", p.kind);
	obs_data_set_int(d, "button", p.button);
	obs_data_set_bool(d, "inCanvas", p.in_canvas);
	obs_data_set_int(d, "x", p.in_canvas ? p.canvas_x : -1);
	obs_data_set_int(d, "y", p.in_canvas ? p.canvas_y : -1);
	obs_data_set_double(d, "viewX", s > 0 ? p.view_x / s : p.view_x);
	obs_data_set_double(d, "viewY", s > 0 ? p.view_y / s : p.view_y);
	if (forwarded)
		obs_data_set_bool(d, "forwardedToBrowser", true);
	emit("preview.pointer", d);
	return cursor;
}

void DesktopApp::emit(const char *event, obs_data_t *data)
{
	if (remote_)
		remote_->on_app_event(event);
	if (frontend_)
		frontend_->on_app_event(event);
	// The multiview marks Preview and Program: told at once, not at the next tick.
	if (projectors_.count() && engine_ && engine_->ready() && std::strcmp(event, "scene.changed") == 0)
		projectors_.set_state(engine_->projector_state());
	// A window that is not ready asks for engine.getState when its UI loads (initial sync).
	if (!web_ready_ && panels_.count() == 0)
		return;
	const std::string json = protocol::make_event(event, ++seq_, data);
	if (web_ready_)
		web_.post_json(json);
	panels_.broadcast(json);
}

void DesktopApp::send_to(const std::string &panel, const std::string &json)
{
	if (panel.empty())
		web_.post_json(json);
	else
		panels_.post(panel, json); // a closed panel window has nobody to answer
}

void DesktopApp::on_web_message(const std::string &json, const std::string &panel)
{
	protocol::Request req;
	protocol::Error err;
	if (!protocol::parse_request(json.c_str(), req, err)) {
		host_log::error("bridge: rejected message (%s: %s)", err.code.c_str(), err.message.c_str());
		if (req.id >= 0)
			send_to(panel, protocol::make_error(req.id, err));
		return;
	}
	OBSDataAutoRelease result;
	bool ok = false;
	if (req.cmd == "app.getInfo") {
		result = obs_data_create();
		obs_data_set_string(result, "name", narrow(product::kNameW).c_str());
		obs_data_set_string(result, "version", narrow(product::kVersionW).c_str());
		obs_data_set_int(result, "protocol", protocol::kVersion);
		obs_data_set_string(result, "mode", web_.dev_mode() ? "dev" : "static");
		obs_data_set_bool(result, "qtApplication", options_.qt_app);
		obs_data_set_bool(result, "safeMode", options_.safe_mode);
		obs_data_set_bool(result, "installed", !options_.install_dir.empty());
		obs_data_set_string(result, "channel", product::kChannel);
		obs_data_set_string(result, "instance", narrow(options_.instance_name).c_str());
		const auto prev = crash_report::previous_run();
		if (prev.unclean || prev.dumps > 0) {
			OBSDataAutoRelease c = obs_data_create();
			obs_data_set_bool(c, "unclean", prev.unclean);
			obs_data_set_int(c, "dumps", prev.dumps);
			obs_data_set_string(c, "folder", prev.folder.c_str());
			obs_data_set_obj(result, "crash", c);
		}
		ok = true;
	} else if (req.cmd == "instance.list" || req.cmd == "instance.create" || req.cmd == "instance.launch" ||
		   req.cmd == "instance.rename" || req.cmd == "instance.delete") {
		ok = handle_instance_command(req, result, err);
	} else if (req.cmd == "diag.ping") {
		double t = 0;
		if ((ok = protocol::get_number(req.params, "t", t, err))) {
			result = obs_data_create();
			obs_data_set_double(result, "t", t);
		}
	} else if (req.cmd == "preview.setBounds") {
		double x = 0, y = 0, w = 0, h = 0;
		bool visible = true;
		std::vector<protocol::RectF> occlusions;
		if ((ok = protocol::get_number(req.params, "x", x, err) && protocol::get_number(req.params, "y", y, err) &&
			  protocol::get_number(req.params, "width", w, err) &&
			  protocol::get_number(req.params, "height", h, err) &&
			  protocol::get_bool(req.params, "visible", visible, err) &&
			  protocol::get_rects(req.params, "occlusions", occlusions, err))) {
			// CSS pixels -> physical pixels of this window (zoom is disabled).
			if (!preview_.detached())
				preview_.set_dpi(web_.rasterization_scale()); // overlay line and handle sizes
			const double s = web_.rasterization_scale();
			const int px = static_cast<int>(std::lround(x * s)), py = static_cast<int>(std::lround(y * s));
			// Overlay rectangles (CSS, window coordinates) -> holes relative to
			// the preview, rounded outward so no overlay pixel stays covered.
			std::vector<RECT> holes;
			for (const auto &o : occlusions) {
				RECT r{static_cast<LONG>(std::floor(o.x * s)) - px, static_cast<LONG>(std::floor(o.y * s)) - py,
				       static_cast<LONG>(std::ceil((o.x + o.width) * s)) - px,
				       static_cast<LONG>(std::ceil((o.y + o.height) * s)) - py};
				if (r.right > r.left && r.bottom > r.top)
					holes.push_back(r);
			}
			preview_.set_bounds(px, py, static_cast<int>(std::lround(w * s)), static_cast<int>(std::lround(h * s)),
					    visible && w >= 1 && h >= 1, holes);
			const RECT b = preview_.bounds();
			result = obs_data_create();
			obs_data_set_int(result, "x", b.left);
			obs_data_set_int(result, "y", b.top);
			obs_data_set_int(result, "width", b.right - b.left);
			obs_data_set_int(result, "height", b.bottom - b.top);
			obs_data_set_double(result, "scale", s);
			obs_data_set_int(result, "holes", static_cast<long long>(preview_.hole_count()));
			obs_data_set_bool(result, "detached", preview_.detached());
		}
	} else if (req.cmd == "preview.detach") {
		bool detached = true;
		if ((ok = protocol::get_bool(req.params, "detached", detached, err))) {
			const auto report = [this](bool value) {
				OBSDataAutoRelease d = obs_data_create();
				obs_data_set_bool(d, "detached", value);
				emit("preview.detached", d);
			};
			if (detached) {
				const std::wstring title = std::wstring(product::kDisplayNameW) + L" — " + widen(host_text::get(config_ ? config_->language() : "ko", "preview.windowTitle"));
				preview_.on_window_left([this](const RECT &r) {
					if (config_)
						config_->set_preview_window(r);
				});
				RECT saved{};
				const bool has = config_ && config_->preview_window(saved);
				ok = preview_.detach(hwnd_, title.c_str(), [report]() { report(false); }, has ? &saved : nullptr);
				if (!ok)
					err = {"rejected", "the preview window could not be opened"};
			} else {
				preview_.attach();
			}
			if (ok) {
				report(preview_.detached());
				result = obs_data_create();
				obs_data_set_bool(result, "detached", preview_.detached());
				const RECT b = preview_.bounds();
				obs_data_set_int(result, "width", b.right - b.left);
				obs_data_set_int(result, "height", b.bottom - b.top);
			}
		}
	} else if (req.cmd == "preview.zoom") {
		// Reads the zoom, or sets it (zoom 1 = fit). The offset is clamped to the window.
		PreviewHost::Zoom z = preview_.zoom();
		const auto number = [&](const char *key, float &out) {
			if (obs_data_has_user_value(req.params, key))
				out = static_cast<float>(obs_data_get_double(req.params, key));
		};
		number("zoom", z.zoom);
		number("panX", z.x);
		number("panY", z.y);
		const std::string mode = obs_data_get_string(req.params, "mode");
		if (mode == "window" || mode == "canvas" || mode == "output") {
			preview_.set_scale_mode(mode == "canvas" ? 1 : mode == "output" ? 2 : 0);
			const PreviewHost::Zoom now = preview_.zoom();
			z.zoom = now.zoom;
			z.x = now.x;
			z.y = now.y;
		}
		if (!mode.empty() && mode != "window" && mode != "canvas" && mode != "output") {
			err = {"invalid_params", "invalid|mode"};
		} else if (!std::isfinite(z.zoom) || !std::isfinite(z.x) || !std::isfinite(z.y)) {
			err = {"invalid_params", "invalid|zoom"};
		} else {
			preview_.set_zoom(z.zoom, z.x, z.y);
			ok = true;
			z = preview_.zoom();
			result = obs_data_create();
			obs_data_set_double(result, "zoom", z.zoom);
			obs_data_set_double(result, "panX", z.x);
			obs_data_set_double(result, "panY", z.y);
			obs_data_set_string(result, "mode", z.mode == 1 ? "canvas" : z.mode == 2 ? "output" : "window");
		}
	} else if (req.cmd == "preview.showMenu") {
		// The detached window has no page to draw a menu in: the UI describes it, Windows shows it. Shown from
		// a posted message, because a menu runs its own message loop and this is inside a WebView2 event.
		OBSDataArrayAutoRelease items = obs_data_get_array(req.params, "items");
		const size_t count = obs_data_array_count(items);
		if (!(ok = preview_.detached() && count > 0 && count <= 200)) {
			err = {"rejected", "the preview is not in its own window"};
		} else {
			menu_items_ = items.Get();
			PostMessageW(hwnd_, kPreviewMenuMessage, 0, 0);
			result = obs_data_create();
		}
	} else if (req.cmd == "app.quit") {
		bool confirmed = false;
		if ((ok = protocol::get_bool(req.params, "confirmed", confirmed, err))) {
			result = obs_data_create();
			// confirmed=false: same as the window's close button (asks first
			// when something is on air); confirmed=true: the user already agreed.
			PostMessageW(hwnd_, WM_CLOSE, confirmed ? 1 : 0, 0);
		}
	} else if (shutting_down_) {
		err = {"rejected", "the application is shutting down"};
	} else if (req.cmd == "diag.log") {
		// Test scenarios (dev server only) write their results into the host log.
		std::string text;
		if (!web_.dev_mode()) {
			err = {"rejected", "diag.log is only available in development mode"};
		} else if ((ok = protocol::get_string(req.params, "text", text, err, 2000))) {
			host_log::info("UI: %s", text.c_str());
			result = obs_data_create();
		}
	} else if (req.cmd == "diag.previewInput" || req.cmd == "diag.resizeWindow" || req.cmd == "diag.checkBoxes") {
		// Phase 5.3 editor scenarios (dev server only). previewInput sends the
		// same window messages a mouse/keyboard would to our own preview window;
		// resizeWindow resizes our own main window (never another program's).
		if (!web_.dev_mode()) {
			err = {"rejected", req.cmd + " is only available in development mode"};
		} else if (!engine_ || !engine_->ready()) {
			err = {"not_ready", "engine is starting"};
		} else if (req.cmd == "diag.checkBoxes") {
			result = obs_data_create();
			obs_data_set_double(result, "maxError", engine_->editor().box_error());
			obs_data_set_int(result, "overlayDraws", static_cast<long long>(engine_->editor().overlay_draws()));
			obs_data_set_int(result, "framesDrawn", static_cast<long long>(preview_.frames_drawn()));
			const RECT b = preview_.bounds();
			obs_data_set_int(result, "previewWidth", b.right - b.left);
			obs_data_set_int(result, "previewHeight", b.bottom - b.top);
			obs_data_set_double(result, "scale", web_.rasterization_scale());
			ok = true;
		} else if (req.cmd == "diag.resizeWindow") {
			int64_t w = 0, h = 0;
			if ((ok = protocol::get_int(req.params, "width", w, err) && protocol::get_int(req.params, "height", h, err))) {
				ShowWindow(hwnd_, SW_RESTORE);
				SetWindowPos(hwnd_, nullptr, 0, 0, static_cast<int>(std::clamp<int64_t>(w, 640, 4000)),
					     static_cast<int>(std::clamp<int64_t>(h, 480, 3000)), SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
				result = obs_data_create();
			}
		} else {
			bool shift = false, ctrl = false, alt = false;
			for (const auto &[k, v] : {std::pair<const char *, bool *>{"shift", &shift}, {"ctrl", &ctrl}, {"alt", &alt}})
				if (obs_data_has_user_value(req.params, k))
					*v = obs_data_get_bool(req.params, k);
			if (obs_data_has_user_value(req.params, "key")) {
				int64_t vk = 0;
				ok = protocol::get_int(req.params, "key", vk, err) && preview_.inject_key(static_cast<int>(vk), shift, ctrl);
			} else {
				std::string kind;
				double x = 0, y = 0;
				int64_t button = 0;
				if (obs_data_has_user_value(req.params, "button"))
					button = obs_data_get_int(req.params, "button");
				ok = protocol::get_string(req.params, "kind", kind, err, 8) && protocol::get_number(req.params, "x", x, err) &&
				     protocol::get_number(req.params, "y", y, err) &&
				     preview_.inject_pointer(kind.c_str(), static_cast<int>(button), x, y, shift, ctrl, alt);
			}
			if (ok)
				result = obs_data_create();
			else if (err.code.empty())
				err = {"invalid_params", "kind must be move, down or up"};
		}
	} else if (req.cmd == "dialog.openFile") {
		// Path properties: the file dialog runs a modal loop, not inside this WebView2 callback.
		PendingFileCommand pf{req.id, req.cmd, {}, {}, {}, {}};
		if (!protocol::get_string(req.params, "mode", pf.mode, err, 8) ||
		    (pf.mode != "open" && pf.mode != "save" && pf.mode != "dir")) {
			if (err.code.empty())
				err = {"invalid_params", "mode must be open, save or dir"};
			send_to(panel, protocol::make_error(req.id, err));
			return;
		}
		// Optional strings: missing or empty = not given (a new source has no path yet).
		const auto optional = [&](const char *key) {
			return obs_data_has_user_value(req.params, key) && *obs_data_get_string(req.params, key) != '\0';
		};
		if ((optional("filter") && !protocol::get_string(req.params, "filter", pf.filter, err, 1024)) ||
		    (optional("defaultPath") && !protocol::get_string(req.params, "defaultPath", pf.default_path, err, 4096))) {
			send_to(panel, protocol::make_error(req.id, err));
			return;
		}
		pf.panel = panel;
		pending_files_.push_back(pf);
		PostMessageW(hwnd_, WM_APP + 12, 0, 0);
		return; // answered by run_file_command()
	} else if (req.cmd == "recording.remuxPick") {
		// Any finished recording: the path comes from a Windows dialog, never from the page.
		PendingFileCommand pf{req.id, req.cmd, {}, {}, {}, {}};
		pf.panel = panel;
		pending_files_.push_back(pf);
		PostMessageW(hwnd_, WM_APP + 12, 0, 0);
		return; // answered by run_file_command()
	} else if (req.cmd.rfind("projector.", 0) == 0) {
		ok = projector_command(req, result, err);
	} else if (req.cmd == "screenshot.take") {
		ok = screenshot_command(req, result, err);
	} else if (req.cmd == "config.export" || req.cmd == "config.import" || req.cmd == "diag.export") {
		// A file dialog runs a modal loop: not inside this WebView2 callback.
		if (req.cmd == "diag.export" && !obs_data_get_bool(req.params, "consent")) {
			send_to(panel, protocol::make_error(req.id, {"rejected", "consent_required|"}));
			return;
		}
		PendingFileCommand pf{req.id, req.cmd, {}};
		if (req.cmd == "config.export" && obs_data_has_user_value(req.params, "collectionId"))
			pf.mode = "collection";
		if (req.cmd == "config.export" && !protocol::get_string(req.params, pf.mode == "collection" ? "collectionId" : "profileId", pf.profile_id, err)) {
			send_to(panel, protocol::make_error(req.id, err));
			return;
		}
		pf.panel = panel;
		pending_files_.push_back(pf);
		PostMessageW(hwnd_, WM_APP + 12, 0, 0);
		return; // answered by run_file_command()
	} else if (req.cmd.rfind("collab.", 0) == 0) {
		if (!collab_)
			collab_ = std::make_unique<CollabHost>(hwnd_, kCollabMessage, settings_root_ / L"collab.json", settings_root_ / L"collab-server",
						      std::filesystem::path(options_.ui_dir).parent_path() / L"collab", web_);
		if (!collab_->handle(req, panel, engine_ && engine_->ready() ? engine_.get() : nullptr, result, err))
			return; // answered from kCollabMessage
		ok = err.code.empty();
	} else if (req.cmd.rfind("account.", 0) == 0) {
		if (!account().handle(req, panel, result, err))
			return; // answered from kAccountMessage
		ok = err.code.empty();
	} else if (req.cmd.rfind("update.", 0) == 0) {
		ok = handle_update_command(req, result, err);
	} else if (req.cmd == "diag.crashInfo") {
		result = obs_data_create();
		const auto prev = crash_report::previous_run();
		obs_data_set_bool(result, "unclean", prev.unclean);
		obs_data_set_int(result, "dumps", prev.dumps);
		obs_data_set_string(result, "folder", prev.folder.c_str());
		ok = true;
	} else if (req.cmd == "diag.openCrashFolder") {
		// Fixed folder of this program (no UI-supplied path): the user looks at dumps themselves, nothing is sent.
		std::error_code fec;
		std::filesystem::create_directories(options_.crash_dir, fec);
		ShellExecuteW(hwnd_, L"open", options_.crash_dir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
		result = obs_data_create();
		ok = true;
	} else if (req.cmd == "diag.ackCrash") {
		crash_report::acknowledge();
		result = obs_data_create();
		ok = true;
	} else if (req.cmd.rfind("panel.", 0) == 0) {
		ok = handle_panel_command(req, result, err, panel);
	} else if (req.cmd.rfind("window.", 0) == 0) {
		ok = handle_window_command(req, result, err);
	} else if (req.cmd == "stats.get") {
		result = process_stats();
		ok = true;
	} else if (req.cmd == "encoderTest.start") {
		ok = handle_encoder_test(req, result, err);
	} else if (req.cmd.rfind("bandwidthTest.", 0) == 0) {
		ok = handle_bandwidth_test(req, result, err);
	} else if (DockHost::owns(req.cmd)) {
		ok = docks_.handle(req, result, err, web_.rasterization_scale());
	} else if (req.cmd == "hotkey.engineList") {
		result = obs_data_create();
		OBSDataArrayAutoRelease list = engine_ ? engine_hotkeys::list() : obs_data_array_create();
		obs_data_set_array(result, "hotkeys", list);
		ok = true;
	} else if (req.cmd == "hotkey.engineTrigger") {
		std::string id;
		if (protocol::get_string(req.params, "id", id, err, 384)) {
			ok = engine_ && engine_hotkeys::trigger(id);
			if (ok)
				result = obs_data_create();
			else
				err = {"not_found", "not_found|hotkey"};
		}
	} else if (req.cmd == "hotkey.get" || req.cmd == "hotkey.set") {
		ok = handle_hotkey_command(req, result, err);
	} else if (ConfigService::is_config_command(req.cmd) && config_) {
		ok = config_->handle(req, result, err);
		if (ok && req.cmd == "obs.import")
			apply_imported(req, result);
		if (ok && req.cmd == "settings.set")
			apply_window_options();
		if (ok && req.cmd == "workspace.switch") {
			OBSDataArrayAutoRelease defs = config_->workspace_docks();
			docks_.load(defs); // the other workspace's docks
		}
	} else if (!engine_) {
		err = {"not_ready", "engine is starting"};
	} else if (options_.safe_mode && (ScriptHost::owns(req.cmd) || PluginHost::owns(req.cmd) || RemoteControl::owns(req.cmd))) {
		err = {"rejected", "safe_mode|"};
	} else if (req.cmd == "diag.readLog") {
		std::string which;
		if (protocol::get_string(req.params, "which", which, err, 16)) {
			std::ifstream file(std::filesystem::path(options_.log_path + (which == "previous" ? L".prev" : L"")),
					   std::ios::binary | std::ios::ate);
			std::string text;
			if (file) {
				const auto size = static_cast<size_t>(file.tellg());
				const size_t take = (std::min)(size, kLogTail);
				text.resize(take);
				file.seekg(static_cast<std::streamoff>(size - take));
				file.read(text.data(), static_cast<std::streamsize>(take));
				text.resize(static_cast<size_t>(file.gcount()));
				if (take < size) // a whole first line (and a whole UTF-8 character)
					text.erase(0, text.find('\n') + 1);
			}
			result = obs_data_create();
			obs_data_set_string(result, "text", text.c_str());
			obs_data_set_bool(result, "found", !!file.is_open());
			ok = true;
		}
	} else if (req.cmd == "diag.openLogFolder") {
		ShellExecuteW(hwnd_, L"open", std::filesystem::path(options_.log_path).parent_path().c_str(), nullptr, nullptr,
			      SW_SHOWNORMAL);
		result = obs_data_create();
		ok = true;
	} else if (ScriptHost::owns(req.cmd)) {
		if (!scripts_) {
			err = {"not_ready", "engine is starting"};
		} else {
			ok = scripts_->handle(req, result, err);
		}
	} else if (VirtualCamera::owns(req.cmd)) {
		ok = virtualcam_command(req, result, err);
	} else if (req.cmd == "frontend.tools" || req.cmd == "frontend.runTool") {
		ok = frontend_tool_command(req, result, err);
	} else if (SceneSwitcher::owns(req.cmd)) {
		if (!switcher_)
			err = {"not_ready", "engine is starting"};
		else
			ok = switcher_->handle(req, result, err);
	} else if (PluginHost::owns(req.cmd)) {
		if (!plugins_)
			err = {"not_ready", "engine is starting"};
		else
			ok = plugins_->handle(req, result, err);
	} else if (RemoteControl::owns(req.cmd)) {
		if (!remote_)
			err = {"not_ready", "engine is starting"};
		else
			ok = remote_->handle(req, result, err);
	} else if ((req.cmd == "output.start" || req.cmd == "output.startAll") && account_ &&
		   account_->start_pending(req.cmd, req.cmd == "output.start" ? obs_data_get_string(req.params, "id") : "")) {
		ok = true; // asked twice while the channel is being opened
		result = obs_data_create();
		obs_data_set_obj(result, "requested", OBSDataAutoRelease(obs_data_create()));
	} else if ((req.cmd == "output.start" || req.cmd == "output.startAll") && prepare_flextv(req, panel)) {
		return; // the channel is opened first; answered from kAccountMessage
	} else {
		ok = engine_command(req, result, err);
	}
	if (ok) {
		send_to(panel, protocol::make_response(req.id, result));
	} else {
		if (req.cmd != "engine.getState")
			host_log::info("bridge: %s -> %s (%s)", req.cmd.c_str(), err.code.c_str(), err.message.c_str());
		send_to(panel, protocol::make_error(req.id, err));
	}
}

AccountHost &DesktopApp::account()
{
	if (!account_)
		account_ = std::make_unique<AccountHost>(
			hwnd_, kAccountMessage, options_.account_test_base,
			AccountHost::Flextv{product::kFlextvClientId, product::kFlextvAuthorizeUrl, product::kFlextvApiBase},
			// What the account host runs itself has been prepared already.
			[this](const char *cmd, obs_data_t *params, OBSDataAutoRelease &out, protocol::Error &e) {
				return outside_command(cmd, params, out, e, true);
			});
	return *account_;
}

// Every start that streams to the linked FLEXTV channel opens that channel first (this is the only moment its
// state is changed): the window's buttons, shortcuts and tray (they arrive from the window), and remote
// control, plugins, scripts and --startstreaming (outside_command). The stream starts when the answer is
// there, also when the channel could not be opened; the user is then told.
bool DesktopApp::prepare_flextv(const protocol::Request &req, const std::string &panel)
{
	if (!engine_ || !engine_->ready() || engine_depth_ > 0)
		return false;
	const std::string server = account().flextv_server();
	const std::string id = req.cmd == "output.start" ? obs_data_get_string(req.params, "id") : "";
	if (server.empty() || (req.cmd == "output.start" && id.empty()) || !engine_->starts_server(server, id))
		return false;
	if (account().prepare_then(req, panel))
		return true;
	// The account host is in the middle of something else (a sign-in, say): not delayed, but said.
	warn_flextv_prepare("account_busy|");
	return false;
}

void DesktopApp::warn_flextv_prepare(const std::string &why)
{
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "reason", why.c_str());
	emit("account.flextvPrepareFailed", d);
}

bool DesktopApp::outside_command(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err,
				 bool prepared)
{
	if (shutting_down_ || !engine_ || !engine_->ready()) {
		err = {"not_ready", "the engine is not running"};
		return false;
	}
	if (engine_depth_ > 0) {
		err = {"busy", "an engine command is running"};
		return false;
	}
	protocol::Request req;
	req.id = 0;
	req.cmd = cmd;
	obs_data_addref(params);
	req.params = params;
	// Shortcuts that plugins and scripts registered (remote control: GetHotkeyList / TriggerHotkeyByName).
	if (req.cmd == "hotkey.engineList") {
		result = obs_data_create();
		OBSDataArrayAutoRelease list = engine_hotkeys::list();
		obs_data_set_array(result, "hotkeys", list);
		return true;
	}
	if (req.cmd == "hotkey.engineTrigger") {
		if (!engine_hotkeys::trigger(obs_data_get_string(params, "id"))) {
			err = {"not_found", "not_found|hotkey"};
			return false;
		}
		result = obs_data_create();
		return true;
	}
	if (VirtualCamera::owns(req.cmd))
		return virtualcam_command(req, result, err);
	if (req.cmd.rfind("projector.", 0) == 0)
		return projector_command(req, result, err);
	if (req.cmd == "screenshot.take")
		return screenshot_command(req, result, err);
	// Profiles, collections and stream settings (frontend API, remote control) go to the settings, with its rules.
	if (config_ && ConfigService::is_config_command(req.cmd))
		return config_->handle(req, result, err);
	if (!prepared && (req.cmd == "output.start" || req.cmd == "output.startAll")) {
		const std::string id = req.cmd == "output.start" ? obs_data_get_string(params, "id") : "";
		// Accepted now, started when the channel is open; nobody waits for a reply (id 0).
		if ((account_ && account_->start_pending(req.cmd, id)) || prepare_flextv(req, "")) {
			result = obs_data_create();
			return true;
		}
	}
	return engine_command(req, result, err);
}

// The UI, controllers and scripts use the same path, so the others learn about a start or stop.
bool DesktopApp::virtualcam_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!vcam_) {
		err = {"not_ready", "engine is starting"};
		return false;
	}
	const bool ok = vcam_->handle(req, result, err);
	if (ok && req.cmd != "virtualcam.get") {
		if (remote_)
			remote_->on_app_event("virtualcam.stateChanged");
		if (frontend_)
			frontend_->on_app_event("virtualcam.stateChanged");
	}
	return ok;
}

// The file goes to the recording folder. The reply names it without its folder.
bool DesktopApp::screenshot_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!engine_ || !engine_->ready()) {
		err = {"not_ready", "the engine is not running"};
		return false;
	}
	std::string source, message;
	if (obs_data_has_user_value(req.params, "source") && !protocol::get_string(req.params, "source", source, err, 256))
		return false;
	const std::string folder = engine_->recording_folder();
	std::filesystem::path file;
	if (!screenshot::save(source, std::filesystem::path(std::u8string(folder.begin(), folder.end())), file, message)) {
		err = {"rejected", message};
		return false;
	}
	host_log::info("screenshot saved");
	result = obs_data_create();
	obs_data_set_string(result, "file", narrow(file.filename().wstring()).c_str());
	return true;
}

// Program and system facts that go at the top of a diagnostic report (no names, addresses or keys).
std::string DesktopApp::diagnostic_facts() const
{
	std::string text = narrow(product::kDisplayNameW) + " " + narrow(product::kVersionW) + "\nlibobs " + obs_get_version_string() + "\n";
	OSVERSIONINFOEXW os{sizeof(os)};
	using RtlGetVersionFn = LONG(WINAPI *)(OSVERSIONINFOEXW *);
	if (const auto fn = reinterpret_cast<RtlGetVersionFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion")))
		if (fn(&os) == 0)
			text += "Windows " + std::to_string(os.dwMajorVersion) + "." + std::to_string(os.dwMinorVersion) + "." +
				std::to_string(os.dwBuildNumber) + "\n";
	DISPLAY_DEVICEW device{sizeof(device)};
	for (DWORD i = 0; EnumDisplayDevicesW(nullptr, i, &device, 0); ++i)
		if (device.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE)
			text += "GPU " + narrow(device.DeviceString) + "\n";
	SYSTEM_INFO cpu{};
	GetSystemInfo(&cpu);
	MEMORYSTATUSEX memory{sizeof(memory)};
	GlobalMemoryStatusEx(&memory);
	text += "CPU threads " + std::to_string(cpu.dwNumberOfProcessors) + ", memory " +
		std::to_string(memory.ullTotalPhys >> 30) + " GiB\n";
	obs_video_info info{};
	if (obs_get_video_info(&info))
		text += "video " + std::to_string(info.base_width) + "x" + std::to_string(info.base_height) + " -> " +
			std::to_string(info.output_width) + "x" + std::to_string(info.output_height) + " @ " +
			std::to_string(info.fps_num) + "/" + std::to_string(info.fps_den) + "\n";
	return text;
}

bool DesktopApp::engine_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	// Structural scene edits need a writable scene collection file (selection,
	// visibility and volume keep working; they are just not saved, as before).
	// Placement edits (Phase 5.3 editor) behave like visibility: applied, saved when possible.
	// A stop also withdraws a start that is still waiting for its channel.
	if (account_ && (req.cmd == "output.stop" || req.cmd == "output.stopAll"))
		account_->cancel_pending_start();
	const bool structural = EngineController::mutates_collection(req.cmd) && req.cmd != "scene.select" &&
				req.cmd != "source.setVisible" && req.cmd.rfind("audio.", 0) != 0 && req.cmd.rfind("studio.", 0) != 0 &&
				!SceneEditor::owns(req.cmd);
	if (structural && config_ && !config_->collection_writable(err))
		return false;
	++engine_depth_;
	const bool ok = engine_->handle(req, result, err);
	--engine_depth_;
	if (ok && config_)
		config_->after_engine_command(req.cmd);
	return ok;
}

void DesktopApp::apply_imported(const protocol::Request &req, obs_data_t *result)
{
	if (obs_data_get_int(result, "hotkeysAdded"))
		apply_hotkeys();
	OBSDataArrayAutoRelease docks = obs_data_get_array(result, "docks");
	long long added = 0;
	for (size_t i = 0; docks && i < obs_data_array_count(docks); ++i) {
		OBSDataAutoRelease d = obs_data_array_item(docks, i);
		protocol::Request create;
		create.id = req.id;
		create.cmd = "dock.create";
		create.params = obs_data_create();
		obs_data_set_string(create.params, "name", obs_data_get_string(d, "name"));
		obs_data_set_string(create.params, "url", obs_data_get_string(d, "url"));
		OBSDataAutoRelease out;
		protocol::Error e;
		if (docks_.handle(create, out, e, web_.rasterization_scale()))
			++added;
		else
			host_log::info("obs import: a browser dock was not added (%s)", e.message.c_str());
	}
	obs_data_set_int(result, "docksAdded", added);
}

bool DesktopApp::frontend_tool_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!frontend_) {
		err = {"not_ready", "engine is starting"};
		return false;
	}
	const std::vector<std::string> names = frontend_->tool_names();
	if (req.cmd == "frontend.runTool") {
		int64_t index = -1;
		if (!protocol::get_int(req.params, "index", index, err))
			return false;
		if (index < 0 || !frontend_->run_tool(static_cast<size_t>(index))) {
			err = {"not_found", "not_found|tool"};
			return false;
		}
	}
	result = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &n : names) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "name", n.c_str());
		obs_data_array_push_back(arr, d);
	}
	obs_data_set_array(result, "tools", arr);
	return true;
}

bool DesktopApp::in_focus()
{
	DWORD process = 0;
	GetWindowThreadProcessId(GetForegroundWindow(), &process);
	return process == GetCurrentProcessId();
}

bool DesktopApp::hotkeys_suppressed() const
{
	const std::string mode = config_ ? config_->app_text("hotkeyFocus") : std::string();
	if (mode == "offInFocus")
		return in_focus();
	return mode == "offOutOfFocus" && !in_focus();
}

void DesktopApp::apply_hotkeys()
{
	if (!config_)
		return;
	OBSDataArrayAutoRelease stored = config_->hotkeys();
	std::vector<hotkeys::Binding> list;
	std::string error;
	if (!hotkeys::parse(stored, list, error)) {
		host_log::error("hotkeys: stored list ignored (%s)", error.c_str());
		list.clear();
	}
	hotkeys_.apply(list);
	if (hotkeys_.has_push())
		SetTimer(hwnd_, kTimerPush, 30, nullptr);
	else {
		KillTimer(hwnd_, kTimerPush);
		if (engine_ && engine_->ready())
			engine_->set_push_mutes({});
	}
}

bool DesktopApp::handle_hotkey_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!config_) {
		err = {"not_ready", "settings are not loaded"};
		return false;
	}
	if (req.cmd == "hotkey.set") {
		OBSDataArrayAutoRelease list = obs_data_get_array(req.params, "bindings");
		if (!list) {
			err = {"invalid_params", "invalid|bindings"};
			return false;
		}
		std::vector<hotkeys::Binding> parsed;
		std::string e;
		if (!hotkeys::parse(list, parsed, e)) {
			err = {"invalid_params", e};
			return false;
		}
		OBSDataArrayAutoRelease clean = hotkeys::to_json(parsed);
		if (!config_->set_hotkeys(clean, e)) {
			err = {"internal", "save_failed|" + e};
			return false;
		}
		apply_hotkeys();
	}
	result = obs_data_create();
	OBSDataArrayAutoRelease bindings = hotkeys::to_json(hotkeys_.bindings());
	obs_data_set_array(result, "bindings", bindings);
	OBSDataArrayAutoRelease results = obs_data_array_create();
	for (const auto &r : hotkeys_.results()) {
		OBSDataAutoRelease it = obs_data_create();
		obs_data_set_string(it, "status", r.empty() ? "ok" : r.c_str());
		obs_data_array_push_back(results, it);
	}
	obs_data_set_array(result, "results", results);
	obs_data_set_int(result, "registered", static_cast<long long>(hotkeys_.registered()));
	return true;
}

void DesktopApp::run_file_command()
{
	while (config_ && !pending_files_.empty()) {
		const PendingFileCommand pf = pending_files_.front();
		pending_files_.erase(pending_files_.begin());
		if (pf.cmd == "dialog.openFile") {
			run_open_dialog(pf);
			continue;
		}
		if (pf.cmd == "recording.remuxPick") {
			// One file or many (REC-10); test automation joins them with '|', which no file name has.
			std::vector<std::wstring> picked;
			if (!options_.dialog_file.empty()) {
				std::wstringstream list(options_.dialog_file);
				for (std::wstring one; std::getline(list, one, L'|');)
					picked.push_back(one);
			} else {
				std::vector<wchar_t> buf(64 * 1024, L'\0');
				OPENFILENAMEW ofn = {sizeof(ofn)};
				ofn.hwndOwner = hwnd_;
				ofn.lpstrFilter = L"Video (*.mkv;*.flv;*.ts;*.mov)\0*.mkv;*.flv;*.ts;*.mov\0";
				ofn.lpstrFile = buf.data();
				ofn.nMaxFile = static_cast<DWORD>(buf.size());
				ofn.Flags = OFN_NOCHANGEDIR | OFN_FILEMUSTEXIST | OFN_ALLOWMULTISELECT | OFN_EXPLORER;
				if (!GetOpenFileNameW(&ofn)) {
					send_to(pf.panel, protocol::make_error(pf.id, {"rejected", "cancelled|"}));
					continue;
				}
				// One choice: the full path. Several: the folder, then each name, each ending in NUL.
				const std::wstring first = buf.data();
				for (const wchar_t *n = buf.data() + first.size() + 1; *n; n += wcslen(n) + 1)
					picked.push_back(first + L"\\" + n);
				if (picked.empty())
					picked.push_back(first);
			}
			protocol::Error err;
			long long queued = 0;
			for (const auto &file : picked) {
				protocol::Error one;
				if (engine_ && engine_->remux_file(file, one))
					++queued;
				else
					err = one;
			}
			if (queued == 0) {
				send_to(pf.panel, protocol::make_error(pf.id, err));
				continue;
			}
			OBSDataAutoRelease r = obs_data_create();
			obs_data_set_int(r, "queued", queued);
			obs_data_set_int(r, "refused", static_cast<long long>(picked.size()) - queued);
			send_to(pf.panel, protocol::make_response(pf.id, r.Get()));
			continue;
		}
		const bool is_report = pf.cmd == "diag.export";
		const bool is_export = pf.cmd == "config.export" || is_report;
		std::wstring path = options_.dialog_file;
		if (path.empty()) {
			wchar_t buf[MAX_PATH] = L"";
			if (is_report) {
				wcscpy_s(buf, L"onframe-diagnostics");
			} else if (is_export) {
				const std::string name = pf.mode == "collection" ? config_->collection_name(pf.profile_id) : config_->profile_name(pf.profile_id);
				const int n = MultiByteToWideChar(CP_UTF8, 0, name.c_str(), -1, buf, MAX_PATH - 8);
				if (n <= 0)
					buf[0] = L'\0';
				for (wchar_t *c = buf; *c; ++c) // no path characters in the suggested name
					if (wcschr(L"\\/:*?\"<>|", *c))
						*c = L'_';
			}
			OPENFILENAMEW ofn = {sizeof(ofn)};
			ofn.hwndOwner = hwnd_;
			ofn.lpstrFilter = is_report ? L"Text (*.txt)\0*.txt\0" : L"JSON (*.json)\0*.json\0";
			ofn.lpstrFile = buf;
			ofn.nMaxFile = MAX_PATH;
			ofn.lpstrDefExt = is_report ? L"txt" : L"json";
			ofn.Flags = OFN_NOCHANGEDIR | (is_export ? OFN_OVERWRITEPROMPT : OFN_FILEMUSTEXIST);
			const BOOL chosen = is_export ? GetSaveFileNameW(&ofn) : GetOpenFileNameW(&ofn);
			if (!chosen) {
				send_to(pf.panel, protocol::make_error(pf.id, {"rejected", "cancelled|"}));
				continue;
			}
			path = buf;
		}
		std::string error, new_id;
		bool ok, collection = false;
		if (is_report) {
			ok = diag_export::write(path, options_.log_path, diagnostic_facts());
			if (!ok)
				error = "write_failed|";
		} else {
			ok = !is_export			? config_->import_file(path, new_id, collection, error)
			     : pf.mode == "collection" ? config_->export_collection(pf.profile_id, path, error)
						       : config_->export_profile(pf.profile_id, path, error);
		}
		if (!ok) {
			send_to(pf.panel, protocol::make_error(pf.id, {"rejected", error}));
			continue;
		}
		OBSDataAutoRelease r = obs_data_create();
		obs_data_set_string(r, "file", narrow(std::filesystem::path(path).filename().wstring()).c_str());
		if (!is_export)
			obs_data_set_string(r, collection ? "collectionId" : "profileId", new_id.c_str());
		send_to(pf.panel, protocol::make_response(pf.id, r));
	}
}

namespace {

std::wstring widen(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

// "Images (*.png *.jpg);;All Files (*.*)" (libobs path property filter, Qt style)
// -> {{L"Images (*.png *.jpg)", L"*.png;*.jpg"}, ...}
std::vector<std::pair<std::wstring, std::wstring>> parse_filter(const std::string &filter)
{
	std::vector<std::pair<std::wstring, std::wstring>> out;
	size_t start = 0;
	while (start < filter.size()) {
		size_t end = filter.find(";;", start);
		if (end == std::string::npos)
			end = filter.size();
		const std::string entry = filter.substr(start, end - start);
		const size_t open = entry.rfind('('), close = entry.rfind(')');
		if (open != std::string::npos && close != std::string::npos && close > open + 1) {
			std::string spec = entry.substr(open + 1, close - open - 1);
			std::string joined;
			size_t i = 0;
			while (i < spec.size()) {
				const size_t j = spec.find(' ', i);
				const std::string part = spec.substr(i, j == std::string::npos ? std::string::npos : j - i);
				if (!part.empty())
					joined += (joined.empty() ? "" : ";") + part;
				if (j == std::string::npos)
					break;
				i = j + 1;
			}
			if (!joined.empty())
				out.emplace_back(widen(entry), widen(joined));
		}
		start = end + 2;
	}
	return out;
}

} // namespace

void DesktopApp::run_open_dialog(const PendingFileCommand &pf)
{
	std::wstring chosen = options_.dialog_file; // test automation answers without a dialog
	if (chosen.empty()) {
		const bool save = pf.mode == "save", dir = pf.mode == "dir";
		IFileDialog *dlg = nullptr;
		HRESULT hr = CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
					      save ? IID_IFileSaveDialog : IID_IFileOpenDialog, reinterpret_cast<void **>(&dlg));
		if (FAILED(hr) || !dlg) {
			send_to(pf.panel, protocol::make_error(pf.id, {"internal", "dialog_failed|"}));
			return;
		}
		DWORD opts = 0;
		dlg->GetOptions(&opts);
		opts |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR;
		if (dir)
			opts |= FOS_PICKFOLDERS;
		else if (!save)
			opts |= FOS_FILEMUSTEXIST;
		dlg->SetOptions(opts);
		std::vector<std::pair<std::wstring, std::wstring>> filters;
		if (!dir)
			filters = parse_filter(pf.filter);
		std::vector<COMDLG_FILTERSPEC> specs;
		for (const auto &f : filters)
			specs.push_back({f.first.c_str(), f.second.c_str()});
		if (!specs.empty())
			dlg->SetFileTypes(static_cast<UINT>(specs.size()), specs.data());
		if (!pf.default_path.empty()) {
			// A file path opens its folder (with the name filled in); a folder opens itself.
			std::filesystem::path p(widen(pf.default_path));
			std::error_code ec;
			const bool is_dir = std::filesystem::is_directory(p, ec);
			const std::filesystem::path folder = is_dir ? p : p.parent_path();
			IShellItem *item = nullptr;
			if (!folder.empty() && SUCCEEDED(SHCreateItemFromParsingName(folder.c_str(), nullptr, IID_PPV_ARGS(&item)))) {
				dlg->SetFolder(item);
				item->Release();
			}
			if (!is_dir && !dir && p.has_filename())
				dlg->SetFileName(p.filename().c_str());
		}
		hr = dlg->Show(hwnd_);
		if (SUCCEEDED(hr)) {
			IShellItem *result = nullptr;
			if (SUCCEEDED(dlg->GetResult(&result)) && result) {
				PWSTR path = nullptr;
				if (SUCCEEDED(result->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
					chosen = path;
					CoTaskMemFree(path);
				}
				result->Release();
			}
		}
		dlg->Release();
		if (chosen.empty()) {
			send_to(pf.panel, protocol::make_error(pf.id, {"rejected", "cancelled|"}));
			return;
		}
	}
	std::wstring normalized = chosen;
	for (auto &ch : normalized)
		if (ch == L'\\')
			ch = L'/'; // libobs plugins use forward slashes
	OBSDataAutoRelease r = obs_data_create();
	obs_data_set_string(r, "path", narrow(normalized).c_str());
	send_to(pf.panel, protocol::make_response(pf.id, r));
}

bool DesktopApp::handle_panel_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err, const std::string &from)
{
	(void)from;
	result = obs_data_create();
	if (req.cmd == "panel.list") {
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		for (const auto &[id, hwnd] : panels_.list()) {
			OBSDataAutoRelease it = obs_data_create();
			obs_data_set_string(it, "panel", id.c_str());
			RECT rc{};
			GetWindowRect(hwnd, &rc);
			obs_data_set_int(it, "x", rc.left);
			obs_data_set_int(it, "y", rc.top);
			obs_data_set_int(it, "width", rc.right - rc.left);
			obs_data_set_int(it, "height", rc.bottom - rc.top);
			obs_data_array_push_back(arr, it);
		}
		obs_data_set_array(result, "panels", arr);
		return true;
	}
	std::string id;
	if (!protocol::get_string(req.params, "panel", id, err, 16))
		return false;
	if (!PanelWindows::allowed(id)) {
		err = {"invalid_params", "this panel cannot be shown in its own window"};
		return false;
	}
	if (req.cmd == "panel.close") {
		panels_.close(id); // already closed is fine
		return true;
	}
	if (req.cmd == "panel.dock") {
		// The panel's own window asks to be docked back: same path as its close button.
		if (panels_.is_open(id))
			for (const auto &[pid, hwnd] : panels_.list())
				if (pid == id)
					PostMessageW(hwnd, WM_CLOSE, 0, 0);
		return true;
	}
	// panel.open
	std::string title8;
	if (obs_data_has_user_value(req.params, "title") && !protocol::get_string(req.params, "title", title8, err, 96))
		return false;
	std::wstring title;
	if (!title8.empty()) {
		const int n = MultiByteToWideChar(CP_UTF8, 0, title8.c_str(), -1, nullptr, 0);
		if (n > 1) {
			title.resize(static_cast<size_t>(n - 1));
			MultiByteToWideChar(CP_UTF8, 0, title8.c_str(), -1, title.data(), n);
		}
	}
	PanelWindows::Rect want, actual;
	bool has_rect = false;
	if (obs_data_has_user_value(req.params, "width")) {
		int64_t x = 0, y = 0, w = 0, h = 0;
		if (!protocol::get_int(req.params, "x", x, err) || !protocol::get_int(req.params, "y", y, err) ||
		    !protocol::get_int(req.params, "width", w, err) || !protocol::get_int(req.params, "height", h, err))
			return false;
		want = {static_cast<int>(std::clamp<int64_t>(x, -32000, 32000)), static_cast<int>(std::clamp<int64_t>(y, -32000, 32000)),
			static_cast<int>(std::clamp<int64_t>(w, 1, 8000)), static_cast<int>(std::clamp<int64_t>(h, 1, 8000))};
		has_rect = true;
	}
	std::string error;
	if (!panels_.open(id, title, has_rect ? &want : nullptr, actual, error)) {
		err = {"rejected", error};
		return false;
	}
	obs_data_set_string(result, "panel", id.c_str());
	obs_data_set_int(result, "x", actual.x);
	obs_data_set_int(result, "y", actual.y);
	obs_data_set_int(result, "width", actual.width);
	obs_data_set_int(result, "height", actual.height);
	return true;
}

void DesktopApp::drain_events()
{
	while (auto e = queue_.pop()) {
		if (engine_)
			engine_->on_engine_event(*e);
	}
}

void DesktopApp::layout()
{
	RECT rc;
	GetClientRect(hwnd_, &rc);
	web_.set_bounds(rc);
}

void DesktopApp::request_close(bool forced)
{
	if (shutting_down_) {
		// Closing again while only the MP4 conversion is left: give it up (the recordings stay).
		if (engine_ && engine_->ready() && engine_->everything_settled() && engine_->remuxing()) {
			host_log::info("shutdown: MP4 conversion cancelled by a second close");
			engine_->cancel_remux();
		}
		return;
	}
	if (!forced && engine_ && engine_->ready()) {
		const auto active = engine_->active_outputs();
		const bool rec = engine_->recording_active();
		if ((!active.empty() || rec) && web_ready_) {
			// Ask the user first; the UI answers with app.quit.
			OBSDataAutoRelease d = obs_data_create();
			OBSDataArrayAutoRelease arr = obs_data_array_create();
			for (const auto &id : active) {
				OBSDataAutoRelease it = obs_data_create();
				obs_data_set_string(it, "id", id.c_str());
				obs_data_array_push_back(arr, it);
			}
			obs_data_set_array(d, "outputs", arr);
			obs_data_set_bool(d, "recording", rec);
			show_main_window(true); // the question must be seen (tray)
			emit("app.closeRequested", d);
			host_log::info("close requested while %zu output(s) active, recording=%s: asking the user", active.size(),
				       rec ? "yes" : "no");
			return;
		}
	}
	begin_shutdown();
}

void DesktopApp::update_tray()
{
	const bool wanted = config_ && (config_->app_flag("trayEnabled") || options_.startup.minimize_to_tray) && !shutting_down_;
	if (wanted == tray_.added()) {
		// nothing to change
	} else if (wanted) {
		if (!taskbar_created_)
			taskbar_created_ = RegisterWindowMessageW(L"TaskbarCreated");
		std::wstring tip = product::kNameW;
		if (!options_.instance_name.empty())
			tip += L" \u00B7 " + options_.instance_name;
		if (!tray_.add(hwnd_, kTrayMessage, tip))
			host_log::error("tray: the icon could not be added");
		else
			host_log::info("tray: on");
	} else {
		tray_.remove();
		host_log::info("tray: off");
		if (!IsWindowVisible(hwnd_))
			show_main_window(true); // never leave a window nobody can reach
	}
	if (!tray_start_done_ && web_ready_ && config_) {
		tray_start_done_ = true;
		if (tray_.added() && (config_->app_flag("trayStart") || options_.startup.minimize_to_tray))
			show_main_window(false);
	}
}

void DesktopApp::show_main_window(bool show)
{
	if (!show) {
		ShowWindow(hwnd_, SW_MINIMIZE);
		ShowWindow(hwnd_, SW_HIDE);
		return;
	}
	ShowWindow(hwnd_, IsIconic(hwnd_) ? SW_RESTORE : SW_SHOW);
	SetForegroundWindow(hwnd_);
}

// As a keyboard shortcut does it, so confirmations and the UI state stay the same.
void DesktopApp::tray_action(const char *action)
{
	const bool confirm = config_ && ((std::string(action) == "stream.start" && config_->app_flag("confirmStreamStart")) ||
					 (std::string(action) == "stream.stop" && config_->app_flag("confirmStreamStop")));
	if (confirm)
		show_main_window(true);
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "action", action);
	obs_data_set_string(d, "arg", "");
	obs_data_set_string(d, "source", "tray");
	host_log::info("tray: %s", action);
	emit("hotkey.triggered", d);
}

void DesktopApp::tray_menu()
{
	const bool ko = !config_ || config_->app_text("language") != "en";
	const bool ready = engine_ && engine_->ready();
	const bool streaming = ready && !engine_->active_outputs().empty();
	const bool recording = ready && engine_->recording_only();
	const bool visible = IsWindowVisible(hwnd_) && !IsIconic(hwnd_);
	enum : UINT { kShow = 1, kStream, kRecord, kQuit };
	const UINT picked = tray_.menu({
		{kShow, visible ? (ko ? L"\uCC3D \uC228\uAE30\uAE30" : L"Hide window") : (ko ? L"\uCC3D \uC5F4\uAE30" : L"Show window")},
		{0, L""},
		{kStream,
		 streaming ? (ko ? L"\uC1A1\uCD9C \uC911\uC9C0" : L"Stop streaming") : (ko ? L"\uC1A1\uCD9C \uC2DC\uC791" : L"Start streaming"), ready},
		{kRecord,
		 recording ? (ko ? L"\uB179\uD654 \uC911\uC9C0" : L"Stop recording") : (ko ? L"\uB179\uD654 \uC2DC\uC791" : L"Start recording"), ready},
		{0, L""},
		{kQuit, ko ? L"\uC885\uB8CC" : L"Quit"},
	});
	if (picked == kShow)
		show_main_window(!visible);
	else if (picked == kStream)
		tray_action(streaming ? "stream.stop" : "stream.start");
	else if (picked == kRecord)
		tray_action(recording ? "record.stop" : "record.start");
	else if (picked == kQuit)
		PostMessageW(hwnd_, WM_CLOSE, 0, 0);
}

// Puts the window where it was closed last time. A title bar that no monitor shows any more
// (monitor removed, resolution changed) keeps the default placement. Returns true to maximize.
// Like OBS: while something is being sent or recorded, the PC must not sleep or blank the screen (a per-thread
// request, released when the outputs stop and by Windows when the process ends; no system setting changes).
void DesktopApp::update_sleep_block()
{
	const bool wanted = engine_ && engine_->ready() && !shutting_down_ &&
			    (!engine_->active_outputs().empty() || engine_->recording_active());
	if (wanted == sleep_blocked_)
		return;
	const EXECUTION_STATE flags = wanted ? (ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) : ES_CONTINUOUS;
	if (!SetThreadExecutionState(flags)) {
		host_log::error("sleep block: request failed (%d)", wanted ? 1 : 0);
		return;
	}
	sleep_blocked_ = wanted;
	host_log::info("sleep block: %s", wanted ? "on" : "off");
}

bool DesktopApp::restore_window_placement()
{
	RECT r{};
	bool maximized = false;
	if (!config_ || !config_->window_placement(r, maximized))
		return false;
	const RECT strip{r.left, r.top, r.right, r.top + 40};
	HMONITOR mon = MonitorFromRect(&strip, MONITOR_DEFAULTTONULL);
	MONITORINFO mi = {sizeof(mi)};
	RECT inter{};
	if (!mon || !GetMonitorInfoW(mon, &mi) || !IntersectRect(&inter, &strip, &mi.rcWork) || inter.right - inter.left < 120 ||
	    inter.bottom - inter.top < 20) {
		host_log::info("window: the saved position is on no monitor, using the default");
		return maximized;
	}
	WINDOWPLACEMENT wp = {sizeof(wp)};
	GetWindowPlacement(hwnd_, &wp);
	wp.showCmd = SW_HIDE;
	wp.rcNormalPosition = r;
	// Twice: moving to a monitor with another scale rescales the window (WM_DPICHANGED) the first time.
	SetWindowPlacement(hwnd_, &wp);
	SetWindowPlacement(hwnd_, &wp);
	return maximized;
}

void DesktopApp::show_preview_menu()
{
	const OBSDataArray items = menu_items_;
	menu_items_ = nullptr;
	const HWND owner = preview_.window();
	if (!items || !owner || menu_open_ || shutting_down_)
		return;
	HMENU menu = CreatePopupMenu();
	const size_t count = obs_data_array_count(items);
	for (size_t i = 0; i < count; ++i) {
		OBSDataAutoRelease it = obs_data_array_item(items, i);
		if (obs_data_get_bool(it, "separator"))
			AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
		const char *label = obs_data_get_string(it, "label");
		std::wstring text(MultiByteToWideChar(CP_UTF8, 0, label, -1, nullptr, 0), L'\0');
		MultiByteToWideChar(CP_UTF8, 0, label, -1, text.data(), static_cast<int>(text.size()));
		for (size_t at = 0; (at = text.find(L'&', at)) != std::wstring::npos; at += 2)
			text.insert(at, 1, L'&'); // a name with "&" is not a mnemonic
		AppendMenuW(menu,
			    MF_STRING | (obs_data_get_bool(it, "checked") ? MF_CHECKED : 0) |
				    (obs_data_get_bool(it, "disabled") ? MF_GRAYED : 0),
			    i + 1, text.c_str());
	}
	POINT at{};
	GetCursorPos(&at);
	SetForegroundWindow(owner);
	menu_open_ = true;
	const UINT picked = static_cast<UINT>(TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, at.x, at.y, 0, owner, nullptr));
	menu_open_ = false;
	DestroyMenu(menu);
	if (!picked || picked > count || shutting_down_)
		return;
	OBSDataAutoRelease it = obs_data_array_item(items, picked - 1);
	if (obs_data_get_bool(it, "front"))
		SetForegroundWindow(hwnd_); // it opens a dialog in the main window
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "id", obs_data_get_string(it, "id"));
	emit("preview.menu", d);
}

void DesktopApp::save_window_placement()
{
	WINDOWPLACEMENT wp = {sizeof(wp)};
	if (!config_ || !GetWindowPlacement(hwnd_, &wp))
		return;
	if (fullscreen_.active()) // remember the window, not the covered monitor
		wp = fullscreen_.restore_placement();
	const bool maximized = wp.showCmd == SW_SHOWMAXIMIZED || (wp.showCmd == SW_SHOWMINIMIZED && (wp.flags & WPF_RESTORETOMAXIMIZED));
	config_->set_window_placement(wp.rcNormalPosition, maximized);
}

void DesktopApp::begin_shutdown()
{
	shutting_down_ = true;
	save_window_placement();
	if (RECT r{}; config_ && preview_.window_rect(r))
		config_->set_preview_window(r);
	web_.stop_retries();
	if (remote_)
		remote_->stop(); // no new command from outside while closing
	if (vcam_)
		vcam_->stop();
	panels_.begin_shutdown(); // closing a panel window from here on does not dock its panel back
	shutdown_started_ms_ = GetTickCount64();
	host_log::info("shutdown: stopping every output and the recording");
	if (engine_ && engine_->ready())
		engine_->stop_everything();
	tick_shutdown();
}

void DesktopApp::tick_shutdown()
{
	const bool settled = !engine_ || !engine_->ready() || (engine_->everything_settled() && !engine_->remuxing());
	OBSDataAutoRelease d = engine_ && engine_->ready() ? engine_->shutdown_progress() : obs_data_create();
	obs_data_set_string(d, "phase", settled ? "releasing" : "stopping");
	obs_data_set_double(d, "elapsedS", static_cast<double>(GetTickCount64() - shutdown_started_ms_) / 1000.0);
	emit("app.shutdown", d);
	if (settled)
		PostMessageW(hwnd_, WM_APP + 11, 0, 0); // finish after this message returns
}

void DesktopApp::finish_shutdown()
{
	if (finished_)
		return;
	finished_ = true;
	const auto t0 = GetTickCount64();
	KillTimer(hwnd_, kTimerTick);
	KillTimer(hwnd_, kTimerLevels);
	KillTimer(hwnd_, kTimerStats);
	KillTimer(hwnd_, kTimerPush);
	projectors_.close_all();
	preview_.destroy_display();
	hotkeys_.clear();    // global shortcuts released before the program ends
	docks_.close_all(); // browser docks before the UI WebView and the window
	if (config_) {
		config_->flush(); // scene / volume state of the active scene collection
		config_->attach(nullptr);
		// Its documents are obs_data objects: release them before obs_shutdown
		// (otherwise libobs counts them in bnum_allocs). Commands are refused from here on.
		config_.reset();
	}
	long leaks = 0;
	encoder_test_.abort(); // its encoders must be gone before libobs shuts down
	bandwidth_test_.abort();
	ingest_probe_.abort();
	if (engine_) {
		if (frontend_)
			frontend_->closing();
		remote_.reset();
		switcher_.reset();
		vcam_.reset(); // its output must be gone before libobs shuts down
		scripts_.reset(); // scripts may hold sources: unload them before the content goes
		engine_->release();
		collab_.reset(); // holds sources of the engine
		account_.reset(); // waits for a sign-in that is still open
		leaks = engine_->shutdown_runtime();
		engine_.reset();
		frontend_.reset(); // modules may call it until libobs is shut down
	}
	panels_.close_all(); // panel windows first: they only display, the engine is already released
	web_.close();
	preview_.destroy_window();
	host_log::info("shutdown: done in %llu ms after the close request (release %llu ms)",
		       GetTickCount64() - shutdown_started_ms_, GetTickCount64() - t0);
	host_log::info("RESULT ok app=desktop bnum_allocs=%ld", leaks);
	DestroyWindow(hwnd_);
}

LRESULT CALLBACK DesktopApp::window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
		reinterpret_cast<DesktopApp *>(create->lpCreateParams)->hwnd_ = hwnd;
	}
	auto *self = reinterpret_cast<DesktopApp *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	return self ? self->on_message(msg, wparam, lparam) : DefWindowProcW(hwnd, msg, wparam, lparam);
}

LRESULT DesktopApp::on_message(UINT msg, WPARAM wparam, LPARAM lparam)
{
	switch (msg) {
	case EventQueue::kWakeMessage:
		drain_events();
		return 0;
	case kInitEngineMessage:
		init_engine();
		return 0;
	case WM_APP + 11:
		finish_shutdown();
		return 0;
	case kUpdateMessage: {
		OBSDataAutoRelease st = update_state_data();
		emit("update.state", st);
		return 0;
	}
	case kPreviewMenuMessage:
		show_preview_menu();
		return 0;
	case kFrontendMessage:
		if (frontend_)
			frontend_->process();
		return 0;
	case kRemoteMessage:
		if (remote_)
			remote_->process();
		return 0;
	case kCollabMessage:
		if (collab_)
			for (const auto &reply : collab_->drain())
				send_to(reply.panel, protocol::make_response(reply.id, reply.result));
		return 0;
	case kAccountMessage:
		if (account_) {
			for (const auto &reply : account_->drain())
				if (reply.id != 0)
					send_to(reply.panel, reply.ok ? protocol::make_response(reply.id, reply.result)
								      : protocol::make_error(reply.id, reply.err));
				else if (!reply.ok)
					host_log::info("account: deferred start -> %s", reply.err.message.c_str());
			const std::string why = account_->take_prepare_failure();
			if (!why.empty())
				warn_flextv_prepare(why);
		}
		return 0;
	case WM_APP + 12:
		run_file_command();
		return 0;
	case WM_TIMER:
		if (wparam == kTimerTick && projectors_.count() && engine_ && engine_->ready())
			projectors_.set_state(engine_->projector_state());
		if (wparam == kTimerTick && collab_)
			collab_->tick_1s();
		if (wparam == kTimerTick && switcher_ && engine_ && engine_->ready())
			switcher_->tick();
		if (wparam == kTimerTick && vcam_ && vcam_->following())
			vcam_->tick();
		if (wparam == kTimerPush) {
			if (engine_ && engine_->ready())
				engine_->set_push_mutes(hotkeys_.push_mutes(in_focus(), hotkeys_suppressed()));
			return 0;
		}
		if (wparam == WebViewHost::kRetryTimerId) {
			web_.retry_now(); // bounded retry of a transient WebView2 failure (logged)
			return 0;
		}
		if (wparam == WebViewHost::kRecoverTimerId) {
			web_ready_ = false;
			web_.recover_now(); // Phase 9.0: the UI browser process died; create it again (bounded budget)
			return 0;
		}
		drain_events();
		if (!engine_)
			return 0;
		if (wparam == kTimerTick) {
			engine_->tick_100ms();
			if (bandwidth_test_.active()) {
				if (shutting_down_ || !engine_->active_outputs().empty() || engine_->recording_active()) {
					bandwidth_test_.abort();
					OBSDataAutoRelease d = obs_data_create();
					obs_data_set_string(d, "error", "aborted");
					emit("bandwidthTest.result", d);
				} else {
					bandwidth_test_.tick();
				}
			}
			if (ingest_probe_.active()) {
				if (shutting_down_ || !engine_->active_outputs().empty() || engine_->recording_active()) {
					ingest_probe_.abort();
					OBSDataAutoRelease d = obs_data_create();
					obs_data_set_string(d, "error", "aborted");
					emit("bandwidthTest.result", d);
				} else {
					ingest_probe_.tick();
				}
			}
			if (encoder_test_.active()) {
				// A broadcast or recording that starts meanwhile has priority over the trial.
				if (shutting_down_ || !engine_->active_outputs().empty() || engine_->recording_active()) {
					encoder_test_.abort();
					OBSDataAutoRelease d = obs_data_create();
					obs_data_set_bool(d, "aborted", true);
					emit("encoderTest.result", d);
				} else {
					encoder_test_.tick();
				}
			}
			if (!options_.update_e2e.empty())
				update_e2e_tick();
			if (options_.exit_after_ms > 0 && ready_at_ms_ &&
			    GetTickCount64() - ready_at_ms_ > static_cast<ULONGLONG>(options_.exit_after_ms) && !shutting_down_) {
				host_log::info("exit-after-ms reached: closing (forced)");
				request_close(true);
			}
		} else if (wparam == kTimerLevels) {
			engine_->tick_levels();
		} else if (wparam == kTimerStats) {
			engine_->tick_1s();
			update_sleep_block();
			update_tray();
			run_startup_request();
			if (config_)
				config_->tick_1s();
			if (shutting_down_ && !finished_)
				tick_shutdown();
		}
		return 0;
	case WM_SIZE:
		layout();
		if (wparam == SIZE_MINIMIZED && tray_.added() && config_ &&
		    (config_->app_flag("trayMinimize") || options_.startup.minimize_to_tray))
			ShowWindow(hwnd_, SW_HIDE);
		return 0;
	case kTrayMessage:
		if (LOWORD(lparam) == WM_LBUTTONDBLCLK)
			show_main_window(true);
		else if (LOWORD(lparam) == WM_RBUTTONUP && !shutting_down_)
			tray_menu();
		return 0;
	case WM_GETMINMAXINFO: {
		auto *mmi = reinterpret_cast<MINMAXINFO *>(lparam);
		const UINT dpi = GetDpiForWindow(hwnd_);
		mmi->ptMinTrackSize.x = MulDiv(1024, static_cast<int>(dpi), 96);
		mmi->ptMinTrackSize.y = MulDiv(640, static_cast<int>(dpi), 96);
		return 0;
	}
	case WM_DPICHANGED: {
		// Per-Monitor V2: take the size Windows suggests for the new monitor.
		const RECT *r = reinterpret_cast<RECT *>(lparam);
		SetWindowPos(hwnd_, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top,
			     SWP_NOZORDER | SWP_NOACTIVATE);
		host_log::info("dpi changed to %u", HIWORD(wparam));
		return 0;
	}
	case WM_CLOSE:
		request_close(wparam == 1);
		return 0;
	case WM_HOTKEY:
		if (!shutting_down_)
			hotkeys_.on_hotkey(wparam);
		return 0;
	case WM_DESTROY:
		PostQuitMessage(exit_code_);
		return 0;
	default:
		if (taskbar_created_ && msg == taskbar_created_)
			tray_.restore();
		return DefWindowProcW(hwnd_, msg, wparam, lparam);
	}
}

// ---- Phase 7: updates (docs/35) ----

// WP2: list, create, start, rename and delete named instances. Recordings are never touched.
bool DesktopApp::handle_instance_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd != "instance.list") {
		std::string name, error;
		// An empty name is the default instance: valid to start, not to create.
		const bool is_default = req.cmd == "instance.launch" && obs_data_has_user_value(req.params, "name") &&
					!*obs_data_get_string(req.params, "name");
		if (!is_default && !protocol::get_string(req.params, "name", name, err, 128))
			return false;
		const std::wstring wide = widen(name);
		bool ok = false;
		if (req.cmd == "instance.create") {
			bool copy = false;
			if (!protocol::get_bool(req.params, "copy", copy, err))
				return false;
			ok = instances::create(options_.instances, wide, copy, error);
		} else if (req.cmd == "instance.rename") {
			std::string to;
			if (!protocol::get_string(req.params, "newName", to, err, 128))
				return false;
			ok = instances::rename(options_.instances, wide, widen(to), error);
		} else if (req.cmd == "instance.delete") {
			ok = instances::remove(options_.instances, wide, error);
		} else {
			ok = instances::launch(options_.instances, wide, error);
		}
		if (!ok) {
			err = {"rejected", error};
			return false;
		}
	}
	result = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &i : instances::list(options_.instances)) {
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "name", narrow(i.name).c_str());
		obs_data_set_bool(o, "running", i.running);
		obs_data_set_bool(o, "current", i.current);
		obs_data_array_push_back(arr, o);
	}
	obs_data_set_array(result, "instances", arr);
	return true;
}

std::string DesktopApp::update_gate_reason() const
{
	if (options_.install_dir.empty())
		return "not-installed"; // development folders never self-update
	if (!options_.instance_name.empty())
		return "named-instance"; // the installer starts the default instance again afterwards
	if (engine_ && engine_->ready()) {
		if (!engine_->active_outputs().empty())
			return "busy-streaming";
		if (engine_->recording_active())
			return "busy-recording";
		if (engine_->remuxing())
			return "busy-remux";
	} else if (engine_) {
		return "busy-starting";
	}
	// The installer replaces the program files every instance runs from.
	if (instances::others_running(options_.instances))
		return "busy-instances";
	return "";
}

OBSDataAutoRelease DesktopApp::update_state_data()
{
	const auto s = update_.snapshot();
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "state", UpdateService::state_name(s.state));
	obs_data_set_string(d, "currentVersion", narrow(product::kVersionW).c_str());
	obs_data_set_string(d, "latestVersion", s.latest_version.c_str());
	OBSDataArrayAutoRelease notes = obs_data_array_create();
	for (const auto &n : s.notes) {
		OBSDataAutoRelease it = obs_data_create();
		obs_data_set_string(it, "text", n.c_str());
		obs_data_array_push_back(notes, it);
	}
	obs_data_set_array(d, "notes", notes);
	obs_data_set_int(d, "size", static_cast<long long>(s.size));
	obs_data_set_int(d, "downloaded", static_cast<long long>(s.downloaded));
	obs_data_set_string(d, "errorCode", s.error_code.c_str());
	obs_data_set_string(d, "errorDetail", s.error_detail.c_str());
	obs_data_set_string(d, "blockedReason", update_gate_reason().c_str());
	obs_data_set_bool(d, "serverConfigured", !options_.update_url.empty());
	return d;
}

bool DesktopApp::handle_update_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (options_.updates_dir.empty()) {
		err = {"rejected", "updates are not available in this run"};
		return false;
	}
	std::string code;
	if (req.cmd == "update.getState") {
		// no change
	} else if (req.cmd == "update.check") {
		// The URL comes from the UI (the user typed it) or from the product default. No contact without this click.
		std::string url = options_.update_url;
		protocol::get_string(req.params, "url", url, err, 2048); // optional: keeps the default when absent
		err = {};
		code = update_.check(url);
	} else if (req.cmd == "update.download") {
		code = update_.download();
	} else if (req.cmd == "update.cancel") {
		update_.cancel();
	} else if (req.cmd == "update.apply") {
		const bool dev = std::wstring(product::kVersionW).find(L"-dev") != std::wstring::npos;
		code = update_.apply(update_gate_reason(), options_.install_dir, (dev && !trusted_keys::kReleaseBuild) ? options_.update_installer_args : std::wstring());
		if (code.empty()) {
			host_log::info("update: closing the program so the installer can replace it");
			PostMessageW(hwnd_, WM_CLOSE, 1, 0);
		}
	} else {
		err = {"unknown_command", req.cmd};
		return false;
	}
	if (!code.empty()) {
		err = {"update_" + code, "update request refused: " + code};
		return false;
	}
	result = update_state_data();
	return true;
}

// Test automation only (dev builds, --update-e2e): runs the same code paths a user triggers by clicking, logs every
// step as "UPDATE-E2E ..." for tests/harness/desktop/run-install-test.py. Never active in a release build.
//   check  : check only            apply : check, download, install
//   gate   : like apply, but first records locally and proves that "install" is refused while recording
void DesktopApp::update_e2e_tick()
{
	const bool dev = std::wstring(product::kVersionW).find(L"-dev") != std::wstring::npos;
	if (!dev || trusted_keys::kReleaseBuild || !engine_ || !engine_->ready() || shutting_down_ || options_.updates_dir.empty())
		return;
	if (e2e_wait_until_ && GetTickCount64() < e2e_wait_until_)
		return;
	e2e_wait_until_ = 0;
	const auto s = update_.snapshot();
	auto finish = [&](const char *why) {
		host_log::info("UPDATE-E2E finished: %s", why);
		request_close(true);
		e2e_phase_ = "closing";
	};
	if (e2e_phase_.empty()) {
		e2e_phase_ = "checking";
		const std::string code = update_.check(options_.update_url);
		host_log::info("UPDATE-E2E check started: %s", code.empty() ? "ok" : code.c_str());
		if (!code.empty())
			finish("check refused");
		return;
	}
	if (e2e_phase_ == "checking") {
		if (s.state == UpdateService::State::Error) {
			host_log::info("UPDATE-E2E error code=%s", s.error_code.c_str());
			return finish("error");
		}
		if (s.state == UpdateService::State::UpToDate) {
			host_log::info("UPDATE-E2E up-to-date");
			return finish("up to date");
		}
		if (s.state == UpdateService::State::Available) {
			host_log::info("UPDATE-E2E available version=%s", s.latest_version.c_str());
			if (options_.update_e2e == "check")
				return finish("check done");
			e2e_phase_ = "downloading";
			update_.download();
		}
		return;
	}
	if (e2e_phase_ == "downloading") {
		if (s.state == UpdateService::State::Error) {
			host_log::info("UPDATE-E2E error code=%s", s.error_code.c_str());
			return finish("error");
		}
		if (s.state != UpdateService::State::Ready)
			return;
		host_log::info("UPDATE-E2E ready (downloaded and verified)");
		if (options_.update_e2e == "gate") {
			e2e_phase_ = "recording";
			OBSDataAutoRelease d = obs_data_create();
			on_web_message("{\"v\":1,\"type\":\"req\",\"id\":900001,\"cmd\":\"recording.start\",\"params\":{}}");
			e2e_wait_until_ = GetTickCount64() + 3000;
			return;
		}
		e2e_phase_ = "applying";
	}
	if (e2e_phase_ == "recording") {
		const std::string why = update_gate_reason();
		const std::string code = update_.apply(why, options_.install_dir, options_.update_installer_args);
		host_log::info("UPDATE-E2E apply while recording: %s", code.empty() ? "STARTED (wrong!)" : code.c_str());
		on_web_message("{\"v\":1,\"type\":\"req\",\"id\":900002,\"cmd\":\"recording.stop\",\"params\":{}}");
		e2e_phase_ = "applying";
		e2e_wait_until_ = GetTickCount64() + 3000;
		return;
	}
	if (e2e_phase_ == "applying") {
		const std::string why = update_gate_reason();
		host_log::info("UPDATE-E2E gate before apply: '%s'", why.c_str());
		const std::string code = update_.apply(why, options_.install_dir, options_.update_installer_args);
		host_log::info("UPDATE-E2E apply: %s", code.empty() ? "installer started" : code.c_str());
		e2e_phase_ = "closing";
		if (code.empty())
			request_close(true);
		else
			finish("apply refused");
	}
}

bool DesktopApp::projector_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!engine_ || !engine_->ready()) {
		err = {"not_ready", "the engine is not running"};
		return false;
	}
	if (req.cmd == "projector.open") {
		std::string type, id;
		if (!protocol::get_string(req.params, "type", type, err, 16))
			return false;
		if (obs_data_has_user_value(req.params, "id") && !protocol::get_string(req.params, "id", id, err, 128))
			return false;
		const int monitor = obs_data_has_user_value(req.params, "monitor")
					    ? static_cast<int>(obs_data_get_int(req.params, "monitor"))
					    : -1;
		projector::Type kind;
		if (type == "program")
			kind = projector::Type::Program;
		else if (type == "preview")
			kind = projector::Type::Preview;
		else if (type == "multiview")
			kind = projector::Type::Multiview;
		else if (type == "source")
			kind = projector::Type::Source;
		else if (type == "interact")
			kind = projector::Type::Interact;
		else {
			err = {"invalid_params", "invalid|type"};
			return false;
		}
		const bool wants_source = kind == projector::Type::Source || kind == projector::Type::Interact;
		obs_source_t *source = wants_source ? engine_->projector_source(id) : nullptr;
		if (wants_source && !source) {
			err = {"not_found", "not_found|source"};
			return false;
		}
		if (kind == projector::Type::Interact && !(obs_source_get_output_flags(source) & OBS_SOURCE_INTERACTION)) {
			err = {"rejected", "not_applicable|"};
			return false;
		}
		projector::Layout layout;
		{
			const std::string side = obs_data_get_string(req.params, "layout");
			layout.side = side == "bottom"  ? projector::Layout::Side::Bottom
				      : side == "left"  ? projector::Layout::Side::Left
				      : side == "right" ? projector::Layout::Side::Right
				      : side == "scenesOnly" ? projector::Layout::Side::None
							: projector::Layout::Side::Top;
			const long long cells = obs_data_get_int(req.params, "scenes");
			if (layout.side == projector::Layout::Side::None)
				layout.scenes = cells == 4 || cells == 16 || cells == 25 ? static_cast<int>(cells) : 9;
			else
				layout.scenes = cells == 16 || cells == 18 || cells == 24 ? static_cast<int>(cells) : 8;
			if (obs_data_has_user_value(req.params, "names"))
				layout.names = obs_data_get_bool(req.params, "names");
			layout.safe_areas = obs_data_get_bool(req.params, "safeAreas");
		}
		const std::wstring title = std::wstring(product::kDisplayNameW) + L" — " +
					   (source ? widen(obs_source_get_name(source)) : widen(type.c_str()));
		// A click in the multiview runs as the scene shortcut does (studio mode and all).
		const auto picked = [this](const std::string &scene, bool twice) {
			OBSDataAutoRelease e = obs_data_create();
			// Without studio mode the first click already switched Program.
			if (twice && !engine_->projector_state().studio)
				return;
			obs_data_set_string(e, "action", twice ? "studio.transition" : "scene.select");
			obs_data_set_string(e, "arg", twice ? "" : scene.c_str());
			obs_data_set_string(e, "source", "multiview");
			emit("hotkey.triggered", e);
		};
		if (!projectors_.open(kind, source, title, monitor, picked, layout)) {
			err = {"rejected", "projector_failed"};
			return false;
		}
		projectors_.set_state(engine_->projector_state());
	} else if (req.cmd == "projector.close") {
		projectors_.close_all();
	}
	result = obs_data_create();
	OBSDataArrayAutoRelease list = obs_data_array_create();
	for (const auto &m : projector::monitors()) {
		OBSDataAutoRelease it = obs_data_create();
		obs_data_set_int(it, "width", m.rect.right - m.rect.left);
		obs_data_set_int(it, "height", m.rect.bottom - m.rect.top);
		obs_data_set_bool(it, "primary", m.primary);
		obs_data_array_push_back(list, it);
	}
	obs_data_set_array(result, "monitors", list);
	obs_data_set_int(result, "open", static_cast<long long>(projectors_.count()));
	return true;
}

// ---- WP2 bundle 4: window options, statistics, start-up requests ----

void DesktopApp::apply_window_options()
{
	if (!config_ || !hwnd_)
		return;
	const std::string priority = config_->app_text("processPriority");
	window_options::set_priority(priority.empty() ? "Normal" : priority);
	window_options::set_hidden_from_capture(config_->app_flag("hideFromCapture"));
	const bool topmost = config_->app_flag("alwaysOnTop") || options_.startup.always_on_top;
	if (topmost != topmost_) {
		topmost_ = topmost;
		window_options::set_topmost(hwnd_, topmost);
	}
	if (engine_ && engine_->ready())
		engine_->editor().set_color_assist(config_->app_flag("colorAssist"));
}

OBSDataAutoRelease DesktopApp::window_state()
{
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_bool(d, "fullscreen", fullscreen_.active());
	obs_data_set_bool(d, "alwaysOnTop", topmost_);
	obs_data_set_bool(d, "hideFromCapture", window_options::hidden_from_capture());
	obs_data_set_bool(d, "captureExclusionSupported", window_options::capture_exclusion_supported());
	return d;
}

void DesktopApp::set_fullscreen(bool on)
{
	if (shutting_down_ || on == fullscreen_.active())
		return;
	fullscreen_.set(hwnd_, on);
	host_log::info("fullscreen interface: %s", fullscreen_.active() ? "on" : "off");
	OBSDataAutoRelease d = window_state();
	emit("window.changed", d);
}

bool DesktopApp::handle_window_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "window.fullscreen") {
		bool on = !fullscreen_.active();
		if (obs_data_has_user_value(req.params, "on") && !protocol::get_bool(req.params, "on", on, err))
			return false;
		set_fullscreen(on);
	}
	result = window_state();
	return true;
}

// Only what the event stream does not already carry, and only while somebody asks (the statistics window).
OBSDataAutoRelease DesktopApp::process_stats()
{
	OBSDataAutoRelease d = obs_data_create();
	const bool first = !cpu_info_;
	if (first)
		cpu_info_ = os_cpu_usage_info_start();
	// The first query has no interval behind it: reported as not ready.
	obs_data_set_double(d, "cpuPercent", first ? 0.0 : os_cpu_usage_info_query(cpu_info_));
	obs_data_set_bool(d, "cpuReady", !first);
	obs_data_set_double(d, "memoryMB", static_cast<double>(os_get_proc_resident_size()) / (1024.0 * 1024.0));
	const std::string folder = engine_ && engine_->ready() ? engine_->recording_folder() : options_.recordings_dir;
	const uint64_t free = os_get_free_disk_space(folder.c_str());
	obs_data_set_double(d, "diskFreeMB", static_cast<double>(free) / (1024.0 * 1024.0));
	obs_data_set_string(d, "recordingFolder", folder.c_str());
	video_t *video = engine_ && engine_->ready() ? obs_get_video() : nullptr;
	obs_data_set_int(d, "encodedFrames", video ? video_output_get_total_frames(video) : 0);
	obs_video_info ovi = {};
	obs_data_set_double(d, "targetFps",
			    video && obs_get_video_info(&ovi) && ovi.fps_den ? static_cast<double>(ovi.fps_num) / ovi.fps_den : 0.0);
	return d;
}

// Command-line requests run once, after the engine is ready and the UI had time to load.
void DesktopApp::run_startup_request()
{
	if (startup_done_ || shutting_down_ || !engine_ || !engine_->ready() || !config_ || !ready_at_ms_ ||
	    GetTickCount64() - ready_at_ms_ < 1500)
		return;
	startup_done_ = true;
	engine_->editor().set_color_assist(config_->app_flag("colorAssist"));
	const StartupRequest &s = options_.startup;
	if (!s.any_action())
		return;
	const auto run = [this](const char *cmd, obs_data_t *params, OBSDataAutoRelease &result) {
		protocol::Error err;
		const bool ok = outside_command(cmd, params, result, err);
		host_log::info("startup: %s %s%s%s", cmd, ok ? "ok" : "failed", ok ? "" : ": ", ok ? "" : err.message.c_str());
		return ok;
	};
	const auto act = [&run](const char *cmd) {
		OBSDataAutoRelease params = obs_data_create(), result;
		run(cmd, params, result);
	};
	if (!s.profile.empty()) {
		protocol::Request req;
		req.cmd = "config.list";
		req.params = obs_data_create();
		OBSDataAutoRelease result;
		protocol::Error err;
		std::string id;
		if (config_->handle(req, result, err)) {
			OBSDataAutoRelease items = obs_data_get_obj(result, "items");
			OBSDataArrayAutoRelease profiles = obs_data_get_array(items, "profile");
			for (size_t i = 0; profiles && i < obs_data_array_count(profiles); ++i) {
				OBSDataAutoRelease one = obs_data_array_item(profiles, i);
				if (s.profile == obs_data_get_string(one, "name"))
					id = obs_data_get_string(one, "id");
			}
		}
		if (id.empty()) {
			host_log::error("startup: no profile with the requested name");
		} else {
			protocol::Request apply;
			apply.cmd = "profile.apply";
			apply.params = obs_data_create();
			obs_data_set_string(apply.params, "id", id.c_str());
			OBSDataAutoRelease applied;
			protocol::Error e;
			const bool ok = config_->handle(apply, applied, e);
			host_log::info("startup: profile.apply %s", ok ? "ok" : e.message.c_str());
		}
	}
	if (s.studio) {
		OBSDataAutoRelease params = obs_data_create(), result;
		obs_data_set_bool(params, "enabled", true);
		run("studio.set", params, result);
	}
	if (!s.scene.empty()) {
		OBSDataAutoRelease none = obs_data_create(), state;
		std::string id;
		if (run("engine.getState", none, state)) {
			OBSDataAutoRelease scenes = obs_data_get_obj(state, "scenes");
			OBSDataArrayAutoRelease list = obs_data_get_array(scenes, "scenes");
			for (size_t i = 0; list && i < obs_data_array_count(list); ++i) {
				OBSDataAutoRelease one = obs_data_array_item(list, i);
				if (s.scene == obs_data_get_string(one, "name"))
					id = obs_data_get_string(one, "id");
			}
		}
		if (id.empty()) {
			host_log::error("startup: no scene with the requested name");
		} else {
			OBSDataAutoRelease params = obs_data_create(), result;
			obs_data_set_string(params, "sceneId", id.c_str());
			run("scene.select", params, result);
		}
	}
	// Outputs last, on the chosen profile and scene. Asked for on the command line: no confirmation (as OBS).
	if (s.replay)
		act("replay.start");
	if (s.record)
		act("recording.start");
	if (s.stream)
		act("output.startAll");
	if (s.virtual_camera)
		act("virtualcam.start");
}

bool DesktopApp::handle_bandwidth_test(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "bandwidthTest.cancel") {
		bandwidth_test_.abort();
		ingest_probe_.abort();
		result = obs_data_create();
		return true;
	}
	if (!engine_ || !engine_->ready() || !config_) {
		err = {"not_ready", "engine is starting"};
		return false;
	}
	if (!engine_->active_outputs().empty() || engine_->recording_active() || encoder_test_.active()) {
		err = {"rejected", "on_air|"};
		return false;
	}
	std::string channel;
	if (!protocol::get_string(req.params, "streamPresetId", channel, err))
		return false;
	BandwidthTarget target;
	if (!config_->bandwidth_target(channel, target, err))
		return false;
	// Server choice is offered only where a list and a test mode without going live both exist: Twitch. A channel
	// on RTMPS keeps its hand-picked server, as the list has RTMP addresses only.
	const bool listed = target.twitch && target.server.rfind("rtmp://", 0) == 0;
	if (req.cmd == "bandwidthTest.servers") {
		std::vector<IngestServer> servers = listed ? ingest_servers() : std::vector<IngestServer>();
		if (servers.empty() || bandwidth_test_.active() || ingest_probe_.active()) {
			err = {"rejected", servers.empty() ? "bw_manual|" : "bw_busy|"};
			return false;
		}
		ingest_probe_.start(std::move(servers), [this](const std::vector<IngestServer> &found) {
			OBSDataAutoRelease data = obs_data_create();
			OBSDataArrayAutoRelease list = obs_data_array_create();
			for (const IngestServer &s : found) {
				OBSDataAutoRelease one = obs_data_create();
				obs_data_set_string(one, "name", s.name.c_str());
				obs_data_set_string(one, "url", s.url.c_str());
				obs_data_set_int(one, "ms", s.ms);
				obs_data_array_push_back(list, one);
			}
			obs_data_set_array(data, "servers", list);
			emit("bandwidthTest.servers", data);
		});
		result = obs_data_create();
		return true;
	}
	int64_t bitrate = 0;
	if (!protocol::get_int(req.params, "bitrateKbps", bitrate, err))
		return false;
	if (obs_data_has_user_value(req.params, "server")) {
		// Only an address of the list: the stream key never goes anywhere the page made up.
		const std::string server = obs_data_get_string(req.params, "server");
		bool known = false;
		for (const IngestServer &s : listed ? ingest_servers() : std::vector<IngestServer>())
			known = known || s.url == server;
		if (!known) {
			err = {"rejected", "bw_manual|"};
			return false;
		}
		target.server = server;
	}
	std::string error;
	const auto done = [this](obs_data_t *data) { emit("bandwidthTest.result", data); };
	if (!bandwidth_test_.start(target, static_cast<int>(bitrate), done, error)) {
		err = {"rejected", error};
		return false;
	}
	result = obs_data_create();
	return true;
}

std::vector<IngestServer> DesktopApp::ingest_servers() const
{
	std::vector<IngestServer> out;
	if (!trusted_keys::kReleaseBuild && !options_.ingest_test_list.empty()) {
		const std::string &list = options_.ingest_test_list;
		for (size_t from = 0, to = 0; from < list.size(); from = to + 1) {
			to = std::min(list.find(';', from), list.size());
			const std::string one = list.substr(from, to - from);
			const size_t bar = one.find('|');
			if (bar != std::string::npos && one.compare(bar + 1, 17, "rtmp://127.0.0.1:") == 0)
				out.push_back({one.substr(0, bar), one.substr(bar + 1)});
		}
		return out; // a test never reaches the real servers
	}
	for (auto &[name, url] : config_->twitch_servers())
		out.push_back({std::move(name), std::move(url)});
	return out;
}

bool DesktopApp::handle_encoder_test(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (!engine_ || !engine_->ready()) {
		err = {"not_ready", "engine is starting"};
		return false;
	}
	if (!engine_->active_outputs().empty() || engine_->recording_active()) {
		err = {"rejected", "on_air|"};
		return false;
	}
	int64_t width = 0, height = 0, bitrate = 0;
	if (!protocol::get_int(req.params, "width", width, err) || !protocol::get_int(req.params, "height", height, err) ||
	    !protocol::get_int(req.params, "bitrateKbps", bitrate, err))
		return false;
	OBSDataArrayAutoRelease list = obs_data_get_array(req.params, "encoders");
	std::vector<std::string> ids;
	for (size_t i = 0; list && i < obs_data_array_count(list) && i < 16; ++i) {
		OBSDataAutoRelease one = obs_data_array_item(list, i);
		ids.emplace_back(obs_data_get_string(one, "id"));
	}
	std::string error;
	const auto done = [this](obs_data_t *data) { emit("encoderTest.result", data); };
	if (!encoder_test_.start(ids, static_cast<int>(width), static_cast<int>(height), static_cast<int>(bitrate), done, error)) {
		err = {"rejected", error};
		return false;
	}
	result = obs_data_create();
	return true;
}
