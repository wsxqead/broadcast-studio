#include "cef_switches.hpp"
#include "encoder_options.hpp"
#include "engine_controller.hpp"
#include "video_rules.hpp"

#include "host_log.hpp"
#include "source_filters.hpp"
#include "source_properties.hpp"

#include <windows.h>
#include <shellapi.h>

#include <obs.h>
#include <util/platform.h>
#include <util/util.hpp>

#include <audiopolicy.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>
#include <algorithm>
#include <chrono>
#include <cwctype>
#include <cmath>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <sstream>

namespace {

std::string ustr(const std::filesystem::path &p); // UTF-8, defined further down

// "video" | "audio" of an allow-listed filter type ("" for other types).
const char *kind_of(const std::string &type)
{
	for (const auto &t : source_filters::filter_types())
		if (t.id == type)
			return source_filters::kind_name(t.kind);
	return "";
}

// Display strings below are default-content names (Korean-first UI). They
// are data, not UI layout; the UI shows whatever the engine reports.
// Asks Windows not to lower this program's volume while a call is active (what
// OBS does by default). It concerns this program's own audio session only.
static void disable_ducking()
{
	Microsoft::WRL::ComPtr<IMMDeviceEnumerator> enumerator;
	Microsoft::WRL::ComPtr<IMMDevice> device;
	Microsoft::WRL::ComPtr<IAudioSessionManager2> manager;
	Microsoft::WRL::ComPtr<IAudioSessionControl> control;
	Microsoft::WRL::ComPtr<IAudioSessionControl2> control2;
	HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
	if (SUCCEEDED(hr))
		hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device);
	if (SUCCEEDED(hr))
		hr = device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_INPROC_SERVER, nullptr,
				      reinterpret_cast<void **>(manager.GetAddressOf()));
	if (SUCCEEDED(hr))
		hr = manager->GetAudioSessionControl(nullptr, 0, &control);
	if (SUCCEEDED(hr))
		hr = control.As(&control2);
	if (SUCCEEDED(hr))
		hr = control2->SetDuckingPreference(TRUE);
	host_log::info("audio: Windows ducking %s (hr 0x%08lx)", SUCCEEDED(hr) ? "turned off for this program" : "not changed",
		       static_cast<unsigned long>(hr));
}

constexpr const char *kModules[] = {"image-source",  "nv-filters",   "obs-ffmpeg",   "obs-filters", "obs-nvenc",
				    "obs-outputs",   "obs-qsv11",    "obs-text",     "obs-transitions", "obs-x264",
				    "rtmp-services", "text-freetype2", "win-capture", "win-dshow",   "win-wasapi",
				    "obs-webrtc",   "decklink",    "aja", // capture cards: list no device without their drivers
				    "vlc-video"}; // registers its source only when VLC is installed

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
	canvases_.composed = [this]() { return scenes_.portrait_for_program(); };
	encoders_.canvas_video = [this](const EncoderProfile &p) { return canvases_.video(p); };
	encoders_.canvas_bound = [this](const EncoderProfile &p, obs_encoder_t *e) { canvases_.bound(p, e); };
	editor_.set_layout_callback([this]() { // after undo/redo of anything but a transform
		sync_mixer();
		emit_scene_changed();
	});
	editor_.set_removed_callback([this](const std::vector<std::string> &ids) {
		for (const auto &id : ids)
			mixer_.remove(id);
	});
	editor_.set_audio_callback([this](const std::string &id, obs_data_t *state) { return apply_audio_state(id, state); });
	std::vector<std::string> modules(std::begin(kModules), std::end(kModules));
	if (config_.qt_app) // VST 2.x filter; its plugin windows are Qt windows
		modules.push_back("obs-vst");
	// The browser source needs the full runtime (CEF + Qt DLLs). Load it only
	// when the runtime has the page helper process next to the module.
	const bool browser_files = std::filesystem::exists("../../core/obs-browser/obs-browser-page.exe");
	if (config_.browser && browser_files) {
		modules.push_back("obs-browser");
		const std::wstring libcef = std::filesystem::absolute("../../core/obs-browser/libcef.dll").wstring();
		browser_block_error_ = cef_switches::apply(libcef);
		if (browser_block_error_.empty())
			host_log::info("engine: the browser component's background requests are turned off");
		else
			host_log::error("engine: the browser component's background requests could not be turned off: %s",
					browser_block_error_.c_str());
	}
	host_log::info("engine: browser source %s", config_.browser && browser_files ? "enabled" : "not available");

	video_ = content.video;
	runtime_.set_audio_format(config_.audio_sample_rate, config_.audio_speakers, config_.audio_low_latency);
	if (config_.audio_no_ducking)
		disable_ducking();
	if (!runtime_.start(config_.module_config_dir, video_, "libobs-d3d11", modules, config_.locale.c_str(), load_more_)) {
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
	refresh_devices(false);
	set_audio(content.audio);
	for (const auto &d : content.outputs)
		streams_.add(d);
	output_blocked_ = content.output_blocked;
	add_recording_sessions(content.recording);
	recording_pattern_ = content.recording_pattern;
	Remuxer::remove_leftovers(recording_folder());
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
	if (view_fn_)
		view_fn_(false, nullptr, false, 0, false); // the preview window must not hold the Preview scene any more
	set_filter_preview({}, 0);
	editor_.reset(); // selection, history and the weak scene reference go with the content
	mixer_.release_all();
	global_.release_all(); // channels 1/3 released before the scenes (channel 0)
	scenes_.release_all();
	int rounds = 0;
	while (obs_wait_for_destroy_queue())
		++rounds;
	host_log::info("engine: content cleared (destroy rounds %d)", rounds);
}

void EngineController::sync_mixer()
{
	// Global channels first (they are on air in every scene), then the scene sources.
	std::vector<std::pair<std::string, std::string>> wanted; // id, role
	for (const auto &slot : GlobalAudio::slots())
		if (global_.source(slot.name))
			wanted.emplace_back(GlobalAudio::channel_id(slot.name), slot.name);
	for (const auto &s : scenes_.sources())
		if (s.has_audio && !s.is_scene)
			wanted.emplace_back(s.id, "");
	for (const auto &c : mixer_.channels()) {
		const auto it = std::find_if(wanted.begin(), wanted.end(), [&](const auto &w) { return w.first == c.id; });
		// A global slot whose source was re-created (profile change) gets a new meter.
		if (it == wanted.end() || mixer_.source(c.id) != audio_target(c.id))
			mixer_.remove(c.id);
	}
	for (const auto &[id, role] : wanted)
		if (!mixer_.has(id))
			mixer_.add(id, audio_target(id), role);
}

obs_source_t *EngineController::audio_target(const std::string &id) const
{
	if (GlobalAudio::is_channel_id(id))
		return global_.by_channel_id(id);
	return scenes_.source(id);
}

void EngineController::set_audio(const AudioSpec &audio)
{
	if (audio.preset_id != audio_spec_.preset_id) {
		// Another audio preset: its own saved volumes/filters, not the previous preset's.
		for (const auto &slot : GlobalAudio::slots())
			if (mixer_.has(GlobalAudio::channel_id(slot.name)))
				mixer_.remove(GlobalAudio::channel_id(slot.name));
		std::erase_if(push_, [](const auto &p) { return GlobalAudio::is_channel_id(p.first); });
		global_.release_all();
	}
	for (const auto &slot : GlobalAudio::slots()) {
		const auto device = audio.devices.find(slot.name);
		const auto state = audio.states.find(slot.name);
		global_.configure(slot.name, device == audio.devices.end() ? "disabled" : device->second,
				  state == audio.states.end() ? nullptr : state->second.Get());
	}
	// Keep only the ids: the saved states are obs_data documents that must not
	// outlive obs_shutdown (they would be counted in bnum_allocs).
	audio_spec_ = audio;
	audio_spec_.states.clear();
	// Monitoring device: libobs keeps one for the process ("default" follows Windows).
	std::string name = audio.monitoring_device;
	for (const auto &d : monitors_)
		if (d.id == audio.monitoring_device)
			name = d.name;
	const char *cur_id = nullptr;
	obs_get_audio_monitoring_device(nullptr, &cur_id);
	if (!cur_id || audio.monitoring_device != cur_id) {
		if (!obs_set_audio_monitoring_device(name.c_str(), audio.monitoring_device.c_str()))
			host_log::error("audio: monitoring device could not be set");
	}
	sync_mixer();
	if (ready_)
		emit_audio_list();
}

void EngineController::set_push_mutes(const std::map<std::string, bool> &wanted)
{
	const auto apply = [this](const std::string &id, bool muted) {
		obs_source_t *source = mixer_.source(id);
		if (source && obs_source_muted(source) != muted && mixer_.set_muted(id, muted))
			emit_audio_changed(id);
	};
	for (auto it = push_.begin(); it != push_.end();) {
		if (wanted.count(it->first)) {
			++it;
			continue;
		}
		apply(it->first, it->second.user);
		it = push_.erase(it);
	}
	for (const auto &[id, key] : wanted) {
		obs_source_t *source = mixer_.source(id);
		if (!source) {
			push_.erase(id);
			continue;
		}
		const auto found = push_.try_emplace(id, Push{obs_source_muted(source), key}).first;
		found->second.key = key;
		apply(id, found->second.user || key);
	}
}

projector::State EngineController::projector_state() const
{
	projector::State s;
	if (!ready_)
		return s;
	s.program_id = scenes_.on_air_scene_id();
	s.preview_id = scenes_.edit_scene_id();
	s.preview = scenes_.source(s.preview_id);
	s.studio = scenes_.studio();
	for (const auto &scene : scenes_.scenes())
		if (!scene.portrait)
			s.scenes.push_back({scene.id, scene.name, OBSSource(scenes_.source(scene.id))});
	return s;
}

obs_data_t *EngineController::global_audio_state() const
{
	obs_data_t *d = obs_data_create();
	for (const auto &slot : GlobalAudio::slots()) {
		OBSDataAutoRelease s = global_.save_state(slot.name);
		if (s) {
			// A mute held by a push key is not the user's setting: save theirs.
			const auto pushed = push_.find(GlobalAudio::channel_id(slot.name));
			if (pushed != push_.end())
				obs_data_set_bool(s, "muted", pushed->second.user);
			obs_data_set_obj(d, slot.name, s);
		}
	}
	return d;
}

void EngineController::refresh_devices(bool emit_changes)
{
	auto inputs = audio_source::list_devices(true);
	auto outputs = audio_source::list_devices(false);
	auto monitors = audio_source::list_monitoring_devices();
	const auto same = [](const std::vector<audio_source::Device> &a, const std::vector<audio_source::Device> &b) {
		if (a.size() != b.size())
			return false;
		for (size_t i = 0; i < a.size(); ++i)
			if (a[i].id != b[i].id || a[i].name != b[i].name)
				return false;
		return true;
	};
	const bool changed = !same(inputs, inputs_) || !same(outputs, outputs_) || !same(monitors, monitors_);
	inputs_ = std::move(inputs);
	outputs_ = std::move(outputs);
	monitors_ = std::move(monitors);
	if (changed) {
		host_log::info("audio: devices %zu input / %zu output / %zu monitoring (names not logged)", inputs_.size(),
			       outputs_.size(), monitors_.size());
		if (emit_changes)
			emit_audio_list(); // device status of the channels may change with the lists
	}
}

void EngineController::emit_audio_list()
{
	OBSDataAutoRelease d = audio_json();
	emit_("audio.devicesChanged", d);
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
	sync_studio_view(); // studio mode of the collection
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
	replay_.remove_now("REPLAY");
	encoders_.release_all(); // encoders belong to the old video pipeline
	canvases_.clear();
	clear_content();
	const bool video_changed = !(content.video == video_);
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
	set_audio(content.audio); // global channels were released with the content
	for (const auto &d : content.outputs)
		streams_.add(d);
	output_blocked_ = content.output_blocked;
	add_recording_sessions(content.recording);
	recording_pattern_ = content.recording_pattern;
	Remuxer::remove_leftovers(recording_folder());
	seen_.clear();
	for (const auto &id : streams_.ids())
		seen_[id] = {};
	seen_["REC"] = {};
	if (!built && error.empty())
		error = "the scene collection could not be loaded";
	host_log::info("engine: profile applied (%zu output(s), video %ux%u@%u/%u)%s", content.outputs.size(),
		       video_.base_width, video_.base_height, video_.fps, video_.fps_den, error.empty() ? "" : " with errors");
	OBSDataAutoRelease d = obs_data_create();
	emit_("engine.ready", d); // the UI reloads the whole engine state
	return error.empty();
}

