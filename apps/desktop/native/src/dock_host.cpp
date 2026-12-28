#include "dock_host.hpp"
#include <tlhelp32.h>

#include "host_log.hpp"

#include <WebView2EnvironmentOptions.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <random>

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Make;

namespace {

constexpr wchar_t kClassName[] = L"BroadcastStudioDock";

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

std::wstring lower(std::wstring s)
{
	for (auto &c : s)
		c = static_cast<wchar_t>(towlower(c));
	return s;
}

// "https" for "https://host/path" (lower case), "" when there is no scheme.
std::wstring scheme_of(const std::wstring &uri)
{
	const auto colon = uri.find(L':');
	if (colon == std::wstring::npos || colon == 0)
		return {};
	return lower(uri.substr(0, colon));
}

bool web_scheme(const std::wstring &uri)
{
	const std::wstring s = scheme_of(uri);
	return s == L"http" || s == L"https";
}

// What may appear in a log: scheme and host only (paths and queries may hold tokens).
std::string origin_of(const std::wstring &uri)
{
	const auto scheme = uri.find(L"://");
	if (scheme == std::wstring::npos)
		return utf8(scheme_of(uri).c_str()) + ":";
	auto end = uri.find_first_of(L"/?#", scheme + 3);
	std::wstring host = uri.substr(0, end == std::wstring::npos ? uri.size() : end);
	const auto at = host.find(L'@', scheme + 3); // user:password@host
	if (at != std::wstring::npos)
		host = host.substr(0, scheme + 3) + host.substr(at + 1);
	return utf8(host.c_str());
}

// http(s)://host[...], printable, no spaces, at most 2048 characters.
bool valid_url(const std::string &url)
{
	if (url.empty() || url.size() > 2048)
		return false;
	for (unsigned char c : url)
		if (c <= 0x20 || c == 0x7F)
			return false;
	const std::wstring w = wide(url);
	if (!web_scheme(w))
		return false;
	const auto sep = w.find(L"://");
	if (sep == std::wstring::npos)
		return false;
	const auto end = w.find_first_of(L"/?#", sep + 3);
	std::wstring authority = w.substr(sep + 3, end == std::wstring::npos ? std::wstring::npos : end - sep - 3);
	const auto at = authority.find(L'@');
	if (at != std::wstring::npos)
		return false; // credentials in the URL are refused (they would be stored in plain text)
	return !authority.empty() && authority[0] != L':';
}

bool valid_name(const std::string &n)
{
	if (n.empty() || n.size() > 64)
		return false;
	for (unsigned char c : n)
		if (c < 0x20 || c == 0x7F)
			return false;
	return true;
}

bool valid_id(const std::string &id)
{
	if (id.size() < 2 || id.size() > 32 || id[0] != 'd')
		return false;
	return std::all_of(id.begin() + 1, id.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

std::string new_dock_id()
{
	std::random_device rd;
	char buf[16];
	std::snprintf(buf, sizeof(buf), "d%08x%04x", rd(), rd() & 0xFFFF);
	return buf;
}

const char *one_of(const std::string &v, std::initializer_list<const char *> allowed)
{
	for (const char *a : allowed)
		if (v == a)
			return a;
	return nullptr;
}

const char *web_error_name(COREWEBVIEW2_WEB_ERROR_STATUS s)
{
	switch (s) {
	case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID:
		return "certificate";
	case COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED:
	case COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET:
		return "cannot_connect";
	case COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT:
		return "timeout";
	case COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED:
		return "host_not_found";
	case COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED:
		return "disconnected";
	case COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED:
		return "cancelled";
	case COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR:
	case COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN:
		return "error"; // the numeric status is logged
	default:
		return "error";
	}
}

void set_array(obs_data_t *d, const char *key, const std::vector<OBSDataAutoRelease> &items)
{
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &i : items)
		obs_data_array_push_back(arr, i);
	obs_data_set_array(d, key, arr);
}

bool has(obs_data_t *d, const char *key)
{
	return obs_data_has_user_value(d, key);
}

} // namespace

DockHost::~DockHost()
{
	close_all();
}

void DockHost::init(HWND main, std::wstring data_dir, bool dev_mode, EmitFn emit, ChangedFn changed)
{
	main_ = main;
	data_dir_ = std::move(data_dir);
	dev_mode_ = dev_mode;
	emit_ = std::move(emit);
	changed_ = std::move(changed);
	WNDCLASSEXW wc = {sizeof(wc)};
	wc.lpfnWndProc = container_proc;
	wc.hInstance = GetModuleHandleW(nullptr);
	wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
	wc.hbrBackground = CreateSolidBrush(RGB(24, 24, 27));
	wc.lpszClassName = kClassName;
	wc.hIcon = LoadIconW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1));
	if (!wc.hIcon)
		wc.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
	RegisterClassExW(&wc);
}

bool DockHost::owns(const std::string &cmd)
{
	return cmd.rfind("dock.", 0) == 0;
}

DockHost::Dock *DockHost::find(const std::string &id) const
{
	for (const auto &d : docks_)
		if (d->id == id)
			return d.get();
	return nullptr;
}

size_t DockHost::live_count() const
{
	size_t n = 0;
	for (const auto &d : docks_)
		n += d->controller ? 1 : 0;
	return n;
}

std::wstring DockHost::profile_of(const Dock &d)
{
	// WebView2 profile names: ASCII letters, digits, "-" (dock ids are "d" + hex).
	return d.storage == "isolated" ? L"dock-" + wide(d.id) : std::wstring(L"docks-shared");
}

// ---------------------------------------------------------------- definitions

