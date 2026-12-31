#include "webview_host.hpp"
#include "webview_options.hpp"

#include "host_log.hpp"

#include <obs.hpp>

#include <algorithm>
#include <filesystem>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;

namespace {

constexpr wchar_t kVirtualHost[] = L"app.desktop.example"; // .example: reserved, never resolves on the internet

std::string utf8(const wchar_t *w)
{
	if (!w)
		return {};
	const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
	if (n > 1)
		WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
	return s;
}

std::wstring wide(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

std::wstring origin_of(const std::wstring &url)
{
	// scheme://host[:port]
	const auto scheme = url.find(L"://");
	if (scheme == std::wstring::npos)
		return url;
	const auto path = url.find(L'/', scheme + 3);
	return path == std::wstring::npos ? url : url.substr(0, path);
}

} // namespace

bool WebViewHost::trusted(const wchar_t *uri) const
{
	if (!uri)
		return false;
	const std::wstring u(uri);
	// Exact origin match followed by '/', '?', '#' or end (not a prefix of another host).
	if (u.compare(0, origin_.size(), origin_) != 0)
		return false;
	return u.size() == origin_.size() || u[origin_.size()] == L'/' || u[origin_.size()] == L'?' ||
	       u[origin_.size()] == L'#';
}

namespace {

// Failures that are known to be temporary (the profile folder is still being released by a
// browser process that is shutting down, a broken pipe to the browser process, ...). Anything
// else is reported at once: a retry must never hide the cause.
bool transient(HRESULT hr)
{
	switch (static_cast<unsigned long>(hr)) {
	case 0x8007139FUL: // ERROR_INVALID_STATE
	case 0x80070020UL: // ERROR_SHARING_VIOLATION
	case 0x80070021UL: // ERROR_LOCK_VIOLATION
	case 0x800700B7UL: // ERROR_ALREADY_EXISTS
	case 0x80010108UL: // RPC_E_DISCONNECTED
	case 0x800706BAUL: // RPC_S_SERVER_UNAVAILABLE
	case 0x800706BEUL: // RPC_S_CALL_FAILED
	case 0x80004004UL: // E_ABORT
		return true;
	}
	return false;
}

std::string hresult_text(HRESULT hr)
{
	wchar_t buf[256] = {};
	FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, static_cast<DWORD>(hr), 0, buf,
		       255, nullptr);
	std::wstring t(buf);
	while (!t.empty() && iswspace(t.back()))
		t.pop_back();
	return t.empty() ? std::string("(no system text)") : utf8(t.c_str()); // the log is UTF-8
}

constexpr int kMaxAttempts = 3; // first try + 2 retries
const UINT kRetryDelaysMs[] = {1000, 2500};

} // namespace

bool WebViewHost::create(HWND parent, const Config &config, MessageFn on_message, ReadyFn on_ready)
{
	parent_ = parent;
	config_ = config;
	on_message_ = std::move(on_message);
	on_ready_ = std::move(on_ready);
	origin_ = dev_mode() ? origin_of(config_.dev_url) : std::wstring(L"https://") + kVirtualHost;
	t_create_ = GetTickCount64();
	attempt_ = 0;
	start_environment();
	return true; // failures are reported through on_ready (after the bounded retries)
}

void WebViewHost::fail(const char *stage, HRESULT hr, bool runtime_missing)
{
	failure_.stage = stage;
	failure_.hr = hr;
	failure_.runtime_missing = runtime_missing;
	failure_.attempts = attempt_;
	(closing_ ? host_log::info : host_log::error)("webview: %s stage=%s hr=0x%08lx (%s) attempt=%d/%d runtime_missing=%d after %llu ms, profile folder %s",
			closing_ ? "start-up aborted because the program is closing (not an error)" : "FAILED", stage, static_cast<unsigned long>(hr), hresult_text(hr).c_str(), attempt_, kMaxAttempts,
			runtime_missing ? 1 : 0, GetTickCount64() - t_create_, utf8(config_.user_data_dir.c_str()).c_str());
	const bool retry = !runtime_missing && !closing_ && attempt_ < kMaxAttempts && transient(hr) && IsWindow(parent_);
	if (retry) {
		const UINT delay = kRetryDelaysMs[attempt_ - 1];
		host_log::info("webview: transient failure, retry %d/%d in %u ms (the failure above is the cause, not hidden)",
			       attempt_ + 1, kMaxAttempts, delay);
		controller_ = nullptr;
		webview_ = nullptr;
		env_ = nullptr;
		SetTimer(parent_, kRetryTimerId, delay, nullptr);
		return;
	}
	if (!closing_)
		on_ready_(false, hr);
}