// A 10-bit or HDR picture cannot go into an H.264 encoder (ADV-03): say so before anything starts.
bool EngineController::color_blocked(const Destination &d) const
{
	return video_rules::needs_high_depth_encoder(video_.color_format, video_.color_space) &&
	       encoder_options::is_h264(d.profile.video_kind);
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
	if ((replay_.has("REPLAY") && !replay_.settled("REPLAY")) ||
	    (recording_.has("REC") && !recording_.remove_now("REC"))) {
		error = "recording is running: stop it first";
		return false;
	}
	replay_.remove_now("REPLAY");
	add_recording_sessions(d);
	recording_pattern_ = pattern;
	seen_["REC"] = {};
	seen_["REPLAY"] = {};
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
	// Saved with the user's own mute, not the one a push key holds right now.
	std::vector<std::pair<obs_source_t *, bool>> held;
	for (const auto &[id, push] : push_)
		if (obs_source_t *source = GlobalAudio::is_channel_id(id) ? nullptr : mixer_.source(id)) {
			held.emplace_back(source, obs_source_muted(source));
			obs_source_set_muted(source, push.user);
		}
	obs_data_t *saved = scenes_.save([this](const std::string &v) { return unresolve_path(v); });
	for (const auto &[source, muted] : held)
		obs_source_set_muted(source, muted);
	return saved;
}

// Shortcuts and controllers pass "undo": false: what they toggle is not an editing step (OBS keeps
// its undo list to what is changed in its windows).
static bool undoable(obs_data_t *params)
{
	return !obs_data_has_user_value(params, "undo") || obs_data_get_bool(params, "undo");
}

bool EngineController::mutates_collection(const std::string &cmd)
{
	static const char *const kCmds[] = {"scene.select",     "source.setVisible", "audio.setVolume",   "audio.setMuted",
					    "scene.create",     "scene.remove",      "scene.rename",      "scene.duplicate",
					    "scene.createPortrait", "scene.linkPortrait",
					    "scene.move",       "source.create",     "source.addExisting", "source.addFiles", "source.remove", "source.removeMany", "source.moveMany", "scene.setTransition",
					    "source.rename",    "source.duplicate",  "source.setLocked",  "source.move",
					    "source.group",     "source.ungroup",    "source.moveToGroup", "source.removeFromGroup",
					    "source.setBlend",  "source.setDeinterlace", "source.setItemExtras", "source.paste",      "source.pasteTransform", "source.pasteFilters",
					    "source.setProperties", "source.relinkFile", "source.relinkFolder", "source.setTransform", "source.transformAction",
					    "editor.undo",      "editor.redo",       "audio.setAdvanced", "filter.add",
					    "filter.remove",    "filter.update",     "transition.set",
					    "studio.set",       "studio.setPreview", "studio.transition",
					    "transition.setProperties",
					    "transition.add",   "transition.rename", "transition.remove", "transition.setQuick", "studio.tbar"};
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
		obs_data_set_string(v, "colorFormat", video_.color_format.c_str());
		obs_data_set_string(v, "colorSpace", video_.color_space.c_str());
		obs_data_set_string(v, "colorRange", video_.color_range.c_str());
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
		if (s.portrait)
			obs_data_set_bool(it, "portrait", true);
		if (!s.portrait_id.empty())
			obs_data_set_string(it, "portraitSceneId", s.portrait_id.c_str());
		std::string type;
		uint32_t ms = 0;
		scenes_.scene_transition(s.id, type, ms);
		if (!type.empty()) {
			obs_data_set_string(it, "transition", type.c_str());
			obs_data_set_int(it, "transitionMs", ms);
		}
		list.emplace_back(it);
	}
	set_array(d, "scenes", list);
	obs_data_set_string(d, "editPortraitSceneId", scenes_.portrait_edit_id().c_str());
	obs_data_set_string(d, "currentSceneId", scenes_.on_air_scene_id().c_str());
	OBSDataAutoRelease studio = studio_json();
	obs_data_set_obj(d, "studio", studio);
	// Phase 5.5: a running transition and the scene waiting for its end.
	obs_data_set_bool(d, "transitioning", scenes_.transitioning());
	obs_data_set_string(d, "pendingSceneId", scenes_.pending_scene().c_str());
	return d;
}

// ---------------------------------------------------------------- studio mode (Phase 6.1, D-72)

obs_data_t *EngineController::studio_json() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_bool(d, "enabled", scenes_.studio());
	obs_data_set_string(d, "previewSceneId", scenes_.preview_scene_id().c_str());
	obs_data_set_string(d, "programSceneId", scenes_.on_air_scene_id().c_str());
	obs_data_set_bool(d, "swap", scenes_.swap_after_transition());
	// Edits of the Preview scene's items reach Program (Preview is Program or nested in it).
	obs_data_set_bool(d, "live", scenes_.preview_is_live());
	obs_data_set_double(d, "tbar", scenes_.tbar_value());
	obs_data_set_bool(d, "duplicate", scenes_.duplicate_scenes());
	obs_data_set_bool(d, "duplicateSources", scenes_.duplicate_sources());
	obs_data_set_bool(d, "vertical", scenes_.vertical_layout());
	// Inputs both scenes show: their properties, filters and audio are one object.
	const std::vector<std::string> shared = scenes_.shared_with_program();
	obs_data_set_int(d, "sharedCount", static_cast<long long>(shared.size()));
	std::vector<OBSDataAutoRelease> list;
	for (size_t i = 0; i < shared.size() && i < 10; ++i) {
		obs_data_t *n = obs_data_create();
		obs_data_set_string(n, "name", shared[i].c_str());
		list.emplace_back(n);
	}
	set_array(d, "shared", list);
	return d;
}

void EngineController::sync_studio_view()
{
	if (!view_fn_)
		return;
	if (!filter_preview_.empty()) {
		if (obs_source_t *solo = scenes_.source(filter_preview_)) {
			// Studio mode keeps Program in view beside the source.
			view_fn_(scenes_.studio(), solo, true, filter_preview_inset_, scenes_.vertical_layout());
			return;
		}
		set_filter_preview({}, 0); // the source is gone
		return;
	}
	// Editing a portrait scene takes the whole preview, studio mode or not.
	if (!scenes_.portrait_edit_id().empty()) {
		view_fn_(false, scenes_.source(scenes_.portrait_edit_id()), true, -1, false); // -1: with the editing overlay
		return;
	}
	obs_source_t *preview = scenes_.studio() ? scenes_.source(scenes_.preview_scene_id()) : nullptr;
	view_fn_(scenes_.studio(), preview, false, 0, scenes_.vertical_layout());
}

void EngineController::set_filter_preview(const std::string &id, int inset)
{
	obs_source_t *next = id.empty() ? nullptr : scenes_.source(id);
	if (filter_preview_source_) {
		obs_source_dec_showing(filter_preview_source_);
		filter_preview_source_ = nullptr;
	}
	filter_preview_.clear();
	if (next && (obs_source_get_output_flags(next) & OBS_SOURCE_VIDEO)) {
		filter_preview_ = id;
		filter_preview_inset_ = inset;
		filter_preview_source_ = next; // shown although its scene may not be on the air
		obs_source_inc_showing(next);
	}
	sync_studio_view();
}

bool EngineController::handle_studio_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	CatalogError ce;
	if (c == "studio.get") {
		result = studio_json();
		return true;
	}
	if (c == "studio.set") {
		const bool has_enabled = obs_data_has_user_value(p, "enabled"), has_swap = obs_data_has_user_value(p, "swap");
		const bool has_option = obs_data_has_user_value(p, "duplicate") || obs_data_has_user_value(p, "duplicateSources") ||
					obs_data_has_user_value(p, "vertical");
		if (!has_enabled && !has_swap && !has_option) {
			err = {"invalid_params", "enabled or swap required"};
			return false;
		}
		bool enabled = scenes_.studio(), swap = scenes_.swap_after_transition();
		if ((has_enabled && !protocol::get_bool(p, "enabled", enabled, err)) || (has_swap && !protocol::get_bool(p, "swap", swap, err)))
			return false;
		// Switching the mode changes what the editor and the preview show, never what the outputs and the
		// recording get (they read the Program canvas), so it is allowed while on air.
		scenes_.set_swap_after_transition(swap);
		bool duplicate = scenes_.duplicate_scenes(), copies = scenes_.duplicate_sources(), vertical = scenes_.vertical_layout();
		if ((obs_data_has_user_value(p, "duplicate") && !protocol::get_bool(p, "duplicate", duplicate, err)) ||
		    (obs_data_has_user_value(p, "duplicateSources") && !protocol::get_bool(p, "duplicateSources", copies, err)) ||
		    (obs_data_has_user_value(p, "vertical") && !protocol::get_bool(p, "vertical", vertical, err)))
			return false;
		scenes_.set_studio_options(duplicate, copies, vertical);
		if (!scenes_.set_studio(enabled)) {
			err = {"rejected", "studio mode could not be turned on"};
			return false;
		}
	} else if (c == "studio.setPreview") {
		std::string id;
		if (!protocol::get_string(p, "sceneId", id, err))
			return false;
		if (!scenes_.set_preview(id, ce)) {
			err = {ce.code, ce.message};
			return false;
		}
	} else if (c == "studio.tbar") {
		double value = 0;
		if (!protocol::get_number(p, "value", value, err))
			return false;
		if (!scenes_.tbar(value, obs_data_get_bool(p, "release"), ce)) {
			err = {ce.code, ce.message};
			return false;
		}
		result = studio_json();
		// While the bar moves only its own start and end change the scene list.
		const bool used = scenes_.tbar_value() >= 0;
		if (used != tbar_used_ || obs_data_get_bool(p, "release"))
			emit_scene_changed();
		tbar_used_ = used;
		return true;
	} else if (c == "studio.transition") {
		if (obs_data_has_user_value(p, "type")) {
			std::string type;
			int64_t ms = 0;
			if (!protocol::get_string(p, "type", type, err, 64) || !protocol::get_int(p, "durationMs", ms, err))
				return false;
			if (!scenes_.set_next_transition(type, static_cast<uint32_t>(std::clamp<int64_t>(ms, 0, 1000000)), ce)) {
				err = {ce.code, ce.message};
				return false;
			}
		}
		const bool moved = scenes_.transition_to_preview(ce);
		if (!moved) {
			scenes_.clear_next_transition();
			err = {ce.code, ce.message};
			return false;
		}
	} else {
		err = {"unknown_command", "not handled by the engine: " + c};
		return false;
	}
	result = studio_json();
	emit_scene_changed(); // scenes + studio + the edit scene's items (read back from libobs)
	return true;
}

obs_data_t *EngineController::transition_json() const
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "type", scenes_.transition_type().c_str());
	obs_data_set_int(d, "durationMs", scenes_.transition_duration());
	obs_data_set_int(d, "minDurationMs", SceneCatalog::kMinDurationMs);
	obs_data_set_int(d, "maxDurationMs", SceneCatalog::kMaxDurationMs);
	std::vector<OBSDataAutoRelease> types;
	for (const auto &t : SceneCatalog::transition_types()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", t.id.c_str());
		obs_data_set_string(it, "name", t.name.c_str());
		obs_data_set_bool(it, "fixed", t.fixed);
		obs_data_set_bool(it, "available", t.available);
		types.emplace_back(it);
	}
	set_array(d, "types", types);
	std::vector<OBSDataAutoRelease> extra, quick;
	for (const auto &i : scenes_.transition_instances()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", i.key.c_str());
		obs_data_set_string(it, "name", i.name.c_str());
		obs_data_set_string(it, "type", SceneCatalog::type_of(i.key).c_str());
		extra.emplace_back(it);
	}
	for (const auto &q : scenes_.quick_transitions()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "type", q.type.c_str());
		obs_data_set_int(it, "durationMs", q.duration_ms);
		quick.emplace_back(it);
	}
	set_array(d, "instances", extra);
	set_array(d, "quick", quick);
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
	obs_data_set_bool(it, "isGroup", i.is_group);
	obs_data_set_string(it, "blendMode", i.blend_mode.c_str());
	obs_data_set_string(it, "blendMethod", i.blend_method.c_str());
	obs_data_set_string(it, "scaleFilter", i.scale_filter.c_str());
	if (!i.deinterlace_mode.empty()) {
		obs_data_set_string(it, "deinterlaceMode", i.deinterlace_mode.c_str());
		obs_data_set_string(it, "deinterlaceFieldOrder", i.deinterlace_order.c_str());
	}
	obs_data_set_string(it, "showTransition", i.show_transition.c_str());
	obs_data_set_string(it, "hideTransition", i.hide_transition.c_str());
	obs_data_set_int(it, "transitionMs", i.transition_ms);
	obs_data_set_string(it, "color", i.color.c_str());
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
	for (const auto &i : scenes_.items(scene_id)) {
		list.emplace_back(item_json(i));
		if (i.is_group) { // a group's own items travel with it (groups do not nest)
			std::vector<OBSDataAutoRelease> children;
			for (const auto &child : scenes_.items(i.source_id))
				children.emplace_back(item_json(child));
			set_array(list.back(), "children", children);
		}
	}
	obs_data_set_bool(d, "canPaste", scenes_.has_copied_item());
	set_array(d, "items", list);
	return d;
}

