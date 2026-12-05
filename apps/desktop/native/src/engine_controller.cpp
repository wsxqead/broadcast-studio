#include "engine_controller.hpp"

#include "host_log.hpp"
#include "source_properties.hpp"

#include <obs.h>
#include <util/platform.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <sstream>

namespace {

// Display strings below are default-content names (Korean-first UI). They
// are data, not UI layout; the UI shows whatever the engine reports.
constexpr const char *kModules[] = {"image-source",  "nv-filters",   "obs-ffmpeg",   "obs-filters", "obs-nvenc",
				    "obs-outputs",   "obs-qsv11",    "obs-text",     "obs-transitions", "obs-x264",
				    "rtmp-services", "text-freetype2", "win-capture", "win-dshow",   "win-wasapi"};

void place(obs_sceneitem_t *item, float x, float y, float scale)
{
	if (!item)
		return;
	vec2 pos{x, y};
	vec2 sc{scale, scale};
	obs_sceneitem_set_pos(item, &pos);
	obs_sceneitem_set_scale(item, &sc);
}

const char *state_name(SessionState s)
{
	return to_string(s);
}

void set_array(obs_data_t *data, const char *key, const std::vector<OBSDataAutoRelease> &items)
{
	OBSDataArrayAutoRelease arr = obs_data_array_create();
	for (const auto &it : items)
		obs_data_array_push_back(arr, it);
	obs_data_set_array(data, key, arr);
}

std::string server_label(const std::string &url)
{
	// rtmp://127.0.0.1:1935/live -> 127.0.0.1:1935 (never includes a key)
	const auto s = url.find("://");
	const auto host = s == std::string::npos ? 0 : s + 3;
	const auto slash = url.find('/', host);
	return url.substr(host, slash == std::string::npos ? std::string::npos : slash - host);
}

} // namespace

EngineController::~EngineController()
{
	release();
	shutdown_runtime();
}

bool EngineController::start(const EngineConfig &config, const ContentSpec &content)
{
	config_ = config;
	std::vector<std::string> modules(std::begin(kModules), std::end(kModules));
	// The browser source needs the full runtime (CEF + Qt DLLs). Load it only
	// when the runtime has the page helper process next to the module.
	const bool browser_files = std::filesystem::exists("../../core/obs-browser/obs-browser-page.exe");
	if (config_.browser && browser_files)
		modules.push_back("obs-browser");
	host_log::info("engine: browser source %s", config_.browser && browser_files ? "enabled" : "not available");

	video_ = content.video;
	if (!runtime_.start(config_.module_config_dir, video_, "libobs-d3d11", modules, config_.locale.c_str())) {
		start_error_ = "libobs initialization failed";
		return false;
	}
	has_browser_ = obs_source_get_display_name("browser_source") != nullptr;
	ready_ = true; // runtime is up; content may still fail below (reported, engine stays usable)
	collection_id_ = content.scene_collection_id;
	if (!build_content(content.scene_collection)) {
		start_error_ = "scene collection could not be loaded";
		ready_ = false;
		return false;
	}
	for (const auto &d : content.outputs)
		streams_.add(d);
	output_blocked_ = content.output_blocked;
	recording_.add(content.recording);
	recording_pattern_ = content.recording_pattern;
	seen_.clear();
	for (const auto &id : streams_.ids())
		seen_[id] = {};
	seen_["REC"] = {};
	return true;
}

std::string EngineController::resolve_path(const std::string &value) const
{
	// "asset:name" = file shipped in the run folder's assets (templates are portable).
	if (value.rfind("asset:", 0) == 0)
		return config_.assets_dir + "/" + value.substr(6);
	return value;
}

std::string EngineController::unresolve_path(const std::string &value) const
{
	// Inverse of resolve_path for files inside the assets folder (any slash style, any case).
	const auto norm = [](std::string s) {
		std::replace(s.begin(), s.end(), '\\', '/');
		std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
		return s;
	};
	const std::string prefix = norm(config_.assets_dir) + "/";
	if (value.size() > prefix.size() && norm(value.substr(0, prefix.size())) == prefix) {
		std::string rest = value.substr(prefix.size());
		std::replace(rest.begin(), rest.end(), '\\', '/');
		return "asset:" + rest;
	}
	return value;
}

void EngineController::clear_content()
{
	mixer_.release_all();
	scenes_.release_all();
	int rounds = 0;
	while (obs_wait_for_destroy_queue())
		++rounds;
	host_log::info("engine: content cleared (destroy rounds %d)", rounds);
}

void EngineController::sync_mixer()
{
	std::vector<std::string> audio_inputs;
	for (const auto &s : scenes_.sources())
		if (s.has_audio && !s.is_scene)
			audio_inputs.push_back(s.id);
	for (const auto &c : mixer_.channels())
		if (std::find(audio_inputs.begin(), audio_inputs.end(), c.id) == audio_inputs.end())
			mixer_.remove(c.id);
	for (const auto &id : audio_inputs)
		if (!mixer_.has(id))
			mixer_.add(id, scenes_.source(id));
}