// At most 3 automatic recoveries in 5 minutes: a UI that keeps dying is reported, not restarted forever.
bool WebViewHost::recovery_allowed()
{
	const ULONGLONG now = GetTickCount64();
	recoveries_.erase(std::remove_if(recoveries_.begin(), recoveries_.end(), [now](ULONGLONG t) { return now - t > 300000; }),
			  recoveries_.end());
	if (recoveries_.size() >= 3)
		return false;
	recoveries_.push_back(now);
	return true;
}

// Phase 9.0: ProcessFailed recovery. Kinds (COREWEBVIEW2_PROCESS_FAILED_KIND): 0 browser, 1 render, 2 render
// unresponsive, 3 frame render, 4 utility, 5 sandbox helper, 6 GPU, 7/8 PPAPI, 9 unknown.
// The engine, the outputs and the native preview live in this process and are not affected; the UI
// rebuilds its state from engine.getState and the events after the page is loaded again.
void WebViewHost::on_process_failed(int kind, int exit_code, const std::string &description)
{
	host_log::error("webview: process failed (kind %d, exit code %d, '%s')%s", kind, exit_code, description.c_str(),
			closing_ ? " while closing" : "");
	if (closing_)
		return;
	switch (kind) {
	case 0: // browser process: this WebView is unusable, a new environment + controller is needed
		if (!recovery_allowed()) {
			host_log::error("webview: browser process failed again and the recovery budget (3 in 5 min) is used up: the UI stays down; outputs and recording keep running");
			return;
		}
		host_log::info("webview: recovering - the UI browser is created again (deferred)");
		SetTimer(parent_, kRecoverTimerId, 200, nullptr);
		return;
	case 1: // render process died
	case 3: // frame render process died (the UI has no frames, so this is the page itself)
		if (!recovery_allowed()) {
			host_log::error("webview: render process failed again and the recovery budget (3 in 5 min) is used up: the UI stays down; outputs and recording keep running");
			return;
		}
		host_log::info("webview: recovering - the UI page is loaded again");
		if (webview_)
			webview_->Reload();
		return;
	case 2:
		// Unresponsive: only reported. The host never terminates WebView2/Edge processes by itself.
		host_log::error("webview: the UI render process is not responding (no automatic action)");
		return;
	default: // GPU/utility/sandbox helpers: WebView2 restarts them by itself
		host_log::info("webview: auxiliary process failed, WebView2 handles it itself");
		return;
	}
}

void WebViewHost::recover_now()
{
	KillTimer(parent_, kRecoverTimerId);
	if (closing_)
		return;
	if (controller_) {
		controller_->Close(); // releases the dead browser's resources; the profile folder is kept
		controller_ = nullptr;
	}
	webview_ = nullptr;
	env_ = nullptr;
	recovering_ = true;
	attempt_ = 0;
	t_create_ = GetTickCount64();
	start_environment();
}

void WebViewHost::retry_now()
{
	KillTimer(parent_, kRetryTimerId);
	if (!closing_)
		start_environment();
}

