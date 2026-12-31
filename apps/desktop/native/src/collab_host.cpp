#include "collab_host.hpp"

#include "credential_store.hpp"
#include "engine_controller.hpp"
#include "host_log.hpp"
#include "webview_host.hpp"

#include <graphics/vec4.h>
#include <media-io/audio-io.h>
#include <winhttp.h>

#include <algorithm>
#include <chrono>
#include <cstring>
#include <fstream>
#include <sstream>

namespace {

constexpr const char *kKeyId = "collab:host-key";
constexpr const char *kLiveKitKey = "collab:livekit-key";
constexpr const char *kLiveKitSecret = "collab:livekit-secret";
constexpr const char *kLocalUrl = "http://127.0.0.1:7890";

std::string utf8_of(const std::filesystem::path &p)
{
	const auto u = p.u8string();
	return std::string(reinterpret_cast<const char *>(u.data()), u.size());
}

std::string file_text(const std::filesystem::path &file)
{
	std::ifstream in(file, std::ios::binary);
	std::ostringstream text;
	text << in.rdbuf();
	return text.str();
}

// The server's environment: this program's, plus where the bundled programs are and, when set, the external LiveKit.
std::vector<wchar_t> environment_with(const std::vector<std::pair<std::wstring, std::wstring>> &extra)
{
	std::vector<wchar_t> block;
	wchar_t *own = GetEnvironmentStringsW();
	for (const wchar_t *p = own; p && *p; p += wcslen(p) + 1)
		if (wcsncmp(p, L"ONFRAME_", 8) != 0 && wcsncmp(p, L"NODE_", 5) != 0)
			block.insert(block.end(), p, p + wcslen(p) + 1);
	if (own)
		FreeEnvironmentStringsW(own);
	for (const auto &[name, value] : extra) {
		const std::wstring line = name + L"=" + value;
		block.insert(block.end(), line.begin(), line.end());
		block.push_back(0);
	}
	block.push_back(0);
	return block;
}
constexpr uint32_t kMaxWidth = 1280, kMaxHeight = 720, kSlots = 3;
constexpr size_t kSlotBytes = size_t(kMaxWidth) * kMaxHeight * 4;
constexpr size_t kAudioSamples = 48000; // ring of mono float samples
constexpr size_t kSharedBytes = kSlots * kSlotBytes + kAudioSamples * sizeof(float);
constexpr size_t kMaxReply = 1024 * 1024;

std::wstring widen(const std::string &s)
{
	const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
	std::wstring w(static_cast<size_t>(n), L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
	return w;
}

// https anywhere, plain http only to this computer (the host key travels with every request).
bool usable_url(const std::string &url)
{
	const auto host_of = [&](size_t skip) {
		const std::string rest = url.substr(skip);
		return rest.substr(0, rest.find_first_of(":/"));
	};
	for (const char c : url)
		if (static_cast<unsigned char>(c) <= 0x20 || c == '@' || c == '?' || c == '#')
			return false;
	if (url.rfind("https://", 0) == 0)
		return !host_of(8).empty();
	if (url.rfind("http://", 0) != 0)
		return false;
	const std::string host = host_of(7);
	return host == "127.0.0.1" || host == "localhost";
}

// Outside access (server external.mjs): only known fields of the expected shape are kept. Paths are the user's
// certificate and key files; their content is read by the server only.
bool external_settings(obs_data_t *in, OBSDataAutoRelease &out)
{
	out = obs_data_create();
	const auto text = [&](const char *name, size_t max, const char *allowed) {
		if (!obs_data_has_user_value(in, name))
			return true;
		const std::string v = obs_data_get_string(in, name);
		if (v.size() > max || (allowed && v.find_first_not_of(allowed) != std::string::npos) ||
		    std::any_of(v.begin(), v.end(), [](unsigned char c) { return c < 0x20; }))
			return false;
		if (!v.empty())
			obs_data_set_string(out, name, v.c_str());
		return true;
	};
	const auto port = [&](const char *name, long long lowest) {
		if (!obs_data_has_user_value(in, name))
			return true;
		const long long v = obs_data_get_int(in, name);
		if (v < lowest || v > 65535)
			return false;
		obs_data_set_int(out, name, v);
		return true;
	};
	for (const char *name : {"enabled", "turn"})
		if (obs_data_has_user_value(in, name))
			obs_data_set_bool(out, name, obs_data_get_bool(in, name));
	constexpr const char *kName = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-";
	constexpr const char *kAddress = "0123456789.";
	return text("host", 253, kName) && text("cert", 500, nullptr) && text("key", 500, nullptr) &&
	       text("lanIp", 15, kAddress) && text("publicIp", 15, kAddress) && port("port", 1) && port("turnTlsPort", 0);
}

struct Handle {
	HINTERNET h = nullptr;
	~Handle()
	{
		if (h)
			WinHttpCloseHandle(h);
	}
};

// status 0 = the server could not be reached.
void http_request(const std::string &method, const std::string &url, const std::string &auth, const std::string &body,
		  DWORD &status, std::string &reply)
{
	status = 0;
	const std::wstring wurl = widen(url);
	URL_COMPONENTSW uc{};
	uc.dwStructSize = sizeof uc;
	wchar_t host[256] = {}, path[1024] = {};
	uc.lpszHostName = host;
	uc.dwHostNameLength = 256;
	uc.lpszUrlPath = path;
	uc.dwUrlPathLength = 1024;
	if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc))
		return;
	Handle session, conn, req;
	session.h = WinHttpOpen(L"OnframeCollab/1", WINHTTP_ACCESS_TYPE_NO_PROXY, nullptr, nullptr, 0);
	if (!session.h)
		return;
	WinHttpSetTimeouts(session.h, 3000, 3000, 5000, 5000);
	conn.h = WinHttpConnect(session.h, host, uc.nPort, 0);
	if (!conn.h)
		return;
	const bool secure = uc.nScheme == INTERNET_SCHEME_HTTPS;
	req.h = WinHttpOpenRequest(conn.h, widen(method).c_str(), path, nullptr, WINHTTP_NO_REFERER,
				   WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0);
	if (!req.h)
		return;
	DWORD disable = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
	WinHttpSetOption(req.h, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof disable);
	std::wstring headers = auth.empty() ? std::wstring() : widen(auth) + L"\r\n";
	headers += L"Content-Type: application/json";
	if (!WinHttpSendRequest(req.h, headers.c_str(), static_cast<DWORD>(headers.size()),
				body.empty() ? nullptr : const_cast<char *>(body.data()), static_cast<DWORD>(body.size()),
				static_cast<DWORD>(body.size()), 0) ||
	    !WinHttpReceiveResponse(req.h, nullptr))
		return;
	DWORD code = 0, size = sizeof code;
	WinHttpQueryHeaders(req.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &code, &size, nullptr);
	for (;;) {
		DWORD available = 0;
		if (!WinHttpQueryDataAvailable(req.h, &available) || available == 0 || reply.size() + available > kMaxReply)
			break;
		const size_t at = reply.size();
		reply.resize(at + available);
		DWORD got = 0;
		if (!WinHttpReadData(req.h, reply.data() + at, available, &got))
			got = 0;
		reply.resize(at + got);
	}
	status = code;
}

} // namespace

