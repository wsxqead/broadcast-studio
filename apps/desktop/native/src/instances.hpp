#pragma once

// Named instances for running several copies of the program at once (WP2).
//
// The default instance keeps the layout it always had. A named instance has its
// own folders, so nothing it writes is shared with another process:
//   <settings base>/instances/<name>/settings   profiles, scenes, presets, hotkeys, key scope
//   <data base>/instances/<name>/               logs, web data, docks, module config, crash dumps
//   <recordings>/<name>/                        recordings (file names start with the name)
// One process per instance (a mutex per name); the program files are shared.

#include "product.hpp"
#include <windows.h>

#include <filesystem>
#include <string>
#include <vector>

namespace instances {

struct Context {
	std::filesystem::path settings_base; // holds instances/<name>/settings
	std::filesystem::path data_base;     // holds instances/<name>/ (logs, web data, ...)
	std::filesystem::path current_settings;
	std::filesystem::path recordings_base; // a named instance records into <recordings_base>/<name>
	std::wstring current;    // empty = the default instance
	std::wstring base_mutex; // mutex of the default instance
	std::wstring exe;
	std::vector<std::wstring> forward_args; // start options a new instance inherits
};

struct Info {
	std::wstring name; // empty = default
	bool running = false;
	bool current = false;
};

// Held by every named instance, so the installer can see that one is running.
constexpr const wchar_t *kRunningMutex = product::kRunningMutexW;

bool valid_name(const std::wstring &name); // 1..32 letters, digits, space, '_', '-'
std::wstring mutex_name(const std::wstring &base_mutex, const std::wstring &instance);
ULONG_PTR window_key(const std::wstring &mutex); // marks the instance's main window

std::vector<Info> list(const Context &ctx);
bool others_running(const Context &ctx);
// copy_current: profiles, scene collections, presets and workspaces of this instance are
// copied. Stream keys are not: the new instance gets its own credential scope.
bool create(const Context &ctx, const std::wstring &name, bool copy_current, std::string &error);
bool launch(const Context &ctx, const std::wstring &name, std::string &error);
// Both refuse the default instance, this one and a running one. Recordings are never moved or deleted.
bool rename(const Context &ctx, const std::wstring &from, const std::wstring &to, std::string &error);
// The instance's folders go to the Recycle Bin and its stored stream keys are removed.
bool remove(const Context &ctx, const std::wstring &name, std::string &error);

int self_test();

} // namespace instances
