#include "host_text.hpp"
#include "encoder_options.hpp"
#include "config_service.hpp"

#include "hotkeys.hpp"
#include "url_redact.hpp"
#include "video_rules.hpp"

#include "credential_store.hpp"
#include "input_secrets.hpp"
#include "host_log.hpp"
#include "obs_import.hpp"
#include "platform_adapters.hpp"
#include "scene_catalog.hpp"
#include "source_filters.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <map>
#include <regex>
#include <set>
#include <sstream>
#include <tuple>

#include <windows.h>

#include "audio_source.hpp"
#include "global_audio.hpp"

namespace fs = std::filesystem;

namespace {

std::string str(obs_data_t *d, const char *k)
{
	return d ? obs_data_get_string(d, k) : "";
}

bool has(obs_data_t *d, const char *k)
{
	return d && obs_data_has_user_value(d, k);
}

long long num(obs_data_t *d, const char *k, long long def)
{
	return has(d, k) ? static_cast<long long>(std::llround(obs_data_get_double(d, k))) : def;
}

// obs_data_apply shares nested objects; settings need real copies.
obs_data_t *deep_copy(obs_data_t *d)
{
	return obs_data_create_from_json(obs_data_get_json(d));
}

void fail(protocol::Error &e, const char *code, const std::string &reason, const std::string &detail = "")
{
	e = {code, reason + "|" + detail};
}

obs_data_t *child(obs_data_t *parent, const char *key) // existing or new object (caller releases)
{
	obs_data_t *c = obs_data_get_obj(parent, key);
	return c ? c : obs_data_create();
}

void set_source(obs_data_array_t *arr, const char *id, const char *name, const char *type, obs_data_t *settings,
		const char *role = nullptr)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_string(s, "id", id);
	obs_data_set_string(s, "name", name);
	obs_data_set_string(s, "type", type);
	obs_data_set_obj(s, "settings", settings);
	if (role)
		obs_data_set_string(s, "role", role);
	obs_data_array_push_back(arr, s);
}

obs_data_t *color_settings(long long argb)
{
	obs_data_t *s = obs_data_create();
	obs_data_set_int(s, "color", argb);
	obs_data_set_int(s, "width", 1920);
	obs_data_set_int(s, "height", 1080);
	return s;
}

obs_data_t *text_settings(const char *text, int size)
{
	obs_data_t *s = obs_data_create();
	OBSDataAutoRelease font = obs_data_create();
	obs_data_set_string(font, "face", "Malgun Gothic");
	obs_data_set_int(font, "size", size);
	obs_data_set_obj(s, "font", font);
	obs_data_set_string(s, "text", text);
	return s;
}

void add_item(obs_data_array_t *items, const char *source, double x = 0, double y = 0, double scale = 1.0,
	      const char *animate = nullptr)
{
	OBSDataAutoRelease it = obs_data_create();
	obs_data_set_string(it, "source", source);
	obs_data_set_double(it, "x", x);
	obs_data_set_double(it, "y", y);
	obs_data_set_double(it, "scale", scale);
	obs_data_set_bool(it, "visible", true);
	if (animate)
		obs_data_set_string(it, "animate", animate);
	obs_data_array_push_back(items, it);
}

void add_scene(obs_data_array_t *scenes, const char *id, const char *name, obs_data_array_t *items)
{
	OBSDataAutoRelease s = obs_data_create();
	obs_data_set_string(s, "id", id);
	obs_data_set_string(s, "name", name);
	obs_data_set_array(s, "items", items);
	obs_data_array_push_back(scenes, s);
}

void encoder_defaults(obs_data_t *doc, int w, int h, int divisor, int kbps)
{
	OBSDataAutoRelease v = obs_data_create();
	obs_data_set_string(v, "encoder", "nvenc");
	obs_data_set_int(v, "width", w);
	obs_data_set_int(v, "height", h);
	obs_data_set_int(v, "fpsDivisor", divisor);
	obs_data_set_int(v, "bitrateKbps", kbps);
	obs_data_set_int(v, "keyintSec", 2);
	obs_data_set_obj(doc, "video", v);
	OBSDataAutoRelease a = obs_data_create();
	obs_data_set_int(a, "bitrateKbps", 160);
	obs_data_set_int(a, "track", 1); // Phase 5.4: mixer track sent to the destination
	obs_data_set_obj(doc, "audio", a);
}

// ---- validation helpers: copy one field from `in` to `out` if present and valid
bool int_field(obs_data_t *in, obs_data_t *out, const char *k, long long lo, long long hi, bool even, protocol::Error &e)
{
	if (!has(in, k))
		return true;
	obs_data_item_t *item = obs_data_item_byname(in, k);
	const bool is_number = obs_data_item_gettype(item) == OBS_DATA_NUMBER;
	obs_data_item_release(&item);
	if (!is_number) {
		fail(e, "invalid_params", "invalid", k);
		return false;
	}
	const double v = obs_data_get_double(in, k);
	if (!std::isfinite(v) || v < lo || v > hi || std::floor(v) != v || (even && static_cast<long long>(v) % 2)) {
		fail(e, "invalid_params", "invalid", k);
		return false;
	}
	obs_data_set_int(out, k, static_cast<long long>(v));
	return true;
}

bool one_of(obs_data_t *in, obs_data_t *out, const char *k, std::initializer_list<long long> allowed, protocol::Error &e)
{
	if (!has(in, k))
		return true;
	const long long v = num(in, k, -1);
	if (std::find(allowed.begin(), allowed.end(), v) == allowed.end()) {
		fail(e, "invalid_params", "invalid", k);
		return false;
	}
	obs_data_set_int(out, k, v);
	return true;
}

bool str_one_of(obs_data_t *in, obs_data_t *out, const char *k, std::initializer_list<const char *> allowed, protocol::Error &e)
{
	if (!has(in, k))
		return true;
	const std::string v = str(in, k);
	for (const char *a : allowed)
		if (v == a) {
			obs_data_set_string(out, k, a);
			return true;
		}
	fail(e, "invalid_params", "invalid", k);
	return false;
}

bool bool_field(obs_data_t *in, obs_data_t *out, const char *k)
{
	if (has(in, k))
		obs_data_set_bool(out, k, obs_data_get_bool(in, k));
	return true;
}

std::string trim(const std::string &s)
{
	const auto b = s.find_first_not_of(" \t\r\n");
	if (b == std::string::npos)
		return "";
	return s.substr(b, s.find_last_not_of(" \t\r\n") - b + 1);
}

bool valid_name(const std::string &n)
{
	if (n.empty() || n.size() > 96) // bytes (UTF-8); about 32-96 characters
		return false;
	for (unsigned char c : n)
		if (c < 0x20)
			return false;
	return true;
}

// Whole frames per second of a profile's video block (29.97 -> 30), for the rules that count in those.
int rounded_fps(obs_data_t *video)
{
	const long long n = num(video, "fps", 60), d = std::max<long long>(1, num(video, "fpsDen", 1));
	return static_cast<int>((n + d / 2) / d);
}

// Video/audio encoding fields of a stream preset (recording = false) or a
// recording preset (Phase 5.4: more encoders, rate control, audio tracks).
bool media_fields(obs_data_t *in, obs_data_t *out, protocol::Error &e, bool recording = false)
{
	OBSDataAutoRelease vin = obs_data_get_obj(in, "video");
	if (vin) {
		OBSDataAutoRelease v = child(out, "video");
		const std::string before = str(v, "encoder"); // the stored one, when updating
		// Streams may send HEVC or AV1 over Enhanced RTMP where the service takes it (checked per channel).
		const bool enc_ok = recording ? str_one_of(vin, v, "encoder", {"nvenc", "hevc", "av1", "x264", "qsv", "qsv_hevc", "qsv_av1", "amf", "amf_hevc", "amf_av1", "svt_av1", "aom_av1"}, e)
					      : str_one_of(vin, v, "encoder", {"nvenc", "hevc", "av1", "x264", "qsv", "qsv_hevc", "qsv_av1", "amf", "amf_hevc", "amf_av1"}, e);
		if (!enc_ok || !int_field(vin, v, "width", video_rules::kOutputMinDim, video_rules::kMaxDim, true, e) ||
		    !int_field(vin, v, "height", video_rules::kOutputMinDim, video_rules::kMaxDim, true, e) ||
		    !int_field(vin, v, "fpsDivisor", 1, 4, false, e) || !int_field(vin, v, "bitrateKbps", 300, 50000, false, e) ||
		    !int_field(vin, v, "keyintSec", 1, 10, false, e))
			return false;
		if (!str_one_of(vin, v, "scaleFilter", {"bicubic", "bilinear", "lanczos", "area"}, e))
			return false;
		if (!recording && !int_field(vin, v, "simulcastLayers", 1, 4, false, e)) // WHIP only
			return false;
		if (!str_one_of(vin, v, "rateControl", {"cbr", "vbr", "cqp", "cqvbr", "lossless", "abr"}, e) ||
		    !int_field(vin, v, "cqLevel", 1, 51, false, e))
			return false;
		if (has(v, "width") && has(v, "height") &&
		    !video_rules::size_problem(num(v, "width", 0), num(v, "height", 0), false).empty()) {
			fail(e, "invalid_params", "invalid", "size"); // over the pixel cap
			return false;
		}
		if (!recording && !str_one_of(vin, v, "encoderMode", {"shared", "own"}, e))
			return false;
		// WP2: this destination may send a second, differently shaped picture (portrait).
		if (!recording && (!str_one_of(vin, v, "canvas", {"main", "vertical"}, e) ||
				   !str_one_of(vin, v, "verticalFit", {"fill", "fit"}, e) ||
				   !int_field(vin, v, "verticalPosition", 0, 100, false, e)))
			return false;
		// Only encoders this runtime registered (NVENC registers what the GPU can encode).
		const std::string enc = str(v, "encoder").empty() ? "nvenc" : str(v, "encoder");
		if (obs_initialized() && has(vin, "encoder") && enc != "nvenc" && enc != "x264" && !encoder_options::registered(enc)) {
			fail(e, "invalid_params", "encoder_unavailable", enc);
			return false;
		}
		// Settings of another encoder do not carry over.
		if (!before.empty() && before != enc) {
			obs_data_erase(v, "settings");
			if (!has(vin, "rateControl"))
				obs_data_erase(v, "rateControl");
		}
		const std::string rc = str(v, "rateControl");
		if (obs_initialized() && has(vin, "rateControl") && rc != "cbr" && !encoder_options::rate_control_offered(enc, rc)) {
			fail(e, "invalid_params", "not_in_list", rc);
			return false;
		}
		if (OBSDataAutoRelease chosen = obs_data_get_obj(vin, "settings")) {
			OBSDataAutoRelease clean = obs_data_create();
			std::string code, message;
			if (obs_initialized() && !encoder_options::check(enc, chosen, clean, code, message)) {
				e = {code, message};
				return false;
			}
			obs_data_set_obj(v, "settings", obs_initialized() ? clean.Get() : chosen.Get()); // replaced as a whole
		}
		obs_data_set_obj(out, "video", v);
	}
	OBSDataAutoRelease ain = obs_data_get_obj(in, "audio");
	if (ain) {
		OBSDataAutoRelease a = child(out, "audio");
		if (!one_of(ain, a, "bitrateKbps", {64, 96, 128, 160, 192, 256, 320}, e))
			return false;
		if (recording && !str_one_of(ain, a, "codec", {"aac", "opus", "flac", "alac", "pcm", "pcm24", "pcm32f"}, e))
			return false;
		if (!recording && (!int_field(ain, a, "track", 1, 6, false, e) || !int_field(ain, a, "vodTrack", 0, 6, false, e)))
			return false;
		if (recording && has(ain, "tracks")) {
			// [1..6], at least one, no repeats (sorted).
			OBSDataArrayAutoRelease arr = obs_data_get_array(ain, "tracks");
			std::set<long long> tracks;
			for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
				OBSDataAutoRelease it = obs_data_array_item(arr, i);
				const long long t = obs_data_get_int(it, "track");
				if (t < 1 || t > 6 || !tracks.insert(t).second) {
					fail(e, "invalid_params", "invalid", "tracks");
					return false;
				}
			}
			if (tracks.empty()) {
				fail(e, "invalid_params", "invalid", "tracks");
				return false;
			}
			OBSDataArrayAutoRelease clean = obs_data_array_create();
			for (long long t : tracks) {
				OBSDataAutoRelease it = obs_data_create();
				obs_data_set_int(it, "track", t);
				obs_data_array_push_back(clean, it);
			}
			obs_data_set_array(a, "tracks", clean);
		}
		obs_data_set_obj(out, "audio", a);
	}
	return true;
}

constexpr const char *kPasswordSuffix = ".password"; // credential id of a channel's password

EncoderProfile encoder_profile(obs_data_t *preset)
{
	OBSDataAutoRelease v = obs_data_get_obj(preset, "video");
	OBSDataAutoRelease a = obs_data_get_obj(preset, "audio");
	EncoderProfile p;
	const std::string enc = str(v, "encoder");
	p.video_kind = encoder_options::known(enc) ? enc : "nvenc";
	p.width = static_cast<uint32_t>(num(v, "width", 1920));
	p.height = static_cast<uint32_t>(num(v, "height", 1080));
	p.fps_divisor = static_cast<uint32_t>(num(v, "fpsDivisor", 1));
	p.video_bitrate_kbps = static_cast<int>(num(v, "bitrateKbps", 6000));
	p.keyint_sec = static_cast<int>(num(v, "keyintSec", 2));
	const std::string rc = str(v, "rateControl");
	p.rate_control = rc == "vbr" || rc == "cqp" || rc == "cqvbr" || rc == "lossless" || rc == "abr" ? rc : "cbr";
	if (OBSDataAutoRelease chosen = obs_data_get_obj(v, "settings")) {
		p.options_key = encoder_options::canonical(chosen);
		if (!p.options_key.empty())
			p.options_json = obs_data_get_json(chosen);
	}
	p.cq_level = static_cast<int>(num(v, "cqLevel", 23));
	if (const std::string scale = str(v, "scaleFilter"); !scale.empty())
		p.scale_filter = scale;
	if (str(v, "encoderMode") == "own") // Phase 13: independent encoder for this destination
		p.own_tag = str(preset, "id");
	p.vertical = str(v, "canvas") == "vertical";
	p.canvas_fit = p.vertical && str(v, "verticalFit") == "fit";
	p.canvas_position = static_cast<int>(std::clamp<long long>(num(v, "verticalPosition", 50), 0, 100));
	p.audio_bitrate_kbps = static_cast<int>(num(a, "bitrateKbps", 160));
	p.audio_track = static_cast<size_t>(std::clamp<long long>(num(a, "track", 1), 1, 6) - 1);
	if (const std::string codec = str(a, "codec"); !codec.empty())
		p.audio_codec = codec;
	return p;
}

// Recording audio tracks as libobs mixer indices (default: track 1).
std::vector<size_t> recording_tracks(obs_data_t *preset)
{
	OBSDataAutoRelease a = obs_data_get_obj(preset, "audio");
	OBSDataArrayAutoRelease arr = obs_data_get_array(a, "tracks");
	std::vector<size_t> out;
	for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
		OBSDataAutoRelease it = obs_data_array_item(arr, i);
		const long long t = obs_data_get_int(it, "track");
		if (t >= 1 && t <= 6 && std::find(out.begin(), out.end(), static_cast<size_t>(t - 1)) == out.end())
			out.push_back(static_cast<size_t>(t - 1));
	}
	if (out.empty())
		out.push_back(0);
	std::sort(out.begin(), out.end());
	return out;
}

// Device id of an audio preset: "disabled", "default" or a WASAPI endpoint id.
bool device_field(obs_data_t *in, obs_data_t *out, const char *k, bool allow_disabled, protocol::Error &e)
{
	if (!has(in, k))
		return true;
	const std::string v = str(in, k);
	bool ok = !v.empty() && v.size() <= 512 && (allow_disabled || v != "disabled");
	for (unsigned char c : v)
		if (c < 0x20 || c == 0x7F)
			ok = false;
	if (!ok) {
		fail(e, "invalid_params", "invalid", k);
		return false;
	}
	obs_data_set_string(out, k, v.c_str());
	return true;
}

// Saved state of a global audio channel: {volumeDb, muted, audio:{...}, filters:[...]}.
bool channel_state_ok(obs_data_t *s)
{
	if (!s)
		return true;
	if (has(s, "volumeDb")) {
		const double db = obs_data_get_double(s, "volumeDb");
		if (!std::isfinite(db) || db < -96.0 || db > 26.0)
			return false;
	}
	OBSDataAutoRelease adv = obs_data_get_obj(s, "audio");
	audio_source::Advanced a;
	std::string bad;
	if (adv && !audio_source::from_json(adv, a, bad))
		return false;
	OBSDataArrayAutoRelease filters = obs_data_get_array(s, "filters");
	for (size_t i = 0; filters && i < obs_data_array_count(filters); ++i) {
		OBSDataAutoRelease f = obs_data_array_item(filters, i);
		if (!source_filters::filter_type_allowed(str(f, "type")) || str(f, "name").empty())
			return false;
	}
	return !filters || obs_data_array_count(filters) <= source_filters::kMaxFilters;
}

std::vector<std::string> output_ids(obs_data_t *profile, std::map<std::string, bool> *enabled = nullptr)
{
	std::vector<std::string> ids;
	OBSDataArrayAutoRelease outs = obs_data_get_array(profile, "outputs");
	for (size_t i = 0; i < obs_data_array_count(outs); ++i) {
		OBSDataAutoRelease o = obs_data_array_item(outs, i);
		ids.push_back(str(o, "streamPresetId"));
		if (enabled)
			(*enabled)[ids.back()] = !has(o, "enabled") || obs_data_get_bool(o, "enabled");
	}
	return ids;
}

} // namespace

// ---------------------------------------------------------------- load / template

void ConfigService::load()
{
	store_.load();
	OBSDataAutoRelease app = deep_copy(store_.app());
	bool app_changed = false;
	if (str(app, "credentialScope").empty()) {
		obs_data_set_string(app, "credentialScope", SettingsStore::new_id().c_str());
		app_changed = true;
	}
	if (app_changed) {
		std::string err;
		store_.save_app(app, err);
	}
	credential_store::configure(env_.credential_prefix, str(store_.app(), "credentialScope"));
	if (store_.all("profile").empty()) {
		// Phase 14: the Local A/B/C test template is for development and automated runs only; a
		// new user gets an empty profile and the first-run welcome (onboarding = "pending").
		if (env_.dev_template)
			create_dev_template();
		else
			create_user_template(true);
	}
	has_secret_.clear();
	has_password_.clear();
	for (const auto &[id, doc] : store_.all("streamPreset")) {
		if (credential_store::exists(id))
			has_secret_.insert(id);
		if (credential_store::exists(id + kPasswordSuffix))
			has_password_.insert(id);
	}
}