obs_data_t *EngineController::channel_json(const AudioChannelInfo &c) const
{
	obs_data_t *it = obs_data_create();
	obs_data_set_string(it, "id", c.id.c_str());
	obs_data_set_string(it, "name", c.name.c_str());
	obs_data_set_string(it, "role", c.role.c_str());
	obs_data_set_string(it, "sourceType", c.source_type.c_str());
	obs_data_set_double(it, "volumeDb", std::isfinite(c.volume_db) ? c.volume_db : -96.0);
	obs_data_set_double(it, "volumeMul", c.volume_mul);
	obs_data_set_bool(it, "muted", c.muted);
	obs_data_set_bool(it, "active", c.active);
	OBSDataAutoRelease adv = audio_source::to_json(c.advanced);
	for (const char *k : {"monitoring", "mono"})
		obs_data_set_bool(it, k, obs_data_get_bool(adv, k));
	obs_data_set_double(it, "balance", obs_data_get_double(adv, "balance"));
	obs_data_set_int(it, "syncOffsetMs", obs_data_get_int(adv, "syncOffsetMs"));
	OBSDataArrayAutoRelease tracks = obs_data_get_array(adv, "tracks");
	obs_data_set_array(it, "tracks", tracks);
	obs_data_set_int(it, "filters", static_cast<long long>(c.filters));
	// Device of a WASAPI source: configured id, its name now, and whether
	// Windows has it (status from the last device list, refreshed every 3 s).
	if (!c.device_id.empty()) {
		const bool input = c.source_type == audio_source::kInputType;
		const auto &list = input ? inputs_ : outputs_;
		std::string name, status = "not_found";
		for (const auto &d : list)
			if (d.id == c.device_id) {
				name = d.name;
				status = "ok";
			}
		OBSDataAutoRelease dev = obs_data_create();
		obs_data_set_string(dev, "id", c.device_id.c_str());
		obs_data_set_string(dev, "name", name.c_str());
		obs_data_set_string(dev, "status", status.c_str());
		obs_data_set_obj(it, "device", dev);
	}
	return it;
}

obs_data_t *EngineController::devices_json() const
{
	obs_data_t *d = obs_data_create();
	const auto put = [&](const char *key, const std::vector<audio_source::Device> &list) {
		std::vector<OBSDataAutoRelease> items;
		for (const auto &dev : list) {
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "id", dev.id.c_str());
			obs_data_set_string(it, "name", dev.name.c_str());
			items.emplace_back(it);
		}
		set_array(d, key, items);
	};
	put("inputs", inputs_);
	put("outputs", outputs_);
	put("monitoring", monitors_);
	obs_data_set_bool(d, "processCapture", audio_source::process_capture_available());
	obs_data_set_bool(d, "monitoringAvailable", obs_audio_monitoring_available());
	return d;
}