void DockHost::load(obs_data_array_t *defs)
{
	for (auto &d : docks_)
		destroy(*d, false);
	docks_.clear();
	for (size_t i = 0; defs && i < obs_data_array_count(defs) && docks_.size() < kMaxDocks; ++i) {
		OBSDataAutoRelease e = obs_data_array_item(defs, i);
		auto d = std::make_unique<Dock>();
		d->host = this;
		d->id = obs_data_get_string(e, "id");
		d->name = obs_data_get_string(e, "name");
		d->url = obs_data_get_string(e, "url");
		if (!valid_id(d->id) || find(d->id) || !valid_name(d->name) || !valid_url(d->url)) {
			host_log::info("docks: stored dock %zu skipped (invalid id, name or URL)", i);
			continue;
		}
		if (const char *v = one_of(obs_data_get_string(e, "storage"), {"shared", "isolated"}))
			d->storage = v;
		if (const char *v = one_of(obs_data_get_string(e, "hiddenPolicy"), {"keep", "unload"}))
			d->hidden_policy = v;
		if (const char *v = one_of(obs_data_get_string(e, "side"), {"left", "right"}))
			d->side = v;
		d->visible = !has(e, "visible") || obs_data_get_bool(e, "visible");
		d->muted = !has(e, "muted") || obs_data_get_bool(e, "muted");
		d->floating = obs_data_get_bool(e, "floating");
		const double size = obs_data_get_double(e, "size");
		d->size = std::isfinite(size) && size >= 0.1 && size <= 10.0 ? size : 1.0;
		OBSDataAutoRelease fr = obs_data_get_obj(e, "floatRect");
		if (fr) {
			const LONG x = static_cast<LONG>(obs_data_get_int(fr, "x")), y = static_cast<LONG>(obs_data_get_int(fr, "y"));
			const LONG w = static_cast<LONG>(obs_data_get_int(fr, "width")), h = static_cast<LONG>(obs_data_get_int(fr, "height"));
			if (w >= 200 && h >= 150 && w <= 10000 && h <= 10000)
				d->float_rect = {x, y, x + w, y + h};
		}
		docks_.push_back(std::move(d));
	}
	host_log::info("docks: %zu dock(s) loaded from the workspace", docks_.size());
	for (auto &d : docks_)
		sync(*d);
	emit_changed();
}

obs_data_array_t *DockHost::save() const
{
	obs_data_array_t *arr = obs_data_array_create();
	for (const auto &d : docks_) {
		OBSDataAutoRelease e = obs_data_create();
		obs_data_set_string(e, "id", d->id.c_str());
		obs_data_set_string(e, "name", d->name.c_str());
		obs_data_set_string(e, "url", d->url.c_str());
		obs_data_set_string(e, "storage", d->storage.c_str());
		obs_data_set_string(e, "hiddenPolicy", d->hidden_policy.c_str());
		obs_data_set_string(e, "side", d->side.c_str());
		obs_data_set_bool(e, "visible", d->visible);
		obs_data_set_bool(e, "muted", d->muted);
		obs_data_set_bool(e, "floating", d->floating);
		obs_data_set_double(e, "size", d->size);
		if (d->float_rect.right > d->float_rect.left) {
			OBSDataAutoRelease fr = obs_data_create();
			obs_data_set_int(fr, "x", d->float_rect.left);
			obs_data_set_int(fr, "y", d->float_rect.top);
			obs_data_set_int(fr, "width", d->float_rect.right - d->float_rect.left);
			obs_data_set_int(fr, "height", d->float_rect.bottom - d->float_rect.top);
			obs_data_set_obj(e, "floatRect", fr);
		}
		obs_data_array_push_back(arr, e);
	}
	return arr;
}

// ---------------------------------------------------------------- WebView lifetime

void DockHost::ensure_environment()
{
	if (env_ || env_creating_ || closing_)
		return;
	auto options = Make<CoreWebView2EnvironmentOptions>();
	// No silent sign-in with the Windows account in third-party pages.
	options->put_AllowSingleSignOnUsingOSPrimaryAccount(FALSE);
	// Same as webview_options.hpp: no switch of the system resolver to DoH by the browser itself.
	options->put_AdditionalBrowserArguments(L"--disable-features=DnsOverHttpsUpgrade");
	ComPtr<ICoreWebView2EnvironmentOptions3> crash;
	if (SUCCEEDED(options.As(&crash)))
		crash->put_IsCustomCrashReportingEnabled(TRUE); // as in webview_options.hpp
	env_creating_ = true;
	env_error_.clear();
	const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
		nullptr, data_dir_.c_str(), options.Get(),
		Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
			[this](HRESULT result, ICoreWebView2Environment *env) -> HRESULT {
				env_creating_ = false;
				if (closing_)
					return S_OK;
				if (FAILED(result) || !env) {
					char buf[32];
					std::snprintf(buf, sizeof(buf), "0x%08lx", static_cast<unsigned long>(result));
					env_error_ = buf;
					host_log::error("docks: browser environment failed %s", buf);
					for (auto &d : docks_)
						if (d->status == "creating") {
							d->status = "failed";
							d->error = "environment";
						}
					emit_changed();
					return S_OK;
				}
				env_ = env;
				host_log::info("docks: browser environment ready (separate user data folder)");
				for (auto &d : docks_)
					sync(*d);
				emit_changed();
				return S_OK;
			})
			.Get());
	if (FAILED(hr)) {
		env_creating_ = false;
		char buf[32];
		std::snprintf(buf, sizeof(buf), "0x%08lx", static_cast<unsigned long>(hr));
		env_error_ = buf;
		host_log::error("docks: CreateCoreWebView2EnvironmentWithOptions failed %s", buf);
	}
}

void DockHost::sync(Dock &d)
{
	if (closing_)
		return;
	if (!should_live(d)) {
		if (d.controller || d.creating)
			close_webview(d, "unloaded");
		if (d.container)
			ShowWindow(d.container, SW_HIDE);
		return;
	}
	if (!d.container || d.container_floating != d.floating)
		create_container(d);
	if (!d.controller && !d.creating && d.status != "crashed") {
		if (!env_) {
			d.status = "creating";
			ensure_environment();
			return;
		}
		create_webview(d);
	}
	place(d);
}