void ConfigService::create_dev_template()
{
	// Phase 4's built-in content, now data (docs/26 §7): test scenes + Local A/B/C.
	std::string err;
	const std::string sc_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease sc = obs_data_create();
		obs_data_set_string(sc, "name", unique_name("sceneCollection", "테스트 장면").c_str());
		OBSDataArrayAutoRelease src = obs_data_array_create();
		OBSDataAutoRelease tone = obs_data_create();
		obs_data_set_bool(tone, "is_local_file", true);
		obs_data_set_string(tone, "local_file", "asset:tone-1khz.wav");
		obs_data_set_bool(tone, "looping", true);
		set_source(src, "tone", "테스트 톤", "ffmpeg_source", tone);
		OBSDataAutoRelease clock = text_settings("clock", 56);
		set_source(src, "clock", "시계 텍스트", "text_gdiplus_v3", clock, "clock");
		OBSDataAutoRelease bg1 = color_settings(0xFF603020);
		set_source(src, "bg-pattern", "배경", "color_source_v3", bg1);
		OBSDataAutoRelease img = obs_data_create();
		obs_data_set_string(img, "file", "asset:test-pattern.png");
		set_source(src, "pattern-image", "테스트 패턴 이미지", "image_source", img);
		OBSDataAutoRelease bg2 = color_settings(0xFF402818);
		set_source(src, "bg-browser", "배경 (브라우저 장면)", "color_source_v3", bg2);
		OBSDataAutoRelease br = obs_data_create();
		obs_data_set_bool(br, "is_local_file", true);
		obs_data_set_string(br, "local_file", "asset:browser-qt-test.html");
		obs_data_set_int(br, "width", 1280);
		obs_data_set_int(br, "height", 720);
		obs_data_set_bool(br, "reroute_audio", true);
		set_source(src, "browser", "로컬 브라우저 페이지", "browser_source", br);
		OBSDataAutoRelease bg3 = color_settings(0xFF203040);
		set_source(src, "bg-solid", "단색 배경", "color_source_v3", bg3);
		OBSDataAutoRelease msg = text_settings("잠시 후 계속됩니다", 96);
		set_source(src, "message", "안내 문구", "text_gdiplus_v3", msg);
		obs_data_set_array(sc, "sources", src);

		OBSDataArrayAutoRelease scenes = obs_data_array_create();
		OBSDataArrayAutoRelease i1 = obs_data_array_create();
		add_item(i1, "bg-pattern");
		add_item(i1, "pattern-image", 80, 180, 0.75, "wander");
		add_item(i1, "clock", 80, 930);
		add_item(i1, "tone");
		add_scene(scenes, "pattern", "테스트 패턴", i1);
		OBSDataArrayAutoRelease i2 = obs_data_array_create();
		add_item(i2, "bg-browser");
		add_item(i2, "browser", 320, 120);
		add_item(i2, "clock", 80, 930);
		add_scene(scenes, "browser-scene", "브라우저 소스", i2); // ids are shared with sources (Phase 5.2)
		OBSDataArrayAutoRelease i3 = obs_data_array_create();
		add_item(i3, "bg-solid");
		add_item(i3, "message", 560, 470);
		add_scene(scenes, "solid", "단색 화면", i3);
		obs_data_set_array(sc, "scenes", scenes);
		obs_data_set_string(sc, "currentSceneId", "pattern");
		obs_data_set_string(sc, "template", "dev-local");
		obs_data_set_string(sc, "createdAt", SettingsStore::now_iso().c_str());
		store_.save("sceneCollection", sc_id, sc, err);
	}
	struct Local {
		const char *name;
		int port;
		const char *key;
		int w, h, div, kbps;
	};
	const Local locals[] = {{"Local A", 1935, "bs-ms-A", 1920, 1080, 1, 6000},
				{"Local B", 1936, "bs-ms-B", 1920, 1080, 1, 6000},
				{"Local C", 1937, "bs-ms-C", 1280, 720, 2, 3000}};
	OBSDataArrayAutoRelease outputs = obs_data_array_create();
	for (const auto &l : locals) {
		const std::string id = SettingsStore::new_id();
		OBSDataAutoRelease p = new_document("streamPreset");
		obs_data_set_string(p, "name", unique_name("streamPreset", l.name).c_str());
		OBSDataAutoRelease svc = child(p, "service");
		OBSDataAutoRelease ss = child(svc, "settings");
		obs_data_set_string(ss, "server", ("rtmp://127.0.0.1:" + std::to_string(l.port) + "/live").c_str());
		obs_data_set_obj(svc, "settings", ss);
		obs_data_set_obj(p, "service", svc);
		encoder_defaults(p, l.w, l.h, l.div, l.kbps);
		obs_data_set_string(p, "template", "dev-local");
		store_.save("streamPreset", id, p, err);
		// Fake key of the local test server, stored like a real key (Credential
		// Manager). Marked as a test key; the target name (not secret) is logged
		// so a test run can remove exactly what it created (--purge-credentials).
		credential_store::set(id, l.key, err, "test key (development template)");
		host_log::info("credentials: test key created: %s", credential_store::target_of(id).c_str());
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "streamPresetId", id.c_str());
		obs_data_set_bool(o, "enabled", true);
		obs_data_array_push_back(outputs, o);
	}
	const std::string rec_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease r = new_document("recordingPreset");
		obs_data_set_string(r, "name", unique_name("recordingPreset", "개발 녹화 1080p60").c_str());
		store_.save("recordingPreset", rec_id, r, err);
	}
	const std::string audio_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease a = new_document("audioPreset");
		obs_data_set_string(a, "name", unique_name("audioPreset", "기본 오디오").c_str());
		store_.save("audioPreset", audio_id, a, err);
	}
	const std::string profile_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease p = new_document("profile");
		obs_data_set_string(p, "name", unique_name("profile", "개발 테스트").c_str());
		obs_data_set_string(p, "sceneCollectionId", sc_id.c_str());
		obs_data_set_array(p, "outputs", outputs);
		obs_data_set_string(p, "recordingPresetId", rec_id.c_str());
		obs_data_set_string(p, "audioPresetId", audio_id.c_str());
		obs_data_set_string(p, "template", "dev-local");
		store_.save("profile", profile_id, p, err);
	}
	OBSDataAutoRelease app = deep_copy(store_.app());
	obs_data_set_string(app, "lastProfileId", profile_id.c_str());
	if (store_.all("workspace").empty()) {
		const std::string ws_id = SettingsStore::new_id();
		OBSDataAutoRelease ws = new_document("workspace");
		obs_data_set_string(ws, "name", host_text::get(str(store_.app(), "language"), "seed.default").c_str());
		store_.save("workspace", ws_id, ws, err);
		obs_data_set_string(app, "lastWorkspaceId", ws_id.c_str());
	}
	store_.save_app(app, err);
	host_log::info("settings: created the development test template (profile, scenes, Local A/B/C)");
}

void ConfigService::create_user_template(bool first_run)
{
	// Phase 14: what a new user starts with. No channel, no key, no capture device, no test pattern:
	// one scene with a plain background, audio devices "disabled", MKV recording preset.
	std::string err;
	const std::string sc_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease sc = new_document("sceneCollection");
		obs_data_set_string(sc, "name", host_text::get(str(store_.app(), "language"), "seed.myScene").c_str());
		obs_data_set_string(sc, "template", "user");
		store_.save("sceneCollection", sc_id, sc, err);
	}
	const std::string rec_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease r = new_document("recordingPreset");
		obs_data_set_string(r, "name", host_text::get(str(store_.app(), "language"), "seed.defaultRecording").c_str());
		store_.save("recordingPreset", rec_id, r, err);
	}
	const std::string audio_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease a = new_document("audioPreset");
		obs_data_set_string(a, "name", host_text::get(str(store_.app(), "language"), "seed.defaultAudio").c_str());
		store_.save("audioPreset", audio_id, a, err);
	}
	const std::string profile_id = SettingsStore::new_id();
	{
		OBSDataAutoRelease p = new_document("profile");
		obs_data_set_string(p, "name", host_text::get(str(store_.app(), "language"), "seed.myProfile").c_str());
		obs_data_set_string(p, "sceneCollectionId", sc_id.c_str());
		obs_data_set_string(p, "recordingPresetId", rec_id.c_str());
		obs_data_set_string(p, "audioPresetId", audio_id.c_str());
		obs_data_set_string(p, "template", "user");
		store_.save("profile", profile_id, p, err);
	}
	OBSDataAutoRelease app = deep_copy(store_.app());
	obs_data_set_string(app, "lastProfileId", profile_id.c_str());
	if (first_run)
		obs_data_set_string(app, "onboarding", "pending");
	if (store_.all("workspace").empty()) {
		const std::string ws_id = SettingsStore::new_id();
		OBSDataAutoRelease ws = new_document("workspace");
		obs_data_set_string(ws, "name", host_text::get(str(store_.app(), "language"), "seed.default").c_str());
		store_.save("workspace", ws_id, ws, err);
		obs_data_set_string(app, "lastWorkspaceId", ws_id.c_str());
	}
	store_.save_app(app, err);
	host_log::info("settings: created the new-user profile (one scene, no channels, no capture devices)");
}

obs_data_t *ConfigService::new_document(const std::string &kind) const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "createdAt", SettingsStore::now_iso().c_str());
	if (kind == "profile") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.profile").c_str());
		OBSDataAutoRelease v = obs_data_create();
		obs_data_set_int(v, "baseWidth", 1920);
		obs_data_set_int(v, "baseHeight", 1080);
		obs_data_set_int(v, "fps", 60);
		obs_data_set_obj(d, "video", v);
		OBSDataArrayAutoRelease outs = obs_data_array_create();
		obs_data_set_array(d, "outputs", outs);
		// References default to the active profile's (or the first available).
		obs_data_t *active = store_.get("profile", active_profile_id());
		for (const auto &[key, k] : {std::pair<const char *, const char *>{"sceneCollectionId", "sceneCollection"},
					     {"recordingPresetId", "recordingPreset"},
					     {"audioPresetId", "audioPreset"}}) {
			std::string ref = str(active, key);
			if (ref.empty() && !store_.all(k).empty())
				ref = store_.all(k).begin()->first;
			obs_data_set_string(d, key, ref.c_str());
		}
	} else if (kind == "streamPreset") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.streamPreset").c_str());
		OBSDataAutoRelease svc = obs_data_create();
		obs_data_set_string(svc, "adapter", "custom-rtmp");
		OBSDataAutoRelease ss = obs_data_create();
		obs_data_set_string(ss, "server", "rtmp://127.0.0.1:1935/live");
		obs_data_set_obj(svc, "settings", ss);
		obs_data_set_obj(d, "service", svc);
		encoder_defaults(d, 1920, 1080, 1, 6000);
		OBSDataAutoRelease rc = obs_data_create();
		obs_data_set_bool(rc, "enabled", true);
		obs_data_set_int(rc, "retryDelaySec", 2);
		obs_data_set_int(rc, "maxRetries", 25);
		obs_data_set_obj(d, "reconnect", rc);
	} else if (kind == "recordingPreset") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.recordingPreset").c_str());
		// MKV: a recording cut off by a crash or power loss stays playable up
		// to the last written data (Phase 5.4, D-58). MP4/MOV remain selectable.
		obs_data_set_string(d, "container", "mkv");
		obs_data_set_string(d, "fileNamePattern", "rec-%Y%m%d-%H%M%S");
		obs_data_set_string(d, "encoderMode", "own");
		obs_data_set_string(d, "streamPresetId", "");
		encoder_defaults(d, 1920, 1080, 1, 6000);
		OBSDataAutoRelease v = obs_data_get_obj(d, "video");
		obs_data_set_string(v, "rateControl", "cbr");
		obs_data_set_int(v, "cqLevel", 23);
		OBSDataAutoRelease a = obs_data_get_obj(d, "audio");
		obs_data_erase(a, "track");
		OBSDataArrayAutoRelease tracks = obs_data_array_create();
		OBSDataAutoRelease t1 = obs_data_create();
		obs_data_set_int(t1, "track", 1);
		obs_data_array_push_back(tracks, t1);
		obs_data_set_array(a, "tracks", tracks);
	} else if (kind == "audioPreset") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.audioPreset").c_str());
		obs_data_set_int(d, "sampleRate", 48000);
		// Nothing is captured until the user picks a device (privacy).
		obs_data_set_string(d, "desktopDevice", "disabled");
		obs_data_set_string(d, "micDevice", "disabled");
		obs_data_set_string(d, "monitoringDevice", "default");
	} else if (kind == "sceneCollection") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.sceneCollection").c_str());
		OBSDataArrayAutoRelease src = obs_data_array_create();
		OBSDataAutoRelease bg = color_settings(0xFF202428);
		set_source(src, "bg", host_text::get(str(store_.app(), "language"), "seed.background").c_str(), "color_source_v3", bg);
		obs_data_set_array(d, "sources", src);
		OBSDataArrayAutoRelease scenes = obs_data_array_create();
		OBSDataArrayAutoRelease items = obs_data_array_create();
		add_item(items, "bg");
		add_scene(scenes, "scene-1", host_text::get(str(store_.app(), "language"), "seed.scene1").c_str(), items);
		obs_data_set_array(d, "scenes", scenes);
		obs_data_set_string(d, "currentSceneId", "scene-1");
	} else if (kind == "workspace") {
		obs_data_set_string(d, "name", host_text::get(str(store_.app(), "language"), "seed.workspace").c_str());
		obs_data_set_bool(d, "previewEnabled", true);
	}
	return d;
}

// ---------------------------------------------------------------- Phase 5.5

obs_data_array_t *ConfigService::workspace_docks() const
{
	obs_data_t *ws = store_.get("workspace", str(store_.app(), "lastWorkspaceId"));
	obs_data_array_t *arr = ws ? obs_data_get_array(ws, "docks") : nullptr;
	return arr ? arr : obs_data_array_create();
}

void ConfigService::save_workspace_docks(obs_data_array_t *docks)
{
	std::string id = str(store_.app(), "lastWorkspaceId");
	obs_data_t *base = store_.get("workspace", id);
	if (!base) {
		host_log::error("settings: no active workspace, docks not saved");
		return;
	}
	OBSDataAutoRelease doc = deep_copy(base);
	obs_data_set_array(doc, "docks", docks);
	protocol::Error err;
	if (!save("workspace", id, doc, err))
		host_log::error("settings: docks not saved (%s)", err.message.c_str());
}

obs_data_array_t *ConfigService::hotkeys() const
{
	obs_data_array_t *arr = obs_data_get_array(store_.app(), "hotkeys");
	return arr ? arr : obs_data_array_create();
}

bool ConfigService::set_hotkeys(obs_data_array_t *list, std::string &error)
{
	OBSDataAutoRelease app = deep_copy(store_.app());
	obs_data_set_array(app, "hotkeys", list);
	return store_.save_app(app, error);
}

// Imported shortcuts join the existing ones: a chord already in use is left as it is.
int ConfigService::add_hotkeys(obs_import::Result &r)
{
	OBSDataArrayAutoRelease stored = hotkeys();
	std::vector<hotkeys::Binding> list;
	std::string error;
	if (!hotkeys::parse(stored, list, error))
		return 0;
	int added = 0;
	for (const auto &h : r.hotkeys) {
		OBSDataArrayAutoRelease next = hotkeys::to_json(list);
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "action", h.action.c_str());
		if (!h.arg.empty())
			obs_data_set_string(d, "arg", h.arg.c_str());
		obs_data_set_string(d, "code", h.code.c_str());
		obs_data_set_bool(d, "ctrl", h.ctrl);
		obs_data_set_bool(d, "alt", h.alt);
		obs_data_set_bool(d, "shift", h.shift);
		obs_data_array_push_back(next, d);
		std::vector<hotkeys::Binding> parsed;
		if (hotkeys::parse(next, parsed, error)) {
			list = std::move(parsed);
			++added;
		} else {
			r.report.add("hotkey", "partial", h.action, "hotkey_skipped|" + error);
		}
	}
	OBSDataArrayAutoRelease clean = hotkeys::to_json(list);
	return added && set_hotkeys(clean, error) ? added : 0;
}

bool ConfigService::window_placement(RECT &normal, bool &maximized) const
{
	OBSDataAutoRelease w = obs_data_get_obj(store_.app(), "mainWindow");
	if (!w)
		return false;
	const long long x = obs_data_get_int(w, "x"), y = obs_data_get_int(w, "y");
	const long long cx = obs_data_get_int(w, "width"), cy = obs_data_get_int(w, "height");
	// A hand-edited or damaged value falls back to the default placement.
	if (cx < 200 || cy < 200 || cx > 32000 || cy > 32000 || x < -32000 || x > 32000 || y < -32000 || y > 32000)
		return false;
	normal = {static_cast<LONG>(x), static_cast<LONG>(y), static_cast<LONG>(x + cx), static_cast<LONG>(y + cy)};
	maximized = obs_data_get_bool(w, "maximized");
	return true;
}

void ConfigService::set_window_placement(const RECT &normal, bool maximized)
{
	OBSDataAutoRelease app = deep_copy(store_.app());
	OBSDataAutoRelease w = obs_data_create();
	obs_data_set_int(w, "x", normal.left);
	obs_data_set_int(w, "y", normal.top);
	obs_data_set_int(w, "width", normal.right - normal.left);
	obs_data_set_int(w, "height", normal.bottom - normal.top);
	obs_data_set_bool(w, "maximized", maximized);
	obs_data_set_obj(app, "mainWindow", w);
	std::string error;
	if (!store_.save_app(app, error))
		host_log::error("settings: window placement not saved (%s)", error.c_str());
}

bool ConfigService::preview_window(RECT &normal) const
{
	OBSDataAutoRelease w = obs_data_get_obj(store_.app(), "previewWindow");
	if (!w)
		return false;
	const long long x = obs_data_get_int(w, "x"), y = obs_data_get_int(w, "y");
	const long long cx = obs_data_get_int(w, "width"), cy = obs_data_get_int(w, "height");
	if (cx < 200 || cy < 150 || cx > 32000 || cy > 32000 || x < -32000 || x > 32000 || y < -32000 || y > 32000)
		return false;
	normal = {static_cast<LONG>(x), static_cast<LONG>(y), static_cast<LONG>(x + cx), static_cast<LONG>(y + cy)};
	return true;
}

static EngineController::Automation automation_of(obs_data_t *app)
{
	EngineController::Automation a;
	a.auto_record = obs_data_get_bool(app, "autoRecord");
	a.auto_replay = obs_data_get_bool(app, "autoReplay");
	a.stream_minutes = static_cast<int>(obs_data_get_int(app, "streamTimerMinutes"));
	a.record_minutes = static_cast<int>(obs_data_get_int(app, "recordTimerMinutes"));
	return a;
}