obs_data_t *EngineController::audio_json() const
{
	obs_data_t *d = obs_data_create();
	std::vector<OBSDataAutoRelease> list;
	for (const auto &c : mixer_.channels())
		list.emplace_back(channel_json(c));
	set_array(d, "channels", list);
	// Global devices of the audio preset (Phase 5.4; "disabled" = nothing opened).
	OBSDataAutoRelease g = obs_data_create();
	for (const auto &slot : GlobalAudio::slots())
		obs_data_set_string(g, slot.name, global_.device(slot.name).c_str());
	obs_data_set_obj(d, "global", g);
	const char *mon = nullptr;
	obs_get_audio_monitoring_device(nullptr, &mon);
	obs_data_set_string(d, "monitoringDevice", mon ? mon : "default");
	OBSDataAutoRelease dev = devices_json();
	obs_data_set_obj(d, "devices", dev);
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
	obs_data_set_int(o, "reconnectAttempt", st.reconnect_attempt); // Phase 13
	obs_data_set_int(o, "retryMax", st.retry_max);
	obs_data_set_int(o, "stopCode", st.stop_code);
	obs_data_set_string(o, "errorKind", st.error_kind.c_str());
	obs_data_set_string(o, "videoEncoder", st.video_encoder.c_str());
	// Shared = more than one destination uses the encoder right now.
	obs_data_set_bool(o, "videoShared", s.video_encoder() && encoders_.users_of(s.video_encoder()) > 1);
	obs_data_set_bool(o, "audioShared", s.audio_encoder() && encoders_.users_of(s.audio_encoder()) > 1);
	const auto &d = s.destination();
	if (d.kind == "replay") {
		obs_data_set_int(o, "seconds", d.replay_seconds);
		obs_data_set_string(o, "lastReplay", s.last_replay().c_str());
		obs_data_set_int(o, "saved", static_cast<long long>(s.replays_saved()));
	} else if (d.kind == "record") {
		obs_data_set_bool(o, "paused", s.paused());
		obs_data_set_bool(o, "canPause", s.can_pause());
		obs_data_set_bool(o, "split", d.split);
		obs_data_set_int(o, "fileCount", static_cast<long long>(s.files().size()));
		obs_data_set_string(o, "path", d.record_path.c_str());
		obs_data_set_string(o, "format", d.record_format.c_str());
		obs_data_set_string(o, "folder", recording_folder().c_str());
		obs_data_set_int(o, "audioTracks", static_cast<long long>(1 + d.extra_audio_tracks.size()));
		const auto &p = d.profile;
		std::ostringstream desc;
		desc << p.width << "x" << p.height << " " << (video_.rounded_fps() / std::max(1u, p.fps_divisor)) << "fps ";
		if (p.rate_control == "lossless")
			desc << "lossless";
		else if (p.rate_control == "cqp")
			desc << "CQ " << p.cq_level;
		else
			desc << p.video_bitrate_kbps << "kbps";
		obs_data_set_string(o, "profile", desc.str().c_str());
		const char *enc = obs_encoder_get_display_name(EncoderManager::video_encoder_id(p.video_kind));
		obs_data_set_string(o, "encoderName", enc ? enc : p.video_kind.c_str());
	} else {
		obs_data_set_string(o, "server", server_label(d.server).c_str());
		obs_data_set_int(o, "delaySec", d.delay_sec);
		const auto &p = d.profile;
		std::ostringstream desc;
		desc << p.width << "x" << p.height << " " << (video_.rounded_fps() / std::max(1u, p.fps_divisor)) << "fps ";
		if (p.rate_control == "cqp" || p.rate_control == "cqvbr")
			desc << "CQ " << p.cq_level;
		else
			desc << p.video_bitrate_kbps << "kbps";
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
	if (auto *replay = replay_.session("REPLAY")) {
		OBSDataAutoRelease r = output_json(*replay, advance_rate);
		obs_data_set_obj(d, "replay", r);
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
	OBSDataAutoRelease tr = transition_json();
	obs_data_set_obj(d, "transition", tr);
	OBSDataAutoRelease so = sources_json(scenes_.edit_scene_id());
	obs_data_set_obj(d, "sources", so);
	OBSDataAutoRelease au = audio_json();
	obs_data_set_obj(d, "audio", au);
	OBSDataAutoRelease out = self->outputs_json(false);
	obs_data_set_obj(d, "outputs", out);
	OBSDataAutoRelease caps = obs_data_create();
	obs_data_set_bool(caps, "browserSource", has_browser_);
	obs_data_set_string(caps, "browserBlockError", browser_block_error_.c_str());
	obs_data_set_bool(caps, "qtApplication", config_.qt_app);
	obs_data_set_string(caps, "videoEncoder", video_encoder_label().c_str());
	// Phase 5.4: encoders this runtime registered (NVENC registers only what the GPU can encode).
	std::vector<OBSDataAutoRelease> encs;
	for (const char *kind : {"nvenc", "hevc", "av1", "x264", "qsv", "qsv_hevc", "qsv_av1", "amf", "amf_hevc", "amf_av1", "svt_av1", "aom_av1"}) {
		const char *id = EncoderManager::video_encoder_id(kind);
		const char *name = obs_encoder_get_display_name(id);
		if (!name)
			continue;
		obs_data_t *e = obs_data_create();
		obs_data_set_string(e, "kind", kind);
		obs_data_set_string(e, "id", id);
		obs_data_set_string(e, "name", name);
		encs.emplace_back(e);
	}
	set_array(caps, "videoEncoders", encs);
	obs_data_set_obj(d, "capabilities", caps);
	OBSDataAutoRelease ed = editor_.state_json();
	obs_data_set_obj(d, "editor", ed);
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
		if (!scenes_.is_portrait(id)) {
			CatalogError ce;
			scenes_.edit_portrait({}, ce);
			sync_studio_view();
		}
		if (scenes_.studio()) {
			// Studio mode (Phase 6.1): a scene chosen in the list is prepared in Preview;
			// Program changes only through studio.transition.
			CatalogError ce;
			if (!scenes_.set_preview(id, ce)) {
				err = {ce.code, ce.message};
				return false;
			}
			result = obs_data_create();
			emit_scene_changed();
			return true;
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
		std::string scene = scenes_.edit_scene_id();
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
		SceneItemInfo was;
		const bool had = scenes_.item(scene, item, was);
		if (!scenes_.set_item_visible(scene, item, visible)) {
			err = {"not_found", "no such scene item"};
			return false;
		}
		if (had && undoable(p))
			editor_.record_visible(scene, item, was.visible, visible);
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
		const OBSDataAutoRelease before = audio_state(id);
		if (c == "audio.setVolume") {
			double db = 0;
			if (!protocol::get_number(p, "volumeDb", db, err))
				return false;
			if (db > 26.0 || db < -96.0) {
				err = {"invalid_params", "volumeDb must be between -96 and 26"};
				return false;
			}
			ok = mixer_.set_volume_db(id, static_cast<float>(db));
		} else {
			bool muted = false;
			if (!protocol::get_bool(p, "muted", muted, err))
				return false;
			const auto pushed = push_.find(id);
			if (pushed != push_.end()) // the key's mute stays on top
				pushed->second.user = muted, muted = muted || pushed->second.key;
			ok = mixer_.set_muted(id, muted);
		}
		if (!ok) {
			err = {"not_found", "no such audio channel"};
			return false;
		}
		if (undoable(p))
			record_audio(id, c == "audio.setVolume" ? "audioVolume" : "audioMute", before);
		result = obs_data_create();
		emit_audio_changed(id);
		return true;
	}
	if (c == "recording.start") {
		auto_recording_ = false; // started by hand: automation no longer stops it
		return start_recording(result, err);
	}
	if (c == "recording.pause" || c == "recording.resume" || c == "recording.split" || c == "recording.addChapter" || c == "recording.remux" ||
	    c == "replay.start" || c == "replay.stop" || c == "replay.save")
		return handle_recording_control(req, result, err);
	if (c == "recording.check") {
		std::string folder = recording_folder();
		if (obs_data_has_user_value(p, "folder") && !protocol::get_string(p, "folder", folder, err, 1024))
			return false;
		result = check_folder(folder);
		obs_data_set_bool(result, "isDefault", folder == config_.recordings_dir);
		obs_data_set_string(result, "defaultFolder", config_.recordings_dir.c_str());
		return true;
	}
	if (c == "recording.list" || c == "recording.open" || c == "recording.reveal" || c == "recording.openFolder")
		return handle_recording_files(req, result, err);
	if (c == "audio.devices" || c == "audio.setAdvanced")
		return handle_audio_command(req, result, err);
	if (c.rfind("filter.", 0) == 0 && c != "filter.preview") // one source alone in the preview: below
		return handle_filter_command(req, result, err);
	if (c == "filter.preview") {
		int64_t inset = 0;
		if (obs_data_has_user_value(p, "inset") && !protocol::get_int(p, "inset", inset, err))
			return false;
		set_filter_preview(obs_data_get_string(p, "sourceId"), static_cast<int>(std::clamp<int64_t>(inset, 0, 4000)));
		result = obs_data_create();
		obs_data_set_bool(result, "active", !filter_preview_.empty());
		return true;
	}
	if (c == "transition.list") {
		result = transition_json();
		return true;
	}
	if (c == "transition.add" || c == "transition.rename" || c == "transition.remove" || c == "transition.setQuick") {
		CatalogError ce;
		bool ok = false;
		std::string type, key, name;
		if (c == "transition.add") {
			if (!protocol::get_string(p, "type", type, err, 64) || !protocol::get_string(p, "name", name, err, 256))
				return false;
			ok = scenes_.add_transition(type, name, key, ce);
		} else if (c == "transition.rename") {
			if (!protocol::get_string(p, "id", key, err, 64) || !protocol::get_string(p, "name", name, err, 256))
				return false;
			ok = scenes_.rename_transition(key, name, ce);
		} else if (c == "transition.remove") {
			if (!protocol::get_string(p, "id", key, err, 64))
				return false;
			ok = scenes_.remove_transition(key, ce);
		} else {
			OBSDataArrayAutoRelease list = obs_data_get_array(p, "items");
			std::vector<SceneCatalog::QuickTransition> quick;
			for (size_t i = 0; i < obs_data_array_count(list) && i < 16; ++i) {
				OBSDataAutoRelease one = obs_data_array_item(list, i);
				quick.push_back({obs_data_get_string(one, "type"),
						 static_cast<uint32_t>(std::clamp<long long>(obs_data_get_int(one, "durationMs"), 0, 1000000))});
			}
			ok = scenes_.set_quick_transitions(std::move(quick), ce);
		}
		if (!ok) {
			err = {ce.code, ce.message};
			return false;
		}
		result = transition_json();
		if (c == "transition.add")
			obs_data_set_string(result, "added", key.c_str());
		OBSDataAutoRelease ev = transition_json();
		emit_("transition.changed", ev);
		if (c == "transition.remove")
			emit_scene_changed(); // scenes that used it
		return true;
	}
	if (c == "encoder.getProperties") {
		std::string kind;
		if (!protocol::get_string(req.params, "encoder", kind, err, 32))
			return false;
		if (!encoder_options::registered(kind)) {
			err = {"invalid_params", "encoder_unavailable|" + kind};
			return false;
		}
		const std::string rc = obs_data_has_user_value(req.params, "rateControl") ? obs_data_get_string(req.params, "rateControl") : "cbr";
		OBSDataAutoRelease chosen = obs_data_get_obj(req.params, "settings");
		result = encoder_options::describe(kind, rc, chosen);
		return true;
	}
	if (c == "transition.getProperties" || c == "transition.setProperties") {
		obs_source_t *t = scenes_.transition_source();
		if (!t) {
			err = {"rejected", "not_ready|"};
			return false;
		}
		if (c == "transition.setProperties") {
			if (scenes_.transition_running()) {
				err = {"rejected", "transitioning|"};
				return false;
			}
			OBSDataAutoRelease changes;
			if (!protocol::get_object(p, "settings", changes, err) ||
			    !source_properties::apply(t, changes, err.code, err.message))
				return false;
			scenes_.settle_transition();
		}
		result = source_properties::describe(t);
		obs_data_set_string(result, "sourceId", "");
		const char *display = obs_source_get_display_name(obs_source_get_id(t));
		obs_data_set_string(result, "name", display ? display : obs_source_get_id(t));
		obs_data_set_string(result, "type", obs_source_get_id(t));
		return true;
	}
	if (c == "source.media" || c == "source.mediaControl")
		return handle_media_command(req, result, err);
	if (c == "transition.set") {
		std::string type = scenes_.transition_type();
		int64_t ms = scenes_.transition_duration();
		if ((obs_data_has_user_value(p, "type") && !protocol::get_string(p, "type", type, err, 64)) ||
		    (obs_data_has_user_value(p, "durationMs") && !protocol::get_int(p, "durationMs", ms, err)))
			return false;
		if (ms < SceneCatalog::kMinDurationMs || ms > SceneCatalog::kMaxDurationMs) {
			err = {"invalid_params", "invalid|durationMs"};
			return false;
		}
		CatalogError ce;
		if (!scenes_.set_transition(type, static_cast<uint32_t>(ms), ce)) {
			err = {ce.code, ce.message};
			return false;
		}
		result = transition_json();
		OBSDataAutoRelease ev = transition_json();
		emit_("transition.changed", ev);
		return true;
	}
	if (c == "recording.stop") {
		auto_recording_ = false;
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
		if (c == "output.start" && color_blocked(s->destination())) {
			err = {"rejected", "hdr_codec|" + s->destination().name};
			return false;
		}
		const bool ok = c == "output.start" ? streams_.start(id) : streams_.stop(id);
		if (!ok) {
			// Idle/Failed with the worker still releasing the last session: say so.
			const bool finishing = c == "output.start" && !s->settled() &&
					       (s->state() == SessionState::Idle || s->state() == SessionState::Failed);
			err = {"rejected", finishing ? std::string("out_busy|") : std::string("output is ") + state_name(s->state())};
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
		// Included channels that could not start: without their names a press of the button does nothing
		// that can be seen (a missing key, for one).
		OBSDataArrayAutoRelease not_started = obs_data_array_create();
		int included = 0;
		for (const auto &id : streams_.ids()) {
			OutputSession *s = streams_.session(id);
			const bool enabled = s && s->destination().enabled;
			const bool idle = s && (s->state() == SessionState::Idle || s->state() == SessionState::Failed);
			const bool eligible = enabled && !output_blocked_.count(id) && !color_blocked(s->destination());
			const bool started = eligible && streams_.start(id);
			obs_data_set_bool(per, id.c_str(), started);
			included += enabled ? 1 : 0;
			if (enabled && idle && !started) {
				OBSDataAutoRelease n = obs_data_create();
				obs_data_set_string(n, "name", s->destination().name.c_str());
				obs_data_array_push_back(not_started, n);
			}
		}
		obs_data_set_obj(result, "requested", per);
		obs_data_set_array(result, "notStarted", not_started);
		obs_data_set_bool(result, "noneIncluded", !streams_.ids().empty() && included == 0);
		emit_state_changes();
		return true;
	}
	if (c == "output.stopAll") {
		streams_.stop_all();
		result = obs_data_create();
		emit_state_changes();
		return true;
	}
	if (c.rfind("studio.", 0) == 0)
		return handle_studio_command(req, result, err);
	if (SceneEditor::owns(c)) // Phase 5.3: editor and item transform commands
		return editor_.handle(req, result, err);
	if (c.rfind("scene.", 0) == 0 || c.rfind("source.", 0) == 0)
		return handle_scene_command(req, result, err);
	err = {"unknown_command", "not handled by the engine: " + c};
	return false;
}

// Phase 5.2: scene and source management. Every change is read back from
// libobs and announced with scene.changed (scenes + program scene items).
// WP2: playback of sources that can be controlled (media files, slideshow).
bool EngineController::handle_media_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	std::string id;
	if (!protocol::get_string(req.params, "sourceId", id, err))
		return false;
	obs_source_t *src = audio_target(id);
	if (!src) {
		err = {"not_found", "not_found|source"};
		return false;
	}
	const bool controllable = (obs_source_get_output_flags(src) & OBS_SOURCE_CONTROLLABLE_MEDIA) != 0;
	if (req.cmd == "source.mediaControl") {
		std::string action;
		if (!protocol::get_string(req.params, "action", action, err, 16))
			return false;
		if (!controllable) {
			err = {"rejected", "not_applicable|"};
			return false;
		}
		const obs_media_state state = obs_source_media_get_state(src);
		if (action == "playPause") {
			if (state == OBS_MEDIA_STATE_PLAYING || state == OBS_MEDIA_STATE_PAUSED)
				obs_source_media_play_pause(src, state == OBS_MEDIA_STATE_PLAYING);
			else
				obs_source_media_restart(src);
		} else if (action == "restart") {
			obs_source_media_restart(src);
		} else if (action == "stop") {
			obs_source_media_stop(src);
		} else if (action == "next") {
			obs_source_media_next(src);
		} else if (action == "previous") {
			obs_source_media_previous(src);
		} else if (action == "seek") {
			long long ms = 0;
			if (!protocol::get_int(req.params, "timeMs", ms, err) || ms < 0) {
				err = {"invalid_params", "invalid|timeMs"};
				return false;
			}
			obs_source_media_set_time(src, ms);
		} else {
			err = {"invalid_params", "invalid|action"};
			return false;
		}
	}
	// libobs applies a media action on the next video tick: the state here may still be the previous one.
	static const char *const kStates[] = {"none", "playing", "opening", "buffering", "paused", "stopped", "ended", "error"};
	const int state = controllable ? static_cast<int>(obs_source_media_get_state(src)) : 0;
	result = obs_data_create();
	obs_data_set_bool(result, "controllable", controllable);
	obs_data_set_string(result, "state", state >= 0 && state < 8 ? kStates[state] : "none");
	obs_data_set_int(result, "timeMs", controllable ? obs_source_media_get_time(src) : 0);
	obs_data_set_int(result, "durationMs", controllable ? obs_source_media_get_duration(src) : 0);
	return true;
}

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
	if (c == "scene.remove" || c == "scene.removeMany") {
		std::vector<std::string> ids;
		if (c == "scene.remove") {
			if (!need_scene())
				return false;
			ids.push_back(scene);
		} else {
			OBSDataArrayAutoRelease list = obs_data_get_array(p, "sceneIds");
			for (size_t i = 0; i < obs_data_array_count(list) && i < SceneCatalog::kMaxScenes; ++i) {
				OBSDataAutoRelease one = obs_data_array_item(list, i);
				ids.emplace_back(obs_data_get_string(one, "sceneId"));
			}
			if (ids.empty()) {
				err = {"invalid_params", "invalid|sceneIds"};
				return false;
			}
		}
		// A scene another selected scene shows becomes removable once that one is gone: go round again.
		std::vector<std::pair<std::string, OBSData>> taken;
		for (bool progress = true; progress;) {
			progress = false;
			for (auto it = ids.begin(); it != ids.end();) {
				OBSDataAutoRelease before = scenes_.scene_snapshot(*it);
				std::vector<std::string> gone;
				if (scenes_.remove_scene(*it, gone, ce)) {
					removed(gone);
					if (before)
						taken.emplace_back(*it, OBSData(before.Get()));
					it = ids.erase(it);
					progress = true;
				} else {
					++it;
				}
			}
		}
		if (taken.empty())
			return failed();
		obs_data_t *r = obs_data_create();
		obs_data_set_int(r, "removed", static_cast<long long>(taken.size()));
		obs_data_set_int(r, "kept", static_cast<long long>(ids.size()));
		editor_.record_scene_remove(std::move(taken));
		return done(r);
	}
	if (c == "scene.rename" || c == "source.rename") {
		const char *key = c == "scene.rename" ? "sceneId" : "sourceId";
		if (!protocol::get_string(p, key, source, err) || !protocol::get_string(p, "name", name, err, kName))
			return false;
		if (c == "scene.rename" && !scenes_.has_scene(source)) {
			err = {"not_found", "not_found|scene"};
			return false;
		}
		obs_source_t *target = scenes_.source(source);
		const std::string was = target ? obs_source_get_name(target) : "";
		if (!scenes_.rename(source, name, ce))
			return failed();
		if ((target = scenes_.source(source)) != nullptr)
			editor_.record_rename(source, was, obs_source_get_name(target));
		return done();
	}
	if (c == "scene.createPortrait") {
		if (!need_scene() || !protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		if (!scenes_.create_portrait(scene, name, id, ce))
			return failed();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sceneId", id.c_str());
		return done(r);
	}
	if (c == "scene.linkPortrait") {
		if (!need_scene())
			return false;
		if (!scenes_.link_portrait(scene, obs_data_get_string(p, "portraitSceneId"), ce))
			return failed();
		return done();
	}
	if (c == "scene.editPortrait") {
		if (!scenes_.edit_portrait(obs_data_get_string(p, "sceneId"), ce))
			return failed();
		return done();
	}
	if (c == "scene.setTransition") {
		std::string type;
		int64_t ms = 0;
		if (!need_scene() || (obs_data_has_user_value(p, "type") && !protocol::get_string(p, "type", type, err, 64)) ||
		    (!type.empty() && !protocol::get_int(p, "durationMs", ms, err)))
			return false;
		if (!scenes_.set_scene_transition(scene, type, static_cast<uint32_t>(std::clamp<int64_t>(ms, 0, 1000000)), ce))
			return failed();
		return done();
	}
	if (c == "scene.duplicate") {
		if (!need_scene() || !protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		if (!scenes_.duplicate_scene(scene, name, id, ce))
			return failed();
		{
			const OBSDataAutoRelease copy = scenes_.scene_snapshot(id);
			editor_.record_scene_add(id, OBSData(copy.Get()));
		}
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
		// Phase 5.4: audio capture sources get their target in the creation
		// settings, so the plugin never opens the Windows default device (or
		// any device) the user did not choose. A device id that Windows does
		// not list now is accepted (a device may be unplugged); the mixer shows
		// it as "not found" and the plugin retries.
		OBSDataAutoRelease initial;
		obs_data_t *apply_settings = settings;
		if (audio_source::is_device_type(type.c_str()) || type == audio_source::kProcessType) {
			const bool device = type != audio_source::kProcessType;
			OBSDataAutoRelease given = settings ? obs_data_create_from_json(obs_data_get_json(settings)) : obs_data_create();
			initial = obs_data_create();
			std::string value;
			const char *key = device ? "device_id" : "window";
			if (device || obs_data_has_user_value(given, key)) {
				protocol::Error pe;
				if (!protocol::get_string(given, key, value, pe, 1024) || (device && value.empty())) {
					err = {"invalid_params", std::string("invalid|") + key};
					return false;
				}
				for (unsigned char ch : value)
					if (ch < 0x20 || ch == 0x7F) {
						err = {"invalid_params", std::string("invalid|") + key};
						return false;
					}
				obs_data_set_string(initial, key, value.c_str());
			}
			if (device && obs_data_has_user_value(given, "use_device_timing"))
				obs_data_set_bool(initial, "use_device_timing", obs_data_get_bool(given, "use_device_timing"));
			if (!device && obs_data_has_user_value(given, "priority")) {
				const long long pr = obs_data_get_int(given, "priority");
				if (pr < 0 || pr > 2) {
					err = {"invalid_params", "invalid|priority"};
					return false;
				}
				obs_data_set_int(initial, "priority", pr);
			}
			apply_settings = nullptr; // everything is in `initial`
		}
		OBSDataAutoRelease before = scenes_.content(scene);
		if (!scenes_.create_input(scene, type, name, apply_settings, validate, id, item, ce, initial))
			return failed();
		record_content(scene, "sourceAdd", before.Get());
		sync_mixer();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sourceId", id.c_str());
		obs_data_set_int(r, "itemId", item);
		return done(r);
	}
	if (c == "source.addFiles") {
		// Files dropped onto the window (OBS adds them as image, media, text or browser sources). The files are only referenced.
		scene = obs_data_has_user_value(p, "sceneId") ? obs_data_get_string(p, "sceneId") : scenes_.edit_scene_id(); // dropped on the preview
		OBSDataArrayAutoRelease list = obs_data_get_array(p, "paths");
		const size_t count = std::min<size_t>(obs_data_array_count(list), 16);
		OBSDataAutoRelease before = scenes_.content(scene);
		std::vector<OBSDataAutoRelease> added;
		long long skipped = static_cast<long long>(obs_data_array_count(list) - count);
		for (size_t i = 0; i < count; ++i) {
			OBSDataAutoRelease one = obs_data_array_item(list, i);
			const std::filesystem::path file = std::filesystem::u8path(obs_data_get_string(one, "path"));
			std::string ext = file.extension().u8string().empty() ? "" : std::string(reinterpret_cast<const char *>(file.extension().u8string().c_str()));
			std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
			const auto is = [&](std::initializer_list<const char *> known) {
				return std::any_of(known.begin(), known.end(), [&](const char *k) { return ext == k; });
			};
			std::error_code ec;
			const std::string path = ustr(file);
			OBSDataAutoRelease settings = obs_data_create();
			const char *type = nullptr;
			if (!std::filesystem::is_regular_file(file, ec)) {
				++skipped;
				continue;
			}
			if (is({".png", ".jpg", ".jpeg", ".bmp", ".tga", ".gif", ".webp"})) {
				type = "image_source";
				obs_data_set_string(settings, "file", path.c_str());
			} else if (is({".mp4", ".mkv", ".mov", ".flv", ".ts", ".m2ts", ".webm", ".avi", ".mp3", ".aac", ".wav", ".flac", ".ogg", ".m4a"})) {
				type = "ffmpeg_source";
				obs_data_set_bool(settings, "is_local_file", true);
				obs_data_set_string(settings, "local_file", path.c_str());
			} else if (is({".txt"})) {
				type = "text_gdiplus";
				obs_data_set_bool(settings, "read_from_file", true);
				obs_data_set_string(settings, "file", path.c_str());
			} else if (is({".html", ".htm"})) {
				type = "browser_source";
				obs_data_set_bool(settings, "is_local_file", true);
				obs_data_set_string(settings, "local_file", path.c_str());
			}
			std::string id;
			int64_t new_item = 0;
			const std::string stem(reinterpret_cast<const char *>(file.stem().u8string().c_str()));
			std::string name_of = stem;
			while (name_of.size() > 60 || (!name_of.empty() && (name_of.back() & 0xC0) == 0x80))
				name_of.pop_back(); // the catalog allows 64 characters
			if (!type || !scenes_.create_input(scene, obs_get_latest_input_type_id(type), name_of.empty() ? "file" : name_of, nullptr, {}, id, new_item, ce, settings)) {
				++skipped;
				continue;
			}
			obs_data_t *r = obs_data_create();
			obs_data_set_string(r, "sourceId", id.c_str());
			obs_data_set_int(r, "itemId", new_item);
			added.emplace_back(r);
		}
		if (added.empty()) {
			err = {"rejected", "unsupported_file"};
			return false;
		}
		record_content(scene, "sourceAdd", before.Get());
		sync_mixer();
		obs_data_t *r = obs_data_create();
		set_array(r, "added", added);
		obs_data_set_int(r, "skipped", skipped);
		return done(r);
	}
	if (c == "source.addExisting") {
		if (!need_scene() || !protocol::get_string(p, "sourceId", source, err))
			return false;
		OBSDataAutoRelease before = scenes_.content(scene);
		if (!scenes_.add_existing(scene, source, item, ce))
			return failed();
		record_content(scene, "sourceAdd", before.Get());
		obs_data_t *r = obs_data_create();
		obs_data_set_int(r, "itemId", item);
		return done(r);
	}
	if (c == "source.remove" || c == "source.removeMany") {
		std::vector<int64_t> ids;
		if (c == "source.remove") {
			if (!need_item())
				return false;
			ids.push_back(item);
		} else {
			if (!need_scene())
				return false;
			ids = item_ids(p);
			if (ids.empty()) {
				err = {"invalid_params", "invalid|itemIds"};
				return false;
			}
		}
		OBSDataAutoRelease before = scenes_.content(scene);
		std::vector<std::string> gone;
		size_t removed_items = 0;
		for (int64_t one : ids) {
			std::vector<std::string> here;
			if (scenes_.remove_item(scene, one, here, ce))
				++removed_items;
			gone.insert(gone.end(), here.begin(), here.end());
		}
		if (!removed_items)
			return failed();
		removed(gone);
		record_content(scene, "sourceRemove", before.Get());
		obs_data_t *r = obs_data_create();
		obs_data_set_bool(r, "sourceRemoved", !gone.empty());
		return done(r);
	}
	if (c == "source.moveMany") {
		std::string to;
		if (!need_scene() || !protocol::get_string(p, "to", to, err, 8))
			return false;
		if (to != "up" && to != "down" && to != "top" && to != "bottom") {
			err = {"invalid_params", "invalid|to"};
			return false;
		}
		const std::vector<int64_t> ids = item_ids(p);
		std::vector<SceneItemInfo> list = scenes_.items(scene); // top first
		std::vector<int64_t> order;
		for (const auto &i : list)
			order.push_back(i.item_id);
		const auto picked = [&](int64_t id) { return std::find(ids.begin(), ids.end(), id) != ids.end(); };
		if (to == "top")
			std::stable_partition(order.begin(), order.end(), picked);
		else if (to == "bottom")
			std::stable_partition(order.begin(), order.end(), [&](int64_t id) { return !picked(id); });
		else if (to == "up")
			for (size_t i = 1; i < order.size(); ++i) {
				if (picked(order[i]) && !picked(order[i - 1]))
					std::swap(order[i], order[i - 1]);
			}
		else
			for (size_t i = order.size(); i-- > 1;)
				if (picked(order[i - 1]) && !picked(order[i]))
					std::swap(order[i - 1], order[i]);
		OBSDataAutoRelease before = scenes_.layout(scene);
		for (size_t i = 0; i < order.size(); ++i)
			if (!scenes_.move_item(scene, order[i], i, ce))
				return failed();
		record_layout(scene, "order", before.Get());
		return done();
	}
	if (c == "source.duplicate") {
		bool independent = false;
		if (!need_item() || !protocol::get_bool(p, "independent", independent, err))
			return false;
		if (obs_data_has_user_value(p, "name") && !protocol::get_string(p, "name", name, err, kName))
			return false;
		std::string id;
		int64_t new_item = 0;
		OBSDataAutoRelease before = scenes_.content(scene);
		if (!scenes_.duplicate_item(scene, item, independent, name, id, new_item, ce))
			return failed();
		record_content(scene, "sourceAdd", before.Get());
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
	if (c == "source.group") {
		if (!need_scene() || !protocol::get_string(p, "name", name, err, kName))
			return false;
		OBSDataArrayAutoRelease arr = obs_data_get_array(p, "itemIds");
		std::vector<int64_t> ids;
		for (size_t i = 0; arr && i < obs_data_array_count(arr) && i < 200; ++i) {
			OBSDataAutoRelease one = obs_data_array_item(arr, i);
			ids.push_back(obs_data_get_int(one, "itemId"));
		}
		std::string id;
		int64_t group_item = 0;
		OBSDataAutoRelease before = scenes_.layout(scene);
		if (!scenes_.group_items(scene, ids, name, id, group_item, ce))
			return failed();
		record_layout(scene, "group", before.Get());
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "groupId", id.c_str());
		obs_data_set_int(r, "itemId", group_item);
		return done(r);
	}
	if (c == "source.ungroup") {
		if (!need_item())
			return false;
		std::vector<std::string> gone;
		OBSDataAutoRelease before = scenes_.layout(scene);
		if (!scenes_.ungroup(scene, item, gone, ce))
			return failed();
		record_layout(scene, "ungroup", before.Get());
		removed(gone);
		return done();
	}
	if (c == "source.moveToGroup" || c == "source.removeFromGroup") {
		if (!need_scene())
			return false;
		const int64_t group_item = obs_data_get_int(p, "groupItemId"), child = obs_data_get_int(p, "itemId");
		OBSDataAutoRelease before = scenes_.layout(scene);
		const bool ok = c == "source.moveToGroup" ? scenes_.move_into_group(scene, group_item, child, ce)
							  : scenes_.move_out_of_group(scene, group_item, child, ce);
		if (!ok)
			return failed();
		record_layout(scene, c == "source.moveToGroup" ? "moveToGroup" : "removeFromGroup", before.Get());
		return done();
	}
	if (c == "source.setBlend") {
		if (!need_item())
			return false;
		const SceneEditor::Blend before = editor_.blend_of(scene, item);
		if (!scenes_.set_item_blend(scene, item, obs_data_get_string(p, "mode"), obs_data_get_string(p, "method"),
					    obs_data_get_string(p, "scaleFilter"), ce))
			return failed();
		editor_.record_blend(scene, item, before, editor_.blend_of(scene, item));
		return done();
	}
	if (c == "source.setDeinterlace") {
		if (!protocol::get_string(p, "sourceId", source, err) ||
		    !scenes_.set_deinterlace(source, obs_data_get_string(p, "mode"), obs_data_get_string(p, "fieldOrder"), ce))
			return err.code.empty() ? failed() : false;
		return done();
	}
	if (c == "source.missingFiles") {
		std::vector<OBSDataAutoRelease> list;
		for (const auto &m : scenes_.missing_files()) {
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "sourceId", m.source_id.c_str());
			obs_data_set_string(it, "sourceName", m.source_name.c_str());
			obs_data_set_string(it, "property", m.property.c_str());
			obs_data_set_string(it, "path", m.path.c_str());
			obs_data_set_string(it, "filter", m.filter.c_str());
			obs_data_set_bool(it, "folder", m.folder);
			obs_data_set_string(it, "filterName", m.filter_name.c_str());
			obs_data_set_int(it, "index", m.index);
			list.emplace_back(it);
		}
		result = obs_data_create();
		set_array(result, "items", list);
		return true;
	}
	if (c == "source.relinkFile" || c == "source.relinkFolder") {
		// relinkFile: one entry. relinkFolder: every entry whose file name is in the chosen folder.
		std::vector<std::pair<SceneCatalog::MissingFile, std::string>> todo;
		if (c == "source.relinkFile") {
			SceneCatalog::MissingFile m;
			std::string path;
			if (!protocol::get_string(p, "sourceId", m.source_id, err) || !protocol::get_string(p, "property", m.property, err, 128) ||
			    !protocol::get_string(p, "path", path, err, 4096))
				return false;
			m.filter_name = obs_data_get_string(p, "filterName");
			m.index = obs_data_has_user_value(p, "index") ? static_cast<int>(obs_data_get_int(p, "index")) : -1;
			todo.emplace_back(std::move(m), std::move(path));
		} else {
			std::string folder;
			if (!protocol::get_string(p, "folder", folder, err, 4096))
				return false;
			for (auto &m : scenes_.missing_files()) {
				const std::filesystem::path candidate = std::filesystem::u8path(folder) / std::filesystem::u8path(m.path).filename();
				std::error_code ec;
				if (std::filesystem::exists(candidate, ec))
					todo.emplace_back(m, ustr(candidate));
			}
		}
		long long done_count = 0;
		for (const auto &[m, path] : todo) {
			const OBSDataAutoRelease before = scenes_.input_state(m.source_id);
			if (!scenes_.relink_file(m.source_id, m.filter_name, m.property, m.index, path, ce)) {
				if (c == "source.relinkFile")
					return failed();
				continue;
			}
			++done_count;
			record_input(m.source_id, "properties", before.Get());
		}
		sync_mixer();
		obs_data_t *r = obs_data_create();
		obs_data_set_int(r, "relinked", done_count);
		return done(r);
	}
	if (c == "source.setItemExtras") {
		if (!need_item())
			return false;
		const auto extras = [&]() {
			OBSData d = obs_data_create();
			obs_data_release(d);
			SceneItemInfo info;
			if (scenes_.item(scene, item, info)) {
				obs_data_set_string(d, "showTransition", info.show_transition.c_str());
				obs_data_set_string(d, "hideTransition", info.hide_transition.c_str());
				obs_data_set_int(d, "durationMs", info.transition_ms);
				obs_data_set_string(d, "color", info.color.c_str());
			}
			return d;
		};
		const OBSData before = extras();
		if (!scenes_.set_item_extras(scene, item, p, ce))
			return failed();
		editor_.record_extras(scene, item, before, extras());
		return done();
	}
	if (c == "source.copy") {
		if (!need_item())
			return false;
		if (!scenes_.copy_item(scene, item, ce))
			return failed();
		return done();
	}
	if (c == "source.paste") {
		bool independent = false;
		if (!need_scene() || !protocol::get_bool(p, "independent", independent, err))
			return false;
		std::string id;
		int64_t new_item = 0;
		if (!scenes_.paste_item(scene, independent, id, new_item, ce))
			return failed();
		sync_mixer();
		obs_data_t *r = obs_data_create();
		obs_data_set_string(r, "sourceId", id.c_str());
		obs_data_set_int(r, "itemId", new_item);
		return done(r);
	}
	if (c == "source.pasteTransform") {
		if (!need_item())
			return false;
		if (!scenes_.paste_transform(scene, item, ce))
			return failed();
		return done();
	}
	if (c == "source.copyFilters" || c == "source.pasteFilters") {
		if (!protocol::get_string(p, "sourceId", source, err))
			return false;
		OBSDataAutoRelease before = c == "source.pasteFilters" ? scenes_.input_state(source) : nullptr;
		const bool ok = c == "source.copyFilters" ? scenes_.copy_filters(source, ce) : scenes_.paste_filters(source, ce);
		if (!ok)
			return failed();
		record_input(source, "filter", before.Get()); // nothing for a copy
		return done();
	}
	if (c == "source.move") {
		size_t index = 0;
		if (!need_item() || !index_param(index))
			return false;
		OBSDataAutoRelease before = scenes_.layout(scene);
		if (!scenes_.move_item(scene, item, index, ce))
			return failed();
		record_layout(scene, "order", before.Get());
		return done();
	}
	if (c == "source.getProperties" || c == "source.setProperties" || c == "source.pressButton") {
		if (!protocol::get_string(p, "sourceId", source, err))
			return false;
		obs_source_t *src = audio_target(source); // catalog source or a global audio channel
		if (!src) {
			err = {"not_found", "not_found|source"};
			return false;
		}
		// Phase 5.4: `filter` = the properties of one of the source's filters
		// (same generic form, same validation).
		std::string filter;
		if (obs_data_has_user_value(p, "filter")) {
			if (!protocol::get_string(p, "filter", filter, err, 128))
				return false;
			src = source_filters::find_filter(src, filter);
			if (!src) {
				err = {"not_found", "not_found|filter"};
				return false;
			}
		} else if (GlobalAudio::is_channel_id(source) && c != "source.getProperties") {
			// The device of a global channel belongs to the audio preset (config.update).
			err = {"rejected", "global_device|"};
			return false;
		}
		if (c == "source.setProperties") {
			const OBSDataAutoRelease before = scenes_.input_state(source);
			OBSDataAutoRelease changes;
			if (!protocol::get_object(p, "settings", changes, err))
				return false;
			if (!source_properties::apply(src, changes, err.code, err.message))
				return false;
			record_input(source, "properties", before.Get());
		} else if (c == "source.pressButton") {
			OBSDataAutoRelease before = scenes_.input_state(source);
			if (!protocol::get_string(p, "name", name, err) ||
			    !source_properties::press_button(src, name, err.code, err.message))
				return false;
			record_input(source, "properties", before.Get());
		}
		// Read back from libobs (the settings as the plugin now has them).
		result = source_properties::describe(src);
		obs_data_set_string(result, "sourceId", source.c_str());
		obs_data_set_string(result, "name", obs_source_get_name(src));
		obs_data_set_string(result, "type", obs_source_get_id(src));
		if (!filter.empty())
			obs_data_set_string(result, "filter", filter.c_str());
		if (c != "source.getProperties") {
			sync_mixer();
			if (filter.empty())
				emit_scene_changed(); // e.g. the audio flag or the name shown may change
			emit_audio_changed(source); // device of an audio source, filter settings
		}
		return true;
	}
	err = {"unknown_command", "not handled by the engine: " + c};
	return false;
}

// Phase 5.4: devices, advanced audio properties and audio filters. Targets
// are mixer channel ids (catalog source ids or "global:<slot>").
bool EngineController::handle_audio_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	if (c == "audio.devices") {
		refresh_devices(true); // a fresh list when the user opens a device chooser
		result = devices_json();
		return true;
	}
	std::string id;
	if (!protocol::get_string(p, c == "audio.setAdvanced" ? "id" : "sourceId", id, err))
		return false;
	obs_source_t *src = audio_target(id);
	if (!src || !(obs_source_get_output_flags(src) & OBS_SOURCE_AUDIO)) {
		err = {"not_found", "not_found|audio"};
		return false;
	}
	if (c == "audio.setAdvanced") {
		audio_source::Advanced a = audio_source::read(src);
		std::string bad;
		if (!audio_source::from_json(p, a, bad)) {
			err = {"invalid_params", "invalid|" + bad};
			return false;
		}
		const OBSDataAutoRelease before = audio_state(id);
		audio_source::apply(src, a);
		record_audio(id, "audioAdvanced", before);
		result = obs_data_create();
		emit_audio_changed(id);
		return true;
	}
	err = {"unknown_command", "not handled by the engine: " + c};
	return false;
}

// Filters of a source (Phase 5.4 audio, Phase 5.5 video). Targets: catalog
// inputs and the global audio channels. Scenes are not filter targets (their
// filters would not be saved in the collection).
bool EngineController::handle_filter_command(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	obs_data_t *p = req.params;
	std::string id;
	if (!protocol::get_string(p, "sourceId", id, err))
		return false;
	obs_source_t *src = audio_target(id);
	if (!src) {
		err = {"not_found", "not_found|source"};
		return false;
	}
	// Scenes and groups take video filters like any video source.
	const bool has_audio = (obs_source_get_output_flags(src) & OBS_SOURCE_AUDIO) != 0;
	const auto filter_list = [&]() {
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "sourceId", id.c_str());
		obs_data_set_string(d, "sourceName", obs_source_get_name(src));
		std::vector<OBSDataAutoRelease> list;
		for (const auto &f : source_filters::filters(src)) {
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "name", f.name.c_str());
			obs_data_set_string(it, "type", f.type.c_str());
			obs_data_set_string(it, "typeName", f.type_name.c_str());
			obs_data_set_bool(it, "enabled", f.enabled);
			obs_data_set_bool(it, "supported", source_filters::filter_type_allowed(f.type));
			obs_data_set_string(it, "kind", kind_of(f.type));
			list.emplace_back(it);
		}
		set_array(d, "filters", list);
		return d;
	};
	if (c == "filter.list") {
		result = filter_list();
		std::vector<OBSDataAutoRelease> types;
		// Only the types that apply to this source (video filters need video, audio filters audio).
		for (const auto &t : source_filters::filter_types()) {
			if (t.available && !source_filters::applies(src, t.id))
				continue;
			obs_data_t *it = obs_data_create();
			obs_data_set_string(it, "id", t.id.c_str());
			obs_data_set_string(it, "name", t.name.c_str());
			obs_data_set_string(it, "kind", source_filters::kind_name(t.kind));
			obs_data_set_bool(it, "available", t.available);
			types.emplace_back(it);
		}
		set_array(result, "types", types);
		return true;
	}
	std::string name, e;
	if (!protocol::get_string(p, "name", name, err, 128))
		return false;
	const OBSDataAutoRelease before = scenes_.input_state(id);
	bool ok = false;
	if (c == "filter.add") {
		std::string type;
		if (!protocol::get_string(p, "type", type, err))
			return false;
		ok = source_filters::add_filter(src, type, name, e);
	} else if (c == "filter.remove") {
		ok = source_filters::remove_filter(src, name, e);
	} else if (c == "filter.update") {
		// Any of enabled / index / newName; checked first, then applied.
		bool enabled = true;
		int64_t index = 0;
		std::string new_name;
		const bool has_enabled = obs_data_has_user_value(p, "enabled"), has_index = obs_data_has_user_value(p, "index"),
			   has_name = obs_data_has_user_value(p, "newName");
		if ((has_enabled && !protocol::get_bool(p, "enabled", enabled, err)) ||
		    (has_index && !protocol::get_int(p, "index", index, err)) ||
		    (has_name && !protocol::get_string(p, "newName", new_name, err, 128)))
			return false;
		if (!source_filters::find_filter(src, name)) {
			err = {"not_found", "not_found|filter"};
			return false;
		}
		if (has_index && (index < 0 || static_cast<size_t>(index) >= obs_source_filter_count(src))) {
			err = {"invalid_params", "invalid|index"};
			return false;
		}
		ok = (!has_enabled || source_filters::set_filter_enabled(src, name, enabled, e)) &&
		     (!has_index || source_filters::move_filter(src, name, static_cast<size_t>(index), e)) &&
		     (!has_name || source_filters::rename_filter(src, name, new_name, e));
	} else {
		err = {"unknown_command", "not handled by the engine: " + c};
		return false;
	}
	if (!ok) {
		const std::string reason = e.substr(0, e.find('|'));
		err = {reason == "not_found" ? "not_found" : reason == "invalid" ? "invalid_params" : "rejected", e};
		return false;
	}
	record_input(id, "filter", before.Get());
	result = filter_list();
	OBSDataAutoRelease ev = filter_list();
	emit_("filter.changed", ev);
	if (has_audio)
		emit_audio_changed(id); // filter count
	return true;
}

