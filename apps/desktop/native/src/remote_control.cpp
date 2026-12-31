#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <regex>
#include <util/platform.h>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>

#include "remote_control.hpp"

#include "screenshot.hpp"

#include "credential_store.hpp"
#include "host_log.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <sstream>
#include <utility>

namespace {

constexpr size_t kMaxClients = 8;
constexpr size_t kMaxUnidentified = 4; // waiting logins cannot take every slot
constexpr size_t kMaxMessage = 64 * 1024;
constexpr size_t kMaxQueued = 1024 * 1024; // a client that does not read is dropped
constexpr size_t kMaxInbox = 256;
constexpr size_t kMaxBatch = 64; // requests in one batch
constexpr size_t kMaxBatchReply = 512 * 1024; // later requests of a batch are not run beyond this
constexpr size_t kMaxCustomEvent = 4 * 1024;
constexpr size_t kMaxPicturesPerSecond = 4;
constexpr size_t kMaxPicture = 768 * 1024;     // base64 text; the queue of a client holds 1 MiB
constexpr size_t kMaxCustomPerSecond = 20;    // all controllers together, so none can flood the others
constexpr uint64_t kLoginTimeoutMs = 10000;
constexpr size_t kMaxFailures = 5; // wrong passwords within a minute, then that address is not let in for that minute
constexpr const char *kSecretId = "websocket-password";
constexpr unsigned kAllEvents = 2047;
enum Intent : unsigned { kGeneral = 1, kScenes = 4, kInputs = 8, kTransitions = 16, kOutputs = 64, kSceneItems = 128 };

std::string base64(const unsigned char *data, size_t size)
{
	static const char *const t = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	std::string out;
	for (size_t i = 0; i < size; i += 3) {
		const unsigned v = (data[i] << 16) | (i + 1 < size ? data[i + 1] << 8 : 0) | (i + 2 < size ? data[i + 2] : 0);
		out += t[v >> 18];
		out += t[(v >> 12) & 63];
		out += i + 1 < size ? t[(v >> 6) & 63] : '=';
		out += i + 2 < size ? t[v & 63] : '=';
	}
	return out;
}

std::string digest(const wchar_t *algorithm, const std::string &in)
{
	BCRYPT_ALG_HANDLE alg = nullptr;
	if (BCryptOpenAlgorithmProvider(&alg, algorithm, nullptr, 0) != 0)
		return {};
	unsigned char out[64] = {};
	DWORD size = 0, got = 0;
	BCryptGetProperty(alg, BCRYPT_HASH_LENGTH, reinterpret_cast<PUCHAR>(&size), sizeof(size), &got, 0);
	const bool ok = size <= sizeof(out) &&
			BCryptHash(alg, nullptr, 0, reinterpret_cast<PUCHAR>(const_cast<char *>(in.data())), static_cast<ULONG>(in.size()), out,
				   size) == 0;
	BCryptCloseAlgorithmProvider(alg, 0);
	return ok ? std::string(reinterpret_cast<char *>(out), size) : std::string();
}

std::string digest64(const wchar_t *algorithm, const std::string &in)
{
	const std::string d = digest(algorithm, in);
	return base64(reinterpret_cast<const unsigned char *>(d.data()), d.size());
}

std::string random_text(size_t bytes)
{
	std::vector<unsigned char> b(bytes);
	if (BCryptGenRandom(nullptr, b.data(), static_cast<ULONG>(b.size()), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0)
		return {};
	std::string s = base64(b.data(), b.size());
	std::replace(s.begin(), s.end(), '+', 'a');
	std::replace(s.begin(), s.end(), '/', 'b');
	std::replace(s.begin(), s.end(), '=', 'c');
	return s;
}

bool same(const std::string &a, const std::string &b) // constant time for equal lengths
{
	if (a.size() != b.size())
		return false;
	unsigned char diff = 0;
	for (size_t i = 0; i < a.size(); ++i)
		diff |= static_cast<unsigned char>(a[i] ^ b[i]);
	return diff == 0;
}

std::string frame(unsigned opcode, const std::string &payload)
{
	std::string out;
	out += static_cast<char>(0x80 | opcode);
	const size_t n = payload.size();
	if (n < 126) {
		out += static_cast<char>(n);
	} else if (n <= 0xFFFF) {
		out += static_cast<char>(126);
		out += static_cast<char>(n >> 8);
		out += static_cast<char>(n);
	} else {
		out += static_cast<char>(127);
		for (int i = 7; i >= 0; --i)
			out += static_cast<char>(static_cast<uint64_t>(n) >> (8 * i));
	}
	return out + payload;
}

std::string close_frame(unsigned code)
{
	std::string body;
	body += static_cast<char>(code >> 8);
	body += static_cast<char>(code);
	return frame(8, body);
}

// libobs data arrays hold objects only, while obs-websocket answers some lists as plain strings: such a list is
// built from {"$s": value} objects and unwrapped here. A value cannot imitate the wrapper: its quotes are escaped.
std::string text_of(obs_data_t *data)
{
	const char *json = obs_data_get_json(data);
	if (!json)
		return "{}";
	static const std::regex wrapped(R"(\{\s*"\$s"\s*:\s*("(?:\\.|[^"\\])*")\s*\})");
	return std::strstr(json, "\"$s\"") ? std::regex_replace(json, wrapped, "$1") : std::string(json);
}

obs_data_array_t *string_list(const std::vector<OBSDataAutoRelease> &rows, const char *key)
{
	obs_data_array_t *out = obs_data_array_create();
	for (const auto &row : rows) {
		OBSDataAutoRelease item = obs_data_create();
		obs_data_set_string(item, "$s", obs_data_get_string(row, key));
		obs_data_array_push_back(out, item);
	}
	return out;
}

std::string envelope(int op, obs_data_t *d)
{
	OBSDataAutoRelease m = obs_data_create();
	obs_data_set_int(m, "op", op);
	obs_data_set_obj(m, "d", d);
	return text_of(m);
}

std::vector<OBSDataAutoRelease> array_of(obs_data_t *data, const char *key)
{
	std::vector<OBSDataAutoRelease> out;
	OBSDataArrayAutoRelease a = obs_data_get_array(data, key);
	for (size_t i = 0; a && i < obs_data_array_count(a); ++i)
		out.emplace_back(obs_data_array_item(a, i));
	return out;
}

void set_items(obs_data_t *data, const char *key, const std::vector<OBSDataAutoRelease> &items)
{
	OBSDataArrayAutoRelease a = obs_data_array_create();
	for (const auto &it : items)
		obs_data_array_push_back(a, it);
	obs_data_set_array(data, key, a);
}

bool busy(const std::string &state)
{
	return state == "Starting" || state == "Connecting" || state == "Streaming" || state == "Reconnecting" || state == "Stopping";
}

std::string timecode(double seconds)
{
	const long long ms = static_cast<long long>(seconds * 1000);
	char text[32] = {};
	snprintf(text, sizeof(text), "%02lld:%02lld:%02lld.%03lld", ms / 3600000, ms / 60000 % 60, ms / 1000 % 60, ms % 1000);
	return text;
}

// The requests this program answers. Stream service settings are never handed out (they hold the key); they can be
// written only when the user allows that separately.
const char *const kRequests[] = {
	"GetVersion", "GetSceneList", "GetCurrentProgramScene", "SetCurrentProgramScene", "GetCurrentPreviewScene",
	"SetCurrentPreviewScene", "GetStudioModeEnabled", "SetStudioModeEnabled", "TriggerStudioModeTransition", "GetSceneItemList",
	"GetSceneItemId", "GetSceneItemEnabled", "SetSceneItemEnabled", "GetSceneItemTransform", "SetSceneItemTransform", "GetInputList", "GetInputMute", "SetInputMute",
	"ToggleInputMute", "GetInputVolume", "SetInputVolume", "GetStreamStatus", "StartStream", "StopStream", "ToggleStream",
	"GetRecordStatus", "StartRecord", "StopRecord", "ToggleRecord", "PauseRecord", "ResumeRecord", "ToggleRecordPause",
	"GetReplayBufferStatus", "StartReplayBuffer", "StopReplayBuffer", "ToggleReplayBuffer", "SaveReplayBuffer",
	"GetStats", "GetVideoSettings", "BroadcastCustomEvent", "GetVirtualCamStatus", "StartVirtualCam", "StopVirtualCam",
	"ToggleVirtualCam", "GetSceneTransitionList", "GetCurrentSceneTransition", "SetCurrentSceneTransition",
	"SetCurrentSceneTransitionDuration", "CreateRecordChapter", "GetSourceScreenshot", "GetStreamServiceSettings",
	"SetStreamServiceSettings", "GetSceneCollectionList", "SetCurrentSceneCollection", "GetProfileList", "SetCurrentProfile",
	"CreateScene", "RemoveScene", "SetSceneName", "GetSceneItemLocked", "SetSceneItemLocked", "SplitRecordFile",
	"GetSourceFilterList", "SetSourceFilterEnabled", "GetMediaInputStatus", "TriggerMediaInputAction", "GetHotkeyList",
	"TriggerHotkeyByName"};

} // namespace

struct RemoteControl::Client {
	uint64_t id = 0;
	SOCKET socket = INVALID_SOCKET;
	uint32_t address = 0; // the peer, for the wrong-password limit
	std::string in, out, message;
	std::string challenge, salt;
	bool upgraded = false, identified = false, closing = false;
	unsigned subscriptions = kAllEvents;
	uint64_t since = 0;
};

RemoteControl::RemoteControl(std::filesystem::path settings_file, CallFn call, WakeFn wake)
	: file_(std::move(settings_file)), call_(std::move(call)), wake_(std::move(wake))
{
	load();
}

RemoteControl::~RemoteControl()
{
	stop();
}

void RemoteControl::load()
{
	const auto u8 = file_.u8string();
	OBSDataAutoRelease d = obs_data_create_from_json_file(std::string(u8.begin(), u8.end()).c_str());
	if (!d)
		return;
	enabled_ = obs_data_get_bool(d, "enabled");
	allow_service_ = obs_data_get_bool(d, "allowService");
	external_ = obs_data_get_bool(d, "external");
	const long long port = obs_data_get_int(d, "port");
	if (port >= 1024 && port <= 65535)
		port_ = static_cast<int>(port);
}

bool RemoteControl::save() const
{
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_bool(d, "enabled", enabled_);
	obs_data_set_bool(d, "external", external_);
	obs_data_set_bool(d, "allowService", allow_service_);
	obs_data_set_int(d, "port", port_);
	const auto u8 = file_.u8string();
	return obs_data_save_json_safe(d, std::string(u8.begin(), u8.end()).c_str(), "tmp", "bak");
}

void RemoteControl::start()
{
	stop();
	error_.clear();
	if (!enabled_)
		return;
	if (!credential_store::get(kSecretId, password_) || password_.empty()) {
		error_ = "no_password";
		return;
	}
	if (!listen_now(error_)) {
		host_log::error("remote control: not listening on port %d (%s)", port_, error_.c_str());
		return;
	}
	running_ = true;
	thread_ = std::thread([this] { run(); });
	host_log::info("remote control: listening on %s:%d", external_ ? "0.0.0.0" : "127.0.0.1", port_);
}

bool RemoteControl::listen_now(std::string &error)
{
	WSADATA wsa = {};
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
		error = "network";
		return false;
	}
	SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
	if (s == INVALID_SOCKET) {
		error = "network";
		WSACleanup();
		return false;
	}
	// Exclusive: a second instance (or program) on the same port must fail, not silently share it.
	const BOOL on = TRUE;
	setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char *>(&on), sizeof(on));
	sockaddr_in addr = {};
	addr.sin_family = AF_INET;
	addr.sin_port = htons(static_cast<u_short>(port_));
	addr.sin_addr.s_addr = htonl(external_ ? INADDR_ANY : INADDR_LOOPBACK);
	u_long nonblocking = 1;
	if (bind(s, reinterpret_cast<const sockaddr *>(&addr), sizeof(addr)) != 0 || listen(s, 8) != 0 ||
	    ioctlsocket(s, FIONBIO, &nonblocking) != 0) {
		error = "port_in_use";
		closesocket(s);
		WSACleanup();
		return false;
	}
	listener_ = static_cast<uintptr_t>(s);
	return true;
}

