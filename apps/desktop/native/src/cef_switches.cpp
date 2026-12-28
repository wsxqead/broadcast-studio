#include "cef_switches.hpp"

#include <windows.h>

#include <cstring>

namespace cef_switches {
namespace {

// DnsOverHttpsUpgrade: Chromium switches a known system resolver to its DoH address by itself; names are
// looked up the way Windows is set up instead.
// The last three send the browser's own lookups (account list, search extras, clock) to a closed port on this PC.
// A page that opens those sites itself is not affected.
constexpr const wchar_t *kSwitches =
	L" --disable-background-networking --disable-component-update --disable-domain-reliability --disable-sync"
	L" --disable-features=NetworkTimeServiceQuerying,DnsOverHttpsUpgrade"
	L" --gaia-url=http://127.0.0.1:9 --google-base-url=http://127.0.0.1:9/ --google-apis-url=http://127.0.0.1:9";

LPWSTR WINAPI command_line_with_switches()
{
	static std::wstring line = std::wstring(GetCommandLineW()) + kSwitches;
	return line.data();
}

// Points libcef's own import of GetCommandLineW at the function above. Nothing else in the process changes.
bool redirect(HMODULE module)
{
	auto *base = reinterpret_cast<BYTE *>(module);
	const auto *dos = reinterpret_cast<const IMAGE_DOS_HEADER *>(base);
	const auto *nt = reinterpret_cast<const IMAGE_NT_HEADERS *>(base + dos->e_lfanew);
	const IMAGE_DATA_DIRECTORY &dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
	if (!dir.VirtualAddress)
		return false;
	bool done = false;
	for (auto *d = reinterpret_cast<const IMAGE_IMPORT_DESCRIPTOR *>(base + dir.VirtualAddress); d->Name; ++d) {
		if (!d->OriginalFirstThunk)
			continue;
		auto *name = reinterpret_cast<const IMAGE_THUNK_DATA *>(base + d->OriginalFirstThunk);
		auto *slot = reinterpret_cast<IMAGE_THUNK_DATA *>(base + d->FirstThunk);
		for (; name->u1.AddressOfData; ++name, ++slot) {
			if (IMAGE_SNAP_BY_ORDINAL(name->u1.Ordinal))
				continue;
			const auto *by_name = reinterpret_cast<const IMAGE_IMPORT_BY_NAME *>(base + name->u1.AddressOfData);
			if (std::strcmp(by_name->Name, "GetCommandLineW") != 0)
				continue;
			DWORD old = 0;
			if (!VirtualProtect(&slot->u1.Function, sizeof(slot->u1.Function), PAGE_READWRITE, &old))
				return false;
			slot->u1.Function = reinterpret_cast<ULONG_PTR>(&command_line_with_switches);
			VirtualProtect(&slot->u1.Function, sizeof(slot->u1.Function), old, &old);
			done = true;
		}
	}
	return done;
}

} // namespace

const char *apply(const std::wstring &libcef)
{
	// The same file obs-browser brings in later; it stays loaded.
	HMODULE module = LoadLibraryExW(libcef.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
	if (!module)
		return "not_loaded";
	return redirect(module) ? "" : "not_found";
}

} // namespace cef_switches