namespace {

std::filesystem::path upath(const std::string &utf8)
{
	return std::filesystem::path(std::u8string(utf8.begin(), utf8.end()));
}

std::string ustr(const std::filesystem::path &p)
{
	const std::u8string s = p.generic_u8string();
	return std::string(s.begin(), s.end());
}

} // namespace

obs_data_t *EngineController::check_folder(const std::string &folder)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "folder", folder.c_str());
	const std::filesystem::path p = upath(folder);
	std::error_code ec;
	const bool absolute = !folder.empty() && p.is_absolute();
	const bool exists = absolute && std::filesystem::is_directory(p, ec);
	obs_data_set_bool(d, "absolute", absolute);
	obs_data_set_bool(d, "exists", exists);
	bool writable = false;
	if (exists) {
		// Write test: a temporary file that Windows deletes when it is closed.
		const std::filesystem::path probe = p / (L".write-test-" + std::to_wstring(GetCurrentProcessId()) + L".tmp");
		HANDLE h = CreateFileW(probe.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW,
				       FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
		writable = h != INVALID_HANDLE_VALUE;
		if (writable)
			CloseHandle(h);
	}
	obs_data_set_bool(d, "writable", writable);
	// Free space of the nearest existing folder (the drive, if the folder is not there yet).
	std::filesystem::path q = p;
	while (absolute && !q.empty() && !std::filesystem::exists(q, ec) && q.has_parent_path() && q.parent_path() != q)
		q = q.parent_path();
	ULARGE_INTEGER free_bytes{}, total{};
	if (absolute && GetDiskFreeSpaceExW(q.c_str(), &free_bytes, &total, nullptr)) {
		obs_data_set_int(d, "freeBytes", static_cast<long long>(free_bytes.QuadPart));
		obs_data_set_int(d, "totalBytes", static_cast<long long>(total.QuadPart));
	} else {
		obs_data_set_int(d, "freeBytes", -1);
		obs_data_set_int(d, "totalBytes", -1);
	}
	return d;
}