void ConfigService::set_preview_window(const RECT &normal)
{
	OBSDataAutoRelease app = deep_copy(store_.app());
	OBSDataAutoRelease w = obs_data_create();
	obs_data_set_int(w, "x", normal.left);
	obs_data_set_int(w, "y", normal.top);
	obs_data_set_int(w, "width", normal.right - normal.left);
	obs_data_set_int(w, "height", normal.bottom - normal.top);
	obs_data_set_obj(app, "previewWindow", w);
	std::string error;
	if (!store_.save_app(app, error))
		host_log::error("settings: preview window position not saved (%s)", error.c_str());
}

std::string ConfigService::unique_name(const std::string &kind, const std::string &wanted, const std::string &except_id) const
{
	const auto taken = [&](const std::string &n) {
		for (const auto &[id, doc] : store_.all(kind))
			if (id != except_id && str(doc, "name") == n)
				return true;
		return false;
	};
	if (!taken(wanted))
		return wanted;
	for (int i = 2;; ++i) {
		const std::string n = wanted + " (" + std::to_string(i) + ")";
		if (!taken(n))
			return n;
	}
}

// ---------------------------------------------------------------- engine content

std::string ConfigService::active_profile_id() const
{
	const std::string id = str(store_.app(), "lastProfileId");
	if (store_.get("profile", id))
		return id;
	const auto &all = store_.all("profile");
	return all.empty() ? "" : all.begin()->first;
}

std::string ConfigService::profile_name(const std::string &id) const
{
	return str(store_.get("profile", id), "name");
}

std::string ConfigService::collection_name(const std::string &id) const
{
	return str(store_.get("sceneCollection", id), "name");
}