bool EngineController::build_content(obs_data_t *collection)
{
	if (!scenes_.load(collection, [this](const std::string &v) { return resolve_path(v); }))
		return false;
	sync_mixer();
	if (!scenes_.attach_output())
		return false;
	const std::string current = scenes_.loaded_current_scene();
	if (!current.empty() && scenes_.has_scene(current))
		scenes_.select(current);
	return true;
}

bool EngineController::apply(const ContentSpec &content, std::string &error)
{
	if (!ready_) {
		error = "engine is not ready";
		return false;
	}
	if (!everything_settled()) {
		error = "stop every output and the recording first";
		return false;
	}
	for (const auto &id : streams_.ids())
		if (!streams_.remove_now(id)) {
			error = "an output is still busy";
			return false;
		}
	recording_.remove_now("REC");
	encoders_.release_all(); // encoders belong to the old video pipeline
	clear_content();
	const bool video_changed = content.video.base_width != video_.base_width ||
				   content.video.base_height != video_.base_height || content.video.fps != video_.fps;
	if (video_changed) {
		if (runtime_.reset_video(content.video)) {
			video_ = content.video;
		} else {
			error = "the video settings could not be applied";
			runtime_.reset_video(video_); // keep the previous canvas
		}
	}
	collection_id_ = content.scene_collection_id;
	const bool built = build_content(content.scene_collection);
	for (const auto &d : content.outputs)
		streams_.add(d);
	output_blocked_ = content.output_blocked;
	recording_.add(content.recording);
	recording_pattern_ = content.recording_pattern;
	seen_.clear();
	for (const auto &id : streams_.ids())
		seen_[id] = {};
	seen_["REC"] = {};
	if (!built && error.empty())
		error = "the scene collection could not be loaded";
	host_log::info("engine: profile applied (%zu output(s), video %ux%u@%u)%s", content.outputs.size(),
		       video_.base_width, video_.base_height, video_.fps, error.empty() ? "" : " with errors");
	OBSDataAutoRelease d = obs_data_create();
	emit_("engine.ready", d); // the UI reloads the whole engine state
	return error.empty();
}

bool EngineController::set_output(const Destination &d, const std::string &blocked_reason, std::string &error)
{
	if (streams_.has(d.id) && !streams_.remove_now(d.id)) {
		error = "this output is on air: stop it first";
		return false;
	}
	streams_.add(d);
	if (blocked_reason.empty())
		output_blocked_.erase(d.id);
	else
		output_blocked_[d.id] = blocked_reason;
	seen_[d.id] = {};
	emit_output_list();
	return true;
}

bool EngineController::remove_output(const std::string &id, std::string &error)
{
	if (!streams_.has(id))
		return true;
	if (!streams_.remove_now(id)) {
		error = "this output is on air: stop it first";
		return false;
	}
	output_blocked_.erase(id);
	seen_.erase(id);
	emit_output_list();
	return true;
}

bool EngineController::set_recording(const Destination &d, const std::string &pattern, std::string &error)
{
	if (recording_.has("REC") && !recording_.remove_now("REC")) {
		error = "recording is running: stop it first";
		return false;
	}
	recording_.add(d);
	recording_pattern_ = pattern;
	seen_["REC"] = {};
	emit_output_list();
	return true;
}

void EngineController::emit_output_list()
{
	OBSDataAutoRelease out = outputs_json(false);
	emit_("output.stats", out); // the UI replaces its output list from this
}

obs_data_t *EngineController::collection_json() const
{
	return scenes_.save([this](const std::string &v) { return unresolve_path(v); });
}

bool EngineController::mutates_collection(const std::string &cmd)
{
	static const char *const kCmds[] = {"scene.select",     "source.setVisible", "audio.setVolume",   "audio.setMuted",
					    "scene.create",     "scene.remove",      "scene.rename",      "scene.duplicate",
					    "scene.move",       "source.create",     "source.addExisting", "source.remove",
					    "source.rename",    "source.duplicate",  "source.setLocked",  "source.move",
					    "source.setProperties"};
	return std::find(std::begin(kCmds), std::end(kCmds), cmd) != std::end(kCmds);
}

// ---------------------------------------------------------------- JSON views

obs_data_t *EngineController::video_info() const
{
	obs_data_t *v = obs_data_create();
	obs_video_info ovi = {};
	if (obs_get_video_info(&ovi)) {
		obs_data_set_int(v, "baseWidth", ovi.base_width);
		obs_data_set_int(v, "baseHeight", ovi.base_height);
		obs_data_set_int(v, "outputWidth", ovi.output_width);
		obs_data_set_int(v, "outputHeight", ovi.output_height);
		obs_data_set_double(v, "fps", ovi.fps_den ? static_cast<double>(ovi.fps_num) / ovi.fps_den : 0.0);
	}
	return v;
}