// ---------------------------------------------------------------- feed

struct CollabHost::Audio {
	obs_source_t *source = nullptr; // strong reference
	std::mutex mutex;
	std::deque<float> samples;
	ULONGLONG last = 0;

	static void capture(void *param, obs_source_t *source, const struct audio_data *data, bool muted)
	{
		auto *self = static_cast<Audio *>(param);
		const size_t channels = audio_output_get_channels(obs_get_audio());
		const float volume = muted ? 0.0f : obs_source_get_volume(source);
		std::lock_guard<std::mutex> lock(self->mutex);
		for (uint32_t i = 0; i < data->frames; ++i) {
			float sum = 0;
			size_t n = 0;
			for (size_t c = 0; c < channels; ++c)
				if (data->data[c]) {
					sum += reinterpret_cast<const float *>(data->data[c])[i];
					++n;
				}
			self->samples.push_back(n ? sum / float(n) * volume : 0.0f);
		}
		while (self->samples.size() > 9600) // 200 ms: an unread queue must not become a delay
			self->samples.pop_front();
		self->last = GetTickCount64();
	}
	~Audio()
	{
		obs_source_remove_audio_capture_callback(source, capture, this);
		obs_source_dec_showing(source);
		obs_source_release(source);
	}
};

struct CollabHost::Video {
	obs_source_t *source = nullptr; // strong reference
	uint32_t max_width = 640, max_height = 360;
	uint64_t interval_ns = 33333333, next_ns = 0;
	// graphics thread only
	gs_texrender_t *render = nullptr;
	gs_stagesurf_t *stage = nullptr;
	uint32_t stage_width = 0, stage_height = 0;
	bool staged = false;
	// shared with the UI thread
	std::mutex mutex;
	std::vector<uint8_t> pixels;
	uint32_t width = 0, height = 0;
	bool fresh = false;