Destination ConfigService::stream_destination(obs_data_t *preset, bool enabled, std::string &blocked) const
{
	Destination d;
	d.id = str(preset, "id");
	d.name = str(preset, "name");
	OBSDataAutoRelease svc = obs_data_get_obj(preset, "service");
	OBSDataAutoRelease ss = svc ? obs_data_get_obj(svc, "settings") : nullptr;
	d.server = str(ss, "server");
	// The outputs pick the protocol by the scheme as written: make it lower case, as the checks read it.
	if (const size_t colon = d.server.find("://"); colon != std::string::npos)
		std::transform(d.server.begin(), d.server.begin() + colon, d.server.begin(),
			       [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
	d.profile = encoder_profile(preset);
	OBSDataAutoRelease rc = obs_data_get_obj(preset, "reconnect");
	const bool reconnect = !rc || !has(rc, "enabled") || obs_data_get_bool(rc, "enabled");
	d.retry_count = reconnect ? static_cast<int>(num(rc, "maxRetries", 25)) : 0;
	d.retry_delay_s = static_cast<int>(num(rc, "retryDelaySec", 2));
	if (OBSDataAutoRelease delay = obs_data_get_obj(preset, "delay")) {
		d.delay_sec = static_cast<int>(num(delay, "sec", 0));
		d.delay_preserve = !has(delay, "preserve") || obs_data_get_bool(delay, "preserve");
	}
	if (OBSDataAutoRelease network = obs_data_get_obj(preset, "network")) {
		d.dynamic_bitrate = obs_data_get_bool(network, "dynamicBitrate") && !d.profile.own_tag.empty();
		d.low_latency = obs_data_get_bool(network, "lowLatency");
		d.ip_family = str(network, "ipFamily");
		d.bind_ip = str(network, "bindIp");
	}
	d.enabled = enabled;
	const std::string protocol = platform_adapters::protocol_of(d.server);
	if (protocol == "whip")
		d.profile.audio_codec = "opus";
	if (protocol != "rtmp") // delay and dynamic bitrate are features of the RTMP output
		d.delay_sec = 0, d.dynamic_bitrate = false;
	OBSDataAutoRelease to = obs_data_get_obj(preset, "service");
	const std::string adapter = str(to, "adapter");
	// Twitch keeps a second audio track for the recording of the broadcast (VOD); direct input may too.
	if (protocol == "rtmp" && (adapter.empty() || adapter == "custom-rtmp" || adapter == "twitch")) {
		OBSDataAutoRelease a = obs_data_get_obj(preset, "audio");
		const long long vod = num(a, "vodTrack", 0);
		if (vod >= 1 && vod <= 6 && static_cast<size_t>(vod - 1) != d.profile.audio_track)
			d.extra_audio_tracks = {static_cast<size_t>(vod - 1)};
	}
	if (protocol == "whip") {
		OBSDataAutoRelease v = obs_data_get_obj(preset, "video");
		d.simulcast_layers = static_cast<int>(std::clamp<long long>(num(v, "simulcastLayers", 1), 1, 4));
	}
	d.auth_user = str(ss, "username");
	d.auth_password.clear();
	credential_store::get(d.id + kPasswordSuffix, d.auth_password); // none is fine
	host_log::add_secret(d.auth_password);
	blocked.clear();
	if (!credential_store::get(d.id, d.key)) // in memory only, for the output settings
		blocked = "no_key|" + d.name;
	else if (!platform_adapters::server_problem(d.server).empty()) // empty / malformed address (Phase 6)
		blocked = "no_server|" + d.name;
	else if (!platform_adapters::protocol_allowed(protocol, adapter))
		blocked = "protocol|" + d.name;
	else if (!platform_adapters::codec_allowed(preset, d.profile.video_kind))
		blocked = "codec|" + d.name;
	host_log::add_secret(d.key);
	return d;
}

bool ConfigService::bandwidth_target(const std::string &stream_preset_id, BandwidthTarget &out, protocol::Error &err) const
{
	obs_data_t *preset = store_.get("streamPreset", stream_preset_id);
	if (!preset) {
		err = {"not_found", "not_found|channel"};
		return false;
	}
	std::string blocked;
	const Destination d = stream_destination(preset, true, blocked);
	OBSDataAutoRelease to = obs_data_get_obj(preset, "service");
	const std::string adapter = str(to, "adapter");
	const bool own = adapter.empty() || adapter == "custom-rtmp";
	if ((!own && adapter != "twitch") || platform_adapters::protocol_of(d.server) != "rtmp") {
		err = {"rejected", "bw_unsupported|" + d.name};
		return false;
	}
	if (blocked.rfind("no_key|", 0) == 0 || blocked.rfind("no_server|", 0) == 0) {
		err = {"rejected", blocked};
		return false;
	}
	out = {d.server, d.key, d.auth_user, d.auth_password, d.ip_family, d.bind_ip, adapter == "twitch"};
	return true;
}

std::vector<std::pair<std::string, std::string>> ConfigService::twitch_servers() const
{
	std::vector<std::pair<std::string, std::string>> out;
	obs_module_t *module = obs_initialized() ? obs_get_module("rtmp-services") : nullptr;
	char *path = module ? obs_find_module_file(module, "services.json") : nullptr;
	OBSDataAutoRelease file = path ? obs_data_create_from_json_file(path) : nullptr;
	bfree(path);
	OBSDataArrayAutoRelease services = file ? obs_data_get_array(file, "services") : nullptr;
	for (size_t i = 0; services && i < obs_data_array_count(services); ++i) {
		OBSDataAutoRelease s = obs_data_array_item(services, i);
		if (strcmp(obs_data_get_string(s, "name"), "Twitch") != 0)
			continue;
		OBSDataArrayAutoRelease servers = obs_data_get_array(s, "servers");
		for (size_t j = 0; j < obs_data_array_count(servers); ++j) {
			OBSDataAutoRelease one = obs_data_array_item(servers, j);
			const std::string url = obs_data_get_string(one, "url");
			if (url.rfind("rtmp://", 0) == 0)
				out.emplace_back(obs_data_get_string(one, "name"), url);
		}
	}
	return out;
}

Destination ConfigService::recording_destination(obs_data_t *preset) const
{
	Destination d;
	d.id = "REC";
	d.name = str(preset, "name");
	d.kind = "record";
	d.profile = encoder_profile(preset);
	// "stream": the video encoding of a stream preset. Same settings = same
	// encoder key, so the EncoderManager shares the running encoder (D-29).
	if (str(preset, "encoderMode") == "stream") {
		if (obs_data_t *sp = store_.get("streamPreset", str(preset, "streamPresetId"))) {
			const EncoderProfile s = encoder_profile(sp);
			d.profile.video_kind = s.video_kind;
			d.profile.width = s.width;
			d.profile.height = s.height;
			d.profile.fps_divisor = s.fps_divisor;
			d.profile.video_bitrate_kbps = s.video_bitrate_kbps;
			d.profile.rate_control = s.rate_control;
			d.profile.cq_level = s.cq_level;
			d.profile.keyint_sec = s.keyint_sec;
			d.profile.options_json = s.options_json;
			d.profile.options_key = s.options_key;
			d.profile.vertical = s.vertical;
			d.profile.canvas_fit = s.canvas_fit;
			d.profile.canvas_position = s.canvas_position;
			d.profile.audio_bitrate_kbps = s.audio_bitrate_kbps;
		}
	}
	const auto tracks = recording_tracks(preset);
	d.profile.audio_track = tracks.front();
	d.extra_audio_tracks.assign(tracks.begin() + 1, tracks.end());
	const std::string c = str(preset, "container");
	d.record_format = c.empty() ? "mp4" : c; // Phase 5.1 files: hybrid MP4
	// "separateEncoder": never share an encoder with a stream, so the recording can be paused while streaming.
	// Off (default): equal settings share one encoder, as before.
	if (str(preset, "encoderMode") != "stream" && obs_data_get_bool(preset, "separateEncoder"))
		d.profile.own_tag = d.profile.audio_tag = "rec";
	if (OBSDataAutoRelease split = obs_data_get_obj(preset, "split")) {
		d.split = obs_data_get_bool(split, "enabled");
		d.split_minutes = static_cast<int>(num(split, "minutes", 0));
		d.split_mb = static_cast<int>(num(split, "sizeMb", 0));
	}
	d.auto_remux = obs_data_get_bool(preset, "autoRemux");
	if (d.record_format == "hls")
		d.split = d.auto_remux = false;
	if (OBSDataAutoRelease replay = obs_data_get_obj(preset, "replay")) {
		d.replay_seconds = static_cast<int>(num(replay, "seconds", 20));
		d.replay_mb = static_cast<int>(num(replay, "maxMb", 512));
	}
	return d;
}

AudioSpec ConfigService::audio_spec(const std::string &id) const
{
	AudioSpec a;
	obs_data_t *preset = store_.get("audioPreset", id);
	if (!preset)
		return a;
	a.preset_id = id;
	const auto dev = [&](const char *k, const char *def) {
		const std::string v = str(preset, k);
		return v.empty() ? std::string(def) : v;
	};
	a.monitoring_device = dev("monitoringDevice", "default");
	OBSDataAutoRelease ch = obs_data_get_obj(preset, "channels");
	for (const auto &slot : GlobalAudio::slots()) {
		a.devices[slot.name] = dev((std::string(slot.name) + "Device").c_str(), "disabled");
		OBSDataAutoRelease state = obs_data_get_obj(ch, slot.name);
		if (state)
			a.states[slot.name] = OBSData(state.Get());
	}
	return a;
}

bool ConfigService::build_spec(obs_data_t *profile, ContentSpec &out, std::string &error) const
{
	OBSDataAutoRelease v = obs_data_get_obj(profile, "video");
	out.video.base_width = out.video.output_width = static_cast<uint32_t>(num(v, "baseWidth", 1920));
	out.video.base_height = out.video.output_height = static_cast<uint32_t>(num(v, "baseHeight", 1080));
	if (has(v, "outputWidth") && has(v, "outputHeight")) { // Phase 13: output size separate from the canvas
		out.video.output_width = static_cast<uint32_t>(num(v, "outputWidth", out.video.base_width));
		out.video.output_height = static_cast<uint32_t>(num(v, "outputHeight", out.video.base_height));
	}
	out.video.fps = static_cast<uint32_t>(num(v, "fps", 60));
	out.video.fps_den = static_cast<uint32_t>(num(v, "fpsDen", 1));
	if (!video_rules::fps_valid(out.video.fps, out.video.fps_den))
		out.video.fps = 60, out.video.fps_den = 1; // a hand-edited file: never stop the engine over it
	const auto text = [&](const char *key, std::string &into, bool (*known)(const std::string &)) {
		if (const std::string s = str(v, key); !s.empty() && known(s))
			into = s;
	};
	text("colorFormat", out.video.color_format, video_rules::color_format_known);
	text("colorSpace", out.video.color_space, video_rules::color_space_known);
	if (video_rules::color_conflict(out.video.color_format, out.video.color_space))
		out.video.color_space = "709";
	if (str(v, "colorRange") == "full")
		out.video.color_range = "full";
	if (const std::string s = str(v, "scaleFilter"); s == "bilinear" || s == "lanczos" || s == "area")
		out.video.scale_filter = s;
	out.video.sdr_white = static_cast<uint32_t>(std::clamp<long long>(num(v, "sdrWhite", 300), 80, 480));
	out.video.hdr_peak = static_cast<uint32_t>(std::clamp<long long>(num(v, "hdrPeak", 1000), 100, 10000));
	obs_data_t *sc = store_.get("sceneCollection", str(profile, "sceneCollectionId"));
	obs_data_t *rec = store_.get("recordingPreset", str(profile, "recordingPresetId"));
	if (!sc || !rec) {
		error = std::string("missing_ref|") + (!sc ? "sceneCollection" : "recordingPreset");
		return false;
	}
	OBSDataAutoRelease scc = deep_copy(sc);
	input_secrets::reveal(scc);
	out.scene_collection = OBSData(scc.Get());
	out.scene_collection_id = str(profile, "sceneCollectionId");
	out.outputs.clear();
	out.output_blocked.clear();
	std::map<std::string, bool> enabled;
	for (const auto &id : output_ids(profile, &enabled)) {
		obs_data_t *p = store_.get("streamPreset", id);
		if (!p)
			continue; // reference integrity keeps this from happening; skip if a file was quarantined
		std::string blocked;
		out.outputs.push_back(stream_destination(p, enabled[id], blocked));
		if (!blocked.empty())
			out.output_blocked[id] = blocked;
	}
	out.recording = recording_destination(rec);
	out.recording_pattern = str(rec, "fileNamePattern");
	out.audio = audio_spec(str(profile, "audioPresetId"));
	return true;
}

bool ConfigService::active_spec(ContentSpec &out, std::string &error)
{
	const std::string id = active_profile_id();
	if (build_spec(store_.get("profile", id), out, error))
		return true;
	// The active profile lost a referenced file (e.g. quarantined): use a fresh template.
	host_log::error("settings: active profile cannot be used (%s): creating a new test template", error.c_str());
	if (env_.dev_template)
		create_dev_template();
	else
		create_user_template(false); // recovery: no welcome screen again
	error.clear();
	return build_spec(store_.get("profile", active_profile_id()), out, error);
}

std::vector<std::string> ConfigService::profiles_using(const std::string &kind, const std::string &id) const
{
	std::vector<std::string> names;
	for (const auto &[pid, p] : store_.all("profile")) {
		bool uses = false;
		if (kind == "sceneCollection")
			uses = str(p, "sceneCollectionId") == id;
		else if (kind == "recordingPreset")
			uses = str(p, "recordingPresetId") == id;
		else if (kind == "audioPreset")
			uses = str(p, "audioPresetId") == id;
		else if (kind == "streamPreset") {
			const auto ids = output_ids(p);
			uses = std::find(ids.begin(), ids.end(), id) != ids.end();
		}
		if (uses)
			names.push_back(str(p, "name"));
	}
	return names;
}

bool ConfigService::in_active_profile(const std::string &stream_preset_id, bool *enabled) const
{
	std::map<std::string, bool> en;
	const auto ids = output_ids(store_.get("profile", active_profile_id()), &en);
	const bool in = std::find(ids.begin(), ids.end(), stream_preset_id) != ids.end();
	if (in && enabled)
		*enabled = en[stream_preset_id];
	return in;
}

void ConfigService::after_engine_command(const std::string &cmd)
{
	if (EngineController::mutates_collection(cmd))
		content_dirty_ = true;
	// Global audio channels keep their state in the audio preset (Phase 5.4).
	if (cmd.rfind("audio.set", 0) == 0 || cmd.rfind("filter.", 0) == 0 || cmd == "source.setProperties")
		audio_dirty_ = true;
}

void ConfigService::tick_1s()
{
	if (content_dirty_)
		save_content_state();
	if (audio_dirty_)
		save_audio_state();
}

// A VST plugin's editor window changes state that no command reports: a document holding such a filter is
// saved on leaving it (quit, or before a settings command that may switch it), changed or not.
static bool holds_vst(obs_data_t *doc)
{
	return doc && std::strstr(obs_data_get_json(doc), "\"vst_filter\"");
}

void ConfigService::flush()
{
	const bool ready = engine_ && engine_->ready();
	if (content_dirty_ || (ready && holds_vst(store_.get("sceneCollection", engine_->collection_id()))))
		save_content_state();
	if (audio_dirty_ || (ready && holds_vst(store_.get("audioPreset", str(store_.get("profile", active_profile_id()), "audioPresetId")))))
		save_audio_state();
}

void ConfigService::attach(EngineController *engine)
{
	engine_ = engine;
	if (engine_) {
		engine_->set_recording_folder(str(store_.app(), "recordingFolder"));
		engine_->set_automation(automation_of(store_.app()));
		engine_->set_true_peak(obs_data_get_bool(store_.app(), "meterTruePeak"));
	}
}

void ConfigService::startup_audio(EngineConfig &cfg) const
{
	obs_data_t *app = store_.app();
	if (obs_data_get_int(app, "audioSampleRate") == 44100)
		cfg.audio_sample_rate = 44100;
	const std::string speakers = str(app, "audioSpeakers");
	for (const auto &[name, layout] : {std::pair<const char *, speaker_layout>{"mono", SPEAKERS_MONO},
					   {"2.1", SPEAKERS_2POINT1},
					   {"4.0", SPEAKERS_4POINT0},
					   {"4.1", SPEAKERS_4POINT1},
					   {"5.1", SPEAKERS_5POINT1},
					   {"7.1", SPEAKERS_7POINT1}})
		if (speakers == name)
			cfg.audio_speakers = layout;
	cfg.audio_low_latency = obs_data_get_bool(app, "audioLowLatency");
	cfg.audio_no_ducking = obs_data_get_bool(app, "audioNoDucking");
}

void ConfigService::save_audio_state()
{
	audio_dirty_ = false;
	if (!engine_ || !engine_->ready())
		return;
	const std::string id = str(store_.get("profile", active_profile_id()), "audioPresetId");
	obs_data_t *doc = store_.get("audioPreset", id);
	if (!doc || store_.read_only("audioPreset", id))
		return;
	// Slots that are disabled now keep their last saved state (re-enabling restores it).
	OBSDataAutoRelease now = engine_->global_audio_state();
	OBSDataAutoRelease before = obs_data_get_obj(doc, "channels");
	OBSDataAutoRelease merged = before ? deep_copy(before) : obs_data_create();
	for (const auto &slot : GlobalAudio::slots()) {
		OBSDataAutoRelease s = obs_data_get_obj(now, slot.name);
		if (s)
			obs_data_set_obj(merged, slot.name, s);
	}
	if (before && std::string(obs_data_get_json(before)) == obs_data_get_json(merged))
		return; // nothing changed (e.g. only a scene source was edited)
	OBSDataAutoRelease out = deep_copy(doc);
	obs_data_set_obj(out, "channels", merged);
	obs_data_set_string(out, "updatedAt", SettingsStore::now_iso().c_str());
	std::string err;
	if (!store_.save("audioPreset", id, out, err))
		host_log::error("settings: audio preset not saved (%s)", err.c_str());
}

void ConfigService::save_content_state()
{
	content_dirty_ = false;
	if (!engine_ || !engine_->ready())
		return;
	// The collection the engine loaded (not the active profile's current
	// reference: a profile change saves the old content before switching).
	const std::string sc_id = engine_->collection_id();
	obs_data_t *sc = store_.get("sceneCollection", sc_id);
	if (!sc || store_.read_only("sceneCollection", sc_id))
		return;
	// Phase 5.2: the whole collection is read back from the engine; the
	// document keeps its own metadata (name, template, createdAt).
	OBSDataAutoRelease state = engine_->collection_json();
	OBSDataAutoRelease doc = deep_copy(sc);
	OBSDataArrayAutoRelease sources = obs_data_get_array(state, "sources");
	OBSDataArrayAutoRelease scenes = obs_data_get_array(state, "scenes");
	input_secrets::hide(sources, sc_id); // addresses with a passphrase stay in the Credential Manager
	obs_data_set_array(doc, "sources", sources);
	obs_data_set_array(doc, "scenes", scenes);
	OBSDataArrayAutoRelease groups = obs_data_get_array(state, "groups"); // WP2
	obs_data_set_array(doc, "groups", groups);
	obs_data_set_string(doc, "currentSceneId", str(state, "currentSceneId").c_str());
	OBSDataAutoRelease transition = obs_data_get_obj(state, "transition"); // Phase 5.5
	if (transition)
		obs_data_set_obj(doc, "transition", transition);
	OBSDataAutoRelease studio = obs_data_get_obj(state, "studio"); // Phase 6.1: mode, Preview scene, swap
	if (studio)
		obs_data_set_obj(doc, "studio", studio);
	obs_data_set_string(doc, "updatedAt", SettingsStore::now_iso().c_str());
	std::string err;
	if (!store_.save("sceneCollection", sc_id, doc, err))
		host_log::error("settings: scene collection not saved (%s)", err.c_str());
}

bool ConfigService::collection_writable(protocol::Error &err) const
{
	const std::string sc_id = engine_ ? engine_->collection_id() : std::string();
	if (!sc_id.empty() && store_.read_only("sceneCollection", sc_id)) {
		fail(err, "rejected", "read_only", str(store_.get("sceneCollection", sc_id), "name"));
		return false;
	}
	return true;
}

std::string ConfigService::language() const
{
	return str(store_.app(), "language");
}


// A recording file name pattern: the tokens of the libobs formatter, plain characters and up to two
// sub-folders ("%CCYY-%MM/rec-%hh%mm%ss"). No dots and no drive or root, so it cannot leave the folder.
bool valid_file_pattern(const std::string &p)
{
	static const char *kTokens[] = {"CCYY", "CRES", "ORES", "FPS", "YY", "MM", "DD", "hh", "mm", "ss",
					"VF",   "Y",    "m",    "d",   "H",  "M",  "S",  "y"};
	if (p.empty() || p.size() > 128)
		return false;
	std::string segment;
	int folders = 0;
	const auto segment_ok = [](const std::string &s) {
		if (s.empty() || s.front() == ' ' || s.back() == ' ')
			return false;
		std::string low;
		for (char c : s)
			low += static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
		if (low == "con" || low == "prn" || low == "aux" || low == "nul")
			return false;
		return !(low.size() == 4 && (low.rfind("com", 0) == 0 || low.rfind("lpt", 0) == 0) && std::isdigit(static_cast<unsigned char>(low[3])));
	};
	for (size_t i = 0; i < p.size(); ++i) {
		const char c = p[i];
		if (c == '/') {
			if (!segment_ok(segment) || ++folders > 2)
				return false;
			segment.clear();
			continue;
		}
		if (c == '%') {
			const char *found = nullptr;
			for (const char *t : kTokens)
				if (p.compare(i + 1, std::strlen(t), t) == 0) {
					found = t;
					break;
				}
			if (!found)
				return false;
			segment += '%';
			segment += found;
			i += std::strlen(found);
			continue;
		}
		if (!(isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == ' '))
			return false;
		segment += c;
	}
	return segment_ok(segment);
}

// ---------------------------------------------------------------- validation

bool ConfigService::sanitize(const std::string &kind, obs_data_t *in, obs_data_t *base, obs_data_t *out, protocol::Error &e) const
{
	{
		// Start from a real copy of the stored document (nested objects included).
		OBSDataAutoRelease copy = deep_copy(base);
		obs_data_apply(out, copy);
	}
	if (has(in, "name")) {
		const std::string n = trim(str(in, "name"));
		if (!valid_name(n)) {
			fail(e, "invalid_params", "invalid", "name");
			return false;
		}
		obs_data_set_string(out, "name", n.c_str());
	}
	const auto ref = [&](const char *key, const char *k) {
		if (!has(in, key))
			return true;
		const std::string id = str(in, key);
		if (!store_.get(k, id)) {
			fail(e, "invalid_params", "missing_ref", k);
			return false;
		}
		obs_data_set_string(out, key, id.c_str());
		return true;
	};
	if (kind == "profile") {
		OBSDataAutoRelease vin = obs_data_get_obj(in, "video");
		if (vin) {
			OBSDataAutoRelease v = child(out, "video");
			// outputWidth = outputHeight = 0 means "same as the canvas": the fields are removed.
			const bool out_same = has(vin, "outputWidth") && has(vin, "outputHeight") && num(vin, "outputWidth", -1) == 0 &&
					      num(vin, "outputHeight", -1) == 0;
			if (out_same) {
				obs_data_erase(v, "outputWidth");
				obs_data_erase(v, "outputHeight");
			}
			// A new rate without a denominator is a whole number again.
			if (has(vin, "fps") && !has(vin, "fpsDen"))
				obs_data_erase(v, "fpsDen");
			if (!int_field(vin, v, "baseWidth", video_rules::kCanvasMinDim, video_rules::kProfileMaxDim, true, e) ||
			    !int_field(vin, v, "baseHeight", video_rules::kCanvasMinDim, video_rules::kProfileMaxDim, true, e) ||
			    !(out_same || (int_field(vin, v, "outputWidth", video_rules::kOutputMinDim, video_rules::kProfileMaxDim, true, e) &&
					   int_field(vin, v, "outputHeight", video_rules::kOutputMinDim, video_rules::kProfileMaxDim, true, e))) ||
			    !int_field(vin, v, "fps", 1, 240000, false, e) || !int_field(vin, v, "fpsDen", 1, 1001, false, e) ||
			    !str_one_of(vin, v, "colorFormat", {"NV12", "I420", "I444", "P010", "I010", "P216", "P416", "BGRA"}, e) ||
			    !str_one_of(vin, v, "colorSpace", {"sRGB", "709", "601", "2100PQ", "2100HLG"}, e) ||
			    !str_one_of(vin, v, "colorRange", {"partial", "full"}, e) ||
			    !str_one_of(vin, v, "scaleFilter", {"bicubic", "bilinear", "lanczos", "area"}, e) ||
			    !int_field(vin, v, "sdrWhite", 80, 480, false, e) || !int_field(vin, v, "hdrPeak", 100, 10000, false, e))
				return false;
			bool_field(vin, v, "aspectLock");
			if (!video_rules::fps_valid(num(v, "fps", 60), num(v, "fpsDen", 1))) {
				fail(e, "invalid_params", "invalid", "fps");
				return false;
			}
			const std::string format = str(v, "colorFormat").empty() ? "NV12" : str(v, "colorFormat");
			if (video_rules::color_conflict(format, str(v, "colorSpace"))) {
				fail(e, "invalid_params", "invalid", "color"); // HDR needs a 10-bit format
				return false;
			}
			if (!video_rules::size_problem(num(v, "baseWidth", 1920), num(v, "baseHeight", 1080), true, true).empty() ||
			    has(v, "outputWidth") != has(v, "outputHeight") ||
			    (has(v, "outputWidth") &&
			     !video_rules::size_problem(num(v, "outputWidth", 0), num(v, "outputHeight", 0), false, true).empty())) {
				fail(e, "invalid_params", "invalid", "size"); // pixel cap, or only one output side given
				return false;
			}
			obs_data_set_obj(out, "video", v);
		}
		if (!ref("sceneCollectionId", "sceneCollection") || !ref("recordingPresetId", "recordingPreset") ||
		    !ref("audioPresetId", "audioPreset"))
			return false;
		if (has(in, "outputs")) {
			OBSDataArrayAutoRelease arr = obs_data_get_array(in, "outputs");
			OBSDataArrayAutoRelease clean = obs_data_array_create();
			std::set<std::string> seen;
			if (obs_data_array_count(arr) > 8) {
				fail(e, "invalid_params", "invalid", "outputs");
				return false;
			}
			for (size_t i = 0; i < obs_data_array_count(arr); ++i) {
				OBSDataAutoRelease o = obs_data_array_item(arr, i);
				const std::string id = str(o, "streamPresetId");
				if (!store_.get("streamPreset", id) || !seen.insert(id).second) {
					fail(e, "invalid_params", "missing_ref", "streamPreset");
					return false;
				}
				OBSDataAutoRelease c = obs_data_create();
				obs_data_set_string(c, "streamPresetId", id.c_str());
				obs_data_set_bool(c, "enabled", !has(o, "enabled") || obs_data_get_bool(o, "enabled"));
				obs_data_array_push_back(clean, c);
			}
			obs_data_set_array(out, "outputs", clean);
		}
		return true;
	}
	if (kind == "streamPreset") {
		OBSDataAutoRelease svc_in = obs_data_get_obj(in, "service");
		OBSDataAutoRelease ss_in = svc_in ? obs_data_get_obj(svc_in, "settings") : nullptr;
		// Platform adapter (Phase 6, D-69): an allowlisted id; the server field is
		// validated by the shared rules (platform_adapters::server_problem).
		if (has(svc_in, "adapter")) {
			const std::string ad = str(svc_in, "adapter");
			if (!platform_adapters::known(ad)) {
				fail(e, "invalid_params", "invalid", "adapter");
				return false;
			}
			OBSDataAutoRelease svc = child(out, "service");
			obs_data_set_string(svc, "adapter", ad.c_str());
			obs_data_set_obj(out, "service", svc);
		}
		if (has(ss_in, "username")) {
			const std::string user = trim(str(ss_in, "username"));
			bool printable = user.size() <= 128;
			for (unsigned char ch : user)
				printable = printable && ch >= 0x20 && ch != 0x7F;
			if (!printable) {
				fail(e, "invalid_params", "invalid", "username");
				return false;
			}
			OBSDataAutoRelease svc = child(out, "service");
			OBSDataAutoRelease ss = child(svc, "settings");
			obs_data_set_string(ss, "username", user.c_str());
			obs_data_set_obj(svc, "settings", ss);
			obs_data_set_obj(out, "service", svc);
		}
		if (has(ss_in, "server")) {
			const std::string s = trim(str(ss_in, "server"));
			// An empty address is a draft (a platform preset whose address the user has not
			// pasted yet); it cannot be started (blocked: no_server).
			const std::string problem = s.empty() ? "" : platform_adapters::server_problem(s);
			if (!problem.empty()) {
				fail(e, "invalid_params", "invalid", "server");
				return false;
			}
			OBSDataAutoRelease svc = child(out, "service");
			OBSDataAutoRelease ss = child(svc, "settings");
			obs_data_set_string(ss, "server", s.c_str());
			obs_data_set_obj(svc, "settings", ss);
			obs_data_set_obj(out, "service", svc);
		}
		if (!media_fields(in, out, e))
			return false;
		OBSDataAutoRelease rin = obs_data_get_obj(in, "reconnect");
		if (rin) {
			OBSDataAutoRelease r = child(out, "reconnect");
			bool_field(rin, r, "enabled");
			if (!int_field(rin, r, "retryDelaySec", 1, 30, false, e) || !int_field(rin, r, "maxRetries", 0, 100, false, e))
				return false;
			obs_data_set_obj(out, "reconnect", r);
		}
		if (OBSDataAutoRelease din = obs_data_get_obj(in, "delay")) { // WP2: stream delay, 0 = off
			OBSDataAutoRelease d = child(out, "delay");
			bool_field(din, d, "preserve");
			if (!int_field(din, d, "sec", 0, 1800, false, e))
				return false;
			obs_data_set_obj(out, "delay", d);
		}
		if (OBSDataAutoRelease nin = obs_data_get_obj(in, "network")) {
			OBSDataAutoRelease n = child(out, "network");
			bool_field(nin, n, "dynamicBitrate");
			bool_field(nin, n, "lowLatency");
			if (!str_one_of(nin, n, "ipFamily", {"", "IPv4", "IPv6"}, e))
				return false;
			if (has(nin, "bindIp")) {
				// An address of this computer, written as numbers (no names, so nothing is looked up).
				const std::string ip = trim(str(nin, "bindIp"));
				if (ip.size() > 45 || ip.find_first_not_of("0123456789abcdefABCDEF:.") != std::string::npos) {
					fail(e, "invalid_params", "invalid", "bindIp");
					return false;
				}
				obs_data_set_string(n, "bindIp", ip.c_str());
			}
			obs_data_set_obj(out, "network", n);
		}
		return true;
	}
	if (kind == "recordingPreset") {
		// WP2: automatic split, remux to MP4 and the replay buffer (all optional).
		bool_field(in, out, "autoRemux");
		bool_field(in, out, "separateEncoder");
		if (OBSDataAutoRelease sin = obs_data_get_obj(in, "split")) {
			OBSDataAutoRelease s = child(out, "split");
			bool_field(sin, s, "enabled");
			if (!int_field(sin, s, "minutes", 0, 1440, false, e) || !int_field(sin, s, "sizeMb", 0, 100000, false, e))
				return false;
			obs_data_set_obj(out, "split", s);
		}
		if (OBSDataAutoRelease rin = obs_data_get_obj(in, "replay")) {
			OBSDataAutoRelease r = child(out, "replay");
			if (!int_field(rin, r, "seconds", 5, 21600, false, e) || !int_field(rin, r, "maxMb", 16, 8192, false, e))
				return false;
			obs_data_set_obj(out, "replay", r);
		}
		if (has(in, "fileNamePattern")) {
			const std::string p = trim(str(in, "fileNamePattern"));
			if (!valid_file_pattern(p)) {
				fail(e, "invalid_params", "invalid", "fileNamePattern");
				return false;
			}
			obs_data_set_string(out, "fileNamePattern", p.c_str());
		}
		// Phase 5.4: formats of this runtime (docs/29 §4), encoder sharing with a stream preset.
		if (!str_one_of(in, out, "container", {"mkv", "mp4", "mov", "fragmented_mp4", "fragmented_mov", "flv", "mpegts", "hls"}, e) ||
		    !str_one_of(in, out, "encoderMode", {"own", "stream"}, e) || !media_fields(in, out, e, true))
			return false;
		if (has(in, "streamPresetId")) {
			const std::string sp = str(in, "streamPresetId");
			if (!sp.empty() && !store_.get("streamPreset", sp)) {
				fail(e, "invalid_params", "missing_ref", "streamPreset");
				return false;
			}
			obs_data_set_string(out, "streamPresetId", sp.c_str());
		}
		if (str(out, "encoderMode") == "stream" && !store_.get("streamPreset", str(out, "streamPresetId"))) {
			fail(e, "invalid_params", "missing_ref", "streamPreset");
			return false;
		}
		// The container must hold the video codec (e.g. no AV1 in MOV).
		OBSDataAutoRelease v = obs_data_get_obj(out, "video");
		std::string codec = str(v, "encoder");
		if (str(out, "encoderMode") == "stream") {
			OBSDataAutoRelease sv = obs_data_get_obj(store_.get("streamPreset", str(out, "streamPresetId")), "video");
			codec = str(sv, "encoder");
		}
		const std::string container = str(out, "container").empty() ? "mp4" : str(out, "container");
		if (!record_format_supports(container, codec.empty() ? "nvenc" : codec)) {
			fail(e, "invalid_params", "format_codec", container + "/" + codec);
			return false;
		}
		OBSDataAutoRelease au = obs_data_get_obj(out, "audio");
		const std::string audio = str(au, "codec").empty() ? "aac" : str(au, "codec");
		if (!record_format_takes_audio(container, audio)) {
			fail(e, "invalid_params", "format_codec", container + "/" + audio);
			return false;
		}
		if (container == "flv" && recording_tracks(out).size() > 1) { // FLV carries one audio track
			fail(e, "invalid_params", "format_codec", "flv/audio");
			return false;
		}
		return true;
	}
	if (kind == "audioPreset") {
		// Phase 5.4: global devices ("disabled" = nothing opened, the default),
		// monitoring device, saved channel state. Any well-formed device id is
		// kept: a device may be unplugged now (shown as "not found").
		if (!one_of(in, out, "sampleRate", {48000}, e) || !device_field(in, out, "monitoringDevice", false, e))
			return false;
		for (const auto &slot : GlobalAudio::slots())
			if (!device_field(in, out, (std::string(slot.name) + "Device").c_str(), true, e))
				return false;
		OBSDataAutoRelease ch = obs_data_get_obj(in, "channels");
		if (ch) {
			OBSDataAutoRelease clean = obs_data_create();
			for (const auto &slot : GlobalAudio::slots()) {
				OBSDataAutoRelease s = obs_data_get_obj(ch, slot.name);
				if (!s)
					continue;
				if (!channel_state_ok(s)) {
					fail(e, "invalid_params", "invalid", "channels");
					return false;
				}
				OBSDataAutoRelease copy = deep_copy(s);
				obs_data_set_obj(clean, slot.name, copy);
			}
			obs_data_set_obj(out, "channels", clean);
		}
		return true;
	}
	if (kind == "workspace") {
		OBSDataAutoRelease lin = obs_data_get_obj(in, "layout");
		if (lin) {
			OBSDataAutoRelease l = obs_data_create(); // replaced as a whole (missing = token default)
			for (const auto &[k, lo, hi] : {std::tuple<const char *, double, double>{"left", 180, 480},
							{"right", 300, 560},
							{"bottom", 150, 480},
							{"split", 0.15, 0.85},
							{"scenesW", 160, 560}, // Phase 14 bottom panel row
							{"sourcesW", 160, 560},
							{"controlsW", 220, 480},
							{"hideScenes", 0, 1},
							{"hideSources", 0, 1},
							{"hideMixer", 0, 1},
							{"dockLeft", 200, 900}, // Phase 5.5 browser dock columns
							{"dockRight", 200, 900}})
				if (has(lin, k)) {
					const double v = obs_data_get_double(lin, k);
					if (std::isfinite(v))
						obs_data_set_double(l, k, std::clamp(v, lo, hi));
				}
			obs_data_set_obj(out, "layout", l);
		}
		if (has(in, "dockLayout")) {
			// Phase 15: the docking layout (panel tree, tabs, hidden panels, detached windows) is one JSON
			// text owned by the UI, which validates its structure on load and falls back to the default
			// layout when it is damaged. The host only keeps it bounded and well-formed JSON (an object).
			const std::string text = str(in, "dockLayout");
			OBSDataAutoRelease parsed = text.empty() ? nullptr : obs_data_create_from_json(text.c_str());
			if (text.size() > 16384 || !parsed) {
				fail(e, "invalid_params", "invalid", "dockLayout");
				return false;
			}
			obs_data_set_string(out, "dockLayout", text.c_str());
		}
		bool_field(in, out, "previewEnabled");
		bool_field(in, out, "previewSnap"); // Phase 5.3 editor options
		for (const char *k : {"previewSnapScreen", "previewSnapCenter", "previewSnapSources", "previewSafeAreas", "previewSpacing"})
			bool_field(in, out, k);
		if (!int_field(in, out, "previewSnapDistance", 1, 100, false, e) || !str_one_of(in, out, "previewScale", {"window", "canvas", "output"}, e))
			return false;
		return str_one_of(in, out, "previewEditMode", {"edit", "interact"}, e);
	}
	if (kind == "sceneCollection") {
		// Scenes and sources are edited by the scene editor (later phase); only the name here.
		for (const char *k : {"sources", "scenes", "groups"})
			if (has(in, k)) {
				fail(e, "rejected", "not_supported", "scene editing");
				return false;
			}
		return true;
	}
	fail(e, "invalid_params", "invalid", "kind");
	return false;
}

bool ConfigService::save(const std::string &kind, const std::string &id, obs_data_t *doc, protocol::Error &err)
{
	if (store_.read_only(kind, id)) {
		fail(err, "rejected", "read_only", str(doc, "name"));
		return false;
	}
	obs_data_set_string(doc, "updatedAt", SettingsStore::now_iso().c_str());
	std::string e;
	if (!store_.save(kind, id, doc, e)) {
		fail(err, "internal", "save_failed", e);
		return false;
	}
	return true;
}

// ---------------------------------------------------------------- snapshot

obs_data_t *ConfigService::snapshot() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "activeProfileId", active_profile_id().c_str());
	obs_data_set_string(d, "activeWorkspaceId", str(store_.app(), "lastWorkspaceId").c_str());
	OBSDataAutoRelease items = obs_data_create();
	OBSDataArrayAutoRelease ro = obs_data_array_create();
	for (const auto &kind : SettingsStore::kinds()) {
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		for (const auto &[id, doc] : store_.all(kind)) {
			obs_data_array_push_back(arr, doc);
			if (store_.read_only(kind, id)) {
				OBSDataAutoRelease r = obs_data_create();
				obs_data_set_string(r, "kind", kind.c_str());
				obs_data_set_string(r, "id", id.c_str());
				obs_data_array_push_back(ro, r);
			}
		}
		obs_data_set_array(items, kind.c_str(), arr);
	}
	obs_data_set_obj(d, "items", items);
	obs_data_set_array(d, "readOnly", ro);
	OBSDataArrayAutoRelease secrets = obs_data_array_create(); // presence only, never values
	for (const auto &id : has_secret_) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "id", id.c_str());
		obs_data_array_push_back(secrets, s);
	}
	obs_data_set_array(d, "secrets", secrets);
	OBSDataArrayAutoRelease passwords = obs_data_array_create();
	for (const auto &id : has_password_) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "id", id.c_str());
		obs_data_array_push_back(passwords, s);
	}
	obs_data_set_array(d, "passwords", passwords);
	OBSDataArrayAutoRelease rec = obs_data_array_create();
	for (const auto &n : store_.notices()) {
		OBSDataAutoRelease r = obs_data_create();
		obs_data_set_string(r, "file", n.file.c_str());
		obs_data_set_string(r, "action", n.action.c_str());
		obs_data_set_string(r, "detail", n.detail.c_str());
		obs_data_array_push_back(rec, r);
	}
	obs_data_set_array(d, "recovered", rec);
	const auto u8 = store_.root().u8string();
	obs_data_set_string(d, "settingsDir", std::string(u8.begin(), u8.end()).c_str());
	return d;
}

