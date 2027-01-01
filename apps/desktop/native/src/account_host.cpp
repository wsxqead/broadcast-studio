#include <winsock2.h>
#include <ws2tcpip.h>

#include "account_host.hpp"

#include "credential_store.hpp"
#include "host_log.hpp"

#include <bcrypt.h>
#include <shellapi.h>
#include <winhttp.h>

#include <algorithm>
#include <cctype>

namespace {

constexpr const char *kClientId = "account:youtube:client-id";
constexpr const char *kClientSecret = "account:youtube:client-secret";
constexpr const char *kRefresh = "account:youtube:refresh-token";
constexpr const char *kScope = "https://www.googleapis.com/auth/youtube";
constexpr size_t kMaxReply = 1 << 20;
constexpr DWORD kSignInMs = 180000;
constexpr const char *kFlextvRefresh = "account:flextv:refresh-token";
constexpr const char *kFlextvServer = "account:flextv:server"; // not secret; kept with the link it belongs to
// The callbacks registered for the FLEXTV client; the service compares them exactly.
constexpr unsigned short kFlextvPorts[] = {47613, 47614, 47615};
// CHZZK and SOOP compare the registered callback exactly, so each has one fixed port.
constexpr unsigned short kChzzkPort = 47621, kSoopPort = 47622;

std::wstring widen(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

std::string url_encode(const std::string &s)
{
	static const char *hex = "0123456789ABCDEF";
	std::string out;
	for (const unsigned char c : s)
		if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~')
			out += static_cast<char>(c);
		else
			out += {'%', hex[c >> 4], hex[c & 15]};
	return out;
}

std::string url_decode(const std::string &s)
{
	std::string out;
	for (size_t i = 0; i < s.size(); ++i)
		if (s[i] == '%' && i + 2 < s.size() && std::isxdigit(static_cast<unsigned char>(s[i + 1])) &&
		    std::isxdigit(static_cast<unsigned char>(s[i + 2]))) {
			out += static_cast<char>(std::stoi(s.substr(i + 1, 2), nullptr, 16));
			i += 2;
		} else {
			out += s[i] == '+' ? ' ' : s[i];
		}
	return out;
}

std::string link_name(const std::string &platform, const char *what)
{
	return "account:" + platform + ":" + what;
}

// CHZZK wraps its answers in "content".
OBSDataAutoRelease content_of(const std::string &reply)
{
	OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
	if (d && obs_data_has_user_value(d, "content"))
		return obs_data_get_obj(d, "content");
	return d;
}

std::string form(std::initializer_list<std::pair<const char *, std::string>> fields)
{
	std::string out;
	for (const auto &[key, value] : fields)
		out += std::string(out.empty() ? "" : "&") + key + "=" + url_encode(value);
	return out;
}

std::string json(std::initializer_list<std::pair<const char *, std::string>> fields)
{
	OBSDataAutoRelease d = obs_data_create();
	for (const auto &[key, value] : fields)
		obs_data_set_string(d, key, value.c_str());
	return obs_data_get_json(d);
}

std::string base64url(const unsigned char *data, size_t n)
{
	static const char *abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	std::string out;
	for (size_t i = 0; i < n; i += 3) {
		const unsigned v = data[i] << 16 | (i + 1 < n ? data[i + 1] << 8 : 0) | (i + 2 < n ? data[i + 2] : 0);
		const size_t chars = n - i >= 3 ? 4 : n - i + 1;
		for (size_t k = 0; k < chars; ++k)
			out += abc[v >> (18 - 6 * k) & 63];
	}
	return out;
}

std::string random_text()
{
	unsigned char bytes[32] = {};
	if (BCryptGenRandom(nullptr, bytes, sizeof bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
		return "";
	return base64url(bytes, sizeof bytes);
}

std::string sha256_url(const std::string &text)
{
	unsigned char hash[32] = {};
	if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0, reinterpret_cast<PUCHAR>(const_cast<char *>(text.data())),
		       static_cast<ULONG>(text.size()), hash, sizeof hash) != 0)
		return "";
	return base64url(hash, sizeof hash);
}

struct Handle {
	HINTERNET h = nullptr;
	~Handle()
	{
		if (h)
			WinHttpCloseHandle(h);
	}
};

// status 0 = not reached. Redirects are not followed, so a token never travels to another host.
DWORD http(const char *method, const std::string &url, const std::string &bearer, const char *content_type, const std::string &body,
	   std::string &reply)
{
	const std::wstring wurl = widen(url);
	URL_COMPONENTSW uc{};
	uc.dwStructSize = sizeof uc;
	wchar_t host[256] = {}, path[2048] = {}, extra[2048] = {};
	uc.lpszHostName = host;
	uc.dwHostNameLength = 256;
	uc.lpszUrlPath = path;
	uc.dwUrlPathLength = 2048;
	uc.lpszExtraInfo = extra;
	uc.dwExtraInfoLength = 2048;
	if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc))
		return 0;
	const bool secure = uc.nScheme == INTERNET_SCHEME_HTTPS;
	if (!secure && std::wstring(host) != L"127.0.0.1")
		return 0; // plain http only to this computer (tests)
	Handle session, conn, req;
	session.h = WinHttpOpen(L"Onframe/1", secure ? WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY : WINHTTP_ACCESS_TYPE_NO_PROXY, nullptr,
				nullptr, 0);
	if (!session.h)
		return 0;
	WinHttpSetTimeouts(session.h, 5000, 5000, 10000, 10000);
	conn.h = WinHttpConnect(session.h, host, uc.nPort, 0);
	if (!conn.h)
		return 0;
	req.h = WinHttpOpenRequest(conn.h, widen(method).c_str(), (std::wstring(path) + extra).c_str(), nullptr, WINHTTP_NO_REFERER,
				   WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0);
	if (!req.h)
		return 0;
	DWORD disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
	WinHttpSetOption(req.h, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof disable);
	std::wstring headers = L"Content-Type: " + widen(content_type);
	if (!bearer.empty())
		headers += L"\r\nAuthorization: Bearer " + widen(bearer);
	if (!WinHttpSendRequest(req.h, headers.c_str(), static_cast<DWORD>(headers.size()),
				body.empty() ? nullptr : const_cast<char *>(body.data()), static_cast<DWORD>(body.size()),
				static_cast<DWORD>(body.size()), 0) ||
	    !WinHttpReceiveResponse(req.h, nullptr))
		return 0;
	DWORD code = 0, size = sizeof code;
	WinHttpQueryHeaders(req.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &code, &size, nullptr);
	for (;;) {
		DWORD available = 0, got = 0;
		if (!WinHttpQueryDataAvailable(req.h, &available) || available == 0 || reply.size() + available > kMaxReply)
			break;
		const size_t at = reply.size();
		reply.resize(at + available);
		if (!WinHttpReadData(req.h, reply.data() + at, available, &got))
			got = 0;
		reply.resize(at + got);
	}
	return code;
}

