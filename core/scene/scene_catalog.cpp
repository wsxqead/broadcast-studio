#include <atomic>
#include <util/platform.h>
#include <filesystem>
#include "scene_catalog.hpp"

#include "audio_source.hpp"
#include "host_log.hpp"
#include "source_filters.hpp"

#include <algorithm>
#include <set>
#include <cmath>
#include <graphics/matrix4.h>
#include <graphics/vec3.h>
#include <cstring>
#include <cmath>
#include <random>

// The stinger applies new settings only on the next video tick and then opens its video on another thread.
// A switch started before that has no video and length 0, and can leave the video stuck as "playing" for the
// rest of the run (transition-stinger.c stinger_transition_start, obs-ffmpeg-source.c restart while hidden).
// So after every settings change, wait for exactly those two events. The limit only guards against a file that
// never opens; it is reported.
static void wait_for_stinger(obs_source_t *transition)
{
	if (!transition || std::string(obs_source_get_id(transition)) != "obs_stinger_transition")
		return;
	const uint64_t started = os_gettime_ns();
	const uint64_t deadline = started + 3000000000ULL;
	struct Applied {
		obs_source_t *transition;
		std::atomic<bool> done{false};
		static void on_update(void *data, calldata_t *) { static_cast<Applied *>(data)->done.store(true); }
	} applied{transition};
	obs_video_info video_info;
	if (!obs_get_video_info(&video_info))
		return; // no graphics thread: a queued task would never run
	// Connected and requested on the graphics thread: the next "update" signal is the current settings.
	obs_queue_task(
		OBS_TASK_GRAPHICS,
		[](void *param) {
			auto *a = static_cast<Applied *>(param);
			signal_handler_connect(obs_source_get_signal_handler(a->transition), "update", Applied::on_update, a);
			obs_source_update(a->transition, nullptr);
		},
		&applied, true);
	while (!applied.done.load() && os_gettime_ns() < deadline)
		os_sleep_ms(1);
	signal_handler_disconnect(obs_source_get_signal_handler(transition), "update", Applied::on_update, &applied);

	struct Videos {
		obs_source_t *transition;
		std::vector<OBSSource> list;
	} videos{transition, {}};
	obs_source_enum_full_tree(
		transition,
		[](obs_source_t *parent, obs_source_t *child, void *param) {
			auto *v = static_cast<Videos *>(param);
			if (parent == v->transition && std::string(obs_source_get_id(child)) == "ffmpeg_source")
				v->list.emplace_back(child);
		},
		&videos);
	OBSDataAutoRelease settings = obs_source_get_settings(transition);
	const bool preload = obs_data_get_bool(settings, "preload");
	bool ready = applied.done.load();
	for (const auto &video : videos.list) {
		OBSDataAutoRelease s = obs_source_get_settings(video);
		const std::string file = obs_data_get_string(s, "local_file");
		std::error_code ec;
		if (file.empty() ||
		    !std::filesystem::is_regular_file(std::u8string(file.begin(), file.end()), ec))
			continue; // nothing to wait for: the switch has no video, as in OBS
		for (;;) {
			calldata_t cd = {0};
			proc_handler_call(obs_source_get_proc_handler(video), "get_duration", &cd);
			const bool opened = calldata_int(&cd, "duration") > 0;
			calldata_free(&cd);
			// Without preload the first frame has been decoded once the time has moved past 0.
			if (opened && (preload || obs_source_media_get_time(video) > 0))
				break;
			if (obs_source_media_get_state(video) == OBS_MEDIA_STATE_ENDED) // could not be opened
				break;
			if (os_gettime_ns() >= deadline) {
				ready = false;
				break;
			}
			os_sleep_ms(1);
		}
	}
	const auto ms = static_cast<unsigned long long>((os_gettime_ns() - started) / 1000000ULL);
	if (ready)
		host_log::info("stinger: ready after %llu ms", ms);
	else
		host_log::error("stinger: not ready after %llu ms (the video may not show)", ms);
}

namespace {

// Source types offered by "add source" (category, unversioned libobs id,
// deferred). The versioned id is looked up at runtime (newest non-deprecated).
struct TypeDef {
	const char *category;
	const char *unversioned;
	bool deferred;
};
constexpr TypeDef kTypes[] = {
	{"display", "monitor_capture", false}, {"window", "window_capture", false}, {"game", "game_capture", false},
	{"camera", "dshow_input", false},      {"image", "image_source", false},    {"media", "ffmpeg_source", false},
	{"text", "text_gdiplus", false},       {"color", "color_source", false},    {"browser", "browser_source", false},
	{"slideshow", "slideshow", false}, // WP2
	// VLC playlist (OBS vlc-video). Registered only when VLC is installed on this PC.
	{"playlist", "vlc_source", false},
	// Audio devices (Phase 5.4). Created with the chosen device in the settings;
	// a process (program) capture exists only on Windows 10 2004 or later.
	{"audioInput", "wasapi_input_capture", false}, {"audioOutput", "wasapi_output_capture", false},
	{"audioProcess", "wasapi_process_output_capture", false},
	// WP2: professional capture cards (OBS plugins). Not verified with hardware.
	{"decklink", "decklink-input", false}, {"aja", "aja_source", false},
};

std::set<std::string> &plugin_types() // filled while the engine starts, read afterwards
{
	static std::set<std::string> ids;
	return ids;
}

// A stored or imported document may create only the input types this program offers: a filter or plugin type
// named as a "source" would skip the checks of its own path (a VST filter loads the DLL it names).
bool offered_type(const std::string &type)
{
	if (plugin_types().count(type))
		return true;
	const char *id = nullptr, *unv = nullptr;
	for (size_t i = 0; obs_enum_input_types2(i, &id, &unv); ++i) {
		if (!id || type != id)
			continue;
		const std::string plain = unv ? unv : id;
		for (const auto &t : kTypes)
			if (plain == t.unversioned)
				return true;
	}
	return false;
}

std::string versioned_id(const char *unversioned)
{
	const char *id = nullptr, *unv = nullptr;
	std::string best;
	for (size_t i = 0; obs_enum_input_types2(i, &id, &unv); ++i) {
		if (!id || std::string(unv ? unv : id) != unversioned)
			continue;
		const uint32_t flags = obs_get_source_output_flags(id);
		if (flags & (OBS_SOURCE_DEPRECATED | OBS_SOURCE_CAP_DISABLED))
			continue;
		best = id; // later registrations are newer versions
	}
	return best;
}

// Scenes and groups both hold items.
bool is_container(obs_source_t *s)
{
	return obs_source_is_scene(s) || obs_source_is_group(s);
}

obs_scene_t *inner_scene(obs_source_t *s)
{
	obs_scene_t *scene = obs_scene_from_source(s);
	return scene ? scene : obs_group_from_source(s);
}

std::vector<obs_sceneitem_t *> list_items(obs_scene_t *scene) // bottom to top, borrowed
{
	std::vector<obs_sceneitem_t *> out;
	if (!scene)
		return out;
	obs_scene_enum_items(
		scene,
		[](obs_scene_t *, obs_sceneitem_t *item, void *param) {
			static_cast<std::vector<obs_sceneitem_t *> *>(param)->push_back(item);
			return true;
		},
		&out);
	return out;
}

size_t utf8_length(const std::string &s)
{
	size_t n = 0;
	for (unsigned char c : s)
		if ((c & 0xC0) != 0x80)
			++n;
	return n;
}

std::string trim(const std::string &s)
{
	const auto b = s.find_first_not_of(" \t");
	if (b == std::string::npos)
		return {};
	return s.substr(b, s.find_last_not_of(" \t") - b + 1);
}

CatalogError make_error(const char *code, const std::string &reason, const std::string &detail = "")
{
	return {code, reason + "|" + detail};
}

// The names OBS stores in scene collections, in the order of the libobs enums (obs.h).
constexpr const char *kDeinterlaceModes[] = {"disable", "discard", "retro", "blend", "blend_2x", "linear", "linear_2x", "yadif", "yadif_2x"};
constexpr const char *kBlendModes[] = {"normal", "additive", "subtract", "screen", "multiply", "lighten", "darken"};
constexpr const char *kBlendMethods[] = {"default", "srgb_off"};
constexpr const char *kScaleFilters[] = {"disable", "point", "bicubic", "bilinear", "lanczos", "area"};

template<size_t N> int index_of(const char *const (&names)[N], const char *value)
{
	for (size_t i = 0; i < N; ++i)
		if (std::strcmp(names[i], value) == 0)
			return static_cast<int>(i);
	return -1;
}

template<size_t N> const char *name_of(const char *const (&names)[N], int i)
{
	return i >= 0 && static_cast<size_t>(i) < N ? names[i] : names[0];
}

// Item state that is not the source: transform, crop, visibility, lock, our private flags.
namespace {
// Transitions of an item being shown or hidden (OBS "show/hide transition"): private sources of the item.
constexpr const char *kItemTransitions[] = {"fade_transition", "slide_transition", "swipe_transition", "wipe_transition",
					    "fade_to_color_transition"};
constexpr const char *kLabelColors[] = {"red", "orange", "yellow", "green", "blue", "purple", "gray"};

void set_transition_of(obs_sceneitem_t *item, bool show, const char *type, long long ms)
{
	if (index_of(kItemTransitions, type) < 0) {
		obs_sceneitem_set_transition(item, show, nullptr);
		return;
	}
	obs_source_t *now = obs_sceneitem_get_transition(item, show);
	if (!now || std::strcmp(obs_source_get_id(now), type) != 0) {
		OBSSourceAutoRelease made = obs_source_create_private(type, show ? "show transition" : "hide transition", nullptr);
		if (!made)
			return;
		obs_sceneitem_set_transition(item, show, made);
	}
	obs_sceneitem_set_transition_duration(item, show, static_cast<uint32_t>(std::clamp<long long>(ms, 50, 5000)));
}

void save_item_extras(obs_sceneitem_t *item, obs_data_t *d)
{
	for (const bool show : {true, false})
		if (obs_source_t *t = obs_sceneitem_get_transition(item, show)) {
			OBSDataAutoRelease o = obs_data_create();
			obs_data_set_string(o, "type", obs_source_get_id(t));
			obs_data_set_int(o, "durationMs", obs_sceneitem_get_transition_duration(item, show));
			obs_data_set_obj(d, show ? "showTransition" : "hideTransition", o);
		}
	OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
	if (const char *color = obs_data_get_string(p, "color"); index_of(kLabelColors, color) >= 0)
		obs_data_set_string(d, "color", color);
}

void load_item_extras(obs_sceneitem_t *item, obs_data_t *d)
{
	// Only what the data names: an older document, an undo step or a pasted transform leaves the rest alone.
	for (const bool show : {true, false})
		if (OBSDataAutoRelease o = obs_data_get_obj(d, show ? "showTransition" : "hideTransition"); o)
			set_transition_of(item, show, obs_data_get_string(o, "type"), obs_data_get_int(o, "durationMs"));
	if (const char *color = obs_data_get_string(d, "color"); index_of(kLabelColors, color) >= 0) {
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		obs_data_set_string(p, "color", color);
	}
}
} // namespace

void copy_item_state(obs_sceneitem_t *from, obs_sceneitem_t *to)
{
	obs_transform_info info;
	obs_sceneitem_get_info2(from, &info);
	obs_sceneitem_set_info2(to, &info);
	obs_sceneitem_crop crop;
	obs_sceneitem_get_crop(from, &crop);
	obs_sceneitem_set_crop(to, &crop);
	obs_sceneitem_set_visible(to, obs_sceneitem_visible(from));
	obs_sceneitem_set_locked(to, obs_sceneitem_locked(from));
	obs_sceneitem_set_blending_mode(to, obs_sceneitem_get_blending_mode(from));
	obs_sceneitem_set_blending_method(to, obs_sceneitem_get_blending_method(from));
	obs_sceneitem_set_scale_filter(to, obs_sceneitem_get_scale_filter(from));
	OBSDataAutoRelease a = obs_sceneitem_get_private_settings(from);
	OBSDataAutoRelease b = obs_sceneitem_get_private_settings(to);
	obs_data_set_string(b, "animate", obs_data_get_string(a, "animate"));
	OBSDataAutoRelease extras = obs_data_create();
	save_item_extras(from, extras);
	load_item_extras(to, extras);
}

void load_item_state(obs_sceneitem_t *item, obs_data_t *d)
{
	obs_transform_info info;
	obs_sceneitem_get_info2(item, &info);
	const auto num = [d](const char *k, float def) {
		return obs_data_has_user_value(d, k) ? static_cast<float>(obs_data_get_double(d, k)) : def;
	};
	info.pos.x = num("x", info.pos.x);
	info.pos.y = num("y", info.pos.y);
	const float uniform = num("scale", 1.0f); // Phase 5.1 documents
	info.scale.x = num("scaleX", uniform);
	info.scale.y = num("scaleY", uniform);
	info.rot = num("rot", 0.0f);
	if (obs_data_has_user_value(d, "alignment"))
		info.alignment = static_cast<uint32_t>(obs_data_get_int(d, "alignment"));
	if (obs_data_has_user_value(d, "boundsType")) {
		const long long bt = obs_data_get_int(d, "boundsType");
		if (bt >= OBS_BOUNDS_NONE && bt <= OBS_BOUNDS_MAX_ONLY)
			info.bounds_type = static_cast<obs_bounds_type>(bt);
	}
	if (obs_data_has_user_value(d, "boundsAlignment"))
		info.bounds_alignment = static_cast<uint32_t>(obs_data_get_int(d, "boundsAlignment"));
	info.bounds.x = num("boundsWidth", info.bounds.x);
	info.bounds.y = num("boundsHeight", info.bounds.y);
	if (obs_data_has_user_value(d, "cropToBounds"))
		info.crop_to_bounds = obs_data_get_bool(d, "cropToBounds");
	obs_sceneitem_set_info2(item, &info);
	OBSDataAutoRelease c = obs_data_get_obj(d, "crop");
	if (c) {
		obs_sceneitem_crop crop = {static_cast<int>(obs_data_get_int(c, "left")), static_cast<int>(obs_data_get_int(c, "top")),
					   static_cast<int>(obs_data_get_int(c, "right")),
					   static_cast<int>(obs_data_get_int(c, "bottom"))};
		obs_sceneitem_set_crop(item, &crop);
	}
	if (obs_data_has_user_value(d, "visible"))
		obs_sceneitem_set_visible(item, obs_data_get_bool(d, "visible"));
	if (obs_data_has_user_value(d, "locked"))
		obs_sceneitem_set_locked(item, obs_data_get_bool(d, "locked"));
	if (const int i = index_of(kBlendModes, obs_data_get_string(d, "blendMode")); i >= 0)
		obs_sceneitem_set_blending_mode(item, static_cast<obs_blending_type>(i));
	if (const int i = index_of(kBlendMethods, obs_data_get_string(d, "blendMethod")); i >= 0)
		obs_sceneitem_set_blending_method(item, static_cast<obs_blending_method>(i));
	if (const int i = index_of(kScaleFilters, obs_data_get_string(d, "scaleFilter")); i >= 0)
		obs_sceneitem_set_scale_filter(item, static_cast<obs_scale_type>(i));
	const char *animate = obs_data_get_string(d, "animate");
	if (animate && *animate) {
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		obs_data_set_string(p, "animate", animate);
	}
	load_item_extras(item, d);
}

obs_data_t *save_item(obs_sceneitem_t *item, const std::string &source_id)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "source", source_id.c_str());
	obs_transform_info info;
	obs_sceneitem_get_info2(item, &info);
	obs_data_set_double(d, "x", info.pos.x);
	obs_data_set_double(d, "y", info.pos.y);
	obs_data_set_double(d, "scaleX", info.scale.x);
	obs_data_set_double(d, "scaleY", info.scale.y);
	obs_data_set_double(d, "rot", info.rot);
	obs_data_set_int(d, "alignment", info.alignment);
	obs_data_set_int(d, "boundsType", info.bounds_type);
	obs_data_set_int(d, "boundsAlignment", info.bounds_alignment);
	obs_data_set_double(d, "boundsWidth", info.bounds.x);
	obs_data_set_double(d, "boundsHeight", info.bounds.y);
	obs_data_set_bool(d, "cropToBounds", info.crop_to_bounds);
	obs_sceneitem_crop crop;
	obs_sceneitem_get_crop(item, &crop);
	OBSDataAutoRelease c = obs_data_create();
	obs_data_set_int(c, "left", crop.left);
	obs_data_set_int(c, "top", crop.top);
	obs_data_set_int(c, "right", crop.right);
	obs_data_set_int(c, "bottom", crop.bottom);
	obs_data_set_obj(d, "crop", c);
	obs_data_set_bool(d, "visible", obs_sceneitem_visible(item));
	obs_data_set_bool(d, "locked", obs_sceneitem_locked(item));
	obs_data_set_string(d, "blendMode", name_of(kBlendModes, obs_sceneitem_get_blending_mode(item)));
	save_item_extras(item, d);
	obs_data_set_string(d, "blendMethod", name_of(kBlendMethods, obs_sceneitem_get_blending_method(item)));
	obs_data_set_string(d, "scaleFilter", name_of(kScaleFilters, obs_sceneitem_get_scale_filter(item)));
	OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
	const char *animate = obs_data_get_string(p, "animate");
	if (animate && *animate)
		obs_data_set_string(d, "animate", animate);
	return d;
}