void DockHost::create_container(Dock &d)
{
	HWND old = d.container;
	HINSTANCE inst = GetModuleHandleW(nullptr);
	if (d.floating) {
		RECT r = d.float_rect;
		// A saved position whose title bar no monitor shows any more (monitor gone, resolution
		// changed): next to the main window instead.
		const RECT strip{r.left, r.top, r.right, r.top + 32};
		MONITORINFO mi = {sizeof(mi)};
		RECT seen{};
		const HMONITOR mon = MonitorFromRect(&strip, MONITOR_DEFAULTTONULL);
		if (r.right <= r.left || !mon || !GetMonitorInfoW(mon, &mi) || !IntersectRect(&seen, &strip, &mi.rcWork) ||
		    seen.right - seen.left < 120 || seen.bottom - seen.top < 16) {
			RECT m{};
			GetWindowRect(main_, &m);
			const UINT dpi = GetDpiForWindow(main_);
			const int w = MulDiv(420, static_cast<int>(dpi), 96), h = MulDiv(640, static_cast<int>(dpi), 96);
			r = {m.right - w - 40, m.top + 80, m.right - 40, m.top + 80 + h};
		}
		d.container = CreateWindowExW(0, kClassName, wide(d.name).c_str(), WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, r.left,
					      r.top, r.right - r.left, r.bottom - r.top, main_, nullptr, inst, &d);
	} else {
		d.container = CreateWindowExW(0, kClassName, L"", WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 0, 0, main_,
					      nullptr, inst, &d);
	}
	d.container_floating = d.floating;
	if (d.controller)
		d.controller->put_ParentWindow(d.container); // the page stays loaded while it moves
	if (old)
		DestroyWindow(old);
}

void DockHost::create_webview(Dock &d)
{
	ComPtr<ICoreWebView2Environment10> env10;
	if (FAILED(env_.As(&env10))) {
		d.status = "failed";
		d.error = "runtime_too_old";
		return;
	}
	ComPtr<ICoreWebView2ControllerOptions> opts;
	if (FAILED(env10->CreateCoreWebView2ControllerOptions(&opts)) || !opts) {
		d.status = "failed";
		d.error = "runtime_too_old";
		return;
	}
	opts->put_ProfileName(profile_of(d).c_str());
	opts->put_IsInPrivateModeEnabled(FALSE); // cookies and logins persist in the profile
	d.creating = true;
	d.status = "creating";
	d.error.clear();
	const uint64_t gen = ++d.generation;
	const std::string id = d.id;
	const HRESULT hr = env10->CreateCoreWebView2ControllerWithOptions(
		d.container, opts.Get(),
		Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
			[this, id, gen](HRESULT r, ICoreWebView2Controller *c) -> HRESULT {
				Dock *dock = find(id);
				if (closing_ || !dock || dock->generation != gen) {
					if (c)
						c->Close(); // removed or replaced while it was being created
					return S_OK;
				}
				dock->creating = false;
				if (FAILED(r) || !c) {
					dock->status = "failed";
					dock->error = "create_failed";
					host_log::error("docks: '%s' WebView creation failed 0x%08lx", id.c_str(), static_cast<unsigned long>(r));
					emit_changed();
					return S_OK;
				}
				dock->controller = c;
				c->get_CoreWebView2(&dock->webview);
				configure(*dock);
				if (!browser_pid_) {
					UINT32 pid = 0;
					dock->webview->get_BrowserProcessId(&pid);
					browser_pid_ = pid;
					host_log::info("docks: browser process %u (control UI has its own)", pid);
				}
				dock->status = "loading";
				dock->webview->Navigate(wide(dock->url).c_str());
				host_log::info("docks: '%s' opens %s (%s storage)", id.c_str(), origin_of(wide(dock->url)).c_str(),
					       dock->storage.c_str());
				place(*dock);
				emit_changed();
				return S_OK;
			})
			.Get());
	if (FAILED(hr)) {
		d.creating = false;
		d.status = "failed";
		d.error = "create_failed";
	}
}

void DockHost::note_blocked(Dock &d, const char *kind, const std::wstring &uri)
{
	d.blocked = kind;
	++d.blocked_count;
	host_log::info("docks: '%s' blocked %s (%s)", d.id.c_str(), kind, origin_of(uri).c_str());
	emit_changed();
}