// Serves the loopback listener until the browser returns with our state, the wait ends or it is cancelled.
bool wait_for_code(SOCKET listener, const std::string &state, const std::atomic<bool> &cancel, std::string &code,
		   const std::string &secret_path = "")
{
	bool answered = false;
	const ULONGLONG until = GetTickCount64() + kSignInMs;
	while (!answered && !cancel && GetTickCount64() < until) {
		fd_set set;
		FD_ZERO(&set);
		FD_SET(listener, &set);
		timeval wait{0, 200000};
		if (select(0, &set, nullptr, nullptr, &wait) <= 0)
			continue;
		const SOCKET peer = accept(listener, nullptr, nullptr);
		if (peer == INVALID_SOCKET)
			continue;
		const DWORD timeout = 2000;
		setsockopt(peer, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&timeout), sizeof timeout);
		std::string request(8192, '\0');
		const int got = recv(peer, request.data(), static_cast<int>(request.size()), 0);
		request.resize(got > 0 ? got : 0);
		const size_t q = request.find('?'), end = request.find(' ', q == std::string::npos ? 0 : q);
		std::string got_code, got_state;
		if (request.rfind("GET /", 0) == 0 && q != std::string::npos && end != std::string::npos) {
			const std::string query = request.substr(q + 1, end - q - 1);
			for (size_t from = 0; from < query.size();) {
				const size_t amp = std::min(query.find('&', from), query.size());
				const std::string pair = query.substr(from, amp - from);
				if (pair.rfind("code=", 0) == 0)
					got_code = url_decode(pair.substr(5));
				else if (pair.rfind("state=", 0) == 0)
					got_state = url_decode(pair.substr(6));
				from = amp + 1;
			}
		}
		// Anything without our own state (another program, a favicon) is ignored.
		const bool ours = secret_path.empty() ? got_state == state
						      : !got_code.empty() && request.rfind("GET " + secret_path + "?", 0) == 0;
		const std::string page = ours ? "<!doctype html><meta charset=utf-8><p>Onframe: you can close this window.</p>" : "";
		const std::string response = std::string(ours ? "HTTP/1.1 200 OK" : "HTTP/1.1 404 Not Found") +
					     "\r\nContent-Type: text/html\r\nConnection: close\r\nContent-Length: " + std::to_string(page.size()) +
					     "\r\n\r\n" + page;
		send(peer, response.data(), static_cast<int>(response.size()), 0);
		shutdown(peer, SD_SEND);
		closesocket(peer);
		if (ours) {
			answered = true;
			code = got_code;
		}
	}
	return answered;
}

protocol::Error service_error(DWORD status)
{
	if (status == 0)
		return {"rejected", "account_unreachable|"};
	if (status == 401)
		return {"rejected", "account_signin|"};
	return {"rejected", "account_refused|" + std::to_string(status)};
}

} // namespace

AccountHost::AccountHost(HWND hwnd, UINT message, std::string test_base, Flextv flextv, Call call)
	: hwnd_(hwnd), message_(message), test_base_(std::move(test_base)), flextv_(std::move(flextv)), call_(std::move(call))
{
	// Only this computer may stand in for the service.
	if (test_base_.rfind("http://127.0.0.1:", 0) != 0)
		test_base_.clear();
	if (!test_base_.empty()) // the stand-in serves FLEXTV too
		flextv_ = {"onframe-dev", test_base_ + "/partner/oauth/signin", test_base_};
}

AccountHost::~AccountHost()
{
	stop();
}

void AccountHost::stop()
{
	cancel_ = true;
	if (worker_.joinable())
		worker_.join();
}

std::string AccountHost::api(const char *path) const
{
	return (test_base_.empty() ? std::string("https://www.googleapis.com/youtube/v3") : test_base_ + "/youtube/v3") + path;
}

std::string AccountHost::auth_page() const
{
	return test_base_.empty() ? "https://accounts.google.com/o/oauth2/v2/auth" : test_base_ + "/auth";
}

std::string AccountHost::token_url() const
{
	return test_base_.empty() ? "https://oauth2.googleapis.com/token" : test_base_ + "/token";
}

void AccountHost::status(obs_data_t *out)
{
	obs_data_set_bool(out, "hasClient", credential_store::exists(kClientId) && credential_store::exists(kClientSecret));
	obs_data_set_bool(out, "connected", credential_store::exists(kRefresh));
	obs_data_set_bool(out, "busy", busy_);
	if (!test_base_.empty()) { // the test stands in for the browser
		std::lock_guard<std::mutex> lock(mutex_);
		obs_data_set_string(out, "pendingUrl", pending_url_.c_str());
	}
}

void AccountHost::start(std::function<void(Done &)> work, int64_t id, const std::string &panel)
{
	if (worker_.joinable())
		worker_.join(); // the previous one has finished (busy_ was false)
	busy_ = true;
	cancel_ = false;
	worker_ = std::thread([this, work = std::move(work), id, panel] {
		Done done;
		done.id = id;
		done.panel = panel;
		work(done);
		{
			std::lock_guard<std::mutex> lock(mutex_);
			pending_url_.clear();
			done_.push_back(std::move(done));
		}
		busy_ = false;
		PostMessageW(hwnd_, message_, 0, 0);
	});
}

