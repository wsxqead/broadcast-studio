#include "platform_adapters.hpp"
#include <algorithm>
#include <cstring>
#include <cctype>

namespace platform_adapters {
namespace {

struct Entry {
	const char *id;
	const char *name;
	bool verified;      // requirements checked against an official source
	const char *source; // URL of that source ("" = none)
	const char *checked; // date of the check
	const char *note;   // what is and is not confirmed (Korean, shown in the UI)
	// Phase 13 (D-94). Only values read from an official page. "" / 0 = not verified.
	const char *server_hint; // official ingest address shown as a suggestion, never filled in silently
	const char *protocols;   // e.g. "rtmp,rtmps"
	int max_fps;             // 0 = unknown
	int max_height;          // 0 = unknown
	int keyint_rec_sec;      // recommended keyframe interval, 0 = unknown
	int audio_max_kbps;      // 0 = unknown
	const char *account;     // optional account link: "needs-app" | "unknown" | "none" (docs/40 §6)
};

// Research 2026-12-09 (docs/32 §2). Server addresses could not be confirmed in
// any official document, so no entry carries a default address: the user pastes
// the one shown in the platform's own dashboard.
const Entry kEntries[] = {
	{"custom-rtmp", "사용자 지정 RTMP/RTMPS", true, "", "2026-12-09", "서버 주소와 스트림 키만으로 송출합니다. 플랫폼 요구사항 검사는 하지 않습니다.", "", "rtmp,rtmps", 0, 0, 0, 0, "none"},
	{"youtube", "YouTube", true, "https://support.google.com/youtube/answer/2853702", "2026-12-21",
	 "비트레이트·키프레임·코덱 권장값은 공식 문서로 확인했습니다(최대 4K·60fps, 키프레임 2초 권장·4초 이하, AAC 128kbps). 서버 주소는 방송마다 발급되므로 YouTube 스튜디오의 스트림 URL을 입력하세요(RTMPS 권장). 세로 방송 조건은 확인하지 못했습니다.",
	 "", "rtmp,rtmps", 60, 2160, 2, 0, "needs-app"},
	{"twitch", "Twitch", true, "https://help.twitch.tv/articles/en_US/Knowledge/broadcasting-guidelines", "2026-12-21",
	 "해상도·비트레이트(1080p60 6000kbps 등)·키프레임 2초·AAC 최대 160kbps는 공식 방송 가이드로 확인했습니다. 서버는 지역별 인제스트 목록(ingest.twitch.tv/ingests)에서 고릅니다. 세로(듀얼 포맷)·1440p·RTMPS 안내 문구는 확인하지 못했습니다.",
	 "rtmps://ingest.global-contribute.live-video.net/app", "rtmp,rtmps", 60, 1080, 2, 160, "needs-app"},
	{"flextv", "FLEXTV", false, "", "2026-12-21",
	 "공개된 공식 송출 요구사항을 확인하지 못했습니다(미검증). 서버 주소와 스트림 키는 플랫폼에서 받은 값을 입력하세요.", "", "", 0, 0, 0, 0, "unknown"},
	{"chzzk", "CHZZK", false, "", "2026-12-21",
	 "공식 도움말에 접근하지 못했고 개발자 API 문서에도 송출 사양이 없습니다(미검증). 서버 주소·권장 설정은 CHZZK 스튜디오의 안내를 따르세요.", "", "", 0, 0, 0, 0, "needs-app"},
	{"soop", "SOOP", false, "", "2026-12-21",
	 "공식 페이지를 직접 읽지 못했고 검색 요약만 확인했습니다(미검증). SOOP 방송 설정 화면의 값을 입력하세요.", "", "", 0, 0, 0, 0, "needs-app"},
};

const Entry *find(const std::string &id)
{
	for (const auto &e : kEntries)
		if (id == e.id)
			return &e;
	return nullptr;
}

void add(obs_data_array_t *out, const char *level, const char *code, const std::string &a = "", const std::string &b = "")
{
	OBSDataAutoRelease f = obs_data_create();
	obs_data_set_string(f, "level", level);
	obs_data_set_string(f, "code", code);
	if (!a.empty())
		obs_data_set_string(f, "a", a.c_str());
	if (!b.empty())
		obs_data_set_string(f, "b", b.c_str());
	obs_data_array_push_back(out, f);
}

// YouTube, H.264 (official table, minimum / recommended in kbps).
struct YtRow {
	int height;
	int fps60; // 0 = 30 fps row, 1 = 60 fps row
	int min_kbps;
	int rec_kbps;
};
const YtRow kYoutubeH264[] = {{2160, 1, 14000, 50000}, {2160, 0, 11000, 42000}, {1440, 1, 8000, 34000}, {1440, 0, 7000, 21000},
			      {1080, 1, 6000, 17000},  {1080, 0, 5000, 14000},  {720, 1, 3000, 8000},   {720, 0, 3000, 8000},
			      {480, 0, 400, 4000},     {360, 0, 400, 4000}};

const YtRow *youtube_row(int height, bool fps60)
{
	for (const auto &r : kYoutubeH264)
		if (height >= r.height && (r.fps60 == (fps60 ? 1 : 0) || r.height <= 480))
			return &r;
	return nullptr;
}

// Twitch recommended video bitrate (kbps) by output height / fps (official broadcasting guidelines, 2026-12-21).
int twitch_rec_kbps(int height, int fps)
{
	if (height >= 1080)
		return fps >= 48 ? 6000 : 4500;
	if (height >= 720)
		return fps >= 48 ? 4500 : 3000;
	return 0; // below 720p: the guideline lists no row
}

std::string lower(std::string s)
{
	std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
	return s;
}

} // namespace

bool known(const std::string &adapter)
{
	return find(adapter) != nullptr;
}

obs_data_array_t *catalog()
{
	obs_data_array_t *arr = obs_data_array_create();
	for (const auto &e : kEntries) {
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "id", e.id);
		obs_data_set_string(o, "name", e.name);
		obs_data_set_bool(o, "verified", e.verified);
		obs_data_set_string(o, "source", e.source);
		obs_data_set_string(o, "checked", e.checked);
		obs_data_set_string(o, "note", e.note);
		obs_data_set_string(o, "serverHint", e.server_hint);
		obs_data_set_string(o, "protocols", e.protocols);
		obs_data_set_int(o, "maxFps", e.max_fps);
		obs_data_set_int(o, "maxHeight", e.max_height);
		obs_data_set_int(o, "keyintRecSec", e.keyint_rec_sec);
		obs_data_set_int(o, "audioMaxKbps", e.audio_max_kbps);
		obs_data_set_string(o, "account", e.account);
		obs_data_array_push_back(arr, o);
	}
	return arr;
}