void DockHost::configure(Dock &d)
{
	ComPtr<ICoreWebView2Settings> settings;
	d.webview->get_Settings(&settings);
	settings->put_IsWebMessageEnabled(FALSE); // no chrome.webview.postMessage: no path to the engine
	settings->put_AreHostObjectsAllowed(FALSE);
	settings->put_AreDevToolsEnabled(FALSE);
	settings->put_IsStatusBarEnabled(FALSE);
	settings->put_AreDefaultContextMenusEnabled(TRUE); // copy / paste in chat pages
	ComPtr<ICoreWebView2Settings4> s4;
	if (SUCCEEDED(settings.As(&s4))) {
		s4->put_IsPasswordAutosaveEnabled(FALSE);
		s4->put_IsGeneralAutofillEnabled(FALSE);
	}
	ComPtr<ICoreWebView2_8> wv8;
	if (SUCCEEDED(d.webview.As(&wv8)))
		wv8->put_IsMuted(d.muted ? TRUE : FALSE);

	const std::string id = d.id;
	const uint64_t gen = d.generation;
	// Defence in depth: with web messages disabled nothing should arrive. If a
	// message does, it is counted and dropped here (never parsed or forwarded).
	EventRegistrationToken msg_token;
	d.webview->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
						  [this, id](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *) -> HRESULT {
							  if (Dock *x = find(id)) {
								  ++x->messages_dropped;
								  host_log::error("docks: '%s' web message dropped (docks have no bridge)", id.c_str());
								  emit_changed();
							  }
							  return S_OK;
						  })
						  .Get(),
					  &msg_token);
	// Handlers look the dock up again: it may be gone or re-created by then.
	const auto self = [this, id, gen]() -> Dock * {
		Dock *x = find(id);
		return x && x->generation == gen && x->webview ? x : nullptr;
	};
	EventRegistrationToken token;
	const auto check_scheme = [this, self](LPWSTR uri, auto *args) {
		const std::wstring u = uri ? uri : L"";
		if (web_scheme(u) || u == L"about:blank")
			return true;
		args->put_Cancel(TRUE);
		if (Dock *x = self())
			note_blocked(*x, "scheme", u);
		return false;
	};
	d.webview->add_NavigationStarting(
		Callback<ICoreWebView2NavigationStartingEventHandler>(
			[this, self, check_scheme](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
				LPWSTR uri = nullptr;
				args->get_Uri(&uri);
				const bool ok = check_scheme(uri, args);
				CoTaskMemFree(uri);
				if (ok)
					if (Dock *x = self()) {
						x->status = "loading";
						x->error.clear();
						x->http_status = 0;
						emit_changed();
					}
				return S_OK;
			})
			.Get(),
		&token);
	d.webview->add_FrameNavigationStarting(
		Callback<ICoreWebView2NavigationStartingEventHandler>(
			[check_scheme](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
				LPWSTR uri = nullptr;
				args->get_Uri(&uri);
				check_scheme(uri, args);
				CoTaskMemFree(uri);
				return S_OK;
			})
			.Get(),
		&token);
	d.webview->add_NavigationCompleted(
		Callback<ICoreWebView2NavigationCompletedEventHandler>(
			[this, self](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *args) -> HRESULT {
				Dock *x = self();
				if (!x)
					return S_OK;
				BOOL ok = FALSE;
				args->get_IsSuccess(&ok);
				COREWEBVIEW2_WEB_ERROR_STATUS status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
				args->get_WebErrorStatus(&status);
				ComPtr<ICoreWebView2NavigationCompletedEventArgs2> a2;
				int http = 0;
				if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&a2))))
					a2->get_HttpStatusCode(&http);
				x->http_status = http;
				if (ok) {
					x->status = "loaded";
					x->error = http >= 400 ? "http_" + std::to_string(http) : "";
				} else if (status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) {
					// Cancelled by us (blocked scheme) or replaced by another navigation.
					if (x->status == "loading")
						x->status = x->current_url.empty() ? "idle" : "loaded";
				} else {
					x->status = "failed";
					// An HTTP error page counts as its HTTP status (the server's page is shown).
					x->error = http >= 400 ? "http_" + std::to_string(http) : web_error_name(status);
					host_log::info("docks: '%s' page failed (%s, web error status %d)", x->id.c_str(), x->error.c_str(),
						       static_cast<int>(status));
				}
				emit_changed();
				return S_OK;
			})
			.Get(),
		&token);
	d.webview->add_SourceChanged(Callback<ICoreWebView2SourceChangedEventHandler>(
					     [this, self](ICoreWebView2 *wv, ICoreWebView2SourceChangedEventArgs *) -> HRESULT {
						     if (Dock *x = self()) {
							     LPWSTR src = nullptr;
							     wv->get_Source(&src);
							     x->current_url = utf8(src);
							     CoTaskMemFree(src);
							     emit_changed();
						     }
						     return S_OK;
					     })
					     .Get(),
				     &token);
	d.webview->add_DocumentTitleChanged(Callback<ICoreWebView2DocumentTitleChangedEventHandler>(
						    [this, self](ICoreWebView2 *wv, IUnknown *) -> HRESULT {
							    if (Dock *x = self()) {
								    LPWSTR t = nullptr;
								    wv->get_DocumentTitle(&t);
								    x->title = utf8(t).substr(0, 300);
								    CoTaskMemFree(t);
								    emit_changed();
							    }
							    return S_OK;
						    })
						    .Get(),
					    &token);
	d.webview->add_HistoryChanged(Callback<ICoreWebView2HistoryChangedEventHandler>(
					      [this, self](ICoreWebView2 *wv, IUnknown *) -> HRESULT {
						      if (Dock *x = self()) {
							      BOOL b = FALSE, f = FALSE;
							      wv->get_CanGoBack(&b);
							      wv->get_CanGoForward(&f);
							      x->can_back = b;
							      x->can_forward = f;
							      emit_changed();
						      }
						      return S_OK;
					      })
					      .Get(),
				      &token);
	// Popups: no new windows. A web page opens in this dock (a login form, for
	// example); anything else is blocked.
	d.webview->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
						  [this, self](ICoreWebView2 *wv, ICoreWebView2NewWindowRequestedEventArgs *args) -> HRESULT {
							  args->put_Handled(TRUE);
							  LPWSTR uri = nullptr;
							  args->get_Uri(&uri);
							  const std::wstring u = uri ? uri : L"";
							  CoTaskMemFree(uri);
							  if (Dock *x = self()) {
								  note_blocked(*x, web_scheme(u) ? "popup" : "scheme", u);
								  if (web_scheme(u))
									  wv->Navigate(u.c_str());
							  }
							  return S_OK;
						  })
						  .Get(),
					  &token);
	d.webview->add_PermissionRequested(Callback<ICoreWebView2PermissionRequestedEventHandler>(
						   [this, self](ICoreWebView2 *, ICoreWebView2PermissionRequestedEventArgs *args) -> HRESULT {
							   args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
							   LPWSTR uri = nullptr;
							   args->get_Uri(&uri);
							   const std::wstring u = uri ? uri : L"";
							   CoTaskMemFree(uri);
							   COREWEBVIEW2_PERMISSION_KIND kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
							   args->get_PermissionKind(&kind);
							   host_log::info("docks: permission %d denied", static_cast<int>(kind));
							   if (Dock *x = self())
								   note_blocked(*x, "permission", u);
							   return S_OK;
						   })
						   .Get(),
					   &token);
	ComPtr<ICoreWebView2_4> wv4;
	if (SUCCEEDED(d.webview.As(&wv4)))
		wv4->add_DownloadStarting(Callback<ICoreWebView2DownloadStartingEventHandler>(
						  [this, self](ICoreWebView2 *, ICoreWebView2DownloadStartingEventArgs *args) -> HRESULT {
							  args->put_Cancel(TRUE);
							  args->put_Handled(TRUE);
							  if (Dock *x = self())
								  note_blocked(*x, "download", wide(x->current_url));
							  return S_OK;
						  })
						  .Get(),
					  &token);
	ComPtr<ICoreWebView2_14> wv14;
	if (SUCCEEDED(d.webview.As(&wv14)))
		wv14->add_ServerCertificateErrorDetected(
			Callback<ICoreWebView2ServerCertificateErrorDetectedEventHandler>(
				[this, self](ICoreWebView2 *, ICoreWebView2ServerCertificateErrorDetectedEventArgs *args) -> HRESULT {
					// Never continue on a TLS error (the default too; stated explicitly).
					args->put_Action(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL);
					LPWSTR uri = nullptr;
					args->get_RequestUri(&uri);
					const std::wstring u = uri ? uri : L"";
					CoTaskMemFree(uri);
					if (Dock *x = self())
						note_blocked(*x, "certificate", u);
					return S_OK;
				})
				.Get(),
			&token);
	ComPtr<ICoreWebView2_18> wv18;
	if (SUCCEEDED(d.webview.As(&wv18)))
		wv18->add_LaunchingExternalUriScheme(Callback<ICoreWebView2LaunchingExternalUriSchemeEventHandler>(
							     [this, self](ICoreWebView2 *, ICoreWebView2LaunchingExternalUriSchemeEventArgs *args) -> HRESULT {
								     args->put_Cancel(TRUE); // no other program is started by a page
								     LPWSTR uri = nullptr;
								     args->get_Uri(&uri);
								     const std::wstring u = uri ? uri : L"";
								     CoTaskMemFree(uri);
								     if (Dock *x = self())
									     note_blocked(*x, "external", u);
								     return S_OK;
							     })
							     .Get(),
						     &token);
	if (wv8) {
		wv8->add_IsDocumentPlayingAudioChanged(Callback<ICoreWebView2IsDocumentPlayingAudioChangedEventHandler>(
							       [this, self](ICoreWebView2 *wv, IUnknown *) -> HRESULT {
								       ComPtr<ICoreWebView2_8> w8;
								       BOOL playing = FALSE;
								       if (SUCCEEDED(wv->QueryInterface(IID_PPV_ARGS(&w8))))
									       w8->get_IsDocumentPlayingAudio(&playing);
								       if (Dock *x = self()) {
									       x->audio_playing = playing;
									       emit_changed();
								       }
								       return S_OK;
							       })
							       .Get(),
						       &token);
	}
	d.webview->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
					     [this, self](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *args) -> HRESULT {
						     COREWEBVIEW2_PROCESS_FAILED_KIND kind;
						     args->get_ProcessFailedKind(&kind);
						     host_log::error("docks: process failed (kind %d)", static_cast<int>(kind));
						     if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) {
							     browser_exited();
							     return S_OK;
						     }
						     Dock *x = self();
						     if (!x)
							     return S_OK;
						     if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED ||
							 kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE) {
							     x->status = "crashed";
							     x->error = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED ? "renderer_exited"
																 : "unresponsive";
							     emit_changed();
						     }
						     return S_OK;
					     })
					     .Get(),
				     &token);
}