obs_data_t *EngineController::scenes_json() const
{
	obs_data_t *d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &s : scenes_.scenes()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", s.id.c_str());
		obs_data_set_string(it, "name", s.name.c_str());
		list.emplace_back(it);
	}
	set_array(d, "scenes", list);
	obs_data_set_string(d, "currentSceneId", scenes_.current_scene_id().c_str());
	return d;
}

static obs_data_t *item_json(const SceneItemInfo &i)
{
	obs_data_t *it = obs_data_create();
	obs_data_set_int(it, "itemId", i.item_id);
	obs_data_set_string(it, "name", i.name.c_str());
	obs_data_set_string(it, "type", i.source_type.c_str());
	obs_data_set_string(it, "typeName", i.source_type_name.c_str());
	obs_data_set_bool(it, "visible", i.visible);
	obs_data_set_bool(it, "hasAudio", i.has_audio);
	obs_data_set_string(it, "sourceId", i.source_id.c_str());
	obs_data_set_bool(it, "locked", i.locked);
	obs_data_set_bool(it, "isScene", i.is_scene);
	obs_data_set_int(it, "uses", i.uses);
	obs_data_set_int(it, "width", i.width);
	obs_data_set_int(it, "height", i.height);
	return it;
}

obs_data_t *EngineController::sources_json(const std::string &scene_id) const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "sceneId", scene_id.c_str());
	std::vector<OBSDataAutoRelease> list;
	for (const auto &i : scenes_.items(scene_id))
		list.emplace_back(item_json(i));
	set_array(d, "items", list);
	return d;
}

static obs_data_t *channel_json(const AudioChannelInfo &c)
{
	obs_data_t *it = obs_data_create();
	obs_data_set_string(it, "id", c.id.c_str());
	obs_data_set_string(it, "name", c.name.c_str());
	obs_data_set_double(it, "volumeDb", std::isfinite(c.volume_db) ? c.volume_db : -96.0);
	obs_data_set_double(it, "volumeMul", c.volume_mul);
	obs_data_set_bool(it, "muted", c.muted);
	obs_data_set_bool(it, "active", c.active);
	return it;
}

obs_data_t *EngineController::audio_json() const
{
	obs_data_t *d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &c : mixer_.channels())
		list.emplace_back(channel_json(c));
	set_array(d, "channels", list);
	// Devices are not opened in this build (privacy: no microphone or
	// desktop audio capture). Report it so the UI can show "not connected".
	obs_data_set_bool(d, "devicesConnected", false);
	return d;
}

obs_data_t *EngineController::output_json(OutputSession &s, bool advance_rate)
{
	const auto st = s.stats(); // advances the kbps window (called once per second for output.stats)
	(void)advance_rate;
	obs_data_t *o = obs_data_create();
	obs_data_set_string(o, "id", st.id.c_str());
	obs_data_set_string(o, "name", st.name.c_str());
	obs_data_set_string(o, "kind", st.kind.c_str());
	obs_data_set_int(o, "session", static_cast<long long>(st.session));
	obs_data_set_string(o, "state", state_name(st.state));
	obs_data_set_double(o, "stateElapsedS", st.state_elapsed_s);
	obs_data_set_double(o, "uptimeS", st.uptime_s);
	obs_data_set_int(o, "bytesTotal", static_cast<long long>(st.bytes_total));
	obs_data_set_double(o, "kbps", st.kbps_interval);
	obs_data_set_int(o, "frames", st.frames);
	obs_data_set_int(o, "droppedFrames", st.dropped);
	obs_data_set_double(o, "congestion", st.congestion);
	obs_data_set_int(o, "reconnects", st.reconnects);
	obs_data_set_double(o, "lastStopMs", st.last_stop_ms);
	obs_data_set_string(o, "lastError", st.last_error.c_str());
	obs_data_set_string(o, "videoEncoder", st.video_encoder.c_str());
	// Shared = more than one destination uses the encoder right now.
	obs_data_set_bool(o, "videoShared", s.video_encoder() && encoders_.users_of(s.video_encoder()) > 1);
	obs_data_set_bool(o, "audioShared", s.audio_encoder() && encoders_.users_of(s.audio_encoder()) > 1);
	const auto &d = s.destination();
	if (d.kind == "record") {
		obs_data_set_string(o, "path", d.record_path.c_str());
	} else {
		obs_data_set_string(o, "server", server_label(d.server).c_str());
		const auto &p = d.profile;
		std::ostringstream desc;
		desc << p.width << "x" << p.height << " " << (video_.fps / std::max(1u, p.fps_divisor)) << "fps " << p.video_bitrate_kbps
		     << "kbps";
		obs_data_set_string(o, "profile", desc.str().c_str());
	}
	return o;
}