void ConfigService::changed()
{
	OBSDataAutoRelease s = snapshot();
	emit_("config.changed", s);
}

// ---------------------------------------------------------------- commands

bool ConfigService::app_flag(const char *key) const
{
	return obs_data_get_bool(store_.app(), key);
}

std::string ConfigService::app_text(const char *key) const
{
	return obs_data_get_string(store_.app(), key);
}

void ConfigService::clear_app_flag(const char *key)
{
	OBSDataAutoRelease app = deep_copy(store_.app());
	obs_data_set_bool(app, key, false);
	std::string error;
	if (!store_.save_app(app, error))
		host_log::error("settings: %s could not be cleared (%s)", key, error.c_str());
}

bool ConfigService::is_config_command(const std::string &c)
{
	if (c.rfind("custom.", 0) == 0)
		return true;
	return c.rfind("config.", 0) == 0 || c == "platform.list" || c == "service.list" || c == "preset.check" || c == "video.check" || c == "preflight.run" || c.rfind("settings.", 0) == 0 || c.rfind("workspace.", 0) == 0 ||
	       c.rfind("secret.", 0) == 0 || c == "profile.apply" || c.rfind("obs.", 0) == 0;
}

bool ConfigService::apply_active_change(const std::string &kind, const std::string &id, obs_data_t *before,
					protocol::Error &err)
{
	// Called after a successful save of an item the active profile uses.
	if (!engine_ || !engine_->ready())
		return true;
	std::string e;
	bool ok = true;
	obs_data_t *profile = store_.get("profile", active_profile_id());
	if (kind == "streamPreset") {
		bool enabled = true;
		in_active_profile(id, &enabled);
		std::string blocked;
		ok = engine_->set_output(stream_destination(store_.get(kind, id), enabled, blocked), blocked, e);
	} else if (kind == "recordingPreset") {
		obs_data_t *rec = store_.get(kind, id);
		ok = engine_->set_recording(recording_destination(rec), str(rec, "fileNamePattern"), e);
	} else if (kind == "audioPreset") {
		engine_->set_audio(audio_spec(id)); // devices can change on air (like a cable swap)
	} else if (kind == "profile") {
		OBSDataAutoRelease vb = obs_data_get_obj(before, "video"), va = obs_data_get_obj(profile, "video");
		const bool full = std::string(obs_data_get_json(vb)) != obs_data_get_json(va) ||
				  str(before, "sceneCollectionId") != str(profile, "sceneCollectionId");
		if (full) {
			ContentSpec spec;
			ok = build_spec(profile, spec, e) && engine_->apply(spec, e);
		} else {
			std::map<std::string, bool> en_before, en_after;
			const auto ids_before = output_ids(before, &en_before);
			const auto ids_after = output_ids(profile, &en_after);
			for (const auto &o : ids_before)
				if (!en_after.count(o))
					ok = engine_->remove_output(o, e) && ok;
			for (const auto &o : ids_after)
				if (!en_before.count(o) || en_before[o] != en_after[o]) {
					std::string blocked;
					ok = engine_->set_output(stream_destination(store_.get("streamPreset", o), en_after[o], blocked),
								 blocked, e) && ok;
				}
			if (str(before, "recordingPresetId") != str(profile, "recordingPresetId")) {
				obs_data_t *rec = store_.get("recordingPreset", str(profile, "recordingPresetId"));
				ok = engine_->set_recording(recording_destination(rec), str(rec, "fileNamePattern"), e) && ok;
			}
			if (str(before, "audioPresetId") != str(profile, "audioPresetId"))
				engine_->set_audio(audio_spec(str(profile, "audioPresetId")));
		}
	}
	if (!ok)
		fail(err, "rejected", "engine", e);
	return ok;
}

// Pre-broadcast check (Phase 13, D-97). Everything here is derived from saved
// settings ("estimate"), never from a measurement or a network access. The UI
// adds the measured values of running outputs next to it.
bool ConfigService::preflight(OBSDataAutoRelease &result, protocol::Error &)
{
	obs_data_t *prof = store_.get("profile", active_profile_id());
	OBSDataAutoRelease pv = obs_data_get_obj(prof, "video");
	const int canvas_fps = rounded_fps(pv);
	const std::string color_format = str(pv, "colorFormat").empty() ? "NV12" : str(pv, "colorFormat");
	const bool deep = video_rules::needs_high_depth_encoder(color_format, str(pv, "colorSpace"));
	std::map<std::string, bool> en;
	const auto ids = output_ids(prof, &en);

	result = obs_data_create();
	OBSDataArrayAutoRelease targets = obs_data_array_create();
	std::map<std::string, std::vector<std::string>> by_key; // video encoder key -> destination ids
	std::map<std::string, int> by_server;
	long long est_kbps = 0;
	int enabled_count = 0, errors = 0, warns = 0;
	bool any_x264 = false, any_nvenc = false;

	for (const auto &id : ids) {
		obs_data_t *sp = store_.get("streamPreset", id);
		if (!sp)
			continue;
		const bool on = en[id];
		OBSDataAutoRelease t = obs_data_create();
		obs_data_set_string(t, "id", id.c_str());
		obs_data_set_string(t, "name", str(sp, "name").c_str());
		obs_data_set_bool(t, "enabled", on);
		OBSDataAutoRelease svc = obs_data_get_obj(sp, "service");
		OBSDataAutoRelease ss = svc ? obs_data_get_obj(svc, "settings") : nullptr;
		const std::string adapter = str(svc, "adapter").empty() ? "custom-rtmp" : str(svc, "adapter");
		obs_data_set_string(t, "adapter", adapter.c_str());
		const EncoderProfile ep = encoder_profile(sp);
		const int fps = ep.fps_divisor ? canvas_fps / static_cast<int>(ep.fps_divisor) : canvas_fps;
		obs_data_set_int(t, "width", ep.width);
		obs_data_set_int(t, "height", ep.height);
		obs_data_set_int(t, "fps", fps);
		obs_data_set_int(t, "videoKbps", ep.video_bitrate_kbps);
		obs_data_set_int(t, "audioKbps", ep.audio_bitrate_kbps);
		obs_data_set_string(t, "encoder", ep.video_kind.c_str());
		obs_data_set_bool(t, "ownEncoder", !ep.own_tag.empty());
		obs_data_set_bool(t, "hasKey", has_secret_.count(id) > 0);
		if (on) {
			++enabled_count;
			est_kbps += ep.video_bitrate_kbps + ep.audio_bitrate_kbps;
			by_key[ep.video_key()].push_back(id);
			++by_server[str(ss, "server")];
			if (ep.video_kind == "x264")
				any_x264 = true;
			else if (encoder_options::is_nvenc(ep.video_kind))
				any_nvenc = true;
		}
		OBSDataArrayAutoRelease f = platform_adapters::check(sp, has_secret_.count(id) > 0, 0, canvas_fps);
		// Encoder availability: only encoders this runtime registered can start.
		if (on && obs_initialized() && !obs_get_encoder_codec(EncoderManager::video_encoder_id(ep.video_kind))) {
			OBSDataAutoRelease fi = obs_data_create();
			obs_data_set_string(fi, "level", "error");
			obs_data_set_string(fi, "code", "encoder_unavailable");
			obs_data_set_string(fi, "a", ep.video_kind.c_str());
			obs_data_array_push_back(f, fi);
		}
		if (on && deep && encoder_options::is_h264(ep.video_kind)) {
			OBSDataAutoRelease fi = obs_data_create();
			obs_data_set_string(fi, "level", "error");
			obs_data_set_string(fi, "code", "hdr_codec");
			obs_data_array_push_back(f, fi);
		}
		obs_data_set_array(t, "findings", f);
		if (on)
			for (size_t i = 0; i < obs_data_array_count(f); ++i) {
				OBSDataAutoRelease fi = obs_data_array_item(f, i);
				const std::string lv = str(fi, "level");
				errors += lv == "error";
				warns += lv == "warn";
			}
		obs_data_array_push_back(targets, t);
	}
	obs_data_set_array(result, "targets", targets);

	// Settings-level findings (not tied to one target).
	OBSDataArrayAutoRelease general = obs_data_array_create();
	const auto gadd = [&](const char *level, const char *code, const std::string &a = "", const std::string &b = "") {
		OBSDataAutoRelease fi = obs_data_create();
		obs_data_set_string(fi, "level", level);
		obs_data_set_string(fi, "code", code);
		if (!a.empty())
			obs_data_set_string(fi, "a", a.c_str());
		if (!b.empty())
			obs_data_set_string(fi, "b", b.c_str());
		obs_data_array_push_back(general, fi);
		warns += std::string(level) == "warn";
		errors += std::string(level) == "error";
	};
	if (enabled_count == 0)
		gadd("error", "no_targets");
	for (const auto &[server, n] : by_server)
		if (n > 1 && !server.empty())
			gadd("warn", "dup_server", std::to_string(n)); // two targets to one address: usually a copy-paste mistake
	const long long pw = num(pv, "baseWidth", 1920), ph = num(pv, "baseHeight", 1080);
	const long long ow = has(pv, "outputWidth") ? num(pv, "outputWidth", pw) : 0;
	const long long oh = has(pv, "outputHeight") ? num(pv, "outputHeight", ph) : 0;
	{
		OBSDataArrayAutoRelease vf = video_rules::check(pw, ph, ow, oh, canvas_fps, any_x264 && !any_nvenc ? "x264" : "nvenc");
		for (size_t i = 0; i < obs_data_array_count(vf); ++i) {
			OBSDataAutoRelease fi = obs_data_array_item(vf, i);
			const std::string lv = str(fi, "level");
			gadd(lv.c_str(), str(fi, "code").c_str(), str(fi, "a"), str(fi, "b"));
		}
	}
	int groups_shared = 0;
	for (const auto &[key, users] : by_key)
		groups_shared += users.size() > 1;
	obs_data_set_array(result, "general", general);

	OBSDataAutoRelease sum = obs_data_create();
	obs_data_set_int(sum, "enabled", enabled_count);
	obs_data_set_int(sum, "errors", errors);
	obs_data_set_int(sum, "warnings", warns);
	obs_data_set_int(sum, "estimatedKbps", est_kbps); // settings-based, before protocol overhead
	obs_data_set_int(sum, "videoEncoders", static_cast<long long>(by_key.size()));
	obs_data_set_int(sum, "sharedEncoderGroups", groups_shared);
	obs_data_set_bool(sum, "usesGpuEncoder", any_nvenc);
	obs_data_set_bool(sum, "usesCpuEncoder", any_x264);
	obs_data_set_string(sum, "basis", "settings"); // estimate, not a measurement
	obs_data_set_obj(result, "summary", sum);
	return true;
}

namespace {
constexpr char kCustomSecret[] = "custom.ffmpeg"; // credential id of the custom output's {key}
}

// Custom FFmpeg output (REC-11): the settings live in app.json, the {key} only in the credential store.
bool ConfigService::handle_custom(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	const auto stored = [&] {
		ffmpeg_custom::Settings s;
		OBSDataAutoRelease saved = obs_data_get_obj(store_.app(), "customOutput");
		std::string ignored;
		ffmpeg_custom::Settings parsed;
		if (saved && ffmpeg_custom::from_json(saved, parsed, ignored))
			s = parsed; // a damaged entry reads as the defaults
		return s;
	};
	const auto refuse = [&](const std::string &e) {
		const size_t bar = e.find('|');
		fail(err, "rejected", e.substr(0, bar), bar == std::string::npos ? "" : e.substr(bar + 1));
		return false;
	};
	const bool running = engine_ && std::string(engine_->custom_status().state) != "idle" &&
			     std::string(engine_->custom_status().state) != "failed";

	if (c == "custom.save") {
		OBSDataAutoRelease in = obs_data_get_obj(req.params, "settings");
		ffmpeg_custom::Settings s;
		std::string e;
		if (!in || !ffmpeg_custom::from_json(in, s, e))
			return refuse(in ? e : "invalid|settings");
		OBSDataAutoRelease app = deep_copy(store_.app());
		OBSDataAutoRelease out = ffmpeg_custom::to_json(s);
		obs_data_set_obj(app, "customOutput", out);
		if (!store_.save_app(app, e)) {
			fail(err, "internal", "save_failed", e);
			return false;
		}
	} else if (c == "custom.setKey") {
		if (running)
			return refuse("custom_busy");
		const std::string value = str(req.params, "value");
		std::string e;
		if (value.empty()) {
			credential_store::remove(kCustomSecret);
		} else {
			if (value.size() > 512 || std::any_of(value.begin(), value.end(), [](unsigned char ch) {
				    return ch <= 0x20 || ch == 0x7F || ch == '&' || ch == '#';
			    }))
				return refuse("invalid|key");
			if (!credential_store::set(kCustomSecret, value, e, "custom FFmpeg output"))
				return refuse("save_failed|" + e);
			host_log::add_secret(value);
		}
	} else if (c == "custom.start") {
		if (!engine_ || !engine_->ready())
			return refuse("custom_failed");
		const ffmpeg_custom::Settings s = stored();
		std::string secret, e;
		credential_store::get(kCustomSecret, secret);
		host_log::add_secret(secret);
		ffmpeg_custom::Resolved r;
		if (!ffmpeg_custom::resolve(s, secret, engine_->recording_folder(), r, e) ||
		    !engine_->start_custom(s, r, e))
			return refuse(e);
	} else if (c == "custom.stop") {
		if (engine_)
			engine_->stop_custom();
	} else if (c != "custom.get") {
		fail(err, "unknown_command", "unknown_command", c);
		return false;
	}

	result = obs_data_create();
	OBSDataAutoRelease settings = ffmpeg_custom::to_json(stored());
	obs_data_set_obj(result, "settings", settings);
	OBSDataArrayAutoRelease formats = obs_data_array_create();
	for (const auto &name : ffmpeg_custom::formats()) {
		OBSDataAutoRelease row = obs_data_create();
		obs_data_set_string(row, "name", name.c_str());
		obs_data_array_push_back(formats, row);
	}
	obs_data_set_array(result, "formats", formats);
	obs_data_set_bool(result, "hasKey", credential_store::exists(kCustomSecret));
	const ffmpeg_custom::Status st = engine_ ? engine_->custom_status() : ffmpeg_custom::Status{};
	obs_data_set_string(result, "state", st.state);
	obs_data_set_string(result, "error", st.error.c_str());
	obs_data_set_string(result, "address", st.address.c_str());
	obs_data_set_double(result, "bytes", static_cast<double>(st.bytes));
	obs_data_set_double(result, "seconds", st.seconds);
	return true;
}