namespace {
bool is_video_name(const std::filesystem::path &p);
}

// Folder: created if missing, must be writable, must have room. Reasons are
// keys the UI translates ("rec_*|detail").
bool EngineController::prepare_folder(long long &free_bytes, protocol::Error &err)
{
	const std::string folder = recording_folder();
	const std::filesystem::path dir = upath(folder);
	std::error_code ec;
	if (folder.empty() || !dir.is_absolute()) {
		err = {"rejected", "rec_folder|" + folder};
		return false;
	}
	std::filesystem::create_directories(dir, ec);
	OBSDataAutoRelease check = check_folder(folder);
	if (!obs_data_get_bool(check, "exists")) {
		err = {"rejected", "rec_folder|" + folder};
		return false;
	}
	if (!obs_data_get_bool(check, "writable")) {
		err = {"rejected", "rec_not_writable|" + folder};
		return false;
	}
	constexpr long long kMinFree = 500LL * 1024 * 1024; // refuse below 500 MB
	free_bytes = obs_data_get_int(check, "freeBytes");
	if (free_bytes >= 0 && free_bytes < kMinFree) {
		err = {"rejected", "rec_disk_full|" + std::to_string(free_bytes / (1024 * 1024))};
		return false;
	}
	return true;
}

void EngineController::add_recording_sessions(const Destination &d)
{
	recording_.add(d);
	Destination replay = d;
	replay.id = "REPLAY";
	replay.kind = "replay";
	replay.split = false;
	replay.auto_remux = false;
	replay_.add(replay);
}

