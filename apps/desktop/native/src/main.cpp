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
#include "product.hpp"
#include "protocol.hpp"
#include "qt_support.hpp"
#include "settings_store.hpp"

#include <windows.h>

#include <objbase.h>
#include <shellapi.h>

#include <filesystem>
#include <string>
#include <vector>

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
	opt.assets_dir = utf8((root / "assets").generic_wstring());
	opt.recordings_dir = utf8((root / "recordings").generic_wstring());
	std::wstring log_path = (root / "logs" / "desktop.log").wstring();
	std::wstring selftest;
	for (size_t i = 1; i < args.size(); ++i) {
		const std::wstring &a = args[i];
		const bool has_value = i + 1 < args.size();
		if (a == L"--ui-dir" && has_value)
			opt.ui_dir = args[++i];
		else if (a == L"--dev-url" && has_value)
			opt.dev_url = args[++i];
		else if (a == L"--webview-data" && has_value)
			opt.webview_data_dir = args[++i];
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
		else if (a == L"--exit-after-ms" && has_value)
			opt.exit_after_ms = _wtoi(args[++i].c_str());
		else if (a == L"--selftest" && has_value)
			selftest = args[++i];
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
		host_log::info("SELFTEST total: %d failure(s)", failures);
		host_log::close_file();
		return failures;
	}

	// One instance at a time (shared test servers, recordings folder, WebView2 profile).
	HANDLE mutex = CreateMutexW(nullptr, TRUE, L"Local\\BroadcastStudioDesktopDev");
	if (GetLastError() == ERROR_ALREADY_EXISTS) {
		host_log::error("another instance is running");
		MessageBoxW(nullptr, L"The program is already running.", product::kNameW, MB_ICONINFORMATION);
		host_log::close_file();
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