bool AccountHost::access_token(std::string &token, protocol::Error &err) const
{
	std::string client, secret, refresh;
	if (!credential_store::get(kClientId, client) || !credential_store::get(kClientSecret, secret) ||
	    !credential_store::get(kRefresh, refresh)) {
		err = {"rejected", "account_signin|"};
		return false;
	}
	std::string reply;
	const DWORD status = http("POST", token_url(), "", "application/x-www-form-urlencoded",
				  "client_id=" + url_encode(client) + "&client_secret=" + url_encode(secret) +
					  "&refresh_token=" + url_encode(refresh) + "&grant_type=refresh_token",
				  reply);
	OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
	token = d ? obs_data_get_string(d, "access_token") : "";
	if (status != 200 || token.empty()) {
		// 400 here means the grant was withdrawn or has expired: sign in again.
		err = status == 400 ? protocol::Error{"rejected", "account_signin|"} : service_error(status);
		return false;
	}
	return true;
}

// Waits for the browser to come back to 127.0.0.1 with the code, then trades it for the tokens.
void AccountHost::connect(Done &done, const std::string &client, const std::string &secret)
{
	const std::string verifier = random_text(), state = random_text(), challenge = sha256_url(verifier);
	const auto failed = [&](const char *why) { done.err = {"rejected", why}; };
	if (verifier.empty() || state.empty() || challenge.empty())
		return failed("account_failed|random");
	WSADATA wsa{};
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
		return failed("account_failed|network");
	const SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
	sockaddr_in at{};
	at.sin_family = AF_INET;
	at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	int length = sizeof at;
	if (listener == INVALID_SOCKET || bind(listener, reinterpret_cast<sockaddr *>(&at), sizeof at) != 0 || listen(listener, 4) != 0 ||
	    getsockname(listener, reinterpret_cast<sockaddr *>(&at), &length) != 0) {
		if (listener != INVALID_SOCKET)
			closesocket(listener);
		WSACleanup();
		return failed("account_failed|listen");
	}
	const std::string redirect = "http://127.0.0.1:" + std::to_string(ntohs(at.sin_port));
	const std::string url = auth_page() + "?response_type=code&client_id=" + url_encode(client) + "&redirect_uri=" + url_encode(redirect) +
				"&scope=" + url_encode(kScope) + "&code_challenge=" + challenge + "&code_challenge_method=S256&state=" + state +
				"&access_type=offline&prompt=consent";
	if (test_base_.empty()) {
		ShellExecuteW(nullptr, L"open", widen(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
	} else {
		std::lock_guard<std::mutex> lock(mutex_);
		pending_url_ = url;
	}
	std::string code;
	const bool answered = wait_for_code(listener, state, cancel_, code);
	closesocket(listener);
	WSACleanup();
	if (cancel_)
		return failed("cancelled|");
	if (code.empty())
		return failed(answered ? "account_denied|" : "account_timeout|");
	std::string reply;
	const DWORD status = http("POST", token_url(), "", "application/x-www-form-urlencoded",
				  "client_id=" + url_encode(client) + "&client_secret=" + url_encode(secret) + "&code=" + url_encode(code) +
					  "&code_verifier=" + verifier + "&redirect_uri=" + url_encode(redirect) + "&grant_type=authorization_code",
				  reply);
	OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
	const std::string refresh = d ? obs_data_get_string(d, "refresh_token") : "";
	std::string error;
	if (status != 200 || refresh.empty()) {
		done.err = service_error(status);
		return;
	}
	if (!credential_store::set(kRefresh, refresh, error, "YouTube account")) {
		done.err = {"rejected", "credential|" + error};
		return;
	}
	host_log::info("account: youtube connected");
	OBSDataAutoRelease result = obs_data_create();
	obs_data_set_bool(result, "connected", true);
	done.result = result.Get();
}

bool AccountHost::handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	const auto answer_status = [&]() {
		result = obs_data_create();
		status(result);
		return true;
	};
	const auto refuse = [&](const char *code, const std::string &message) {
		err = {code, message};
		return true;
	};
	// A text that may be empty (protocol::get_string asks for a value).
	const auto optional = [&](const char *key, std::string &out, size_t max) {
		out = obs_data_get_string(req.params, key);
		if (obs_data_has_user_value(req.params, key) && out.size() <= max)
			return true;
		err = {"invalid_params", std::string(key) + " must be a string of at most " + std::to_string(max)};
		return false;
	};
	if (c.rfind("account.flextv", 0) == 0)
		return flextv_handle(req, panel, result, err);
	if (c.rfind("account.link", 0) == 0)
		return link_handle(req, panel, result, err);
	if (c == "account.get")
		return answer_status();
	if (c == "account.cancel") {
		cancel_ = true;
		return answer_status();
	}
	if (busy_)
		return refuse("rejected", "account_busy|");
	if (c == "account.setClient") {
		std::string id, secret, error;
		if (!optional("clientId", id, 256) || !optional("clientSecret", secret, 256))
			return true;
		const auto clean = [](const std::string &s) {
			return std::all_of(s.begin(), s.end(), [](unsigned char ch) { return ch > 0x20 && ch < 0x7F; });
		};
		if (!clean(id) || !clean(secret))
			return refuse("invalid_params", "invalid|client");
		// Another client cannot use the old grant.
		credential_store::remove(kRefresh);
		if (id.empty() || secret.empty()) {
			credential_store::remove(kClientId);
			credential_store::remove(kClientSecret);
		} else if (!credential_store::set(kClientId, id, error, "YouTube OAuth client") ||
			   !credential_store::set(kClientSecret, secret, error, "YouTube OAuth client")) {
			return refuse("rejected", "credential|" + error);
		}
		return answer_status();
	}
	if (c == "account.disconnect") {
		std::string refresh;
		if (credential_store::get(kRefresh, refresh)) {
			credential_store::remove(kRefresh);
			// Also withdraw the grant at the service; the stored copy is already gone either way.
			const std::string url = test_base_.empty() ? "https://oauth2.googleapis.com/revoke" : test_base_ + "/revoke";
			start(
				[url, refresh](Done &done) {
					std::string reply;
					const DWORD status = http("POST", url, "", "application/x-www-form-urlencoded", "token=" + url_encode(refresh), reply);
					OBSDataAutoRelease r = obs_data_create();
					obs_data_set_bool(r, "revoked", status == 200);
					done.result = r.Get();
				},
				req.id, panel);
			return false;
		}
		return answer_status();
	}
	if (c == "account.connect") {
		std::string id, secret;
		if (!credential_store::get(kClientId, id) || !credential_store::get(kClientSecret, secret))
			return refuse("rejected", "account_no_client|");
		start([this, id, secret](Done &done) { connect(done, id, secret); }, req.id, panel);
		return false;
	}
	if (c == "account.broadcasts") {
		start(
			[this](Done &done) {
				std::string token, reply;
				if (!access_token(token, done.err))
					return;
				const DWORD status = http("GET", api("/liveBroadcasts?part=snippet,status&mine=true&maxResults=25"), token,
							  "application/json", "", reply);
				OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
				if (status != 200 || !d) {
					done.err = service_error(status);
					return;
				}
				OBSDataAutoRelease out = obs_data_create();
				OBSDataArrayAutoRelease rows = obs_data_array_create();
				OBSDataArrayAutoRelease items = obs_data_get_array(d, "items");
				for (size_t i = 0; i < obs_data_array_count(items); ++i) {
					OBSDataAutoRelease item = obs_data_array_item(items, i);
					OBSDataAutoRelease snippet = obs_data_get_obj(item, "snippet"), state = obs_data_get_obj(item, "status");
					const std::string life = state ? obs_data_get_string(state, "lifeCycleStatus") : "";
					if (!snippet || life == "complete" || life == "revoked")
						continue;
					OBSDataAutoRelease row = obs_data_create();
					obs_data_set_string(row, "id", obs_data_get_string(item, "id"));
					obs_data_set_string(row, "title", obs_data_get_string(snippet, "title"));
					obs_data_set_string(row, "description", obs_data_get_string(snippet, "description"));
					obs_data_set_string(row, "scheduledStartTime", obs_data_get_string(snippet, "scheduledStartTime"));
					obs_data_set_string(row, "status", life.c_str());
					obs_data_array_push_back(rows, row);
				}
				obs_data_set_array(out, "broadcasts", rows);
				done.result = out.Get();
			},
			req.id, panel);
		return false;
	}
	if (c == "account.setBroadcast") {
		std::string id, title, description, when;
		if (!protocol::get_string(req.params, "broadcastId", id, err, 128) || !protocol::get_string(req.params, "title", title, err, 400) ||
		    !optional("description", description, 20000) || !optional("scheduledStartTime", when, 64))
			return true;
		if (id.empty() || title.empty())
			return refuse("invalid_params", "invalid|title");
		start(
			[this, id, title, description, when](Done &done) {
				std::string token, reply;
				if (!access_token(token, done.err))
					return;
				// The service replaces the whole snippet: the description and start time go back with the title.
				OBSDataAutoRelease body = obs_data_create(), snippet = obs_data_create();
				obs_data_set_string(snippet, "title", title.c_str());
				obs_data_set_string(snippet, "description", description.c_str());
				if (!when.empty())
					obs_data_set_string(snippet, "scheduledStartTime", when.c_str());
				obs_data_set_string(body, "id", id.c_str());
				obs_data_set_obj(body, "snippet", snippet);
				const DWORD status = http("PUT", api("/liveBroadcasts?part=snippet"), token, "application/json",
							  obs_data_get_json(body), reply);
				if (status != 200) {
					done.err = service_error(status);
					return;
				}
				OBSDataAutoRelease out = obs_data_create();
				obs_data_set_bool(out, "saved", true);
				done.result = out.Get();
			},
			req.id, panel);
		return false;
	}
	if (c == "account.apply") {
		std::string preset;
		if (!protocol::get_string(req.params, "presetId", preset, err, 128))
			return true;
		start(
			[this, preset](Done &done) {
				std::string token, reply;
				if (!access_token(token, done.err))
					return;
				const DWORD status = http("GET", api("/liveStreams?part=snippet,cdn&mine=true&maxResults=25"), token,
							  "application/json", "", reply);
				OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
				if (status != 200 || !d) {
					done.err = service_error(status);
					return;
				}
				OBSDataArrayAutoRelease items = obs_data_get_array(d, "items");
				for (size_t i = 0; i < obs_data_array_count(items) && done.key.empty(); ++i) {
					OBSDataAutoRelease item = obs_data_array_item(items, i);
					OBSDataAutoRelease cdn = obs_data_get_obj(item, "cdn");
					OBSDataAutoRelease info = cdn ? obs_data_get_obj(cdn, "ingestionInfo") : nullptr;
					if (!info || std::string(obs_data_get_string(cdn, "ingestionType")) != "rtmp")
						continue;
					done.server = obs_data_get_string(info, "rtmpsIngestionAddress");
					done.key = obs_data_get_string(info, "streamName");
				}
				if (done.server.rfind("rtmps://", 0) != 0 || done.key.empty()) {
					done.key.clear();
					done.err = {"rejected", "account_no_stream|"};
					return;
				}
				done.preset = preset;
			},
			req.id, panel);
		return false;
	}
	err = {"unknown_command", c};
	return true;
}

std::vector<AccountHost::Reply> AccountHost::drain()
{
	std::vector<Done> ready;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		ready.swap(done_);
	}
	std::vector<Reply> out;
	for (Done &d : ready) {
		if (!d.preset.empty()) {
			// The same checks as the program's own screens: the server through config.update, the key through secret.set.
			OBSDataAutoRelease all, none = obs_data_create(), update = obs_data_create(), secret = obs_data_create(), r1, r2;
			protocol::Error e;
			OBSDataAutoRelease doc;
			if (call_("config.list", none, all, e)) {
				OBSDataAutoRelease kinds = obs_data_get_obj(all, "items");
				OBSDataArrayAutoRelease presets = obs_data_get_array(kinds, "streamPreset");
				for (size_t i = 0; i < obs_data_array_count(presets); ++i) {
					OBSDataAutoRelease p = obs_data_array_item(presets, i);
					if (d.preset == obs_data_get_string(p, "id"))
						doc = p.Get(), obs_data_addref(p);
				}
			}
			OBSDataAutoRelease service = doc ? obs_data_get_obj(doc, "service") : nullptr;
			OBSDataAutoRelease settings = service ? obs_data_get_obj(service, "settings") : nullptr;
			if (!settings) {
				d.err = {"not_found", "not_found|streamPreset"};
			} else {
				if (!d.server.empty())
					obs_data_set_string(settings, "server", d.server.c_str());
				OBSDataAutoRelease data = obs_data_create();
				obs_data_set_obj(data, "service", service);
				obs_data_set_string(update, "kind", "streamPreset");
				obs_data_set_string(update, "id", d.preset.c_str());
				obs_data_set_obj(update, "data", data);
				obs_data_set_string(secret, "presetId", d.preset.c_str());
				obs_data_set_string(secret, "value", d.key.c_str());
				if ((!d.server.empty() && !call_("config.update", update, r1, e)) || !call_("secret.set", secret, r2, e)) {
					d.err = e;
				} else {
					OBSDataAutoRelease result = obs_data_create();
					obs_data_set_string(result, "server", d.server.c_str());
					d.result = result.Get();
				}
			}
			SecureZeroMemory(d.key.data(), d.key.size());
			std::string ignored;
			if (d.flextv && d.err.code.empty())
				credential_store::set(kFlextvServer, d.server, ignored, "FLEXTV account");
		}
		if (!d.next_cmd.empty()) {
			pending_start_.clear();
			OBSDataAutoRelease result;
			protocol::Error e;
			if (d.epoch != start_epoch_) {
				d.err = {"rejected", "account_flextv_start_cancelled|"};
			} else {
				// Sent anyway (a hand-typed server and key keep working), but the user is told.
				if (!d.prepare_failed.empty())
					failed_prepare_ = d.prepare_failed;
				if (call_(d.next_cmd.c_str(), d.next_params, result, e))
					d.result = result.Get();
				else
					d.err = e;
			}
		}
		const bool ok = d.err.code.empty();
		out.push_back({d.id, d.panel, ok, d.result, d.err});
	}
	return out;
}

