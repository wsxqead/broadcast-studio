#include "config_service.hpp"

#include "credential_store.hpp"
#include "host_log.hpp"

#include <algorithm>
#include <cmath>
#include <fstream>
#include <map>
#include <sstream>
#include <tuple>

#include <windows.h>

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

bool media_fields(obs_data_t *in, obs_data_t *out, protocol::Error &e)
{
	OBSDataAutoRelease vin = obs_data_get_obj(in, "video");
	if (vin) {
		OBSDataAutoRelease v = child(out, "video");
		if (!str_one_of(vin, v, "encoder", {"nvenc", "x264"}, e) || !int_field(vin, v, "width", 256, 3840, true, e) ||
		    !int_field(vin, v, "height", 144, 2160, true, e) || !int_field(vin, v, "fpsDivisor", 1, 4, false, e) ||
		    !int_field(vin, v, "bitrateKbps", 300, 50000, false, e) || !int_field(vin, v, "keyintSec", 1, 10, false, e))
			return false;
		obs_data_set_obj(out, "video", v);
	}
	OBSDataAutoRelease ain = obs_data_get_obj(in, "audio");
	if (ain) {
		OBSDataAutoRelease a = child(out, "audio");
		if (!one_of(ain, a, "bitrateKbps", {64, 96, 128, 160, 192, 256, 320}, e))
			return false;
		obs_data_set_obj(out, "audio", a);
	}
	return true;
}

EncoderProfile encoder_profile(obs_data_t *preset)
{
	OBSDataAutoRelease v = obs_data_get_obj(preset, "video");
	OBSDataAutoRelease a = obs_data_get_obj(preset, "audio");
	EncoderProfile p;
	p.video_kind = str(v, "encoder") == "x264" ? "x264" : "nvenc";
	p.width = static_cast<uint32_t>(num(v, "width", 1920));
	p.height = static_cast<uint32_t>(num(v, "height", 1080));
	p.fps_divisor = static_cast<uint32_t>(num(v, "fpsDivisor", 1));
	p.video_bitrate_kbps = static_cast<int>(num(v, "bitrateKbps", 6000));
	p.keyint_sec = static_cast<int>(num(v, "keyintSec", 2));
	p.audio_bitrate_kbps = static_cast<int>(num(a, "bitrateKbps", 160));
	return p;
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
	if (store_.all("profile").empty())
		create_dev_template();
	has_secret_.clear();
	for (const auto &[id, doc] : store_.all("streamPreset"))
		if (credential_store::exists(id))
			has_secret_.insert(id);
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
		// Fake key of the local test server, stored like a real key (Credential Manager).
		credential_store::set(id, l.key, err);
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
		obs_data_set_string(ws, "name", "기본");
		store_.save("workspace", ws_id, ws, err);
		obs_data_set_string(app, "lastWorkspaceId", ws_id.c_str());
	}
	store_.save_app(app, err);
	host_log::info("settings: created the development test template (profile, scenes, Local A/B/C)");
}

obs_data_t *ConfigService::new_document(const std::string &kind) const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "createdAt", SettingsStore::now_iso().c_str());
	if (kind == "profile") {
		obs_data_set_string(d, "name", "새 프로필");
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
		obs_data_set_string(d, "name", "새 송출 대상");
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
		obs_data_set_string(d, "name", "새 녹화 설정");
		obs_data_set_string(d, "container", "mp4");
		obs_data_set_string(d, "fileNamePattern", "rec-%Y%m%d-%H%M%S");
		encoder_defaults(d, 1920, 1080, 1, 6000);
	} else if (kind == "audioPreset") {
		obs_data_set_string(d, "name", "새 오디오 설정");
		obs_data_set_int(d, "sampleRate", 48000);
		obs_data_set_string(d, "desktopDevice", "disabled");
		obs_data_set_string(d, "micDevice", "disabled");
	} else if (kind == "sceneCollection") {
		obs_data_set_string(d, "name", "새 장면 컬렉션");
		OBSDataArrayAutoRelease src = obs_data_array_create();
		OBSDataAutoRelease bg = color_settings(0xFF202428);
		set_source(src, "bg", "배경", "color_source_v3", bg);
		obs_data_set_array(d, "sources", src);
		OBSDataArrayAutoRelease scenes = obs_data_array_create();
		OBSDataArrayAutoRelease items = obs_data_array_create();
		add_item(items, "bg");
		add_scene(scenes, "scene-1", "장면 1", items);
		obs_data_set_array(d, "scenes", scenes);
		obs_data_set_string(d, "currentSceneId", "scene-1");
	} else if (kind == "workspace") {
		obs_data_set_string(d, "name", "새 작업 공간");
		obs_data_set_bool(d, "previewEnabled", true);
	}
	return d;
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