std::string server_problem(const std::string &server)
{
	if (server.empty())
		return "server_missing";
	const std::string s = lower(server.substr(0, 8));
	size_t start = 0;
	for (const char *scheme : {"rtmp://", "rtmps://", "srt://", "rist://", "https://", "http://"})
		if (s.rfind(scheme, 0) == 0)
			start = std::strlen(scheme);
	if (!start)
		return "server_scheme";
	if (server.size() > 512 || server.size() <= start)
		return "server_invalid";
	for (unsigned char c : server)
		if (c <= 0x20 || c == 0x7F)
			return "server_invalid";
	const size_t slash = server.find('/', start);
	const std::string authority = server.substr(start, slash == std::string::npos ? std::string::npos : slash - start);
	if (authority.empty() || authority.find('@') != std::string::npos)
		return authority.empty() ? "server_invalid" : "server_userinfo";
	// An HLS upload address may carry a query (YouTube's does), but then the key has to be named by
	// {stream_key}: the key belongs in the credential store, not in the stored address.
	if (server.find('#', start) != std::string::npos ||
	    (server.find('?', start) != std::string::npos &&
	     (protocol_of(server) != "hls" || server.find("{stream_key}") == std::string::npos)))
		return "server_query";
	// WHIP and HLS send the key over HTTP: without TLS only to this computer.
	if (s.rfind("http://", 0) == 0) {
		const std::string host = lower(authority.substr(0, authority.rfind(':')));
		if (host != "127.0.0.1" && host != "localhost" && host != "[::1]")
			return "server_scheme";
	}
	return "";
}

std::string protocol_of(const std::string &server)
{
	const std::string s = lower(server.substr(0, 8));
	if (s.rfind("srt://", 0) == 0)
		return "srt";
	if (s.rfind("rist://", 0) == 0)
		return "rist";
	if (s.rfind("http", 0) != 0)
		return "rtmp";
	return lower(server).find(".m3u8") != std::string::npos ? "hls" : "whip"; // a playlist name = HLS upload
}

// Direct input takes every protocol; YouTube also takes its HLS upload. Other platforms are RTMP.
bool protocol_allowed(const std::string &protocol, const std::string &adapter)
{
	return protocol == "rtmp" || adapter.empty() || adapter == "custom-rtmp" || (protocol == "hls" && adapter == "youtube");
}

bool codec_allowed(obs_data_t *preset, const std::string &video_kind)
{
	const bool av1 = video_kind.find("av1") != std::string::npos;
	if (video_kind.find("hevc") == std::string::npos && !av1)
		return true;
	OBSDataAutoRelease to = obs_data_get_obj(preset, "service");
	OBSDataAutoRelease set = to ? obs_data_get_obj(to, "settings") : nullptr;
	const std::string protocol = set ? protocol_of(obs_data_get_string(set, "server")) : "";
	if (av1 && (protocol == "srt" || protocol == "rist" || protocol == "hls"))
		return false; // MPEG-TS has no agreed way to carry AV1
	OBSDataAutoRelease svc = obs_data_get_obj(preset, "service");
	const std::string adapter = svc ? obs_data_get_string(svc, "adapter") : "";
	return adapter.empty() || adapter == "custom-rtmp" || adapter == "youtube";
}

