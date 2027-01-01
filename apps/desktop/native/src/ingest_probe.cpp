#include <winsock2.h>
#include <ws2tcpip.h>

#include "ingest_probe.hpp"

#include <algorithm>

namespace {

constexpr int kConnectMs = 2000;

// "rtmp://host[:port]/app" -> host, port
bool split(const std::string &url, std::string &host, std::string &port)
{
	const size_t from = url.find("://");
	if (from == std::string::npos)
		return false;
	std::string authority = url.substr(from + 3, url.find('/', from + 3) - from - 3);
	const size_t colon = authority.rfind(':');
	port = colon == std::string::npos ? "1935" : authority.substr(colon + 1);
	host = authority.substr(0, colon);
	return !host.empty() && !port.empty();
}

int connect_ms(const std::string &url, const std::atomic<bool> &cancel)
{
	std::string host, port;
	addrinfo hints{}, *found = nullptr;
	hints.ai_socktype = SOCK_STREAM;
	if (!split(url, host, port) || getaddrinfo(host.c_str(), port.c_str(), &hints, &found) != 0 || !found)
		return -1;
	int ms = -1;
	const SOCKET s = socket(found->ai_family, found->ai_socktype, found->ai_protocol);
	u_long nonblocking = 1;
	if (s != INVALID_SOCKET && ioctlsocket(s, FIONBIO, &nonblocking) == 0) {
		const ULONGLONG begun = GetTickCount64();
		connect(s, found->ai_addr, static_cast<int>(found->ai_addrlen));
		while (!cancel && GetTickCount64() - begun < kConnectMs) {
			fd_set ready, failed;
			FD_ZERO(&ready);
			FD_ZERO(&failed);
			FD_SET(s, &ready);
			FD_SET(s, &failed);
			timeval slice{0, 20000};
			if (select(0, nullptr, &ready, &failed, &slice) <= 0)
				continue;
			if (FD_ISSET(s, &ready))
				ms = static_cast<int>(GetTickCount64() - begun);
			break;
		}
	}
	if (s != INVALID_SOCKET)
		closesocket(s);
	freeaddrinfo(found);
	return ms;
}

} // namespace

void IngestProbe::start(std::vector<IngestServer> servers, DoneFn done)
{
	abort();
	servers_ = std::move(servers);
	done_ = std::move(done);
	cancel_ = false;
	finished_ = false;
	worker_ = std::thread([this] {
		WSADATA wsa;
		if (WSAStartup(MAKEWORD(2, 2), &wsa) == 0) {
			for (IngestServer &server : servers_) { // one at a time
				if (cancel_)
					break;
				server.ms = connect_ms(server.url, cancel_);
			}
			WSACleanup();
		}
		finished_ = true;
	});
}

void IngestProbe::tick()
{
	if (!active() || !finished_)
		return;
	worker_.join();
	DoneFn done = std::move(done_);
	done_ = nullptr;
	// Answering servers first, quickest first.
	std::stable_sort(servers_.begin(), servers_.end(), [](const IngestServer &a, const IngestServer &b) {
		return (a.ms < 0 ? INT_MAX : a.ms) < (b.ms < 0 ? INT_MAX : b.ms);
	});
	done(servers_);
}

void IngestProbe::abort()
{
	cancel_ = true;
	if (worker_.joinable())
		worker_.join();
	done_ = nullptr;
}
