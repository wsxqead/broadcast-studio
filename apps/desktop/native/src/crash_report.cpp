#include "crash_report.hpp"

#include "host_log.hpp"

#include <windows.h>

#include <dbghelp.h>

#include <algorithm>
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <sstream>
#include <vector>

namespace fs = std::filesystem;

namespace crash_report {

namespace {
Config g_cfg;
fs::path g_running_mark, g_ack_mark;
volatile LONG g_in_handler = 0;

std::string narrow(const std::wstring &w)
{
	const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n), '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.c_str(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
	return s;
}

std::string os_version()
{
	using Fn = LONG(WINAPI *)(PRTL_OSVERSIONINFOW);
	RTL_OSVERSIONINFOW v{};
	v.dwOSVersionInfoSize = sizeof v;
	if (auto fn = reinterpret_cast<Fn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion")))
		fn(&v);
	char b[64];
	sprintf_s(b, "Windows %lu.%lu build %lu", v.dwMajorVersion, v.dwMinorVersion, v.dwBuildNumber);
	return b;
}

std::string webview2_version()
{
	// Evergreen runtime registration (read only). Missing key = runtime not installed.
	static const wchar_t *keys[] = {L"SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
					L"SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"};
	for (HKEY root : {HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER})
		for (auto k : keys) {
			wchar_t pv[64] = {};
			DWORD n = sizeof pv;
			if (RegGetValueW(root, k, L"pv", RRF_RT_REG_SZ, nullptr, pv, &n) == ERROR_SUCCESS && pv[0] && wcscmp(pv, L"0.0.0.0") != 0)
				return narrow(pv);
		}
	return "not installed";
}

std::string stamp()
{
	SYSTEMTIME t;
	GetLocalTime(&t);
	char b[32];
	sprintf_s(b, "%04d%02d%02d-%02d%02d%02d", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
	return b;
}

void prune()
{
	std::error_code ec;
	if (!fs::exists(g_cfg.dump_dir, ec))
		return;
	struct E {
		fs::path p;
		fs::file_time_type t;
	};
	std::vector<E> dumps;
	for (auto &e : fs::directory_iterator(g_cfg.dump_dir, ec))
		if (e.is_regular_file(ec) && e.path().extension() == L".dmp")
			dumps.push_back({e.path(), e.last_write_time(ec)});
	std::sort(dumps.begin(), dumps.end(), [](const E &a, const E &b) { return a.t > b.t; });
	const auto limit = fs::file_time_type::clock::now() - std::chrono::hours(24 * g_cfg.keep_days);
	for (size_t i = 0; i < dumps.size(); ++i)
		if (static_cast<int>(i) >= g_cfg.keep_newest || dumps[i].t < limit) {
			fs::remove(dumps[i].p, ec);
			fs::path txt = dumps[i].p;
			txt.replace_extension(L".txt");
			fs::remove(txt, ec);
		}
}

// Strings the handler needs are prepared in install(): inside a crashed process the heap may be unusable, so the
// handler itself only uses the stack and Win32 calls (no allocation, no std::filesystem/iostream).
wchar_t g_dir_w[MAX_PATH];
char g_info[1024]; // product/version/channel/os lines
wchar_t g_version_w[64];

LONG WINAPI on_exception(EXCEPTION_POINTERS *ep)
{
	if (InterlockedExchange(&g_in_handler, 1))
		return EXCEPTION_CONTINUE_SEARCH; // a crash inside the handler: give up
	SYSTEMTIME t;
	GetLocalTime(&t);
	wchar_t base[MAX_PATH], path[MAX_PATH];
	swprintf_s(base, L"%s\\crash-%s-%04d%02d%02d-%02d%02d%02d-%lu", g_dir_w, g_version_w, t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
		   t.wSecond, GetCurrentProcessId());
	swprintf_s(path, L"%s.dmp", base);
	HANDLE f = CreateFileW(path, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	bool wrote = false;
	if (f != INVALID_HANDLE_VALUE) {
		MINIDUMP_EXCEPTION_INFORMATION mei{GetCurrentThreadId(), ep, FALSE};
		// Normal + thread info: stacks and module list, no heap, no full memory.
		wrote = MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), f,
					  static_cast<MINIDUMP_TYPE>(MiniDumpNormal | MiniDumpWithThreadInfo), &mei, nullptr, nullptr) != FALSE;
		CloseHandle(f);
	}
	const unsigned long code = ep && ep->ExceptionRecord ? ep->ExceptionRecord->ExceptionCode : 0UL;
	const unsigned long long addr = reinterpret_cast<unsigned long long>(ep && ep->ExceptionRecord ? ep->ExceptionRecord->ExceptionAddress : nullptr);
	char text[1800];
	const int n = sprintf_s(text, "%sexception: 0x%08lx\naddress: 0x%llx\ndump written: %s\nnote: the .dmp may contain memory fragments (paths, names, possibly stream key text). It is never sent anywhere.\n",
				g_info, code, addr, wrote ? "yes" : "no");
	swprintf_s(path, L"%s.txt", base);
	HANDLE tf = CreateFileW(path, GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (tf != INVALID_HANDLE_VALUE) {
		DWORD wr = 0;
		if (n > 0)
			WriteFile(tf, text, static_cast<DWORD>(n), &wr, nullptr);
		CloseHandle(tf);
	}
	// No host_log here: it takes a mutex that the crashing thread may already hold (self-deadlock, Phase 8).
	// The dump and the .txt above are the record; the next start lists them (diag.crashInfo).
	{
		char line[96];
		const int k = _snprintf_s(line, sizeof line, _TRUNCATE, "CRASH exception 0x%08lx, dump %s\n", code,
					  wrote ? "written" : "NOT written");
		if (k > 0)
			OutputDebugStringA(line);
	}
	return EXCEPTION_CONTINUE_SEARCH; // let Windows finish (no Windows Error Reporting upload is configured by us)
}
} // namespace

Previous scan();
Previous g_prev;

namespace {
// Phase 8: CRT "fatal" paths that bypass the unhandled-exception filter are turned into a normal exception so
// the same dump is written. (__fastfail and heap corruption cannot be caught by any in-process handler;
// Windows Error Reporting keeps those.)
constexpr DWORD kCrtInvalidParameter = 0xE0000A01, kCrtPurecall = 0xE0000A02, kCrtTerminate = 0xE0000A03, kCrtAbort = 0xE0000A04;
void __cdecl crt_invalid_parameter(const wchar_t *, const wchar_t *, const wchar_t *, unsigned, uintptr_t)
{
	RaiseException(kCrtInvalidParameter, EXCEPTION_NONCONTINUABLE, 0, nullptr);
}
void __cdecl crt_purecall() { RaiseException(kCrtPurecall, EXCEPTION_NONCONTINUABLE, 0, nullptr); }
void crt_terminate() { RaiseException(kCrtTerminate, EXCEPTION_NONCONTINUABLE, 0, nullptr); }
void crt_abort(int) { RaiseException(kCrtAbort, EXCEPTION_NONCONTINUABLE, 0, nullptr); }
} // namespace

void install(const Config &cfg)
{
	g_cfg = cfg;
	std::error_code ec;
	fs::create_directories(cfg.dump_dir, ec);
	g_running_mark = cfg.dump_dir / L"running.mark";
	g_ack_mark = cfg.dump_dir / L"acknowledged.mark";
	g_prev = scan(); // before this run writes its own mark
	wcsncpy_s(g_dir_w, cfg.dump_dir.c_str(), _TRUNCATE);
	MultiByteToWideChar(CP_UTF8, 0, cfg.version.c_str(), -1, g_version_w, 64);
	sprintf_s(g_info, "product: %s\nversion: %s\nchannel: %s\nos: %s\n", cfg.product.c_str(), cfg.version.c_str(), cfg.channel.c_str(), os_version().c_str());
	prune();
	std::ofstream(g_running_mark) << GetCurrentProcessId();
	SetUnhandledExceptionFilter(on_exception);
	_set_invalid_parameter_handler(crt_invalid_parameter);
	_set_purecall_handler(crt_purecall);
	std::set_terminate(crt_terminate);
	std::signal(SIGABRT, crt_abort);
	_set_abort_behavior(0, _CALL_REPORTFAULT | _WRITE_ABORT_MSG); // no CRT message box, our handler writes the dump
	ULONG guarantee = 64 * 1024; // a stack overflow leaves room for the handler to run (main thread)
	SetThreadStackGuarantee(&guarantee);
}

void set_config_only(const Config &cfg) { g_cfg = cfg; }

void clean_exit()
{
	if (g_running_mark.empty())
		return;
	std::error_code ec;
	fs::remove(g_running_mark, ec);
}

Previous scan()
{
	Previous r;
	std::error_code ec;
	r.folder = narrow(g_cfg.dump_dir.wstring());
	if (g_cfg.dump_dir.empty())
		return r;
	r.unclean = fs::exists(g_cfg.dump_dir / L"running.mark", ec);
	const auto ack = fs::exists(g_cfg.dump_dir / L"acknowledged.mark", ec) ? fs::last_write_time(g_cfg.dump_dir / L"acknowledged.mark", ec)
									       : fs::file_time_type::min();
	for (auto &e : fs::directory_iterator(g_cfg.dump_dir, ec))
		if (e.path().extension() == L".dmp" && e.last_write_time(ec) > ack)
			++r.dumps;
	return r;
}

Previous previous_run() { return g_prev; }

void acknowledge()
{
	std::error_code ec;
	if (g_cfg.dump_dir.empty())
		return;
	fs::create_directories(g_cfg.dump_dir, ec);
	std::ofstream(g_cfg.dump_dir / L"acknowledged.mark") << "1";
}

std::string diagnostic_summary(const std::wstring &exe_path, const std::wstring &data_root)
{
	std::ostringstream o;
	o << "product: " << g_cfg.product << "\nversion: " << g_cfg.version << "\nchannel: " << g_cfg.channel << "\nos: " << os_version()
	  << "\nwebview2 runtime: " << webview2_version() << "\nexe: " << narrow(exe_path) << "\ndata root: " << narrow(data_root)
	  << "\n(no settings, profiles or stream keys are included)\n";
	return o.str();
}

void simulate_crash()
{
	volatile int *p = nullptr;
	*p = 1;
}

int self_test()
{
	int failures = 0;
	auto check = [&](bool c, const char *w) {
		if (!c) {
			++failures;
			host_log::error("SELFTEST crash_report FAIL: %s", w);
		}
	};
	// prune: 7 dumps, keep 5 newest
	const fs::path dir = fs::temp_directory_path() / L"bs-crash-selftest";
	std::error_code ec;
	fs::remove_all(dir, ec);
	fs::create_directories(dir, ec);
	for (int i = 0; i < 7; ++i) {
		const fs::path d = dir / (L"d" + std::to_wstring(i) + L".dmp");
		std::ofstream(d) << "x";
		std::ofstream(dir / (L"d" + std::to_wstring(i) + L".txt")) << "x";
		fs::last_write_time(d, fs::file_time_type::clock::now() - std::chrono::hours(i));
	}
	Config saved = g_cfg;
	g_cfg = Config{dir, "p", "v", "c", 5, 30};
	prune();
	int left = 0;
	for (auto &e : fs::directory_iterator(dir, ec))
		if (e.path().extension() == L".dmp")
			++left;
	check(left == 5 && !fs::exists(dir / L"d6.dmp") && fs::exists(dir / L"d0.dmp") && !fs::exists(dir / L"d6.txt"), "prune keeps 5 newest and drops sidecars");
	// age limit
	fs::last_write_time(dir / L"d0.dmp", fs::file_time_type::clock::now() - std::chrono::hours(24 * 40));
	prune();
	check(!fs::exists(dir / L"d0.dmp"), "prune drops dumps older than 30 days");
	const Previous pr = scan();
	check(!pr.unclean && pr.dumps == 4, "previous_run counts dumps, no running mark");
	acknowledge();
	check(scan().dumps == 0, "acknowledge resets the count");
	g_cfg = saved;
	fs::remove_all(dir, ec);
	host_log::info("SELFTEST crash_report: %d failure(s)", failures);
	return failures;
}

} // namespace crash_report