obs_data_array_t *check(obs_data_t *preset, bool has_key, int others_same, int canvas_fps)
{
	obs_data_array_t *out = obs_data_array_create();
	OBSDataAutoRelease svc = obs_data_get_obj(preset, "service");
	OBSDataAutoRelease ss = svc ? obs_data_get_obj(svc, "settings") : nullptr;
	OBSDataAutoRelease v = obs_data_get_obj(preset, "video");
	OBSDataAutoRelease rc = obs_data_get_obj(preset, "reconnect");
	std::string adapter = svc ? obs_data_get_string(svc, "adapter") : "";
	if (adapter.empty())
		adapter = "custom-rtmp";
	const std::string server = ss ? obs_data_get_string(ss, "server") : "";
	const Entry *e = find(adapter);

	const std::string problem = server_problem(server);
	const std::string protocol = protocol_of(server);
	if (!problem.empty())
		add(out, "error", problem.c_str());
	else if (!protocol_allowed(protocol, adapter))
		add(out, "error", "protocol_platform");
	else if (protocol == "srt")
		add(out, "warn", "plain_srt");
	else if (protocol == "rist")
		add(out, "warn", "plain_rist");
	else if (lower(server).rfind("rtmps://", 0) == 0 || lower(server).rfind("https://", 0) == 0)
		add(out, "info", "tls"); // certificates are always verified; there is no way to switch that off
	else
		add(out, "warn", "plain_rtmp", adapter == "youtube" ? "rec" : "");
	if (!has_key)
		add(out, "error", "no_key");
	const std::string codec = v ? obs_data_get_string(v, "encoder") : "";
	if (!codec_allowed(preset, codec))
		add(out, "error", "codec_platform");

	if (e && !e->verified)
		add(out, "info", "unverified", e->name);
	if (adapter == "youtube") {
		const int h = static_cast<int>(obs_data_get_int(v, "height"));
		const int div = std::max<int>(1, static_cast<int>(obs_data_get_int(v, "fpsDivisor")));
		const int kbps = static_cast<int>(obs_data_get_int(v, "bitrateKbps"));
		const int keyint = static_cast<int>(obs_data_get_int(v, "keyintSec"));
		const std::string enc = obs_data_get_string(v, "encoder");
		const int fps = canvas_fps > 0 ? canvas_fps / div : 30;
		if (enc.empty() || enc == "nvenc" || enc == "x264" || enc == "qsv" || enc == "amf") { // all H.264
			if (const YtRow *r = youtube_row(h, fps >= 48)) {
				if (kbps < r->min_kbps)
					add(out, "warn", "bitrate_below_min", std::to_string(r->min_kbps), std::to_string(kbps));
				else if (kbps < r->rec_kbps)
					add(out, "info", "bitrate_below_rec", std::to_string(r->rec_kbps), std::to_string(kbps));
			}
		}
		if (keyint > 4)
			add(out, "warn", "keyint_over", "4", std::to_string(keyint));
	}
	if (adapter == "twitch") {
		const int h = static_cast<int>(obs_data_get_int(v, "height"));
		const int div = std::max<int>(1, static_cast<int>(obs_data_get_int(v, "fpsDivisor")));
		const int kbps = static_cast<int>(obs_data_get_int(v, "bitrateKbps"));
		const int keyint = static_cast<int>(obs_data_get_int(v, "keyintSec"));
		const int fps = canvas_fps > 0 ? canvas_fps / div : 30;
		const int rec = twitch_rec_kbps(h, fps);
		if (rec > 0 && kbps > rec)
			add(out, "warn", "bitrate_above_rec", std::to_string(rec), std::to_string(kbps));
		if (keyint != 2)
			add(out, "warn", "keyint_not", "2", std::to_string(keyint));
		if (h > 1080)
			add(out, "warn", "height_over", "1080", std::to_string(h));
		if (fps > 60)
			add(out, "warn", "fps_over", "60", std::to_string(fps));
	}
	if (e && e->audio_max_kbps > 0) {
		OBSDataAutoRelease a = obs_data_get_obj(preset, "audio");
		const int ak = static_cast<int>(obs_data_get_int(a, "bitrateKbps"));
		if (ak > e->audio_max_kbps)
			add(out, "warn", "audio_over", std::to_string(e->audio_max_kbps), std::to_string(ak));
	}
	{
		const int w = static_cast<int>(obs_data_get_int(v, "width")), h = static_cast<int>(obs_data_get_int(v, "height"));
		if (h > w && w > 0)
			add(out, "info", "portrait_unverified", e ? e->name : ""); // no platform's vertical-stream rules were confirmed
		if (w % 2 || h % 2)
			add(out, "error", "size_odd");
		if (w > 4096 || h > 4096)
			add(out, "error", "size_range");
	}
	if (!rc || (obs_data_has_user_value(rc, "enabled") && !obs_data_get_bool(rc, "enabled")))
		add(out, "info", "no_reconnect");
	if (v && std::string(obs_data_get_string(v, "encoderMode")) == "own")
		add(out, "info", "encoder_forced_own");
	else if (others_same > 0)
		add(out, "info", "encoder_shared", std::to_string(others_same));
	else
		add(out, "info", "encoder_own");
	return out;
}

} // namespace platform_adapters