// Top-level string settings through a path mapping ("asset:" references).
obs_data_t *map_strings(obs_data_t *settings, const SceneCatalog::PathFn &fn)
{
	obs_data_t *out = obs_data_create_from_json(obs_data_get_json(settings)); // deep copy
	std::vector<std::pair<std::string, std::string>> changes; // not set while iterating
	for (obs_data_item_t *it = obs_data_first(out); it; obs_data_item_next(&it)) {
		if (obs_data_item_gettype(it) != OBS_DATA_STRING || !obs_data_item_has_user_value(it))
			continue;
		const std::string v = obs_data_item_get_string(it);
		const std::string mapped = fn(v);
		if (mapped != v)
			changes.emplace_back(obs_data_item_get_name(it), mapped);
	}
	for (const auto &[k, v] : changes)
		obs_data_set_string(out, k.c_str(), v.c_str());
	return out;
}

} // namespace

SceneCatalog::~SceneCatalog()
{
	release_all();
}

// ---------------------------------------------------------------- lookup helpers

obs_scene_t *SceneCatalog::find(const std::string &id) const
{
	for (const auto *list : {&scenes_, &groups_})
		for (const auto &e : *list)
			if (e.id == id)
				return e.scene;
	return nullptr;
}

obs_source_t *SceneCatalog::source(const std::string &id) const
{
	for (const auto &i : inputs_)
		if (i.id == id)
			return i.source;
	obs_scene_t *s = find(id);
	return s ? obs_scene_get_source(s) : nullptr;
}

std::string SceneCatalog::id_of(obs_source_t *source) const
{
	for (const auto &i : inputs_)
		if (i.source.Get() == source)
			return i.id;
	for (const auto *list : {&scenes_, &groups_})
		for (const auto &e : *list)
			if (obs_scene_get_source(e.scene) == source)
				return e.id;
	return {};
}

int SceneCatalog::uses_of(obs_source_t *source) const
{
	int n = 0;
	for (const auto *list : {&scenes_, &groups_})
	for (const auto &e : *list)
		for (obs_sceneitem_t *it : list_items(e.scene))
			if (obs_sceneitem_get_source(it) == source)
				++n;
	return n;
}

obs_source_t *SceneCatalog::input_with_role(const char *role) const
{
	for (const auto &i : inputs_) {
		OBSDataAutoRelease p = obs_source_get_private_settings(i.source);
		if (std::string(obs_data_get_string(p, "role")) == role)
			return i.source;
	}
	return nullptr;
}

obs_sceneitem_t *SceneCatalog::find_item(const std::string &scene_id, int64_t item_id) const
{
	obs_scene_t *scene = find(scene_id);
	return scene ? obs_scene_find_sceneitem_by_id(scene, item_id) : nullptr;
}

void SceneCatalog::for_each_item(const ItemFn &fn) const
{
	for (const auto *list : {&scenes_, &groups_})
	for (const auto &e : *list)
		for (obs_sceneitem_t *it : list_items(e.scene))
			fn(e.id, it);
}

bool SceneCatalog::is_group_id(const std::string &id) const
{
	for (const auto &e : groups_)
		if (e.id == id)
			return true;
	return false;
}

bool SceneCatalog::has_scene(const std::string &id) const
{
	return find(id) != nullptr;
}

bool SceneCatalog::name_taken(const std::string &name, obs_source_t *except) const
{
	for (const auto &i : inputs_)
		if (i.source.Get() != except && name == obs_source_get_name(i.source))
			return true;
	for (const auto *list : {&scenes_, &groups_})
	for (const auto &e : *list) {
		obs_source_t *s = obs_scene_get_source(e.scene);
		if (s != except && name == obs_source_get_name(s))
			return true;
	}
	return false;
}

std::string SceneCatalog::free_name(const std::string &wanted) const
{
	if (!name_taken(wanted))
		return wanted;
	for (int n = 2;; ++n) {
		const std::string candidate = wanted + " " + std::to_string(n);
		if (!name_taken(candidate))
			return candidate;
	}
}

std::string SceneCatalog::new_id(const char *prefix) const
{
	static std::mt19937 rng{std::random_device{}()};
	for (;;) {
		char buf[16];
		std::snprintf(buf, sizeof(buf), "%08x", static_cast<unsigned>(rng()));
		std::string id = std::string(prefix) + "-" + buf;
		if (!source(id))
			return id;
	}
}

bool SceneCatalog::check_name(const std::string &raw, std::string &clean, CatalogError &err) const
{
	clean = trim(raw);
	bool control = false;
	for (unsigned char c : clean)
		if (c < 0x20 || c == 0x7F)
			control = true;
	if (clean.empty() || utf8_length(clean) > 64 || control) {
		err = make_error("invalid_params", "invalid", "name");
		return false;
	}
	return true;
}

// ---------------------------------------------------------------- load / save

bool SceneCatalog::load(obs_data_t *collection, const PathFn &resolve)
{
	if (!collection)
		return false;
	// Phase 5.5: the collection's transition (missing or unknown = fade 300 ms).
	loaded_transition_type_ = "fade_transition";
	loaded_duration_ms_ = 300;
	OBSDataAutoRelease tr = obs_data_get_obj(collection, "transition");
	transition_settings_.clear();
	instances_.clear();
	quick_ = {{"cut_transition", 300}, {"fade_transition", 300}};
	if (tr) {
		// WP2: settings per transition type, asset paths resolved like source settings.
		OBSDataAutoRelease all = obs_data_get_obj(tr, "settings");
		OBSDataArrayAutoRelease extra = obs_data_get_array(tr, "instances");
		for (size_t i = 0; i < obs_data_array_count(extra) && instances_.size() < kMaxInstances; ++i) {
			OBSDataAutoRelease one = obs_data_array_item(extra, i);
			const std::string key = obs_data_get_string(one, "key");
			if (type_of(key) != key && *obs_data_get_string(one, "name"))
				instances_.push_back({key, obs_data_get_string(one, "name")});
		}
		std::vector<std::string> keys;
		for (const auto &t : transition_types())
			keys.push_back(t.id);
		for (const auto &i : instances_)
			keys.push_back(i.key);
		for (const auto &key : keys) {
			OBSDataAutoRelease stored = all ? obs_data_get_obj(all, key.c_str()) : nullptr;
			if (stored) {
				// A copy: resolving paths and editing must not change the stored document.
				OBSDataAutoRelease one = obs_data_create_from_json(obs_data_get_json(stored));
				if (*obs_data_get_string(one, "path"))
					obs_data_set_string(one, "path", resolve(obs_data_get_string(one, "path")).c_str());
				transition_settings_[key] = OBSData(one.Get());
			}
		}
		const std::string type = obs_data_get_string(tr, "type");
		if (known_transition(type))
			loaded_transition_type_ = type;
		else if (!type.empty())
			host_log::info("scenes: stored transition '%s' not available, fade used", type.c_str());
		const long long ms = obs_data_get_int(tr, "durationMs");
		if (ms >= kMinDurationMs && ms <= kMaxDurationMs)
			loaded_duration_ms_ = static_cast<uint32_t>(ms);
	}
	if (tr && obs_data_has_user_value(tr, "quick")) {
		OBSDataArrayAutoRelease list = obs_data_get_array(tr, "quick");
		quick_.clear();
		for (size_t i = 0; i < obs_data_array_count(list) && quick_.size() < 8; ++i) {
			OBSDataAutoRelease one = obs_data_array_item(list, i);
			const std::string type = obs_data_get_string(one, "type");
			const long long ms = obs_data_get_int(one, "durationMs");
			if (known_transition(type) && ms >= kMinDurationMs && ms <= kMaxDurationMs)
				quick_.push_back({type, static_cast<uint32_t>(ms)});
		}
	}
	// Phase 6.1: studio mode of the collection (missing = off, swap on).
	loaded_studio_ = false;
	loaded_swap_ = true;
	duplicate_ = duplicate_sources_ = vertical_ = false;
	loaded_preview_.clear();
	std::string stored_preview;
	if (OBSDataAutoRelease st = obs_data_get_obj(collection, "studio")) {
		loaded_studio_ = obs_data_get_bool(st, "enabled");
		if (obs_data_has_user_value(st, "swap"))
			loaded_swap_ = obs_data_get_bool(st, "swap");
		duplicate_ = obs_data_get_bool(st, "duplicate");
		duplicate_sources_ = obs_data_get_bool(st, "duplicateSources");
		vertical_ = obs_data_get_bool(st, "vertical");
		stored_preview = obs_data_get_string(st, "previewSceneId");
	}
	OBSDataArrayAutoRelease srcs = obs_data_get_array(collection, "sources");
	for (size_t i = 0; i < obs_data_array_count(srcs) && inputs_.size() < kMaxSources; ++i) {
		OBSDataAutoRelease s = obs_data_array_item(srcs, i);
		load_input(s, resolve);
	}
	// Scenes first (empty), then items: a scene may show another scene.
	// Scenes and inputs share one id space (an item can show either). Phase 5.1
	// documents kept them apart (e.g. scene "browser" and source "browser"): a
	// colliding scene id is given a new one (items of 5.1 documents never refer to scenes).
	OBSDataArrayAutoRelease scs = obs_data_get_array(collection, "scenes");
	std::vector<std::string> actual(obs_data_array_count(scs));
	const std::string stored_current = obs_data_get_string(collection, "currentSceneId");
	loaded_current_.clear();
	for (size_t i = 0; i < obs_data_array_count(scs) && scenes_.size() < kMaxScenes; ++i) {
		OBSDataAutoRelease sc = obs_data_array_item(scs, i);
		const std::string stored = obs_data_get_string(sc, "id");
		if (stored.empty() || find(stored))
			continue;
		std::string sid = stored;
		for (int n = 2; source(sid); ++n)
			sid = stored + "-scene" + (n > 2 ? std::to_string(n) : "");
		if (sid != stored)
			host_log::info("scenes: scene id '%s' is also a source id: now '%s'", stored.c_str(), sid.c_str());
		actual[i] = sid;
		if (stored == stored_current)
			loaded_current_ = sid;
		if (!stored_preview.empty() && stored == stored_preview)
			loaded_preview_ = sid;
		std::string name = trim(obs_data_get_string(sc, "name"));
		name = free_name(name.empty() ? sid : name);
		obs_scene_t *scene = obs_scene_create(name.c_str());
		Scene e{sid, scene};      // OBSScene copy adds a reference...
		obs_scene_release(scene); // ...so drop the one from create
		scenes_.push_back(std::move(e));
		if (obs_data_get_bool(sc, "portrait")) {
			const uint32_t pw = static_cast<uint32_t>(std::clamp<long long>(obs_data_get_int(sc, "width"), 2, 8192));
			const uint32_t ph = static_cast<uint32_t>(std::clamp<long long>(obs_data_get_int(sc, "height"), 2, 8192));
			make_portrait(scene, pw, ph);
			scenes_.back().portrait = true;
		}
		scenes_.back().portrait_id = obs_data_get_string(sc, "portraitSceneId");
	}
	// Groups exist before any item refers to them; their own items come first.
	OBSDataArrayAutoRelease grps = obs_data_get_array(collection, "groups");
	for (size_t i = 0; i < obs_data_array_count(grps) && groups_.size() < kMaxScenes; ++i) {
		OBSDataAutoRelease g = obs_data_array_item(grps, i);
		const std::string gid = obs_data_get_string(g, "id");
		std::string name = trim(obs_data_get_string(g, "name"));
		if (gid.empty() || source(gid))
			continue;
		OBSSourceAutoRelease src = obs_source_create("group", free_name(name.empty() ? gid : name).c_str(), nullptr, nullptr);
		if (src)
			add_group_entry(gid, obs_group_from_source(src));
	}
	for (size_t i = 0; i < obs_data_array_count(grps); ++i) {
		OBSDataAutoRelease g = obs_data_array_item(grps, i);
		const std::string gid = obs_data_get_string(g, "id");
		obs_scene_t *group = is_group_id(gid) ? find(gid) : nullptr;
		OBSDataArrayAutoRelease items = obs_data_get_array(g, "items");
		OBSDataArrayAutoRelease filters = obs_data_get_array(g, "filters");
		if (group)
			source_filters::load_filters(obs_scene_get_source(group), filters);
		for (size_t j = 0; group && j < obs_data_array_count(items); ++j) {
			OBSDataAutoRelease it = obs_data_array_item(items, j);
			const std::string ref = obs_data_get_string(it, "source");
			obs_source_t *src = source(ref);
			if (!src || is_group_id(ref) || (obs_source_is_scene(src) && would_cycle(gid, ref))) {
				host_log::info("scenes: item of group '%s' refers to '%s', skipped", gid.c_str(), ref.c_str());
				continue;
			}
			if (obs_sceneitem_t *item = add_item(group, src))
				load_item_state(item, it);
		}
	}
	for (size_t i = 0; i < obs_data_array_count(scs); ++i) {
		OBSDataAutoRelease sc = obs_data_array_item(scs, i);
		const std::string sid = actual[i];
		obs_scene_t *scene = sid.empty() ? nullptr : find(sid);
		if (!scene)
			continue;
		OBSDataArrayAutoRelease filters = obs_data_get_array(sc, "filters");
		source_filters::load_filters(obs_scene_get_source(scene), filters);
		if (OBSDataAutoRelease own = obs_data_get_obj(sc, "transition")) {
			CatalogError ignore; // an unknown type or a bad duration leaves the default in use
			set_scene_transition(sid, obs_data_get_string(own, "type"),
					     static_cast<uint32_t>(obs_data_get_int(own, "durationMs")), ignore);
		}
		OBSDataArrayAutoRelease items = obs_data_get_array(sc, "items");
		for (size_t j = 0; j < obs_data_array_count(items); ++j) {
			OBSDataAutoRelease it = obs_data_array_item(items, j);
			const std::string ref = obs_data_get_string(it, "source");
			obs_source_t *src = source(ref);
			if (!src) {
				host_log::info("scenes: item of '%s' refers to a missing source '%s', skipped",
					       obs_source_get_name(obs_scene_get_source(scene)), ref.c_str());
				continue;
			}
			if (obs_source_is_scene(src) && would_cycle(sid, ref)) {
				host_log::info("scenes: nested scene '%s' would contain itself, skipped", ref.c_str());
				continue;
			}
			obs_sceneitem_t *item = obs_scene_add(scene, src);
			if (item) {
				// A group recomputes its box from its items: hold that until its place is set.
				const bool group = obs_sceneitem_is_group(item);
				if (group)
					obs_sceneitem_defer_group_resize_begin(item);
				load_item_state(item, it);
				if (group)
					obs_sceneitem_defer_group_resize_end(item);
			}
		}
	}
	// Groups no scene shows, then inputs no scene or group shows are not kept (same rule as removing items).
	std::vector<obs_source_t *> all;
	for (const auto &g : groups_)
		all.push_back(obs_scene_get_source(g.scene));
	for (const auto &in : inputs_)
		all.push_back(in.source);
	std::vector<std::string> dropped;
	remove_orphans(all, dropped);
	for (const auto &d : dropped)
		host_log::info("scenes: source '%s' is not in any scene, dropped", d.c_str());
	host_log::info("scenes: loaded %zu scene(s), %zu source(s)", scenes_.size(), inputs_.size());
	return !scenes_.empty();
}

