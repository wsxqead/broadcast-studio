#include "diag_handles.hpp"

#include "diag_symbols.hpp"
#include "host_log.hpp"

#include <processsnapshot.h>

#include <algorithm>
#include <memory>

namespace diag {

namespace {

// ntdll: PROCESSINFOCLASS ProcessHandleTracing = 32 (winternl.h does not declare it).
constexpr ULONG kProcessHandleTracing = 32;
constexpr ULONG kTraceOpen = 1;
constexpr int kTraceStackDepth = 16;

struct TraceEnableEx {
	ULONG Flags;
	ULONG TotalSlots;
};
struct ClientId {
	HANDLE UniqueProcess;
	HANDLE UniqueThread;
};
struct TraceEntry {
	HANDLE Handle;
	ClientId ClientId;
	ULONG Type;
	void *Stacks[kTraceStackDepth];
};
struct TraceQuery {
	HANDLE Handle;
	ULONG TotalTraces;
	TraceEntry HandleTrace[1];
};

using NtSetInfoFn = LONG(NTAPI *)(HANDLE, ULONG, PVOID, ULONG);
using NtQueryInfoFn = LONG(NTAPI *)(HANDLE, ULONG, PVOID, ULONG, PULONG);

bool g_tracing = false;

std::string narrow(const wchar_t *w, size_t bytes)
{
	if (!w || bytes == 0)
		return {};
	const int chars = static_cast<int>(bytes / sizeof(wchar_t));
	const int n = WideCharToMultiByte(CP_UTF8, 0, w, chars, nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n), '\0');
	WideCharToMultiByte(CP_UTF8, 0, w, chars, s.data(), n, nullptr, nullptr);
	while (!s.empty() && s.back() == '\0') // lengths may include the terminator
		s.pop_back();
	return s;
}


} // namespace

bool handle_tracing_enable()
{
	if (g_tracing)
		return true;
	auto fn = reinterpret_cast<NtSetInfoFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationProcess"));
	if (!fn)
		return false;
	TraceEnableEx enable{0, 0x20000}; // maximum trace slots
	const LONG status = fn(GetCurrentProcess(), kProcessHandleTracing, &enable, sizeof(enable));
	g_tracing = status >= 0;
	host_log::info("DIAG handle tracing %s (status 0x%08lx)", g_tracing ? "enabled" : "NOT enabled",
		       static_cast<unsigned long>(status));
	return g_tracing;
}

HandleSnapshot handle_snapshot(bool with_names)
{
	HandleSnapshot out;
	HPSS snap = nullptr;
	DWORD flags = PSS_CAPTURE_HANDLES | PSS_CAPTURE_HANDLE_BASIC_INFORMATION |
		      PSS_CAPTURE_HANDLE_TYPE_SPECIFIC_INFORMATION;
	if (with_names)
		flags |= PSS_CAPTURE_HANDLE_NAME_INFORMATION;
	if (PssCaptureSnapshot(GetCurrentProcess(), static_cast<PSS_CAPTURE_FLAGS>(flags), 0, &snap) != ERROR_SUCCESS)
		return out;
	HPSSWALK walk = nullptr;
	if (PssWalkMarkerCreate(nullptr, &walk) == ERROR_SUCCESS) {
		PSS_HANDLE_ENTRY e;
		while (PssWalkSnapshot(snap, PSS_WALK_HANDLES, walk, &e, sizeof(e)) == ERROR_SUCCESS) {
			HandleInfo info;
			info.type = (e.Flags & PSS_HANDLE_HAVE_TYPE) ? narrow(e.TypeName, e.TypeNameLength) : "?";
			if (e.Flags & PSS_HANDLE_HAVE_NAME)
				info.name = narrow(e.ObjectName, e.ObjectNameLength);
			if (e.Flags & PSS_HANDLE_HAVE_TYPE_SPECIFIC_INFORMATION) {
				if (e.ObjectType == PSS_OBJECT_TYPE_THREAD) {
					info.thread_id = e.TypeSpecificInformation.Thread.ThreadId;
					info.thread_exited = e.TypeSpecificInformation.Thread.ExitStatus != STILL_ACTIVE;
					info.thread_start = e.TypeSpecificInformation.Thread.Win32StartAddress;
					PWSTR desc = nullptr; // the handle belongs to this process
					if (SUCCEEDED(GetThreadDescription(e.Handle, &desc)) && desc) {
						info.thread_name = narrow(desc, wcslen(desc) * sizeof(wchar_t));
						LocalFree(desc);
					}
				} else if (e.ObjectType == PSS_OBJECT_TYPE_EVENT) {
					info.event_manual = e.TypeSpecificInformation.Event.ManualReset != FALSE;
					info.event_signaled = e.TypeSpecificInformation.Event.Signaled != FALSE;
				}
			}
			out[reinterpret_cast<uintptr_t>(e.Handle)] = std::move(info);
		}
		PssWalkMarkerFree(walk);
	}
	PssFreeSnapshot(GetCurrentProcess(), snap);
	return out;
}