std::string AccountHost::flextv_api(const char *path) const
{
	return flextv_.api_base + "/api/openapi" + path;
}

std::string AccountHost::flextv_server() const
{
	std::string server;
	if (!credential_store::exists(kFlextvRefresh) || !credential_store::get(kFlextvServer, server))
		return "";
	return server;
}

void AccountHost::flextv_status(obs_data_t *out) const
{
	obs_data_set_bool(out, "available", !flextv_.client_id.empty());
	obs_data_set_bool(out, "connected", credential_store::exists(kFlextvRefresh));
	obs_data_set_bool(out, "busy", busy_);
	if (!test_base_.empty()) {
		std::lock_guard<std::mutex> lock(const_cast<std::mutex &>(mutex_));
		obs_data_set_string(out, "pendingUrl", pending_url_.c_str());
	}
}

// The service replaces the refresh token on every use: the new one is stored before anything else happens.
bool AccountHost::flextv_access_token(std::string &token, protocol::Error &err) const
{
	std::string refresh, error;
	if (flextv_.client_id.empty() || !credential_store::get(kFlextvRefresh, refresh)) {
		err = {"rejected", "account_signin|"};
		return false;
	}
	OBSDataAutoRelease body = obs_data_create();
	obs_data_set_string(body, "grant_type", "refresh_token");
	obs_data_set_string(body, "client_id", flextv_.client_id.c_str());
	obs_data_set_string(body, "refresh_token", refresh.c_str());
	std::string reply;
	const DWORD status = http("POST", flextv_api("/auth/token"), "", "application/json", obs_data_get_json(body), reply);
	OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
	token = d ? obs_data_get_string(d, "access_token") : "";
	const std::string next = d ? obs_data_get_string(d, "refresh_token") : "";
	if (status == 400) {
		// Withdrawn, expired or the member is blocked: the link is over.
		credential_store::remove(kFlextvRefresh);
		err = {"rejected", "account_signin|"};
		return false;
	}
	if (status != 200 || token.empty() || next.empty()) {
		err = service_error(status);
		return false;
	}
	if (!credential_store::set(kFlextvRefresh, next, error, "FLEXTV account")) {
		err = {"rejected", "credential|" + error};
		return false;
	}
	return true;
}