obs_data_t *EngineController::outputs_json(bool advance_rate)
{
	obs_data_t *d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &id : streams_.ids())
		list.emplace_back(output_json(*streams_.session(id), advance_rate));
	set_array(d, "outputs", list);
	if (auto *rec = recording_.session("REC")) {
		OBSDataAutoRelease r = output_json(*rec, advance_rate);
		obs_data_set_obj(d, "recording", r);
	}
	return d;
}

obs_data_t *EngineController::engine_state() const
{
	auto *self = const_cast<EngineController *>(this);
	obs_data_t *d = obs_data_create();
	obs_data_set_bool(d, "ready", ready_);
	obs_data_set_string(d, "error", start_error_.c_str());
	if (!ready_)
		return d;
	OBSDataAutoRelease v = video_info();
	obs_data_set_obj(d, "video", v);
	OBSDataAutoRelease sc = scenes_json();
	obs_data_set_obj(d, "scenes", sc);
	OBSDataAutoRelease so = sources_json(scenes_.current_scene_id());
	obs_data_set_obj(d, "sources", so);
	OBSDataAutoRelease au = audio_json();
	obs_data_set_obj(d, "audio", au);
	OBSDataAutoRelease out = self->outputs_json(false);
	obs_data_set_obj(d, "outputs", out);
	OBSDataAutoRelease caps = obs_data_create();
	obs_data_set_bool(caps, "browserSource", has_browser_);
	obs_data_set_bool(caps, "qtApplication", config_.qt_app);
	obs_data_set_string(caps, "videoEncoder", video_encoder_label().c_str());
	obs_data_set_obj(d, "capabilities", caps);
	return d;
}

std::string EngineController::video_encoder_label() const
{
	const char *name = obs_encoder_get_display_name("obs_nvenc_h264_tex");
	return name ? std::string(name) + " (obs_nvenc_h264_tex)" : "NVENC not available";
}

OutputSession *EngineController::find_output(const std::string &id)
{
	if (id == "REC")
		return nullptr; // recording has its own commands
	return streams_.session(id);
}

// ---------------------------------------------------------------- commands

