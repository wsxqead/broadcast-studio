#include <winsock2.h>
#include <ws2tcpip.h>

#include "whip_relay.hpp"

#include "host_log.hpp"

#include <windows.h>
#include <winhttp.h>

#include <bcrypt.h>

#include <algorithm>
#include <cctype>
#include <vector>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "bcrypt.lib")

namespace {

constexpr size_t kMaxBytes = 1024 * 1024;
constexpr int kMaxRedirects = 3;

std::wstring wide(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

std::string narrow(const std::wstring &w)
{
	const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
	std::string s(static_cast<size_t>(n), '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
	return s;
}

struct Url {
	bool tls = false;
	std::wstring host, path; // path includes the query
	INTERNET_PORT port = 0;
	bool same_origin(const Url &o) const { return tls == o.tls && port == o.port && _wcsicmp(host.c_str(), o.host.c_str()) == 0; }
	std::string text() const
	{
		return (tls ? "https://" : "http://") + narrow(host) + ":" + std::to_string(port) + narrow(path);
	}
};

bool parse(const std::string &text, Url &out)
{
	const std::wstring w = wide(text);
	URL_COMPONENTS c{};
	c.dwStructSize = sizeof(c);
	c.dwHostNameLength = c.dwUrlPathLength = c.dwExtraInfoLength = c.dwUserNameLength = c.dwSchemeLength = static_cast<DWORD>(-1);
	if (!WinHttpCrackUrl(w.c_str(), 0, 0, &c) || !c.dwHostNameLength || c.dwUserNameLength)
		return false;
	out.tls = c.nScheme == INTERNET_SCHEME_HTTPS;
	out.host.assign(c.lpszHostName, c.dwHostNameLength);
	out.path.assign(c.lpszUrlPath, c.dwUrlPathLength);
	out.path.append(c.lpszExtraInfo, c.dwExtraInfoLength);
	if (out.path.empty())
		out.path = L"/";
	out.port = c.nPort;
	return true;
}

// A Location header: absolute, or relative to the address it came from.
bool resolve(const Url &base, const std::string &location, Url &out)
{
	if (location.find("://") != std::string::npos)
		return parse(location, out);
	if (location.rfind("//", 0) == 0)
		return parse((base.tls ? "https:" : "http:") + location, out);
	out = base;
	if (!location.empty() && location[0] == '/') {
		out.path = wide(location);
	} else {
		std::wstring dir = base.path.substr(0, base.path.find(L'?'));
		out.path = dir.substr(0, dir.rfind(L'/') + 1) + wide(location);
	}
	return true;
}

struct Reply {
	DWORD status = 0;
	std::string body, content_type, location;
	std::vector<std::string> links;
};

struct Handle {
	HINTERNET h = nullptr;
	~Handle()
	{
		if (h)
			WinHttpCloseHandle(h);
	}
};

std::string header(HINTERNET request, const wchar_t *name, DWORD *index)
{
	DWORD size = 0;
	WinHttpQueryHeaders(request, WINHTTP_QUERY_CUSTOM, name, nullptr, &size, index);
	if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || !size)
		return "";
	std::wstring value(size / sizeof(wchar_t), L'\0');
	if (!WinHttpQueryHeaders(request, WINHTTP_QUERY_CUSTOM, name, value.data(), &size, index))
		return "";
	value.resize(size / sizeof(wchar_t));
	return narrow(value);
}

// One request, redirects never followed by WinHTTP itself. `token` empty: no Authorization header.
bool send_request(const Url &url, const wchar_t *method, const std::string &body, const std::string &token, Reply &out)
{
	Handle session, connection, request;
	session.h = WinHttpOpen(L"WHIP-relay", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
	if (!session.h)
		return false;
	WinHttpSetTimeouts(session.h, 3000, 3000, 3000, 3000);
	connection.h = WinHttpConnect(session.h, url.host.c_str(), url.port, 0);
	if (!connection.h)
		return false;
	request.h = WinHttpOpenRequest(connection.h, method, url.path.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES,
				       url.tls ? WINHTTP_FLAG_SECURE : 0);
	if (!request.h)
		return false;
	DWORD never = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
	WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &never, sizeof(never));
	std::wstring headers;
	if (!body.empty())
		headers += L"Content-Type: application/sdp\r\n";
	if (!token.empty())
		headers += L"Authorization: Bearer " + wide(token) + L"\r\n";
	const bool sent = WinHttpSendRequest(request.h, headers.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : headers.c_str(),
					     headers.empty() ? 0 : static_cast<DWORD>(-1L),
					     body.empty() ? WINHTTP_NO_REQUEST_DATA : const_cast<char *>(body.data()),
					     static_cast<DWORD>(body.size()), static_cast<DWORD>(body.size()), 0);
	SecureZeroMemory(headers.data(), headers.size() * sizeof(wchar_t));
	if (!sent || !WinHttpReceiveResponse(request.h, nullptr))
		return false;
	DWORD size = sizeof(out.status);
	WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
			    &out.status, &size, WINHTTP_NO_HEADER_INDEX);
	DWORD index = 0;
	out.content_type = header(request.h, L"Content-Type", &index);
	index = 0;
	out.location = header(request.h, L"Location", &index);
	for (DWORD at = 0;;) {
		const std::string link = header(request.h, L"Link", &at);
		if (link.empty())
			break;
		out.links.push_back(link);
	}
	for (const ULONGLONG until = GetTickCount64() + 5000;;) {
		DWORD available = 0, read = 0;
		if (GetTickCount64() > until)
			return false;
		if (!WinHttpQueryDataAvailable(request.h, &available) || !available)
			break;
		if (out.body.size() + available > kMaxBytes)
			return false;
		const size_t old = out.body.size();
		out.body.resize(old + available);
		if (!WinHttpReadData(request.h, out.body.data() + old, available, &read))
			return false;
		out.body.resize(old + read);
	}
	return true;
}

void reply(SOCKET s, const std::string &status, const std::string &headers, const std::string &body)
{
	const std::string out = "HTTP/1.1 " + status + "\r\n" + headers + "Content-Length: " + std::to_string(body.size()) +
				"\r\nConnection: close\r\n\r\n" + body;
	for (size_t sent = 0; sent < out.size();) {
		const int n = send(s, out.data() + sent, static_cast<int>(out.size() - sent), 0);
		if (n <= 0)
			break;
		sent += static_cast<size_t>(n);
	}
}

std::string lower(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

} // namespace

WhipRelay::~WhipRelay()
{
	stop_ = true;
	if (listen_ != ~static_cast<uintptr_t>(0))
		closesocket(static_cast<SOCKET>(listen_)); // accept() returns
	if (thread_.joinable())
		thread_.join();
	if (listen_ != ~static_cast<uintptr_t>(0))
		WSACleanup();
	SecureZeroMemory(token_.data(), token_.size());
}

bool WhipRelay::start(const std::string &endpoint, const std::string &token)
{
	Url url;
	if (!parse(endpoint, url))
		return false;
	for (unsigned char c : token)
		if (c < 0x21 || c > 0x7E)
			return false; // it goes into a header
	endpoint_ = endpoint;
	token_ = token;
	unsigned char random[16];
	if (BCryptGenRandom(nullptr, random, sizeof(random), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
		return false;
	static const char hex[] = "0123456789abcdef";
	path_ = "/";
	for (unsigned char b : random)
		path_ += {hex[b >> 4], hex[b & 15]};

	WSADATA wsa{};
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
		return false;
	const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
	sockaddr_in addr{};
	addr.sin_family = AF_INET;
	inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);
	int len = sizeof(addr);
	if (s == INVALID_SOCKET || bind(s, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) != 0 || listen(s, 4) != 0 ||
	    getsockname(s, reinterpret_cast<sockaddr *>(&addr), &len) != 0) {
		if (s != INVALID_SOCKET)
			closesocket(s);
		WSACleanup();
		return false;
	}
	listen_ = static_cast<uintptr_t>(s);
	url_ = "http://127.0.0.1:" + std::to_string(ntohs(addr.sin_port)) + path_;
	thread_ = std::thread([this] { run(); });
	return true;
}

void WhipRelay::run()
{
	while (!stop_) {
		const SOCKET client = accept(static_cast<SOCKET>(listen_), nullptr, nullptr);
		if (client == INVALID_SOCKET)
			break;
		const DWORD timeout = 3000;
		setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&timeout), sizeof(timeout));
		serve(static_cast<uintptr_t>(client));
		closesocket(client);
	}
}