std::map<std::string, int> count_by_type(const HandleSnapshot &s)
{
	std::map<std::string, int> c;
	for (const auto &[h, info] : s)
		++c[info.type];
	return c;
}

std::vector<void *> handle_open_stack(uintptr_t handle, DWORD *creator_thread)
{
	std::vector<void *> stack;
	if (!g_tracing)
		return stack;
	auto fn = reinterpret_cast<NtQueryInfoFn>(
		GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtQueryInformationProcess"));
	if (!fn)
		return stack;
	ULONG size = 64 * 1024;
	std::unique_ptr<uint8_t[]> buf;
	LONG status = 0;
	for (int attempt = 0; attempt < 6; ++attempt) {
		buf.reset(new uint8_t[size]());
		auto *q = reinterpret_cast<TraceQuery *>(buf.get());
		q->Handle = reinterpret_cast<HANDLE>(handle);
		ULONG ret = 0;
		status = fn(GetCurrentProcess(), kProcessHandleTracing, q, size, &ret);
		if (status != static_cast<LONG>(0xC0000004)) // STATUS_INFO_LENGTH_MISMATCH
			break;
		size *= 4;
	}
	auto *q = reinterpret_cast<TraceQuery *>(buf.get());
	if (status < 0)
		return stack;
	for (ULONG i = 0; i < q->TotalTraces; ++i) { // most recent first
		const TraceEntry &t = q->HandleTrace[i];
		if (reinterpret_cast<uintptr_t>(t.Handle) != handle || t.Type != kTraceOpen)
			continue;
		for (void *frame : t.Stacks)
			if (frame)
				stack.push_back(frame);
		if (creator_thread)
			*creator_thread = static_cast<DWORD>(reinterpret_cast<uintptr_t>(t.ClientId.UniqueThread));
		break;
	}
	return stack;
}

void report_handle_diff(const char *label, const HandleSnapshot &before, const HandleSnapshot &after,
			int iterations, int max_groups)
{
	const auto cb = count_by_type(before);
	const auto ca = count_by_type(after);
	std::map<std::string, int> types;
	for (const auto &[t, n] : cb)
		types[t] -= n;
	for (const auto &[t, n] : ca)
		types[t] += n;
	std::string summary;
	int total = 0;
	for (const auto &[t, d] : types) {
		if (d == 0)
			continue;
		summary += t + "=" + (d > 0 ? "+" : "") + std::to_string(d) + " ";
		total += d;
	}
	const double per = iterations > 0 ? static_cast<double>(total) / iterations : 0.0;
	host_log::info("DIAG %s: handles %zu -> %zu (delta %+d over %d iterations = %+.2f/iter) by type: %s", label,
		       before.size(), after.size(), total, iterations, per, summary.empty() ? "(none)" : summary.c_str());

	// New handle values that are still open, grouped by type + creation stack.
	struct Group {
		std::string type;
		std::string example_name;
		std::vector<void *> stack;
		int count = 0;
		int threads_exited = 0;
		std::string thread_start;
		DWORD creator_thread = 0;
	};
	std::map<std::string, Group> groups;
	symbols_init();
	for (const auto &[h, info] : after) {
		auto it = before.find(h);
		if (it != before.end() && it->second.type == info.type)
			continue;
		DWORD creator = 0;
		auto stack = handle_open_stack(h, &creator);
		std::string key = info.type + "|" + info.thread_name + "|";
		for (size_t i = 0; i < stack.size() && i < 10; ++i)
			key += symbol_name(stack[i]) + "|";
		Group &g = groups[key];
		if (g.count == 0) {
			g.type = info.type;
			g.example_name = info.thread_name.empty() ? info.name : "thread '" + info.thread_name + "'";
			g.stack = stack;
			g.creator_thread = creator;
			if (info.thread_start)
				g.thread_start = symbol_name(info.thread_start);
		}
		++g.count;
		if (info.thread_exited)
			++g.threads_exited;
	}
	std::vector<const Group *> sorted;
	for (const auto &[k, g] : groups)
		sorted.push_back(&g);
	std::sort(sorted.begin(), sorted.end(), [](const Group *a, const Group *b) { return a->count > b->count; });
	int shown = 0;
	for (const Group *g : sorted) {
		if (shown++ >= max_groups)
			break;
		host_log::info("DIAG %s new-handle group: type=%s count=%d%s%s%s%s", label, g->type.c_str(), g->count,
			       g->example_name.empty() ? "" : (" name=" + g->example_name).c_str(),
			       g->thread_start.empty() ? "" : (" thread_start=" + g->thread_start).c_str(),
			       g->type == "Thread" ? (" exited=" + std::to_string(g->threads_exited)).c_str() : "",
			       g->stack.empty() ? " (no creation stack)" : "");
		for (size_t i = 0; i < g->stack.size(); ++i)
			host_log::info("DIAG     #%zu %s", i, symbolize(g->stack[i]).c_str());
	}
}

} // namespace diag