namespace {
void save_scene_filters(obs_source_t *scene, obs_data_t *s)
{
	if (obs_source_filter_count(scene) == 0)
		return;
	OBSDataArrayAutoRelease filters = source_filters::save_filters(scene);
	obs_data_set_array(s, "filters", filters);
}
} // namespace

bool SceneCatalog::load_input(obs_data_t *s, const PathFn &resolve)
{
	const std::string id = obs_data_get_string(s, "id");
	const std::string type = obs_data_get_string(s, "type");
	if (id.empty() || type.empty() || source(id))
		return false;
	if (!offered_type(type)) {
		host_log::info("scenes: source type %s not available in this runtime, skipped", type.c_str());
		return false;
	}
	OBSDataAutoRelease given = obs_data_get_obj(s, "settings");
	OBSDataAutoRelease empty = obs_data_create();
	OBSDataAutoRelease settings = map_strings(given ? given.Get() : empty.Get(), resolve);
	std::string name = trim(obs_data_get_string(s, "name"));
	name = free_name(name.empty() ? id : name);
	OBSSourceAutoRelease src = obs_source_create(type.c_str(), name.c_str(), settings, nullptr);
	if (!src) {
		host_log::error("scenes: source create failed: %s '%s'", type.c_str(), name.c_str());
		return false;
	}
	const char *role = obs_data_get_string(s, "role");
	if (role && *role) {
		OBSDataAutoRelease p = obs_source_get_private_settings(src);
		obs_data_set_string(p, "role", role);
	}
	if (obs_data_has_user_value(s, "volumeDb")) {
		const double db = obs_data_get_double(s, "volumeDb");
		obs_source_set_volume(src, db <= -96.0 ? 0.0f : obs_db_to_mul(static_cast<float>(db)));
	}
	obs_source_set_muted(src, obs_data_get_bool(s, "muted"));
	// Phase 5.4: advanced audio properties and filters (missing = libobs defaults).
	OBSDataAutoRelease adv = obs_data_get_obj(s, "audio");
	if (adv) {
		audio_source::Advanced a = audio_source::read(src);
		std::string bad;
		if (audio_source::from_json(adv, a, bad))
			audio_source::apply(src, a);
		else
			host_log::info("scenes: source '%s' audio field '%s' invalid, defaults kept", id.c_str(), bad.c_str());
	}
	OBSDataArrayAutoRelease filters = obs_data_get_array(s, "filters");
	source_filters::load_filters(src, filters);
	if (const long long mode = obs_data_get_int(s, "deinterlaceMode"); mode > 0 && mode <= OBS_DEINTERLACE_MODE_YADIF_2X) {
		obs_source_set_deinterlace_mode(src, static_cast<obs_deinterlace_mode>(mode));
		obs_source_set_deinterlace_field_order(src, obs_data_get_int(s, "deinterlaceFieldOrder") == 1 ? OBS_DEINTERLACE_FIELD_ORDER_BOTTOM
													: OBS_DEINTERLACE_FIELD_ORDER_TOP);
	}
	inputs_.push_back({id, src.Get()});
	return true;
}

obs_data_t *SceneCatalog::save_input(const Input &in, const PathFn &unresolve) const
{
	obs_data_t *s = obs_data_create();
	obs_data_set_string(s, "id", in.id.c_str());
	obs_data_set_string(s, "name", obs_source_get_name(in.source));
	obs_data_set_string(s, "type", obs_source_get_id(in.source));
	OBSDataAutoRelease settings = obs_source_get_settings(in.source);
	OBSDataAutoRelease mapped = map_strings(settings, unresolve);
	obs_data_set_obj(s, "settings", mapped);
	OBSDataAutoRelease p = obs_source_get_private_settings(in.source);
	const char *role = obs_data_get_string(p, "role");
	if (role && *role)
		obs_data_set_string(s, "role", role);
	if (obs_source_get_output_flags(in.source) & OBS_SOURCE_AUDIO) {
		const float mul = obs_source_get_volume(in.source);
		obs_data_set_double(s, "volumeDb", mul <= 0.0f ? -96.0 : std::max(-96.0, static_cast<double>(obs_mul_to_db(mul))));
		obs_data_set_bool(s, "muted", obs_source_muted(in.source));
		OBSDataAutoRelease adv = audio_source::to_json(audio_source::read(in.source));
		obs_data_set_obj(s, "audio", adv);
	}
	if (const obs_deinterlace_mode mode = obs_source_get_deinterlace_mode(in.source); mode != OBS_DEINTERLACE_MODE_DISABLE) {
		obs_data_set_int(s, "deinterlaceMode", mode);
		obs_data_set_int(s, "deinterlaceFieldOrder", obs_source_get_deinterlace_field_order(in.source));
	}
	if (obs_source_filter_count(in.source) > 0) {
		OBSDataArrayAutoRelease filters = source_filters::save_filters(in.source);
		obs_data_set_array(s, "filters", filters);
	}
	return s;
}

obs_data_t *SceneCatalog::save(const PathFn &unresolve) const
{
	obs_data_t *d = obs_data_create();
	OBSDataArrayAutoRelease srcs = obs_data_array_create();
	for (const auto &in : inputs_) {
		OBSDataAutoRelease s = save_input(in, unresolve);
		obs_data_array_push_back(srcs, s);
	}
	obs_data_set_array(d, "sources", srcs);
	OBSDataArrayAutoRelease scs = obs_data_array_create();
	for (const auto &e : scenes_) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "id", e.id.c_str());
		obs_data_set_string(s, "name", obs_source_get_name(obs_scene_get_source(e.scene)));
		OBSDataArrayAutoRelease items = obs_data_array_create();
		for (obs_sceneitem_t *it : list_items(e.scene)) {
			const std::string ref = id_of(obs_sceneitem_get_source(it));
			if (ref.empty())
				continue;
			OBSDataAutoRelease item = save_item(it, ref);
			obs_data_array_push_back(items, item);
		}
		obs_data_set_array(s, "items", items);
		save_scene_filters(obs_scene_get_source(e.scene), s);
		std::string type;
		uint32_t ms = 0;
		scene_transition(e.id, type, ms);
		if (!type.empty()) {
			OBSDataAutoRelease own = obs_data_create();
			obs_data_set_string(own, "type", type.c_str());
			obs_data_set_int(own, "durationMs", ms);
			obs_data_set_obj(s, "transition", own);
		}
		if (e.portrait) {
			obs_data_set_bool(s, "portrait", true);
			obs_data_set_int(s, "width", obs_source_get_width(obs_scene_get_source(e.scene)));
			obs_data_set_int(s, "height", obs_source_get_height(obs_scene_get_source(e.scene)));
		}
		if (!e.portrait_id.empty())
			obs_data_set_string(s, "portraitSceneId", e.portrait_id.c_str());
		obs_data_array_push_back(scs, s);
	}
	obs_data_set_array(d, "scenes", scs);
	OBSDataArrayAutoRelease grps = obs_data_array_create();
	for (const auto &e : groups_) {
		OBSDataAutoRelease s = obs_data_create();
		obs_data_set_string(s, "id", e.id.c_str());
		obs_data_set_string(s, "name", obs_source_get_name(obs_scene_get_source(e.scene)));
		OBSDataArrayAutoRelease items = obs_data_array_create();
		for (obs_sceneitem_t *it : list_items(e.scene)) {
			const std::string ref = id_of(obs_sceneitem_get_source(it));
			if (ref.empty())
				continue;
			OBSDataAutoRelease item = save_item(it, ref);
			obs_data_array_push_back(items, item);
		}
		obs_data_set_array(s, "items", items);
		save_scene_filters(obs_scene_get_source(e.scene), s);
		obs_data_array_push_back(grps, s);
	}
	obs_data_set_array(d, "groups", grps);
	obs_data_set_string(d, "currentSceneId", on_air_scene_id().c_str());
	OBSDataAutoRelease tr = obs_data_create();
	obs_data_set_string(tr, "type", default_type_.c_str());
	obs_data_set_int(tr, "durationMs", default_ms_);
	OBSDataAutoRelease all = obs_data_create();
	auto settings = transition_settings_;
	if (transition_) {
		OBSDataAutoRelease now = obs_source_get_settings(transition_);
		settings[transition_type_] = OBSData(now.Get());
	}
	for (const auto &[type, value] : settings) {
		OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(value));
		if (*obs_data_get_string(copy, "path"))
			obs_data_set_string(copy, "path", unresolve(obs_data_get_string(copy, "path")).c_str());
		obs_data_set_obj(all, type.c_str(), copy);
	}
	obs_data_set_obj(tr, "settings", all);
	OBSDataArrayAutoRelease extra = obs_data_array_create();
	for (const auto &i : instances_) {
		OBSDataAutoRelease one = obs_data_create();
		obs_data_set_string(one, "key", i.key.c_str());
		obs_data_set_string(one, "name", i.name.c_str());
		obs_data_array_push_back(extra, one);
	}
	obs_data_set_array(tr, "instances", extra);
	OBSDataArrayAutoRelease quick = obs_data_array_create();
	for (const auto &q : quick_) {
		OBSDataAutoRelease one = obs_data_create();
		obs_data_set_string(one, "type", q.type.c_str());
		obs_data_set_int(one, "durationMs", q.duration_ms);
		obs_data_array_push_back(quick, one);
	}
	obs_data_set_array(tr, "quick", quick);
	obs_data_set_obj(d, "transition", tr);
	OBSDataAutoRelease st = obs_data_create();
	obs_data_set_bool(st, "enabled", studio_);
	obs_data_set_string(st, "previewSceneId", (studio_ ? preview_ : loaded_preview_).c_str());
	obs_data_set_bool(st, "swap", swap_);
	obs_data_set_bool(st, "duplicate", duplicate_);
	obs_data_set_bool(st, "duplicateSources", duplicate_sources_);
	obs_data_set_bool(st, "vertical", vertical_);
	obs_data_set_obj(d, "studio", st);
	return d;
}

bool SceneCatalog::attach_output()
{
	if (scenes_.empty())
		return false;
	const auto stored = transition_settings_.find(loaded_transition_type_);
	OBSSourceAutoRelease t = obs_source_create_private(type_of(loaded_transition_type_).c_str(), transition_name(loaded_transition_type_).c_str(),
							   stored != transition_settings_.end() ? stored->second.Get() : nullptr);
	if (!t && loaded_transition_type_ != "fade_transition")
		t = obs_source_create_private("fade_transition", transition_name("fade_transition").c_str(), nullptr);
	if (!t)
		return false;
	transition_ = t.Get();
	transition_type_ = std::string(obs_source_get_id(t)) == type_of(loaded_transition_type_) ? loaded_transition_type_
												  : obs_source_get_id(t);
	duration_ms_ = loaded_duration_ms_;
	default_type_ = transition_type_;
	default_ms_ = duration_ms_;
	next_type_.clear();
	connect_transition(true);
	// The document's current scene is shown at once (no transition from the first scene).
	const Scene *start = &scenes_.front();
	for (const auto &e : scenes_) // Program never starts on a portrait scene
		if (!e.portrait) {
			start = &e;
			break;
		}
	for (const auto &e : scenes_)
		if (e.id == loaded_current_)
			start = &e;
	wait_for_stinger(transition_);
	obs_transition_set(transition_, obs_scene_get_source(start->scene));
	obs_set_output_source(0, transition_);
	current_ = start->id;
	attached_ = true;
	studio_ = false;
	swap_ = loaded_swap_;
	if (loaded_studio_)
		set_studio(true);
	host_log::info("scene catalog: channel 0 <- %s (%u ms) <- '%s'", transition_type_.c_str(), duration_ms_, current_.c_str());
	return true;
}

// ---------------------------------------------------------------- transition (Phase 5.5)

std::vector<TransitionType> SceneCatalog::transition_types()
{
	// Cut and fade are the basic pair; the others are edited with their own libobs
	// properties. Stinger takes its length from the video (fixed).
	static const std::pair<const char *, bool> kTransitions[] = {
		{"cut_transition", true},     {"fade_transition", false},  {"fade_to_color_transition", false},
		{"swipe_transition", false},  {"slide_transition", false}, {"wipe_transition", false},
		{"obs_stinger_transition", true}};
	std::vector<TransitionType> out;
	for (const auto &[id, fixed] : kTransitions) {
		const char *name = obs_source_get_display_name(id);
		out.push_back({id, name ? name : id, fixed, name != nullptr});
	}
	return out;
}

void SceneCatalog::on_transition_stop(void *data, calldata_t *)
{
	static_cast<SceneCatalog *>(data)->transitioning_.store(false); // graphics/audio thread
}

void SceneCatalog::connect_transition(bool connect)
{
	if (!transition_)
		return;
	signal_handler_t *sh = obs_source_get_signal_handler(transition_);
	if (connect)
		signal_handler_connect(sh, "transition_stop", on_transition_stop, this);
	else
		signal_handler_disconnect(sh, "transition_stop", on_transition_stop, this);
}

void SceneCatalog::settle_transition()
{
	wait_for_stinger(transition_);
}

std::string SceneCatalog::transition_name(const std::string &key) const
{
	for (const auto &i : instances_)
		if (i.key == key)
			return i.name;
	const char *name = obs_source_get_display_name(type_of(key).c_str());
	return name ? name : key;
}

bool SceneCatalog::known_transition(const std::string &key) const
{
	const std::string type = type_of(key);
	if (type != key &&
	    std::none_of(instances_.begin(), instances_.end(), [&](const TransitionInstance &i) { return i.key == key; }))
		return false;
	for (const auto &t : transition_types())
		if (t.id == type)
			return t.available;
	return false;
}

