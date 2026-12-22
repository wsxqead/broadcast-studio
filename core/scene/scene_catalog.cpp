#include "scene_catalog.hpp"

#include "audio_source.hpp"
#include "host_log.hpp"
#include "source_filters.hpp"

#include <algorithm>
#include <cmath>
#include <random>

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
	// Audio devices (Phase 5.4). Created with the chosen device in the settings;
	// a process (program) capture exists only on Windows 10 2004 or later.
	{"audioInput", "wasapi_input_capture", false}, {"audioOutput", "wasapi_output_capture", false},
	{"audioProcess", "wasapi_process_output_capture", false},
};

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

// Item state that is not the source: transform, crop, visibility, lock, our private flags.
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
	OBSDataAutoRelease a = obs_sceneitem_get_private_settings(from);
	OBSDataAutoRelease b = obs_sceneitem_get_private_settings(to);
	obs_data_set_string(b, "animate", obs_data_get_string(a, "animate"));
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
	const char *animate = obs_data_get_string(d, "animate");
	if (animate && *animate) {
		OBSDataAutoRelease p = obs_sceneitem_get_private_settings(item);
		obs_data_set_string(p, "animate", animate);
	}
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
	for (const auto &e : scenes_)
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
	for (const auto &e : scenes_)
		if (obs_scene_get_source(e.scene) == source)
			return e.id;
	return {};
}

