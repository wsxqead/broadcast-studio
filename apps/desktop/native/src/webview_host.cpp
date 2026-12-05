#include "webview_host.hpp"

#include "host_log.hpp"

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

bool WebViewHost::create(HWND parent, const Config &config, MessageFn on_message, ReadyFn on_ready)
{
	parent_ = parent;
	config_ = config;
	on_message_ = std::move(on_message);
	on_ready_ = std::move(on_ready);
	origin_ = dev_mode() ? origin_of(config_.dev_url) : std::wstring(L"https://") + kVirtualHost;

	const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(
		nullptr, config_.user_data_dir.c_str(), nullptr,
		Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
			[this](HRESULT result, ICoreWebView2Environment *env) -> HRESULT {
				if (FAILED(result) || !env) {
					host_log::error("webview: environment creation failed 0x%08lx", result);
					on_ready_(false, result);
					return S_OK;
				}
				env_ = env;
				LPWSTR version = nullptr;
				if (SUCCEEDED(env_->get_BrowserVersionString(&version)) && version) {
					host_log::info("webview: runtime %s", utf8(version).c_str());
					CoTaskMemFree(version);
				}
				return env_->CreateCoreWebView2Controller(
					parent_, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
							 [this](HRESULT r, ICoreWebView2Controller *controller) -> HRESULT {
								 if (FAILED(r) || !controller) {
									 host_log::error("webview: controller creation failed 0x%08lx", r);
									 on_ready_(false, r);
									 return S_OK;
								 }
								 controller_ = controller;
								 controller_->get_CoreWebView2(&webview_);
								 configure();
								 on_ready_(true, S_OK);
								 return S_OK;
							 })
							 .Get());
			})
			.Get());
	if (FAILED(hr)) {
		host_log::error("webview: CreateCoreWebView2EnvironmentWithOptions failed 0x%08lx (is the WebView2 runtime "
				"installed?)",
				hr);
		return false;
	}
	return true;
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

	EventRegistrationToken token;
	// Only our own origin may be shown in this WebView.
	webview_->add_NavigationStarting(
		Callback<ICoreWebView2NavigationStartingEventHandler>(
			[this](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
				LPWSTR uri = nullptr;
				args->get_Uri(&uri);
				if (!trusted(uri)) {
					host_log::error("webview: blocked navigation to %s", utf8(uri).c_str());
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
					host_log::error("webview: message from untrusted source %s dropped", utf8(source).c_str());
				CoTaskMemFree(source);
				if (!ok)
					return S_OK;
				LPWSTR text = nullptr;
				if (SUCCEEDED(args->TryGetWebMessageAsString(&text)) && text) {
					on_message_(utf8(text));
					CoTaskMemFree(text);
				}
				return S_OK;
			})
			.Get(),
		&token);
	webview_->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
					    [](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *args) -> HRESULT {
						    COREWEBVIEW2_PROCESS_FAILED_KIND kind;
						    args->get_ProcessFailedKind(&kind);
						    host_log::error("webview: process failed (kind %d)", static_cast<int>(kind));
						    return S_OK;
					    })
					    .Get(),
				    &token);

	std::wstring start;
	if (dev_mode()) {
		start = config_.dev_url;
	} else {
		ComPtr<ICoreWebView2_3> wv3;
		if (FAILED(webview_.As(&wv3))) {
			host_log::error("webview: virtual host mapping not supported by this runtime");
			return;
		}
		wv3->SetVirtualHostNameToFolderMapping(kVirtualHost, config_.ui_dir.c_str(),
						       COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);
		start = origin_ + L"/index.html";
	}
	host_log::info("webview: navigate %s (%s mode)", utf8(start.c_str()).c_str(), dev_mode() ? "dev" : "static");
	webview_->Navigate(start.c_str());
	controller_->put_Bounds(pending_bounds_);
	controller_->put_IsVisible(TRUE);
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
	if (controller_) {
		controller_->Close();
		controller_ = nullptr;
	}
	webview_ = nullptr;
	env_ = nullptr;
}