Destination ConfigService::stream_destination(obs_data_t *preset, bool enabled, std::string &blocked) const
{
	Destination d;
	d.id = str(preset, "id");
	d.name = str(preset, "name");
	OBSDataAutoRelease svc = obs_data_get_obj(preset, "service");
	OBSDataAutoRelease ss = svc ? obs_data_get_obj(svc, "settings") : nullptr;
	d.server = str(ss, "server");
	d.profile = encoder_profile(preset);
	OBSDataAutoRelease rc = obs_data_get_obj(preset, "reconnect");
	const bool reconnect = !rc || !has(rc, "enabled") || obs_data_get_bool(rc, "enabled");
	d.retry_count = reconnect ? static_cast<int>(num(rc, "maxRetries", 25)) : 0;
	d.retry_delay_s = static_cast<int>(num(rc, "retryDelaySec", 2));
	d.enabled = enabled;
	blocked.clear();
	if (!credential_store::get(d.id, d.key)) // in memory only, for the output settings
		blocked = "no_key|" + d.name;
	return d;
}

Destination ConfigService::recording_destination(obs_data_t *preset) const
{
	Destination d;
	d.id = "REC";
	d.name = str(preset, "name");
	d.kind = "record";
	d.profile = encoder_profile(preset);
	return d;
}

bool ConfigService::build_spec(obs_data_t *profile, ContentSpec &out, std::string &error) const
{
	OBSDataAutoRelease v = obs_data_get_obj(profile, "video");
	out.video.base_width = out.video.output_width = static_cast<uint32_t>(num(v, "baseWidth", 1920));
	out.video.base_height = out.video.output_height = static_cast<uint32_t>(num(v, "baseHeight", 1080));
	out.video.fps = static_cast<uint32_t>(num(v, "fps", 60));
	obs_data_t *sc = store_.get("sceneCollection", str(profile, "sceneCollectionId"));
	obs_data_t *rec = store_.get("recordingPreset", str(profile, "recordingPresetId"));
	if (!sc || !rec) {
		error = std::string("missing_ref|") + (!sc ? "sceneCollection" : "recordingPreset");
		return false;
	}
	OBSDataAutoRelease scc = deep_copy(sc);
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
	return true;
}

bool ConfigService::active_spec(ContentSpec &out, std::string &error)
{
	const std::string id = active_profile_id();
	if (build_spec(store_.get("profile", id), out, error))
		return true;
	// The active profile lost a referenced file (e.g. quarantined): use a fresh template.
	host_log::error("settings: active profile cannot be used (%s): creating a new test template", error.c_str());
	create_dev_template();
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
}

void ConfigService::tick_1s()
{
	if (content_dirty_)
		save_content_state();
}