	static void draw(void *param, uint32_t, uint32_t)
	{
		auto *self = static_cast<Video *>(param);
		const uint64_t now = obs_get_video_frame_time();
		if (now < self->next_ns)
			return;
		self->next_ns = (std::max)(self->next_ns + self->interval_ns, now);

		// The picture staged last time is ready now: copying it does not stall the graphics card.
		if (self->staged) {
			uint8_t *data = nullptr;
			uint32_t line = 0;
			if (gs_stagesurface_map(self->stage, &data, &line)) {
				std::lock_guard<std::mutex> lock(self->mutex);
				self->width = self->stage_width;
				self->height = self->stage_height;
				self->pixels.resize(size_t(self->width) * self->height * 4);
				for (uint32_t y = 0; y < self->height; ++y)
					std::memcpy(&self->pixels[size_t(y) * self->width * 4], data + size_t(y) * line,
						    size_t(self->width) * 4);
				self->fresh = true;
				gs_stagesurface_unmap(self->stage);
			}
			self->staged = false;
		}

		const uint32_t sw = obs_source_get_width(self->source), sh = obs_source_get_height(self->source);
		if (!sw || !sh || obs_source_removed(self->source))
			return;
		const double scale = (std::min)({1.0, double(self->max_width) / sw, double(self->max_height) / sh});
		const uint32_t w = (std::max)(2u, uint32_t(sw * scale) & ~1u), h = (std::max)(2u, uint32_t(sh * scale) & ~1u);
		if (w != self->stage_width || h != self->stage_height) {
			gs_stagesurface_destroy(self->stage);
			self->stage = gs_stagesurface_create(w, h, GS_BGRA);
			self->stage_width = w;
			self->stage_height = h;
		}
		if (!self->render)
			self->render = gs_texrender_create(GS_BGRA, GS_ZS_NONE);
		gs_texrender_reset(self->render);
		if (!self->stage || !gs_texrender_begin(self->render, w, h))
			return;
		vec4 clear;
		vec4_zero(&clear);
		gs_clear(GS_CLEAR_COLOR, &clear, 0.0f, 0);
		gs_ortho(0.0f, float(sw), 0.0f, float(sh), -100.0f, 100.0f);
		gs_blend_state_push();
		gs_blend_function(GS_BLEND_ONE, GS_BLEND_INVSRCALPHA);
		obs_source_video_render(self->source);
		gs_blend_state_pop();
		gs_texrender_end(self->render);
		gs_stage_texture(self->stage, gs_texrender_get_texture(self->render));
		self->staged = true;
	}
	~Video()
	{
		obs_remove_main_render_callback(draw, this); // returns once the graphics thread is out of it
		obs_enter_graphics();
		gs_texrender_destroy(render);
		gs_stagesurface_destroy(stage);
		obs_leave_graphics();
		obs_source_dec_showing(source);
		obs_source_release(source);
	}
};

// ---------------------------------------------------------------- watching outside inputs

struct CollabHost::Watch {
	obs_source_t *source = nullptr; // strong reference
	std::atomic<ULONGLONG> audio_at{0};
	ULONGLONG video_at = 0, seen_at = 0, asked_at = 0, quiet_until = 0;
	uint64_t frame_time = 0;
	bool primed = false, was_receiving = false, had_picture = false;

	static void capture(void *param, obs_source_t *, const struct audio_data *, bool)
	{
		static_cast<Watch *>(param)->audio_at = GetTickCount64();
	}
	void sample(ULONGLONG now)
	{
		if (obs_source_frame *frame = obs_source_get_frame(source)) {
			// A picture already there when watching begins proves nothing: only a new one does.
			if (primed && frame->timestamp != frame_time)
				video_at = now;
			frame_time = frame->timestamp;
			primed = true;
			obs_source_release_frame(source, frame);
		}
	}
	~Watch()
	{
		obs_source_remove_audio_capture_callback(source, capture, this);
		obs_source_release(source);
	}
};

// ---------------------------------------------------------------- host

CollabHost::CollabHost(HWND hwnd, UINT message, std::filesystem::path config_file, std::filesystem::path data_dir,
		       std::filesystem::path bundle_dir, WebViewHost &web)
	: hwnd_(hwnd),
	  message_(message),
	  config_file_(std::move(config_file)),
	  data_dir_(std::move(data_dir)),
	  bundle_dir_(std::move(bundle_dir)),
	  web_(web)
{
}

CollabHost::~CollabHost()
{
	stop();
}

