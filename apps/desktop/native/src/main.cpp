// Desktop app entry point (Phase 4 development build).
//
// Folder layout (the launcher does not need to set the working directory):
//   <root>\runtime\bin\64bit\broadcast-studio-desktop.exe   (+ libobs DLLs)
//   <root>\ui\index.html                                    (built React UI)
//   <root>\assets, <root>\recordings, <root>\logs, <root>\webview-data
// libobs resolves ../../data and ../../core relative to the working
// directory, so the process switches to the executable's folder first.

#include "ffmpeg_custom.hpp"
#include "crash_report.hpp"
#include "credential_store.hpp"
#include "desktop_app.hpp"
#include "host_log.hpp"
#include "instances.hpp"
#include "name_migration.hpp"
#include "item_transform.hpp"
#include "obs_import.hpp"
#include "product.hpp"
#include "protocol.hpp"
#include "video_rules.hpp"
#include "qt_support.hpp"
#include "settings_store.hpp"
#include "trusted_keys.hpp"
#include "update_crypto.hpp"
#include "update_verify.hpp"

#include <windows.h>

#include <objbase.h>
#include <shellapi.h>

#include <filesystem>
#include <functional>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include <obs.h>

#include "audio_source.hpp"
#include "hotkeys.hpp"
#include "scene_switcher.hpp"
#include "update_service.hpp"
#include "url_redact.hpp"
#include <util/bmem.h>
#include "source_filters.hpp"

namespace fs = std::filesystem;

namespace {

std::string utf8(const std::wstring &w)
{
	const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n), '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
	return s;
}

} // namespace