void ConfigService::flush()
{
	if (content_dirty_)
		save_content_state();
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
	obs_data_set_array(doc, "sources", sources);
	obs_data_set_array(doc, "scenes", scenes);
	obs_data_set_string(doc, "currentSceneId", str(state, "currentSceneId").c_str());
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
			if (!int_field(vin, v, "baseWidth", 320, 3840, true, e) || !int_field(vin, v, "baseHeight", 240, 2160, true, e) ||
			    !one_of(vin, v, "fps", {24, 25, 30, 50, 60}, e))
				return false;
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
		if (has(ss_in, "server")) {
			const std::string s = trim(str(ss_in, "server"));
			const bool scheme = s.rfind("rtmp://", 0) == 0 || s.rfind("rtmps://", 0) == 0;
			if (!scheme || s.size() < 10 || s.size() > 512 || s.find_first_of(" \t\r\n") != std::string::npos) {
				fail(e, "invalid_params", "invalid", "server");
				return false;
			}
			OBSDataAutoRelease svc = child(out, "service");
			obs_data_set_string(svc, "adapter", "custom-rtmp"); // Phase 6 adds platform adapters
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
		return true;
	}
	if (kind == "recordingPreset") {
		if (has(in, "fileNamePattern")) {
			const std::string p = trim(str(in, "fileNamePattern"));
			bool ok = !p.empty() && p.size() <= 64;
			for (size_t i = 0; ok && i < p.size(); ++i) {
				const char c = p[i];
				if (c == '%')
					ok = i + 1 < p.size() && std::string("YmdHMS").find(p[++i]) != std::string::npos;
				else
					ok = isalnum(static_cast<unsigned char>(c)) || c == '-' || c == '_' || c == ' ';
			}
			if (!ok) {
				fail(e, "invalid_params", "invalid", "fileNamePattern");
				return false;
			}
			obs_data_set_string(out, "fileNamePattern", p.c_str());
		}
		if (!str_one_of(in, out, "container", {"mp4"}, e))
			return false;
		return media_fields(in, out, e);
	}
	if (kind == "audioPreset") {
		// Devices and other sample rates come in a later phase (not opened now: privacy).
		return one_of(in, out, "sampleRate", {48000}, e) && str_one_of(in, out, "desktopDevice", {"disabled"}, e) &&
		       str_one_of(in, out, "micDevice", {"disabled"}, e);
	}
	if (kind == "workspace") {
		OBSDataAutoRelease lin = obs_data_get_obj(in, "layout");
		if (lin) {
			OBSDataAutoRelease l = obs_data_create(); // replaced as a whole (missing = token default)
			for (const auto &[k, lo, hi] : {std::tuple<const char *, double, double>{"left", 180, 480},
							{"right", 300, 560},
							{"bottom", 150, 420},
							{"split", 0.15, 0.85}})
				if (has(lin, k)) {
					const double v = obs_data_get_double(lin, k);
					if (std::isfinite(v))
						obs_data_set_double(l, k, std::clamp(v, lo, hi));
				}
			obs_data_set_obj(out, "layout", l);
		}
		bool_field(in, out, "previewEnabled");
		return true;
	}
	if (kind == "sceneCollection") {
		// Scenes and sources are edited by the scene editor (later phase); only the name here.
		for (const char *k : {"sources", "scenes"})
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

bool ConfigService::is_config_command(const std::string &c)
{
	return c.rfind("config.", 0) == 0 || c.rfind("settings.", 0) == 0 || c.rfind("workspace.", 0) == 0 ||
	       c.rfind("secret.", 0) == 0 || c == "profile.apply";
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
		}
	}
	if (!ok)
		fail(err, "rejected", "engine", e);
	return ok;
}

