#include "platform_adapters.hpp"
#include <algorithm>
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
};

// Research 2026-12-09 (docs/32 §2). Server addresses could not be confirmed in
// any official document, so no entry carries a default address: the user pastes
// the one shown in the platform's own dashboard.
const Entry kEntries[] = {
	{"custom-rtmp", "사용자 지정 RTMP/RTMPS", true, "", "2026-12-09", "서버 주소와 스트림 키만으로 송출합니다. 플랫폼 요구사항 검사는 하지 않습니다."},
	{"youtube", "YouTube", true, "https://support.google.com/youtube/answer/2853702", "2026-12-09",
	 "비트레이트·키프레임·코덱 권장값은 공식 문서로 확인했습니다. 서버 주소는 공식 문서에서 확인하지 못했으므로 YouTube 스튜디오의 스트림 URL을 입력하세요(RTMPS 권장)."},
	{"flextv", "FLEXTV", false, "", "2026-12-09",
	 "공개된 공식 송출 요구사항을 확인하지 못했습니다(미검증). 서버 주소와 스트림 키는 플랫폼에서 받은 값을 입력하세요."},
	{"chzzk", "CHZZK", false, "", "2026-12-09",
	 "공식 도움말에 접근하지 못했고 비공식 자료만 확인했습니다(미검증). 서버 주소·권장 설정은 CHZZK 스튜디오의 안내를 따르세요."},
	{"soop", "SOOP", false, "", "2026-12-09",
	 "공식 문서에서 서버 주소·권장 설정을 확인하지 못했습니다(미검증). SOOP 방송 설정 화면의 값을 입력하세요."},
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
		obs_data_array_push_back(arr, o);
	}
	return arr;
}

std::string server_problem(const std::string &server)
{
	if (server.empty())
		return "server_missing";
	const std::string s = lower(server.substr(0, 8));
	const bool plain = s.rfind("rtmp://", 0) == 0;
	const bool tls = s.rfind("rtmps://", 0) == 0;
	if (!plain && !tls)
		return "server_scheme";
	const size_t start = plain ? 7 : 8;
	if (server.size() > 512 || server.size() <= start)
		return "server_invalid";
	for (unsigned char c : server)
		if (c <= 0x20 || c == 0x7F)
			return "server_invalid";
	const size_t slash = server.find('/', start);
	const std::string authority = server.substr(start, slash == std::string::npos ? std::string::npos : slash - start);
	if (authority.empty() || authority.find('@') != std::string::npos)
		return authority.empty() ? "server_invalid" : "server_userinfo";
	if (server.find('?', start) != std::string::npos || server.find('#', start) != std::string::npos)
		return "server_query";
	return "";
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
	if (!problem.empty())
		add(out, "error", problem.c_str());
	else if (lower(server).rfind("rtmps://", 0) == 0)
		add(out, "info", "tls"); // certificates are always verified; there is no way to switch that off
	else
		add(out, "warn", "plain_rtmp", adapter == "youtube" ? "rec" : "");
	if (!has_key)
		add(out, "error", "no_key");

	if (e && !e->verified)
		add(out, "info", "unverified", e->name);
	if (adapter == "youtube") {
		const int h = static_cast<int>(obs_data_get_int(v, "height"));
		const int div = std::max<int>(1, static_cast<int>(obs_data_get_int(v, "fpsDivisor")));
		const int kbps = static_cast<int>(obs_data_get_int(v, "bitrateKbps"));
		const int keyint = static_cast<int>(obs_data_get_int(v, "keyintSec"));
		const std::string enc = obs_data_get_string(v, "encoder");
		const int fps = canvas_fps > 0 ? canvas_fps / div : 30;
		if (enc == "nvenc" || enc == "x264" || enc.empty()) {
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
	if (!rc || (obs_data_has_user_value(rc, "enabled") && !obs_data_get_bool(rc, "enabled")))
		add(out, "info", "no_reconnect");
	if (others_same > 0)
		add(out, "info", "encoder_shared", std::to_string(others_same));
	else
		add(out, "info", "encoder_own");
	return out;
}

} // namespace platform_adapters