bool SceneCatalog::add_transition(const std::string &type, const std::string &name, std::string &out_key, CatalogError &err)
{
	if (type_of(type) != type || !known_transition(type) || type == "cut_transition") { // a second cut would be the same cut
		err = make_error("invalid_params", "invalid", "transition");
		return false;
	}
	if (instances_.size() >= kMaxInstances) {
		err = make_error("rejected", "limit", std::to_string(kMaxInstances));
		return false;
	}
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	const auto taken = [&](const std::string &n) {
		return std::any_of(instances_.begin(), instances_.end(), [&](const TransitionInstance &i) { return i.name == n; });
	};
	std::string unique = clean;
	for (int n = 2; taken(unique); ++n)
		unique = clean + " " + std::to_string(n);
	int number = 2;
	do
		out_key = type + "#" + std::to_string(number++);
	while (std::any_of(instances_.begin(), instances_.end(), [&](const TransitionInstance &i) { return i.key == out_key; }));
	instances_.push_back({out_key, unique});
	return true;
}

bool SceneCatalog::rename_transition(const std::string &key, const std::string &name, CatalogError &err)
{
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	for (auto &i : instances_)
		if (i.key == key) {
			i.name = clean;
			if (key == transition_type_ && transition_)
				obs_source_set_name(transition_, clean.c_str());
			return true;
		}
	err = make_error("not_found", "not_found", "transition");
	return false;
}

bool SceneCatalog::remove_transition(const std::string &key, CatalogError &err)
{
	const auto it = std::find_if(instances_.begin(), instances_.end(), [&](const TransitionInstance &i) { return i.key == key; });
	if (it == instances_.end()) {
		err = make_error("not_found", "not_found", "transition");
		return false;
	}
	if (transitioning_.load()) {
		err = make_error("rejected", "transitioning");
		return false;
	}
	if (default_type_ == key && !set_transition("fade_transition", default_ms_, err))
		return false;
	if (transition_type_ == key)
		use_transition(default_type_);
	instances_.erase(it);
	transition_settings_.erase(key);
	std::erase_if(quick_, [&](const QuickTransition &q) { return q.type == key; });
	// Scenes that had it as their own go back to the default.
	for (const auto &e : scenes_) {
		std::string type;
		uint32_t ms = 0;
		scene_transition(e.id, type, ms);
		CatalogError ignore;
		if (type == key)
			set_scene_transition(e.id, {}, 0, ignore);
	}
	return true;
}

bool SceneCatalog::set_quick_transitions(std::vector<QuickTransition> list, CatalogError &err)
{
	if (list.size() > 8 || std::any_of(list.begin(), list.end(), [&](const QuickTransition &q) {
		    return !known_transition(q.type) || q.duration_ms < kMinDurationMs || q.duration_ms > kMaxDurationMs;
	    })) {
		err = make_error("invalid_params", "invalid", "transition");
		return false;
	}
	quick_ = std::move(list);
	return true;
}

bool SceneCatalog::tbar(double value, bool release, CatalogError &err)
{
	value = std::clamp(value, 0.0, 1.0);
	if (!tbar_) {
		if (release || value <= 0.0)
			return true;
		if (!studio_ || !transition_) {
			err = make_error("rejected", "studio_off");
			return false;
		}
		if (transitioning_.load()) {
			err = make_error("rejected", "transitioning");
			return false;
		}
		const std::string program = current_scene_id();
		obs_scene_t *to = find(preview_);
		if ((preview_ == program && !duplicate_) || !to) {
			err = make_error("rejected", "same_scene");
			return false;
		}
		std::string type;
		uint32_t ms = 0;
		scene_transition(preview_, type, ms);
		if (type.empty() || !known_transition(type)) {
			type = default_type_;
			ms = default_ms_;
		}
		// A cut and a stinger have no in-between to hold: the bar fades instead (OBS ValidTBarTransition).
		if (type_of(type) == "cut_transition" || type_of(type) == "obs_stinger_transition")
			type = "fade_transition";
		if (!use_transition(type)) {
			err = make_error("rejected", "transition_failed");
			return false;
		}
		pending_.clear();
		transitioning_.store(true);
		OBSSourceAutoRelease target = program_source(to);
		OBSSourceAutoRelease before = obs_transition_get_active_source(transition_);
		tbar_from_source_ = before.Get();
		if (!obs_transition_start(transition_, OBS_TRANSITION_MODE_MANUAL, std::max(ms, kMinDurationMs), target)) {
			transitioning_.store(false);
			err = make_error("rejected", "transition_failed");
			return false;
		}
		obs_transition_set_manual_torque(transition_, 8.0f, 0.05f);
		tbar_ = true;
		tbar_from_ = program;
		current_ = preview_;
		host_log::info("t-bar: started '%s' -> '%s'", program.c_str(), preview_.c_str());
	}
	tbar_value_ = value;
	if (release && value >= 0.9) {
		obs_transition_set_manual_time(transition_, 1.0f); // libobs ends it: transition_stop
		tbar_ = false;
		tbar_from_source_ = nullptr;
		if (swap_)
			swap_to_ = tbar_from_;
	} else if (release && value <= 0.1) {
		cancel_tbar();
	} else {
		obs_transition_set_manual_time(transition_, static_cast<float>(std::clamp(value, 0.01, 0.99)));
	}
	return true;
}

void SceneCatalog::cancel_tbar()
{
	if (!tbar_)
		return;
	tbar_ = false;
	if (transition_ && tbar_from_source_) {
		obs_transition_set(transition_, tbar_from_source_); // what was on the program, copy or not
		current_ = tbar_from_;
	}
	tbar_from_source_ = nullptr;
	transitioning_.store(false);
	host_log::info("t-bar: taken back");
}

bool SceneCatalog::set_transition(const std::string &type, uint32_t duration_ms, CatalogError &err)
{
	if (!known_transition(type)) {
		err = make_error("invalid_params", "invalid", "transition");
		return false;
	}
	if (duration_ms < kMinDurationMs || duration_ms > kMaxDurationMs) {
		err = make_error("invalid_params", "invalid", "durationMs");
		return false;
	}
	if (!transition_) {
		err = make_error("rejected", "not_ready");
		return false;
	}
	if (transitioning_.load()) {
		err = make_error("rejected", "transitioning");
		return false;
	}
	if (!use_transition(type)) {
		err = make_error("rejected", "create_failed", type);
		return false;
	}
	default_type_ = type;
	default_ms_ = duration_ms_ = duration_ms;
	host_log::info("scene catalog: transition %s (%u ms)", type.c_str(), duration_ms);
	return true;
}

bool SceneCatalog::use_transition(const std::string &type)
{
	if (type == transition_type_)
		return true;
	{
		OBSDataAutoRelease now = obs_source_get_settings(transition_);
		transition_settings_[transition_type_] = OBSData(now.Get()); // kept when switching back
	}
	const auto stored = transition_settings_.find(type);
	OBSSourceAutoRelease t = obs_source_create_private(type_of(type).c_str(), transition_name(type).c_str(),
							   stored != transition_settings_.end() ? stored->second.Get() : nullptr);
	if (!t)
		return false;
	wait_for_stinger(t);
	// Not running: the new transition simply shows the current scene.
	OBSSourceAutoRelease shown = obs_transition_get_active_source(transition_);
	obs_transition_set(t, shown);
	connect_transition(false);
	// libobs sizes a transition only in its tick. Put on the output between a tick and the frame's render it
	// draws nothing for that frame (black), so it is put there on the graphics thread, after the frame.
	obs_queue_task(
		OBS_TASK_GRAPHICS, [](void *source) { obs_set_output_source(0, static_cast<obs_source_t *>(source)); },
		t.Get(), true);
	transition_ = t.Get(); // the old one is released (it holds no scene once replaced on channel 0)
	transition_type_ = type;
	connect_transition(true);
	return true;
}