bool ConfigService::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	if (req.cmd.rfind("obs.", 0) == 0)
		return handle_obs(req, result, err);
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	const bool live = engine_ && engine_->ready() && !engine_->everything_settled();
	// Pending scene edits go to the file first (a duplicate/export must not copy an older version).
	if (c != "config.list")
		flush();

	if (c.rfind("custom.", 0) == 0)
		return handle_custom(req, result, err);
	if (c == "config.list") {
		result = snapshot();
		return true;
	}
	if (c == "platform.list") {
		result = obs_data_create();
		OBSDataArrayAutoRelease cat = platform_adapters::catalog();
		obs_data_set_array(result, "platforms", cat);
		return true;
	}
	if (c == "service.list") {
		// The services OBS ships (rtmp-services data file). Only their RTMP(S) server addresses are offered:
		// the address goes into our own server field, and the stream key stays with the user as before.
		obs_module_t *module = obs_initialized() ? obs_get_module("rtmp-services") : nullptr;
		char *path = module ? obs_find_module_file(module, "services.json") : nullptr;
		OBSDataAutoRelease file = path ? obs_data_create_from_json_file(path) : nullptr;
		bfree(path);
		if (!file) {
			err = {"not_ready", "service list not available"};
			return false;
		}
		result = obs_data_create();
		OBSDataArrayAutoRelease out = obs_data_array_create();
		OBSDataArrayAutoRelease services = obs_data_get_array(file, "services");
		for (size_t i = 0; i < obs_data_array_count(services); ++i) {
			OBSDataAutoRelease s = obs_data_array_item(services, i);
			OBSDataArrayAutoRelease servers = obs_data_get_array(s, "servers");
			OBSDataArrayAutoRelease usable = obs_data_array_create();
			for (size_t j = 0; j < obs_data_array_count(servers); ++j) {
				OBSDataAutoRelease one = obs_data_array_item(servers, j);
				const std::string url = obs_data_get_string(one, "url");
				if (url.rfind("rtmp://", 0) != 0 && url.rfind("rtmps://", 0) != 0)
					continue; // "auto" needs the service's own API; other protocols are not offered
				OBSDataAutoRelease u = obs_data_create();
				obs_data_set_string(u, "name", obs_data_get_string(one, "name"));
				obs_data_set_string(u, "url", url.c_str());
				obs_data_array_push_back(usable, u);
			}
			if (!obs_data_array_count(usable))
				continue;
			OBSDataAutoRelease d = obs_data_create();
			obs_data_set_string(d, "name", obs_data_get_string(s, "name"));
			obs_data_set_bool(d, "common", obs_data_get_bool(s, "common"));
			obs_data_set_array(d, "servers", usable);
			// The service's published limits (OBS applies the same ones); 0 = it names none.
			if (OBSDataAutoRelease rec = obs_data_get_obj(s, "recommended")) {
				obs_data_set_int(d, "keyintSec", obs_data_get_int(rec, "keyint"));
				obs_data_set_int(d, "maxVideoKbps", obs_data_get_int(rec, "max video bitrate"));
				obs_data_set_int(d, "maxAudioKbps", obs_data_get_int(rec, "max audio bitrate"));
			}
			obs_data_array_push_back(out, d);
		}
		obs_data_set_array(result, "services", out);
		return true;
	}
	if (c == "preset.check") { // read-only: findings for a stored or draft stream preset (Phase 6)
		std::string pid;
		if (!protocol::get_string(p, "id", pid, err))
			return false;
		obs_data_t *stored = store_.get("streamPreset", pid);
		OBSDataAutoRelease draft = obs_data_get_obj(p, "data");
		obs_data_t *doc = draft ? draft.Get() : stored;
		if (!doc) {
			fail(err, "invalid_params", "not_found", "streamPreset");
			return false;
		}
		const std::string key = encoder_profile(doc).video_key();
		int same = 0;
		obs_data_t *prof = store_.get("profile", active_profile_id());
		std::map<std::string, bool> en;
		for (const auto &oid : output_ids(prof, &en)) {
			if (oid == pid || !en[oid])
				continue;
			obs_data_t *o = store_.get("streamPreset", oid);
			if (o && encoder_profile(o).video_key() == key)
				++same;
		}
		OBSDataAutoRelease pv = obs_data_get_obj(prof, "video");
		OBSDataArrayAutoRelease f = platform_adapters::check(doc, has_secret_.count(pid) > 0, same,
								     rounded_fps(pv));
		result = obs_data_create();
		obs_data_set_array(result, "findings", f);
		return true;
	}
	if (c == "video.check") { // Phase 13: read-only resolution / fps findings for a draft
		int64_t bw = 0, bh = 0;
		if (!protocol::get_int(p, "baseWidth", bw, err) || !protocol::get_int(p, "baseHeight", bh, err))
			return false;
		const long long ow = has(p, "outputWidth") ? num(p, "outputWidth", 0) : 0;
		const long long oh = has(p, "outputHeight") ? num(p, "outputHeight", 0) : 0;
		const long long fps = has(p, "fps") ? num(p, "fps", 60) : 60;
		OBSDataArrayAutoRelease f = video_rules::check(bw, bh, ow, oh, fps, str(p, "encoder"));
		result = obs_data_create();
		obs_data_set_array(result, "findings", f);
		obs_data_set_string(result, "orientation", video_rules::orientation(bw, bh));
		obs_data_set_string(result, "ratio", video_rules::ratio_text(bw, bh).c_str());
		return true;
	}
	if (c == "preflight.run") // Phase 13: read-only; settings-based estimates, no network access
		return preflight(result, err);
	if (c == "settings.get") {
		result = obs_data_create();
		obs_data_set_string(result, "language", str(store_.app(), "language").c_str());
		obs_data_set_string(result, "theme", str(store_.app(), "theme").c_str());
		obs_data_set_string(result, "recordingFolder", str(store_.app(), "recordingFolder").c_str());
		// Phase 14: "" = existing user (nothing to show), pending | later | done = first-run welcome state.
		obs_data_set_string(result, "onboarding", str(store_.app(), "onboarding").c_str());
		obs_data_set_bool(result, "guideSeen", obs_data_get_bool(store_.app(), "guideSeen"));
		for (const char *key : {"autoRecord", "autoReplay", "confirmStreamStart", "confirmStreamStop", "trayEnabled", "trayMinimize", "trayStart", "safeModeNext"})
			obs_data_set_bool(result, key, obs_data_get_bool(store_.app(), key));
		for (const char *key : {"streamTimerMinutes", "recordTimerMinutes"})
			obs_data_set_int(result, key, obs_data_get_int(store_.app(), key));
		// Audio engine (applied at the next start), meters and mixer layout.
		const long long rate = obs_data_get_int(store_.app(), "audioSampleRate");
		obs_data_set_int(result, "audioSampleRate", rate ? rate : 48000);
		const std::string speakers = str(store_.app(), "audioSpeakers");
		obs_data_set_string(result, "audioSpeakers", speakers.empty() ? "stereo" : speakers.c_str());
		for (const char *key : {"audioLowLatency", "audioNoDucking", "meterTruePeak", "mixerVertical"})
			obs_data_set_bool(result, key, obs_data_get_bool(store_.app(), key));
		const std::string decay = str(store_.app(), "meterDecay");
		obs_data_set_string(result, "meterDecay", decay.empty() ? "fast" : decay.c_str());
		// Window, appearance and safety options (WP2 bundle 4); absent = the default.
		const auto text = [&](const char *key, const char *fallback) {
			const std::string v = str(store_.app(), key);
			obs_data_set_string(result, key, v.empty() ? fallback : v.c_str());
		};
		text("processPriority", "Normal");
		text("hotkeyFocus", "always");
		text("textScale", "100");
		text("density", "normal");
		for (const char *key : {"hideFromCapture", "alwaysOnTop", "highContrast", "colorAssist", "hotkeyStopSingle"})
			obs_data_set_bool(result, key, obs_data_get_bool(store_.app(), key));
		OBSDataArrayAutoRelease channels = obs_data_get_array(store_.app(), "mixerChannels");
		OBSDataArrayAutoRelease none = obs_data_array_create();
		obs_data_set_array(result, "mixerChannels", channels ? channels.Get() : none.Get());
		return true;
	}
	if (c == "settings.set") {
		OBSDataAutoRelease app = deep_copy(store_.app());
		if (!str_one_of(p, app, "language", {"ko", "en", "ja", "zh-CN", "zh-TW"}, err) || !str_one_of(p, app, "theme", {"dark", "light"}, err) ||
		    !str_one_of(p, app, "onboarding", {"pending", "later", "done"}, err))
			return false;
		bool_field(p, app, "guideSeen");
		for (const char *key : {"audioLowLatency", "audioNoDucking", "meterTruePeak", "mixerVertical"})
			bool_field(p, app, key);
		if (!one_of(p, app, "audioSampleRate", {44100, 48000}, err) ||
		    !str_one_of(p, app, "audioSpeakers", {"mono", "stereo", "2.1", "4.0", "4.1", "5.1", "7.1"}, err) ||
		    !str_one_of(p, app, "meterDecay", {"fast", "medium", "slow"}, err))
			return false;
		if (!str_one_of(p, app, "processPriority", {"High", "AboveNormal", "Normal", "BelowNormal", "Idle"}, err) ||
		    !str_one_of(p, app, "textScale", {"90", "100", "115", "130"}, err) ||
		    !str_one_of(p, app, "density", {"compact", "normal", "comfortable"}, err) ||
		    !str_one_of(p, app, "hotkeyFocus", {"always", "offInFocus", "offOutOfFocus"}, err))
			return false;
		for (const char *key : {"hideFromCapture", "alwaysOnTop", "highContrast", "colorAssist", "hotkeyStopSingle"})
			bool_field(p, app, key);
		if (has(p, "mixerChannels")) { // [{id, name?, hidden}] — how the mixer shows a channel
			OBSDataArrayAutoRelease in = obs_data_get_array(p, "mixerChannels");
			OBSDataArrayAutoRelease clean = obs_data_array_create();
			const size_t count = in ? obs_data_array_count(in) : 0;
			bool ok = in && count <= 256;
			for (size_t i = 0; ok && i < count; ++i) {
				OBSDataAutoRelease row = obs_data_array_item(in, i);
				const std::string id = str(row, "id"), name = trim(str(row, "name"));
				ok = !id.empty() && id.size() <= 128 && name.size() <= 128;
				OBSDataAutoRelease copy = obs_data_create();
				obs_data_set_string(copy, "id", id.c_str());
				obs_data_set_string(copy, "name", name.c_str());
				obs_data_set_bool(copy, "hidden", obs_data_get_bool(row, "hidden"));
				obs_data_array_push_back(clean, copy);
			}
			if (!ok) {
				fail(err, "invalid_params", "invalid", "mixerChannels");
				return false;
			}
			obs_data_set_array(app, "mixerChannels", clean);
		}
		for (const char *key : {"autoRecord", "autoReplay", "confirmStreamStart", "confirmStreamStop", "trayEnabled", "trayMinimize", "trayStart", "safeModeNext"})
			bool_field(p, app, key);
		for (const char *key : {"streamTimerMinutes", "recordTimerMinutes"}) {
			if (!has(p, key))
				continue;
			const long long minutes = obs_data_get_int(p, key);
			if (minutes < 0 || minutes > 24 * 60) {
				fail(err, "invalid_params", "invalid", key);
				return false;
			}
			obs_data_set_int(app, key, minutes);
		}
		// Recording folder (Phase 5.4): "" = the default folder, else an absolute
		// path. A missing folder is created when a recording starts.
		if (has(p, "recordingFolder")) {
			std::string folder = trim(str(p, "recordingFolder"));
			std::replace(folder.begin(), folder.end(), '\\', '/');
			while (folder.size() > 3 && folder.back() == '/')
				folder.pop_back();
			const fs::path fp(std::u8string(folder.begin(), folder.end()));
			bool ok = folder.empty() || (folder.size() <= 1024 && fp.is_absolute());
			for (unsigned char ch : folder)
				if (ch < 0x20 || ch == 0x7F || std::strchr("*?\"<>|", ch))
					ok = false;
			if (!ok) {
				fail(err, "invalid_params", "invalid", "recordingFolder");
				return false;
			}
			if (engine_ && engine_->recording_active() && folder != str(store_.app(), "recordingFolder")) {
				fail(err, "rejected", "recording_on");
				return false;
			}
			obs_data_set_string(app, "recordingFolder", folder.c_str());
		}
		std::string e;
		if (!store_.save_app(app, e)) {
			fail(err, "internal", "save_failed", e);
			return false;
		}
		if (engine_) {
			engine_->set_recording_folder(str(store_.app(), "recordingFolder"));
			engine_->set_automation(automation_of(store_.app()));
			engine_->set_true_peak(obs_data_get_bool(store_.app(), "meterTruePeak"));
		}
		result = obs_data_create();
		return true;
	}
	if (c == "workspace.get") {
		obs_data_t *ws = store_.get("workspace", str(store_.app(), "lastWorkspaceId"));
		result = ws ? deep_copy(ws) : obs_data_create();
		obs_data_set_bool(result, "fresh", !has(ws, "layout") && !has(ws, "dockLayout")); // never saved by the UI yet
		return true;
	}
	if (c == "workspace.switch") {
		// Phase 5.5: another workspace becomes the active one (layout, docks).
		std::string id;
		if (!protocol::get_string(p, "id", id, err))
			return false;
		if (!store_.get("workspace", id)) {
			fail(err, "not_found", "not_found", "workspace");
			return false;
		}
		OBSDataAutoRelease app = deep_copy(store_.app());
		obs_data_set_string(app, "lastWorkspaceId", id.c_str());
		std::string e;
		if (!store_.save_app(app, e)) {
			fail(err, "internal", "save_failed", e);
			return false;
		}
		result = deep_copy(store_.get("workspace", id));
		obs_data_set_bool(result, "fresh", !has(result, "layout") && !has(result, "dockLayout"));
		changed();
		return true;
	}
	if (c == "workspace.save") {
		std::string id = str(store_.app(), "lastWorkspaceId");
		obs_data_t *base = store_.get("workspace", id);
		OBSDataAutoRelease fresh = base ? nullptr : new_document("workspace");
		if (!base) {
			id = SettingsStore::new_id();
			obs_data_set_string(fresh, "name", host_text::get(str(store_.app(), "language"), "seed.default").c_str());
		}
		OBSDataAutoRelease out = obs_data_create();
		if (!sanitize("workspace", p, base ? base : fresh.Get(), out, err) || !save("workspace", id, out, err))
			return false;
		if (str(store_.app(), "lastWorkspaceId") != id) {
			OBSDataAutoRelease app = deep_copy(store_.app());
			obs_data_set_string(app, "lastWorkspaceId", id.c_str());
			std::string e;
			store_.save_app(app, e);
		}
		result = obs_data_create();
		return true; // no config.changed: layout changes often and only the UI uses it
	}

	std::string kind, id;
	if (c != "profile.apply" && c.rfind("secret.", 0) != 0) {
		if (!protocol::get_string(p, "kind", kind, err))
			return false;
		if (!SettingsStore::is_kind(kind)) {
			fail(err, "invalid_params", "invalid", "kind");
			return false;
		}
	}
	if (c != "config.create" && !protocol::get_string(p, c.rfind("secret.", 0) == 0 ? "presetId" : "id", id, err))
		return false;
	if (c.rfind("secret.", 0) == 0)
		kind = "streamPreset";
	if (c == "profile.apply")
		kind = "profile";
	obs_data_t *doc = c == "config.create" ? nullptr : store_.get(kind, id);
	if (c != "config.create" && !doc) {
		fail(err, "not_found", "not_found", kind);
		return false;
	}

	if (c == "profile.apply") {
		if (live) {
			fail(err, "rejected", "on_air");
			return false;
		}
		flush();
		ContentSpec spec;
		std::string e;
		if (!build_spec(doc, spec, e)) {
			fail(err, "rejected", e.substr(0, e.find('|')), e.substr(e.find('|') + 1));
			return false;
		}
		const std::string previous = active_profile_id();
		if (engine_ && !engine_->apply(spec, e)) {
			ContentSpec back; // restore the previous profile's content
			std::string e2;
			if (build_spec(store_.get("profile", previous), back, e2))
				engine_->apply(back, e2);
			fail(err, "rejected", "engine", e);
			return false;
		}
		OBSDataAutoRelease app = deep_copy(store_.app());
		obs_data_set_string(app, "lastProfileId", id.c_str());
		std::string se;
		if (!store_.save_app(app, se))
			host_log::error("settings: the selected profile could not be remembered (%s)", se.c_str());
		host_log::info("settings: profile applied");
		result = obs_data_create();
		changed();
		return true;
	}

	if (c == "secret.set" || c == "secret.clear") {
		if (in_active_profile(id) && engine_ && !engine_->output_settled(id)) {
			fail(err, "rejected", "output_on_air", str(doc, "name"));
			return false;
		}
		// The stream key, or the account password / SRT passphrase of the channel.
		std::string what = "key";
		if (obs_data_has_user_value(p, "kind") && (!protocol::get_string(p, "kind", what, err, 16) || (what != "key" && what != "password"))) {
			fail(err, "invalid_params", "invalid", "kind");
			return false;
		}
		const std::string target = what == "password" ? id + kPasswordSuffix : id;
		auto &present = what == "password" ? has_password_ : has_secret_;
		if (c == "secret.set") {
			std::string value, e;
			// get_string limits length to 64 by default; keys may be longer.
			if (!protocol::get_string(p, "value", value, err, credential_store::kMaxSecretBytes))
				return false;
			const bool ok = credential_store::set(target, value, e);
			SecureZeroMemory(value.data(), value.size());
			if (!ok) {
				fail(err, "rejected", "secret_failed", e);
				return false;
			}
			present.insert(id);
		} else {
			credential_store::remove(target);
			present.erase(id);
		}
		if (in_active_profile(id))
			apply_active_change(kind, id, doc, err);
		result = obs_data_create();
		changed();
		return true;
	}

	if (c == "config.create" || c == "config.duplicate") {
		OBSDataAutoRelease base = c == "config.create" ? new_document(kind) : deep_copy(doc);
		if (c == "config.duplicate") {
			obs_data_set_string(base, "name", (str(doc, "name") + host_text::get(str(store_.app(), "language"), "seed.copySuffix")).c_str());
			obs_data_erase(base, "template");
			obs_data_set_string(base, "createdAt", SettingsStore::now_iso().c_str());
		}
		OBSDataAutoRelease data = obs_data_get_obj(p, "data");
		OBSDataAutoRelease empty = obs_data_create();
		OBSDataAutoRelease out = obs_data_create();
		if (!sanitize(kind, data ? data.Get() : empty.Get(), base, out, err))
			return false;
		const std::string new_id = SettingsStore::new_id();
		obs_data_set_string(out, "name", unique_name(kind, str(out, "name")).c_str());
		if (kind == "profile" && (str(out, "sceneCollectionId").empty() || str(out, "recordingPresetId").empty() ||
					  str(out, "audioPresetId").empty())) {
			fail(err, "rejected", "missing_ref", "preset");
			return false;
		}
		if (!save(kind, new_id, out, err))
			return false;
		// Duplicated stream presets start without a key (keys are never copied).
		std::string add_to;
		bool added = false; // Phase 13: the profile holds at most 8 outputs; a ninth is created but not listed
		if (kind == "streamPreset" && obs_data_has_user_value(p, "addToProfileId") &&
		    protocol::get_string(p, "addToProfileId", add_to, err)) {
			obs_data_t *prof = store_.get("profile", add_to);
			if (prof) {
				OBSDataAutoRelease before = deep_copy(prof);
				OBSDataAutoRelease np = deep_copy(prof);
				OBSDataArrayAutoRelease outs = obs_data_get_array(np, "outputs");
				if (!outs) {
					outs = obs_data_array_create();
					obs_data_set_array(np, "outputs", outs);
				}
				OBSDataAutoRelease o = obs_data_create();
				obs_data_set_string(o, "streamPresetId", new_id.c_str());
				obs_data_set_bool(o, "enabled", true);
				obs_data_array_push_back(outs, o);
				if (obs_data_array_count(outs) <= 8 && save("profile", add_to, np, err)) {
					added = true;
					if (add_to == active_profile_id())
						apply_active_change("profile", add_to, before, err);
				}
			}
		}
		result = obs_data_create();
		obs_data_set_string(result, "id", new_id.c_str());
		if (!add_to.empty())
			obs_data_set_bool(result, "addedToProfile", added);
		changed();
		return true;
	}

	if (c == "config.update" || c == "config.rename") {
		OBSDataAutoRelease data = c == "config.rename" ? obs_data_create() : obs_data_get_obj(p, "data");
		if (c == "config.rename") {
			std::string name;
			if (!protocol::get_string(p, "name", name, err, 96))
				return false;
			obs_data_set_string(data, "name", name.c_str());
		}
		if (!data) {
			fail(err, "invalid_params", "invalid", "data");
			return false;
		}
		OBSDataAutoRelease out = obs_data_create();
		if (!sanitize(kind, data, doc, out, err))
			return false;
		if (str(out, "name") != str(doc, "name") && unique_name(kind, str(out, "name"), id) != str(out, "name")) {
			fail(err, "invalid_params", "name_taken", str(out, "name"));
			return false;
		}
		// Live-broadcast rules (docs/26 §5), checked before anything is saved.
		const bool active_profile = kind == "profile" && id == active_profile_id();
		const bool rename_only = c == "config.rename";
		if (engine_ && engine_->ready() && !rename_only) {
			if (kind == "streamPreset" && in_active_profile(id) && !engine_->output_settled(id)) {
				fail(err, "rejected", "output_on_air", str(doc, "name"));
				return false;
			}
			if (kind == "recordingPreset" && str(store_.get("profile", active_profile_id()), "recordingPresetId") == id &&
			    engine_->recording_active()) {
				fail(err, "rejected", "recording_on");
				return false;
			}
			if (active_profile) {
				OBSDataAutoRelease vb = obs_data_get_obj(doc, "video"), va = obs_data_get_obj(out, "video");
				const bool full = std::string(obs_data_get_json(vb)) != obs_data_get_json(va) ||
						  str(doc, "sceneCollectionId") != str(out, "sceneCollectionId");
				if (full && live) {
					fail(err, "rejected", "on_air");
					return false;
				}
				std::map<std::string, bool> en_b, en_a;
				const auto ib = output_ids(doc, &en_b);
				output_ids(out, &en_a);
				for (const auto &o : ib)
					if ((!en_a.count(o) || en_a[o] != en_b[o]) && !engine_->output_settled(o)) {
						fail(err, "rejected", "output_on_air", str(store_.get("streamPreset", o), "name"));
						return false;
					}
				if (str(doc, "recordingPresetId") != str(out, "recordingPresetId") && engine_->recording_active()) {
					fail(err, "rejected", "recording_on");
					return false;
				}
			}
		}
		OBSDataAutoRelease before = deep_copy(doc);
		if (!save(kind, id, out, err))
			return false;
		const bool affects_active =
			(kind == "streamPreset" && in_active_profile(id)) || active_profile ||
			(kind == "recordingPreset" && str(store_.get("profile", active_profile_id()), "recordingPresetId") == id) ||
			(kind == "audioPreset" && str(store_.get("profile", active_profile_id()), "audioPresetId") == id);
		if (affects_active && (!rename_only || (kind == "streamPreset" && engine_ && engine_->output_settled(id))))
			if (!apply_active_change(kind, id, before, err))
				host_log::error("settings: saved, but the engine could not apply it now (%s)", err.message.c_str());
		result = obs_data_create();
		changed();
		return true;
	}

	if (c == "config.delete") {
		if (kind == "profile" && id == active_profile_id()) {
			fail(err, "rejected", "active_profile");
			return false;
		}
		if (store_.all(kind).size() <= 1 && kind != "streamPreset") {
			fail(err, "rejected", "last_item");
			return false;
		}
		auto users = profiles_using(kind, id);
		if (kind == "streamPreset") // Phase 5.4: recording presets that share its encoder
			for (const auto &[rid, rec] : store_.all("recordingPreset"))
				if (str(rec, "streamPresetId") == id)
					users.push_back(str(rec, "name"));
		if (!users.empty()) {
			std::string names;
			for (const auto &n : users)
				names += (names.empty() ? "" : ", ") + n;
			fail(err, "rejected", "referenced", names);
			return false;
		}
		if (kind == "workspace" && str(store_.app(), "lastWorkspaceId") == id) {
			fail(err, "rejected", "active_profile");
			return false;
		}
		std::string e;
		if (!store_.remove(kind, id, e)) {
			fail(err, "internal", "save_failed", e);
			return false;
		}
		if (kind == "streamPreset") {
			credential_store::remove(id);
			credential_store::remove(id + kPasswordSuffix);
			has_secret_.erase(id);
			has_password_.erase(id);
		}
		result = obs_data_create();
		changed();
		return true;
	}
	err = {"unknown_command", "not handled: " + c};
	return false;
}