void CollabHost::stop()
{
	stop_feed();
	watches_.clear();
	for (auto &t : requests_)
		if (t.joinable())
			t.join();
	requests_.clear();
	stop_server();
}

OBSDataAutoRelease CollabHost::config() const
{
	OBSDataAutoRelease d = obs_data_create_from_json(file_text(config_file_).c_str());
	return d ? std::move(d) : OBSDataAutoRelease(obs_data_create());
}

// "local" (default): this program runs the server while a room is open. "remote": a server that is already running.
bool CollabHost::local_mode() const
{
	OBSDataAutoRelease d = config();
	return std::string(obs_data_get_string(d, "mode")) != "remote";
}

std::string CollabHost::server_url() const
{
	if (local_mode())
		return kLocalUrl;
	OBSDataAutoRelease d = config();
	const std::string url = obs_data_get_string(d, "serverUrl");
	return usable_url(url) ? url : kLocalUrl;
}

std::string CollabHost::local_key() const
{
	OBSDataAutoRelease d = obs_data_create_from_json(file_text(data_dir_ / L"secrets.json").c_str());
	return d ? obs_data_get_string(d, "hostKey") : "";
}

bool CollabHost::server_running()
{
	return server_ && WaitForSingleObject(server_, 0) == WAIT_TIMEOUT;
}

bool CollabHost::start_server(protocol::Error &err)
{
	if (server_running())
		return true;
	stop_server();
	const auto node = bundle_dir_ / L"bin" / L"node.exe";
	const auto script = bundle_dir_ / L"collab-server" / L"src" / L"server.mjs";
	std::error_code ec;
	if (!std::filesystem::exists(node, ec) || !std::filesystem::exists(script, ec)) {
		err = {"rejected", "collab_no_bundle|"};
		return false;
	}
	std::filesystem::create_directories(data_dir_, ec);
	std::vector<std::pair<std::wstring, std::wstring>> extra = {
		{L"ONFRAME_LIVEKIT_EXE", (bundle_dir_ / L"bin" / L"livekit-server.exe").wstring()},
		{L"ONFRAME_MEDIAMTX_EXE", (bundle_dir_ / L"bin" / L"mediamtx.exe").wstring()},
	};
	OBSDataAutoRelease d = config();
	const std::string external = obs_data_get_string(d, "livekitUrl");
	if (!external.empty()) {
		std::string key, secret;
		if (!credential_store::get(kLiveKitKey, key) || !credential_store::get(kLiveKitSecret, secret)) {
			err = {"rejected", "collab_no_livekit_key|"};
			return false;
		}
		extra.emplace_back(L"ONFRAME_LIVEKIT_URL", widen(external));
		extra.emplace_back(L"ONFRAME_LIVEKIT_API_KEY", widen(key));
		extra.emplace_back(L"ONFRAME_LIVEKIT_API_SECRET", widen(secret));
	}

	OBSDataAutoRelease outside = obs_data_get_obj(d, "external");
	if (outside && obs_data_get_bool(outside, "enabled"))
		extra.emplace_back(L"ONFRAME_EXTERNAL", widen(obs_data_get_json(outside)));

	job_ = CreateJobObjectW(nullptr, nullptr);
	JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
	limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
	SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
	HANDLE log = CreateFileW((data_dir_ / L"server.log").c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
				 &inherit, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
	if (!job_ || !SetInformationJobObject(job_, JobObjectExtendedLimitInformation, &limits, sizeof limits) ||
	    log == INVALID_HANDLE_VALUE) {
		if (log != INVALID_HANDLE_VALUE)
			CloseHandle(log);
		stop_server();
		err = {"internal", "collab_start_failed|"};
		return false;
	}
	std::wstring command = L"\"" + node.wstring() + L"\" \"" + script.wstring() + L"\" --data \"" + data_dir_.wstring() + L"\"";
	std::vector<wchar_t> block = environment_with(extra);
	// Only the log handle is inherited.
	SIZE_T size = 0;
	InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
	std::vector<unsigned char> memory(size);
	STARTUPINFOEXW si{};
	si.StartupInfo.cb = sizeof si;
	si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
	si.StartupInfo.hStdOutput = log;
	si.StartupInfo.hStdError = log;
	si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory.data());
	PROCESS_INFORMATION pi{};
	bool started = false;
	if (InitializeProcThreadAttributeList(si.lpAttributeList, 1, 0, &size)) {
		if (UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &log, sizeof log,
					      nullptr, nullptr))
			started = CreateProcessW(node.c_str(), command.data(), nullptr, nullptr, TRUE,
						 CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
							 EXTENDED_STARTUPINFO_PRESENT,
						 block.data(), bundle_dir_.c_str(), &si.StartupInfo, &pi) != 0;
		DeleteProcThreadAttributeList(si.lpAttributeList);
	}
	SecureZeroMemory(block.data(), block.size() * sizeof(wchar_t));
	CloseHandle(log);
	if (started && !AssignProcessToJobObject(job_, pi.hProcess)) {
		TerminateProcess(pi.hProcess, 1);
		started = false;
		CloseHandle(pi.hThread);
		CloseHandle(pi.hProcess);
	}
	if (!started) {
		stop_server();
		err = {"internal", "collab_start_failed|"};
		return false;
	}
	ResumeThread(pi.hThread);
	CloseHandle(pi.hThread);
	server_ = pi.hProcess;
	host_log::info("collab: local server started (pid %lu)", pi.dwProcessId);
	return true;
}