bool SceneCatalog::set_scene_transition(const std::string &scene_id, const std::string &type, uint32_t duration_ms,
					CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	if (!scene || is_group_id(scene_id) || is_portrait(scene_id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!type.empty() && !known_transition(type)) {
		err = make_error("invalid_params", "invalid", "transition");
		return false;
	}
	if (!type.empty() && (duration_ms < kMinDurationMs || duration_ms > kMaxDurationMs)) {
		err = make_error("invalid_params", "invalid", "durationMs");
		return false;
	}
	OBSDataAutoRelease p = obs_source_get_private_settings(obs_scene_get_source(scene));
	obs_data_set_string(p, "bsTransition", type.c_str());
	obs_data_set_int(p, "bsTransitionMs", type.empty() ? 0 : duration_ms);
	return true;
}

void SceneCatalog::scene_transition(const std::string &scene_id, std::string &type, uint32_t &duration_ms) const
{
	type.clear();
	duration_ms = 0;
	if (obs_scene_t *scene = find(scene_id)) {
		OBSDataAutoRelease p = obs_source_get_private_settings(obs_scene_get_source(scene));
		type = obs_data_get_string(p, "bsTransition");
		duration_ms = static_cast<uint32_t>(obs_data_get_int(p, "bsTransitionMs"));
	}
}

bool SceneCatalog::set_next_transition(const std::string &type, uint32_t duration_ms, CatalogError &err)
{
	if (!known_transition(type) || duration_ms < kMinDurationMs || duration_ms > kMaxDurationMs) {
		err = make_error("invalid_params", "invalid", "transition");
		return false;
	}
	next_type_ = type;
	next_ms_ = duration_ms;
	return true;
}

bool SceneCatalog::start_transition(const std::string &id)
{
	obs_scene_t *scene = find(id);
	if (!scene || !transition_ || is_group_id(id))
		return false;
	std::string type;
	uint32_t ms = 0;
	if (!next_type_.empty()) {
		type = next_type_;
		ms = next_ms_;
		next_type_.clear();
	} else {
		scene_transition(id, type, ms);
	}
	if (type.empty() || !known_transition(type) || ms < kMinDurationMs || ms > kMaxDurationMs || !use_transition(type)) {
		use_transition(default_type_);
		type = transition_type_;
		ms = default_ms_;
	}
	duration_ms_ = ms;
	transitioning_.store(true);
	OBSSourceAutoRelease target = program_source(scene);
	const bool ok = obs_transition_start(transition_, OBS_TRANSITION_MODE_AUTO, duration_ms_, target);
	if (ok)
		current_ = id;
	else
		transitioning_.store(false);
	host_log::info("scene select '%s': %s (%s %u ms)", id.c_str(), ok ? "transition started" : "FAILED", type.c_str(), ms);
	return ok;
}

bool SceneCatalog::tick()
{
	bool changed = false;
	if (tbar_ && !transitioning_.load()) { // ended by itself at the end of the bar
		tbar_ = false;
		tbar_from_source_ = nullptr;
		if (swap_)
			swap_to_ = tbar_from_;
		changed = true;
	}
	// Phase 6.1: Preview takes the old Program scene once the transition has ended (swap).
	if (!swap_to_.empty() && !transitioning_.load()) {
		const std::string to = swap_to_;
		swap_to_.clear();
		if (studio_ && find(to) && preview_ != to) {
			preview_ = to;
			show_preview(to);
			changed = true;
		}
	}
	if (!transitioning_.load() && transition_ && pending_.empty() && transition_type_ != default_type_) {
		use_transition(default_type_); // a scene's own transition is only for the switch to it
		duration_ms_ = default_ms_;
	}
	if (pending_.empty() || transitioning_.load())
		return changed;
	const std::string next = pending_;
	pending_.clear();
	if (!find(next) || current_scene_id() == next)
		return changed;
	return start_transition(next) || changed;
}

// ---------------------------------------------------------------- studio mode (Phase 6.1)

void SceneCatalog::show_preview(const std::string &id)
{
	if (preview_source_) {
		obs_source_dec_showing(preview_source_);
		preview_source_ = nullptr;
	}
	obs_scene_t *scene = id.empty() ? nullptr : find(id);
	if (!scene)
		return;
	preview_source_ = obs_scene_get_source(scene);
	obs_source_inc_showing(preview_source_);
}

OBSSourceAutoRelease SceneCatalog::program_source(obs_scene_t *scene) const
{
	if (studio_ && duplicate_) {
		obs_scene_t *copy = obs_scene_duplicate(scene, obs_source_get_name(obs_scene_get_source(scene)),
							duplicate_sources_ ? OBS_SCENE_DUP_PRIVATE_COPY : OBS_SCENE_DUP_PRIVATE_REFS);
		if (copy)
			return OBSSourceAutoRelease(obs_scene_get_source(copy)); // our reference
	}
	return OBSSourceAutoRelease(obs_source_get_ref(obs_scene_get_source(scene)));
}

bool SceneCatalog::program_is_copy() const
{
	if (!transition_)
		return false;
	OBSSourceAutoRelease active = obs_transition_get_active_source(transition_);
	return active && obs_obj_is_private(active.Get());
}

void SceneCatalog::set_studio_options(bool duplicate, bool duplicate_sources, bool vertical)
{
	// Turning duplication off puts the scene itself back on the program.
	if (duplicate_ && !duplicate && program_is_copy() && !transitioning_.load())
		if (obs_scene_t *scene = find(current_))
			obs_transition_set(transition_, obs_scene_get_source(scene));
	duplicate_ = duplicate;
	duplicate_sources_ = duplicate_sources;
	vertical_ = vertical;
}

bool SceneCatalog::set_studio(bool enabled)
{
	if (enabled == studio_)
		return true;
	if (!enabled) {
		cancel_tbar();
		if (program_is_copy() && !transitioning_.load())
			if (obs_scene_t *scene = find(current_scene_id()))
				obs_transition_set(transition_, obs_scene_get_source(scene));
		loaded_preview_ = preview_; // remembered for the next time
		studio_ = false;
		preview_.clear();
		swap_to_.clear();
		show_preview({});
		host_log::info("studio mode: off");
		return true;
	}
	if (!transition_ || scenes_.empty())
		return false;
	const std::string program = current_scene_id();
	std::string pick;
	if (!loaded_preview_.empty() && loaded_preview_ != program && find(loaded_preview_))
		pick = loaded_preview_;
	if (pick.empty() && scenes_.size() > 1) {
		// Safe default: a scene other than the one on air.
		size_t at = 0;
		for (size_t i = 0; i < scenes_.size(); ++i)
			if (scenes_[i].id == program)
				at = i;
		for (size_t i = 1; i < scenes_.size() && pick.empty(); ++i)
			if (const Scene &other = scenes_[(at + i) % scenes_.size()]; !other.portrait)
				pick = other.id;
	}
	if (pick.empty())
		pick = program;
	studio_ = true;
	preview_ = pick;
	show_preview(pick);
	host_log::info("studio mode: on (program '%s', preview '%s')", program.c_str(), pick.c_str());
	return true;
}

bool SceneCatalog::set_preview(const std::string &id, CatalogError &err)
{
	if (is_group_id(id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!studio_) {
		err = make_error("rejected", "studio_off");
		return false;
	}
	if (!find(id) || is_portrait(id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	cancel_tbar();
	swap_to_.clear(); // an explicit choice wins over a swap that was waiting for the transition's end
	if (preview_ == id)
		return true;
	preview_ = id;
	show_preview(id);
	return true;
}

bool SceneCatalog::transition_to_preview(CatalogError &err)
{
	if (!studio_ || !transition_) {
		err = make_error("rejected", "studio_off");
		return false;
	}
	if (transitioning_.load()) {
		err = make_error("rejected", "transitioning");
		return false;
	}
	const std::string program = current_scene_id();
	if (preview_ == program && !duplicate_) {
		err = make_error("rejected", "same_scene");
		return false;
	}
	pending_.clear();
	if (!start_transition(preview_)) {
		err = make_error("rejected", "transition_failed");
		return false;
	}
	if (swap_)
		swap_to_ = program;
	return true;
}

bool SceneCatalog::scene_shows(const std::string &scene_id, obs_source_t *target) const
{
	obs_scene_t *start = find(scene_id);
	if (!start || !target)
		return false;
	std::vector<obs_source_t *> stack{obs_scene_get_source(start)};
	std::vector<obs_source_t *> seen;
	while (!stack.empty()) {
		obs_source_t *s = stack.back();
		stack.pop_back();
		if (std::find(seen.begin(), seen.end(), s) != seen.end())
			continue;
		seen.push_back(s);
		for (obs_sceneitem_t *it : list_items(inner_scene(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (child == target)
				return true;
			if (is_container(child))
				stack.push_back(child);
		}
	}
	return false;
}

bool SceneCatalog::preview_is_live() const
{
	if (!studio_ || preview_.empty())
		return false;
	const std::string program = current_scene_id();
	if (program_is_copy())
		return false;
	if (program == preview_)
		return true;
	obs_scene_t *p = find(preview_);
	return p && scene_shows(program, obs_scene_get_source(p));
}

void SceneCatalog::collect_inputs(obs_source_t *scene_source, std::vector<obs_source_t *> &out) const
{
	std::vector<obs_source_t *> stack{scene_source};
	std::vector<obs_source_t *> seen;
	while (!stack.empty()) {
		obs_source_t *s = stack.back();
		stack.pop_back();
		if (std::find(seen.begin(), seen.end(), s) != seen.end())
			continue;
		seen.push_back(s);
		for (obs_sceneitem_t *it : list_items(inner_scene(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (is_container(child))
				stack.push_back(child);
			else if (std::find(out.begin(), out.end(), child) == out.end())
				out.push_back(child);
		}
	}
}

std::vector<std::string> SceneCatalog::shared_with_program() const
{
	std::vector<std::string> names;
	if (!studio_ || preview_.empty())
		return names;
	obs_scene_t *pv = find(preview_), *pg = find(current_scene_id());
	if (!pv || !pg || pv == pg)
		return names;
	std::vector<obs_source_t *> a, b;
	collect_inputs(obs_scene_get_source(pv), a);
	collect_inputs(obs_scene_get_source(pg), b);
	for (obs_source_t *s : a)
		if (std::find(b.begin(), b.end(), s) != b.end())
			names.push_back(obs_source_get_name(s));
	return names;
}

// ---------------------------------------------------------------- scenes

std::vector<SceneInfo> SceneCatalog::scenes() const
{
	std::vector<SceneInfo> out;
	for (const auto &e : scenes_)
		out.push_back({e.id, obs_source_get_name(obs_scene_get_source(e.scene)), e.portrait, e.portrait_id});
	return out;
}

std::string SceneCatalog::current_scene_id() const
{
	if (!transition_)
		return {};
	// The transition's active source is the scene being shown (or being
	// faded to), read back from libobs.
	OBSSourceAutoRelease active = obs_transition_get_active_source(transition_);
	for (const auto &e : scenes_)
		if (active.Get() == obs_scene_get_source(e.scene))
			return e.id;
	return current_;
}

bool SceneCatalog::select(const std::string &id)
{
	obs_scene_t *scene = find(id);
	if (!scene || !transition_ || is_group_id(id) || is_portrait(id))
		return false;
	if (transitioning_.load()) {
		// Repeated input during a transition: no restart (libobs would jump the
		// running one to its end). The latest other scene waits for the end.
		pending_ = current_scene_id() == id ? std::string() : id;
		if (!pending_.empty())
			host_log::info("scene select '%s': queued (transition running)", id.c_str());
		return true;
	}
	pending_.clear();
	if (current_scene_id() == id)
		return true;
	return start_transition(id);
}

bool SceneCatalog::create_scene(const std::string &name, std::string &out_id, CatalogError &err)
{
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	if (scenes_.size() >= kMaxScenes) {
		err = make_error("rejected", "limit", std::to_string(kMaxScenes));
		return false;
	}
	out_id = new_id("scene");
	obs_scene_t *scene = obs_scene_create(free_name(clean).c_str());
	Scene e{out_id, scene};
	obs_scene_release(scene);
	scenes_.push_back(std::move(e));
	host_log::info("scenes: scene '%s' created", out_id.c_str());
	return true;
}

bool SceneCatalog::remove_scene(const std::string &id, std::vector<std::string> &removed_sources, CatalogError &err)
{
	auto it = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == id; });
	if (it == scenes_.end()) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!it->portrait && std::count_if(scenes_.begin(), scenes_.end(), [](const Scene &e) { return !e.portrait; }) <= 1) {
		err = make_error("rejected", "last_scene");
		return false;
	}
	obs_source_t *scene_source = obs_scene_get_source(it->scene);
	std::string users;
	for (const auto *list : {&scenes_, &groups_})
	for (const auto &e : *list) {
		if (e.id == id)
			continue;
		for (obs_sceneitem_t *item : list_items(e.scene))
			if (obs_sceneitem_get_source(item) == scene_source) {
				users += (users.empty() ? "" : ", ") + std::string(obs_source_get_name(obs_scene_get_source(e.scene)));
				break;
			}
	}
	if (!users.empty()) {
		err = make_error("rejected", "scene_in_use", users);
		return false;
	}
	if (portrait_edit_ == id) {
		CatalogError ignore;
		edit_portrait({}, ignore);
	}
	if (pending_ == id)
		pending_.clear();
	if (transition_ && transitioning_.load()) {
		// Phase 5.5: a running transition may still draw the scene (as its
		// "from" side): cut to its destination first, then decide what is shown.
		// obs_transition_set ends it; force_stop then lets the plugin finish (the stinger releases its video).
		OBSSourceAutoRelease dest = obs_transition_get_active_source(transition_);
		obs_transition_set(transition_, dest);
		obs_transition_force_stop(transition_);
		transitioning_.store(false);
	}
	if (current_scene_id() == id && transition_) {
		// Cut (no fade) to a neighbour: a fade would still show the removed scene.
		const size_t pos = static_cast<size_t>(it - scenes_.begin());
		size_t pick = pos;
		for (size_t i = pos + 1; i < scenes_.size() && pick == pos; ++i)
			if (!scenes_[i].portrait)
				pick = i;
		for (size_t i = pos; i-- > 0 && pick == pos;)
			if (!scenes_[i].portrait)
				pick = i;
		const Scene &next = scenes_[pick];
		obs_transition_set(transition_, obs_scene_get_source(next.scene));
		current_ = next.id;
	}
	if (swap_to_ == id)
		swap_to_.clear();
	if (studio_ && preview_ == id) {
		// The scene being prepared is gone: Preview falls back to Program.
		preview_ = current_scene_id();
		show_preview(preview_);
	}
	if (loaded_preview_ == id)
		loaded_preview_.clear();
	std::vector<obs_source_t *> candidates;
	for (obs_sceneitem_t *item : list_items(it->scene))
		candidates.push_back(obs_sceneitem_get_source(item));
	OBSScene keep = it->scene; // alive until the orphan check below is done
	scenes_.erase(it);
	for (auto &e : scenes_)
		if (e.portrait_id == id)
			e.portrait_id.clear();
	obs_source_remove(scene_source); // D-18
	remove_orphans(candidates, removed_sources);
	keep = nullptr;
	host_log::info("scenes: scene '%s' removed (%zu source(s) no longer used)", id.c_str(), removed_sources.size());
	return true;
}

bool SceneCatalog::duplicate_scene(const std::string &id, const std::string &name, std::string &out_id, CatalogError &err)
{
	obs_scene_t *from = find(id);
	if (!from || is_group_id(id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!create_scene(name, out_id, err))
		return false;
	obs_scene_t *to = find(out_id);
	const auto original = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == id; });
	if (original->portrait) {
		obs_source_t *src_source = obs_scene_get_source(from);
		make_portrait(to, obs_source_get_width(src_source), obs_source_get_height(src_source));
		scenes_.back().portrait = true;
	} else {
		scenes_.back().portrait_id = original->portrait_id;
	}
	{
		OBSDataArrayAutoRelease filters = source_filters::save_filters(obs_scene_get_source(from));
		source_filters::load_filters(obs_scene_get_source(to), filters);
		std::string type;
		uint32_t ms = 0;
		scene_transition(id, type, ms);
		CatalogError ignore;
		if (!type.empty() && !original->portrait)
			set_scene_transition(out_id, type, ms, ignore);
	}
	// Same sources (shared), same item state; the copy goes right after the original.
	for (obs_sceneitem_t *item : list_items(from)) {
		obs_sceneitem_t *copy = obs_scene_add(to, obs_sceneitem_get_source(item));
		if (copy)
			copy_item_state(item, copy);
	}
	auto src = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == id; });
	CatalogError ignore;
	move_scene(out_id, static_cast<size_t>(src - scenes_.begin()) + 1, ignore);
	return true;
}

bool SceneCatalog::set_deinterlace(const std::string &source_id, const std::string &mode, const std::string &order, CatalogError &err)
{
	obs_source_t *src = source(source_id);
	if (!src) {
		err = make_error("not_found", "not_found", "source");
		return false;
	}
	const uint32_t flags = obs_source_get_output_flags(src);
	const int m = mode.empty() ? static_cast<int>(obs_source_get_deinterlace_mode(src)) : index_of(kDeinterlaceModes, mode.c_str());
	if (!(flags & OBS_SOURCE_ASYNC) || !(flags & OBS_SOURCE_VIDEO) || m < 0 || (!order.empty() && order != "top" && order != "bottom")) {
		err = make_error("invalid_params", "unsupported_property", "deinterlace");
		return false;
	}
	obs_source_set_deinterlace_mode(src, static_cast<obs_deinterlace_mode>(m));
	if (!order.empty())
		obs_source_set_deinterlace_field_order(src, order == "bottom" ? OBS_DEINTERLACE_FIELD_ORDER_BOTTOM : OBS_DEINTERLACE_FIELD_ORDER_TOP);
	return true;
}

std::vector<SceneCatalog::MissingFile> SceneCatalog::missing_files() const
{
	std::vector<MissingFile> out;
	const auto gone = [](const char *value) {
		if (!value || !*value || strstr(value, "://"))
			return false;
		std::error_code ec;
		return !std::filesystem::exists(std::filesystem::u8path(value), ec);
	};
	// The path settings of one source or filter.
	const auto check = [&](obs_source_t *src, const std::string &id, const char *name, const std::string &filter_name) {
		obs_properties_t *props = obs_source_properties(src);
		if (!props)
			return;
		OBSDataAutoRelease settings = obs_source_get_settings(src);
		obs_properties_apply_settings(props, settings); // hides what the current choices do not use
		for (obs_property_t *p = obs_properties_first(props); p; obs_property_next(&p)) {
			if (!obs_property_visible(p))
				continue;
			const char *property = obs_property_name(p);
			if (obs_property_get_type(p) == OBS_PROPERTY_PATH && obs_property_path_type(p) != OBS_PATH_FILE_SAVE) {
				const char *value = obs_data_get_string(settings, property);
				if (!gone(value))
					continue;
				const char *pattern = obs_property_path_filter(p);
				out.push_back({id, name, property, value, pattern ? pattern : "",
					       obs_property_path_type(p) == OBS_PATH_DIRECTORY, filter_name});
			} else if (obs_property_get_type(p) == OBS_PROPERTY_EDITABLE_LIST &&
				   obs_property_editable_list_type(p) != OBS_EDITABLE_LIST_TYPE_STRINGS) {
				OBSDataArrayAutoRelease list = obs_data_get_array(settings, property);
				for (size_t i = 0; i < obs_data_array_count(list); ++i) {
					OBSDataAutoRelease one = obs_data_array_item(list, i);
					const char *value = obs_data_get_string(one, "value");
					if (!gone(value))
						continue;
					const char *pattern = obs_property_editable_list_filter(p);
					out.push_back({id, name, property, value, pattern ? pattern : "", false, filter_name,
						       static_cast<int>(i)});
				}
			}
		}
		obs_properties_destroy(props);
	};
	const auto check_filters = [&](obs_source_t *owner, const std::string &id) {
		std::vector<obs_source_t *> filters;
		obs_source_enum_filters(
			owner, [](obs_source_t *, obs_source_t *f, void *p) { static_cast<std::vector<obs_source_t *> *>(p)->push_back(f); },
			&filters);
		for (obs_source_t *f : filters)
			check(f, id, obs_source_get_name(owner), obs_source_get_name(f));
	};
	for (const auto &in : inputs_) {
		check(in.source, in.id, obs_source_get_name(in.source), {});
		check_filters(in.source, in.id);
	}
	for (const auto *list : {&scenes_, &groups_})
		for (const auto &e : *list)
			check_filters(obs_scene_get_source(e.scene), e.id);
	return out;
}

bool SceneCatalog::relink_file(const std::string &source_id, const std::string &filter_name, const std::string &property,
			       int index, const std::string &path, CatalogError &err)
{
	// Only an entry that is missing now can be pointed elsewhere.
	const auto now = missing_files();
	const bool known = std::any_of(now.begin(), now.end(), [&](const MissingFile &m) {
		return m.source_id == source_id && m.filter_name == filter_name && m.property == property && m.index == index;
	});
	obs_source_t *src = known ? source(source_id) : nullptr;
	OBSSourceAutoRelease filter = src && !filter_name.empty() ? obs_source_get_filter_by_name(src, filter_name.c_str()) : nullptr;
	if (!filter_name.empty())
		src = filter;
	std::error_code ec;
	if (!src || !std::filesystem::exists(std::filesystem::u8path(path), ec)) {
		err = make_error("not_found", "not_found", "file");
		return false;
	}
	OBSDataAutoRelease settings = obs_source_get_settings(src);
	OBSDataAutoRelease change = obs_data_create();
	if (index < 0) {
		obs_data_set_string(change, property.c_str(), path.c_str());
	} else {
		OBSDataArrayAutoRelease from = obs_data_get_array(settings, property.c_str());
		OBSDataArrayAutoRelease to = obs_data_array_create();
		for (size_t i = 0; i < obs_data_array_count(from); ++i) {
			OBSDataAutoRelease one = obs_data_array_item(from, i);
			OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(one));
			if (static_cast<int>(i) == index)
				obs_data_set_string(copy, "value", path.c_str());
			obs_data_array_push_back(to, copy);
		}
		obs_data_set_array(change, property.c_str(), to);
	}
	obs_source_update(src, change);
	return true;
}

bool SceneCatalog::set_item_extras(const std::string &scene_id, int64_t item_id, obs_data_t *change, CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	// An empty string means "remove", so presence is what counts (libobs calls "" no user value).
	const auto given = [change](const char *key) {
		obs_data_item_t *found = obs_data_item_byname(change, key);
		const bool is = found != nullptr;
		obs_data_item_release(&found);
		return is;
	};
	const auto known = [&](const char *key, const auto &list) {
		const char *v = obs_data_get_string(change, key);
		return !given(key) || !*v || index_of(list, v) >= 0;
	};
	if (!known("showTransition", kItemTransitions) || !known("hideTransition", kItemTransitions) || !known("color", kLabelColors)) {
		err = make_error("invalid_params", "unsupported_property", "item");
		return false;
	}
	long long ms = obs_data_get_int(change, "durationMs");
	if (ms <= 0) {
		obs_source_t *t = obs_sceneitem_get_transition(item, true);
		ms = obs_sceneitem_get_transition_duration(item, t != nullptr);
		if (ms <= 0)
			ms = 300;
	}
	for (const bool show : {true, false}) {
		const char *key = show ? "showTransition" : "hideTransition";
		obs_source_t *now = obs_sceneitem_get_transition(item, show);
		const std::string type = given(key) ? obs_data_get_string(change, key) : now ? obs_source_get_id(now) : "";
		set_transition_of(item, show, type.c_str(), ms);
	}
	if (given("color")) {
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		obs_data_set_string(p, "color", obs_data_get_string(change, "color"));
	}
	return true;
}

bool SceneCatalog::is_portrait(const std::string &id) const
{
	return std::any_of(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.portrait && e.id == id; });
}

