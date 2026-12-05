#include "diag_allocs.hpp"

#include "diag_symbols.hpp"
#include "host_log.hpp"

#include <windows.h>

#include <malloc.h>

#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace diag {

namespace {

constexpr int kDepth = 24;

struct Block {
	size_t size;
	unsigned short frames;
	void *stack[kDepth];
	unsigned long long seq;
};

std::mutex g_mutex;
std::unordered_map<void *, Block> *g_live = nullptr; // never destroyed (used until process exit)
unsigned long long g_seq = 0;
bool g_installed = false;

using MallocFn = void *(__cdecl *)(size_t, size_t);
using ReallocFn = void *(__cdecl *)(void *, size_t, size_t);
using FreeFn = void(__cdecl *)(void *);
MallocFn g_malloc = nullptr;
ReallocFn g_realloc = nullptr;
FreeFn g_free = nullptr;

void record(void *p, size_t size)
{
	if (!p)
		return;
	Block b;
	b.size = size;
	b.frames = CaptureStackBackTrace(2, kDepth, b.stack, nullptr);
	std::lock_guard lock(g_mutex);
	b.seq = ++g_seq;
	(*g_live)[p] = b;
}

void forget(void *p)
{
	if (!p)
		return;
	std::lock_guard lock(g_mutex);
	g_live->erase(p);
}

void *__cdecl hook_malloc(size_t size, size_t alignment)
{
	void *p = g_malloc(size, alignment);
	record(p, size);
	return p;
}

void *__cdecl hook_realloc(void *old, size_t size, size_t alignment)
{
	void *p = g_realloc(old, size, alignment);
	if (p || size == 0)
		forget(old);
	record(p, size);
	return p;
}

void __cdecl hook_free(void *p)
{
	forget(p);
	g_free(p);
}

// Rewrites obs.dll's import address table entries by name.
bool patch_imports(HMODULE module)
{
	auto *base = reinterpret_cast<uint8_t *>(module);
	auto *dos = reinterpret_cast<IMAGE_DOS_HEADER *>(base);
	auto *nt = reinterpret_cast<IMAGE_NT_HEADERS *>(base + dos->e_lfanew);
	const auto &dir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
	if (!dir.VirtualAddress)
		return false;
	int patched = 0;
	for (auto *imp = reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR *>(base + dir.VirtualAddress); imp->Name; ++imp) {
		auto *names = reinterpret_cast<IMAGE_THUNK_DATA *>(base + imp->OriginalFirstThunk);
		auto *iat = reinterpret_cast<IMAGE_THUNK_DATA *>(base + imp->FirstThunk);
		for (; names->u1.AddressOfData; ++names, ++iat) {
			if (IMAGE_SNAP_BY_ORDINAL(names->u1.Ordinal))
				continue;
			auto *byname = reinterpret_cast<IMAGE_IMPORT_BY_NAME *>(base + names->u1.AddressOfData);
			const char *fn = reinterpret_cast<const char *>(byname->Name);
			void *replacement = nullptr;
			if (std::strcmp(fn, "_aligned_malloc") == 0) {
				g_malloc = reinterpret_cast<MallocFn>(iat->u1.Function);
				replacement = reinterpret_cast<void *>(&hook_malloc);
			} else if (std::strcmp(fn, "_aligned_realloc") == 0) {
				g_realloc = reinterpret_cast<ReallocFn>(iat->u1.Function);
				replacement = reinterpret_cast<void *>(&hook_realloc);
			} else if (std::strcmp(fn, "_aligned_free") == 0) {
				g_free = reinterpret_cast<FreeFn>(iat->u1.Function);
				replacement = reinterpret_cast<void *>(&hook_free);
			}
			if (!replacement)
				continue;
			DWORD old = 0;
			VirtualProtect(&iat->u1.Function, sizeof(void *), PAGE_READWRITE, &old);
			iat->u1.Function = reinterpret_cast<ULONGLONG>(replacement);
			VirtualProtect(&iat->u1.Function, sizeof(void *), old, &old);
			++patched;
		}
	}
	return patched == 3 && g_malloc && g_realloc && g_free;
}

} // namespace

bool alloc_tracker_install()
{
	if (g_installed)
		return true;
	HMODULE obs = GetModuleHandleW(L"obs.dll");
	if (!obs) {
		host_log::error("DIAG alloc tracker: obs.dll not loaded");
		return false;
	}
	g_live = new std::unordered_map<void *, Block>();
	g_installed = patch_imports(obs);
	host_log::info("DIAG alloc tracker %s (obs.dll _aligned_malloc/_aligned_realloc/_aligned_free)",
		       g_installed ? "installed" : "NOT installed");
	return g_installed;
}

void alloc_tracker_report(const char *label)
{
	if (!g_installed)
		return;
	std::vector<std::pair<void *, Block>> live;
	{
		std::lock_guard lock(g_mutex);
		live.assign(g_live->begin(), g_live->end());
	}
	host_log::info("DIAG %s: %zu tracked obs.dll blocks still alive", label, live.size());
	symbols_init();
	std::map<std::string, std::pair<int, size_t>> groups; // stack text -> (count, bytes)
	for (const auto &[p, b] : live) {
		std::string key;
		for (int i = 0; i < b.frames; ++i)
			key += "      #" + std::to_string(i) + " " + symbolize(b.stack[i]) + "\n";
		auto &g = groups[key];
		++g.first;
		g.second += b.size;
	}
	int shown = 0;
	for (const auto &[stack, cb] : groups) {
		if (shown++ >= 20)
			break;
		host_log::info("DIAG %s leak group: %d block(s), %zu bytes, allocated at:\n%s", label, cb.first, cb.second,
			       stack.c_str());
	}
}

} // namespace diag
