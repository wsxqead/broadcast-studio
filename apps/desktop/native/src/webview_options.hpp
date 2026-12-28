#pragma once

#include <WebView2EnvironmentOptions.h>
#include <wrl.h>

// Options of the environment of our own UI (the docks set the same switch in dock_host.cpp). Chromium switches a known system resolver to its
// DoH address by itself; names are looked up the way Windows is set up instead.
inline Microsoft::WRL::ComPtr<ICoreWebView2EnvironmentOptions> webview_environment_options()
{
	auto options = Microsoft::WRL::Make<CoreWebView2EnvironmentOptions>();
	options->put_AdditionalBrowserArguments(L"--disable-features=DnsOverHttpsUpgrade");
	// A crash report holds pieces of memory; nothing is sent to Microsoft by this program's browser.
	Microsoft::WRL::ComPtr<ICoreWebView2EnvironmentOptions3> crash;
	if (SUCCEEDED(options.As(&crash)))
		crash->put_IsCustomCrashReportingEnabled(TRUE);
	return options;
}