int SceneCatalog::uses_of(obs_source_t *source) const
{
	int n = 0;
	for (const auto &e : scenes_)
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
	for (const auto &e : scenes_)
		for (obs_sceneitem_t *it : list_items(e.scene))
			fn(e.id, it);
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
	for (const auto &e : scenes_) {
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
	if (tr) {
		// WP2: settings per transition type, asset paths resolved like source settings.
		OBSDataAutoRelease all = obs_data_get_obj(tr, "settings");
		for (const auto &t : transition_types()) {
			OBSDataAutoRelease stored = all ? obs_data_get_obj(all, t.id.c_str()) : nullptr;
			if (stored) {
				// A copy: resolving paths and editing must not change the stored document.
				OBSDataAutoRelease one = obs_data_create_from_json(obs_data_get_json(stored));
				if (*obs_data_get_string(one, "path"))
					obs_data_set_string(one, "path", resolve(obs_data_get_string(one, "path")).c_str());
				transition_settings_[t.id] = OBSData(one.Get());
			}
		}
		const std::string type = obs_data_get_string(tr, "type");
		bool known = false;
		for (const auto &t : transition_types())
			known = known || (t.id == type && t.available);
		if (known)
			loaded_transition_type_ = type;
		else if (!type.empty())
			host_log::info("scenes: stored transition '%s' not available, fade used", type.c_str());
		const long long ms = obs_data_get_int(tr, "durationMs");
		if (ms >= kMinDurationMs && ms <= kMaxDurationMs)
			loaded_duration_ms_ = static_cast<uint32_t>(ms);
	}
	// Phase 6.1: studio mode of the collection (missing = off, swap on).
	loaded_studio_ = false;
	loaded_swap_ = true;
	loaded_preview_.clear();
	std::string stored_preview;
	if (OBSDataAutoRelease st = obs_data_get_obj(collection, "studio")) {
		loaded_studio_ = obs_data_get_bool(st, "enabled");
		if (obs_data_has_user_value(st, "swap"))
			loaded_swap_ = obs_data_get_bool(st, "swap");
		stored_preview = obs_data_get_string(st, "previewSceneId");
	}
	OBSDataArrayAutoRelease srcs = obs_data_get_array(collection, "sources");
	for (size_t i = 0; i < obs_data_array_count(srcs) && inputs_.size() < kMaxSources; ++i) {
		OBSDataAutoRelease s = obs_data_array_item(srcs, i);
		const std::string id = obs_data_get_string(s, "id");
		const std::string type = obs_data_get_string(s, "type");
		if (id.empty() || type.empty() || source(id))
			continue;
		if (!obs_source_get_display_name(type.c_str())) {
			host_log::info("scenes: source type %s not available in this runtime, skipped", type.c_str());
			continue;
		}
		OBSDataAutoRelease given = obs_data_get_obj(s, "settings");
		OBSDataAutoRelease empty = obs_data_create();
		OBSDataAutoRelease settings = map_strings(given ? given.Get() : empty.Get(), resolve);
		std::string name = trim(obs_data_get_string(s, "name"));
		name = free_name(name.empty() ? id : name);
		OBSSourceAutoRelease src = obs_source_create(type.c_str(), name.c_str(), settings, nullptr);
		if (!src) {
			host_log::error("scenes: source create failed: %s '%s'", type.c_str(), name.c_str());
			continue;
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
		inputs_.push_back({id, src.Get()});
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
	}
	for (size_t i = 0; i < obs_data_array_count(scs); ++i) {
		OBSDataAutoRelease sc = obs_data_array_item(scs, i);
		const std::string sid = actual[i];
		obs_scene_t *scene = sid.empty() ? nullptr : find(sid);
		if (!scene)
			continue;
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
			if (item)
				load_item_state(item, it);
		}
	}
	// Inputs no scene shows are not kept (same rule as removing items).
	std::vector<obs_source_t *> all;
	for (const auto &in : inputs_)
		all.push_back(in.source);
	std::vector<std::string> dropped;
	remove_orphans(all, dropped);
	for (const auto &d : dropped)
		host_log::info("scenes: source '%s' is not in any scene, dropped", d.c_str());
	host_log::info("scenes: loaded %zu scene(s), %zu source(s)", scenes_.size(), inputs_.size());
	return !scenes_.empty();
}

obs_data_t *SceneCatalog::save(const PathFn &unresolve) const
{
	obs_data_t *d = obs_data_create();
	OBSDataArrayAutoRelease srcs = obs_data_array_create();
	for (const auto &in : inputs_) {
		OBSDataAutoRelease s = obs_data_create();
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
		if (obs_source_filter_count(in.source) > 0) {
			OBSDataArrayAutoRelease filters = source_filters::save_filters(in.source);
			obs_data_set_array(s, "filters", filters);
		}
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
		obs_data_array_push_back(scs, s);
	}
	obs_data_set_array(d, "scenes", scs);
	obs_data_set_string(d, "currentSceneId", current_scene_id().c_str());
	OBSDataAutoRelease tr = obs_data_create();
	obs_data_set_string(tr, "type", transition_type_.c_str());
	obs_data_set_int(tr, "durationMs", duration_ms_);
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
	obs_data_set_obj(d, "transition", tr);
	OBSDataAutoRelease st = obs_data_create();
	obs_data_set_bool(st, "enabled", studio_);
	obs_data_set_string(st, "previewSceneId", (studio_ ? preview_ : loaded_preview_).c_str());
	obs_data_set_bool(st, "swap", swap_);
	obs_data_set_obj(d, "studio", st);
	return d;
}

bool SceneCatalog::attach_output()
{
	if (scenes_.empty())
		return false;
	const auto stored = transition_settings_.find(loaded_transition_type_);
	OBSSourceAutoRelease t = obs_source_create_private(loaded_transition_type_.c_str(), "bs_transition",
							   stored != transition_settings_.end() ? stored->second.Get() : nullptr);
	if (!t && loaded_transition_type_ != "fade_transition")
		t = obs_source_create_private("fade_transition", "bs_transition", nullptr);
	if (!t)
		return false;
	transition_ = t.Get();
	transition_type_ = obs_source_get_id(t);
	duration_ms_ = loaded_duration_ms_;
	connect_transition(true);
	// The document's current scene is shown at once (no transition from the first scene).
	const Scene *start = &scenes_.front();
	for (const auto &e : scenes_)
		if (e.id == loaded_current_)
			start = &e;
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

bool SceneCatalog::set_transition(const std::string &type, uint32_t duration_ms, CatalogError &err)
{
	bool known = false;
	for (const auto &t : transition_types())
		known = known || (t.id == type && t.available);
	if (!known) {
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
	if (type == transition_type_) {
		duration_ms_ = duration_ms;
		return true;
	}
	{
		OBSDataAutoRelease now = obs_source_get_settings(transition_);
		transition_settings_[transition_type_] = OBSData(now.Get()); // kept when switching back
	}
	const auto stored = transition_settings_.find(type);
	OBSSourceAutoRelease t = obs_source_create_private(type.c_str(), "bs_transition",
							   stored != transition_settings_.end() ? stored->second.Get() : nullptr);
	if (!t) {
		err = make_error("rejected", "create_failed", type);
		return false;
	}
	// Not running: the new transition simply shows the current scene.
	OBSSourceAutoRelease shown = obs_transition_get_active_source(transition_);
	obs_transition_set(t, shown);
	connect_transition(false);
	obs_set_output_source(0, t);
	transition_ = t.Get(); // the old one is released (it holds no scene once replaced on channel 0)
	transition_type_ = type;
	duration_ms_ = duration_ms;
	connect_transition(true);
	host_log::info("scene catalog: transition %s (%u ms)", type.c_str(), duration_ms);
	return true;
}

bool SceneCatalog::start_transition(const std::string &id)
{
	obs_scene_t *scene = find(id);
	if (!scene || !transition_)
		return false;
	transitioning_.store(true);
	const bool ok = obs_transition_start(transition_, OBS_TRANSITION_MODE_AUTO, duration_ms_, obs_scene_get_source(scene));
	if (ok)
		current_ = id;
	else
		transitioning_.store(false);
	host_log::info("scene select '%s': %s", id.c_str(), ok ? "transition started" : "FAILED");
	return ok;
}

bool SceneCatalog::tick()
{
	bool changed = false;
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

bool SceneCatalog::set_studio(bool enabled)
{
	if (enabled == studio_)
		return true;
	if (!enabled) {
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
		pick = scenes_[(at + 1) % scenes_.size()].id;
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
	if (!studio_) {
		err = make_error("rejected", "studio_off");
		return false;
	}
	if (!find(id)) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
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
	if (preview_ == program) {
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
		for (obs_sceneitem_t *it : list_items(obs_scene_from_source(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (child == target)
				return true;
			if (obs_source_is_scene(child))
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
		for (obs_sceneitem_t *it : list_items(obs_scene_from_source(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (obs_source_is_scene(child))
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
		out.push_back({e.id, obs_source_get_name(obs_scene_get_source(e.scene))});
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
	if (!scene || !transition_)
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
	if (scenes_.size() <= 1) {
		err = make_error("rejected", "last_scene");
		return false;
	}
	obs_source_t *scene_source = obs_scene_get_source(it->scene);
	std::string users;
	for (const auto &e : scenes_) {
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
	if (pending_ == id)
		pending_.clear();
	if (transition_ && transitioning_.load()) {
		// Phase 5.5: a running transition may still draw the scene (as its
		// "from" side): cut to its destination first, then decide what is shown.
		// (obs_transition_force_stop only signals; obs_transition_set ends it.)
		OBSSourceAutoRelease dest = obs_transition_get_active_source(transition_);
		obs_transition_set(transition_, dest);
		transitioning_.store(false);
	}
	if (current_scene_id() == id && transition_) {
		// Cut (no fade) to a neighbour: a fade would still show the removed scene.
		const size_t pos = static_cast<size_t>(it - scenes_.begin());
		const Scene &next = scenes_[pos + 1 < scenes_.size() ? pos + 1 : pos - 1];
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
	obs_source_remove(scene_source); // D-18
	remove_orphans(candidates, removed_sources);
	keep = nullptr;
	host_log::info("scenes: scene '%s' removed (%zu source(s) no longer used)", id.c_str(), removed_sources.size());
	return true;
}

bool SceneCatalog::duplicate_scene(const std::string &id, const std::string &name, std::string &out_id, CatalogError &err)
{
	obs_scene_t *from = find(id);
	if (!from) {
		err = make_error("not_found", "not_found", "scene");
		return false;
	}
	if (!create_scene(name, out_id, err))
		return false;
	obs_scene_t *to = find(out_id);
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
	obs_sceneitem_t *item = obs_scene_add(scene, src);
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
	if (!target || !src || !obs_source_is_scene(src))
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
		for (obs_sceneitem_t *it : list_items(obs_scene_from_source(s))) {
			obs_source_t *child = obs_sceneitem_get_source(it);
			if (obs_source_is_scene(child))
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
	obs_sceneitem_t *item = obs_scene_add(scene, src); // libobs checks cycles too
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
		auto it = std::find_if(inputs_.begin(), inputs_.end(), [&](const Input &i) { return i.source.Get() == c; });
		if (it == inputs_.end() || uses_of(c) > 0)
			continue;
		removed.push_back(it->id);
		OBSSource keep = it->source;
		inputs_.erase(it);
		obs_source_remove(keep); // D-18
	}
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
		if (obs_source_is_scene(src) || (obs_source_get_output_flags(src) & OBS_SOURCE_DO_NOT_DUPLICATE)) {
			err = make_error("rejected", "not_duplicable", obs_source_get_name(src));
			return false;
		}
		if (inputs_.size() >= kMaxSources) {
			err = make_error("rejected", "limit", std::to_string(kMaxSources));
			return false;
		}
		std::string clean;
		if (!check_name(name.empty() ? std::string(obs_source_get_name(src)) : name, clean, err))
			return false;
		// A deep copy of the settings (obs_source_duplicate shares nested objects such as fonts).
		OBSDataAutoRelease settings = obs_source_get_settings(src);
		OBSDataAutoRelease copy = obs_data_create_from_json(obs_data_get_json(settings));
		OBSSourceAutoRelease dup = obs_source_create(obs_source_get_id(src), free_name(clean).c_str(), copy, nullptr);
		if (!dup) {
			err = make_error("rejected", "create_failed", obs_source_get_id(src));
			return false;
		}
		obs_source_set_volume(dup, obs_source_get_volume(src));
		obs_source_set_muted(dup, obs_source_muted(src));
		audio_source::apply(dup, audio_source::read(src)); // Phase 5.4: monitoring, tracks, ... and filters
		OBSDataArrayAutoRelease filters = source_filters::save_filters(src);
		source_filters::load_filters(dup, filters);
		out_source_id = new_id("src");
		inputs_.push_back({out_source_id, dup.Get()});
		target = dup.Get();
	} else {
		out_source_id = id_of(src);
	}
	obs_sceneitem_t *copy = obs_scene_add(scene, target);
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
	for (auto &i : inputs_)
		obs_source_remove(i.source);
	inputs_.clear();
	current_.clear();
}