bool EngineController::handle(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (c == "engine.getState") {
		result = engine_state();
		return true;
	}
	if (!ready_) {
		err = {"not_ready", ready_ ? "" : (start_error_.empty() ? "engine is starting" : start_error_)};
		return false;
	}
	if (c == "scene.list") {
		result = scenes_json();
		return true;
	}
	if (c == "scene.select") {
		std::string id;
		if (!protocol::get_string(p, "sceneId", id, err))
			return false;
		if (!scenes_.has_scene(id)) {
			err = {"not_found", "no such scene"};
			return false;
		}
		if (!scenes_.select(id)) {
			err = {"rejected", "transition could not start"};
			return false;
		}
		result = obs_data_create();
		emit_scene_changed();
		return true;
	}
	if (c == "source.list") {
		std::string scene = scenes_.current_scene_id();
		if (obs_data_has_user_value(p, "sceneId") && !protocol::get_string(p, "sceneId", scene, err))
			return false;
		if (!scenes_.has_scene(scene)) {
			err = {"not_found", "no such scene"};
			return false;
		}
		result = sources_json(scene);
		return true;
	}
	if (c == "source.setVisible") {
		std::string scene;
		int64_t item = 0;
		bool visible = true;
		if (!protocol::get_string(p, "sceneId", scene, err) || !protocol::get_int(p, "itemId", item, err) ||
		    !protocol::get_bool(p, "visible", visible, err))
			return false;
		if (!scenes_.set_item_visible(scene, item, visible)) {
			err = {"not_found", "no such scene item"};
			return false;
		}
		result = obs_data_create();
		emit_source_changed(scene, item);
		return true;
	}
	if (c == "audio.list") {
		result = audio_json();
		return true;
	}
	if (c == "audio.setVolume" || c == "audio.setMuted") {
		std::string id;
		if (!protocol::get_string(p, "id", id, err))
			return false;
		bool ok = false;
		if (c == "audio.setVolume") {
			double db = 0;
			if (!protocol::get_number(p, "volumeDb", db, err))
				return false;
			if (db > 0.0 || db < -96.0) {
				err = {"invalid_params", "volumeDb must be between -96 and 0"};
				return false;
			}
			ok = mixer_.set_volume_db(id, static_cast<float>(db));
		} else {
			bool muted = false;
			if (!protocol::get_bool(p, "muted", muted, err))
				return false;
			ok = mixer_.set_muted(id, muted);
		}
		if (!ok) {
			err = {"not_found", "no such audio channel"};
			return false;
		}
		result = obs_data_create();
		emit_audio_changed(id);
		return true;
	}
	if (c == "recording.start") {
		OutputSession *rec = recording_.session("REC");
		if (!rec->settled()) {
			err = {"rejected", std::string("recording is ") + state_name(rec->state())};
			return false;
		}
		std::error_code ec;
		std::filesystem::create_directories(config_.recordings_dir, ec);
		char name[96];
		const std::time_t now = std::time(nullptr);
		std::tm tm{};
		localtime_s(&tm, &now);
		if (std::strftime(name, sizeof(name), recording_pattern_.c_str(), &tm) == 0)
			std::strftime(name, sizeof(name), "rec-%Y%m%d-%H%M%S", &tm);
		strncat_s(name, sizeof(name), ".mp4", _TRUNCATE);
		rec->set_record_path(config_.recordings_dir + "/" + name);
		if (!recording_.start("REC")) {
			err = {"rejected", "recording could not start"};
			return false;
		}
		result = obs_data_create();
		obs_data_set_string(result, "path", rec->destination().record_path.c_str());
		emit_state_changes();
		return true;
	}
	if (c == "recording.stop") {
		if (!recording_.stop("REC")) {
			err = {"rejected", "recording is not running"};
			return false;
		}
		result = obs_data_create();
		emit_state_changes();
		return true;
	}
	if (c == "output.list") {
		result = outputs_json(false);
		return true;
	}
	if (c == "output.start" || c == "output.stop") {
		std::string id;
		if (!protocol::get_string(p, "id", id, err))
			return false;
		OutputSession *s = find_output(id);
		if (!s) {
			err = {"not_found", "no such output"};
			return false;
		}
		if (c == "output.start" && output_blocked_.count(id)) {
			err = {"rejected", output_blocked_[id]};
			return false;
		}
		const bool ok = c == "output.start" ? streams_.start(id) : streams_.stop(id);
		if (!ok) {
			err = {"rejected", std::string("output is ") + state_name(s->state())};
			return false;
		}
		result = obs_data_create();
		emit_state_changes();
		return true;
	}
	if (c == "output.startAll") {
		// Outputs the profile includes in "start all" and that can start (have a key).
		result = obs_data_create();
		OBSDataAutoRelease per = obs_data_create();
		for (const auto &id : streams_.ids()) {
			OutputSession *s = streams_.session(id);
			const bool eligible = s && s->destination().enabled && !output_blocked_.count(id);
			obs_data_set_bool(per, id.c_str(), eligible && streams_.start(id));
		}
		obs_data_set_obj(result, "requested", per);
		emit_state_changes();
		return true;
	}
	if (c == "output.stopAll") {
		streams_.stop_all();
		result = obs_data_create();
		emit_state_changes();
		return true;
	}
	if (c.rfind("scene.", 0) == 0 || c.rfind("source.", 0) == 0)
		return handle_scene_command(req, result, err);
	err = {"unknown_command", "not handled by the engine: " + c};
	return false;
}

