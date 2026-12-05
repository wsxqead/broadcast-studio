#include "diag_symbols.hpp"

#include <windows.h>

#include <dbghelp.h>

#include <cstdio>

namespace diag {

namespace {
bool g_ready = false;
}

void symbols_init()
{
	HANDLE process = GetCurrentProcess();
	if (!g_ready) {
		SymSetOptions(SYMOPT_UNDNAME | SYMOPT_LOAD_LINES | SYMOPT_DEFERRED_LOADS | SYMOPT_FAIL_CRITICAL_ERRORS);
		g_ready = SymInitializeW(process, nullptr, TRUE) != FALSE;
		const DWORD err = g_ready ? 0 : GetLastError();
		if (!g_ready && err == ERROR_INVALID_PARAMETER) {
			// Already initialized by another component in this process: reuse it.
			wchar_t path[4096] = L"";
			GetEnvironmentVariableW(L"_NT_SYMBOL_PATH", path, 4096);
			SymSetSearchPathW(process, path[0] ? path : nullptr);
			SymRefreshModuleList(process);
			g_ready = true;
		}
	} else {
		SymRefreshModuleList(process); // plugins loaded after init
	}
}

std::string symbol_name(const void *address)
{
	char module[MAX_PATH] = "?";
	HMODULE mod = nullptr;
	if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
			       static_cast<LPCSTR>(address), &mod)) {
		char path[MAX_PATH];
		if (GetModuleFileNameA(mod, path, MAX_PATH)) {
			const char *slash = strrchr(path, '\\');
			snprintf(module, sizeof(module), "%s", slash ? slash + 1 : path);
		}
	}
	alignas(SYMBOL_INFO) char buf[sizeof(SYMBOL_INFO) + 256] = {};
	auto *sym = reinterpret_cast<SYMBOL_INFO *>(buf);
	sym->SizeOfStruct = sizeof(SYMBOL_INFO);
	sym->MaxNameLen = 255;
	DWORD64 disp = 0;
	char out[512];
	if (g_ready && SymFromAddr(GetCurrentProcess(), reinterpret_cast<DWORD64>(address), &disp, sym))
		snprintf(out, sizeof(out), "%s!%s", module, sym->Name);
	else
		snprintf(out, sizeof(out), "%s!%p", module, address);
	return out;
}

std::string symbolize(const void *address)
{
	std::string s = symbol_name(address);
	IMAGEHLP_LINE64 line = {};
	line.SizeOfStruct = sizeof(line);
	DWORD disp = 0;
	if (g_ready && SymGetLineFromAddr64(GetCurrentProcess(), reinterpret_cast<DWORD64>(address), &disp, &line)) {
		const char *file = line.FileName;
		for (const char *p = file; *p; ++p)
			if (*p == '\\' || *p == '/')
				file = p + 1; // file name only: no build paths in logs
		s += " (" + std::string(file) + ":" + std::to_string(line.LineNumber) + ")";
	}
	return s;
}

} // namespace diag