void WhipRelay::serve(uintptr_t client)
{
	const SOCKET s = static_cast<SOCKET>(client);
	std::string in;
	size_t head = std::string::npos, length = 0;
	bool continued = false;
	const ULONGLONG deadline = GetTickCount64() + 7000; // the plugin gives up after 8 s
	while (head == std::string::npos || in.size() < head + 4 + length) {
		char buffer[4096];
		const int n = recv(s, buffer, sizeof(buffer), 0);
		if (n <= 0 || in.size() + n > kMaxBytes || stop_ || GetTickCount64() > deadline)
			return;
		in.append(buffer, static_cast<size_t>(n));
		if (head == std::string::npos && (head = in.find("\r\n\r\n")) != std::string::npos) {
			const std::string headers = lower(in.substr(0, head));
			const size_t at = headers.find("content-length:");
			length = at == std::string::npos ? 0 : std::strtoul(headers.c_str() + at + 15, nullptr, 10);
			if (length > kMaxBytes)
				return;
			if (!continued && headers.find("expect: 100-continue") != std::string::npos) {
				const char ok[] = "HTTP/1.1 100 Continue\r\n\r\n";
				send(s, ok, sizeof(ok) - 1, 0);
				continued = true;
			}
		}
	}
	const std::string line = in.substr(0, in.find("\r\n"));
	const std::string body = in.substr(head + 4, length);
	const bool post = line.rfind("POST " + path_ + " ", 0) == 0;
	const bool remove = line.rfind("DELETE " + path_ + "/resource ", 0) == 0;
	Url endpoint;
	if ((!post && !remove) || !parse(endpoint_, endpoint)) {
		reply(s, "404 Not Found", "", "");
		return;
	}
	if (remove) {
		Url resource;
		Reply answer;
		// Another origin than the typed one gets the request, never the token.
		if (!resource_.empty() && parse(resource_, resource) &&
		    send_request(resource, L"DELETE", "", resource.same_origin(endpoint) ? token_ : "", answer))
			reply(s, std::to_string(answer.status) + " OK", "", "");
		else
			reply(s, "502 Bad Gateway", "", "");
		return;
	}
	Url target = endpoint;
	for (int hop = 0; hop <= kMaxRedirects && !stop_ && GetTickCount64() < deadline; ++hop) {
		Reply answer;
		if (!send_request(target, L"POST", body, token_, answer)) {
			host_log::error("whip: the server could not be reached");
			break;
		}
		if (answer.status == 301 || answer.status == 302 || answer.status == 307 || answer.status == 308) {
			Url next;
			if (!resolve(target, answer.location, next) || !next.same_origin(endpoint)) {
				host_log::error("whip: a redirect to another server was refused (the token stays with the typed address)");
				break;
			}
			target = next;
			continue;
		}
		std::string headers;
		if (!answer.content_type.empty())
			headers += "Content-Type: " + answer.content_type + "\r\n";
		for (const auto &link : answer.links)
			headers += "Link: " + link + "\r\n";
		Url resource;
		if (answer.status == 201 && !answer.location.empty() && resolve(target, answer.location, resource)) {
			resource_ = resource.text();
			headers += "Location: " + url_ + "/resource\r\n";
		}
		reply(s, std::to_string(answer.status) + " Relay", headers, answer.body);
		return;
	}
	reply(s, "502 Bad Gateway", "", "");
}
