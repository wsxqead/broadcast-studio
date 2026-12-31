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
#include <vector>

#include <windows.h>
#include <wrl.h>

#include <WebView2.h>

class WebViewHost {
public:
	struct Config {
		std::wstring user_data_dir; // WebView2 profile folder
		std::wstring ui_dir;        // static mode: folder with index.html
		std::wstring dev_url;       // dev mode when not empty
		std::wstring query;         // "?panel=mixer": a panel window (Phase 15); empty for the main UI
		std::string simulate_ui_crash; // test only (dev build): "render" | "browser", once after the first page load
		int simulate_failure = 0;   // test only: N>0 = first N attempts fail transiently, -1 = runtime missing (mock)
	};
	using MessageFn = std::function<void(const std::string &utf8_json)>;
	using ReadyFn = std::function<void(bool ok, HRESULT hr)>;

	// Why the UI could not start (Phase 6.0): the stage and HRESULT of the last failure.
	struct Failure {
		std::string stage;           // "runtime-check" | "environment" | "controller"
		HRESULT hr = S_OK;
		bool runtime_missing = false; // no WebView2 Runtime installed (not an initialisation failure)
		int attempts = 0;             // tries made (1 = no retry)
	};
	// Timer id of the bounded retry (the owner forwards WM_TIMER with this id to retry_now()).
	static constexpr UINT_PTR kRetryTimerId = 0x57560001;
	// Timer id of the deferred recovery after the browser process died (Phase 9.0).
	static constexpr UINT_PTR kRecoverTimerId = 0x57560002;

	bool create(HWND parent, const Config &config, MessageFn on_message, ReadyFn on_ready);
	void set_bounds(const RECT &rc);
	void post_json(const std::string &utf8_json);
	// A buffer this program writes and the page reads (the call feed). null: the runtime cannot do it.
	uint8_t *share_buffer(size_t bytes, const std::string &about_json);
	void close_shared_buffer();
	void close();
	void stop_retries() { closing_ = true; } // the program is closing: no retry, no failure box
	void retry_now(); // owner: WM_TIMER with kRetryTimerId
	void recover_now(); // owner: WM_TIMER with kRecoverTimerId
	// True while the UI browser is being created again after it died (not the first start).
	bool recovering() const { return recovering_; }
	const Failure &failure() const { return failure_; }
	bool ready() const { return webview_ != nullptr; }
	bool dev_mode() const { return !config_.dev_url.empty(); }
	const std::wstring &origin() const { return origin_; }
	// Physical pixels per CSS pixel at zoom 100% (monitor DPI scale).
	double rasterization_scale() const;

private:
	bool trusted(const wchar_t *uri) const;
	void configure();
	void start_environment();
	void fail(const char *stage, HRESULT hr, bool runtime_missing);
	void on_process_failed(int kind, int exit_code, const std::string &description);
	bool recovery_allowed();
	static std::string with_file_paths(ICoreWebView2WebMessageReceivedEventArgs *args, std::string message);

	Config config_;
	std::wstring origin_;
	MessageFn on_message_;
	ReadyFn on_ready_;
	HWND parent_ = nullptr;
	Microsoft::WRL::ComPtr<ICoreWebView2Environment> env_;
	Microsoft::WRL::ComPtr<ICoreWebView2Controller> controller_;
	Microsoft::WRL::ComPtr<ICoreWebView2> webview_;
	Microsoft::WRL::ComPtr<ICoreWebView2SharedBuffer> shared_;
	RECT pending_bounds_{};
	Failure failure_;
	int attempt_ = 0;
	bool closing_ = false;
	bool recovering_ = false;
	bool crash_simulated_ = false;
	std::vector<ULONGLONG> recoveries_; // tick counts of recent automatic recoveries (bounded budget)
	ULONGLONG t_create_ = 0;
};
