#pragma once

// Diagnostics only (Phase 3.1, O-12): which kernel objects stay open after an
// operation, and which call stack created them. Not product code.
//
// - Types/names/thread details come from the documented process snapshot API
//   (PssCaptureSnapshot, processsnapshot.h).
// - Creation stacks come from the kernel's per-process handle tracing
//   (NtSetInformationProcess/NtQueryInformationProcess, class 32). That class
//   is undocumented; it is enabled only for this process, needs no
//   administrator rights and is used only by the diagnostic scenarios.

#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include <windows.h>

namespace diag {

struct HandleInfo {
	std::string type;
	std::string name;
	// Thread handles: target thread, whether it has exited, start address.
	DWORD thread_id = 0;
	bool thread_exited = false;
	const void *thread_start = nullptr;
	std::string thread_name; // SetThreadDescription (os_set_thread_name in libobs)
	// Event: manual reset / signaled
	bool event_manual = false;
	bool event_signaled = false;
};

using HandleSnapshot = std::map<uintptr_t, HandleInfo>;

// Turns on handle tracing for this process (once). Returns false if refused.
bool handle_tracing_enable();
HandleSnapshot handle_snapshot(bool with_names = true);
std::map<std::string, int> count_by_type(const HandleSnapshot &s);

// Creation stack of a currently open handle (most recent OPEN trace entry).
// Empty when tracing is off or the entry fell out of the trace buffer.
std::vector<void *> handle_open_stack(uintptr_t handle, DWORD *creator_thread = nullptr);

// Logs per-type deltas between two snapshots and, for handles that are new in
// `after`, groups them by type + creation stack and prints each group once.
// `iterations` is used to print a per-iteration rate.
void report_handle_diff(const char *label, const HandleSnapshot &before, const HandleSnapshot &after,
			int iterations, int max_groups = 12);

} // namespace diag
