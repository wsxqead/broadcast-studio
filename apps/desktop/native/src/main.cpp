// Desktop app entry point (Phase 4 development build).
//
// Folder layout (the launcher does not need to set the working directory):
//   <root>\runtime\bin\64bit\broadcast-studio-desktop.exe   (+ libobs DLLs)
//   <root>\ui\index.html                                    (built React UI)
//   <root>\assets, <root>\recordings, <root>\logs, <root>\webview-data
// libobs resolves ../../data and ../../core relative to the working
// directory, so the process switches to the executable's folder first.

#include "credential_store.hpp"
#include "desktop_app.hpp"
#include "host_log.hpp"
#include "item_transform.hpp"
#include "product.hpp"
#include "protocol.hpp"
#include "qt_support.hpp"
#include "settings_store.hpp"

#include <windows.h>

#include <objbase.h>
#include <shellapi.h>

#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include <obs.h>

#include "audio_source.hpp"
#include "hotkeys.hpp"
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
	HWND found = nullptr;
};
BOOL CALLBACK find_instance(HWND h, LPARAM lp)
{
	auto *c = reinterpret_cast<FindCtx *>(lp);
	wchar_t cls[64] = {};
	GetClassNameW(h, cls, 64);
	if (wcscmp(cls, L"BroadcastStudioMainWindow") != 0)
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
bool focus_running_instance(const wchar_t *exe)
{
	FindCtx c{exe};
	EnumWindows(find_instance, reinterpret_cast<LPARAM>(&c));
	if (!c.found)
		return false;
	if (IsIconic(c.found))
		ShowWindow(c.found, SW_RESTORE);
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
	std::wstring selftest;
	std::wstring credentials; // Phase 5.4: "list" | "purge" (test clean-up), no window
	std::string purge_scope;  // --scope: instead of reading --settings-dir/app.json
	for (size_t i = 1; i < args.size(); ++i) {
		const std::wstring &a = args[i];
		const bool has_value = i + 1 < args.size();
		if (a == L"--ui-dir" && has_value)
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
		else if (a == L"--settings-dir" && has_value)
			opt.settings_dir = args[++i];
		else if (a == L"--dialog-file" && has_value)
			opt.dialog_file = args[++i];
		else if (a == L"--no-browser")
			opt.browser = false;
		else if (a == L"--qt")
			opt.qt_app = true;
		else if (a == L"--simulate-webview-failure" && has_value)
			opt.simulate_webview_failure = _wtoi(args[++i].c_str()); // test only (mock): N>0 = N transient failures, -1 = runtime missing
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
	std::error_code ec;
	fs::create_directories(fs::path(log_path).parent_path(), ec);
	host_log::open_file(utf8(log_path));
	host_log::info("%s %s starting (exe dir set as working directory)", utf8(product::kNameW).c_str(),
		       utf8(product::kVersionW).c_str());

	if (!selftest.empty()) {
		int failures = protocol::self_test(utf8(selftest));
		failures += SettingsStore::self_test(fs::temp_directory_path() / L"bs-settings-selftest");
		failures += credential_store::self_test();
		failures += item_transform::self_test(); // editor geometry (Phase 5.3)
		failures += audio_source::self_test();   // advanced audio JSON (Phase 5.4)
		failures += source_filters::self_test(); // filter allow-list (Phase 5.5)
		failures += hotkeys::self_test();        // shortcut validation (Phase 5.5)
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

	// One instance at a time (shared test servers, recordings folder, WebView2 profile).
	HANDLE mutex = CreateMutexW(nullptr, TRUE, L"Local\\BroadcastStudioDesktopDev");
	if (GetLastError() == ERROR_ALREADY_EXISTS) {
		// Second start (double click twice, start right after a close that is still finishing):
		// show the running instance if there is one. Only a window of OUR window class that
		// belongs to a process running THIS exe is touched.
		const bool shown = focus_running_instance(exe_path);
		host_log::error("another instance is running (%s)", shown ? "its window was brought to the front"
									  : "no window found: it may still be shutting down");
		if (!shown)
			MessageBoxW(nullptr, L"The program is already running or is still closing.\nWait a few seconds and start it again.",
				    product::kNameW, MB_ICONINFORMATION);
		host_log::close_file();
		CloseHandle(mutex);
		return 2;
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
	host_log::info("process exit code %d", code);
	host_log::close_file();
	ReleaseMutex(mutex);
	CloseHandle(mutex);
	return code;
}