void CollabHost::stop_server()
{
	if (job_) {
		TerminateJobObject(job_, 0); // only the processes this program started
		CloseHandle(job_);
		job_ = nullptr;
		if (server_)
			host_log::info("collab: local server stopped");
	}
	if (server_) {
		WaitForSingleObject(server_, 3000);
		CloseHandle(server_);
		server_ = nullptr;
	}
}

bool CollabHost::handle(const protocol::Request &req, const std::string &panel, EngineController *engine,
			OBSDataAutoRelease &result, protocol::Error &err)
{
	const auto describe = [&] {
		OBSDataAutoRelease d = config();
		result = obs_data_create();
		std::error_code ec;
		obs_data_set_string(result, "mode", local_mode() ? "local" : "remote");
		obs_data_set_string(result, "serverUrl", server_url().c_str());
		obs_data_set_bool(result, "hasKey", local_mode() || credential_store::exists(kKeyId));
		obs_data_set_string(result, "livekitUrl", obs_data_get_string(d, "livekitUrl"));
		obs_data_set_bool(result, "hasLivekitKey",
				  credential_store::exists(kLiveKitKey) && credential_store::exists(kLiveKitSecret));
		obs_data_set_bool(result, "bundled", std::filesystem::exists(bundle_dir_ / L"bin" / L"livekit-server.exe", ec));
		obs_data_set_bool(result, "running", server_running());
		OBSDataAutoRelease outside = obs_data_get_obj(d, "external");
		if (outside)
			obs_data_set_obj(result, "external", outside);
	};
	if (req.cmd == "collab.get") {
		describe();
		return true;
	}
	if (req.cmd == "collab.server") {
		std::string action;
		if (!protocol::get_string(req.params, "action", action, err, 8))
			return true;
		if (action == "start") {
			if (local_mode() && !start_server(err))
				return true;
		} else if (action == "stop") {
			stop_server();
		} else if (action != "status") {
			err = {"invalid_params", "invalid|action"};
			return true;
		}
		describe();
		return true;
	}
	if (req.cmd == "collab.set") {
		OBSDataAutoRelease d = config();
		const auto text = [&](const char *name, std::string &out) {
			if (!obs_data_has_user_value(req.params, name))
				return false;
			out = obs_data_get_string(req.params, name);
			return true;
		};
		const auto keep = [&](const char *id, const std::string &value, const char *comment) {
			const bool clean = value.size() <= 200 &&
					   std::all_of(value.begin(), value.end(), [](unsigned char c) { return c > 0x20 && c < 0x7F; });
			std::string error;
			if (!clean) {
				err = {"invalid_params", "invalid|key"};
				return false;
			}
			if (value.empty())
				credential_store::remove(id);
			else if (!credential_store::set(id, value, error, comment)) {
				err = {"rejected", "credential|" + error};
				return false;
			}
			return true;
		};
		std::string value;
		if (text("mode", value)) {
			if (value != "local" && value != "remote") {
				err = {"invalid_params", "invalid|mode"};
				return true;
			}
			obs_data_set_string(d, "mode", value.c_str());
		}
		if (text("serverUrl", value)) {
			while (!value.empty() && value.back() == '/')
				value.pop_back();
			if (!usable_url(value)) {
				err = {"invalid_params", "invalid|serverUrl"};
				return true;
			}
			obs_data_set_string(d, "serverUrl", value.c_str());
		}
		if (text("livekitUrl", value)) {
			while (!value.empty() && value.back() == '/')
				value.pop_back();
			// An external LiveKit: wss anywhere, plain ws only to this computer.
			if (!value.empty() && !(value.rfind("ws", 0) == 0 && usable_url("http" + value.substr(2)))) {
				err = {"invalid_params", "invalid|livekitUrl"};
				return true;
			}
			obs_data_set_string(d, "livekitUrl", value.c_str());
		}
		if (obs_data_has_user_value(req.params, "external")) {
			OBSDataAutoRelease in = obs_data_get_obj(req.params, "external");
			OBSDataAutoRelease kept;
			if (!in || !external_settings(in, kept)) {
				err = {"invalid_params", "invalid|external"};
				return true;
			}
			obs_data_set_obj(d, "external", kept);
		}
		if ((text("hostKey", value) && !keep(kKeyId, value, "co-broadcast server host key")) ||
		    (text("livekitKey", value) && !keep(kLiveKitKey, value, "external LiveKit API key")) ||
		    (text("livekitSecret", value) && !keep(kLiveKitSecret, value, "external LiveKit API secret")))
			return true;
		if (!obs_data_save_json(d, utf8_of(config_file_).c_str())) {
			err = {"internal", "write_failed|"};
			return true;
		}
		describe();
		return true;
	}
	// The participant's side: the guest endpoints of the server named in an invite link (no host key).
	if (req.cmd == "collab.api" || req.cmd == "collab.guest") {
		const bool guest = req.cmd == "collab.guest";
		std::string method, path, key;
		OBSDataAutoRelease body;
		if (!protocol::get_string(req.params, "method", method, err, 8) ||
		    !protocol::get_string(req.params, "path", path, err, 200) ||
		    !protocol::get_object(req.params, "body", body, err, true))
			return true;
		const bool plain = !path.empty() && path[0] == '/' && std::all_of(path.begin(), path.end(), [](unsigned char c) {
			return std::isalnum(c) || c == '/' || c == '-' || c == '_';
		});
		if ((method != "GET" && method != "POST" && method != "DELETE") || !plain) {
			err = {"invalid_params", "invalid|request"};
			return true;
		}
		std::string base, auth;
		if (guest) {
			base = obs_data_get_string(req.params, "url");
			const std::string ticket = obs_data_get_string(req.params, "ticket");
			const bool clean = ticket.size() <= 128 && std::all_of(ticket.begin(), ticket.end(), [](unsigned char c) {
				return std::isalnum(c) || c == '-' || c == '_';
			});
			if (!usable_url(base) || !clean || (path != "/join" && path.rfind("/me/", 0) != 0)) {
				err = {"invalid_params", "invalid|invite"};
				return true;
			}
			if (!ticket.empty())
				auth = "x-ticket: " + ticket;
		} else {
			if (local_mode())
				key = local_key();
			else
				credential_store::get(kKeyId, key);
			if (key.empty() && local_mode() && server_running()) {
				// The server writes its key while starting: until then it cannot be reached.
				result = obs_data_create();
				obs_data_set_int(result, "status", 0);
				obs_data_set_string(result, "body", "");
				return true;
			}
			if (key.empty()) {
				err = {"rejected", "collab_no_key|"};
				return true;
			}
			base = server_url();
			auth = "Authorization: Bearer " + key;
		}
		const std::string url = base + "/api" + path;
		const std::string sent = body ? obs_data_get_json(body) : "";
		requests_.emplace_back([this, id = req.id, panel, method, url, auth, sent] {
			DWORD status = 0;
			std::string reply;
			http_request(method, url, auth, sent, status, reply);
			OBSDataAutoRelease r = obs_data_create();
			obs_data_set_int(r, "status", status);
			obs_data_set_string(r, "body", reply.c_str());
			{
				std::lock_guard<std::mutex> lock(replies_mutex_);
				replies_.push_back({id, panel, OBSData(r.Get()), std::this_thread::get_id()});
			}
			PostMessageW(hwnd_, message_, 0, 0);
		});
		return false;
	}
	if (!engine) {
		err = {"not_ready", "engine is starting"};
		return true;
	}
	if (req.cmd == "collab.feed")
		start_feed(req, *engine, result, err);
	else if (req.cmd == "collab.sourceState")
		source_states(req, *engine, result, err);
	else
		err = {"unknown_command", req.cmd};
	return true;
}