// Phase 5.2: scene and source management. Every change is read back from
// libobs and announced with scene.changed (scenes + program scene items).
bool EngineController::handle_scene_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	CatalogError ce;
	const auto failed = [&]() {
		err = {ce.code, ce.message};
		return false;
	};
	const auto done = [&](obs_data_t *r = nullptr) {
		result = r ? r : obs_data_create();
		emit_scene_changed();
		return true;
	};
	std::string scene, source, name;
	int64_t item = 0;
	constexpr size_t kName = 256; // bytes; the catalog limits names to 64 characters
	const auto need_scene = [&]() { return protocol::get_string(p, "sceneId", scene, err); };
	const auto need_item = [&]() { return need_scene() && protocol::get_int(p, "itemId", item, err); };
	const auto index_param = [&](size_t &out) {
		int64_t v = 0;
		if (!protocol::get_int(p, "index", v, err))
			return false;
		if (v < 0) {
			err = {"invalid_params", "index must be >= 0"};
			return false;
		}
		out = static_cast<size_t>(v);
		return true;
	};
	const auto removed = [&](const std::vector<std::string> &ids) {
		for (const auto &id : ids)
			mixer_.remove(id);
	};

	if (c == "scene.create") {
		if (!protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		if (!scenes_.create_scene(name, id, ce))
			return failed();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sceneId", id.c_str());
		return done(r);
	}
	if (c == "scene.remove") {
		if (!need_scene())
			return false;
		std::vector<std::string> gone;
		if (!scenes_.remove_scene(scene, gone, ce))
			return failed();
		removed(gone);
		return done();
	}
	if (c == "scene.rename" || c == "source.rename") {
		const char *key = c == "scene.rename" ? "sceneId" : "sourceId";
		if (!protocol::get_string(p, key, source, err) || !protocol::get_string(p, "name", name, err, kName))
			return false;
		if (c == "scene.rename" && !scenes_.has_scene(source)) {
			err = {"not_found", "not_found|scene"};
			return false;
		}
		if (!scenes_.rename(source, name, ce))
			return failed();
		return done();
	}
	if (c == "scene.duplicate") {
		if (!need_scene() || !protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		if (!scenes_.duplicate_scene(scene, name, id, ce))
			return failed();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sceneId", id.c_str());
		return done(r);
	}
	if (c == "scene.move") {
		size_t index = 0;
		if (!need_scene() || !index_param(index))
			return false;
		if (!scenes_.move_scene(scene, index, ce))
			return failed();
		return done();
	}
	if (c == "source.types") {
		result = obs_data_create();
		std::vector<OBSDataAutoRelease> list;
		for (const auto &t : SceneCatalog::source_types()) {
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "category", t.category.c_str());
			obs_data_set_string(it, "id", t.id.c_str());
			obs_data_set_string(it, "name", t.name.c_str());
			obs_data_set_bool(it, "available", t.available);
			obs_data_set_bool(it, "deferred", t.deferred);
			obs_data_set_bool(it, "hasAudio", t.has_audio);
			obs_data_set_bool(it, "hasVideo", t.has_video);
			list.emplace_back(it);
		}
		set_array(result, "types", list);
		return true;
	}
	if (c == "source.listAll") {
		result = obs_data_create();
		std::vector<OBSDataAutoRelease> list;
		for (const auto &s : scenes_.sources()) {
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "id", s.id.c_str());
			obs_data_set_string(it, "name", s.name.c_str());
			obs_data_set_string(it, "type", s.type.c_str());
			obs_data_set_string(it, "typeName", s.type_name.c_str());
			obs_data_set_bool(it, "isScene", s.is_scene);
			obs_data_set_bool(it, "hasAudio", s.has_audio);
			obs_data_set_int(it, "uses", s.uses);
			list.emplace_back(it);
		}
		set_array(result, "sources", list);
		return true;
	}
	if (c == "source.create") {
		std::string type;
		OBSDataAutoRelease settings;
		if (!need_scene() || !protocol::get_string(p, "type", type, err) || !protocol::get_string(p, "name", name, err, kName) ||
		    !protocol::get_object(p, "settings", settings, err, true))
			return false;
		std::string id;
		const auto validate = [](obs_source_t *s, obs_data_t *changes, CatalogError &e) {
			obs_data_item_t *first = obs_data_first(changes); // adds a reference
			const bool empty = first == nullptr;
			obs_data_item_release(&first);
			if (empty)
				return true; // empty object: nothing to apply
			return source_properties::apply(s, changes, e.code, e.message);
		};
		if (!scenes_.create_input(scene, type, name, settings, validate, id, item, ce))
			return failed();
		sync_mixer();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sourceId", id.c_str());
		obs_data_set_int(r, "itemId", item);
		return done(r);
	}
	if (c == "source.addExisting") {
		if (!need_scene() || !protocol::get_string(p, "sourceId", source, err))
			return false;
		if (!scenes_.add_existing(scene, source, item, ce))
			return failed();
		obs_data_t *r = obs_data_create();
		obs_data_set_int(r, "itemId", item);
		return done(r);
	}
	if (c == "source.remove") {
		if (!need_item())
			return false;
		std::vector<std::string> gone;
		if (!scenes_.remove_item(scene, item, gone, ce))
			return failed();
		removed(gone);
		obs_data_t *r = obs_data_create();
		obs_data_set_bool(r, "sourceRemoved", !gone.empty());
		return done(r);
	}
	if (c == "source.duplicate") {
		bool independent = false;
		if (!need_item() || !protocol::get_bool(p, "independent", independent, err))
			return false;
		if (obs_data_has_user_value(p, "name") && !protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		int64_t new_item = 0;
		if (!scenes_.duplicate_item(scene, item, independent, name, id, new_item, ce))
			return failed();
		sync_mixer();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sourceId", id.c_str());
		obs_data_set_int(r, "itemId", new_item);
		return done(r);
	}
	if (c == "source.setLocked") {
		bool locked = false;
		if (!need_item() || !protocol::get_bool(p, "locked", locked, err))
			return false;
		if (!scenes_.set_item_locked(scene, item, locked)) {
			err = {"not_found", "not_found|item"};
			return false;
		}
		result = obs_data_create();
		emit_source_changed(scene, item);
		return true;
	}
	if (c == "source.move") {
		size_t index = 0;
		if (!need_item() || !index_param(index))
			return false;
		if (!scenes_.move_item(scene, item, index, ce))
			return failed();
		return done();
	}
	if (c == "source.getProperties" || c == "source.setProperties" || c == "source.pressButton") {
		if (!protocol::get_string(p, "sourceId", source, err))
			return false;
		obs_source_t *src = scenes_.source(source);
		if (!src) {
			err = {"not_found", "not_found|source"};
			return false;
		}
		if (c == "source.setProperties") {
			OBSDataAutoRelease changes;
			if (!protocol::get_object(p, "settings", changes, err))
				return false;
			if (!source_properties::apply(src, changes, err.code, err.message))
				return false;
		} else if (c == "source.pressButton") {
			if (!protocol::get_string(p, "name", name, err) ||
			    !source_properties::press_button(src, name, err.code, err.message))
				return false;
		}
		// Read back from libobs (the settings as the plugin now has them).
		result = source_properties::describe(src);
		obs_data_set_string(result, "sourceId", source.c_str());
		obs_data_set_string(result, "name", obs_source_get_name(src));
		obs_data_set_string(result, "type", obs_source_get_id(src));
		if (c != "source.getProperties") {
			sync_mixer();
			emit_scene_changed(); // e.g. the audio flag or the name shown may change
		}
		return true;
	}
	err = {"unknown_command", "not handled by the engine: " + c};
	return false;
}

