#pragma once
// Phase 7 (D-76~D-79): check / download / verify / hand over to the installer. Network work runs on a worker thread;
// the UI thread only reads snapshots (guarded by a mutex) after a window message.
#include "update_verify.hpp"

#include <windows.h>

#include <atomic>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

class UpdateService {
public:
	struct Config {
		std::wstring updates_dir; // user-writable, outside the install folder
		std::string current_version, product_id, channel;
		bool dev_build = false;   // dev builds: dev keys, loopback http allowed
		HWND notify_hwnd = nullptr;
		UINT notify_msg = 0;
	};
	enum class State { Idle, Checking, UpToDate, Available, Downloading, Verifying, Ready, Applying, Error };
	struct Snapshot {
		State state = State::Idle;
		std::string latest_version, error_code, error_detail;
		std::vector<std::string> notes;
		unsigned long long size = 0, downloaded = 0;
	};

	~UpdateService() { shutdown(); }
	void init(const Config &cfg);
	void shutdown();

	// Asynchronous. Both return an error code immediately when the request cannot start ("" = started).
	std::string check(const std::string &manifest_url);
	std::string download();
	void cancel();
	// Synchronous: re-verifies the file, starts the installer, returns "" on success. `gate_reason` is non-empty when the
	// caller (which knows the engine state) forbids updating now (streaming, recording ...).
	std::string apply(const std::string &gate_reason, const std::wstring &install_dir, const std::wstring &extra_installer_args);

	Snapshot snapshot();
	static const char *state_name(State s);
	static int self_test();

private:
	void set_state(State s);
	void fail(const std::string &code, const std::string &detail);
	void check_worker(std::string url);
	void download_worker();
	bool http_get(const std::string &url, std::vector<unsigned char> *body, const std::wstring *file, unsigned long long limit,
		      std::string &err);
	update_verify::Policy make_policy();
	void load_floor();
	void save_floor(const update_verify::Manifest &m);
	void notify();

	Config cfg_;
	std::mutex mu_;
	Snapshot snap_;
	update_verify::Manifest manifest_;
	std::string manifest_url_;
	std::wstring installer_path_;
	std::thread worker_;
	std::atomic<bool> cancel_{false};
	std::string floor_version_;
	long long floor_issued_at_ = 0;
	std::wstring floor_file_;
};