// params: {videoId: "" = none, audio: [{id}], width, height, fps}. Both empty stops the feed.
bool CollabHost::start_feed(const protocol::Request &req, EngineController &engine, OBSDataAutoRelease &result,
			    protocol::Error &err)
{
	stop_feed();
	const std::string video_id = obs_data_get_string(req.params, "videoId");
	OBSDataArrayAutoRelease list = obs_data_get_array(req.params, "audio");
	std::vector<obs_source_t *> sounds;
	for (size_t i = 0; i < obs_data_array_count(list) && sounds.size() < 8; ++i) {
		OBSDataAutoRelease one = obs_data_array_item(list, i);
		if (obs_source_t *s = engine.mixer_source(obs_data_get_string(one, "id")))
			if (std::find(sounds.begin(), sounds.end(), s) == sounds.end())
				sounds.push_back(s);
	}
	// "program": the finished broadcast picture (an Onframe guest may send that instead of one source).
	OBSSourceAutoRelease program = video_id == "program" ? obs_get_output_source(0) : nullptr;
	obs_source_t *picture = video_id.empty() ? nullptr : program ? program.Get() : engine.projector_source(video_id);
	result = obs_data_create();
	obs_data_set_int(result, "sampleRate", audio_output_get_sample_rate(obs_get_audio()));
	obs_data_set_bool(result, "video", picture != nullptr);
	obs_data_set_int(result, "audio", static_cast<long long>(sounds.size()));
	if (!picture && sounds.empty())
		return true;
	OBSDataAutoRelease about = obs_data_create();
	obs_data_set_string(about, "type", "collab.feed");
	obs_data_set_int(about, "slots", kSlots);
	obs_data_set_int(about, "slotBytes", static_cast<long long>(kSlotBytes));
	obs_data_set_int(about, "audioSamples", static_cast<long long>(kAudioSamples));
	obs_data_set_int(about, "sampleRate", audio_output_get_sample_rate(obs_get_audio()));
	shared_ = web_.share_buffer(kSharedBytes, obs_data_get_json(about));
	if (!shared_) {
		err = {"rejected", "collab_feed_unsupported|"};
		return false;
	}
	video_slot_ = 0;
	audio_written_ = 0;
	if (picture) {
		video_ = std::make_unique<Video>();
		video_->source = obs_source_get_ref(picture);
		video_->max_width = static_cast<uint32_t>(std::clamp<long long>(obs_data_get_int(req.params, "width"), 160, kMaxWidth));
		video_->max_height = static_cast<uint32_t>(std::clamp<long long>(obs_data_get_int(req.params, "height"), 90, kMaxHeight));
		video_->interval_ns = 1000000000ull / std::clamp<long long>(obs_data_get_int(req.params, "fps"), 1, 30);
		obs_source_inc_showing(video_->source); // a camera outside the current scene keeps running
		obs_add_main_render_callback(Video::draw, video_.get());
	}
	for (obs_source_t *s : sounds) {
		auto a = std::make_unique<Audio>();
		a->source = obs_source_get_ref(s);
		obs_source_inc_showing(a->source);
		obs_source_add_audio_capture_callback(a->source, Audio::capture, a.get());
		audio_.push_back(std::move(a));
	}
	pumping_ = true;
	pump_thread_ = std::thread([this] {
		while (pumping_) {
			std::this_thread::sleep_for(std::chrono::milliseconds(10));
			if (!pump_posted_.exchange(true))
				PostMessageW(hwnd_, message_, 0, 0);
		}
	});
	return true;
}