bool AccountHost::flextv_call(const char *method, const char *path, OBSDataAutoRelease &out, protocol::Error &err) const
{
	std::string token, reply;
	if (!flextv_access_token(token, err))
		return false;
	const DWORD status = http(method, flextv_api(path), token, "application/json", "", reply);
	out = obs_data_create_from_json(reply.c_str());
	if (status == 404 && out && std::string(obs_data_get_string(out, "error")) == "no_stream_key") {
		err = {"rejected", "account_flextv_no_key|"};
		return false;
	}
	if (status != 200 || !out) {
		err = service_error(status);
		return false;
	}
	return true;
}

void AccountHost::flextv_connect(Done &done)
{
	const std::string verifier = random_text(), state = random_text(), challenge = sha256_url(verifier);
	const auto failed = [&](const char *why) { done.err = {"rejected", why}; };
	if (verifier.empty() || state.empty() || challenge.empty())
		return failed("account_failed|random");
	WSADATA wsa{};
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
		return failed("account_failed|network");
	SOCKET listener = INVALID_SOCKET;
	unsigned short port = 0;
	for (const unsigned short candidate : kFlextvPorts) {
		const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
		const BOOL exclusive = TRUE; // no other program may share the callback port
		setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char *>(&exclusive), sizeof exclusive);
		sockaddr_in at{};
		at.sin_family = AF_INET;
		at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
		at.sin_port = htons(candidate);
		if (s != INVALID_SOCKET && bind(s, reinterpret_cast<sockaddr *>(&at), sizeof at) == 0 && listen(s, 4) == 0) {
			listener = s;
			port = candidate;
			break;
		}
		if (s != INVALID_SOCKET)
			closesocket(s);
	}
	if (listener == INVALID_SOCKET) {
		WSACleanup();
		return failed("account_failed|listen");
	}
	const std::string redirect = "http://127.0.0.1:" + std::to_string(port) + "/callback";
	const std::string url = flextv_.authorize_url + "?response_type=code&client_id=" + url_encode(flextv_.client_id) +
				"&redirect_uri=" + url_encode(redirect) + "&state=" + state + "&code_challenge=" + challenge +
				"&code_challenge_method=S256";
	if (test_base_.empty()) {
		ShellExecuteW(nullptr, L"open", widen(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
	} else {
		std::lock_guard<std::mutex> lock(mutex_);
		pending_url_ = url;
	}
	std::string code;
	const bool answered = wait_for_code(listener, state, cancel_, code);
	closesocket(listener);
	WSACleanup();
	if (cancel_)
		return failed("cancelled|");
	if (code.empty())
		return failed(answered ? "account_denied|" : "account_timeout|");
	OBSDataAutoRelease body = obs_data_create();
	obs_data_set_string(body, "grant_type", "authorization_code");
	obs_data_set_string(body, "client_id", flextv_.client_id.c_str());
	obs_data_set_string(body, "code", code.c_str());
	obs_data_set_string(body, "code_verifier", verifier.c_str());
	obs_data_set_string(body, "redirect_uri", redirect.c_str());
	std::string reply, error;
	const DWORD status = http("POST", flextv_api("/auth/token"), "", "application/json", obs_data_get_json(body), reply);
	OBSDataAutoRelease d = obs_data_create_from_json(reply.c_str());
	const std::string refresh = d ? obs_data_get_string(d, "refresh_token") : "";
	if (status != 200 || refresh.empty()) {
		done.err = service_error(status);
		return;
	}
	if (!credential_store::set(kFlextvRefresh, refresh, error, "FLEXTV account")) {
		done.err = {"rejected", "credential|" + error};
		return;
	}
	credential_store::remove(kFlextvServer); // another account may own the earlier one
	host_log::info("account: flextv connected");
	OBSDataAutoRelease result = obs_data_create();
	obs_data_set_bool(result, "connected", true);
	done.result = result.Get();
}

bool AccountHost::flextv_handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result,
				protocol::Error &err)
{
	const std::string &c = req.cmd;
	if (c == "account.flextvGet") {
		result = obs_data_create();
		flextv_status(result);
		return true;
	}
	if (flextv_.client_id.empty()) {
		err = {"rejected", "account_flextv_off|"};
		return true;
	}
	if (busy_) {
		err = {"rejected", "account_busy|"};
		return true;
	}
	if (c == "account.flextvConnect") {
		start([this](Done &done) { flextv_connect(done); }, req.id, panel);
		return false;
	}
	if (c == "account.flextvDisconnect") {
		std::string refresh;
		if (!credential_store::get(kFlextvRefresh, refresh)) {
			result = obs_data_create();
			flextv_status(result);
			return true;
		}
		// The stored copy goes first: the link is gone here even if the service cannot be reached.
		credential_store::remove(kFlextvRefresh);
		credential_store::remove(kFlextvServer);
		OBSDataAutoRelease body = obs_data_create();
		obs_data_set_string(body, "client_id", flextv_.client_id.c_str());
		obs_data_set_string(body, "token", refresh.c_str());
		const std::string url = flextv_api("/auth/revoke"), json = obs_data_get_json(body);
		start(
			[url, json](Done &done) {
				std::string reply;
				const DWORD status = http("POST", url, "", "application/json", json, reply);
				OBSDataAutoRelease r = obs_data_create();
				obs_data_set_bool(r, "revoked", status == 200);
				done.result = r.Get();
			},
			req.id, panel);
		return false;
	}
	if (c == "account.flextvProfile") {
		start(
			[this](Done &done) {
				OBSDataAutoRelease d;
				if (!flextv_call("GET", "/my/profile", d, done.err))
					return;
				OBSDataAutoRelease out = obs_data_create();
				obs_data_set_string(out, "nickname", obs_data_get_string(d, "nickname"));
				if (obs_data_get_int(d, "channelId") > 0)
					obs_data_set_int(out, "channelId", obs_data_get_int(d, "channelId"));
				done.result = out.Get();
			},
			req.id, panel);
		return false;
	}
	if (c == "account.flextvApply") {
		std::string preset;
		if (!protocol::get_string(req.params, "presetId", preset, err, 128))
			return true;
		start(
			[this, preset](Done &done) {
				OBSDataAutoRelease d;
				if (!flextv_call("GET", "/broadcast/stream-info", d, done.err))
					return;
				done.server = obs_data_get_string(d, "url");
				done.key = obs_data_get_string(d, "streamKey");
				if ((done.server.rfind("rtmps://", 0) != 0 && done.server.rfind("rtmp://", 0) != 0) || done.key.empty()) {
					done.key.clear();
					done.err = {"rejected", "account_flextv_no_key|"};
					return;
				}
				done.preset = preset;
				done.flextv = true;
			},
			req.id, panel);
		return false;
	}
	err = {"unknown_command", c};
	return true;
}