namespace {

// A file the UI names: inside the recording folder, at most as deep as a file name pattern goes
// ("a/b/name.mkv"), video extensions only. No "..", drive, root or backslash.
bool recording_file_name(const std::string &name)
{
	if (name.empty() || name.find_first_of("\\:*?\"<>|") != std::string::npos)
		return false;
	size_t from = 0;
	for (int parts = 1; parts <= 3; ++parts) {
		const size_t slash = name.find('/', from);
		const std::string part = name.substr(from, slash == std::string::npos ? std::string::npos : slash - from);
		if (part.empty() || part.back() == '.' || part.back() == ' ' || part == "." || part == "..")
			return false;
		if (slash == std::string::npos) {
			const std::filesystem::path last = upath(part);
			std::wstring e = last.extension().wstring();
			for (auto &ch : e)
				ch = static_cast<wchar_t>(std::towlower(ch));
			return e == L".mp4" || e == L".mkv" || e == L".mov" || e == L".flv" || e == L".ts";
		}
		from = slash + 1;
	}
	return false;
}

} // namespace

// WP2: pause / resume / split / remux and the replay buffer.
bool EngineController::handle_recording_control(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	OutputSession *rec = recording_.session("REC");
	OutputSession *replay = replay_.session("REPLAY");
	result = obs_data_create();
	if (c == "recording.pause" || c == "recording.resume") {
		const bool pause = c == "recording.pause";
		if (!rec->set_paused(pause)) {
			// Not running, already in that state, or the encoder is shared with a stream.
			const bool shared = pause && rec->state() == SessionState::Streaming && !rec->can_pause();
			err = {"rejected", !shared ? "rec_pause_state|" : "rec_pause_shared|"};
			return false;
		}
		emit_state_changes();
		return true;
	}
	if (c == "recording.split") {
		if (!rec->split_now()) {
			err = {"rejected", rec->destination().split ? "rec_split_state|" : "rec_split_off|"};
			return false;
		}
		return true;
	}
	if (c == "recording.addChapter") {
		std::string name = obs_data_get_string(req.params, "name");
		if (name.size() > 100)
			name.resize(100);
		if (!rec->add_chapter(name)) {
			err = {"rejected", "rec_chapter|"};
			return false;
		}
		return true;
	}
	if (c == "replay.start") {
		if (rec->paused()) { // the shared encoders stand still
			err = {"rejected", "rec_paused|"};
			return false;
		}
		if (!replay->settled()) {
			err = {"rejected", "replay_busy|"};
			return false;
		}
		const Destination &d = replay->destination();
		if (color_blocked(d)) {
			err = {"rejected", "hdr_codec|" + d.name};
			return false;
		}
		RecordFormat fmt{};
		if (!record_format_info(d.record_format, fmt) || !record_format_supports(d.record_format, d.profile.video_kind)) {
			err = {"rejected", "rec_format|" + d.record_format};
			return false;
		}
		long long free_bytes = -1;
		if (!prepare_folder(free_bytes, err))
			return false;
		replay->set_record_path(recording_folder(), prefixed(replay_pattern(), "replay-"));
		if (!replay_.start("REPLAY")) {
			err = {"rejected", "rec_start_failed|" + replay->stats().last_error};
			return false;
		}
		emit_state_changes();
		return true;
	}
	if (c == "replay.stop") {
		if (!replay_.stop("REPLAY")) {
			err = {"rejected", "replay_off|"};
			return false;
		}
		emit_state_changes();
		return true;
	}
	if (c == "replay.save") {
		if (replay->encoder_paused()) { // libobs would drop the request without saying so
			err = {"rejected", "rec_paused|"};
			return false;
		}
		if (!replay->save_replay()) {
			err = {"rejected", "replay_off|"};
			return false;
		}
		return true;
	}
	// recording.remux {name}: a finished file of the recording folder (same name rules as recording.open).
	std::string name;
	if (!protocol::get_string(req.params, "name", name, err, 260))
		return false;
	const std::filesystem::path file = upath(name);
	if (!recording_file_name(name)) {
		err = {"invalid_params", "invalid|name"};
		return false;
	}
	const std::filesystem::path full = upath(recording_folder()) / file;
	std::error_code ec;
	if (!std::filesystem::is_regular_file(full, ec)) {
		err = {"not_found", "rec_file_missing|" + name};
		return false;
	}
	if (rec->state() != SessionState::Idle && rec->state() != SessionState::Failed) {
		for (const auto &f : rec->files())
			if (upath(f).lexically_relative(upath(recording_folder())).generic_wstring() == file.generic_wstring()) {
				err = {"rejected", "rec_file_active|" + name};
				return false;
			}
	}
	const std::string source = ustr(full);
	if (remux_.has(source)) {
		err = {"rejected", "remux_busy|" + name};
		return false;
	}
	remux_.add(source);
	return true;
}

// After a recording ended: remux its files when the preset asks for it.
void EngineController::on_recording_finished()
{
	OutputSession *rec = recording_.session("REC");
	if (!rec || !rec->destination().auto_remux || rec->destination().record_format == "mp4")
		return;
	for (const auto &f : rec->files()) {
		std::error_code ec;
		if (std::filesystem::is_regular_file(upath(f), ec) && std::filesystem::file_size(upath(f), ec) > 0 && !remux_.has(f))
			remux_.add(f);
	}
}

bool EngineController::remux_file(const std::wstring &path, protocol::Error &err)
{
	const std::filesystem::path file(path);
	std::error_code ec;
	std::wstring ext = file.extension().wstring();
	std::transform(ext.begin(), ext.end(), ext.begin(), ::towlower);
	if ((ext != L".mkv" && ext != L".flv" && ext != L".ts" && ext != L".mov") || !std::filesystem::is_regular_file(file, ec)) {
		err = {"invalid_params", "invalid|name"};
		return false;
	}
	const std::string source = ustr(file);
	if (auto *rec = recording_.session("REC"); rec && rec->state() != SessionState::Idle && rec->state() != SessionState::Failed)
		for (const auto &f : rec->files())
			if (std::filesystem::equivalent(upath(f), file, ec)) {
				err = {"rejected", "rec_file_active|"};
				return false;
			}
	if (!remux_.has(source))
		remux_.add(source);
	return true;
}

bool EngineController::start_recording(OBSDataAutoRelease &result, protocol::Error &err)
{
	OutputSession *rec = recording_.session("REC");
	if (!rec->settled()) {
		// Idle/Failed but the worker still releases the previous session: a
		// short wait, said as such (not "recording is Idle").
		const bool finishing = rec->state() == SessionState::Idle || rec->state() == SessionState::Failed;
		err = {"rejected", finishing ? std::string("rec_busy|") : std::string("recording is ") + state_name(rec->state())};
		return false;
	}
	const Destination &d = rec->destination();
	RecordFormat fmt{};
	if (!record_format_info(d.record_format, fmt) || !record_format_supports(d.record_format, d.profile.video_kind)) {
		err = {"rejected", "rec_format|" + d.record_format};
		return false;
	}
	long long free_bytes = -1;
	if (!prepare_folder(free_bytes, err))
		return false;
	const std::filesystem::path dir = upath(recording_folder());
	std::error_code ec;
	constexpr long long kLowFree = 5LL * 1024 * 1024 * 1024; // warn below 5 GB
	// File name from the pattern (local time), then " (2)", " (3)", ... if taken.
	BPtr<char> name = os_generate_formatted_filename(nullptr, true, instance_pattern().c_str());
	const std::string stem = name && *name ? std::string(name) : std::string("recording");
	// Sub-folders of the pattern are made now.
	std::filesystem::create_directories((dir / upath(stem)).parent_path(), ec);
	std::string file;
	for (int n = 1; n < 1000; ++n) {
		const std::string candidate = stem + (n > 1 ? " (" + std::to_string(n) + ")" : "") + fmt.extension;
		if (!std::filesystem::exists(dir / upath(candidate), ec)) {
			file = candidate;
			break;
		}
	}
	if (file.empty()) {
		err = {"rejected", "rec_name_taken|" + stem};
		return false;
	}
	rec->set_record_path(ustr(dir / upath(file)), instance_pattern());
	if (color_blocked(rec->destination())) {
		err = {"rejected", "hdr_codec|" + rec->destination().name};
		return false;
	}
	if (!recording_.start("REC")) {
		const std::string last = rec->stats().last_error;
		err = {"rejected", "rec_start_failed|" + last};
		return false;
	}
	result = obs_data_create();
	obs_data_set_string(result, "path", rec->destination().record_path.c_str());
	obs_data_set_int(result, "freeBytes", free_bytes);
	obs_data_set_bool(result, "lowDisk", free_bytes >= 0 && free_bytes < kLowFree);
	emit_state_changes();
	return true;
}

// ---------------------------------------------------------------- Phase 16: recording files

namespace {

bool is_video_name(const std::filesystem::path &p)
{
	std::wstring e = p.extension().wstring();
	for (auto &ch : e)
		ch = static_cast<wchar_t>(std::towlower(ch));
	return e == L".mp4" || e == L".mkv" || e == L".mov" || e == L".flv" || e == L".ts";
}

} // namespace

// Recent recordings of the recording folder and "open / show in Explorer".
// Read-only toward the files: nothing is deleted, moved or converted. The UI
// sends only a bare file name; the host resolves it inside the recording folder
// (no separators, no drive, video extensions only) and checks it again.
bool EngineController::handle_recording_files(const protocol::Request &req, OBSDataAutoRelease &result, protocol::Error &err)
{
	const std::string &c = req.cmd;
	const std::string folder = recording_folder();
	const std::filesystem::path dir = upath(folder);
	std::error_code ec;
	const bool dir_ok = !folder.empty() && dir.is_absolute() && std::filesystem::is_directory(dir, ec);

	// The file being written right now (any state but Idle/Failed). Its name only.
	std::filesystem::path active;
	if (OutputSession *rec = recording_.session("REC")) {
		if (rec->state() != SessionState::Idle && rec->state() != SessionState::Failed && !rec->destination().record_path.empty())
			active = upath(rec->destination().record_path).lexically_relative(dir);
	}

	if (c == "recording.list") {
		struct Row {
			std::string name;
			long long size, mtime_ms;
			bool active;
		};
		std::vector<Row> rows;
		if (dir_ok) {
			for (std::filesystem::recursive_directory_iterator it(dir, std::filesystem::directory_options::skip_permission_denied, ec), end;
			     !ec && it != end; it.increment(ec)) {
				std::error_code e2;
				if (it.depth() >= 2 && it->is_directory(e2))
					it.disable_recursion_pending(); // as deep as a file name pattern can go
				if (!it->is_regular_file(e2) || !is_video_name(it->path()) || Remuxer::is_unfinished(it->path()))
					continue;
				const auto ft = it->last_write_time(e2);
				const auto size = it->file_size(e2);
				if (e2)
					continue;
				const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
					std::chrono::clock_cast<std::chrono::system_clock>(ft).time_since_epoch());
				const std::u8string n = it->path().lexically_relative(dir).generic_u8string();
				rows.push_back({std::string(n.begin(), n.end()), static_cast<long long>(size), static_cast<long long>(ms.count()),
						!active.empty() && it->path().lexically_relative(dir).generic_wstring() == active.generic_wstring()});
			}
		}
		std::sort(rows.begin(), rows.end(), [](const Row &a, const Row &b) { return a.mtime_ms > b.mtime_ms; });
		constexpr size_t kMaxRows = 30;
		const bool more = rows.size() > kMaxRows;
		if (more)
			rows.resize(kMaxRows);
		result = obs_data_create();
		obs_data_set_string(result, "folder", folder.c_str());
		obs_data_set_bool(result, "exists", dir_ok);
		obs_data_set_bool(result, "more", more);
		OBSDataArrayAutoRelease arr = obs_data_array_create();
		for (const auto &r : rows) {
			OBSDataAutoRelease o = obs_data_create();
			obs_data_set_string(o, "name", r.name.c_str());
			obs_data_set_int(o, "size", r.size);
			obs_data_set_int(o, "modifiedMs", r.mtime_ms);
			obs_data_set_bool(o, "active", r.active);
			obs_data_array_push_back(arr, o);
		}
		obs_data_set_array(result, "items", arr);
		return true;
	}

	if (!dir_ok) {
		err = {"not_found", "rec_folder_missing|" + folder};
		return false;
	}
	if (c == "recording.openFolder") {
		ShellExecuteW(nullptr, L"open", dir.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
		result = obs_data_create();
		return true;
	}

	std::string name;
	if (!protocol::get_string(req.params, "name", name, err, 260))
		return false;
	const std::filesystem::path file = upath(name);
	if (!recording_file_name(name)) {
		err = {"invalid_params", "invalid|name"};
		return false;
	}
	const std::filesystem::path full = dir / file;
	if (!std::filesystem::is_regular_file(full, ec)) {
		err = {"not_found", "rec_file_missing|" + name}; // moved or deleted since the list was made
		return false;
	}
	const bool is_active = !active.empty() && file.generic_wstring() == active.generic_wstring();
	if (c == "recording.open") {
		if (is_active) {
			err = {"rejected", "rec_file_active|" + name}; // still being written: playing it would lock or truncate it
			return false;
		}
		const auto r = reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open", full.c_str(), nullptr, nullptr, SW_SHOWNORMAL));
		if (r <= 32) {
			err = {"rejected", "rec_open_failed|" + std::to_string(static_cast<long long>(r))}; // e.g. no associated player
			return false;
		}
	} else { // recording.reveal: select the file in Explorer (also while it is being written)
		std::filesystem::path pref = full;
		pref.make_preferred();
		const std::wstring args = L"/select,\"" + pref.wstring() + L"\"";
		const auto r = reinterpret_cast<INT_PTR>(ShellExecuteW(nullptr, L"open", L"explorer.exe", args.c_str(), nullptr, SW_SHOWNORMAL));
		if (r <= 32) {
			err = {"rejected", "rec_open_failed|" + std::to_string(static_cast<long long>(r))};
			return false;
		}
	}
	result = obs_data_create();
	return true;
}