void RemoteControl::stop()
{
	if (!running_.exchange(false))
		return;
	if (thread_.joinable())
		thread_.join();
	for (auto &c : clients_)
		closesocket(c->socket);
	clients_.clear();
	inbox_.clear();
	closesocket(static_cast<SOCKET>(listener_));
	listener_ = ~static_cast<uintptr_t>(0);
	WSACleanup();
	SecureZeroMemory(password_.data(), password_.size());
	password_.clear();
	last_ = {};
}

void RemoteControl::run()
{
	while (running_) {
		std::vector<WSAPOLLFD> fds{{static_cast<SOCKET>(listener_), POLLRDNORM, 0}};
		std::unique_lock<std::mutex> lock(mutex_);
		for (auto &c : clients_)
			fds.push_back({c->socket, static_cast<SHORT>(POLLRDNORM | (c->out.empty() ? 0 : POLLWRNORM)), 0});
		lock.unlock();
		if (WSAPoll(fds.data(), static_cast<ULONG>(fds.size()), 15) < 0) {
			Sleep(50);
			continue;
		}
		lock.lock();
		const uint64_t now = GetTickCount64();
		failures_.erase(std::remove_if(failures_.begin(), failures_.end(), [now](const std::pair<uint32_t, uint64_t> &f) { return now - f.second > 60000; }),
				failures_.end());
		// Only this thread adds or removes clients, so fds[i + 1] is clients_[i].
		for (size_t i = fds.size() - 1; i-- > 0;) {
			Client &c = *clients_[i];
			const SHORT ev = fds[i + 1].revents;
			bool keep = !(ev & (POLLERR | POLLNVAL));
			if (keep && (ev & (POLLRDNORM | POLLHUP)) && !c.closing)
				keep = read_client(c);
			if (keep && !c.out.empty()) {
				const int n = send(c.socket, c.out.data(), static_cast<int>(std::min<size_t>(c.out.size(), 65536)), 0);
				if (n > 0)
					c.out.erase(0, static_cast<size_t>(n));
				else if (WSAGetLastError() != WSAEWOULDBLOCK)
					keep = false;
			}
			if (c.out.size() > kMaxQueued || (c.closing && c.out.empty()) || (!c.identified && now - c.since > kLoginTimeoutMs))
				keep = false;
			if (!keep) {
				closesocket(c.socket);
				clients_.erase(clients_.begin() + static_cast<std::ptrdiff_t>(i));
			}
		}
		if (fds[0].revents & POLLRDNORM) {
			sockaddr_in peer = {};
			int peer_size = sizeof(peer);
			const SOCKET s = accept(static_cast<SOCKET>(listener_), reinterpret_cast<sockaddr *>(&peer), &peer_size);
			if (s != INVALID_SOCKET) {
				u_long nonblocking = 1;
				const uint32_t from = peer.sin_addr.s_addr;
				const auto wrong = std::count_if(failures_.begin(), failures_.end(), [from](const auto &f) { return f.first == from; });
				const auto waiting = std::count_if(clients_.begin(), clients_.end(), [](const auto &c) { return !c->identified; });
				if (clients_.size() >= kMaxClients || static_cast<size_t>(waiting) >= kMaxUnidentified ||
				    static_cast<size_t>(wrong) >= kMaxFailures ||
				    ioctlsocket(s, FIONBIO, &nonblocking) != 0) {
					closesocket(s);
				} else {
					auto c = std::make_unique<Client>();
					c->id = next_client_++;
					c->socket = s;
					c->address = from;
					c->since = now;
					clients_.push_back(std::move(c));
				}
			}
		}
	}
}