bool AccountHost::start_pending(const std::string &cmd, const std::string &id) const
{
	return !pending_start_.empty() && pending_start_ == cmd + " " + id;
}

bool AccountHost::prepare_then(const protocol::Request &req, const std::string &panel)
{
	if (busy_ || flextv_.client_id.empty())
		return false;
	OBSData params = req.params.Get();
	const std::string cmd = req.cmd;
	pending_start_ = cmd + " " + (cmd == "output.start" ? obs_data_get_string(params, "id") : "");
	const uint64_t epoch = start_epoch_;
	start(
		[this, cmd, params, epoch](Done &done) {
			OBSDataAutoRelease d;
			protocol::Error e;
			if (!flextv_call("POST", "/broadcast/prepare", d, e)) {
				host_log::error("account: flextv prepare failed (%s)", e.message.c_str());
				done.prepare_failed = e.message;
			}
			done.next_cmd = cmd;
			done.next_params = params;
			done.epoch = epoch;
		},
		req.id, panel);
	return true;
}

// ---- CHZZK (chzzk.gitbook.io/chzzk) and SOOP (developers.sooplive.com/docs/api)

std::string AccountHost::link_base(const std::string &platform) const
{
	if (!test_base_.empty())
		return test_base_ + "/" + platform;
	return platform == "chzzk" ? "https://openapi.chzzk.naver.com" : "https://openapi.sooplive.com";
}

std::string AccountHost::link_redirect(const std::string &platform) const
{
	if (platform == "chzzk")
		return "http://localhost:" + std::to_string(kChzzkPort) + "/callback";
	// SOOP documents no "state": an unguessable path, made once, stands for it.
	std::string path, error;
	if (!credential_store::get(link_name(platform, "callback"), path) || path.empty()) {
		path = random_text();
		if (path.empty() || !credential_store::set(link_name(platform, "callback"), path, error, "SOOP callback"))
			return "";
	}
	return "http://localhost:" + std::to_string(kSoopPort) + "/callback/" + path;
}