// ---------------------------------------------------------------- events

void EngineController::on_engine_event(const EngineEvent &e)
{
	if (e.output == "REMUX") {
		remux_.finished();
		const size_t cut = e.detail.find('\n');
		OBSDataAutoRelease d = obs_data_create();
		obs_data_set_string(d, "name", ustr(upath(e.detail.substr(0, cut)).filename()).c_str());
		obs_data_set_string(d, "output",
				    cut == std::string::npos ? "" : ustr(upath(e.detail.substr(cut + 1)).filename()).c_str());
		obs_data_set_bool(d, "ok", e.code == 1);
		emit_("recording.remuxed", d);
		return;
	}
	if (e.output == "REPLAY") {
		replay_.handle(e);
		OutputSession *replay = replay_.session("REPLAY");
		if (replay && replay->replays_saved() != replay_seen_saved_) {
			replay_seen_saved_ = replay->replays_saved();
			if (!replay->last_replay().empty()) {
				OBSDataAutoRelease d = obs_data_create();
				obs_data_set_string(d, "name", ustr(upath(replay->last_replay()).filename()).c_str());
				emit_("replay.saved", d);
			}
		}
	} else if (e.output == "REC")
		recording_.handle(e);
	else
		streams_.handle(e);
	emit_state_changes();
	if (const OutputSession *rec = recording_.session("REC")) {
		const bool active = rec->state() != SessionState::Idle && rec->state() != SessionState::Failed;
		if (rec_was_active_ && !active)
			on_recording_finished();
		rec_was_active_ = active;
	}
}

void EngineController::emit_state_changes()
{
	const auto check = [this](OutputSession &s, const char *event) {
		Seen &seen = seen_[s.destination().id];
		if (seen.generation == s.generation() && seen.state == s.state() && seen.paused == s.paused())
			return;
		const SessionState prev = seen.state;
		seen = {s.generation(), s.state(), s.paused()};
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
	if (auto *replay = replay_.session("REPLAY"))
		check(*replay, "replay.stateChanged");
}

std::vector<int64_t> EngineController::item_ids(obs_data_t *params) const
{
	OBSDataArrayAutoRelease arr = obs_data_get_array(params, "itemIds");
	std::vector<int64_t> ids;
	for (size_t i = 0; arr && i < obs_data_array_count(arr) && i < 200; ++i) {
		OBSDataAutoRelease one = obs_data_array_item(arr, i);
		ids.push_back(obs_data_get_int(one, "itemId"));
	}
	return ids;
}

obs_data_t *EngineController::audio_state(const std::string &id) const
{
	AudioChannelInfo info;
	if (!mixer_.channel(id, info))
		return nullptr;
	obs_data_t *d = audio_source::to_json(info.advanced);
	obs_data_set_double(d, "volumeDb", std::clamp(static_cast<double>(info.volume_db), -96.0, 26.0));
	const auto pushed = push_.find(id); // a held push-to-talk key is not part of the setting
	obs_data_set_bool(d, "muted", pushed != push_.end() ? pushed->second.user : info.muted);
	return d;
}

bool EngineController::apply_audio_state(const std::string &id, obs_data_t *state)
{
	obs_source_t *src = audio_target(id);
	if (!src || !mixer_.has(id))
		return false;
	audio_source::Advanced a = audio_source::read(src);
	std::string bad;
	if (!audio_source::from_json(state, a, bad))
		return false;
	audio_source::apply(src, a);
	mixer_.set_volume_db(id, static_cast<float>(obs_data_get_double(state, "volumeDb")));
	bool muted = obs_data_get_bool(state, "muted");
	const auto pushed = push_.find(id);
	if (pushed != push_.end())
		pushed->second.user = muted, muted = muted || pushed->second.key;
	mixer_.set_muted(id, muted);
	emit_audio_changed(id);
	return true;
}

void EngineController::record_audio(const std::string &id, const char *label, obs_data_t *before)
{
	const OBSDataAutoRelease after = audio_state(id);
	if (before && after)
		editor_.record_audio(id, label, OBSData(before), OBSData(after.Get()));
}

void EngineController::record_content(const std::string &scene, const char *label, obs_data_t *before)
{
	OBSDataAutoRelease after = scenes_.content(scene);
	if (before && after)
		editor_.record_content(scene, label, OBSData(before), OBSData(after.Get()));
}

void EngineController::record_input(const std::string &source, const char *label, obs_data_t *before)
{
	OBSDataAutoRelease after = scenes_.input_state(source);
	if (before && after) // none for the global audio channels and for scenes
		editor_.record_input(source, label, OBSData(before), OBSData(after.Get()));
}

void EngineController::record_layout(const std::string &scene, const char *label, obs_data_t *before)
{
	OBSDataAutoRelease after = scenes_.layout(scene);
	if (before && after) // none for items changed inside a group itself
		editor_.record_layout(scene, label, OBSData(before), OBSData(after.Get()));
}

void EngineController::emit_scene_changed()
{
	OBSDataAutoRelease d = scenes_json();
	OBSDataAutoRelease src = sources_json(scenes_.edit_scene_id());
	obs_data_set_obj(d, "sources", src);
	sync_studio_view();
	// What the UI was told: a transition that ends before the next tick (a cut) is then still reported as over.
	last_transitioning_ = scenes_.transitioning();
	emit_("scene.changed", d);
	editor_.after_scene_change(); // a removed or switched-away selection is dropped (editor.state)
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
	custom_.tick();
	if (!ready_)
		return;
	++ticks_;
	streams_.tick();
	recording_.tick();
	replay_.tick();
	canvases_.refresh();
	if (ticks_ % 10 == 0)
		canvases_.trim();
	// Phase 5.5: a scene asked for during a transition starts when it ends;
	// the scene list carries the transition state (start and end are shown).
	const bool started = scenes_.tick();
	const bool transitioning = scenes_.transitioning();
	if (started || transitioning != last_transitioning_) {
		last_transitioning_ = transitioning;
		emit_scene_changed();
	}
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

void EngineController::run_automation()
{
	const auto live = [](OutputSession *s) {
		return s && s->state() != SessionState::Idle && s->state() != SessionState::Failed &&
		       s->state() != SessionState::Stopping;
	};
	bool streaming = false;
	for (const auto &id : streams_.ids())
		streaming = streaming || live(streams_.session(id));
	OutputSession *rec = recording_.session("REC");
	OutputSession *replay = replay_.session("REPLAY");
	const auto now = std::chrono::steady_clock::now();
	if (streaming && !streams_were_active_) {
		streams_since_ = now;
		if (automation_.auto_record && rec && !live(rec)) {
			OBSDataAutoRelease ignored;
			protocol::Error err;
			auto_recording_ = start_recording(ignored, err);
			if (!auto_recording_)
				host_log::info("automation: recording did not start (%s)", err.message.c_str());
		}
		if (automation_.auto_replay && replay && !live(replay)) {
			protocol::Request req;
			req.cmd = "replay.start";
			OBSDataAutoRelease result;
			req.params = obs_data_create(); // owned by the request
			protocol::Error err;
			if (!handle_recording_control(req, result, err))
				host_log::info("automation: replay buffer did not start (%s)", err.message.c_str());
		}
	} else if (!streaming && streams_were_active_ && auto_recording_) {
		auto_recording_ = false;
		if (recording_.stop("REC"))
			emit_state_changes();
	}
	streams_were_active_ = streaming;
	if (streaming && automation_.stream_minutes > 0 && now - streams_since_ >= std::chrono::minutes(automation_.stream_minutes)) {
		host_log::info("automation: stream timer reached %d minute(s), stopping", automation_.stream_minutes);
		streams_.stop_all();
		emit_state_changes();
	}
	if (!live(rec)) {
		recording_since_ = {};
		return;
	}
	if (recording_since_ == std::chrono::steady_clock::time_point{})
		recording_since_ = now;
	if (automation_.record_minutes > 0 && now - recording_since_ >= std::chrono::minutes(automation_.record_minutes)) {
		host_log::info("automation: recording timer reached %d minute(s), stopping", automation_.record_minutes);
		auto_recording_ = false;
		if (recording_.stop("REC"))
			emit_state_changes();
	}
}

void EngineController::tick_1s()
{
	run_automation();
	if (!ready_)
		return;
	// Device plug/unplug (Phase 5.4): compare the lists every 3 s. The WASAPI
	// plugin itself retries a lost device; this only updates what is shown.
	if (++device_ticks_ % 3 == 0)
		refresh_devices(true);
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
	// Topmost visible browser source of the program scene under the pointer.
	// Phase 5.3: the item box (rotation, flip, crop) maps the point back to
	// page pixels. Bounded items are mapped through their box (approximate).
	const std::string scene = scenes_.edit_scene_id(); // studio mode: the Preview scene is the one on screen to interact with
	for (const auto &info : scenes_.items(scene)) { // top first
		if (info.source_type != "browser_source" || !info.visible)
			continue;
		obs_sceneitem_t *browser_item = scenes_.find_item(scene, info.item_id);
		obs_source_t *browser = browser_item ? obs_sceneitem_get_source(browser_item) : nullptr;
		if (!browser)
			continue;
		const item_transform::State st = item_transform::read(browser_item);
		const uint32_t sw = obs_source_get_width(browser), sh = obs_source_get_height(browser);
		double u = 0, v = 0;
		if (!item_transform::to_unit(item_transform::box(st, sw, sh), {x + 0.5, y + 0.5}, u, v))
			continue;
		const int lx = st.crop_left + static_cast<int>(u * item_transform::content_w(st, sw));
		const int ly = st.crop_top + static_cast<int>(v * item_transform::content_h(st, sh));
		if (u >= 0 && v >= 0 && u < 1 && v < 1 && lx < static_cast<int>(sw) && ly < static_cast<int>(sh)) {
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

bool EngineController::recording_only() const
{
	return !recording_.settled("REC") || !replay_.settled("REPLAY");
}

bool EngineController::start_custom(const ffmpeg_custom::Settings &s, const ffmpeg_custom::Resolved &r, std::string &error)
{
	if (!ready_) {
		error = "custom_failed";
		return false;
	}
	return custom_.start(s, r, error);
}

bool EngineController::recording_active() const
{
	return !recording_.settled("REC") || !replay_.settled("REPLAY") || custom_.active();
}

void EngineController::stop_everything()
{
	streams_.stop_all();
	recording_.stop_all();
	replay_.stop_all();
	custom_.stop();
	// A delayed stream would otherwise keep the program open for the whole delay.
	for (const auto &id : streams_.ids())
		if (streams_.session(id)->destination().delay_sec > 0)
			streams_.stop(id);
	emit_state_changes();
}

bool EngineController::everything_settled() const
{
	// A running remux is waited for too, so quitting does not throw away its result.
	return streams_.all_settled() && recording_.all_settled() && replay_.all_settled() && !custom_.active(); // MP4: remuxing()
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
	add(self->replay_.session("REPLAY"));
	if (self->remux_.busy()) {
		obs_data_t *it = obs_data_create();
		obs_data_set_string(it, "id", "remux");
		obs_data_set_string(it, "state", "Remuxing");
		obs_data_set_double(it, "stateElapsedS", 0.0);
		list.emplace_back(it);
	}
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
	replay_.shutdown();
	custom_.release();
	remux_.cancel();
	encoders_.release_all();
	canvases_.clear();
	clear_content();
	host_log::info("engine: released");
}

long EngineController::shutdown_runtime()
{
	queue_.close();
	return runtime_.shutdown();
}