// The size is part of the scene's own settings; libobs applies it through the source's "load".
void SceneCatalog::make_portrait(obs_scene_t *scene, uint32_t width, uint32_t height)
{
	obs_source_t *source = obs_scene_get_source(scene);
	OBSDataAutoRelease settings = obs_source_get_settings(source);
	obs_data_set_bool(settings, "custom_size", true);
	obs_data_set_int(settings, "cx", width);
	obs_data_set_int(settings, "cy", height);
	obs_source_load(source);
}

bool SceneCatalog::create_portrait(const std::string &from_id, const std::string &name, std::string &out_id, CatalogError &err)
{
	obs_scene_t *from = find(from_id);
	obs_video_info ovi{};
	if (!from || is_group_id(from_id) || is_portrait(from_id) || !obs_get_video_info(&ovi)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!create_scene(name, out_id, err))
		return false;
	obs_scene_t *to = find(out_id);
	const uint32_t w = std::min(ovi.base_width, ovi.base_height), h = std::max(ovi.base_width, ovi.base_height);
	make_portrait(to, w, h);
	scenes_.back().portrait = true;
	for (obs_sceneitem_t *item : list_items(from)) { // bottom first: the same stacking order
		obs_sceneitem_t *copy = obs_scene_add(to, obs_sceneitem_get_source(item));
		if (!copy)
			continue;
		copy_item_state(item, copy);
		OBSDataAutoRelease motion = obs_sceneitem_get_private_settings(copy);
		obs_data_erase(motion, "animate"); // a motion laid out for the landscape picture
		vec2 pos, bounds;
		vec2_set(&pos, 0.0f, 0.0f);
		vec2_set(&bounds, static_cast<float>(w), static_cast<float>(h));
		obs_sceneitem_set_alignment(copy, OBS_ALIGN_LEFT | OBS_ALIGN_TOP);
		obs_sceneitem_set_pos(copy, &pos);
		obs_sceneitem_set_rot(copy, 0.0f);
		obs_sceneitem_set_bounds_type(copy, OBS_BOUNDS_SCALE_INNER);
		obs_sceneitem_set_bounds_alignment(copy, OBS_ALIGN_CENTER);
		obs_sceneitem_set_bounds(copy, &bounds);
	}
	for (auto &e : scenes_)
		if (e.id == from_id)
			e.portrait_id = out_id;
	host_log::info("scenes: portrait scene '%s' (%ux%u) paired with '%s'", out_id.c_str(), w, h, from_id.c_str());
	return true;
}

bool SceneCatalog::link_portrait(const std::string &id, const std::string &portrait_id, CatalogError &err)
{
	auto it = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == id && !e.portrait; });
	if (it == scenes_.end() || (!portrait_id.empty() && !is_portrait(portrait_id))) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	it->portrait_id = portrait_id;
	return true;
}

bool SceneCatalog::edit_portrait(const std::string &id, CatalogError &err)
{
	if (!id.empty() && !is_portrait(id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (id == portrait_edit_)
		return true;
	if (portrait_edit_source_)
		obs_source_dec_showing(portrait_edit_source_);
	portrait_edit_ = id;
	portrait_edit_source_ = id.empty() ? nullptr : obs_scene_get_source(find(id));
	if (portrait_edit_source_)
		obs_source_inc_showing(portrait_edit_source_);
	return true;
}

obs_source_t *SceneCatalog::portrait_for_program() const
{
	const std::string program = on_air_scene_id(); // the vertical picture moves when the T-bar reaches the end
	for (const auto &e : scenes_)
		if (e.id == program && !e.portrait_id.empty())
			if (obs_scene_t *scene = find(e.portrait_id))
				return obs_scene_get_source(scene);
	return nullptr;
}

bool SceneCatalog::move_scene(const std::string &id, size_t index, CatalogError &err)
{
	auto it = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == id; });
	if (it == scenes_.end()) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	Scene e = std::move(*it);
	scenes_.erase(it);
	index = std::min(index, scenes_.size());
	scenes_.insert(scenes_.begin() + static_cast<std::ptrdiff_t>(index), std::move(e));
	return true;
}

// ---------------------------------------------------------------- items and sources

SceneItemInfo SceneCatalog::describe(obs_sceneitem_t *item) const
{
	SceneItemInfo info;
	obs_source_t *src = obs_sceneitem_get_source(item); // borrowed
	info.item_id = obs_sceneitem_get_id(item);
	info.source_id = id_of(src);
	info.name = obs_source_get_name(src);
	const char *type = obs_source_get_id(src);
	info.source_type = type ? type : "";
	const char *display = type ? obs_source_get_display_name(type) : nullptr;
	info.source_type_name = display ? display : info.source_type;
	info.visible = obs_sceneitem_visible(item);
	info.locked = obs_sceneitem_locked(item);
	info.has_audio = (obs_source_get_output_flags(src) & OBS_SOURCE_AUDIO) != 0;
	info.is_scene = obs_source_is_scene(src);
	info.is_group = obs_source_is_group(src);
	info.blend_mode = name_of(kBlendModes, obs_sceneitem_get_blending_mode(item));
	info.blend_method = name_of(kBlendMethods, obs_sceneitem_get_blending_method(item));
	obs_source_t *shown = obs_sceneitem_get_source(item);
	for (const bool show : {true, false})
		if (obs_source_t *t = obs_sceneitem_get_transition(item, show)) {
			(show ? info.show_transition : info.hide_transition) = obs_source_get_id(t);
			info.transition_ms = static_cast<int>(obs_sceneitem_get_transition_duration(item, show));
		}
	{
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		info.color = obs_data_get_string(p, "color");
	}
	const uint32_t flags = obs_source_get_output_flags(shown);
	if ((flags & OBS_SOURCE_ASYNC) && (flags & OBS_SOURCE_VIDEO)) {
		info.deinterlace_mode = name_of(kDeinterlaceModes, obs_source_get_deinterlace_mode(shown));
		info.deinterlace_order = obs_source_get_deinterlace_field_order(shown) == OBS_DEINTERLACE_FIELD_ORDER_BOTTOM ? "bottom" : "top";
	}
	info.scale_filter = name_of(kScaleFilters, obs_sceneitem_get_scale_filter(item));
	info.uses = uses_of(src);
	info.width = obs_source_get_width(src);
	info.height = obs_source_get_height(src);
	return info;
}

std::vector<SceneItemInfo> SceneCatalog::items(const std::string &scene_id) const
{
	std::vector<SceneItemInfo> out;
	const auto list = list_items(find(scene_id));
	// libobs lists bottom to top; the UI shows top first.
	for (auto it = list.rbegin(); it != list.rend(); ++it)
		out.push_back(describe(*it));
	return out;
}

bool SceneCatalog::item(const std::string &scene_id, int64_t item_id, SceneItemInfo &out) const
{
	obs_sceneitem_t *it = find_item(scene_id, item_id);
	if (!it)
		return false;
	out = describe(it);
	return true;
}

std::vector<SourceInfo> SceneCatalog::sources() const
{
	std::vector<SourceInfo> out;
	const auto add = [&](const std::string &id, obs_source_t *s) {
		SourceInfo i;
		i.id = id;
		i.name = obs_source_get_name(s);
		i.type = obs_source_get_id(s);
		const char *display = obs_source_get_display_name(i.type.c_str());
		i.type_name = display ? display : i.type;
		i.is_scene = obs_source_is_scene(s);
		i.has_audio = (obs_source_get_output_flags(s) & OBS_SOURCE_AUDIO) != 0;
		i.uses = uses_of(s);
		out.push_back(std::move(i));
	};
	for (const auto &in : inputs_)
		add(in.id, in.source);
	for (const auto &e : scenes_)
		add(e.id, obs_scene_get_source(e.scene));
	return out;
}

void SceneCatalog::allow_plugin_type(const std::string &id)
{
	plugin_types().insert(id);
}

std::vector<SourceTypeInfo> SceneCatalog::source_types()
{
	std::vector<SourceTypeInfo> out;
	for (const auto &t : kTypes) {
		SourceTypeInfo i;
		i.category = t.category;
		i.id = versioned_id(t.unversioned);
		i.available = !i.id.empty();
		i.deferred = t.deferred;
		if (i.available) {
			const char *display = obs_source_get_display_name(i.id.c_str());
			i.name = display ? display : i.id;
			const uint32_t flags = obs_get_source_output_flags(i.id.c_str());
			i.has_audio = (flags & OBS_SOURCE_AUDIO) != 0;
			i.has_video = (flags & OBS_SOURCE_VIDEO) != 0;
		}
		out.push_back(std::move(i));
	}
	for (const auto &id : plugin_types()) {
		SourceTypeInfo i;
		i.category = "plugin";
		i.id = id;
		i.available = true;
		const char *display = obs_source_get_display_name(id.c_str());
		i.name = display ? display : id;
		const uint32_t flags = obs_get_source_output_flags(id.c_str());
		i.has_audio = (flags & OBS_SOURCE_AUDIO) != 0;
		i.has_video = (flags & OBS_SOURCE_VIDEO) != 0;
		out.push_back(std::move(i));
	}
	SourceTypeInfo scene;
	scene.category = "scene";
	scene.id = "scene";
	scene.available = true;
	const char *display = obs_source_get_display_name("scene");
	scene.name = display ? display : "Scene";
	scene.has_video = true;
	out.push_back(std::move(scene));
	return out;
}

bool SceneCatalog::rename(const std::string &source_id, const std::string &name, CatalogError &err)
{
	obs_source_t *src = source(source_id);
	if (!src) {
		err = make_error("not_found", "not_found", "source");
		return false;
	}
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	if (clean == obs_source_get_name(src))
		return true;
	if (name_taken(clean, src)) {
		err = make_error("rejected", "name_taken", clean);
		return false;
	}
	obs_source_set_name(src, clean.c_str());
	return true;
}

bool SceneCatalog::create_input(const std::string &scene_id, const std::string &type, const std::string &name,
				obs_data_t *settings, const ValidateFn &validate, std::string &out_source_id,
				int64_t &out_item_id, CatalogError &err, obs_data_t *initial)
{
	obs_scene_t *scene = find(scene_id);
	if (!scene) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	const SourceTypeInfo *offered = nullptr;
	const auto types = source_types();
	for (const auto &t : types)
		if (t.id == type && t.category != "scene")
			offered = &t;
	if (!offered || !offered->available) {
		err = make_error("invalid_params", "unsupported_type", type);
		return false;
	}
	if (offered->deferred) {
		err = make_error("rejected", "deferred_type", type);
		return false;
	}
	if (inputs_.size() >= kMaxSources) {
		err = make_error("rejected", "limit", std::to_string(kMaxSources));
		return false;
	}
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	// `initial` goes into the creation itself: an audio device source never
	// opens its default device before the chosen one (Phase 5.4).
	OBSSourceAutoRelease src = obs_source_create(type.c_str(), free_name(clean).c_str(), initial, nullptr);
	if (!src) {
		err = make_error("rejected", "create_failed", type);
		return false;
	}
	// Settings go in before the source is shown anywhere (e.g. a capture
	// source never starts with its default target).
	if (settings && validate && !validate(src, settings, err)) {
		obs_source_remove(src);
		return false;
	}
	obs_sceneitem_t *item = add_item(scene, src);
	if (!item) {
		obs_source_remove(src);
		err = make_error("rejected", "create_failed", type);
		return false;
	}
	out_source_id = new_id("src");
	out_item_id = obs_sceneitem_get_id(item);
	inputs_.push_back({out_source_id, src.Get()});
	host_log::info("scenes: source '%s' (%s) created in '%s'", out_source_id.c_str(), type.c_str(), scene_id.c_str());
	return true;
}