// Network thread, mutex_ held.
bool RemoteControl::read_client(Client &c)
{
	char buf[8192];
	const int n = recv(c.socket, buf, sizeof(buf), 0);
	if (n == 0 || (n < 0 && WSAGetLastError() != WSAEWOULDBLOCK))
		return false;
	if (n > 0)
		c.in.append(buf, static_cast<size_t>(n));

	if (!c.upgraded) {
		const size_t end = c.in.find("\r\n\r\n");
		if (end == std::string::npos)
			return c.in.size() <= 8192;
		std::istringstream head(c.in.substr(0, end));
		std::string line, key;
		bool get = false, upgrade = false, json = false, protocols = false;
		for (bool first = true; std::getline(head, line); first = false) {
			if (!line.empty() && line.back() == '\r')
				line.pop_back();
			if (first) {
				get = line.rfind("GET ", 0) == 0;
				continue;
			}
			const size_t colon = line.find(':');
			if (colon == std::string::npos)
				continue;
			std::string name = line.substr(0, colon), value = line.substr(colon + 1);
			std::transform(name.begin(), name.end(), name.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
			value.erase(0, value.find_first_not_of(' '));
			if (name == "sec-websocket-key")
				key = value;
			else if (name == "upgrade")
				upgrade = _stricmp(value.c_str(), "websocket") == 0;
			else if (name == "origin" && (value.rfind("http", 0) == 0 || value == "null"))
				return false; // a web page in some browser: controllers are programs
			else if (name == "sec-websocket-protocol") {
				protocols = true;
				json = value.find("obswebsocket.json") != std::string::npos;
			}
		}
		if (!get || !upgrade || key.empty() || (protocols && !json))
			return false;
		c.in.erase(0, end + 4);
		c.upgraded = true;
		c.out += "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
			 digest64(BCRYPT_SHA1_ALGORITHM, key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11") + "\r\n" +
			 (protocols ? "Sec-WebSocket-Protocol: obswebsocket.json\r\n" : "") + "\r\n";
		c.salt = random_text(24);
		c.challenge = random_text(24);
		if (c.salt.empty() || c.challenge.empty())
			return false;
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "obsWebSocketVersion", "5.5.0");
		obs_data_set_int(d, "rpcVersion", 1);
		OBSDataAutoRelease auth = obs_data_create();
		obs_data_set_string(auth, "challenge", c.challenge.c_str());
		obs_data_set_string(auth, "salt", c.salt.c_str());
		obs_data_set_obj(d, "authentication", auth);
		c.out += frame(1, envelope(0, d));
	}

	while (c.in.size() >= 2 && !c.closing) {
		const auto *p = reinterpret_cast<const unsigned char *>(c.in.data());
		const bool fin = p[0] & 0x80, masked = p[1] & 0x80;
		const unsigned opcode = p[0] & 0x0F;
		size_t len = p[1] & 0x7F, at = 2;
		if (len == 126) {
			if (c.in.size() < 4)
				break;
			len = (p[2] << 8) | p[3];
			at = 4;
		} else if (len == 127) {
			return false; // larger than anything this program accepts
		}
		if (!masked || len > kMaxMessage || c.message.size() + len > kMaxMessage)
			return false;
		if (c.in.size() < at + 4 + len)
			break;
		std::string payload = c.in.substr(at + 4, len);
		for (size_t i = 0; i < payload.size(); ++i)
			payload[i] ^= c.in[at + (i % 4)];
		c.in.erase(0, at + 4 + len);
		if (opcode == 8) {
			c.out += close_frame(1000);
			c.closing = true;
		} else if (opcode == 9) {
			c.out += frame(10, payload);
		} else if (opcode == 1 || opcode == 0) {
			c.message += payload;
			if (fin) {
				if (!on_message(c, c.message))
					c.closing = true;
				c.message.clear();
			}
		} else if (opcode != 10) {
			return false;
		}
	}
	return true;
}

// Network thread, mutex_ held. false: a close frame was queued.
bool RemoteControl::on_message(Client &c, const std::string &json)
{
	const auto refuse = [&c](unsigned code) {
		c.out += close_frame(code);
		return false;
	};
	OBSDataAutoRelease m = obs_data_create_from_json(json.c_str());
	if (!m)
		return refuse(4002);
	const long long op = obs_data_get_int(m, "op");
	OBSDataAutoRelease d = obs_data_get_obj(m, "d");
	if (!d)
		return refuse(4003);
	if (op == 1) { // Identify
		if (c.identified)
			return refuse(4008);
		const std::string secret = digest64(BCRYPT_SHA256_ALGORITHM, password_ + c.salt);
		const std::string expected = digest64(BCRYPT_SHA256_ALGORITHM, secret + c.challenge);
		if (secret.empty() || expected.empty() || !same(obs_data_get_string(d, "authentication"), expected)) {
			failures_.emplace_back(c.address, GetTickCount64());
			host_log::info("remote control: wrong password");
			return refuse(4009);
		}
		if (obs_data_get_int(d, "rpcVersion") != 1)
			return refuse(4010);
		c.identified = true;
		if (obs_data_has_user_value(d, "eventSubscriptions"))
			c.subscriptions = static_cast<unsigned>(obs_data_get_int(d, "eventSubscriptions"));
		OBSDataAutoRelease reply = obs_data_create();
		obs_data_set_int(reply, "negotiatedRpcVersion", 1);
		c.out += frame(1, envelope(2, reply));
		host_log::info("remote control: a controller connected");
		dirty_ = true; // take the state that later changes are compared with
		wake_();
		return true;
	}
	if (!c.identified)
		return refuse(4007);
	if (op == 3) { // Reidentify
		c.subscriptions = obs_data_has_user_value(d, "eventSubscriptions")
					  ? static_cast<unsigned>(obs_data_get_int(d, "eventSubscriptions"))
					  : kAllEvents;
		OBSDataAutoRelease reply = obs_data_create();
		obs_data_set_int(reply, "negotiatedRpcVersion", 1);
		c.out += frame(1, envelope(2, reply));
		return true;
	}
	if (op != 6 && op != 8)
		return refuse(4006);
	if (inbox_.size() >= kMaxInbox)
		return refuse(1008);
	inbox_.push_back({c.id, text_of(d), op == 8});
	wake_();
	return true;
}

void RemoteControl::queue_to(uint64_t client, const std::string &json)
{
	std::lock_guard<std::mutex> lock(mutex_);
	for (auto &c : clients_)
		if (c->id == client)
			c->out += frame(1, json);
}

void RemoteControl::publish(const char *type, unsigned intent, obs_data_t *data)
{
	OBSDataAutoRelease d = obs_data_create();
	obs_data_set_string(d, "eventType", type);
	obs_data_set_int(d, "eventIntent", intent);
	obs_data_set_obj(d, "eventData", data);
	const std::string json = envelope(5, d);
	std::lock_guard<std::mutex> lock(mutex_);
	for (auto &c : clients_)
		if (c->identified && (c->subscriptions & intent))
			c->out += frame(1, json);
}

void RemoteControl::on_app_event(const char *event)
{
	if (!running_)
		return;
	if (std::strcmp(event, "replay.saved") == 0) {
		replay_saved_ = true;
		dirty_ = true;
		wake_();
		return;
	}
	if (dirty_)
		return;
	static const char *const kWatched[] = {"engine.ready",           "scene.changed",       "source.changed", "audio.changed",
					       "output.stateChanged",    "replay.stateChanged", "recording.stateChanged",
					       "transition.changed",     "virtualcam.stateChanged"};
	for (const char *w : kWatched)
		if (std::strcmp(event, w) == 0) {
			dirty_ = true;
			wake_();
			return;
		}
}

void RemoteControl::process()
{
	if (!running_)
		return;
	std::vector<Incoming> todo;
	bool anyone = false;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		todo.swap(inbox_);
		for (auto &c : clients_)
			anyone = anyone || c->identified;
	}
	for (const auto &in : todo)
		in.batch ? answer_batch(in.client, in.json) : answer(in.client, in.json);
	if (!dirty_ && todo.empty())
		return;
	dirty_ = false;
	if (!anyone) {
		last_ = {};
		replay_saved_ = false;
		return;
	}
	if (replay_saved_.exchange(false)) {
		OBSDataAutoRelease d = obs_data_create(); // the file's path is not sent
		publish("ReplayBufferSaved", kOutputs, d);
	}
	Snapshot now = snapshot();
	if (!now.valid)
		return;
	const Snapshot was = std::exchange(last_, now);
	if (!was.valid)
		return;
	const auto named = [](const char *key, const std::string &value) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, key, value.c_str());
		return d;
	};
	if (now.scenes != was.scenes) {
		OBSDataAutoRelease d = obs_data_create_from_json(now.scenes.c_str());
		publish("SceneListChanged", kScenes, d);
	}
	if (now.scene != was.scene)
		publish("CurrentProgramSceneChanged", kScenes, named("sceneName", now.scene));
	if (now.studio != was.studio) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_bool(d, "studioModeEnabled", now.studio);
		publish("StudioModeStateChanged", 1024, d);
	}
	if (now.studio && now.preview != was.preview)
		publish("CurrentPreviewSceneChanged", kScenes, named("sceneName", now.preview));
	const auto output = [this](const char *type, bool active) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_bool(d, "outputActive", active);
		obs_data_set_string(d, "outputState", active ? "OBS_WEBSOCKET_OUTPUT_STARTED" : "OBS_WEBSOCKET_OUTPUT_STOPPED");
		publish(type, kOutputs, d);
	};
	if (now.streaming != was.streaming)
		output("StreamStateChanged", now.streaming);
	if (now.recording != was.recording)
		output("RecordStateChanged", now.recording);
	else if (now.paused != was.paused) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_bool(d, "outputActive", true);
		obs_data_set_string(d, "outputState", now.paused ? "OBS_WEBSOCKET_OUTPUT_PAUSED" : "OBS_WEBSOCKET_OUTPUT_RESUMED");
		publish("RecordStateChanged", kOutputs, d);
	}
	if (now.replay != was.replay)
		output("ReplayBufferStateChanged", now.replay);
	if (now.camera != was.camera)
		output("VirtualcamStateChanged", now.camera);
	if (now.transition != was.transition)
		publish("CurrentSceneTransitionChanged", kTransitions, named("transitionName", now.transition));
	if (now.transition_ms != was.transition_ms) {
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_int(d, "transitionDuration", now.transition_ms);
		publish("CurrentSceneTransitionDurationChanged", kTransitions, d);
	}
	for (const auto &[name, state] : now.inputs) {
		const auto old = was.inputs.find(name);
		if (old == was.inputs.end())
			continue;
		if (old->second.first != state.first) {
			OBSDataAutoRelease d = named("inputName", name);
			obs_data_set_bool(d, "inputMuted", state.first);
			publish("InputMuteStateChanged", kInputs, d);
		}
		if (old->second.second != state.second) {
			OBSDataAutoRelease d = named("inputName", name);
			obs_data_set_double(d, "inputVolumeDb", state.second);
			obs_data_set_double(d, "inputVolumeMul", std::pow(10.0, state.second / 20.0));
			publish("InputVolumeChanged", kInputs, d);
		}
	}
	if (now.scene == was.scene)
		for (const auto &[item, visible] : now.items) {
			const auto old = was.items.find(item);
			if (old == was.items.end() || old->second == visible)
				continue;
			OBSDataAutoRelease d = named("sceneName", now.scene);
			obs_data_set_int(d, "sceneItemId", item);
			obs_data_set_bool(d, "sceneItemEnabled", visible);
			publish("SceneItemEnableStateChanged", kSceneItems, d);
		}
}