// ---------------------------------------------------------------- export / import

bool ConfigService::export_profile(const std::string &profile_id, const fs::path &file, std::string &error)
{
	obs_data_t *profile = store_.get("profile", profile_id);
	if (!profile) {
		error = "not_found|profile";
		return false;
	}
	flush();
	// The profile and everything it references. Stream keys are not part of any
	// document (they live in the Credential Manager), so none can be exported.
	OBSDataAutoRelease bundle = obs_data_create();
	obs_data_set_string(bundle, "format", "bs.config-export");
	obs_data_set_int(bundle, "version", 1);
	obs_data_set_string(bundle, "exportedAt", SettingsStore::now_iso().c_str());
	obs_data_set_bool(bundle, "includesCredentials", false);
	OBSDataAutoRelease items = obs_data_create();
	const auto put = [&](const char *kind, const std::vector<std::string> &ids) {
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		for (const auto &i : ids)
			if (obs_data_t *d = store_.get(kind, i))
				obs_data_array_push_back(arr, d);
		obs_data_set_array(items, kind, arr);
	};
	put("profile", {profile_id});
	// Phase 8 (O-16): a Browser Source URL can carry an access token. The exported copy is masked
	// (only the secret-looking parts, on a private copy); the local collection file is not changed.
	int masked_urls = 0;
	{
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		if (obs_data_t *d = store_.get("sceneCollection", str(profile, "sceneCollectionId"))) {
			OBSDataAutoRelease copy = deep_copy(d);
			masked_urls = url_redact::redact_collection(copy);
			obs_data_array_push_back(arr, copy);
		}
		obs_data_set_array(items, "sceneCollection", arr);
	}
	obs_data_set_int(bundle, "maskedUrls", masked_urls);
	auto streams = output_ids(profile);
	const std::string linked = str(store_.get("recordingPreset", str(profile, "recordingPresetId")), "streamPresetId");
	if (!linked.empty() && std::find(streams.begin(), streams.end(), linked) == streams.end())
		streams.push_back(linked); // the recording shares its encoder (Phase 5.4)
	put("streamPreset", streams);
	put("recordingPreset", {str(profile, "recordingPresetId")});
	put("audioPreset", {str(profile, "audioPresetId")});
	obs_data_set_obj(bundle, "items", items);
	std::ofstream out(file, std::ios::binary | std::ios::trunc);
	out << obs_data_get_json_pretty(bundle);
	if (!out) {
		error = "save_failed|export file";
		return false;
	}
	host_log::info("settings: profile exported (no credentials, %d widget URL(s) masked)", masked_urls);
	return true;
}

namespace {

// Lowers every "webpage_control_level" above read access, at any depth.
void limit_page_control(obs_data_t *data, int depth = 0)
{
	if (!data || depth > 64)
		return;
	if (obs_data_has_user_value(data, "webpage_control_level") && obs_data_get_double(data, "webpage_control_level") > 1.0)
		obs_data_set_int(data, "webpage_control_level", 1);
	for (obs_data_item_t *item = obs_data_first(data); item; obs_data_item_next(&item)) {
		const obs_data_type type = obs_data_item_gettype(item);
		if (type == OBS_DATA_OBJECT) {
			OBSDataAutoRelease child = obs_data_item_get_obj(item);
			limit_page_control(child, depth + 1);
		} else if (type == OBS_DATA_ARRAY) {
			OBSDataArrayAutoRelease array = obs_data_item_get_array(item);
			for (size_t n = 0; n < obs_data_array_count(array); ++n) {
				OBSDataAutoRelease entry = obs_data_array_item(array, n);
				limit_page_control(entry, depth + 1);
			}
		}
	}
}

// What a path or address of an imported document may look like. A list of what is allowed, not of what is
// refused: the browser component and FFmpeg read too many spellings of "another computer" (http:/absolute,
// %61bsolute, "..///host", concat:\\host, \??\UNC\host) to name them all.
std::string lowered(std::string s)
{
	for (char &c : s)
		c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
	return s;
}

bool has_control(const std::string &v)
{
	return std::any_of(v.begin(), v.end(), [](unsigned char c) { return c < 0x20 || c == 0x7F; });
}

// "a/b" with no ".." step and no doubled separator, so that joining it to anything cannot start a host name.
bool plain_tail(const std::string &v)
{
	std::string step;
	for (size_t i = 0; i <= v.size(); ++i) {
		if (i < v.size() && v[i] != '/' && v[i] != '\\') {
			step += v[i];
			continue;
		}
		if (step == ".." || (step.empty() && i < v.size()))
			return false;
		step.clear();
	}
	return true;
}

// Empty, a file on a drive of this PC, or a file shipped with the program ("asset:name").
bool local_path(const std::string &v)
{
	if (v.empty())
		return true;
	if (has_control(v))
		return false;
	if (v.rfind("asset:", 0) == 0)
		return v.find(':', 6) == std::string::npos && plain_tail(v.substr(6));
	return v.size() >= 3 && std::isalpha(static_cast<unsigned char>(v[0])) && v[1] == ':' && (v[2] == '/' || v[2] == '\\') &&
	       v.find(':', 2) == std::string::npos && plain_tail(v.substr(3));
}

// scheme://host/... written in the one plain way, to a host that is named openly.
bool network_address(const std::string &v)
{
	const size_t mark = v.find("://");
	if (mark == std::string::npos || has_control(v) || v.find('\\') != std::string::npos)
		return false;
	const std::string scheme = lowered(v.substr(0, mark));
	static const char *const schemes[] = {"http", "https", "rtmp", "rtmps", "rtsp", "rtsps", "srt", "rist", "udp", "rtp", "tcp"};
	if (std::none_of(std::begin(schemes), std::end(schemes), [&](const char *s) { return scheme == s; }))
		return false;
	const std::string rest = v.substr(mark + 3);
	std::string host = lowered(rest.substr(0, rest.find_first_of("/?#")));
	if (host.find('%') != std::string::npos)
		return false;
	if (const size_t at = host.rfind('@'); at != std::string::npos) {
		if (scheme == "http" || scheme == "https")
			return false;
		host.erase(0, at + 1);
	}
	// Only plain ASCII names: the browser turns full-width and invisible characters into ordinary ones.
	if (std::any_of(host.begin(), host.end(), [](unsigned char c) { return !std::isalnum(c) && !std::strchr(".-_:[]", c); }))
		return false;
	host = host.substr(0, host.find(':'));
	while (!host.empty() && host.back() == '.')
		host.pop_back();
	// "http:///name/..." is read by the browser as "http://name/...".
	if (host.empty() && (scheme == "http" || scheme == "https") && (rest.empty() || rest[0] != '['))
		return false;
	return host != "absolute";
}

// The address of a page: a blank page, an http(s) address, or a file of this PC.
bool page_address(const std::string &v)
{
	if (v.empty() || v == "about:blank")
		return true;
	if (v.rfind("file:///", 0) == 0)
		return local_path(v.substr(8));
	const std::string l = lowered(v);
	if (l.rfind("http://", 0) == 0 || l.rfind("https://", 0) == 0)
		return network_address(v);
	// "example.com/widget", typed without a scheme: a dotted name, which the program's own host is not.
	std::string host = l.substr(0, l.find_first_of("/?#"));
	if (const size_t port = host.find(':'); port != std::string::npos) {
		if (port + 1 == host.size() || host.find_first_not_of("0123456789", port + 1) != std::string::npos)
			return false;
		host.erase(port);
	}
	while (!host.empty() && host.back() == '.')
		host.pop_back();
	return !has_control(v) && v.find('\\') == std::string::npos && host.find('.') != std::string::npos &&
	       std::all_of(host.begin(), host.end(), [](unsigned char c) { return std::isalnum(c) || c == '.' || c == '-'; });
}

// Empties every value of an imported document that the rules above do not allow, at any depth.
int strip_remote_paths(obs_data_t *data, int depth = 0)
{
	if (!data || depth > 64)
		return 0;
	int count = 0;
	std::vector<std::string> empty;
	for (obs_data_item_t *item = obs_data_first(data); item; obs_data_item_next(&item)) {
		const obs_data_type type = obs_data_item_gettype(item);
		const std::string name = obs_data_item_get_name(item);
		if (type == OBS_DATA_STRING) {
			const std::string v = obs_data_item_get_string(item);
			bool ok = true;
			// Options for FFmpeg can lift its own limits on what a playlist may open.
			if (name == "ffmpeg_options")
				ok = v.empty();
			else if (name == "file" || name == "local_file" || name == "path" || name == "image_path" ||
			    name == "track_matte_path" || name == "text_file")
				ok = local_path(v);
			else if (name == "input" || name == "value")
				ok = local_path(v) || network_address(v) ||
				     (name == "value" && v.find_first_of("/\\:") == std::string::npos);
			else if (name == "url")
				ok = page_address(v);
			else if (name != "text" && name != "css" && name != "name" && name != "monitor_id" &&
				 name != "video_device_id" && name != "audio_device_id" && name != "device_id") {
				// Any other setting: only what plainly names another computer.
				std::string l = lowered(v);
				std::replace(l.begin(), l.end(), '\\', '/');
				l.erase(0, l.find_first_not_of(" \t\r\n"));
				ok = l.rfind("//", 0) != 0 && l.rfind("/??/", 0) != 0 && l.find("://absolute") == std::string::npos;
			}
			if (!ok)
				empty.push_back(name);
		} else if (type == OBS_DATA_OBJECT) {
			OBSDataAutoRelease child = obs_data_item_get_obj(item);
			count += strip_remote_paths(child, depth + 1);
		} else if (type == OBS_DATA_ARRAY) {
			OBSDataArrayAutoRelease array = obs_data_item_get_array(item);
			for (size_t n = 0; n < obs_data_array_count(array); ++n) {
				OBSDataAutoRelease entry = obs_data_array_item(array, n);
				count += strip_remote_paths(entry, depth + 1);
			}
		}
	}
	for (const auto &name : empty)
		obs_data_set_string(data, name.c_str(), "");
	return count + static_cast<int>(empty.size());
}

} // namespace

namespace {

// A scene collection taken from a file: a browser source gets no control of the program (streaming, scenes)
// and no address of another computer stays. Done on the parsed document, however it was written.
OBSData imported_collection(obs_data_t *from, const std::string &lang)
{
	OBSDataAutoRelease copy = deep_copy(from);
	limit_page_control(copy);
	if (const int removed = strip_remote_paths(copy))
		host_log::info("config: import removed %d address(es) of other computers", removed);
	if (!valid_name(str(copy, "name")))
		obs_data_set_string(copy, "name", host_text::get(lang, "seed.importedCollection").c_str());
	obs_data_erase(copy, "id");
	obs_data_erase(copy, "template");
	return OBSData(copy.Get());
}

} // namespace

bool ConfigService::export_collection(const std::string &collection_id, const fs::path &file, std::string &error)
{
	flush();
	obs_data_t *d = store_.get("sceneCollection", collection_id);
	if (!d) {
		error = "not_found|sceneCollection";
		return false;
	}
	OBSDataAutoRelease bundle = obs_data_create();
	obs_data_set_string(bundle, "format", "bs.collection-export");
	obs_data_set_int(bundle, "version", 1);
	obs_data_set_string(bundle, "exportedAt", SettingsStore::now_iso().c_str());
	obs_data_set_bool(bundle, "includesCredentials", false);
	// As in a profile export: secret-looking parts of widget addresses are masked on a copy.
	OBSDataAutoRelease copy = deep_copy(d);
	const int masked = url_redact::redact_collection(copy);
	OBSDataAutoRelease items = obs_data_create();
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	obs_data_array_push_back(arr, copy);
	obs_data_set_array(items, "sceneCollection", arr);
	obs_data_set_int(bundle, "maskedUrls", masked);
	obs_data_set_obj(bundle, "items", items);
	std::ofstream out(file, std::ios::binary | std::ios::trunc);
	out << obs_data_get_json_pretty(bundle);
	if (!out) {
		error = "save_failed|export file";
		return false;
	}
	host_log::info("settings: scene collection exported (no credentials, %d widget URL(s) masked)", masked);
	return true;
}