// ---------------------------------------------------------------- events

void EngineController::on_engine_event(const EngineEvent &e)
{
	if (e.output == "REC")
		recording_.handle(e);
	else
		streams_.handle(e);
	emit_state_changes();
}

void EngineController::emit_state_changes()
{
	const auto check = [this](OutputSession &s, const char *event) {
		Seen &seen = seen_[s.destination().id];
		if (seen.generation == s.generation() && seen.state == s.state())
			return;
		const SessionState prev = seen.state;
		seen = {s.generation(), s.state()};
		OBSDataAutoRelease o = output_json(s, false);
		obs_data_set_string(o, "previousState", state_name(prev));
		emit_(event, o);
		if (s.state() == SessionState::Failed) {
			OBSDataAutoRelease e = obs_data_create();
			obs_data_set_string(e, "id", s.destination().id.c_str());
			obs_data_set_string(e, "name", s.destination().name.c_str());
			obs_data_set_int(e, "session", static_cast<long long>(s.generation()));
			obs_data_set_string(e, "message", obs_data_get_string(o, "lastError"));
			emit_("output.error", e);
		}
	};
	for (const auto &id : streams_.ids())
		check(*streams_.session(id), "output.stateChanged");
	if (auto *rec = recording_.session("REC"))
		check(*rec, "recording.stateChanged");
}

void EngineController::emit_scene_changed()
{
	OBSDataAutoRelease d = scenes_json();
	OBSDataAutoRelease src = sources_json(scenes_.current_scene_id());
	obs_data_set_obj(d, "sources", src);
	emit_("scene.changed", d);
}

void EngineController::emit_source_changed(const std::string &scene_id, int64_t item_id)
{
	SceneItemInfo info;
	if (!scenes_.item(scene_id, item_id, info))
		return;
	OBSDataAutoRelease d = item_json(info); // read back from libobs
	obs_data_set_string(d, "sceneId", scene_id.c_str());
	emit_("source.changed", d);
}

void EngineController::emit_audio_changed(const std::string &id)
{
	AudioChannelInfo info;
	if (!mixer_.channel(id, info))
		return;
	OBSDataAutoRelease d = channel_json(info);
	emit_("audio.changed", d);
}

void EngineController::tick_100ms()
{
	if (!ready_)
		return;
	++ticks_;
	streams_.tick();
	recording_.tick();
	const double t = static_cast<double>(os_gettime_ns()) / 1e9;
	// Test-template animation: items marked "animate":"wander" (item private settings).
	scenes_.for_each_item([t](const std::string &, obs_sceneitem_t *item) {
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		if (std::strcmp(obs_data_get_string(p, "animate"), "wander") == 0)
			place(item, 80.0f + 600.0f * static_cast<float>(0.5 + 0.5 * std::sin(t * 1.3)),
			      180.0f + 120.0f * static_cast<float>(std::sin(t * 0.7)), 0.75f);
	});
	obs_source_t *clock_text = scenes_.input_with_role("clock");
	char clock[128];
	const std::time_t now = std::time(nullptr);
	std::tm tm{};
	localtime_s(&tm, &now);
	char hms[16];
	std::strftime(hms, sizeof(hms), "%H:%M:%S", &tm);
	std::snprintf(clock, sizeof(clock), "%s %s  테스트 화면  %s", config_.product_name.c_str(),
		      config_.product_version.c_str(), hms);
	if (clock_text && (last_clock_ != clock || clock_text != last_clock_source_)) {
		last_clock_ = clock;
		last_clock_source_ = clock_text;
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "text", clock);
		obs_source_update(clock_text, s);
	}
	emit_state_changes();
}