void DockHost::browser_exited()
{
	// Every WebView of this environment is dead. They are created again when
	// the user reloads a dock (status "crashed" until then).
	host_log::error("docks: browser process exited");
	env_ = nullptr;
	browser_pid_ = 0;
	for (auto &d : docks_) {
		if (!d->controller && !d->creating)
			continue;
		++d->generation;
		d->creating = false;
		d->controller = nullptr; // Close() is not needed on a dead browser
		d->webview = nullptr;
		d->status = "crashed";
		d->error = "browser_exited";
	}
	emit_changed();
}

void DockHost::close_webview(Dock &d, const char *status)
{
	++d.generation;
	d.creating = false;
	if (d.controller)
		d.controller->Close();
	d.controller = nullptr;
	d.webview = nullptr;
	d.status = status;
	d.can_back = d.can_forward = d.audio_playing = false;
}

void DockHost::destroy(Dock &d, bool delete_profile)
{
	if (delete_profile && d.storage == "isolated" && d.webview) {
		// The isolated profile (cookies, storage) goes with the dock. WebView2
		// deletes the folder once no WebView uses it any more.
		ComPtr<ICoreWebView2_13> wv13;
		ComPtr<ICoreWebView2Profile> profile;
		ComPtr<ICoreWebView2Profile8> p8;
		if (SUCCEEDED(d.webview.As(&wv13)) && SUCCEEDED(wv13->get_Profile(&profile)) && SUCCEEDED(profile.As(&p8)))
			p8->Delete();
	}
	close_webview(d, "idle");
	if (d.container) {
		SetWindowLongPtrW(d.container, GWLP_USERDATA, 0);
		DestroyWindow(d.container);
		d.container = nullptr;
	}
}

void DockHost::close_all()
{
	closing_ = true;
	for (auto &d : docks_)
		destroy(*d, false);
	env_ = nullptr;
}

// ---------------------------------------------------------------- placement

void DockHost::place(Dock &d)
{
	if (!d.container)
		return;
	const bool show = d.visible && (d.floating || d.placed);
	if (d.floating) {
		if (show) {
			SetWindowTextW(d.container, wide(d.name).c_str());
			if (!IsWindowVisible(d.container))
				ShowWindow(d.container, SW_SHOWNOACTIVATE);
		} else {
			ShowWindow(d.container, SW_HIDE);
		}
		RECT rc{};
		GetClientRect(d.container, &rc);
		if (d.controller) {
			d.controller->put_Bounds(rc);
			d.controller->put_IsVisible(show ? TRUE : FALSE);
		}
		return;
	}
	if (!show) {
		ShowWindow(d.container, SW_HIDE);
		if (d.controller)
			d.controller->put_IsVisible(FALSE); // hidden pages keep running (policy "keep")
		return;
	}
	const RECT &r = d.rect;
	SetWindowPos(d.container, HWND_TOP, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_SHOWWINDOW);
	HRGN rgn = nullptr;
	if (!d.holes.empty()) {
		rgn = CreateRectRgn(0, 0, r.right - r.left, r.bottom - r.top);
		for (const auto &h : d.holes) {
			HRGN hole = CreateRectRgn(h.left, h.top, h.right, h.bottom);
			CombineRgn(rgn, rgn, hole, RGN_DIFF);
			DeleteObject(hole);
		}
	}
	SetWindowRgn(d.container, rgn, TRUE); // the system owns rgn from here
	if (d.controller) {
		d.controller->put_Bounds({0, 0, r.right - r.left, r.bottom - r.top});
		d.controller->put_IsVisible(TRUE);
	}
}