void AccountHost::link_status(const std::string &platform, obs_data_t *out)
{
	obs_data_set_bool(out, "hasClient", credential_store::exists(link_name(platform, "client-id")) &&
						    credential_store::exists(link_name(platform, "client-secret")));
	obs_data_set_bool(out, "connected", credential_store::exists(link_name(platform, "refresh-token")));
	obs_data_set_bool(out, "busy", busy_);
	obs_data_set_string(out, "redirectUri", link_redirect(platform).c_str());
	if (!test_base_.empty()) {
		std::lock_guard<std::mutex> lock(mutex_);
		obs_data_set_string(out, "pendingUrl", pending_url_.c_str());
	}
}

void AccountHost::link_connect(Done &done, const std::string &platform, const std::string &client, const std::string &secret)
{
	const bool chzzk = platform == "chzzk";
	const std::string state = random_text(), redirect = link_redirect(platform);
	const auto failed = [&](const char *why) { done.err = {"rejected", why}; };
	if (state.empty() || redirect.empty())
		return failed("account_failed|random");
	WSADATA wsa{};
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
		return failed("account_failed|network");
	const SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
	const BOOL exclusive = TRUE; // no other program may share the callback port
	setsockopt(listener, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char *>(&exclusive), sizeof exclusive);
	sockaddr_in at{};
	at.sin_family = AF_INET;
	at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	at.sin_port = htons(chzzk ? kChzzkPort : kSoopPort);
	if (listener == INVALID_SOCKET || bind(listener, reinterpret_cast<sockaddr *>(&at), sizeof at) != 0 || listen(listener, 4) != 0) {
		if (listener != INVALID_SOCKET)
			closesocket(listener);
		WSACleanup();
		return failed("account_failed|listen");
	}
	const std::string url =
		chzzk ? (test_base_.empty() ? std::string("https://chzzk.naver.com") : link_base(platform)) + "/account-interlock?" +
				form({{"clientId", client}, {"redirectUri", redirect}, {"state", state}})
		      : link_base(platform) + "/auth/code?" + form({{"client_id", client}});
	if (test_base_.empty()) {
		ShellExecuteW(nullptr, L"open", widen(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL);
	} else {
		std::lock_guard<std::mutex> lock(mutex_);
		pending_url_ = url;
	}
	std::string code;
	const std::string secret_path = chzzk ? "" : redirect.substr(redirect.find('/', 7));
	const bool answered = wait_for_code(listener, state, cancel_, code, secret_path);
	closesocket(listener);
	WSACleanup();
	if (cancel_)
		return failed("cancelled|");
	if (code.empty())
		return failed(answered ? "account_denied|" : "account_timeout|");
	std::string reply, error;
	const DWORD status =
		chzzk ? http("POST", link_base(platform) + "/auth/v1/token", "", "application/json",
			     json({{"grantType", "authorization_code"}, {"clientId", client}, {"clientSecret", secret}, {"code", code}, {"state", state}}),
			     reply)
		      : http("POST", link_base(platform) + "/auth/token", "", "application/x-www-form-urlencoded",
			     form({{"grant_type", "authorization_code"}, {"client_id", client}, {"client_secret", secret},
				   {"redirect_uri", redirect}, {"code", code}}),
			     reply);
	OBSDataAutoRelease d = content_of(reply);
	const std::string refresh = d ? obs_data_get_string(d, chzzk ? "refreshToken" : "refresh_token") : "";
	if (status != 200 || refresh.empty()) {
		done.err = service_error(status);
		return;
	}
	if (!credential_store::set(link_name(platform, "refresh-token"), refresh, error, "streaming account")) {
		done.err = {"rejected", "credential|" + error};
		return;
	}
	host_log::info("account: %s connected", platform.c_str());
	OBSDataAutoRelease result = obs_data_create();
	obs_data_set_bool(result, "connected", true);
	done.result = result.Get();
}

bool AccountHost::link_access_token(const std::string &platform, std::string &token, protocol::Error &err) const
{
	const bool chzzk = platform == "chzzk";
	std::string client, secret, refresh;
	if (!credential_store::get(link_name(platform, "client-id"), client) ||
	    !credential_store::get(link_name(platform, "client-secret"), secret) ||
	    !credential_store::get(link_name(platform, "refresh-token"), refresh)) {
		err = {"rejected", "account_signin|"};
		return false;
	}
	std::string reply, error;
	const DWORD status =
		chzzk ? http("POST", link_base(platform) + "/auth/v1/token", "", "application/json",
			     json({{"grantType", "refresh_token"}, {"refreshToken", refresh}, {"clientId", client}, {"clientSecret", secret}}), reply)
		      : http("POST", link_base(platform) + "/auth/token", "", "application/x-www-form-urlencoded",
			     form({{"grant_type", "refresh_token"}, {"client_id", client}, {"client_secret", secret}, {"refresh_token", refresh}}),
			     reply);
	OBSDataAutoRelease d = content_of(reply);
	token = d ? obs_data_get_string(d, chzzk ? "accessToken" : "access_token") : "";
	const std::string next = d ? obs_data_get_string(d, chzzk ? "refreshToken" : "refresh_token") : "";
	if (status == 400 || status == 401) {
		credential_store::remove(link_name(platform, "refresh-token"));
		err = {"rejected", "account_signin|"};
		return false;
	}
	if (status != 200 || token.empty()) {
		err = service_error(status);
		return false;
	}
	// CHZZK's refresh token works once: the new one is stored before anything else happens.
	if (!next.empty() && !credential_store::set(link_name(platform, "refresh-token"), next, error, "streaming account")) {
		err = {"rejected", "credential|" + error};
		return false;
	}
	return true;
}

bool AccountHost::link_handle(const protocol::Request &req, const std::string &panel, OBSDataAutoRelease &result,
			      protocol::Error &err)
{
	const std::string &c = req.cmd;
	std::string platform;
	if (!protocol::get_string(req.params, "platform", platform, err, 16))
		return true;
	if (platform != "chzzk" && platform != "soop") {
		err = {"invalid_params", "platform"};
		return true;
	}
	const bool chzzk = platform == "chzzk";
	const auto answer_status = [&]() {
		result = obs_data_create();
		link_status(platform, result);
		return true;
	};
	if (c == "account.linkGet")
		return answer_status();
	if (busy_) {
		err = {"rejected", "account_busy|"};
		return true;
	}
	if (c == "account.linkSetClient") {
		const std::string id = obs_data_get_string(req.params, "clientId"), secret = obs_data_get_string(req.params, "clientSecret"),
				  partner = obs_data_get_string(req.params, "partner");
		const auto clean = [](const std::string &s) {
			return s.size() <= 256 && std::all_of(s.begin(), s.end(), [](unsigned char ch) { return ch > 0x20 && ch < 0x7F; });
		};
		if (!clean(id) || !clean(secret) || partner.size() > 128) {
			err = {"invalid_params", "invalid|client"};
			return true;
		}
		// Another application cannot use the old grant.
		credential_store::remove(link_name(platform, "refresh-token"));
		credential_store::remove(link_name(platform, "partner"));
		std::string error;
		if (id.empty() || secret.empty()) {
			credential_store::remove(link_name(platform, "client-id"));
			credential_store::remove(link_name(platform, "client-secret"));
		} else if (!credential_store::set(link_name(platform, "client-id"), id, error, "streaming account client") ||
			   !credential_store::set(link_name(platform, "client-secret"), secret, error, "streaming account client") ||
			   (!partner.empty() && !credential_store::set(link_name(platform, "partner"), partner, error, "streaming account client"))) {
			err = {"rejected", "credential|" + error};
			return true;
		}
		return answer_status();
	}
	if (c == "account.linkConnect") {
		std::string id, secret;
		if (!credential_store::get(link_name(platform, "client-id"), id) ||
		    !credential_store::get(link_name(platform, "client-secret"), secret)) {
			err = {"rejected", "account_no_client|"};
			return true;
		}
		start([this, platform, id, secret](Done &done) { link_connect(done, platform, id, secret); }, req.id, panel);
		return false;
	}
	if (c == "account.linkDisconnect") {
		std::string refresh, id, secret;
		if (!credential_store::get(link_name(platform, "refresh-token"), refresh))
			return answer_status();
		// The stored copy goes first: the link is gone here even if the service cannot be reached.
		credential_store::remove(link_name(platform, "refresh-token"));
		// SOOP documents no revoke call: its grant is withdrawn on its own site.
		if (!chzzk || !credential_store::get(link_name(platform, "client-id"), id) ||
		    !credential_store::get(link_name(platform, "client-secret"), secret))
			return answer_status();
		const std::string url = link_base(platform) + "/auth/v1/token/revoke";
		const std::string body = json({{"clientId", id}, {"clientSecret", secret}, {"token", refresh}, {"tokenTypeHint", "refresh_token"}});
		start(
			[url, body](Done &done) {
				std::string reply;
				const DWORD status = http("POST", url, "", "application/json", body, reply);
				OBSDataAutoRelease r = obs_data_create();
				obs_data_set_bool(r, "revoked", status == 200);
				done.result = r.Get();
			},
			req.id, panel);
		return false;
	}
	if (c == "account.linkApply" || c == "account.linkTitle" || c == "account.linkSetTitle") {
		const bool apply = c == "account.linkApply", set = c == "account.linkSetTitle";
		std::string preset, title;
		if (apply && !protocol::get_string(req.params, "presetId", preset, err, 128))
			return true;
		if (set && !protocol::get_string(req.params, "title", title, err, 400))
			return true;
		start(
			[this, platform, chzzk, apply, set, preset, title](Done &done) {
				std::string token, reply, partner;
				if (!link_access_token(platform, token, done.err))
					return;
				credential_store::get(link_name(platform, "partner"), partner);
				DWORD status = 0;
				if (chzzk) {
					const std::string url = link_base(platform) + (apply ? "/open/v1/streams/key" : "/open/v1/lives/setting");
					status = set ? http("PATCH", url, token, "application/json", json({{"defaultLiveTitle", title}}), reply)
						     : http("GET", url, token, "application/json", "", reply);
				} else {
					// The title comes with the ingest information. "platform_type" is the partner name SOOP approved.
					status = http("POST", link_base(platform) + (set ? "/broad/info/update" : "/broad/rtmp"), "",
						      "application/x-www-form-urlencoded",
						      set ? form({{"access_token", token}, {"title", title}})
							  : form({{"access_token", token}, {"auth_type", "api"}, {"platform_type", partner.empty() ? "SOOP" : partner}}),
						      reply);
				}
				OBSDataAutoRelease d = chzzk ? content_of(reply) : OBSDataAutoRelease(obs_data_create_from_json(reply.c_str()));
				if (status != 200 || (!chzzk && (!d || obs_data_get_int(d, "result") != 1))) {
					done.err = service_error(status == 200 ? 400 : status);
					return;
				}
				OBSDataAutoRelease out = obs_data_create();
				OBSDataAutoRelease data = d && !chzzk ? obs_data_get_obj(d, "data") : nullptr;
				if (set) {
					obs_data_set_bool(out, "saved", true);
				} else if (apply) {
					if (chzzk) {
						// No server address in the reference: the hand-typed one stays.
						done.key = d ? obs_data_get_string(d, "streamKey") : "";
					} else if (data) {
						done.server = obs_data_get_string(data, "rtmp");
						done.key = obs_data_get_string(data, "key");
						if (done.server.rfind("rtmp://", 0) != 0 && done.server.rfind("rtmps://", 0) != 0)
							done.key.clear();
					}
					if (done.key.empty()) {
						done.err = {"rejected", "account_no_key|"};
						return;
					}
					done.preset = preset;
					return;
				} else if (chzzk) {
					obs_data_set_string(out, "title", d ? obs_data_get_string(d, "defaultLiveTitle") : "");
				} else {
					// The reference names the block "info", its example "data".
					OBSDataAutoRelease info = data ? obs_data_get_obj(data, "data") : nullptr;
					if (data && !info)
						info = obs_data_get_obj(data, "info");
					obs_data_set_string(out, "title", info ? obs_data_get_string(info, "title") : "");
				}
				done.result = out.Get();
			},
			req.id, panel);
		return false;
	}
	err = {"unknown_command", c};
	return true;
}
