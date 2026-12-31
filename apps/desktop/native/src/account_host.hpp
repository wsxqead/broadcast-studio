#pragma once

// Platform account link (OUT-04), YouTube first: OAuth 2.0 for installed programs (system browser, PKCE, a
// listener on this computer only). The user brings their own Google Cloud "desktop app" client. Client id and
// secret, the refresh token and the stream key stay in the Windows Credential Manager; none goes to the page or
// to a log. Nothing is sent unless the user presses a button.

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

	// test_base: "" for the real service; otherwise every request goes to this loopback address (tests).
	AccountHost(HWND hwnd, UINT message, std::string test_base, Call call);
	~AccountHost();

	// true: `result` or `err` is the answer. false: it comes later from drain().
	bool handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result, protocol::Error &err);
	std::vector<Reply> drain(); // UI thread, on `message`
	void stop();

private:
	// What a worker hands back to the UI thread.
	struct Done {
		int64_t id = 0;
		std::string panel;
		OBSData result;
		protocol::Error err;
		std::string preset, server, key; // account.apply: written by the UI thread, never returned
	};

	void start(std::function<void(Done &)> work, int64_t id, const std::string &panel);
	void connect(Done &done, const std::string &client, const std::string &secret);
	bool access_token(std::string &token, protocol::Error &err) const;
	std::string api(const char *path) const;
	std::string auth_page() const;
	std::string token_url() const;
	void status(obs_data_t *out);

	HWND hwnd_;
	UINT message_;
	std::string test_base_;
	Call call_;
	std::thread worker_;
	std::atomic<bool> busy_{false};
	std::atomic<bool> cancel_{false};
	std::mutex mutex_;
	std::vector<Done> done_;
	std::string pending_url_; // the sign-in page while waiting for the browser
};