LRESULT CALLBACK DockHost::container_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam)
{
	if (msg == WM_NCCREATE) {
		auto *create = reinterpret_cast<CREATESTRUCTW *>(lparam);
		SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(create->lpCreateParams));
	}
	auto *d = reinterpret_cast<Dock *>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
	if (!d || d->container != hwnd)
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	switch (msg) {
	case WM_SIZE:
		if (d->controller) {
			RECT rc{};
			GetClientRect(hwnd, &rc);
			d->controller->put_Bounds(rc);
		}
		return 0;
	case WM_SETFOCUS:
		if (d->controller)
			d->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
		return 0;
	case WM_CLOSE:
		// Closing a floating dock hides it (the definition and its login stay).
		d->visible = false;
		d->host->sync(*d);
		d->host->place(*d);
		if (d->host->changed_)
			d->host->changed_();
		d->host->emit_changed();
		return 0;
	case WM_EXITSIZEMOVE:
		if (d->floating) {
			GetWindowRect(hwnd, &d->float_rect);
			if (d->host->changed_)
				d->host->changed_();
		}
		return 0;
	case WM_DPICHANGED: {
		const RECT *r = reinterpret_cast<RECT *>(lparam);
		SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
		return 0;
	}
	default:
		return DefWindowProcW(hwnd, msg, wparam, lparam);
	}
}

// ---------------------------------------------------------------- JSON

obs_data_t *DockHost::dock_json(const Dock &d) const
{
	obs_data_t *e = obs_data_create();
	obs_data_set_string(e, "id", d.id.c_str());
	obs_data_set_string(e, "name", d.name.c_str());
	obs_data_set_string(e, "url", d.url.c_str());
	obs_data_set_string(e, "storage", d.storage.c_str());
	obs_data_set_string(e, "hiddenPolicy", d.hidden_policy.c_str());
	obs_data_set_string(e, "side", d.side.c_str());
	obs_data_set_bool(e, "visible", d.visible);
	obs_data_set_bool(e, "muted", d.muted);
	obs_data_set_bool(e, "floating", d.floating);
	obs_data_set_double(e, "size", d.size);
	obs_data_set_string(e, "status", d.status.c_str());
	obs_data_set_string(e, "error", d.error.c_str());
	obs_data_set_int(e, "httpStatus", d.http_status);
	obs_data_set_string(e, "title", d.title.c_str());
	obs_data_set_string(e, "currentUrl", d.current_url.c_str());
	obs_data_set_bool(e, "canGoBack", d.can_back);
	obs_data_set_bool(e, "canGoForward", d.can_forward);
	obs_data_set_bool(e, "audioPlaying", d.audio_playing);
	obs_data_set_bool(e, "live", d.controller != nullptr);
	obs_data_set_string(e, "blocked", d.blocked.c_str());
	obs_data_set_int(e, "blockedCount", d.blocked_count);
	obs_data_set_int(e, "dataClears", d.data_clears);
	obs_data_set_int(e, "messagesDropped", d.messages_dropped);
	return e;
}

obs_data_t *DockHost::list_json() const
{
	obs_data_t *r = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &d : docks_)
		list.emplace_back(dock_json(*d));
	set_array(r, "docks", list);
	obs_data_set_string(r, "environment", env_ ? "ready" : env_creating_ ? "creating" : env_error_.empty() ? "none" : "failed");
	obs_data_set_string(r, "environmentError", env_error_.c_str());
	obs_data_set_int(r, "maxDocks", static_cast<long long>(kMaxDocks));
	return r;
}

void DockHost::emit_changed()
{
	if (closing_ || !emit_)
		return;
	OBSDataAutoRelease d = list_json();
	emit_("dock.changed", d);
}

// ---------------------------------------------------------------- commands

bool DockHost::update(Dock &d, obs_data_t *p, protocol::Error &err)
{
	// Everything is checked first; nothing changes when one value is wrong.
	std::string name = d.name, url = d.url, storage = d.storage, hidden = d.hidden_policy, side = d.side;
	bool visible = d.visible, muted = d.muted, floating = d.floating;
	double size = d.size;
	int64_t index = -1;
	// Text values: wrong type or length -> "invalid|<field>" (translated by the UI).
	const auto str = [&](const char *key, std::string &out, size_t max) {
		if (!has(p, key))
			return true;
		obs_data_item_t *item = obs_data_item_byname(p, key);
		const bool text = item && obs_data_item_gettype(item) == OBS_DATA_STRING;
		obs_data_item_release(&item);
		out = obs_data_get_string(p, key);
		if (!text || out.size() > max) {
			err = {"invalid_params", std::string("invalid|") + key};
			return false;
		}
		return true;
	};
	const auto flag = [&](const char *key, bool &out) { return !has(p, key) || protocol::get_bool(p, key, out, err); };
	if (!str("name", name, 64) || !str("url", url, 2048) || !str("storage", storage, 16) ||
	    !str("hiddenPolicy", hidden, 16) || !str("side", side, 16) || !flag("visible", visible) || !flag("muted", muted) ||
	    !flag("floating", floating) || (has(p, "size") && !protocol::get_number(p, "size", size, err)) ||
	    (has(p, "index") && !protocol::get_int(p, "index", index, err)))
		return false;
	const auto bad = [&](const char *field) {
		err = {"invalid_params", std::string("invalid|") + field};
		return false;
	};
	if (!valid_name(name))
		return bad("name");
	if (!valid_url(url))
		return bad("url");
	if (!one_of(storage, {"shared", "isolated"}))
		return bad("storage");
	if (!one_of(hidden, {"keep", "unload"}))
		return bad("hiddenPolicy");
	if (!one_of(side, {"left", "right"}))
		return bad("side");
	if (!std::isfinite(size) || size < 0.1 || size > 10.0)
		return bad("size");
	if (has(p, "index") && (index < 0 || static_cast<size_t>(index) >= docks_.size()))
		return bad("index");

	const bool url_changed = url != d.url, storage_changed = storage != d.storage;
	d.name = name;
	d.url = url;
	d.hidden_policy = hidden;
	d.side = side;
	d.visible = visible;
	d.floating = floating;
	d.size = size;
	if (muted != d.muted) {
		d.muted = muted;
		ComPtr<ICoreWebView2_8> wv8;
		if (d.webview && SUCCEEDED(d.webview.As(&wv8)))
			wv8->put_IsMuted(muted ? TRUE : FALSE);
	}
	if (storage_changed) {
		// The profile is chosen when the WebView is created: create it again.
		close_webview(d, "idle");
		d.storage = storage;
	}
	if (index >= 0) {
		auto it = std::find_if(docks_.begin(), docks_.end(), [&](const auto &x) { return x.get() == &d; });
		auto moved = std::move(*it);
		docks_.erase(it);
		docks_.insert(docks_.begin() + index, std::move(moved));
	}
	sync(d);
	if (url_changed && d.webview) {
		d.status = "loading";
		d.webview->Navigate(wide(url).c_str());
	}
	place(d);
	return true;
}