bool SceneCatalog::would_cycle(const std::string &scene_id, const std::string &source_id) const
{
	obs_scene_t *target = find(scene_id);
	obs_source_t *src = source(source_id);
	if (!target || !src || !is_container(src))
		return false;
	obs_source_t *target_source = obs_scene_get_source(target);
	// Does `src` (a scene) show `target`, directly or through nested scenes?
	std::vector<obs_source_t *> stack{src};
	std::vector<obs_source_t *> seen;
	while (!stack.empty()) {
		obs_source_t *s = stack.back();
		stack.pop_back();
		if (s == target_source)
			return true;
		if (std::find(seen.begin(), seen.end(), s) != seen.end())
			continue;
		seen.push_back(s);
		for (obs_sceneitem_t *it : list_items(inner_scene(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (is_container(child))
				stack.push_back(child);
		}
	}
	return false;
}

bool SceneCatalog::add_existing(const std::string &scene_id, const std::string &source_id, int64_t &out_item_id,
				CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	obs_source_t *src = source(source_id);
	if (!scene || !src) {
		err = make_error("not_found", "not_found", scene ? "source" : "scene");
		return false;
	}
	if (would_cycle(scene_id, source_id)) {
		err = make_error("rejected", "cycle", obs_source_get_name(src));
		return false;
	}
	if (obs_source_is_group(src) && (is_group_id(scene_id) || shows_group(scene, src))) {
		err = make_error("rejected", is_group_id(scene_id) ? "group_in_group" : "group_twice");
		return false;
	}
	obs_sceneitem_t *item = add_item(scene, src); // libobs checks cycles too
	if (!item) {
		err = make_error("rejected", "cycle", obs_source_get_name(src));
		return false;
	}
	out_item_id = obs_sceneitem_get_id(item);
	return true;
}

void SceneCatalog::remove_orphans(const std::vector<obs_source_t *> &candidates, std::vector<std::string> &removed)
{
	for (obs_source_t *c : candidates) {
		auto g = std::find_if(groups_.begin(), groups_.end(),
				      [&](const Scene &e) { return obs_scene_get_source(e.scene) == c; });
		if (g != groups_.end()) {
			if (uses_of(c) > 0)
				continue;
			std::vector<obs_source_t *> children;
			for (obs_sceneitem_t *child : list_items(g->scene))
				children.push_back(obs_sceneitem_get_source(child));
			OBSScene keep = g->scene;
			removed.push_back(g->id);
			groups_.erase(g);
			obs_source_remove(c);
			remove_orphans(children, removed);
			continue;
		}
		auto it = std::find_if(inputs_.begin(), inputs_.end(), [&](const Input &i) { return i.source.Get() == c; });
		if (it == inputs_.end() || uses_of(c) > 0)
			continue;
		removed.push_back(it->id);
		OBSSource keep = it->source;
		inputs_.erase(it);
		obs_source_remove(keep); // D-18
	}
}

obs_data_t *SceneCatalog::input_state(const std::string &source_id) const
{
	for (const auto &in : inputs_)
		if (in.id == source_id)
			return save_input(in, [](const std::string &s) { return s; });
	return nullptr;
}

bool SceneCatalog::apply_input(obs_data_t *state)
{
	obs_source_t *src = state ? source(obs_data_get_string(state, "id")) : nullptr;
	if (!src)
		return false;
	OBSDataAutoRelease settings = obs_data_get_obj(state, "settings");
	OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(settings));
	obs_source_reset_settings(src, copy);
	std::vector<obs_source_t *> filters;
	obs_source_enum_filters(
		src, [](obs_source_t *, obs_source_t *f, void *p) { static_cast<std::vector<obs_source_t *> *>(p)->push_back(f); },
		&filters);
	for (obs_source_t *f : filters)
		obs_source_filter_remove(src, f);
	OBSDataArrayAutoRelease saved = obs_data_get_array(state, "filters");
	source_filters::load_filters(src, saved);
	return true;
}

obs_data_t *SceneCatalog::content(const std::string &scene_id) const
{
	obs_data_t *d = layout(scene_id);
	if (!d)
		return nullptr;
	OBSDataArrayAutoRelease inputs = obs_data_array_create();
	std::set<std::string> seen;
	const auto add = [&](obs_data_t *holder) {
		OBSDataArrayAutoRelease items = obs_data_get_array(holder, "items");
		for (size_t i = 0; i < obs_data_array_count(items); ++i) {
			OBSDataAutoRelease it = obs_data_array_item(items, i);
			const std::string ref = obs_data_get_string(it, "source");
			if (!seen.insert(ref).second)
				continue;
			if (OBSDataAutoRelease state = input_state(ref))
				obs_data_array_push_back(inputs, state);
		}
	};
	add(d);
	OBSDataArrayAutoRelease groups = obs_data_get_array(d, "groups");
	for (size_t i = 0; i < obs_data_array_count(groups); ++i) {
		OBSDataAutoRelease g = obs_data_array_item(groups, i);
		add(g);
	}
	obs_data_set_array(d, "inputs", inputs);
	return d;
}

bool SceneCatalog::restore_content(const std::string &scene_id, obs_data_t *content, std::vector<std::string> &removed_sources)
{
	obs_scene_t *scene = find(scene_id);
	if (!scene || is_group_id(scene_id) || !content)
		return false;
	OBSDataArrayAutoRelease inputs = obs_data_get_array(content, "inputs");
	for (size_t i = 0; i < obs_data_array_count(inputs); ++i) {
		OBSDataAutoRelease state = obs_data_array_item(inputs, i);
		if (!source(obs_data_get_string(state, "id")))
			load_input(state, [](const std::string &s) { return s; });
	}
	std::vector<OBSSource> before;
	for (obs_sceneitem_t *it : list_items(scene))
		before.emplace_back(obs_sceneitem_get_source(it));
	if (!restore_layout(scene_id, content))
		return false;
	std::vector<obs_source_t *> candidates(before.begin(), before.end());
	remove_orphans(candidates, removed_sources);
	return true;
}

obs_data_t *SceneCatalog::scene_snapshot(const std::string &scene_id) const
{
	const auto found = std::find_if(scenes_.begin(), scenes_.end(), [&](const Scene &e) { return e.id == scene_id; });
	obs_data_t *d = found == scenes_.end() ? nullptr : content(scene_id);
	if (!d)
		return nullptr;
	obs_source_t *source = obs_scene_get_source(found->scene);
	obs_data_set_string(d, "name", obs_source_get_name(source));
	obs_data_set_int(d, "index", found - scenes_.begin());
	obs_data_set_bool(d, "wasEdit", edit_scene_id() == scene_id);
	// libobs numbers new items after the last number the scene gave out.
	obs_source_save(source);
	OBSDataAutoRelease settings = obs_source_get_settings(source);
	obs_data_set_int(d, "idCounter", obs_data_get_int(settings, "id_counter"));
	save_scene_filters(source, d);
	std::string type;
	uint32_t ms = 0;
	scene_transition(scene_id, type, ms);
	obs_data_set_string(d, "transitionType", type.c_str());
	obs_data_set_int(d, "transitionMs", ms);
	obs_data_set_bool(d, "portrait", found->portrait);
	obs_data_set_int(d, "width", obs_source_get_width(source));
	obs_data_set_int(d, "height", obs_source_get_height(source));
	obs_data_set_string(d, "portraitSceneId", found->portrait_id.c_str());
	OBSDataArrayAutoRelease linked = obs_data_array_create();
	for (const auto &e : scenes_)
		if (e.portrait_id == scene_id) {
			OBSDataAutoRelease one = obs_data_create();
			obs_data_set_string(one, "id", e.id.c_str());
			obs_data_array_push_back(linked, one);
		}
	obs_data_set_array(d, "linked", linked);
	obs_data_set_string(d, "sceneId", scene_id.c_str());
	return d;
}

bool SceneCatalog::restore_scene(obs_data_t *snapshot)
{
	const std::string id = snapshot ? obs_data_get_string(snapshot, "sceneId") : "";
	if (id.empty() || source(id) || scenes_.size() >= kMaxScenes)
		return false;
	obs_scene_t *scene = obs_scene_create(free_name(obs_data_get_string(snapshot, "name")).c_str());
	if (!scene)
		return false;
	Scene e{id, scene};
	obs_scene_release(scene);
	scenes_.push_back(std::move(e));
	if (obs_data_get_bool(snapshot, "portrait")) {
		make_portrait(scene, static_cast<uint32_t>(obs_data_get_int(snapshot, "width")),
			      static_cast<uint32_t>(obs_data_get_int(snapshot, "height")));
		scenes_.back().portrait = true;
	}
	scenes_.back().portrait_id = obs_data_get_string(snapshot, "portraitSceneId");
	{
		obs_source_t *src = obs_scene_get_source(scene);
		OBSDataAutoRelease settings = obs_source_get_settings(src);
		obs_data_set_int(settings, "id_counter", obs_data_get_int(snapshot, "idCounter"));
		obs_source_load(src);
		OBSDataArrayAutoRelease filters = obs_data_get_array(snapshot, "filters");
		source_filters::load_filters(src, filters);
	}
	std::vector<std::string> gone;
	const bool ok = restore_content(id, snapshot, gone);
	CatalogError ignore;
	move_scene(id, static_cast<size_t>(obs_data_get_int(snapshot, "index")), ignore);
	if (const char *type = obs_data_get_string(snapshot, "transitionType"); *type)
		set_scene_transition(id, type, static_cast<uint32_t>(obs_data_get_int(snapshot, "transitionMs")), ignore);
	OBSDataArrayAutoRelease linked = obs_data_get_array(snapshot, "linked");
	for (size_t i = 0; i < obs_data_array_count(linked); ++i) {
		OBSDataAutoRelease one = obs_data_array_item(linked, i);
		for (auto &other : scenes_)
			if (other.id == obs_data_get_string(one, "id") && other.portrait_id.empty())
				other.portrait_id = id;
	}
	if (obs_data_get_bool(snapshot, "wasEdit")) {
		if (studio_)
			set_preview(id, ignore);
		else
			select(id);
	}
	return ok;
}

bool SceneCatalog::remove_item(const std::string &scene_id, int64_t item_id, std::vector<std::string> &removed_sources,
			       CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	OBSSource src = obs_sceneitem_get_source(item); // keep a reference past the item
	obs_sceneitem_remove(item);
	remove_orphans({src.Get()}, removed_sources);
	return true;
}

OBSSource SceneCatalog::copy_of(obs_source_t *src, const std::string &name, std::string &out_id, CatalogError &err)
{
	if (obs_source_is_scene(src) || obs_source_is_group(src) ||
	    (obs_source_get_output_flags(src) & OBS_SOURCE_DO_NOT_DUPLICATE)) {
		err = make_error("rejected", "not_duplicable", obs_source_get_name(src));
		return {};
	}
	if (inputs_.size() >= kMaxSources) {
		err = make_error("rejected", "limit", std::to_string(kMaxSources));
		return {};
	}
	// A deep copy of the settings (obs_source_duplicate shares nested objects such as fonts).
	OBSDataAutoRelease settings = obs_source_get_settings(src);
	OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(settings));
	OBSSourceAutoRelease dup = obs_source_create(obs_source_get_id(src), free_name(name).c_str(), copy, nullptr);
	if (!dup) {
		err = make_error("rejected", "create_failed", obs_source_get_id(src));
		return {};
	}
	obs_source_set_volume(dup, obs_source_get_volume(src));
	obs_source_set_muted(dup, obs_source_muted(src));
	audio_source::apply(dup, audio_source::read(src)); // Phase 5.4: monitoring, tracks, ... and filters
	OBSDataArrayAutoRelease filters = source_filters::save_filters(src);
	source_filters::load_filters(dup, filters);
	out_id = new_id("src");
	inputs_.push_back({out_id, dup.Get()});
	return OBSSource(dup.Get());
}

// ---------------------------------------------------------------- groups

// Items moved into a group keep the id they had, so ids assigned by the group
// itself would collide with them: ours come from a range no scene counter reaches.
// OBS allows one item of a group per scene: a second one would drift when an item inside changes.
bool SceneCatalog::shows_group(obs_scene_t *scene, obs_source_t *source) const
{
	if (!obs_source_is_group(source))
		return false;
	for (obs_sceneitem_t *it : list_items(scene))
		if (obs_sceneitem_get_source(it) == source)
			return true;
	return false;
}

int64_t SceneCatalog::free_group_item_id(obs_scene_t *group, const obs_sceneitem_t *except)
{
	int64_t id = next_group_item_id_;
	for (obs_sceneitem_t *it : list_items(group))
		if (it != except)
			id = std::max(id, obs_sceneitem_get_id(it) + 1);
	next_group_item_id_ = id + 1;
	return id;
}

obs_sceneitem_t *SceneCatalog::add_item(obs_scene_t *scene, obs_source_t *src)
{
	obs_sceneitem_t *item = obs_scene_add(scene, src);
	if (item && obs_source_is_group(obs_scene_get_source(scene)))
		obs_sceneitem_set_id(item, free_group_item_id(scene, item));
	return item;
}

void SceneCatalog::add_group_entry(const std::string &id, obs_scene_t *scene)
{
	groups_.push_back(Scene{id, scene}); // OBSScene takes its own reference
}

bool SceneCatalog::group_items(const std::string &scene_id, const std::vector<int64_t> &item_ids, const std::string &name,
			       std::string &out_group_id, int64_t &out_item_id, CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	if (!scene || is_group_id(scene_id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	std::vector<obs_sceneitem_t *> chosen; // bottom to top, as libobs links them
	for (obs_sceneitem_t *it : list_items(scene))
		if (std::find(item_ids.begin(), item_ids.end(), obs_sceneitem_get_id(it)) != item_ids.end()) {
			if (obs_sceneitem_is_group(it)) {
				err = make_error("rejected", "group_in_group");
				return false;
			}
			chosen.push_back(it);
		}
	if (chosen.empty() || chosen.size() != item_ids.size()) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	if (groups_.size() >= kMaxScenes) { // the loader keeps no more than this
		err = make_error("rejected", "limit", "groups");
		return false;
	}
	std::string clean;
	if (!check_name(name, clean, err))
		return false;
	obs_sceneitem_t *group = obs_scene_insert_group2(scene, free_name(clean).c_str(), chosen.data(), chosen.size(), true);
	if (!group) {
		err = make_error("rejected", "create_failed", "group");
		return false;
	}
	out_group_id = new_id("group");
	add_group_entry(out_group_id, obs_sceneitem_group_get_scene(group));
	out_item_id = obs_sceneitem_get_id(group);
	host_log::info("scenes: group '%s' of %zu item(s)", out_group_id.c_str(), chosen.size());
	return true;
}

bool SceneCatalog::ungroup(const std::string &scene_id, int64_t item_id, std::vector<std::string> &removed_sources,
			   CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item || !obs_sceneitem_is_group(item)) {
		err = make_error("not_found", "not_found", "group");
		return false;
	}
	OBSSource group = obs_sceneitem_get_source(item);
	// libobs moves copies of the items into the scene and leaves the group itself untouched
	// for other scenes that show it.
	obs_sceneitem_group_ungroup2(item, true);
	remove_orphans({group.Get()}, removed_sources);
	return true;
}

bool SceneCatalog::move_into_group(const std::string &scene_id, int64_t group_item_id, int64_t item_id, CatalogError &err)
{
	obs_sceneitem_t *group = find_item(scene_id, group_item_id);
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!group || !item || !obs_sceneitem_is_group(group)) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	if (obs_sceneitem_is_group(item)) {
		err = make_error("rejected", "group_in_group");
		return false;
	}
	const std::string group_id = id_of(obs_sceneitem_get_source(group));
	const std::string child = id_of(obs_sceneitem_get_source(item));
	if (would_cycle(group_id, child)) {
		err = make_error("rejected", "cycle", obs_source_get_name(obs_sceneitem_get_source(item)));
		return false;
	}
	// libobs (33.0.3) keeps the numbers as they were, now read relative to the group: put the
	// item where it was on screen by taking the group's own transform out of them.
	obs_transform_info info;
	obs_sceneitem_get_info2(item, &info);
	matrix4 draw, inverse;
	obs_sceneitem_get_draw_transform(group, &draw);
	matrix4_inv(&inverse, &draw);
	vec3 pos;
	vec3_set(&pos, info.pos.x, info.pos.y, 0.0f);
	vec3_transform(&pos, &pos, &inverse);
	const float sx = std::hypot(draw.x.x, draw.x.y), sy = std::hypot(draw.y.x, draw.y.y);
	info.pos.x = pos.x;
	info.pos.y = pos.y;
	if (sx > 0.0f && sy > 0.0f) {
		info.scale.x /= sx;
		info.scale.y /= sy;
		info.bounds.x /= sx;
		info.bounds.y /= sy;
	}
	info.rot -= obs_sceneitem_get_rot(group);
	obs_sceneitem_defer_group_resize_begin(group);
	obs_sceneitem_group_add_item(group, item);
	obs_sceneitem_set_id(item, free_group_item_id(obs_sceneitem_group_get_scene(group), item));
	obs_sceneitem_set_info2(item, &info);
	obs_sceneitem_defer_group_resize_end(group);
	return true;
}