namespace {
struct FindCtx {
	std::wstring exe;
	ULONG_PTR key = 0; // instances::window_key of the instance looked for
	HWND found = nullptr;
};
BOOL CALLBACK find_instance(HWND h, LPARAM lp)
{
	auto *c = reinterpret_cast<FindCtx *>(lp);
	wchar_t cls[64] = {};
	GetClassNameW(h, cls, 64);
	if (wcscmp(cls, L"BroadcastStudioMainWindow") != 0 ||
	    reinterpret_cast<ULONG_PTR>(GetPropW(h, L"BsInstance")) != c->key)
		return TRUE;
	DWORD pid = 0;
	GetWindowThreadProcessId(h, &pid);
	HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
	if (!proc)
		return TRUE;
	wchar_t path[MAX_PATH] = {};
	DWORD n = MAX_PATH;
	const bool same = QueryFullProcessImageNameW(proc, 0, path, &n) && _wcsicmp(path, c->exe.c_str()) == 0;
	CloseHandle(proc);
	if (same)
		c->found = h;
	return same ? FALSE : TRUE;
}
bool focus_running_instance(const wchar_t *exe, ULONG_PTR key)
{
	FindCtx c{exe, key};
	EnumWindows(find_instance, reinterpret_cast<LPARAM>(&c));
	if (!c.found)
		return false;
	if (IsIconic(c.found))
		ShowWindow(c.found, SW_RESTORE);
	else if (!IsWindowVisible(c.found)) // in the tray
		ShowWindow(c.found, SW_SHOW);
	SetForegroundWindow(c.found);
	return true;
}
} // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int)
{
	int argc = 0;
	LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
	std::vector<std::wstring> args(argv, argv + argc);
	LocalFree(argv);

	wchar_t exe_path[MAX_PATH];
	GetModuleFileNameW(nullptr, exe_path, MAX_PATH);
	const fs::path exe_dir = fs::path(exe_path).parent_path();
	const fs::path root = exe_dir.parent_path().parent_path().parent_path();
	SetCurrentDirectoryW(exe_dir.c_str());

	AppOptions opt;
	opt.ui_dir = (root / "ui").wstring();
	opt.webview_data_dir = (root / "webview-data").wstring();
	opt.dock_data_dir = (root / "browser-docks").wstring(); // never the UI's folder (Phase 5.5)
	opt.assets_dir = utf8((root / "assets").generic_wstring());
	opt.recordings_dir = utf8((root / "recordings").generic_wstring());
	std::wstring log_path = (root / "logs" / "desktop.log").wstring();

	// Phase 7 (D-80): an installed copy keeps the program folder read-only for the user data. Marker = the installer's
	// file list. Installed: logs/web data/docks/crash dumps/updates in %LOCALAPPDATA%\<product>, recordings in Videos.
	// --data-dir <folder> moves all of it (and the settings) under <folder> (test automation, never the real data).
	const bool installed = fs::exists(root / "install-manifest.txt");
	const bool dev_build_product = std::wstring(product::kVersionW).find(L"-dev") != std::wstring::npos;
	fs::path data_root = root; // development folder: everything next to the program, as before Phase 7
	if (installed) {
		wchar_t la[MAX_PATH] = L".";
		if (!GetEnvironmentVariableW(L"LOCALAPPDATA", la, MAX_PATH))
			wcscpy_s(la, L".");
		data_root = fs::path(la) / (std::wstring(product::kNameW) + (dev_build_product ? L" (dev)" : L""));
		wchar_t prof[MAX_PATH] = L"";
		if (GetEnvironmentVariableW(L"USERPROFILE", prof, MAX_PATH) && prof[0])
			opt.recordings_dir = utf8((fs::path(prof) / L"Videos" / product::kNameW).generic_wstring());
		opt.install_dir = root.wstring();
	}
	auto apply_data_root = [&](const fs::path &r) {
		opt.webview_data_dir = (r / "webview-data").wstring();
		opt.dock_data_dir = (r / "browser-docks").wstring();
		log_path = (r / "logs" / "desktop.log").wstring();
		opt.crash_dir = (r / "crashdumps").wstring();
		opt.updates_dir = (r / "updates").wstring();
		if (installed || r != root)
			opt.module_config_dir = utf8((r / "module-config").generic_wstring());
	};
	apply_data_root(data_root);
	opt.update_url.clear();
	std::wstring selftest;
	fs::path separate_data; // --data-dir
	std::wstring instance;  // --instance <name> (empty = the default instance)
	std::vector<std::wstring> forward_args;
	bool simulate_crash = false, diag_report = false;
	std::wstring credentials; // Phase 5.4: "list" | "purge" (test clean-up), no window
	std::string purge_scope;  // --scope: instead of reading --settings-dir/app.json
	for (size_t i = 1; i < args.size(); ++i) {
		const std::wstring &a = args[i];
		const bool has_value = i + 1 < args.size();
		if ((a == L"--ui-dir" || a == L"--assets" || a == L"--data-dir" || a == L"--settings-dir" || a == L"--recordings") && has_value)
			forward_args.insert(forward_args.end(), {a, args[i + 1]});
		else if (a == L"--qt" || a == L"--no-browser" || a == L"--safe-mode" || a == L"--portable")
			forward_args.push_back(a);
		else if (a == L"--obs-config-dir" && has_value)
			forward_args.insert(forward_args.end(), {a, args[i + 1]});
		if (a == L"--instance" && has_value)
			instance = args[++i];
		else if (a == L"--ui-dir" && has_value)
			opt.ui_dir = args[++i];
		else if (a == L"--dev-url" && has_value)
			opt.dev_url = args[++i];
		else if (a == L"--webview-data" && has_value)
			opt.webview_data_dir = args[++i];
		else if (a == L"--dock-data" && has_value)
			opt.dock_data_dir = args[++i];
		else if (a == L"--assets" && has_value)
			opt.assets_dir = utf8(fs::path(args[++i]).generic_wstring());
		else if (a == L"--recordings" && has_value)
			opt.recordings_dir = utf8(fs::path(args[++i]).generic_wstring());
		else if (a == L"--log" && has_value)
			log_path = args[++i];
		else if (a == L"--data-dir" && has_value) {
			data_root = fs::path(args[++i]);
			separate_data = data_root;
			apply_data_root(data_root);
			opt.settings_dir = (data_root / "settings").wstring();
			opt.recordings_dir = utf8((data_root / "recordings").generic_wstring());
		} else if (a == L"--update-url" && has_value)
			opt.update_url = utf8(args[++i]);
		else if (a == L"--update-installer-args" && has_value)
			opt.update_installer_args = args[++i]; // dev builds only (checked where it is used)
		else if (a == L"--update-e2e" && has_value)
			opt.update_e2e = utf8(args[++i]); // dev builds only (checked where it is used)
		else if (a == L"--simulate-crash")
			simulate_crash = true; // dev builds only
		else if (a == L"--diag-report")
			diag_report = true;
		else if (a == L"--settings-dir" && has_value)
			opt.settings_dir = args[++i];
		else if (a == L"--obs-config-dir" && has_value)
			opt.obs_dir = args[++i];
		else if (a == L"--dialog-file" && has_value)
			opt.dialog_file = args[++i];
		else if (a == L"--account-test-base" && has_value)
			opt.account_test_base = utf8(args[++i]);
		else if (a == L"--ingest-test-list" && has_value)
			opt.ingest_test_list = utf8(args[++i]); // dev builds only (checked where it is used)
		else if (a == L"--no-browser")
			opt.browser = false;
		else if (a == L"--qt")
			opt.qt_app = true;
		else if (a == L"--safe-mode")
			opt.safe_mode = true;
		// Start-up requests for shortcuts (OBS names).
		else if (a == L"--startstreaming")
			opt.startup.stream = true;
		else if (a == L"--startrecording")
			opt.startup.record = true;
		else if (a == L"--startreplaybuffer")
			opt.startup.replay = true;
		else if (a == L"--startvirtualcam")
			opt.startup.virtual_camera = true;
		else if (a == L"--studio-mode")
			opt.startup.studio = true;
		else if (a == L"--minimize-to-tray")
			opt.startup.minimize_to_tray = true;
		else if (a == L"--always-on-top")
			opt.startup.always_on_top = true;
		else if (a == L"--scene" && has_value)
			opt.startup.scene = utf8(args[++i]);
		else if (a == L"--profile" && has_value)
			opt.startup.profile = utf8(args[++i]);
		else if (a == L"--portable")
			opt.portable = true;
		else if (a == L"--first-run")
			opt.first_run = true;
		else if (a == L"--dev-template")
			opt.dev_template = true;
		else if (a == L"--simulate-webview-failure" && has_value)
			opt.simulate_webview_failure = _wtoi(args[++i].c_str()); // test only (mock): N>0 = N transient failures, -1 = runtime missing
		else if (a == L"--simulate-ui-crash" && has_value)
			opt.simulate_ui_crash = utf8(args[++i]); // dev builds only (checked below): "render" | "browser"
		else if (a == L"--exit-after-ms" && has_value)
			opt.exit_after_ms = _wtoi(args[++i].c_str());
		else if (a == L"--selftest" && has_value)
			selftest = args[++i];
		else if (a == L"--list-credentials")
			credentials = L"list";
		else if (a == L"--purge-credentials")
			credentials = L"purge";
		else if (a == L"--scope" && has_value)
			purge_scope = utf8(args[++i]); // purge one scope whose settings folder is gone (owner's decision)
	}
	// Portable: everything (settings included) stays beside the program, asked for by --portable or a
	// portable.txt next to it. Stream keys stay in the Windows Credential Manager and do not travel with the folder.
	std::error_code portable_ec;
	if (separate_data.empty() && (opt.portable || fs::exists(root / "portable.txt", portable_ec))) {
		opt.portable = true;
		const fs::path probe = root / L".portable-write-test";
		HANDLE h = CreateFileW(probe.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, nullptr);
		if (h == INVALID_HANDLE_VALUE) {
			MessageBoxW(nullptr, L"Portable mode needs a folder that can be written to. Move the program to such a folder.",
				    product::kDisplayNameW, MB_ICONERROR);
			return 2;
		}
		CloseHandle(h);
		data_root = root;
		apply_data_root(data_root);
		opt.settings_dir = (root / "settings").wstring();
		opt.recordings_dir = utf8((root / "recordings").generic_wstring());
	}
	// --dev-url makes the UI page an arbitrary origin that is trusted by the message bridge, so it is a
	// development-only option: ignored in a release build, and only a loopback address otherwise (Phase 8).
	bool dev_url_rejected = false;
	if (!opt.dev_url.empty()) {
		const bool loopback = opt.dev_url.rfind(L"http://127.0.0.1:", 0) == 0 || opt.dev_url.rfind(L"http://localhost:", 0) == 0;
		if (trusted_keys::kReleaseBuild || !loopback) {
			opt.dev_url.clear();
			dev_url_rejected = true;
		}
	}
	// The default instance's mutex (computed before a named instance moves the folders).
	// One instance at a time per data set; a development build started with --data-dir keeps everything in that
	// folder, so each folder gets its own names. A --settings-dir that points elsewhere breaks that separation.
	std::wstring base_mutex = product::kMutexW;
	if (!separate_data.empty() && opt.settings_dir == (separate_data / "settings").wstring() && dev_build_product &&
	    !trusted_keys::kReleaseBuild) {
		std::error_code path_ec;
		std::wstring key = fs::weakly_canonical(separate_data, path_ec).wstring();
		if (path_ec)
			key = fs::absolute(separate_data).wstring();
		while (!key.empty() && (key.back() == L'\\' || key.back() == L'/'))
			key.pop_back();
		CharLowerBuffW(key.data(), static_cast<DWORD>(key.size())); // Windows paths ignore case
		base_mutex += L"-" + std::to_wstring(std::hash<std::wstring>{}(key));
	}
	const bool default_places = opt.settings_dir.empty() && separate_data.empty() && !opt.portable;
	// The settings folder in use (the same default as DesktopApp) and the folder that holds the named instances.
	fs::path settings_now = opt.settings_dir;
	if (settings_now.empty()) {
		wchar_t appdata[MAX_PATH] = L".";
		if (!GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH))
			wcscpy_s(appdata, L".");
		settings_now = fs::path(appdata) / (std::wstring(product::kNameW) + (dev_build_product ? L" (dev)" : L"")) / L"settings";
	}
	settings_now = settings_now.lexically_normal();
	if (!settings_now.has_filename()) // a trailing separator would make parent_path() the folder itself
		settings_now = settings_now.parent_path();
	const fs::path settings_base = settings_now.parent_path();
	const fs::path recordings_base = fs::path(std::u8string(opt.recordings_dir.begin(), opt.recordings_dir.end()));
	const fs::path data_base = data_root; // before a named instance moves into its own folder
	if (!instance.empty()) {
		if (!instances::valid_name(instance)) {
			MessageBoxW(nullptr, L"The instance name is not valid (letters, digits, space, _ and -; 32 at most).",
				    product::kDisplayNameW, MB_ICONERROR);
			return 2;
		}
		// Instances are made in the program (or by launching one that exists): a shortcut with an old or
		// mistyped name must not quietly start an empty one.
		std::error_code missing_ec;
		if (!fs::is_directory(settings_base / L"instances" / instance, missing_ec)) {
			MessageBoxW(nullptr, L"There is no instance with this name. Create it from the program first.",
				    product::kDisplayNameW, MB_ICONERROR);
			return 2;
		}
		data_root = data_root / L"instances" / instance;
		apply_data_root(data_root);
		settings_now = settings_base / L"instances" / instance / L"settings";
		opt.settings_dir = settings_now.wstring();
		opt.recordings_dir += "/" + utf8(instance);
		opt.instance_name = instance;
	}
	opt.instances.settings_base = settings_base;
	opt.instances.recordings_base = recordings_base;
	opt.instances.data_base = data_base;
	opt.instances.current_settings = settings_now;
	opt.instances.current = instance;
	opt.instances.base_mutex = base_mutex;
	opt.instances.exe = exe_path;
	opt.instances.forward_args = forward_args;

	std::error_code ec;
	fs::create_directories(fs::path(log_path).parent_path(), ec);
	host_log::open_file(utf8(log_path));
	opt.log_path = log_path;
	if (dev_url_rejected)
		host_log::error("--dev-url ignored (only a loopback address in a development build)");
	host_log::info("%s %s starting (exe dir set as working directory)", utf8(product::kNameW).c_str(),
		       utf8(product::kVersionW).c_str());

	crash_report::Config crash_cfg;
	crash_cfg.dump_dir = opt.crash_dir;
	crash_cfg.product = utf8(product::kNameW);
	crash_cfg.version = utf8(product::kVersionW);
	crash_cfg.channel = product::kChannel;
	crash_report::set_config_only(crash_cfg);
	if (diag_report) {
		// Start-up diagnostics without a window: what a support person needs, no personal data.
		printf("%s", crash_report::diagnostic_summary(exe_path, data_root.wstring()).c_str());
		host_log::close_file();
		return 0;
	}

	if (!selftest.empty()) {
		int failures = protocol::self_test(utf8(selftest));
		failures += SettingsStore::self_test(fs::temp_directory_path() / L"bs-settings-selftest");
		failures += video_rules::self_test();
		failures += credential_store::self_test();
		failures += item_transform::self_test(); // editor geometry (Phase 5.3)
		failures += audio_source::self_test();   // advanced audio JSON (Phase 5.4)
		failures += source_filters::self_test(); // filter allow-list (Phase 5.5)
		failures += ffmpeg_custom::self_test();
		failures += hotkeys::self_test();        // shortcut validation (Phase 5.5)
		failures += SceneSwitcher::self_test();  // window title rules (WP2)
		failures += instances::self_test();      // instance names (WP2)
		failures += name_migration::self_test(fs::temp_directory_path() / L"bs-migrate-selftest");
		failures += obs_import::self_test();     // OBS settings conversion (Phase 6.2)
		failures += update_crypto::self_test();  // CNG sign/verify (Phase 7)
		failures += url_redact::self_test();     // widget URL secret masking (Phase 8, O-16)
		failures += update_verify::self_test();  // forged update inputs (Phase 7)
		failures += UpdateService::self_test();
		failures += crash_report::self_test();
		host_log::info("SELFTEST total: %d failure(s)", failures);
		host_log::close_file();
		return failures;
	}

	if (!credentials.empty()) {
		// Credentials of this program only (target "<product> (dev)/..."):
		//  --list-credentials: target names, scopes, comments, write times (never values)
		//  --purge-credentials --settings-dir <folder>: deletes the scope of that
		//    settings folder (its app.json "credentialScope") and nothing else.
		//  --purge-credentials --scope <id>: one scope by id (its folder is gone).
		const bool dev = std::wstring(product::kVersionW).find(L"-dev") != std::wstring::npos;
		credential_store::configure(utf8(product::kNameW) + (dev ? " (dev)" : ""), "");
		int code = 0;
		if (credentials == L"list") {
			const auto all = credential_store::list_mine();
			for (const auto &e : all)
				host_log::info("CREDENTIAL target=%s scope=%s comment=%s written=%s", e.target.c_str(), e.scope.c_str(),
					       e.comment.empty() ? "-" : e.comment.c_str(), e.written.c_str());
			host_log::info("CREDENTIALS listed %zu", all.size());
		} else {
			std::string scope = purge_scope;
			if (scope.empty() && !opt.settings_dir.empty()) {
				std::ifstream in(fs::path(opt.settings_dir) / L"app.json", std::ios::binary);
				std::ostringstream ss;
				ss << in.rdbuf();
				obs_data_t *app = in ? obs_data_create_from_json(ss.str().c_str()) : nullptr;
				if (app) {
					scope = obs_data_get_string(app, "credentialScope");
					obs_data_release(app);
				}
			}
			if (scope.empty()) {
				host_log::error("CREDENTIALS purge: no credentialScope (give --settings-dir of a test run)");
				code = 3;
			} else {
				const int n = credential_store::purge_scope(scope);
				host_log::info("CREDENTIALS purged %d (scope %s)", n, scope.c_str());
			}
		}
		host_log::close_file();
		return code;
	}

	// One process per instance; each instance has its own settings, web data, docks, logs and recordings.
	const std::wstring mutex_name = instances::mutex_name(base_mutex, instance);
	opt.window_key = instances::window_key(mutex_name);
	HANDLE mutex = CreateMutexW(nullptr, TRUE, mutex_name.c_str());
	if (GetLastError() == ERROR_ALREADY_EXISTS) {
		// Second start (double click twice, start right after a close that is still finishing):
		// show the running instance if there is one. Only a window of OUR window class that
		// belongs to a process running THIS exe is touched.
		// Only the window of the same instance is brought forward.
		const bool shown = focus_running_instance(exe_path, opt.window_key);
		host_log::error("another instance is running (%s)", shown ? "its window was brought to the front"
									  : "no window found: it may still be shutting down");
		if (!shown)
			MessageBoxW(nullptr, L"The program is already running or is still closing.\nWait a few seconds and start it again.",
				    product::kDisplayNameW, MB_ICONINFORMATION);
		host_log::close_file();
		CloseHandle(mutex);
		return 2;
	}

	// The first start under the product name brings along what was stored under the development name (D-127).
	// Before the lock below, which creates the settings folder.
	if (default_places) {
		const std::wstring suffix = dev_build_product ? L" (dev)" : L"";
		name_migration::Names names;
		names.new_base = settings_base;
		names.old_base = settings_base.parent_path() / (product::kPreviousNameW + suffix);
		if (installed) {
			names.new_local = data_base;
			names.old_local = data_base.parent_path() / (product::kPreviousNameW + suffix);
		}
		names.old_prefix = utf8(product::kPreviousNameW + suffix);
		names.new_prefix = utf8(product::kNameW + suffix);
		name_migration::run(names);
	}

	// Whatever the mutex names are, two processes never write the same settings folder: a lock file held open.
	fs::create_directories(settings_now, ec);
	HANDLE settings_lock = CreateFileW((settings_now / L".in-use").c_str(), GENERIC_WRITE, 0, nullptr, OPEN_ALWAYS,
					   FILE_ATTRIBUTE_HIDDEN | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
	if (settings_lock == INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION) {
		host_log::error("the settings folder is in use by another process");
		MessageBoxW(nullptr, L"Another running program is using the same settings folder.", product::kDisplayNameW,
			    MB_ICONINFORMATION);
		host_log::close_file();
		ReleaseMutex(mutex);
		CloseHandle(mutex);
		return 2;
	}
	name_migration::backup_on_version_change(settings_now, utf8(product::kVersionW));
	// Lets the installer see that a named instance is running (the default one holds the fixed name).
	HANDLE running_mutex = instance.empty() ? nullptr : CreateMutexW(nullptr, FALSE, instances::kRunningMutex);

	// Crash handler only for the instance that really runs (a second instance must not touch the marks).
	crash_report::install(crash_cfg);
	{
		const auto pr = crash_report::previous_run();
		host_log::info("layout: installed=%d data-root=%s previous-run unclean=%d dumps=%d", installed ? 1 : 0, utf8(data_root.wstring()).c_str(),
			       pr.unclean ? 1 : 0, pr.dumps);
	}
	if (!opt.simulate_ui_crash.empty() && !(dev_build_product && !trusted_keys::kReleaseBuild)) {
		host_log::error("--simulate-ui-crash ignored (development build only)");
		opt.simulate_ui_crash.clear();
	}
	if (simulate_crash && dev_build_product && !trusted_keys::kReleaseBuild) {
		host_log::info("simulating a crash (dev build, test)");
		crash_report::simulate_crash();
	}

	// WebView2 needs a single-threaded apartment on the UI thread (Qt uses the same).
	CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
	if (opt.qt_app)
		opt.qt_app = qt_support::start();

	int code = 1;
	{
		DesktopApp app(opt);
		if (app.create()) {
			MSG msg;
			while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
				TranslateMessage(&msg);
				DispatchMessageW(&msg);
			}
			code = static_cast<int>(msg.wParam);
		} else {
			host_log::error("main window could not be created");
		}
	}
	// After obs_shutdown (CEF/obs-browser unloaded): Qt goes last (docs/18 §6-1).
	qt_support::shutdown();
	CoUninitialize();
	crash_report::clean_exit();
	// Phase 8 diagnostic for the intermittent bnum_allocs=1 (docs/36): the count right after obs_shutdown is also logged
	// here, after Qt/COM are gone. A value that returns to 0 means a late release on another thread, not a leak.
	host_log::info("late bnum_allocs=%ld", bnum_allocs());
	host_log::info("process exit code %d", code);
	host_log::close_file();
	if (running_mutex)
		CloseHandle(running_mutex);
	if (settings_lock != INVALID_HANDLE_VALUE)
		CloseHandle(settings_lock);
	ReleaseMutex(mutex);
	CloseHandle(mutex);
	return code;
}