bool DockHost::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err, double css_scale)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (closing_) {
		err = {"rejected", "the application is shutting down"};
		return false;
	}
	if (c == "dock.list") {
		result = list_json();
		return true;
	}
	if (c == "dock.setBounds") {
		// Docked docks the UI shows now: [{id, x, y, width, height}] in CSS px of
		// the main window, plus floating UI rectangles over them (occlusions).
		std::vector<protocol::RectF> occlusions;
		if (!protocol::get_rects(p, "occlusions", occlusions, err))
			return false;
		OBSDataArrayAutoRelease arr = obs_data_get_array(p, "docks");
		const double s = css_scale > 0 ? css_scale : 1.0;
		for (auto &d : docks_)
			d->placed = false;
		for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease e = obs_data_array_item(arr, i);
			Dock *d = find(obs_data_get_string(e, "id"));
			if (!d || d->floating)
				continue;
			const double x = obs_data_get_double(e, "x"), y = obs_data_get_double(e, "y");
			const double w = obs_data_get_double(e, "width"), h = obs_data_get_double(e, "height");
			if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(w) || !std::isfinite(h) || w < 1 || h < 1)
				continue;
			const LONG px = std::lround(x * s), py = std::lround(y * s);
			d->rect = {px, py, px + std::lround(w * s), py + std::lround(h * s)};
			d->holes.clear();
			for (const auto &o : occlusions) {
				RECT r{static_cast<LONG>(std::floor(o.x * s)) - px, static_cast<LONG>(std::floor(o.y * s)) - py,
				       static_cast<LONG>(std::ceil((o.x + o.width) * s)) - px,
				       static_cast<LONG>(std::ceil((o.y + o.height) * s)) - py};
				if (r.right > 0 && r.bottom > 0 && r.left < d->rect.right - d->rect.left &&
				    r.top < d->rect.bottom - d->rect.top && r.right > r.left && r.bottom > r.top)
					d->holes.push_back(r);
			}
			d->placed = true;
		}
		for (auto &d : docks_)
			if (!d->floating)
				place(*d);
		result = obs_data_create();
		return true;
	}
	if (c == "dock.create") {
		if (docks_.size() >= kMaxDocks) {
			err = {"rejected", "limit|" + std::to_string(kMaxDocks)};
			return false;
		}
		auto d = std::make_unique<Dock>();
		d->host = this;
		d->id = new_dock_id();
		while (find(d->id))
			d->id = new_dock_id();
		docks_.push_back(std::move(d));
		Dock &dock = *docks_.back();
		dock.name = "Dock";
		dock.url = "https://example.invalid/";
		dock.status = "idle";
		if (!has(p, "name") || !has(p, "url") || !update(dock, p, err)) {
			if (err.code.empty() || err.code == "rejected")
				err = {"invalid_params", has(p, "name") ? "invalid|url" : "invalid|name"};
			destroy(dock, false);
			docks_.pop_back();
			return false;
		}
		host_log::info("docks: '%s' created (%s, %s storage)", dock.id.c_str(), origin_of(wide(dock.url)).c_str(),
			       dock.storage.c_str());
		result = list_json();
		obs_data_set_string(result, "id", dock.id.c_str());
		if (changed_)
			changed_();
		emit_changed();
		return true;
	}
	if (c == "dock.diag") {
		// Development mode only (test scenarios): renderer crash to test recovery.
		std::string action;
		if (!dev_mode_) {
			err = {"rejected", "dock.diag is only available in development mode"};
			return false;
		}
		if (!protocol::get_string(p, "action", action, err))
			return false;
		result = obs_data_create();
		obs_data_set_int(result, "browserPid", browser_pid_);
		if (action == "crashRenderers") {
			ComPtr<ICoreWebView2Environment8> env8;
			ComPtr<ICoreWebView2ProcessInfoCollection> infos;
			int killed = 0;
			if (env_ && SUCCEEDED(env_.As(&env8)) && SUCCEEDED(env8->GetProcessInfos(&infos)) && infos) {
				UINT32 n = 0;
				infos->get_Count(&n);
				for (UINT32 i = 0; i < n; ++i) {
					ComPtr<ICoreWebView2ProcessInfo> info;
					COREWEBVIEW2_PROCESS_KIND kind;
					INT32 pid = 0;
					if (SUCCEEDED(infos->GetValueAtIndex(i, &info)) && SUCCEEDED(info->get_Kind(&kind)) &&
					    kind == COREWEBVIEW2_PROCESS_KIND_RENDERER && SUCCEEDED(info->get_ProcessId(&pid))) {
						// A renderer of the dock browser (our own child process tree).
						if (HANDLE h = OpenProcess(PROCESS_TERMINATE, FALSE, static_cast<DWORD>(pid))) {
							killed += TerminateProcess(h, 99) ? 1 : 0;
							CloseHandle(h);
						}
					}
				}
			}
			host_log::info("docks: diag terminated %d renderer process(es)", killed);
			obs_data_set_int(result, "terminated", killed);
		} else if (action == "crashBrowser") {
			// Phase 5.6: end the dock browser process (not the control UI's browser, not any other WebView2).
			// Only the process this host remembered from its own dock environment, and only if it is
			// our direct child and an msedgewebview2.exe.
			int killed = 0;
			if (browser_pid_) {
				HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
				PROCESSENTRY32W e = {sizeof(e)};
				bool ours = false;
				if (snap != INVALID_HANDLE_VALUE) {
					for (BOOL more = Process32FirstW(snap, &e); more; more = Process32NextW(snap, &e))
						if (e.th32ProcessID == browser_pid_ && e.th32ParentProcessID == GetCurrentProcessId() &&
						    _wcsicmp(e.szExeFile, L"msedgewebview2.exe") == 0)
							ours = true;
					CloseHandle(snap);
				}
				if (ours) {
					if (HANDLE h = OpenProcess(PROCESS_TERMINATE, FALSE, browser_pid_)) {
						killed = TerminateProcess(h, 98) ? 1 : 0;
						CloseHandle(h);
					}
				} else {
					host_log::error("docks: diag crashBrowser refused (pid %u is not our msedgewebview2 child)", browser_pid_);
				}
			}
			host_log::info("docks: diag terminated %d dock browser process(es)", killed);
			obs_data_set_int(result, "terminated", killed);
		} else if (action != "info") {
			err = {"invalid_params", "invalid|action"};
			return false;
		}
		return true;
	}

	std::string id;
	if (!protocol::get_string(p, "id", id, err, 32))
		return false;
	Dock *d = find(id);
	if (!d) {
		err = {"not_found", "not_found|dock"};
		return false;
	}
	if (c == "dock.update") {
		if (!update(*d, p, err))
			return false;
		if (changed_)
			changed_();
	} else if (c == "dock.remove") {
		destroy(*d, true);
		docks_.erase(std::find_if(docks_.begin(), docks_.end(), [&](const auto &x) { return x.get() == d; }));
		host_log::info("docks: '%s' removed", id.c_str());
		if (changed_)
			changed_();
	} else if (c == "dock.duplicate") {
		if (docks_.size() >= kMaxDocks) {
			err = {"rejected", "limit|" + std::to_string(kMaxDocks)};
			return false;
		}
		auto copy = std::make_unique<Dock>();
		copy->host = this;
		copy->id = new_dock_id();
		while (find(copy->id))
			copy->id = new_dock_id();
		copy->name = (d->name.size() > 58 ? d->name.substr(0, 58) : d->name) + " (2)";
		copy->url = d->url;
		copy->storage = d->storage; // isolated: a new, empty profile (no login copied)
		copy->hidden_policy = d->hidden_policy;
		copy->side = d->side;
		copy->visible = d->visible;
		copy->muted = d->muted;
		copy->size = d->size;
		docks_.push_back(std::move(copy));
		Dock &dup = *docks_.back();
		sync(dup);
		result = list_json();
		obs_data_set_string(result, "id", dup.id.c_str());
		if (changed_)
			changed_();
		emit_changed();
		return true;
	} else if (c == "dock.navigate") {
		std::string action;
		if (!protocol::get_string(p, "action", action, err))
			return false;
		if (!one_of(action, {"back", "forward", "reload", "stop", "home"})) {
			err = {"invalid_params", "invalid|action"};
			return false;
		}
		if (!d->webview) {
			// Recovery: a crashed, failed or unloaded dock is created again.
			if (action != "reload" && action != "home") {
				err = {"rejected", "dock_not_loaded|"};
				return false;
			}
			d->status = "idle";
			d->error.clear();
			sync(*d);
		} else if (d->status == "crashed") {
			close_webview(*d, "idle"); // a dead or hung renderer: a fresh WebView
			sync(*d);
		} else if (action == "back") {
			d->webview->GoBack();
		} else if (action == "forward") {
			d->webview->GoForward();
		} else if (action == "reload") {
			d->webview->Reload();
		} else if (action == "stop") {
			d->webview->Stop();
		} else {
			d->webview->Navigate(wide(d->url).c_str());
		}
	} else if (c == "dock.clearData") {
		// Cookies, storage, cache ... of the dock's profile. The shared profile
		// is used by every shared dock: all of them lose their logins.
		ComPtr<ICoreWebView2_13> wv13;
		ComPtr<ICoreWebView2Profile> profile;
		ComPtr<ICoreWebView2Profile2> p2;
		if (!d->webview || FAILED(d->webview.As(&wv13)) || FAILED(wv13->get_Profile(&profile)) ||
		    FAILED(profile.As(&p2))) {
			err = {"rejected", "dock_not_loaded|"};
			return false;
		}
		const std::wstring prof = profile_of(*d);
		const HRESULT hr = p2->ClearBrowsingDataAll(Callback<ICoreWebView2ClearBrowsingDataCompletedHandler>(
								     [this, prof](HRESULT r) -> HRESULT {
									     host_log::info("docks: site data of profile %s cleared (0x%08lx)",
											    utf8(prof.c_str()).c_str(), static_cast<unsigned long>(r));
									     for (auto &x : docks_)
										     if (profile_of(*x) == prof) {
											     ++x->data_clears;
											     if (x->webview)
												     x->webview->Reload();
										     }
									     emit_changed();
									     return S_OK;
								     })
								     .Get());
		if (FAILED(hr)) {
			err = {"internal", "clear_failed|"};
			return false;
		}
		result = obs_data_create();
		obs_data_set_string(result, "storage", d->storage.c_str());
		OBSDataArrayAutoRelease affected = obs_data_array_create();
		for (const auto &x : docks_)
			if (profile_of(*x) == prof) {
				OBSDataAutoRelease a = obs_data_create();
				obs_data_set_string(a, "id", x->id.c_str());
				obs_data_array_push_back(affected, a);
			}
		obs_data_set_array(result, "affected", affected);
		return true;
	} else {
		err = {"unknown_command", "not handled: " + c};
		return false;
	}
	result = list_json();
	emit_changed();
	return true;
}