RemoteControl::Snapshot RemoteControl::snapshot()
{
	Snapshot s;
	OBSDataAutoRelease none = obs_data_create();
	OBSDataAutoRelease scenes, outputs, audio, items;
	protocol::Error err;
	if (!call_("scene.list", none, scenes, err) || !call_("output.list", none, outputs, err) ||
	    !call_("audio.list", none, audio, err))
		return s;
	const std::string current = obs_data_get_string(scenes, "currentSceneId");
	OBSDataAutoRelease studio = obs_data_get_obj(scenes, "studio");
	s.studio = studio && obs_data_get_bool(studio, "enabled");
	const std::string preview = studio ? obs_data_get_string(studio, "previewSceneId") : "";
	std::vector<OBSDataAutoRelease> names;
	for (const auto &sc : array_of(scenes, "scenes")) {
		const std::string id = obs_data_get_string(sc, "id");
		if (id == current)
			s.scene = obs_data_get_string(sc, "name");
		if (id == preview)
			s.preview = obs_data_get_string(sc, "name");
		obs_data_t *n = obs_data_create();
		obs_data_set_string(n, "sceneName", obs_data_get_string(sc, "name"));
		names.emplace_back(n);
	}
	OBSDataAutoRelease list = obs_data_create();
	set_items(list, "scenes", names);
	s.scenes = text_of(list);
	for (const auto &o : array_of(outputs, "outputs"))
		s.streaming = s.streaming || busy(obs_data_get_string(o, "state"));
	OBSDataAutoRelease rec = obs_data_get_obj(outputs, "recording");
	s.recording = rec && busy(obs_data_get_string(rec, "state"));
	s.paused = rec && obs_data_get_bool(rec, "paused");
	OBSDataAutoRelease replay = obs_data_get_obj(outputs, "replay");
	s.replay = replay && busy(obs_data_get_string(replay, "state"));
	for (const auto &c : array_of(audio, "channels"))
		s.inputs[obs_data_get_string(c, "name")] = {obs_data_get_bool(c, "muted"), obs_data_get_double(c, "volumeDb")};
	OBSDataAutoRelease p = obs_data_create();
	obs_data_set_string(p, "sceneId", current.c_str());
	if (call_("source.list", p, items, err))
		for (const auto &it : array_of(items, "items"))
			s.items[obs_data_get_int(it, "itemId")] = obs_data_get_bool(it, "visible");
	OBSDataAutoRelease camera, transition;
	if (call_("virtualcam.get", none, camera, err))
		s.camera = obs_data_get_bool(camera, "active");
	if (call_("transition.list", none, transition, err)) {
		s.transition_ms = obs_data_get_int(transition, "durationMs");
		for (const auto &t : array_of(transition, "types"))
			if (std::strcmp(obs_data_get_string(t, "id"), obs_data_get_string(transition, "type")) == 0)
				s.transition = obs_data_get_string(t, "name");
	}
	s.valid = true;
	return s;
}

// Main thread: one request -> its entry in a reply (requestType, requestId, requestStatus, responseData).
obs_data_t *RemoteControl::run_request(obs_data_t *message, bool &ok)
{
	const std::string type = obs_data_get_string(message, "requestType");
	const std::string id = obs_data_get_string(message, "requestId");
	OBSDataAutoRelease in = obs_data_get_obj(message, "requestData");
	if (!in)
		in = obs_data_create();
	OBSDataAutoRelease out;
	int code = 100;
	std::string comment;
	ok = request(type, in, out, code, comment);
	obs_data_t *reply = obs_data_create();
	obs_data_set_string(reply, "requestType", type.c_str());
	obs_data_set_string(reply, "requestId", id.c_str());
	OBSDataAutoRelease status = obs_data_create();
	obs_data_set_bool(status, "result", ok);
	obs_data_set_int(status, "code", code);
	if (!comment.empty())
		obs_data_set_string(status, "comment", comment.c_str());
	obs_data_set_obj(reply, "requestStatus", status);
	if (ok && out)
		obs_data_set_obj(reply, "responseData", out);
	return reply;
}

void RemoteControl::answer(uint64_t client, const std::string &json)
{
	OBSDataAutoRelease d = obs_data_create_from_json(json.c_str());
	if (!d)
		return;
	bool ok = false;
	OBSDataAutoRelease reply = run_request(d, ok);
	queue_to(client, envelope(7, reply));
}

// RequestBatch: run one after another ("serial realtime", the protocol's default).
void RemoteControl::answer_batch(uint64_t client, const std::string &json)
{
	OBSDataAutoRelease d = obs_data_create_from_json(json.c_str());
	if (!d)
		return;
	const bool halt = obs_data_get_bool(d, "haltOnFailure");
	const auto requests = array_of(d, "requests");
	std::vector<OBSDataAutoRelease> results;
	const auto refused = [](obs_data_t *request, const char *why) {
		obs_data_t *entry = obs_data_create();
		obs_data_set_string(entry, "requestType", obs_data_get_string(request, "requestType"));
		obs_data_set_string(entry, "requestId", obs_data_get_string(request, "requestId"));
		OBSDataAutoRelease status = obs_data_create();
		obs_data_set_bool(status, "result", false);
		obs_data_set_int(status, "code", 402);
		obs_data_set_string(status, "comment", why);
		obs_data_set_obj(entry, "requestStatus", status);
		return entry;
	};
	// A batch that is too large, or asks for frame-timed execution, runs nothing and says why once.
	if (requests.size() > kMaxBatch || obs_data_get_int(d, "executionType") != 0) {
		OBSDataAutoRelease none = obs_data_create();
		results.emplace_back(refused(none, "at most 64 requests, serial realtime execution only"));
	} else {
		size_t bytes = 0;
		for (const auto &r : requests) {
			if (bytes > kMaxBatchReply) {
				results.emplace_back(refused(r, "not run: the batch reply is full"));
				continue;
			}
			bool ok = false;
			results.emplace_back(run_request(r, ok));
			bytes += text_of(results.back()).size();
			if (!ok && halt)
				break;
		}
	}
	OBSDataAutoRelease reply = obs_data_create();
	obs_data_set_string(reply, "requestId", obs_data_get_string(d, "requestId"));
	set_items(reply, "results", results);
	queue_to(client, envelope(9, reply));
}