bool SceneCatalog::move_out_of_group(const std::string &scene_id, int64_t group_item_id, int64_t item_id, CatalogError &err)
{
	obs_sceneitem_t *group = find_item(scene_id, group_item_id);
	if (!group || !obs_sceneitem_is_group(group)) {
		err = make_error("not_found", "not_found", "group");
		return false;
	}
	const std::string group_id = id_of(obs_sceneitem_get_source(group));
	obs_sceneitem_t *item = find_item(group_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	obs_sceneitem_group_remove_item(group, item);
	// Back in the scene: keep its id clear of the scene's own items.
	int64_t id = next_moved_item_id_;
	for (obs_sceneitem_t *it : list_items(find(scene_id)))
		if (it != item)
			id = std::max(id, obs_sceneitem_get_id(it) + 1);
	next_moved_item_id_ = id + 1;
	obs_sceneitem_set_id(item, id);
	return true;
}

std::string SceneCatalog::group_of(obs_sceneitem_t *item) const
{
	obs_source_t *src = item ? obs_sceneitem_get_source(item) : nullptr;
	return src && obs_source_is_group(src) ? id_of(src) : std::string();
}

std::vector<std::pair<std::string, int64_t>> SceneCatalog::group_uses(const std::string &group_id) const
{
	std::vector<std::pair<std::string, int64_t>> out;
	obs_source_t *group = source(group_id);
	for (const auto &e : scenes_)
		for (obs_sceneitem_t *it : list_items(e.scene))
			if (group && obs_sceneitem_get_source(it) == group)
				out.emplace_back(e.id, obs_sceneitem_get_id(it));
	return out;
}

obs_data_t *SceneCatalog::layout(const std::string &scene_id) const
{
	obs_scene_t *scene = find(scene_id);
	if (!scene || is_group_id(scene_id))
		return nullptr;
	const auto items_of = [this](obs_scene_t *s, obs_data_array_t *out) {
		for (obs_sceneitem_t *it : list_items(s)) {
			OBSDataAutoRelease one = save_item(it, id_of(obs_sceneitem_get_source(it)));
			obs_data_set_int(one, "id", obs_sceneitem_get_id(it));
			obs_data_array_push_back(out, one);
		}
	};
	obs_data_t *d = obs_data_create();
	OBSDataArrayAutoRelease items = obs_data_array_create();
	items_of(scene, items);
	obs_data_set_array(d, "items", items);
	OBSDataArrayAutoRelease groups = obs_data_array_create();
	for (obs_sceneitem_t *it : list_items(scene)) {
		const std::string gid = group_of(it);
		if (gid.empty())
			continue;
		OBSDataAutoRelease g = obs_data_create();
		obs_data_set_string(g, "id", gid.c_str());
		obs_data_set_string(g, "name", obs_source_get_name(obs_sceneitem_get_source(it)));
		save_scene_filters(obs_sceneitem_get_source(it), g); // for a group that has to be built again
		OBSDataArrayAutoRelease inner = obs_data_array_create();
		items_of(find(gid), inner);
		obs_data_set_array(g, "items", inner);
		// Where other scenes show the group: a change of its items moves those too.
		OBSDataArrayAutoRelease uses = obs_data_array_create();
		for (const auto &[sc, one] : group_uses(gid)) {
			if (sc == scene_id)
				continue;
			if (obs_sceneitem_t *other = find_item(sc, one)) {
				OBSDataAutoRelease u = save_item(other, gid);
				obs_data_set_string(u, "scene", sc.c_str());
				obs_data_set_int(u, "id", one);
				obs_data_array_push_back(uses, u);
			}
		}
		obs_data_set_array(g, "uses", uses);
		obs_data_array_push_back(groups, g);
	}
	obs_data_set_array(d, "groups", groups);
	return d;
}

std::string SceneCatalog::layout_members(obs_data_t *layout)
{
	std::vector<std::string> refs, groups;
	const auto add = [&](obs_data_t *holder) {
		OBSDataArrayAutoRelease items = obs_data_get_array(holder, "items");
		for (size_t i = 0; i < obs_data_array_count(items); ++i) {
			OBSDataAutoRelease it = obs_data_array_item(items, i);
			refs.emplace_back(obs_data_get_string(it, "source"));
		}
	};
	add(layout);
	OBSDataArrayAutoRelease grps = obs_data_get_array(layout, "groups");
	for (size_t i = 0; i < obs_data_array_count(grps); ++i) {
		OBSDataAutoRelease g = obs_data_array_item(grps, i);
		groups.emplace_back(obs_data_get_string(g, "id"));
		add(g);
	}
	std::erase_if(refs, [&](const std::string &r) { return std::find(groups.begin(), groups.end(), r) != groups.end(); });
	std::sort(refs.begin(), refs.end());
	std::string out;
	for (const auto &r : refs)
		out += r + ";";
	return out;
}

bool SceneCatalog::restore_layout(const std::string &scene_id, obs_data_t *layout)
{
	obs_scene_t *scene = find(scene_id);
	if (!scene || is_group_id(scene_id) || !layout)
		return false;
	// The new items are added before the old ones go, so no source stops being shown in between
	// (a media source would start over, a browser source would reload).
	// Visibility and lock are not undone. An item keeps them even when the undo moves it into or out of a
	// group (it gets another id there), so they are remembered by source.
	std::map<obs_source_t *, std::pair<bool, bool>> now; // visible, locked
	const auto remember = [&now](obs_scene_t *s) {
		for (obs_sceneitem_t *it : list_items(s))
			now[obs_sceneitem_get_source(it)] = {obs_sceneitem_visible(it), obs_sceneitem_locked(it)};
	};
	remember(scene);
	for (obs_sceneitem_t *it : list_items(scene))
		if (obs_sceneitem_is_group(it))
			remember(obs_sceneitem_group_get_scene(it));
	const auto replace = [this, &now](obs_scene_t *s, obs_data_t *holder) {
		const auto old = list_items(s);
		std::vector<std::pair<obs_sceneitem_t *, OBSData>> added;
		OBSDataArrayAutoRelease items = obs_data_get_array(holder, "items");
		for (size_t i = 0; i < obs_data_array_count(items); ++i) {
			OBSDataAutoRelease it = obs_data_array_item(items, i);
			obs_source_t *src = source(obs_data_get_string(it, "source"));
			if (obs_sceneitem_t *item = src ? obs_scene_add(s, src) : nullptr)
				added.emplace_back(item, OBSData(it.Get()));
		}
		for (obs_sceneitem_t *item : old)
			obs_sceneitem_remove(item);
		for (auto &[item, state] : added) {
			const auto kept = now.find(obs_sceneitem_get_source(item));
			if (kept == now.end())
				continue;
			obs_data_set_bool(state, "visible", kept->second.first);
			obs_data_set_bool(state, "locked", kept->second.second);
		}
		for (auto &[item, state] : added) {
			const bool group = obs_source_is_group(obs_sceneitem_get_source(item));
			if (group)
				obs_sceneitem_defer_group_resize_begin(item);
			obs_sceneitem_set_id(item, obs_data_get_int(state, "id"));
			load_item_state(item, state);
			if (group)
				obs_sceneitem_defer_group_resize_end(item);
		}
	};
	std::vector<obs_source_t *> before;
	for (obs_sceneitem_t *it : list_items(scene))
		if (obs_sceneitem_is_group(it))
			before.push_back(obs_sceneitem_get_source(it));
	std::vector<OBSSource> held(before.begin(), before.end()); // until the orphan check below
	// No frame between the steps: libobs resizes groups while it renders, around half-restored items.
	struct Graphics {
		Graphics() { obs_enter_graphics(); }
		~Graphics() { obs_leave_graphics(); }
	} hold;
	OBSDataArrayAutoRelease groups = obs_data_get_array(layout, "groups");
	for (size_t i = 0; i < obs_data_array_count(groups); ++i) {
		OBSDataAutoRelease g = obs_data_array_item(groups, i);
		const std::string gid = obs_data_get_string(g, "id");
		if (!is_group_id(gid)) {
			if (source(gid))
				return false;
			OBSSourceAutoRelease src =
				obs_source_create("group", free_name(obs_data_get_string(g, "name")).c_str(), nullptr, nullptr);
			if (!src)
				return false;
			add_group_entry(gid, obs_group_from_source(src));
			OBSDataArrayAutoRelease filters = obs_data_get_array(g, "filters");
			source_filters::load_filters(src, filters);
		}
		std::vector<obs_sceneitem_t *> shown; // resize of the group waits until its items are back
		for (const auto &[sc, one] : group_uses(gid))
			if (obs_sceneitem_t *it = find_item(sc, one)) {
				obs_sceneitem_defer_group_resize_begin(it);
				obs_sceneitem_addref(it);
				shown.push_back(it);
			}
		replace(find(gid), g);
		for (obs_sceneitem_t *it : shown) {
			obs_sceneitem_defer_group_resize_end(it);
			obs_sceneitem_release(it);
		}
	}
	replace(scene, layout);
	for (size_t i = 0; i < obs_data_array_count(groups); ++i) {
		OBSDataAutoRelease g = obs_data_array_item(groups, i);
		OBSDataArrayAutoRelease uses = obs_data_get_array(g, "uses");
		for (size_t j = 0; j < obs_data_array_count(uses); ++j) {
			OBSDataAutoRelease u = obs_data_array_item(uses, j);
			if (obs_sceneitem_t *it = find_item(obs_data_get_string(u, "scene"), obs_data_get_int(u, "id"))) {
				obs_sceneitem_defer_group_resize_begin(it);
				load_item_state(it, u);
				obs_sceneitem_defer_group_resize_end(it);
			}
		}
	}
	std::vector<std::string> removed;
	remove_orphans(before, removed); // groups no scene shows any more
	return true;
}

// ---------------------------------------------------------------- compositing and clipboard

bool SceneCatalog::set_item_blend(const std::string &scene_id, int64_t item_id, const std::string &mode,
				  const std::string &method, const std::string &scale, CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	const int m = index_of(kBlendModes, mode.c_str()), k = index_of(kBlendMethods, method.c_str()),
		  s = index_of(kScaleFilters, scale.c_str());
	if ((!mode.empty() && m < 0) || (!method.empty() && k < 0) || (!scale.empty() && s < 0)) {
		err = make_error("invalid_params", "invalid", "blend");
		return false;
	}
	if (m >= 0)
		obs_sceneitem_set_blending_mode(item, static_cast<obs_blending_type>(m));
	if (k >= 0)
		obs_sceneitem_set_blending_method(item, static_cast<obs_blending_method>(k));
	if (s >= 0)
		obs_sceneitem_set_scale_filter(item, static_cast<obs_scale_type>(s));
	return true;
}

bool SceneCatalog::copy_item(const std::string &scene_id, int64_t item_id, CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	clip_source_ = id_of(obs_sceneitem_get_source(item));
	OBSDataAutoRelease state = save_item(item, clip_source_);
	clip_state_ = state.Get();
	return true;
}

bool SceneCatalog::paste_item(const std::string &scene_id, bool independent, std::string &out_source_id,
			      int64_t &out_item_id, CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	obs_source_t *src = clip_source_.empty() ? nullptr : source(clip_source_);
	if (!scene || !src) {
		err = scene ? make_error("rejected", "clipboard_empty") : make_error("not_found", "not_found", "scene");
		return false;
	}
	OBSSource target = src;
	if (independent) {
		target = copy_of(src, obs_source_get_name(src), out_source_id, err);
		if (!target)
			return false;
	} else {
		if (would_cycle(scene_id, clip_source_)) {
			err = make_error("rejected", "cycle", obs_source_get_name(src));
			return false;
		}
		if (shows_group(scene, src)) {
			err = make_error("rejected", "group_twice");
			return false;
		}
		out_source_id = clip_source_;
	}
	obs_sceneitem_t *item = obs_source_is_group(target) && is_group_id(scene_id) ? nullptr : add_item(scene, target);
	if (!item) {
		std::vector<std::string> ignore;
		remove_orphans({target.Get()}, ignore);
		err = make_error("rejected", "create_failed", "item");
		return false;
	}
	load_item_state(item, clip_state_);
	out_item_id = obs_sceneitem_get_id(item);
	return true;
}

bool SceneCatalog::paste_transform(const std::string &scene_id, int64_t item_id, CatalogError &err)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item || !clip_state_) {
		err = item ? make_error("rejected", "clipboard_empty") : make_error("not_found", "not_found", "item");
		return false;
	}
	// Position, size, rotation, crop and bounds only; visibility, lock and blending stay.
	OBSDataAutoRelease only = obs_data_create_from_json(obs_data_get_json(clip_state_));
	for (const char *key : {"visible", "locked", "animate", "blendMode", "blendMethod", "scaleFilter", "showTransition",
				"hideTransition", "color"})
		obs_data_erase(only, key);
	load_item_state(item, only);
	return true;
}

bool SceneCatalog::copy_filters(const std::string &source_id, CatalogError &err)
{
	obs_source_t *src = source(source_id);
	if (!src || obs_source_filter_count(src) == 0) {
		err = src ? make_error("rejected", "no_filters") : make_error("not_found", "not_found", "source");
		return false;
	}
	OBSDataArrayAutoRelease filters = source_filters::save_filters(src);
	clip_filters_ = filters.Get();
	return true;
}

bool SceneCatalog::paste_filters(const std::string &source_id, CatalogError &err)
{
	obs_source_t *src = source(source_id);
	if (!src || !clip_filters_) {
		err = src ? make_error("rejected", "clipboard_empty") : make_error("not_found", "not_found", "source");
		return false;
	}
	// Appended after the filters it already has; names that exist get a number.
	source_filters::load_filters(src, clip_filters_);
	return true;
}

bool SceneCatalog::duplicate_item(const std::string &scene_id, int64_t item_id, bool independent, const std::string &name,
				  std::string &out_source_id, int64_t &out_item_id, CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	obs_source_t *src = obs_sceneitem_get_source(item);
	OBSSource target = src;
	if (independent) {
		std::string clean;
		if (!check_name(name.empty() ? std::string(obs_source_get_name(src)) : name, clean, err))
			return false;
		target = copy_of(src, clean, out_source_id, err);
		if (!target)
			return false;
	} else {
		if (shows_group(scene, src)) {
			err = make_error("rejected", "group_twice");
			return false;
		}
		out_source_id = id_of(src);
	}
	obs_sceneitem_t *copy = add_item(scene, target);
	if (!copy) {
		std::vector<std::string> ignore;
		remove_orphans({target.Get()}, ignore);
		err = make_error("rejected", "create_failed", "item");
		return false;
	}
	copy_item_state(item, copy);
	// Right above the original.
	const auto list = list_items(scene);
	const auto pos = std::find(list.begin(), list.end(), item) - list.begin();
	obs_sceneitem_set_order_position(copy, static_cast<int>(pos) + 1);
	out_item_id = obs_sceneitem_get_id(copy);
	return true;
}

bool SceneCatalog::set_item_visible(const std::string &scene_id, int64_t item_id, bool visible)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item)
		return false;
	obs_sceneitem_set_visible(item, visible);
	return true;
}

bool SceneCatalog::set_item_locked(const std::string &scene_id, int64_t item_id, bool locked)
{
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item)
		return false;
	obs_sceneitem_set_locked(item, locked);
	return true;
}

bool SceneCatalog::move_item(const std::string &scene_id, int64_t item_id, size_t index, CatalogError &err)
{
	obs_scene_t *scene = find(scene_id);
	obs_sceneitem_t *item = find_item(scene_id, item_id);
	if (!item) {
		err = make_error("not_found", "not_found", "item");
		return false;
	}
	const size_t count = list_items(scene).size();
	index = std::min(index, count - 1);
	obs_sceneitem_set_order_position(item, static_cast<int>(count - 1 - index)); // libobs: 0 = bottom
	return true;
}

void SceneCatalog::release_all()
{
	show_preview({}); // drop the "showing" reference before the scenes are removed
	{
		CatalogError ignore;
		edit_portrait({}, ignore);
	}
	studio_ = false;
	preview_.clear();
	swap_to_.clear();
	loaded_studio_ = false;
	loaded_preview_.clear();
	if (transition_)
		connect_transition(false);
	transitioning_.store(false);
	pending_.clear();
	if (attached_) {
		obs_set_output_source(0, nullptr);
		attached_ = false;
	}
	transition_ = nullptr;
	transition_settings_.clear(); // obs_data objects: release them before obs_shutdown
	// D-18: a source must be removed before its last reference is dropped,
	// or OBS 33's canvas keeps it alive.
	for (auto &e : scenes_)
		obs_source_remove(obs_scene_get_source(e.scene));
	scenes_.clear();
	for (const auto &g : groups_)
		obs_source_remove(obs_scene_get_source(g.scene));
	groups_.clear();
	next_group_item_id_ = 1000000;
	next_moved_item_id_ = 2000000;
	clip_source_.clear();
	clip_state_ = nullptr;
	clip_filters_ = nullptr;
	for (auto &i : inputs_)
		obs_source_remove(i.source);
	inputs_.clear();
	current_.clear();
}