bool ConfigService::import_file(const fs::path &file, std::string &new_id, bool &collection, std::string &error)
{
	std::ifstream in(file, std::ios::binary);
	std::ostringstream ss;
	ss << in.rdbuf();
	OBSDataAutoRelease bundle = in ? obs_data_create_from_json(ss.str().c_str()) : nullptr;
	collection = bundle && str(bundle, "format") == "bs.collection-export";
	if (!bundle || (str(bundle, "format") != "bs.config-export" && !collection) || obs_data_get_int(bundle, "version") != 1) {
		error = "import_invalid|format";
		return false;
	}
	OBSDataAutoRelease items = obs_data_get_obj(bundle, "items");
	OBSDataArrayAutoRelease profiles = obs_data_get_array(items, "profile");
	if (collection) {
		OBSDataArrayAutoRelease arr = obs_data_get_array(items, "sceneCollection");
		OBSDataAutoRelease one = obs_data_array_count(arr) == 1 ? obs_data_array_item(arr, 0) : nullptr;
		if (!one) {
			error = "import_invalid|sceneCollection";
			return false;
		}
		OBSDataAutoRelease out = imported_collection(one, str(store_.app(), "language"));
		obs_data_set_string(out, "name", unique_name("sceneCollection", str(out, "name")).c_str());
		new_id = SettingsStore::new_id();
		protocol::Error e;
		if (!save("sceneCollection", new_id, out, e)) {
			error = "save_failed|" + e.message;
			return false;
		}
		changed();
		return true;
	}
	if (obs_data_array_count(profiles) != 1) {
		error = "import_invalid|profile";
		return false;
	}
	// New ids for everything (no clash with existing items), then references rewired.
	std::map<std::string, std::string> remap;
	std::vector<std::tuple<std::string, std::string, OBSData>> pending; // kind, new id, doc
	for (const char *kind : {"sceneCollection", "streamPreset", "recordingPreset", "audioPreset"}) {
		OBSDataArrayAutoRelease arr = obs_data_get_array(items, kind);
		for (size_t i = 0; i < obs_data_array_count(arr); ++i) {
			OBSDataAutoRelease d = obs_data_array_item(arr, i);
			OBSDataAutoRelease base = new_document(kind);
			OBSDataAutoRelease out = obs_data_create();
			protocol::Error e;
			// Scene collections are copied as they are (sources/scenes are data the engine validates when loading).
			if (std::string(kind) == "sceneCollection") {
				OBSDataAutoRelease copy = imported_collection(d, str(store_.app(), "language"));
				obs_data_apply(out, copy);
			} else if (std::string(kind) == "recordingPreset") {
				// The shared stream preset is in this bundle (new id) or not at all
				// ("own" encoder then). It is not saved yet, so link it after the check.
				OBSDataAutoRelease copy = deep_copy(d);
				const std::string linked = str(d, "encoderMode") == "stream" ? str(d, "streamPresetId") : "";
				obs_data_set_string(copy, "encoderMode", "own");
				obs_data_set_string(copy, "streamPresetId", "");
				if (!sanitize(kind, copy, base, out, e)) {
					error = "import_invalid|" + std::string(kind);
					return false;
				}
				const auto it = remap.find(linked);
				if (!linked.empty() && it != remap.end()) {
					obs_data_set_string(out, "encoderMode", "stream");
					obs_data_set_string(out, "streamPresetId", it->second.c_str());
				}
			} else if (!sanitize(kind, d, base, out, e)) {
				error = "import_invalid|" + std::string(kind);
				return false;
			}
			const std::string nid = SettingsStore::new_id();
			remap[str(d, "id")] = nid;
			obs_data_set_string(out, "name", unique_name(kind, str(out, "name")).c_str());
			obs_data_erase(out, "template");
			pending.emplace_back(kind, nid, OBSData(out.Get()));
		}
	}
	OBSDataAutoRelease pin = obs_data_array_item(profiles, 0);
	OBSDataAutoRelease pdoc = obs_data_create();
	obs_data_set_string(pdoc, "name", unique_name("profile", valid_name(str(pin, "name")) ? str(pin, "name") : host_text::get(str(store_.app(), "language"), "seed.importedProfile")).c_str());
	OBSDataAutoRelease pv = obs_data_get_obj(pin, "video");
	if (pv)
		obs_data_set_obj(pdoc, "video", pv);
	for (const char *key : {"sceneCollectionId", "recordingPresetId", "audioPresetId"}) {
		auto it = remap.find(str(pin, key));
		if (it == remap.end()) {
			error = std::string("import_invalid|") + key;
			return false;
		}
		obs_data_set_string(pdoc, key, it->second.c_str());
	}
	OBSDataArrayAutoRelease outs = obs_data_array_create();
	std::map<std::string, bool> en;
	for (const auto &o : output_ids(pin, &en)) {
		auto it = remap.find(o);
		if (it == remap.end())
			continue;
		OBSDataAutoRelease x = obs_data_create();
		obs_data_set_string(x, "streamPresetId", it->second.c_str());
		obs_data_set_bool(x, "enabled", en[o]);
		obs_data_array_push_back(outs, x);
	}
	obs_data_set_array(pdoc, "outputs", outs);
	// Save the referenced items first; undo all of them if any save fails.
	std::vector<std::pair<std::string, std::string>> saved;
	std::string e;
	for (auto &[kind, nid, doc] : pending) {
		if (!store_.save(kind, nid, doc, e)) {
			for (auto &[k, i] : saved)
				store_.remove(k, i, e);
			error = "save_failed|" + e;
			return false;
		}
		saved.emplace_back(kind, nid);
	}
	new_id = SettingsStore::new_id();
	if (!store_.save("profile", new_id, pdoc, e)) {
		for (auto &[k, i] : saved)
			store_.remove(k, i, e);
		error = "save_failed|" + e;
		return false;
	}
	host_log::info("settings: profile imported (%zu item(s), keys not included)", saved.size() + 1);
	changed();
	return true;
}

// ---------------------------------------------------------------- OBS settings import (Phase 6.2, docs/34, D-74)

namespace {

std::string strip_ver(const std::string &id)
{
	const size_t v = id.rfind("_v");
	if (v != std::string::npos && v + 2 < id.size() && std::all_of(id.begin() + static_cast<long>(v) + 2, id.end(), ::isdigit))
		return id.substr(0, v);
	return id;
}

obs_import::Capabilities obs_capabilities()
{
	obs_import::Capabilities caps;
	// OBS id -> the versioned id this runtime registered, for the types the scene editor offers (allow-list).
	caps.source_type = [](const std::string &obs_id) -> std::string {
		const std::string base = strip_ver(obs_id);
		for (const auto &t : SceneCatalog::source_types())
			if (t.available && !t.id.empty() && t.id != "scene" && strip_ver(t.id) == base)
				return t.id;
		return "";
	};
	caps.filter_allowed = [](const std::string &id) { return source_filters::filter_type_allowed(id); };
	caps.encoder_available = [](const std::string &kind) {
		return !obs_initialized() || obs_get_encoder_codec(EncoderManager::video_encoder_id(kind)) != nullptr;
	};
	caps.device_exists = [](bool input, const std::string &id) {
		for (const auto &d : audio_source::list_devices(input))
			if (d.id == id)
				return true;
		return false;
	};
	caps.file_exists = [](const std::string &path) {
		if (!local_path(path))
			return false; // asking would already connect to that computer
		std::error_code ec;
		return fs::exists(fs::path(std::u8string(path.begin(), path.end())), ec);
	};
	return caps;
}

obs_data_t *obs_scan_json(const obs_import::Scan &s)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "error", s.error.c_str());
	const auto list = [&](const char *key, const std::vector<obs_import::Candidate> &v) {
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		for (const auto &c : v) {
			OBSDataAutoRelease o = obs_data_create();
			const std::u8string k = c.path.filename().u8string();
			obs_data_set_string(o, "key", std::string(k.begin(), k.end()).c_str());
			obs_data_set_string(o, "name", c.name.c_str());
			obs_data_array_push_back(arr, o);
		}
		obs_data_set_array(d, key, arr);
	};
	list("profiles", s.profiles);
	list("collections", s.collections);
	return d;
}

obs_data_t *obs_report_json(const obs_import::Result &r)
{
	obs_data_t *d = obs_data_create();
	OBSDataAutoRelease sum = obs_data_create();
	obs_data_set_bool(sum, "profile", r.has_profile);
	obs_data_set_bool(sum, "collection", static_cast<bool>(r.collection));
	obs_data_set_int(sum, "scenes", r.scenes);
	obs_data_set_int(sum, "sources", r.sources);
	obs_data_set_int(sum, "ok", r.report.ok);
	obs_data_set_int(sum, "partial", r.report.partial);
	obs_data_set_int(sum, "unsupported", r.report.unsupported);
	obs_data_set_int(sum, "manual", r.report.manual);
	obs_data_set_bool(sum, "truncated", r.report.truncated);
	obs_data_set_obj(d, "summary", sum);
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &e : r.report.entries) {
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "area", e.area.c_str());
		obs_data_set_string(o, "status", e.status.c_str());
		obs_data_set_string(o, "item", e.item.c_str());
		obs_data_set_string(o, "note", e.note.c_str());
		obs_data_array_push_back(arr, o);
	}
	obs_data_set_array(d, "entries", arr);
	obs_data_set_string(d, "profileError", r.profile_error.c_str());
	obs_data_set_string(d, "collectionError", r.collection_error.c_str());
	obs_data_set_string(d, "profileName", r.profile_name.c_str());
	obs_data_set_string(d, "collectionName", r.collection_name.c_str());
	return d;
}

} // namespace

bool ConfigService::handle_obs(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	std::string path_text;
	if (has(p, "path") && !protocol::get_string(p, "path", path_text, err, 2048))
		return false;
	// "" = the default place of an installed OBS (or the test override): read only, only names are listed.
	const fs::path where = path_text.empty() ? obs_import::default_root(env_.obs_dir) : fs::path(std::u8string(path_text.begin(), path_text.end()));
	const obs_import::Scan scan = obs_import::scan(where);
	if (c == "obs.scan") {
		result = obs_scan_json(scan);
		return true;
	}
	// The chosen entries are looked up by their file/folder name in the fresh scan: no path from the UI is ever opened.
	const auto pick = [&](const char *key, const std::vector<obs_import::Candidate> &list, const obs_import::Candidate *&out) {
		out = nullptr;
		if (!has(p, key))
			return true;
		std::string want;
		if (!protocol::get_string(p, key, want, err, 512))
			return false;
		if (want.empty())
			return true;
		for (const auto &cand : list) {
			const std::u8string k = cand.path.filename().u8string();
			if (std::string(k.begin(), k.end()) == want) {
				out = &cand;
				return true;
			}
		}
		fail(err, "not_found", "not_found", key);
		return false;
	};
	const obs_import::Candidate *profile = nullptr, *collection = nullptr;
	if (!pick("profile", scan.profiles, profile) || !pick("collection", scan.collections, collection))
		return false;
	if (!profile && !collection) {
		fail(err, "invalid_params", "obs_nothing_selected");
		return false;
	}
	// What the user ticked: shortcuts and browser docks are added only on request.
	const bool add_keys = has(p, "hotkeys") && obs_data_get_bool(p, "hotkeys");
	const bool add_docks = has(p, "docks") && obs_data_get_bool(p, "docks");
	obs_import::Capabilities caps = obs_capabilities();
	caps.id_tag = SettingsStore::new_id().substr(0, 6) + "-";
	obs_import::Result r = obs_import::load(profile, collection, caps);
	const bool can_profile = profile && r.has_profile;
	const bool can_collection = collection && r.collection;
	if (c == "obs.preview") {
		result = obs_report_json(r);
		return true;
	}
	// ---- obs.import: new items only; nothing is touched when anything fails.
	if (!can_profile && !can_collection) {
		fail(err, "rejected", "obs_import_failed", !r.collection_error.empty() ? r.collection_error : r.profile_error);
		return false;
	}
	flush();
	std::vector<std::tuple<std::string, std::string, OBSData>> pending;
	std::string collection_id, stream_id, profile_id;
	if (can_collection) {
		OBSDataAutoRelease base = new_document("sceneCollection");
		OBSDataAutoRelease out = obs_data_create();
		OBSDataAutoRelease copy = deep_copy(r.collection);
		if (const int removed = strip_remote_paths(copy))
			host_log::info("config: OBS import removed %d address(es) of other computers", removed);
		obs_data_apply(out, base); // createdAt
		obs_data_apply(out, copy);
		std::string name = trim(str(out, "name"));
		if (!valid_name(name))
			name = "OBS " + host_text::get(str(store_.app(), "language"), "seed.importedCollection");
		obs_data_set_string(out, "name", unique_name("sceneCollection", name).c_str());
		obs_data_erase(out, "template");
		collection_id = SettingsStore::new_id();
		pending.emplace_back("sceneCollection", collection_id, OBSData(out.Get()));
	}
	std::string recording_id, audio_id;
	if (can_profile) {
		const auto sanitized = [&](const char *kind, obs_data_t *doc, OBSData &out_doc) {
			OBSDataAutoRelease base = new_document(kind);
			OBSDataAutoRelease out = obs_data_create();
			protocol::Error e;
			OBSDataAutoRelease in = deep_copy(doc);
			if (std::string(kind) == "recordingPreset") {
				obs_data_set_string(in, "encoderMode", "own"); // linked after the stream preset has its id
				obs_data_set_string(in, "streamPresetId", "");
				if (std::string(str(doc, "encoderMode")) == "stream") {
					// A shared encoder needs the stream preset's codec for the container check: use its video.
					OBSDataAutoRelease sv = obs_data_get_obj(r.stream, "video");
					OBSDataAutoRelease v = deep_copy(sv);
					obs_data_set_string(v, "rateControl", "cbr");
					obs_data_set_int(v, "cqLevel", 23);
					obs_data_set_obj(in, "video", v);
				}
			}
			if (!sanitize(kind, in, base, out, e)) {
				host_log::error("obs import: %s did not pass validation (%s)", kind, e.message.c_str());
				return false;
			}
			out_doc = OBSData(out.Get());
			return true;
		};
		OBSData stream_doc, rec_doc, audio_doc;
		if (!sanitized("streamPreset", r.stream, stream_doc) || !sanitized("recordingPreset", r.recording, rec_doc) ||
		    !sanitized("audioPreset", r.audio, audio_doc)) {
			fail(err, "rejected", "obs_import_failed", "validation");
			return false;
		}
		stream_id = SettingsStore::new_id();
		recording_id = SettingsStore::new_id();
		audio_id = SettingsStore::new_id();
		if (str(r.recording, "encoderMode") == "stream") {
			obs_data_set_string(rec_doc, "encoderMode", "stream");
			obs_data_set_string(rec_doc, "streamPresetId", stream_id.c_str());
		}
		obs_data_set_string(stream_doc, "name", unique_name("streamPreset", str(stream_doc, "name")).c_str());
		obs_data_set_string(rec_doc, "name", unique_name("recordingPreset", str(rec_doc, "name")).c_str());
		obs_data_set_string(audio_doc, "name", unique_name("audioPreset", str(audio_doc, "name")).c_str());
		pending.emplace_back("streamPreset", stream_id, stream_doc);
		pending.emplace_back("recordingPreset", recording_id, rec_doc);
		pending.emplace_back("audioPreset", audio_id, audio_doc);
	}
	OBSDataAutoRelease pdoc;
	if (can_profile) {
		pdoc = new_document("profile");
		obs_data_set_string(pdoc, "name", unique_name("profile", valid_name(r.profile_name) ? "OBS: " + r.profile_name : "OBS " + host_text::get(str(store_.app(), "language"), "seed.importedProfile")).c_str());
		obs_data_set_obj(pdoc, "video", r.video);
		// Without an imported collection the profile keeps pointing at the current one (nothing is replaced).
		if (!collection_id.empty())
			obs_data_set_string(pdoc, "sceneCollectionId", collection_id.c_str());
		obs_data_set_string(pdoc, "recordingPresetId", recording_id.c_str());
		obs_data_set_string(pdoc, "audioPresetId", audio_id.c_str());
		OBSDataArrayAutoRelease outs = obs_data_array_create();
		OBSDataAutoRelease o = obs_data_create();
		obs_data_set_string(o, "streamPresetId", stream_id.c_str());
		obs_data_set_bool(o, "enabled", true);
		obs_data_array_push_back(outs, o);
		obs_data_set_array(pdoc, "outputs", outs);
	}
	std::vector<std::pair<std::string, std::string>> saved;
	std::string e;
	const auto rollback = [&]() {
		for (auto &[k, i] : saved)
			store_.remove(k, i, e);
	};
	for (auto &[kind, nid, doc] : pending) {
		if (!store_.save(kind, nid, doc, e)) {
			rollback();
			fail(err, "rejected", "save_failed", e);
			return false;
		}
		saved.emplace_back(kind, nid);
	}
	if (can_profile) {
		profile_id = SettingsStore::new_id();
		if (!store_.save("profile", profile_id, pdoc, e)) {
			rollback();
			fail(err, "rejected", "save_failed", e);
			return false;
		}
	}
	host_log::info("settings: OBS import saved %zu item(s) as new entries (keys not read, OBS files untouched)", saved.size() + (profile_id.empty() ? 0 : 1));
	const int keys_added = add_keys ? add_hotkeys(r) : 0;
	changed();
	result = obs_report_json(r);
	obs_data_set_int(result, "hotkeysAdded", keys_added);
	if (add_docks) {
		OBSDataArrayAutoRelease docks = obs_data_array_create();
		for (const auto &[title, url] : obs_import::browser_docks(scan.root)) {
			OBSDataAutoRelease d = obs_data_create();
			obs_data_set_string(d, "name", title.c_str());
			obs_data_set_string(d, "url", url.c_str());
			obs_data_array_push_back(docks, d);
		}
		obs_data_set_array(result, "docks", docks); // created by the program, which owns the docks
	}
	obs_data_set_string(result, "profileId", profile_id.c_str());
	obs_data_set_string(result, "collectionId", collection_id.c_str());
	return true;
}
