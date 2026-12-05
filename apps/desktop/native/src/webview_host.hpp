#pragma once

// The UI WebView (Microsoft WebView2) and its trust boundary.
//
// - Static mode: the built UI folder is served from a virtual https host
//   (https://app.desktop.example/), no web server, no Node.js.
// - Dev mode (--dev-url http://localhost:5173): the Vite dev server, so the
//   UI hot-reloads without rebuilding the native host. Dev tools only here.
// - Only pages from that one origin may load and only they may send
//   messages; other navigations are cancelled and new windows are blocked.
//   External pages (a future Browser Dock) must use a separate WebView with
//   no bridge.

#include <functional>
#include <string>

#include <windows.h>
#include <wrl.h>

#include <WebView2.h>

class WebViewHost {
public:
	struct Config {
		std::wstring user_data_dir; // WebView2 profile folder
		std::wstring ui_dir;        // static mode: folder with index.html
		std::wstring dev_url;       // dev mode when not empty
	};
	using MessageFn = std::function<void(const std::string &utf8_json)>;
	using ReadyFn = std::function<void(bool ok, HRESULT hr)>;

	bool create(HWND parent, const Config &config, MessageFn on_message, ReadyFn on_ready);
	void set_bounds(const RECT &rc);
	void post_json(const std::string &utf8_json);
	void close();
	bool ready() const { return webview_ != nullptr; }
	bool dev_mode() const { return !config_.dev_url.empty(); }
	const std::wstring &origin() const { return origin_; }
	// Physical pixels per CSS pixel at zoom 100% (monitor DPI scale).
	double rasterization_scale() const;

private:
	bool trusted(const wchar_t *uri) const;
	void configure();

	Config config_;
	std::wstring origin_;
	MessageFn on_message_;
	ReadyFn on_ready_;
	HWND parent_ = nullptr;
	Microsoft::WRL::ComPtr<ICoreWebView2Environment> env_;
	Microsoft::WRL::ComPtr<ICoreWebView2Controller> controller_;
	Microsoft::WRL::ComPtr<ICoreWebView2> webview_;
	RECT pending_bounds_{};
};
