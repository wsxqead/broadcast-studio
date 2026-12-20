#pragma once
// Phase 7 (D-80): local crash dumps and start-up diagnostics. Nothing is ever sent anywhere.
#include <filesystem>
#include <string>

namespace crash_report {

struct Config {
	std::filesystem::path dump_dir; // %LOCALAPPDATA%\<product>\crashdumps (installed) or <root>\crashdumps
	std::string product, version, channel;
	int keep_newest = 5;
	int keep_days = 30;
};

// Installs the unhandled-exception filter (MiniDumpNormal + thread info, NO full memory) and
// prunes old dumps. Also marks "running"; clean_exit() removes the mark, so the next start can tell.
void install(const Config &cfg);
void set_config_only(const Config &cfg); // self-test / tools: no handler, no marks
void clean_exit();

// Number of dumps that appeared since the user last looked (set by acknowledge()), and whether the last run ended
// without clean_exit(). Used for the "previous run ended unexpectedly" notice.
struct Previous {
	bool unclean = false;
	int dumps = 0;
	std::string folder; // utf-8
};
Previous previous_run();
void acknowledge();

// Writes a one-page diagnostic summary (versions, OS, WebView2 runtime, paths; no settings, no keys).
std::string diagnostic_summary(const std::wstring &exe_path, const std::wstring &data_root);

// Test only (dev builds): raise an access violation to prove a dump is written.
void simulate_crash();

int self_test();

} // namespace crash_report