bool ConfigService::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	const bool live = engine_ && engine_->ready() && !engine_->everything_settled();
	// Pending scene edits go to the file first (a duplicate/export must not copy an older version).
	if (content_dirty_ && c != "config.list")
		save_content_state();

	if (c == "config.list") {
		result = snapshot();
		return true;
	}
	if (c == "settings.get") {
		result = obs_data_create();
		obs_data_set_string(result, "language", str(store_.app(), "language").c_str());
		obs_data_set_string(result, "theme", str(store_.app(), "theme").c_str());
		return true;
	}
	if (c == "settings.set") {
		OBSDataAutoRelease app = deep_copy(store_.app());
		if (!str_one_of(p, app, "language", {"ko", "en"}, err) || !str_one_of(p, app, "theme", {"dark", "light"}, err))
			return false;
		std::string e;
		if (!store_.save_app(app, e)) {
			fail(err, "internal", "save_failed", e);
			return false;
		}
		result = obs_data_create();
		return true;
	}
	if (c == "workspace.get") {
		obs_data_t *ws = store_.get("workspace", str(store_.app(), "lastWorkspaceId"));
		result = ws ? deep_copy(ws) : obs_data_create();
		obs_data_set_bool(result, "fresh", !has(ws, "layout")); // never saved by the UI yet
		return true;
	}
	if (c == "workspace.save") {
		std::string id = str(store_.app(), "lastWorkspaceId");
		obs_data_t *base = store_.get("workspace", id);
		OBSDataAutoRelease fresh = base ? nullptr : new_document("workspace");
		if (!base) {
			id = SettingsStore::new_id();
			obs_data_set_string(fresh, "name", "기본");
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
		if (c == "secret.set") {
			std::string value, e;
			// get_string limits length to 64 by default; keys may be longer.
			if (!protocol::get_string(p, "value", value, err, credential_store::kMaxSecretBytes))
				return false;
			const bool ok = credential_store::set(id, value, e);
			SecureZeroMemory(value.data(), value.size());
			if (!ok) {
				fail(err, "rejected", "secret_failed", e);
				return false;
			}
			has_secret_.insert(id);
		} else {
			credential_store::remove(id);
			has_secret_.erase(id);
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
			obs_data_set_string(base, "name", (str(doc, "name") + " 복사본").c_str());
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
				if (obs_data_array_count(outs) <= 8 && save("profile", add_to, np, err) && add_to == active_profile_id())
					apply_active_change("profile", add_to, before, err);
			}
		}
		result = obs_data_create();
		obs_data_set_string(result, "id", new_id.c_str());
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
			(kind == "recordingPreset" && str(store_.get("profile", active_profile_id()), "recordingPresetId") == id);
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
		const auto users = profiles_using(kind, id);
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
			has_secret_.erase(id);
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
	put("sceneCollection", {str(profile, "sceneCollectionId")});
	put("streamPreset", output_ids(profile));
	put("recordingPreset", {str(profile, "recordingPresetId")});
	put("audioPreset", {str(profile, "audioPresetId")});
	obs_data_set_obj(bundle, "items", items);
	std::ofstream out(file, std::ios::binary | std::ios::trunc);
	out << obs_data_get_json_pretty(bundle);
	if (!out) {
		error = "save_failed|export file";
		return false;
	}
	host_log::info("settings: profile exported (no credentials)");
	return true;
}

bool ConfigService::import_file(const fs::path &file, std::string &new_profile_id, std::string &error)
{
	std::ifstream in(file, std::ios::binary);
	std::ostringstream ss;
	ss << in.rdbuf();
	OBSDataAutoRelease bundle = in ? obs_data_create_from_json(ss.str().c_str()) : nullptr;
	if (!bundle || str(bundle, "format") != "bs.config-export" || obs_data_get_int(bundle, "version") != 1) {
		error = "import_invalid|format";
		return false;
	}
	OBSDataAutoRelease items = obs_data_get_obj(bundle, "items");
	OBSDataArrayAutoRelease profiles = obs_data_get_array(items, "profile");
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
				OBSDataAutoRelease copy = deep_copy(d);
				obs_data_apply(out, copy);
				if (!valid_name(str(out, "name")))
					obs_data_set_string(out, "name", "가져온 장면 컬렉션");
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
	obs_data_set_string(pdoc, "name", unique_name("profile", valid_name(str(pin, "name")) ? str(pin, "name") : "가져온 프로필").c_str());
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
	new_profile_id = SettingsStore::new_id();
	if (!store_.save("profile", new_profile_id, pdoc, e)) {
		for (auto &[k, i] : saved)
			store_.remove(k, i, e);
		error = "save_failed|" + e;
		return false;
	}
	host_log::info("settings: profile imported (%zu item(s), keys not included)", saved.size() + 1);
	changed();
	return true;
}