// Main thread. Codes are obs-websocket's RequestStatus values.
bool RemoteControl::request(const std::string &type, obs_data_t *in, OBSDataAutoRelease &out, int &code, std::string &comment)
{
	const auto fail = [&](int c, const std::string &why) {
		code = c;
		comment = why;
		return false;
	};
	if (std::none_of(std::begin(kRequests), std::end(kRequests), [&](const char *r) { return type == r; }))
		return fail(204, "this request is not supported");

	OBSDataAutoRelease none = obs_data_create();
	const auto call = [&](const char *cmd, obs_data_t *params, OBSDataAutoRelease &result) {
		protocol::Error err;
		if (call_(cmd, params ? params : none.Get(), result, err))
			return true;
		code = err.code == "not_ready" ? 207 : err.code == "not_found" ? 600 : err.code == "invalid_params" ? 400 : 702;
		comment = err.message;
		return false;
	};
	const auto param = [&](const char *key, std::string &value) {
		value = obs_data_get_string(in, key);
		return !value.empty() || fail(300, std::string("missing ") + key);
	};
	out = obs_data_create();

	if (type == "GetVersion") {
		obs_data_set_string(out, "obsVersion", obs_get_version_string());
		obs_data_set_string(out, "obsWebSocketVersion", "5.5.0");
		obs_data_set_int(out, "rpcVersion", 1);
		obs_data_set_string(out, "platform", "windows");
		OBSDataArrayAutoRelease formats = obs_data_array_create();
		obs_data_set_array(out, "supportedImageFormats", formats);
		std::vector<OBSDataAutoRelease> names;
		for (const char *r : kRequests) {
			obs_data_t *n = obs_data_create();
			obs_data_set_string(n, "name", r);
			names.emplace_back(n);
		}
		set_items(out, "availableRequestNames", names); // objects, as obs_data has no string arrays
		return true;
	}

	if (type == "GetSourceScreenshot") {
		std::string name, format, error, data;
		if (!param("sourceName", name) || !param("imageFormat", format))
			return false;
		const long long w = obs_data_get_int(in, "imageWidth"), h = obs_data_get_int(in, "imageHeight");
		if ((obs_data_has_user_value(in, "imageWidth") && (w < 8 || w > 4096)) ||
		    (obs_data_has_user_value(in, "imageHeight") && (h < 8 || h > 4096)))
			return fail(402, "the image size is out of range (8 to 4096)");
		const long long quality = obs_data_has_user_value(in, "imageCompressionQuality")
						  ? obs_data_get_int(in, "imageCompressionQuality")
						  : -1;
		if (quality > 100 || quality < -1)
			return fail(402, "the quality is out of range");
		// Encoding costs the program time: a few pictures a second, all controllers together.
		const uint64_t now = GetTickCount64();
		std::erase_if(pictures_, [now](uint64_t at) { return now - at >= 1000; });
		if (pictures_.size() >= kMaxPicturesPerSecond)
			return fail(207, "too many screenshots; try again later");
		pictures_.push_back(now);
		if (!screenshot::encode(name, static_cast<uint32_t>(w), static_cast<uint32_t>(h), format,
					static_cast<int>(quality), data, error))
			return fail(error == "no picture" ? 600 : 400, error);
		if (data.size() > kMaxPicture)
			return fail(402, "the picture is too large; ask for a smaller size or jpg");
		obs_data_set_string(out, "imageData", data.c_str());
		return true;
	}
	if (type == "GetStreamServiceSettings") {
		obs_data_set_string(out, "streamServiceType", "rtmp_custom");
		OBSDataAutoRelease empty = obs_data_create(); // the address and the key stay in the program
		obs_data_set_obj(out, "streamServiceSettings", empty);
		return true;
	}
	if (type == "SetStreamServiceSettings")
		return set_service(in, code, comment);

	// ---- program statistics and settings (no paths, no addresses)
	if (type == "GetStats") {
		video_t *video = obs_get_video();
		obs_data_set_double(out, "activeFps", obs_get_active_fps());
		obs_data_set_double(out, "averageFrameRenderTime", obs_get_average_frame_time_ns() / 1000000.0);
		obs_data_set_int(out, "renderSkippedFrames", obs_get_lagged_frames());
		obs_data_set_int(out, "renderTotalFrames", obs_get_total_frames());
		obs_data_set_int(out, "outputSkippedFrames", video ? video_output_get_skipped_frames(video) : 0);
		obs_data_set_int(out, "outputTotalFrames", video ? video_output_get_total_frames(video) : 0);
		obs_data_set_double(out, "memoryUsage", os_get_proc_resident_size() / (1024.0 * 1024.0));
		return true;
	}
	if (type == "GetVideoSettings") {
		obs_video_info info{};
		if (!obs_get_video_info(&info))
			return fail(207, "video is not ready");
		obs_data_set_int(out, "baseWidth", info.base_width);
		obs_data_set_int(out, "baseHeight", info.base_height);
		obs_data_set_int(out, "outputWidth", info.output_width);
		obs_data_set_int(out, "outputHeight", info.output_height);
		obs_data_set_int(out, "fpsNumerator", info.fps_num);
		obs_data_set_int(out, "fpsDenominator", info.fps_den);
		return true;
	}
	if (type == "BroadcastCustomEvent") {
		OBSDataAutoRelease data = obs_data_get_obj(in, "eventData");
		if (!data)
			return fail(300, "missing eventData");
		if (text_of(data).size() > kMaxCustomEvent)
			return fail(402, "eventData is larger than 4 KiB");
		const uint64_t now = GetTickCount64();
		std::erase_if(custom_events_, [now](uint64_t at) { return now - at >= 1000; });
		if (custom_events_.size() >= kMaxCustomPerSecond)
			return fail(207, "too many custom events; try again later");
		custom_events_.push_back(now);
		publish("CustomEvent", kGeneral, data);
		return true;
	}
	// ---- profiles and scene collections (the program's own rules: no change of video while a stream runs)
	if (type.find("Profile") != std::string::npos || type.find("SceneCollection") != std::string::npos) {
		const bool profiles = type.find("Profile") != std::string::npos;
		OBSDataAutoRelease all, r, p = obs_data_create();
		if (!call("config.list", nullptr, all))
			return false;
		OBSDataAutoRelease kinds = obs_data_get_obj(all, "items");
		const auto rows = array_of(kinds, profiles ? "profile" : "sceneCollection");
		const std::string profile = obs_data_get_string(all, "activeProfileId");
		std::string current = profile;
		if (!profiles)
			for (const auto &row : array_of(kinds, "profile"))
				if (profile == obs_data_get_string(row, "id"))
					current = obs_data_get_string(row, "sceneCollectionId");
		const char *key = profiles ? "profileName" : "sceneCollectionName";
		if (type.rfind("Get", 0) == 0) {
			OBSDataArrayAutoRelease names = string_list(rows, "name");
			obs_data_set_array(out, profiles ? "profiles" : "sceneCollections", names);
			for (const auto &row : rows)
				if (current == obs_data_get_string(row, "id"))
					obs_data_set_string(out, profiles ? "currentProfileName" : "currentSceneCollectionName",
							    obs_data_get_string(row, "name"));
			return true;
		}
		std::string name;
		if (!param(key, name))
			return false;
		for (const auto &row : rows)
			if (name == obs_data_get_string(row, "name")) {
				const std::string id = obs_data_get_string(row, "id");
				if (id == current)
					return true;
				if (profiles) {
					obs_data_set_string(p, "id", id.c_str());
					return call("profile.apply", p, r);
				}
				OBSDataAutoRelease data = obs_data_create();
				obs_data_set_string(data, "sceneCollectionId", id.c_str());
				obs_data_set_string(p, "kind", "profile");
				obs_data_set_string(p, "id", profile.c_str());
				obs_data_set_obj(p, "data", data);
				return call("config.update", p, r);
			}
		return fail(600, profiles ? "no such profile" : "no such scene collection");
	}
	// ---- shortcuts of plugins and scripts
	if (type == "GetHotkeyList" || type == "TriggerHotkeyByName") {
		OBSDataAutoRelease list, r, p = obs_data_create();
		if (!call("hotkey.engineList", nullptr, list))
			return false;
		const auto rows = array_of(list, "hotkeys");
		if (type == "GetHotkeyList") {
			OBSDataArrayAutoRelease names = string_list(rows, "name");
			obs_data_set_array(out, "hotkeys", names);
			return true;
		}
		std::string name;
		if (!param("hotkeyName", name))
			return false;
		for (const auto &row : rows)
			if (name == obs_data_get_string(row, "name")) {
				obs_data_set_string(p, "id", obs_data_get_string(row, "id"));
				return call("hotkey.engineTrigger", p, r);
			}
		return fail(600, "no such hotkey");
	}
	// ---- filters and media playback, by source name
	if (type.find("SourceFilter") != std::string::npos || type.find("MediaInput") != std::string::npos) {
		const bool filters = type.find("SourceFilter") != std::string::npos;
		const std::string uuid = obs_data_get_string(in, filters ? "sourceUuid" : "inputUuid"),
				  name = obs_data_get_string(in, filters ? "sourceName" : "inputName");
		if (uuid.empty() && name.empty())
			return fail(300, filters ? "missing sourceName" : "missing inputName");
		OBSDataAutoRelease all, scenes, r, p = obs_data_create();
		if (!call("source.listAll", nullptr, all) || !call("scene.list", nullptr, scenes))
			return false;
		std::string id;
		for (const auto &row : array_of(all, "sources"))
			if (uuid.empty() ? name == obs_data_get_string(row, "name") : uuid == obs_data_get_string(row, "id"))
				id = obs_data_get_string(row, "id");
		for (const auto &row : array_of(scenes, "scenes")) // scenes take filters too
			if (filters && id.empty() &&
			    (uuid.empty() ? name == obs_data_get_string(row, "name") : uuid == obs_data_get_string(row, "id")))
				id = obs_data_get_string(row, "id");
		if (id.empty())
			return fail(600, "no such source");
		obs_data_set_string(p, "sourceId", id.c_str());
		if (filters) {
			if (type == "SetSourceFilterEnabled") {
				std::string filter;
				if (!param("filterName", filter))
					return false;
				if (!obs_data_has_user_value(in, "filterEnabled"))
					return fail(300, "missing filterEnabled");
				obs_data_set_string(p, "name", filter.c_str());
				obs_data_set_bool(p, "enabled", obs_data_get_bool(in, "filterEnabled"));
				return call("filter.update", p, r);
			}
			OBSDataAutoRelease list;
			if (!call("filter.list", p, list))
				return false;
			OBSDataArrayAutoRelease rows = obs_data_array_create();
			long long index = 0;
			for (const auto &f : array_of(list, "filters")) { // names and states only: settings stay in the program
				obs_data_t *row = obs_data_create();
				obs_data_set_string(row, "filterName", obs_data_get_string(f, "name"));
				obs_data_set_string(row, "filterKind", obs_data_get_string(f, "type"));
				obs_data_set_bool(row, "filterEnabled", obs_data_get_bool(f, "enabled"));
				obs_data_set_int(row, "filterIndex", index++);
				obs_data_array_push_back(rows, row);
				obs_data_release(row);
			}
			obs_data_set_array(out, "filters", rows);
			return true;
		}
		OBSDataAutoRelease media;
		if (!call("source.media", p, media))
			return false;
		if (!obs_data_get_bool(media, "controllable"))
			return fail(604, "the source does not play media");
		std::string state = obs_data_get_string(media, "state");
		if (type == "GetMediaInputStatus") {
			std::string upper = "OBS_MEDIA_STATE_";
			for (const char ch : state)
				upper += static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
			obs_data_set_string(out, "mediaState", upper.c_str());
			obs_data_set_int(out, "mediaDuration", obs_data_get_int(media, "durationMs"));
			obs_data_set_int(out, "mediaCursor", obs_data_get_int(media, "timeMs"));
			return true;
		}
		std::string action;
		if (!param("mediaAction", action))
			return false;
		const std::string prefix = "OBS_WEBSOCKET_MEDIA_INPUT_ACTION_";
		action = action.rfind(prefix, 0) == 0 ? action.substr(prefix.size()) : "";
		const char *ours = action == "RESTART"    ? "restart"
				   : action == "STOP"     ? "stop"
				   : action == "NEXT"     ? "next"
				   : action == "PREVIOUS" ? "previous"
				   : action == "PLAY"     ? "playPause"
				   : action == "PAUSE"    ? "playPause"
							  : nullptr;
		if (!ours)
			return fail(400, "unknown mediaAction");
		// This program has one play/pause switch: nothing to do when the state is already the asked one.
		if ((action == "PLAY" && state == "playing") || (action == "PAUSE" && state != "playing"))
			return true;
		obs_data_set_string(p, "action", ours);
		return call("source.mediaControl", p, r);
	}
	if (type == "SplitRecordFile") {
		OBSDataAutoRelease r;
		return call("recording.split", nullptr, r);
	}

	if (type.find("VirtualCam") != std::string::npos) {
		OBSDataAutoRelease state, r;
		if (!call("virtualcam.get", nullptr, state))
			return false;
		const bool active = obs_data_get_bool(state, "active");
		if (type == "GetVirtualCamStatus") {
			obs_data_set_bool(out, "outputActive", active);
			return true;
		}
		const bool start = type == "StartVirtualCam" || (type == "ToggleVirtualCam" && !active);
		if (type == "StartVirtualCam" && active)
			return fail(500, "already running");
		if (type == "StopVirtualCam" && !active)
			return fail(501, "not running");
		obs_data_set_bool(out, "outputActive", start);
		return call(start ? "virtualcam.start" : "virtualcam.stop", nullptr, r);
	}
	if (type.find("SceneTransition") != std::string::npos) {
		OBSDataAutoRelease list, r, p = obs_data_create();
		if (!call("transition.list", nullptr, list))
			return false;
		const std::string current = obs_data_get_string(list, "type");
		const auto types = array_of(list, "types");
		if (type == "SetCurrentSceneTransitionDuration") {
			if (!obs_data_has_user_value(in, "transitionDuration"))
				return fail(300, "missing transitionDuration");
			const long long ms = obs_data_get_int(in, "transitionDuration");
			if (ms < obs_data_get_int(list, "minDurationMs") || ms > obs_data_get_int(list, "maxDurationMs"))
				return fail(402, "the duration is out of range");
			obs_data_set_int(p, "durationMs", ms);
			return call("transition.set", p, r);
		}
		if (type == "SetCurrentSceneTransition") {
			std::string name;
			if (!param("transitionName", name))
				return false;
			for (const auto &t : types)
				if (name == obs_data_get_string(t, "name") && obs_data_get_bool(t, "available")) {
					obs_data_set_string(p, "type", obs_data_get_string(t, "id"));
					return call("transition.set", p, r);
				}
			return fail(600, "no such transition");
		}
		std::vector<OBSDataAutoRelease> rows;
		for (const auto &t : types) {
			if (!obs_data_get_bool(t, "available"))
				continue;
			const bool is_current = current == obs_data_get_string(t, "id");
			if (is_current) {
				const bool alone = type == "GetCurrentSceneTransition";
				obs_data_set_string(out, alone ? "transitionName" : "currentSceneTransitionName",
						    obs_data_get_string(t, "name"));
				obs_data_set_string(out, alone ? "transitionKind" : "currentSceneTransitionKind", current.c_str());
				if (alone) {
					obs_data_set_bool(out, "transitionFixed", obs_data_get_bool(t, "fixed"));
					obs_data_set_int(out, "transitionDuration", obs_data_get_int(list, "durationMs"));
				}
			}
			obs_data_t *row = obs_data_create();
			obs_data_set_string(row, "transitionName", obs_data_get_string(t, "name"));
			obs_data_set_string(row, "transitionKind", obs_data_get_string(t, "id"));
			obs_data_set_bool(row, "transitionFixed", obs_data_get_bool(t, "fixed"));
			rows.emplace_back(row);
		}
		if (type == "GetSceneTransitionList")
			set_items(out, "transitions", rows);
		return true;
	}

	// ---- scenes
	OBSDataAutoRelease scenes;
	const bool wants_scenes = type.find("Scene") != std::string::npos || type.find("StudioMode") != std::string::npos;
	if (wants_scenes) {
		if (!call("scene.list", nullptr, scenes))
			return false;
		const std::string current = obs_data_get_string(scenes, "currentSceneId");
		OBSDataAutoRelease studio = obs_data_get_obj(scenes, "studio");
		const bool studio_on = studio && obs_data_get_bool(studio, "enabled");
		const std::string preview = studio ? obs_data_get_string(studio, "previewSceneId") : "";
		std::map<std::string, std::string> id_of, name_of;
		std::vector<std::string> order;
		for (const auto &s : array_of(scenes, "scenes")) {
			id_of[obs_data_get_string(s, "name")] = obs_data_get_string(s, "id");
			name_of[obs_data_get_string(s, "id")] = obs_data_get_string(s, "name");
			order.push_back(obs_data_get_string(s, "id"));
		}
		const auto put = [&](obs_data_t *to, const char *prefix, const std::string &id) {
			obs_data_set_string(to, (std::string(prefix) + "Name").c_str(), name_of[id].c_str());
			obs_data_set_string(to, (std::string(prefix) + "Uuid").c_str(), id.c_str());
		};
		const auto target = [&](std::string &id) {
			const std::string uuid = obs_data_get_string(in, "sceneUuid"), name = obs_data_get_string(in, "sceneName");
			if (uuid.empty() && name.empty())
				return fail(300, "missing sceneName");
			id = !uuid.empty() ? (name_of.count(uuid) ? uuid : "") : (id_of.count(name) ? id_of[name] : "");
			return !id.empty() || fail(600, "no such scene");
		};
		OBSDataAutoRelease p = obs_data_create(), r;

		if (type == "GetSceneList") {
			std::vector<OBSDataAutoRelease> list;
			// obs-websocket lists the scenes bottom-up.
			for (size_t i = order.size(); i-- > 0;) {
				obs_data_t *s = obs_data_create();
				put(s, "scene", order[i]);
				obs_data_set_int(s, "sceneIndex", static_cast<long long>(order.size() - 1 - i));
				list.emplace_back(s);
			}
			set_items(out, "scenes", list);
			put(out, "currentProgramScene", current);
			if (studio_on)
				put(out, "currentPreviewScene", preview);
			return true;
		}
		if (type == "GetCurrentProgramScene") {
			put(out, "scene", current);
			put(out, "currentProgramScene", current);
			return true;
		}
		if (type == "GetCurrentPreviewScene") {
			if (!studio_on)
				return fail(506, "studio mode is not on");
			put(out, "scene", preview);
			put(out, "currentPreviewScene", preview);
			return true;
		}
		if (type == "GetStudioModeEnabled") {
			obs_data_set_bool(out, "studioModeEnabled", studio_on);
			return true;
		}
		if (type == "SetStudioModeEnabled") {
			if (!obs_data_has_user_value(in, "studioModeEnabled"))
				return fail(300, "missing studioModeEnabled");
			obs_data_set_bool(p, "enabled", obs_data_get_bool(in, "studioModeEnabled"));
			return call("studio.set", p, r);
		}
		if (type == "TriggerStudioModeTransition")
			return studio_on ? call("studio.transition", nullptr, r) : fail(506, "studio mode is not on");
		if (type == "CreateScene") {
			std::string name;
			if (!param("sceneName", name))
				return false;
			if (id_of.count(name))
				return fail(601, "a scene with that name exists");
			obs_data_set_string(p, "name", name.c_str());
			if (!call("scene.create", p, r))
				return false;
			obs_data_set_string(out, "sceneUuid", obs_data_get_string(r, "sceneId"));
			return true;
		}

		std::string id;
		if (!target(id))
			return false;
		obs_data_set_string(p, "sceneId", id.c_str());
		if (type == "RemoveScene")
			return call("scene.remove", p, r);
		if (type == "SetSceneName") {
			std::string name;
			if (!param("newSceneName", name))
				return false;
			if (id_of.count(name))
				return fail(601, "a scene with that name exists");
			obs_data_set_string(p, "name", name.c_str());
			return call("scene.rename", p, r);
		}
		if (type == "SetCurrentPreviewScene")
			return studio_on ? call("studio.setPreview", p, r) : fail(506, "studio mode is not on");
		if (type == "SetCurrentProgramScene") {
			if (!studio_on)
				return call("scene.select", p, r);
			return call("studio.setPreview", p, r) && (id == current || call("studio.transition", nullptr, r));
		}

		OBSDataAutoRelease items;
		if (!call("source.list", p, items))
			return false;
		const auto list = array_of(items, "items");
		if (type == "GetSceneItemList") {
			std::vector<OBSDataAutoRelease> rows;
			for (size_t i = list.size(); i-- > 0;) {
				obs_data_t *row = obs_data_create();
				obs_data_set_int(row, "sceneItemId", obs_data_get_int(list[i], "itemId"));
				obs_data_set_int(row, "sceneItemIndex", static_cast<long long>(list.size() - 1 - i));
				obs_data_set_string(row, "sourceName", obs_data_get_string(list[i], "name"));
				obs_data_set_string(row, "inputKind", obs_data_get_string(list[i], "type"));
				obs_data_set_bool(row, "sceneItemEnabled", obs_data_get_bool(list[i], "visible"));
				obs_data_set_bool(row, "sceneItemLocked", obs_data_get_bool(list[i], "locked"));
				obs_data_set_bool(row, "isGroup", obs_data_get_bool(list[i], "isGroup"));
				rows.emplace_back(row);
			}
			set_items(out, "sceneItems", rows);
			return true;
		}
		if (type == "GetSceneItemId") {
			std::string name;
			if (!param("sourceName", name))
				return false;
			for (const auto &it : list)
				if (name == obs_data_get_string(it, "name")) {
					obs_data_set_int(out, "sceneItemId", obs_data_get_int(it, "itemId"));
					return true;
				}
			return fail(600, "no such source in the scene");
		}
		if (!obs_data_has_user_value(in, "sceneItemId"))
			return fail(300, "missing sceneItemId");
		const long long item = obs_data_get_int(in, "sceneItemId");
		const auto found = std::find_if(list.begin(), list.end(),
						[item](const OBSDataAutoRelease &it) { return obs_data_get_int(it, "itemId") == item; });
		if (found == list.end())
			return fail(600, "no such scene item");
		if (type == "GetSceneItemTransform" || type == "SetSceneItemTransform") {
			obs_data_set_int(p, "itemId", item);
			// obs-websocket's names on the left, the editor's on the right.
			static constexpr const char *kNumbers[][2] = {{"positionX", "x"},       {"positionY", "y"},
								      {"scaleX", "scaleX"},     {"scaleY", "scaleY"},
								      {"rotation", "rot"},      {"boundsWidth", "boundsWidth"},
								      {"boundsHeight", "boundsHeight"}};
			static constexpr const char *kCrops[][2] = {
				{"cropLeft", "left"}, {"cropTop", "top"}, {"cropRight", "right"}, {"cropBottom", "bottom"}};
			if (type == "GetSceneItemTransform") {
				OBSDataAutoRelease t;
				if (!call("source.getTransform", p, t))
					return false;
				OBSDataAutoRelease row = obs_data_create();
				for (const auto &k : kNumbers)
					obs_data_set_double(row, k[0], obs_data_get_double(t, k[1]));
				OBSDataAutoRelease crop = obs_data_get_obj(t, "crop");
				for (const auto &k : kCrops)
					obs_data_set_int(row, k[0], obs_data_get_int(crop, k[1]));
				for (const char *k : {"width", "height"})
					obs_data_set_double(row, k, obs_data_get_double(t, k));
				for (const char *k : {"sourceWidth", "sourceHeight", "alignment"})
					obs_data_set_int(row, k, obs_data_get_int(t, k));
				obs_data_set_obj(out, "sceneItemTransform", row);
				return true;
			}
			OBSDataAutoRelease want = obs_data_get_obj(in, "sceneItemTransform");
			if (!want)
				return fail(300, "missing sceneItemTransform");
			for (const auto &k : kNumbers)
				if (obs_data_has_user_value(want, k[0]))
					obs_data_set_double(p, k[1], obs_data_get_double(want, k[0]));
			if (obs_data_has_user_value(want, "alignment"))
				obs_data_set_int(p, "alignment", obs_data_get_int(want, "alignment"));
			OBSDataAutoRelease crop = obs_data_create();
			bool cropped = false;
			for (const auto &k : kCrops)
				if (obs_data_has_user_value(want, k[0])) {
					obs_data_set_int(crop, k[1], obs_data_get_int(want, k[0]));
					cropped = true;
				}
			if (cropped)
				obs_data_set_obj(p, "crop", crop);
			return call("source.setTransform", p, r);
		}
		if (type == "GetSceneItemLocked") {
			obs_data_set_bool(out, "sceneItemLocked", obs_data_get_bool(*found, "locked"));
			return true;
		}
		if (type == "SetSceneItemLocked") {
			if (!obs_data_has_user_value(in, "sceneItemLocked"))
				return fail(300, "missing sceneItemLocked");
			obs_data_set_int(p, "itemId", item);
			obs_data_set_bool(p, "locked", obs_data_get_bool(in, "sceneItemLocked"));
			return call("source.setLocked", p, r);
		}
		if (type == "GetSceneItemEnabled") {
			obs_data_set_bool(out, "sceneItemEnabled", obs_data_get_bool(*found, "visible"));
			return true;
		}
		if (!obs_data_has_user_value(in, "sceneItemEnabled"))
			return fail(300, "missing sceneItemEnabled");
		obs_data_set_int(p, "itemId", item);
		obs_data_set_bool(p, "visible", obs_data_get_bool(in, "sceneItemEnabled"));
		obs_data_set_bool(p, "undo", false);
		return call("source.setVisible", p, r);
	}

	// ---- audio inputs (the mixer's channels)
	if (type.find("Input") != std::string::npos) {
		OBSDataAutoRelease audio;
		if (!call("audio.list", nullptr, audio))
			return false;
		const auto channels = array_of(audio, "channels");
		if (type == "GetInputList") {
			std::vector<OBSDataAutoRelease> list;
			for (const auto &c : channels) {
				obs_data_t *row = obs_data_create();
				obs_data_set_string(row, "inputName", obs_data_get_string(c, "name"));
				obs_data_set_string(row, "inputUuid", obs_data_get_string(c, "id"));
				obs_data_set_string(row, "inputKind", obs_data_get_string(c, "sourceType"));
				list.emplace_back(row);
			}
			set_items(out, "inputs", list);
			return true;
		}
		const std::string uuid = obs_data_get_string(in, "inputUuid"), name = obs_data_get_string(in, "inputName");
		if (uuid.empty() && name.empty())
			return fail(300, "missing inputName");
		const auto found = std::find_if(channels.begin(), channels.end(), [&](const OBSDataAutoRelease &c) {
			return uuid.empty() ? name == obs_data_get_string(c, "name") : uuid == obs_data_get_string(c, "id");
		});
		if (found == channels.end())
			return fail(600, "no such audio input");
		const bool muted = obs_data_get_bool(*found, "muted");
		const double db = obs_data_get_double(*found, "volumeDb");
		OBSDataAutoRelease p = obs_data_create(), r;
		obs_data_set_string(p, "id", obs_data_get_string(*found, "id"));
		if (type == "GetInputMute") {
			obs_data_set_bool(out, "inputMuted", muted);
			return true;
		}
		if (type == "SetInputMute" || type == "ToggleInputMute") {
			if (type == "SetInputMute" && !obs_data_has_user_value(in, "inputMuted"))
				return fail(300, "missing inputMuted");
			const bool next = type == "ToggleInputMute" ? !muted : obs_data_get_bool(in, "inputMuted");
			obs_data_set_bool(p, "muted", next);
			obs_data_set_bool(out, "inputMuted", next);
			obs_data_set_bool(p, "undo", false);
			return call("audio.setMuted", p, r);
		}
		if (type == "GetInputVolume") {
			obs_data_set_double(out, "inputVolumeDb", db);
			obs_data_set_double(out, "inputVolumeMul", std::pow(10.0, db / 20.0));
			return true;
		}
		double next = 0;
		if (obs_data_has_user_value(in, "inputVolumeDb"))
			next = obs_data_get_double(in, "inputVolumeDb");
		else if (obs_data_has_user_value(in, "inputVolumeMul") && obs_data_get_double(in, "inputVolumeMul") >= 0)
			next = std::max(-96.0, 20.0 * std::log10(std::max(1e-9, obs_data_get_double(in, "inputVolumeMul"))));
		else
			return fail(300, "missing inputVolumeDb");
		if (next > 26.0 || next < -96.0)
			return fail(402, "this program's volume range is -96 to 26 dB");
		obs_data_set_double(p, "volumeDb", next);
		obs_data_set_bool(p, "undo", false);
		return call("audio.setVolume", p, r);
	}

	// ---- outputs
	OBSDataAutoRelease outputs, r;
	if (!call("output.list", nullptr, outputs))
		return false;
	if (type.find("Stream") != std::string::npos) {
		bool active = false, reconnecting = false;
		double seconds = 0, bytes = 0, dropped = 0, frames = 0, congestion = 0;
		for (const auto &o : array_of(outputs, "outputs")) {
			const std::string state = obs_data_get_string(o, "state");
			if (!busy(state))
				continue;
			active = true;
			reconnecting = reconnecting || state == "Reconnecting";
			seconds = std::max(seconds, obs_data_get_double(o, "uptimeS"));
			bytes += static_cast<double>(obs_data_get_int(o, "bytesTotal"));
			dropped += static_cast<double>(obs_data_get_int(o, "droppedFrames"));
			frames += static_cast<double>(obs_data_get_int(o, "frames"));
			congestion = std::max(congestion, obs_data_get_double(o, "congestion"));
		}
		if (type == "GetStreamStatus") {
			obs_data_set_bool(out, "outputActive", active);
			obs_data_set_bool(out, "outputReconnecting", reconnecting);
			obs_data_set_string(out, "outputTimecode", timecode(seconds).c_str());
			obs_data_set_int(out, "outputDuration", static_cast<long long>(seconds * 1000));
			obs_data_set_double(out, "outputCongestion", congestion);
			obs_data_set_int(out, "outputBytes", static_cast<long long>(bytes));
			obs_data_set_int(out, "outputSkippedFrames", static_cast<long long>(dropped));
			obs_data_set_int(out, "outputTotalFrames", static_cast<long long>(frames));
			return true;
		}
		if (type == "StartStream" && active)
			return fail(500, "already streaming");
		if (type == "StopStream" && !active)
			return fail(501, "not streaming");
		const bool start = type == "StartStream" || (type == "ToggleStream" && !active);
		obs_data_set_bool(out, "outputActive", start);
		return call(start ? "output.startAll" : "output.stopAll", nullptr, r);
	}
	const bool replay = type.find("Replay") != std::string::npos;
	OBSDataAutoRelease session = obs_data_get_obj(outputs, replay ? "replay" : "recording");
	const bool active = session && busy(obs_data_get_string(session, "state"));
	const bool paused = session && obs_data_get_bool(session, "paused");
	if (type == "GetRecordStatus") {
		const double seconds = session ? obs_data_get_double(session, "uptimeS") : 0;
		obs_data_set_bool(out, "outputActive", active);
		obs_data_set_bool(out, "outputPaused", paused);
		obs_data_set_string(out, "outputTimecode", timecode(seconds).c_str());
		obs_data_set_int(out, "outputDuration", static_cast<long long>(seconds * 1000));
		obs_data_set_int(out, "outputBytes", session ? obs_data_get_int(session, "bytesTotal") : 0);
		return true;
	}
	if (type == "GetReplayBufferStatus") {
		obs_data_set_bool(out, "outputActive", active);
		return true;
	}
	if (type == "SaveReplayBuffer")
		return active ? call("replay.save", nullptr, r) : fail(501, "the replay buffer is not running");
	if (type == "CreateRecordChapter") {
		if (!active)
			return fail(501, "not recording");
		OBSDataAutoRelease params = obs_data_create();
		obs_data_set_string(params, "name", obs_data_get_string(in, "chapterName"));
		return call("recording.addChapter", params, r);
	}
	if (type == "PauseRecord" || type == "ResumeRecord" || type == "ToggleRecordPause") {
		if (!active)
			return fail(501, "not recording");
		const bool pause = type == "PauseRecord" || (type == "ToggleRecordPause" && !paused);
		if (type != "ToggleRecordPause" && pause == paused)
			return fail(pause ? 502 : 503, pause ? "already paused" : "not paused");
		obs_data_set_bool(out, "outputPaused", pause);
		return call(pause ? "recording.pause" : "recording.resume", nullptr, r);
	}
	const bool start = type.rfind("Start", 0) == 0 || (type.rfind("Toggle", 0) == 0 && !active);
	if (type.rfind("Start", 0) == 0 && active)
		return fail(500, "already running");
	if (type.rfind("Stop", 0) == 0 && !active)
		return fail(501, "not running");
	obs_data_set_bool(out, "outputActive", start);
	if (replay)
		return call(start ? "replay.start" : "replay.stop", nullptr, r);
	return call(start ? "recording.start" : "recording.stop", nullptr, r);
}