void CollabHost::stop_feed()
{
	pumping_ = false;
	if (pump_thread_.joinable())
		pump_thread_.join();
	pump_posted_ = false;
	video_.reset();
	audio_.clear();
	if (shared_) {
		web_.close_shared_buffer();
		shared_ = nullptr;
	}
}

// UI thread: newest picture into the next slot, mixed sound into the ring, then one message saying what is new.
void CollabHost::pump()
{
	if (!shared_)
		return;
	OBSDataAutoRelease msg = obs_data_create();
	bool news = false;
	if (video_) {
		std::lock_guard<std::mutex> lock(video_->mutex);
		if (video_->fresh && video_->pixels.size() <= kSlotBytes) {
			video_slot_ = (video_slot_ + 1) % kSlots;
			std::memcpy(shared_ + video_slot_ * kSlotBytes, video_->pixels.data(), video_->pixels.size());
			obs_data_set_int(msg, "slot", video_slot_);
			obs_data_set_int(msg, "width", video_->width);
			obs_data_set_int(msg, "height", video_->height);
			video_->fresh = false;
			news = true;
		}
	}
	// As much as every sounding source has; one that stopped delivering (a muted device) does not hold the rest.
	const ULONGLONG now = GetTickCount64();
	size_t n = SIZE_MAX;
	std::vector<Audio *> live;
	for (auto &a : audio_) {
		std::lock_guard<std::mutex> lock(a->mutex);
		if (now - a->last < 100) {
			live.push_back(a.get());
			n = (std::min)(n, a->samples.size());
		}
	}
	if (!live.empty() && n > 0) {
		std::vector<float> mix(n, 0.0f);
		for (Audio *a : live) {
			std::lock_guard<std::mutex> lock(a->mutex);
			const size_t take = (std::min)(n, a->samples.size());
			for (size_t i = 0; i < take; ++i) {
				mix[i] += a->samples.front();
				a->samples.pop_front();
			}
		}
		float *ring = reinterpret_cast<float *>(shared_ + kSlots * kSlotBytes);
		for (const float s : mix)
			ring[audio_written_++ % kAudioSamples] = std::clamp(s, -1.0f, 1.0f);
		news = true;
	}
	if (!news)
		return;
	obs_data_set_string(msg, "type", "collab.feed");
	obs_data_set_int(msg, "written", static_cast<long long>(audio_written_));
	web_.post_json(obs_data_get_json(msg));
}