void WebViewHost::start_environment()
{
	++attempt_;
	const ULONGLONG t0 = GetTickCount64();
	if (config_.simulate_failure != 0) { // mock for the automatic test of logging / retry / messages
		if (config_.simulate_failure < 0) {
			host_log::info("webview: SIMULATED missing runtime (test option)");
			fail("runtime-check", HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND), true);
			return;
		}
		if (attempt_ <= config_.simulate_failure) {
			host_log::info("webview: SIMULATED transient failure %d/%d (test option)", attempt_, config_.simulate_failure);
			fail("environment", static_cast<HRESULT>(0x8007139F), false);
			return;
		}
	}
	// 1) Is a runtime installed at all? (separates "not installed" from "failed to start")
	LPWSTR installed = nullptr;
	const HRESULT vr = GetAvailableCoreWebView2BrowserVersionString(nullptr, &installed);
	if (FAILED(vr) || !installed) {
		fail("runtime-check", FAILED(vr) ? vr : HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND), true);
		return;
	}
	host_log::info("webview: attempt %d/%d, installed runtime %s, profile folder %s", attempt_, kMaxAttempts,
		       utf8(installed).c_str(), utf8(config_.user_data_dir.c_str()).c_str());
	CoTaskMemFree(installed);
	std::error_code ec;
	std::filesystem::create_directories(config_.user_data_dir, ec);
	if (ec)
		host_log::error("webview: profile folder cannot be created: %s", ec.message().c_str());

	// 2) Environment (starts/attaches the browser process for the profile folder), 3) controller.
	const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
		nullptr, config_.user_data_dir.c_str(), webview_environment_options().Get(),
		Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
			[this, t0](HRESULT result, ICoreWebView2Environment *env) -> HRESULT {
				if (FAILED(result) || !env) {
					// 0x80070002 here = the runtime vanished between the check and now (update/uninstall).
					fail("environment", result, result == HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND));
					return S_OK;
				}
				env_ = env;
				LPWSTR version = nullptr;
				if (SUCCEEDED(env_->get_BrowserVersionString(&version)) && version) {
					host_log::info("webview: runtime %s", utf8(version).c_str());
					CoTaskMemFree(version);
				}
				host_log::info("webview: environment ready after %llu ms", GetTickCount64() - t0);
				return env_->CreateCoreWebView2Controller(
					parent_, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
							 [this, t0](HRESULT r, ICoreWebView2Controller *controller) -> HRESULT {
								 if (FAILED(r) || !controller) {
									 fail("controller", r, false);
									 return S_OK;
								 }
								 controller_ = controller;
								 controller_->get_CoreWebView2(&webview_);
								 host_log::info("webview: controller ready after %llu ms (attempt %d)",
										GetTickCount64() - t0, attempt_);
								 configure();
								 on_ready_(true, S_OK);
								 return S_OK;
							 })
							 .Get());
			})
			.Get());
	if (FAILED(hr))
		fail("environment", hr, hr == HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND));
}

