#pragma once

// Platform account link (OUT-04): OAuth 2.0 for installed programs (system browser, PKCE, a listener on this
// computer only). YouTube: the user brings their own Google Cloud "desktop app" client. FLEXTV: a public client
// (no secret) whose id comes with the build. Secrets, refresh tokens and stream keys stay in the Windows
// Credential Manager; none goes to the page or to a log. Nothing is sent unless the user presses a button (for
// FLEXTV also when a linked channel starts streaming).
// CHZZK and SOOP: the user's own registered application (both need its secret).

#include <obs.hpp>

#include <windows.h>

#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "protocol.hpp"

class AccountHost {
public:
	struct Reply {
		int64_t id;
		std::string panel;
		bool ok;
		OBSData result;
		protocol::Error err;
	};
	using Call = std::function<bool(const char *cmd, obs_data_t *params, OBSDataAutoRelease &result, protocol::Error &err)>;

	// Where the FLEXTV sign-in lives (product.json "flextv"); an empty client id means the link is not offered.
	struct Flextv {
		std::string client_id, authorize_url, api_base;
	};

	// test_base: "" for the real service; otherwise every request goes to this loopback address (tests).
	AccountHost(HWND hwnd, UINT message, std::string test_base, Flextv flextv, Call call);
	~AccountHost();

	// true: `result` or `err` is the answer. false: it comes later from drain().
	bool handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result, protocol::Error &err);
	std::vector<Reply> drain(); // UI thread, on `message`
	// The server address of the linked FLEXTV channel ("" when not linked), to know which starts need prepare.
	std::string flextv_server() const;
	// Opens the FLEXTV channel, then runs `cmd` (an output start) and answers `req` with its result. A failed
	// prepare never blocks the start: a hand-typed server and key keep working. false: run `cmd` now instead.
	bool prepare_then(const protocol::Request &req, const std::string &panel);
	// A start waiting for prepare. Asking again for the same one changes nothing; a stop withdraws it.
	bool start_pending(const std::string &cmd, const std::string &id) const;
	void cancel_pending_start() { ++start_epoch_; }
	// Why the last prepare failed, once (the stream was started regardless).
	std::string take_prepare_failure() { return std::exchange(failed_prepare_, std::string()); }
	void stop();

private:
	// What a worker hands back to the UI thread.
	struct Done {
		int64_t id = 0;
		std::string panel;
		OBSData result;
		protocol::Error err;
		std::string preset, server, key; // account.apply: written by the UI thread, never returned
		bool flextv = false;             // the applied server belongs to the FLEXTV link
		std::string next_cmd;            // run by the UI thread after prepare
		uint64_t epoch = 0;              // the start is dropped when a stop came in between
		std::string prepare_failed;      // why the channel could not be opened ("" = opened)
		OBSData next_params;
	};

	void start(std::function<void(Done &)> work, int64_t id, const std::string &panel);
	void connect(Done &done, const std::string &client, const std::string &secret);
	bool access_token(std::string &token, protocol::Error &err) const;
	std::string api(const char *path) const;
	std::string auth_page() const;
	std::string token_url() const;
	void status(obs_data_t *out);
	bool flextv_handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result,
			   protocol::Error &err);
	void flextv_status(obs_data_t *out) const;
	void flextv_connect(Done &done);
	bool flextv_access_token(std::string &token, protocol::Error &err) const;
	// One call with a fresh access token; false with `err` set when it did not answer 200.
	bool flextv_call(const char *method, const char *path, OBSDataAutoRelease &out, protocol::Error &err) const;
	std::string flextv_api(const char *path) const;
	// CHZZK and SOOP (params "platform").
	bool link_handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result, protocol::Error &err);
	void link_status(const std::string &platform, obs_data_t *out);
	std::string link_base(const std::string &platform) const;
	std::string link_redirect(const std::string &platform) const; // the address the user registers
	void link_connect(Done &done, const std::string &platform, const std::string &client, const std::string &secret);
	bool link_access_token(const std::string &platform, std::string &token, protocol::Error &err) const;

	HWND hwnd_;
	UINT message_;
	std::string test_base_;
	Flextv flextv_;
	std::string pending_start_; // "cmd id" while one waits (UI thread only)
	uint64_t start_epoch_ = 0;  // UI thread only
	std::string failed_prepare_; // UI thread only
	Call call_;
	std::thread worker_;
	std::atomic<bool> busy_{false};
	std::atomic<bool> cancel_{false};
	std::mutex mutex_;
	std::vector<Done> done_;
	std::string pending_url_; // the sign-in page while waiting for the browser
};