std::vector<CollabHost::Reply> CollabHost::drain()
{
	if (pump_posted_.exchange(false))
		pump();
	std::lock_guard<std::mutex> lock(replies_mutex_);
	std::vector<Reply> out;
	out.swap(replies_);
	// Each request has a thread of its own; it is done once its answer is here, so give its handle back now.
	for (const Reply &reply : out)
		for (auto t = requests_.begin(); t != requests_.end(); ++t)
			if (t->get_id() == reply.worker) {
				t->join();
				requests_.erase(t);
				break;
			}
	return out;
}

// params: {sources: [{id, restart}]} -> {sources: [{id, found, receiving, width, height}]}
bool CollabHost::source_states(const protocol::Request &req, EngineController &engine, OBSDataAutoRelease &result,
			       protocol::Error &)
{
	OBSDataArrayAutoRelease list = obs_data_get_array(req.params, "sources");
	OBSDataArrayAutoRelease out = obs_data_array_create();
	const ULONGLONG now = GetTickCount64();
	for (size_t i = 0; i < obs_data_array_count(list) && i < 16; ++i) {
		OBSDataAutoRelease one = obs_data_array_item(list, i);
		const std::string id = obs_data_get_string(one, "id");
		obs_source_t *source = engine.projector_source(id);
		OBSDataAutoRelease state = obs_data_create();
		obs_data_set_string(state, "id", id.c_str());
		obs_data_set_bool(state, "found", source != nullptr);
		if (source) {
			std::unique_ptr<Watch> &watch = watches_[id];
			if (!watch || watch->source != source) {
				watch = std::make_unique<Watch>();
				watch->source = obs_source_get_ref(source);
				obs_source_add_audio_capture_callback(source, Watch::capture, watch.get());
			}
			watch->asked_at = now;
			watch->sample(now);
			const ULONGLONG last = (std::max)(watch->audio_at.load(), watch->video_at);
			// A media input that had a picture and shows none has ended: the sound still coming out is what it
			// had buffered, not a sender.
			const bool picture = obs_source_get_width(source) != 0;
			watch->had_picture = watch->had_picture || picture;
			const bool cleared = watch->had_picture && !picture;
			const bool receiving = !cleared && last > watch->quiet_until && now - last < 2000;
			// A listener whose caller went away can stay "playing" on a dead connection: open it again.
			if (receiving) {
				watch->was_receiving = true;
				watch->seen_at = now;
			} else if (watch->was_receiving && now - watch->seen_at > 5000 && obs_data_get_bool(one, "restart")) {
				host_log::info("collab: input stopped arriving: opening it again");
				obs_source_media_restart(source);
				watch->was_receiving = false;
				watch->quiet_until = now + 3000; // what was left over from before comes out now
			}
			obs_data_set_bool(state, "receiving", receiving);
			obs_data_set_int(state, "width", obs_source_get_width(source));
			obs_data_set_int(state, "height", obs_source_get_height(source));
		}
		obs_data_array_push_back(out, state);
	}
	// An empty list ends all watching; otherwise one nobody has asked about for a while is dropped.
	if (!obs_data_array_count(list))
		watches_.clear();
	for (auto it = watches_.begin(); it != watches_.end();)
		it = !it->second || now - it->second->asked_at > 10000 ? watches_.erase(it) : std::next(it);
	result = obs_data_create();
	obs_data_set_array(result, "sources", out);
	return true;
}

void CollabHost::tick_1s()
{
	const ULONGLONG now = GetTickCount64();
	for (auto &[id, watch] : watches_)
		watch->sample(now);
}