void WebViewHost::configure()
{
	ComPtr<ICoreWebView2Settings> settings;
	webview_->get_Settings(&settings);
	settings->put_AreDevToolsEnabled(dev_mode() ? TRUE : FALSE);
	settings->put_AreDefaultContextMenusEnabled(dev_mode() ? TRUE : FALSE);
	settings->put_IsStatusBarEnabled(FALSE);
	settings->put_IsZoomControlEnabled(FALSE);
	settings->put_IsWebMessageEnabled(TRUE);
	// Phase 5.5: F5 / Ctrl+R would reload the control UI (losing its state) and
	// browser shortcuts would compete with the program's keyboard shortcuts.
	ComPtr<ICoreWebView2Settings3> s3;
	if (SUCCEEDED(settings.As(&s3)))
		s3->put_AreBrowserAcceleratorKeysEnabled(dev_mode() ? TRUE : FALSE);
	UINT32 pid = 0;
	webview_->get_BrowserProcessId(&pid);
	host_log::info("webview: control UI browser process %u", pid);

	EventRegistrationToken token;
	// Only our own origin may be shown in this WebView.
	webview_->add_NavigationStarting(
		Callback<ICoreWebView2NavigationStartingEventHandler>(
			[this](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
				LPWSTR uri = nullptr;
				args->get_Uri(&uri);
				if (!trusted(uri)) {
					host_log::error("webview: blocked navigation to %s", host_log::origin_only(utf8(uri).c_str()).c_str());
					args->put_Cancel(TRUE);
				}
				CoTaskMemFree(uri);
				return S_OK;
			})
			.Get(),
		&token);
	webview_->add_NewWindowRequested(
		Callback<ICoreWebView2NewWindowRequestedEventHandler>(
			[](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *args) -> HRESULT {
				args->put_Handled(TRUE); // no popups from the control UI
				return S_OK;
			})
			.Get(),
		&token);
	webview_->add_WebMessageReceived(
		Callback<ICoreWebView2WebMessageReceivedEventHandler>(
			[this](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT {
				LPWSTR source = nullptr;
				args->get_Source(&source);
				const bool ok = trusted(source);
				if (!ok)
					host_log::error("webview: message from untrusted source %s dropped",
							host_log::origin_only(utf8(source).c_str()).c_str());
				CoTaskMemFree(source);
				if (!ok)
					return S_OK;
				LPWSTR text = nullptr;
				if (SUCCEEDED(args->TryGetWebMessageAsString(&text)) && text) {
					on_message_(with_file_paths(args, utf8(text)));
					CoTaskMemFree(text);
				}
				return S_OK;
			})
			.Get(),
		&token);
	webview_->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
					    [this](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *args) -> HRESULT {
						    COREWEBVIEW2_PROCESS_FAILED_KIND kind;
						    args->get_ProcessFailedKind(&kind);
						    int exit_code = 0;
						    std::string description;
						    ComPtr<ICoreWebView2ProcessFailedEventArgs2> a2;
						    if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&a2)))) {
							    a2->get_ExitCode(&exit_code);
							    LPWSTR desc = nullptr;
							    if (SUCCEEDED(a2->get_ProcessDescription(&desc)) && desc) {
								    description = utf8(desc);
								    CoTaskMemFree(desc);
							    }
						    }
						    on_process_failed(static_cast<int>(kind), exit_code, description);
						    return S_OK;
					    })
					    .Get(),
				    &token);
	if (!config_.simulate_ui_crash.empty()) {
		// Test of the ProcessFailed recovery: crash our own UI browser/renderer once through the DevTools protocol.
		webview_->add_NavigationCompleted(
			Callback<ICoreWebView2NavigationCompletedEventHandler>(
				[this](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *) -> HRESULT {
					if (crash_simulated_ || !webview_)
						return S_OK;
					crash_simulated_ = true;
					const bool browser = config_.simulate_ui_crash == "browser";
					host_log::info("webview: SIMULATED UI %s process crash (test option)", browser ? "browser" : "render");
					webview_->CallDevToolsProtocolMethod(browser ? L"Browser.crash" : L"Page.crash", L"{}", nullptr);
					return S_OK;
				})
				.Get(),
			&token);
	}
	// Evidence for diagnosing UI browser crashes: every exit of the browser process is logged.
	ComPtr<ICoreWebView2Environment5> env5;
	if (env_ && SUCCEEDED(env_.As(&env5))) {
		env5->add_BrowserProcessExited(
			Callback<ICoreWebView2BrowserProcessExitedEventHandler>(
				[this](ICoreWebView2Environment *, ICoreWebView2BrowserProcessExitedEventArgs *args) -> HRESULT {
					COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND kind = COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_NORMAL;
					UINT32 pid = 0;
					args->get_BrowserProcessExitKind(&kind);
					args->get_BrowserProcessId(&pid);
					const bool failed = kind == COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_FAILED;
					(failed && !closing_ ? host_log::error : host_log::info)("webview: browser process %u exited (%s)", pid,
												   failed ? "FAILED" : "normal");
					return S_OK;
				})
				.Get(),
			&token);
	}

	std::wstring start;
	if (dev_mode()) {
		start = config_.dev_url;
		// A panel window loads the dev server's page with its own query (not the main window's test switches).
		if (!config_.query.empty())
			start = origin_ + L"/" + config_.query;
	} else {
		ComPtr<ICoreWebView2_3> wv3;
		if (FAILED(webview_.As(&wv3))) {
			host_log::error("webview: virtual host mapping not supported by this runtime");
			return;
		}
		wv3->SetVirtualHostNameToFolderMapping(kVirtualHost, config_.ui_dir.c_str(),
						       COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);
		start = origin_ + L"/index.html" + config_.query;
	}
	host_log::info("webview: navigate %s (%s mode)", utf8(start.c_str()).c_str(), dev_mode() ? "dev" : "static");
	webview_->Navigate(start.c_str());
	controller_->put_Bounds(pending_bounds_);
	controller_->put_IsVisible(TRUE);
}