// The address and key of the profile's first channel, through the same checks as the program's own screens.
bool RemoteControl::set_service(obs_data_t *in, int &code, std::string &comment)
{
	const auto fail = [&](int c, const std::string &why) {
		code = c;
		comment = why;
		return false;
	};
	if (!allow_service_)
		return fail(703, "changing the stream settings is turned off in this program");
	const std::string kind = obs_data_get_string(in, "streamServiceType");
	OBSDataAutoRelease settings = obs_data_get_obj(in, "streamServiceSettings");
	const std::string server = settings ? obs_data_get_string(settings, "server") : "";
	std::string key = settings ? obs_data_get_string(settings, "key") : "";
	if (kind != "rtmp_custom" || (server.empty() && key.empty()))
		return fail(400, "only rtmp_custom with a server or a key is supported");

	protocol::Error err;
	OBSDataAutoRelease none = obs_data_create(), outputs, all, result;
	if (!call_("output.list", none, outputs, err) || !call_("config.list", none, all, err))
		return fail(702, err.message);
	for (const auto &o : array_of(outputs, "outputs"))
		if (busy(obs_data_get_string(o, "state")))
			return fail(500, "a stream is running");
	const std::string active = obs_data_get_string(all, "activeProfileId");
	OBSDataAutoRelease items = obs_data_get_obj(all, "items");
	std::string preset;
	for (const auto &p : array_of(items, "profile"))
		if (active == obs_data_get_string(p, "id"))
			for (const auto &o : array_of(p, "outputs"))
				if (preset.empty())
					preset = obs_data_get_string(o, "streamPresetId");
	if (preset.empty())
		return fail(600, "the profile has no stream channel");
	// What is stored for the channel goes wherever the address points: another computer needs its key sent along,
	// and a channel with a sign-in password is not moved at all.
	const auto listed = [&](const char *list) {
		const auto stored = array_of(all, list);
		return std::any_of(stored.begin(), stored.end(), [&](const auto &k) { return preset == obs_data_get_string(k, "id"); });
	};
	std::string previous;
	for (const auto &p : array_of(items, "streamPreset")) {
		if (preset != obs_data_get_string(p, "id"))
			continue;
		OBSDataAutoRelease service = obs_data_get_obj(p, "service"), values = obs_data_get_obj(service, "settings");
		previous = obs_data_get_string(values, "server");
	}
	if (!server.empty()) {
		const auto host = [](const std::string &url) {
			const size_t mark = url.find("://");
			const std::string rest = mark == std::string::npos ? url : url.substr(mark + 3);
			std::string h = url.substr(0, mark == std::string::npos ? 0 : mark) + "|" + rest.substr(0, rest.find('/'));
			std::transform(h.begin(), h.end(), h.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
			return h;
		};
		if (host(server) != host(previous)) {
			if (listed("passwords"))
				return fail(703, "this channel signs in with a password: change its server in the program");
			if (key.empty() && listed("secrets"))
				return fail(703, "a new server needs its key in the same request");
		}
	}
	// Checked before the address changes, so that a key that cannot be stored does not leave the old one there.
	if (key.size() > credential_store::kMaxSecretBytes ||
	    std::any_of(key.begin(), key.end(), [](unsigned char c) { return c < 0x20 || c == 0x7F; }))
		return fail(400, "the key is too long or holds control characters");
	const auto set_server = [&](const std::string &address) {
		OBSDataAutoRelease p = obs_data_create(), data = obs_data_create(), service = obs_data_create(),
				   values = obs_data_create(), done;
		obs_data_set_string(p, "kind", "streamPreset");
		obs_data_set_string(p, "id", preset.c_str());
		obs_data_set_string(service, "adapter", "custom-rtmp");
		obs_data_set_string(values, "server", address.c_str());
		obs_data_set_obj(service, "settings", values);
		obs_data_set_obj(data, "service", service);
		obs_data_set_obj(p, "data", data);
		return call_("config.update", p, done, err);
	};
	if (!server.empty() && !set_server(server))
		return fail(err.code == "invalid_params" ? 400 : 702, err.message);
	if (!key.empty()) {
		OBSDataAutoRelease p = obs_data_create(), done;
		obs_data_set_string(p, "presetId", preset.c_str());
		obs_data_set_string(p, "value", key.c_str());
		SecureZeroMemory(key.data(), key.size());
		if (!call_("secret.set", p, done, err)) {
			const int c = err.code == "invalid_params" ? 400 : 702;
			const std::string why = err.message;
			if (!server.empty() && !previous.empty())
				set_server(previous); // the old key must not stay with the new address
			return fail(c, why);
		}
	}
	return true;
}

obs_data_t *RemoteControl::status() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_bool(d, "enabled", enabled_);
	obs_data_set_bool(d, "external", external_);
	obs_data_set_bool(d, "allowService", allow_service_);
	obs_data_set_int(d, "port", port_);
	obs_data_set_bool(d, "listening", running_.load());
	obs_data_set_string(d, "error", error_.c_str());
	obs_data_set_bool(d, "hasPassword", credential_store::exists(kSecretId));
	long long clients = 0;
	{
		std::lock_guard<std::mutex> lock(mutex_);
		for (const auto &c : clients_)
			clients += c->identified ? 1 : 0;
	}
	obs_data_set_int(d, "clients", clients);
	return d;
}