void EngineController::tick_levels()
{
	if (!ready_)
		return;
	OBSDataAutoRelease d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &l : mixer_.levels()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", l.id.c_str());
		obs_data_set_double(it, "magnitudeL", l.magnitude_db[0]);
		obs_data_set_double(it, "magnitudeR", l.magnitude_db[1]);
		obs_data_set_double(it, "peakL", l.peak_db[0]);
		obs_data_set_double(it, "peakR", l.peak_db[1]);
		list.emplace_back(it);
	}
	set_array(d, "levels", list);
	emit_("audio.level", d);
}

void EngineController::tick_1s()
{
	if (!ready_)
		return;
	OBSDataAutoRelease e = obs_data_create();
	obs_data_set_double(e, "activeFps", obs_get_active_fps());
	obs_data_set_double(e, "frameTimeMs", static_cast<double>(obs_get_average_frame_time_ns()) / 1e6);
	obs_data_set_int(e, "laggedFrames", obs_get_lagged_frames());
	obs_data_set_int(e, "totalFrames", obs_get_total_frames());
	video_t *video = obs_get_video();
	obs_data_set_int(e, "skippedFrames", video ? video_output_get_skipped_frames(video) : 0);
	OBSDataAutoRelease v = video_info();
	obs_data_set_obj(e, "video", v);
	obs_data_set_string(e, "videoEncoder", video_encoder_label().c_str());
	// Mixer channel state (active changes with the program scene; volume/mute may change elsewhere).
	OBSDataAutoRelease au = audio_json();
	obs_data_set_obj(e, "audio", au);
	emit_("engine.stats", e);

	OBSDataAutoRelease out = outputs_json(true);
	emit_("output.stats", out);
}

bool EngineController::forward_pointer(const char *kind, int x, int y, int button)
{
	// Forward left-button and move input to the browser source when it is on
	// screen under the pointer (interaction; e.g. tooltips and buttons on the
	// page). The right button belongs to the application (context menu).
	if (button != 0)
		return false;
	// Topmost visible browser source of the program scene under the pointer
	// (position and scale only: rotated/cropped items come with the editor, Phase 5.3).
	const std::string scene = scenes_.current_scene_id();
	for (const auto &info : scenes_.items(scene)) { // top first
		if (info.source_type != "browser_source" || !info.visible)
			continue;
		obs_sceneitem_t *browser_item = scenes_.find_item(scene, info.item_id);
		obs_source_t *browser = browser_item ? obs_sceneitem_get_source(browser_item) : nullptr;
		if (!browser)
			continue;
		vec2 pos, scale;
		obs_sceneitem_get_pos(browser_item, &pos);
		obs_sceneitem_get_scale(browser_item, &scale);
		if (scale.x == 0.0f || scale.y == 0.0f)
			continue;
		const int lx = static_cast<int>((x - pos.x) / scale.x);
		const int ly = static_cast<int>((y - pos.y) / scale.y);
		if (lx >= 0 && ly >= 0 && lx < static_cast<int>(obs_source_get_width(browser)) &&
		    ly < static_cast<int>(obs_source_get_height(browser))) {
			obs_mouse_event me = {};
			me.x = lx;
			me.y = ly;
			const std::string k = kind;
			if (k == "move") {
				obs_source_send_mouse_move(browser, &me, false);
			} else {
				obs_source_send_mouse_click(browser, &me, MOUSE_LEFT, k == "up", 1);
			}
			return true;
		}
	}
	return false;
}

// ---------------------------------------------------------------- shutdown

std::vector<std::string> EngineController::active_outputs() const
{
	std::vector<std::string> out;
	for (const auto &id : streams_.ids())
		if (!streams_.settled(id))
			out.push_back(id);
	return out;
}

bool EngineController::recording_active() const
{
	return !recording_.settled("REC");
}

void EngineController::stop_everything()
{
	streams_.stop_all();
	recording_.stop_all();
	emit_state_changes();
}

bool EngineController::everything_settled() const
{
	return streams_.all_settled() && recording_.all_settled();
}

obs_data_t *EngineController::shutdown_progress() const
{
	auto *self = const_cast<EngineController *>(this);
	obs_data_t *d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	const auto add = [&](OutputSession *s) {
		if (!s || s->settled())
			return;
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", s->destination().id.c_str());
		obs_data_set_string(it, "state", state_name(s->state()));
		obs_data_set_double(it, "stateElapsedS", s->stats().state_elapsed_s);
		list.emplace_back(it);
	};
	for (const auto &id : streams_.ids())
		add(self->streams_.session(id));
	add(self->recording_.session("REC"));
	set_array(d, "pending", list);
	return d;
}

void EngineController::release()
{
	if (released_ || !ready_)
		return;
	released_ = true;
	ready_ = false;
	streams_.shutdown();   // joins workers (all settled by now)
	recording_.shutdown();
	encoders_.release_all();
	clear_content();
	host_log::info("engine: released");
}

long EngineController::shutdown_runtime()
{
	queue_.close();
	return runtime_.shutdown();
}