// Files dropped on the page arrive as objects beside the message; only the host can read their paths.
// They replace params.paths (whatever the page wrote there).
std::string WebViewHost::with_file_paths(ICoreWebView2WebMessageReceivedEventArgs *args, std::string message)
{
	ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> more;
	ComPtr<ICoreWebView2ObjectCollectionView> objects;
	UINT32 count = 0;
	if (FAILED(args->QueryInterface(IID_PPV_ARGS(&more))) || FAILED(more->get_AdditionalObjects(&objects)) || !objects ||
	    FAILED(objects->get_Count(&count)) || !count)
		return message;
	OBSDataAutoRelease root = obs_data_create_from_json(message.c_str());
	OBSDataAutoRelease params = root ? obs_data_get_obj(root, "params") : nullptr;
	if (!params)
		return message;
	OBSDataArrayAutoRelease paths = obs_data_array_create();
	for (UINT32 i = 0; i < count && i < 64; ++i) {
		ComPtr<IUnknown> object;
		ComPtr<ICoreWebView2File> file;
		LPWSTR path = nullptr;
		if (SUCCEEDED(objects->GetValueAtIndex(i, &object)) && object && SUCCEEDED(object.As(&file)) &&
		    SUCCEEDED(file->get_Path(&path)) && path) {
			OBSDataAutoRelease one = obs_data_create();
			obs_data_set_string(one, "path", utf8(path).c_str());
			obs_data_array_push_back(paths, one);
			CoTaskMemFree(path);
		}
	}
	obs_data_set_array(params, "paths", paths);
	obs_data_set_obj(root, "params", params);
	const char *json = obs_data_get_json(root);
	return json ? json : message;
}

void WebViewHost::set_bounds(const RECT &rc)
{
	pending_bounds_ = rc;
	if (controller_)
		controller_->put_Bounds(rc);
}

void WebViewHost::post_json(const std::string &utf8_json)
{
	if (webview_)
		webview_->PostWebMessageAsJson(wide(utf8_json).c_str());
}

uint8_t *WebViewHost::share_buffer(size_t bytes, const std::string &about_json)
{
	close_shared_buffer();
	ComPtr<ICoreWebView2Environment12> env;
	ComPtr<ICoreWebView2_17> view;
	BYTE *memory = nullptr;
	if (!env_ || !webview_ || FAILED(env_.As(&env)) || FAILED(webview_.As(&view)) ||
	    FAILED(env->CreateSharedBuffer(bytes, &shared_)) || FAILED(shared_->get_Buffer(&memory)) ||
	    FAILED(view->PostSharedBufferToScript(shared_.Get(), COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
						  wide(about_json).c_str()))) {
		close_shared_buffer();
		return nullptr;
	}
	return memory;
}

void WebViewHost::close_shared_buffer()
{
	if (shared_)
		shared_->Close();
	shared_ = nullptr;
}

double WebViewHost::rasterization_scale() const
{
	ComPtr<ICoreWebView2Controller3> c3;
	double scale = 1.0;
	if (controller_ && SUCCEEDED(controller_.As(&c3)))
		c3->get_RasterizationScale(&scale);
	return scale;
}

void WebViewHost::close()
{
	closing_ = true;
	if (parent_ && IsWindow(parent_))
		KillTimer(parent_, kRetryTimerId);
	if (controller_) {
		controller_->Close();
		controller_ = nullptr;
	}
	webview_ = nullptr;
	env_ = nullptr;
}
