#pragma once

// WHIP signalling relay. The WHIP output plugin follows any redirect and sends the bearer token
// along (CURLOPT_UNRESTRICTED_AUTH), so it never gets the token: it talks to this relay on
// 127.0.0.1, which adds the token itself and only ever sends it to the origin of the address the
// user typed. A redirect to another origin is refused. Signalling only (the offer, the answer and
// the final DELETE); media goes straight to the server as before.

#include <atomic>
#include <string>
#include <thread>

class WhipRelay {
public:
	WhipRelay() = default;
	~WhipRelay();
	WhipRelay(const WhipRelay &) = delete;
	WhipRelay &operator=(const WhipRelay &) = delete;

	// false: the address is not usable or no local port could be opened.
	bool start(const std::string &endpoint, const std::string &token);
	// The address to give to the output (a random path, so other programs cannot use it).
	const std::string &url() const { return url_; }

private:
	void run();
	void serve(uintptr_t client);

	std::string endpoint_, token_, path_, url_;
	std::string resource_; // the server's resource URL of the running session
	uintptr_t listen_ = ~static_cast<uintptr_t>(0);
	std::atomic<bool> stop_{false};
	std::thread thread_;
};