bool RemoteControl::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd == "websocket.get") {
		result = status();
		return true;
	}
	if (req.cmd == "websocket.set") {
		bool enabled = false, external = false;
		int64_t port = 0;
		if (!protocol::get_bool(req.params, "enabled", enabled, err) || !protocol::get_bool(req.params, "external", external, err) ||
		    !protocol::get_int(req.params, "port", port, err))
			return false;
		if (port < 1024 || port > 65535) {
			err = {"invalid_params", "websocket_port|"};
			return false;
		}
		if (enabled && !credential_store::exists(kSecretId)) {
			err = {"rejected", "websocket_no_password|"};
			return false;
		}
		stop();
		const bool was_enabled = enabled_, was_external = external_;
		const int was_port = port_;
		enabled_ = enabled;
		external_ = external;
		const bool was_allowed = allow_service_;
		if (obs_data_has_user_value(req.params, "allowService"))
			allow_service_ = obs_data_get_bool(req.params, "allowService");
		port_ = static_cast<int>(port);
		if (!save()) {
			enabled_ = was_enabled;
			external_ = was_external;
			allow_service_ = was_allowed;
			port_ = was_port;
			start();
			err = {"internal", "save_failed|websocket.json"};
			return false;
		}
		start();
		result = status();
		return true;
	}
	if (req.cmd == "websocket.setPassword") {
		std::string password;
		const bool generate = !obs_data_has_user_value(req.params, "password");
		if (!generate && !protocol::get_string(req.params, "password", password, err, 128))
			return false;
		if (generate)
			password = random_text(18);
		if (password.size() < 8) {
			err = {"invalid_params", "websocket_short_password|"};
			return false;
		}
		std::string why;
		if (!credential_store::set(kSecretId, password, why, "remote control password")) {
			err = {"internal", "save_failed|" + why};
			return false;
		}
		start(); // controllers using the old password are disconnected
		OBSDataAutoRelease d = status();
		if (generate)
			obs_data_set_string(d, "password", password.c_str()); // shown once, to be copied into the controller
		result = std::move(d);
		return true;
	}
	err = {"unknown_command", "not handled: " + req.cmd};
	return false;
}
