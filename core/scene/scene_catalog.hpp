#pragma once

// The scenes and sources of the loaded scene collection (Phase 4, extended in
// Phase 5.2: scene/source management). Main thread only.
//
// The catalog owns every input source and scene by an application id (stable
// across restarts, stored in the scene collection file). All information it
// returns is read back from libobs, never a cached copy of what was asked.
//
// Errors use a stable reason key and a detail ("reason|detail") that the UI
// translates, plus a protocol code (rejected / not_found / invalid_params).

#include <obs.hpp>

#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <string>
#include <vector>

struct SceneInfo {
	std::string id; // stable application id (e.g. "pattern")
	std::string name;
	bool portrait = false;   // composed for the vertical picture; never shown on Program
	std::string portrait_id; // the portrait scene a landscape scene is paired with, or empty
};

struct SceneItemInfo {
	int64_t item_id = 0; // obs_sceneitem_get_id, unique within the scene
	std::string source_id; // application id of the source (input or scene)
	std::string name;
	std::string source_type;      // libobs source id, e.g. "image_source" ("scene" for nested scenes)
	std::string source_type_name; // localized display name from the plugin
	bool visible = true;
	bool locked = false;
	bool has_audio = false;
	bool is_scene = false;
	bool is_group = false; // source_id is then the group; its items are listed with items(group id)
	std::string blend_mode = "normal", blend_method = "default", scale_filter = "disable";
	int uses = 1; // scene items (in every scene) that show this source
	uint32_t width = 0, height = 0; // source size now (0 = no video yet, e.g. audio only or loading)
	std::string deinterlace_mode, deinterlace_order; // empty: the source cannot be deinterlaced
	std::string show_transition, hide_transition, color; // empty: none
	int transition_ms = 300;
};

struct SourceInfo {
	std::string id;
	std::string name;
	std::string type;
	std::string type_name;
	bool is_scene = false;
	bool has_audio = false;
	int uses = 0;
};

// Source types offered for "add source" (allow-list; other plugin types are
// not created through the UI).
struct SourceTypeInfo {
	std::string category; // display, window, game, camera, image, media, text, color, browser, scene, audioInput, audioOutput, audioProcess
	std::string id;       // versioned libobs id, e.g. "color_source_v3" ("scene" for nested scenes)
	std::string name;     // plugin display name (libobs locale)
	bool available = false; // registered by a loaded module
	bool deferred = false;  // listed, but created in a later phase (none since Phase 5.4)
	bool has_audio = false;
	bool has_video = false;
};

// Scene transition types offered (Phase 5.5, obs-transitions of OBS 33.0.3).
struct TransitionType {
	std::string id;   // libobs id
	std::string name; // plugin display name (libobs locale)
	bool fixed = false;     // ignores the duration (cut)
	bool available = false; // registered by a loaded module
};

struct CatalogError {
	std::string code = "rejected";
	std::string message; // "reason|detail"
};

class SceneCatalog {
public:
	using PathFn = std::function<std::string(const std::string &)>;
	using ItemFn = std::function<void(const std::string &scene_id, obs_sceneitem_t *item)>;

	static constexpr size_t kMaxScenes = 200;
	static constexpr size_t kMaxSources = 1000;

	SceneCatalog() = default;
	~SceneCatalog();
	SceneCatalog(const SceneCatalog &) = delete;
	SceneCatalog &operator=(const SceneCatalog &) = delete;

	// Scene collection document (docs/26 §5 + Phase 5.2 fields):
	// {sources:[{id,name,type,settings,role?,volumeDb?,muted?}],
	//  scenes:[{id,name,items:[{source,x,y,scaleX,scaleY,rot,alignment,bounds*,crop,visible,locked,animate?}]}],
	//  currentSceneId}. Items are listed bottom to top. `resolve` maps stored
	// string settings (e.g. "asset:x.png") to runtime values. Bad entries are
	// skipped and logged. Returns false when no scene could be created.
	bool load(obs_data_t *collection, const PathFn &resolve);
	// The same document read back from libobs (`unresolve` is the inverse of `resolve`).
	obs_data_t *save(const PathFn &unresolve) const;

	// Creates the transition of the loaded document (default: fade 300 ms) and
	// puts it on output channel 0.
	bool attach_output();

	// ---- transition (Phase 5.5). Saved in the collection as {transition:{type, durationMs}}.
	static constexpr uint32_t kMinDurationMs = 50;
	static constexpr uint32_t kMaxDurationMs = 20000;
	static std::vector<TransitionType> transition_types();
	// Several transitions of one type (e.g. two stingers): a key is a type id or "type#n". Every place that
	// takes a transition type takes a key.
	struct TransitionInstance {
		std::string key, name;
	};
	struct QuickTransition {
		std::string type; // key
		uint32_t duration_ms = 300;
	};
	static constexpr size_t kMaxInstances = 20;
	static std::string type_of(const std::string &key) { return key.substr(0, key.find('#')); }
	const std::vector<TransitionInstance> &transition_instances() const { return instances_; }
	// The name a transition goes by (what pages and scripts see): the instance's, or the type's.
	std::string transition_name(const std::string &key) const;
	bool add_transition(const std::string &type, const std::string &name, std::string &out_key, CatalogError &err);
	bool rename_transition(const std::string &key, const std::string &name, CatalogError &err);
	bool remove_transition(const std::string &key, CatalogError &err);
	// The studio's quick transition buttons.
	const std::vector<QuickTransition> &quick_transitions() const { return quick_; }
	bool set_quick_transitions(std::vector<QuickTransition> list, CatalogError &err);
	// T-bar (studio mode): drives the transition from Program to Preview by hand. `value` 0..1; releasing
	// near the end finishes it, near the start takes it back, anywhere else holds it (as OBS does).
	bool tbar(double value, bool release, CatalogError &err);
	double tbar_value() const { return tbar_ ? tbar_value_ : -1; } // -1: not in use
	// An input type registered by a plugin the user approved: offered and restorable like the built-in ones.
	static void allow_plugin_type(const std::string &id);
	// Replaces the transition (cuts to the current scene). Refused while a
	// transition is running ("transitioning").
	bool set_transition(const std::string &type, uint32_t duration_ms, CatalogError &err);
	// The default transition of the collection (the one on the output may be a scene's own for one switch).
	const std::string &transition_type() const { return default_type_; }
	uint32_t transition_duration() const { return default_ms_; }
	// A scene's own transition, used when it is switched to; empty type = the default one.
	bool set_scene_transition(const std::string &scene_id, const std::string &type, uint32_t duration_ms, CatalogError &err);
	void scene_transition(const std::string &scene_id, std::string &type, uint32_t &duration_ms) const;
	void clear_next_transition() { next_type_.clear(); }
	// Used for the next switch only (a quick transition); it wins over the scene's own.
	bool set_next_transition(const std::string &type, uint32_t duration_ms, CatalogError &err);
	void settle_transition(); // after its settings were edited: wait until they are in effect
	obs_source_t *transition_source() const { return transition_; } // borrowed; its properties are editable
	bool transition_running() const { return transitioning_.load(); }
	bool transitioning() const { return transitioning_.load(); }
	// Scene asked for while a transition was running (started when it ends, last request wins).
	const std::string &pending_scene() const { return pending_; }
	// Main thread, ~10 Hz: starts the pending scene once the running transition ended.
	// True when it started one (the shown scene changed).
	bool tick();
	// The document's currentSceneId as loaded (a remapped id when it collided; empty if missing).
	const std::string &loaded_current_scene() const { return loaded_current_; }

	// ---- studio mode (Phase 6.1, D-72). Program = what the transition shows (channel 0:
	// preview display "program" half, every output and the recording). Preview =
	// a second scene that is prepared and edited here; it reaches Program only
	// through transition_to_preview(). Saved in the collection as
	// {studio:{enabled, previewSceneId, swap}}.
	bool studio() const { return studio_; }
	bool swap_after_transition() const { return swap_; }
	void set_swap_after_transition(bool swap) { swap_ = swap; }
	// OBS studio options: Program gets a private copy of the scene (so that edits in Preview do not reach it),
	// optionally with its own copies of the sources; Preview above Program instead of beside it.
	bool duplicate_scenes() const { return duplicate_; }
	bool duplicate_sources() const { return duplicate_sources_; }
	bool vertical_layout() const { return vertical_; }
	void set_studio_options(bool duplicate, bool duplicate_sources, bool vertical);
	bool program_is_copy() const;
	// Empty when studio mode is off.
	const std::string &preview_scene_id() const { return preview_; }
	// The scene editing commands and the editor work on: Preview in studio mode, else Program.
	std::string edit_scene_id() const
	{
		return !portrait_edit_.empty() ? portrait_edit_ : studio_ && !preview_.empty() ? preview_ : current_scene_id();
	}

	// ---- portrait scenes: scenes of their own, sized 9:16, shown by the vertical picture of the channels
	// that use it. A landscape scene names its portrait scene; while it is on Program the vertical picture
	// shows that one. Saved as {portrait, portraitSceneId} on the scene.
	// A new portrait scene with the sources of `from_id` (each fitted into the picture), paired with it.
	bool create_portrait(const std::string &from_id, const std::string &name, std::string &out_id, CatalogError &err);
	bool link_portrait(const std::string &id, const std::string &portrait_id, CatalogError &err); // "" unpairs
	// The portrait scene being edited (preview and editor work on it, Program does not change). "" stops.
	bool edit_portrait(const std::string &id, CatalogError &err);
	const std::string &portrait_edit_id() const { return portrait_edit_; }
	bool is_portrait(const std::string &id) const;
	// Deinterlacing of a source that delivers video frames (media, capture). "" keeps the current value.
	bool set_deinterlace(const std::string &source_id, const std::string &mode, const std::string &order, CatalogError &err);
	struct MissingFile {
		std::string source_id, source_name, property, path, filter; // filter: the file dialog's pattern
		bool folder = false;
		std::string filter_name; // the source's filter that holds the path, or empty
		int index = -1;          // position in a list of files (slideshow), -1: a single path
	};
	// Points one missing entry at another file or folder. Only the setting changes: no file is moved or removed.
	bool relink_file(const std::string &source_id, const std::string &filter_name, const std::string &property, int index,
			 const std::string &path, CatalogError &err);
	std::vector<MissingFile> missing_files() const;
	// {showTransition?, hideTransition?, durationMs?, color?}; "" removes.
	bool set_item_extras(const std::string &scene_id, int64_t item_id, obs_data_t *change, CatalogError &err); // path settings of inputs that point to nothing
	obs_source_t *portrait_for_program() const; // borrowed, or null
	// Turning on picks Preview (the saved one, else the scene after Program, else Program itself).
	bool set_studio(bool enabled);
	bool set_preview(const std::string &id, CatalogError &err);
	// Starts the transition from Program to Preview. Refused while one runs and when
	// both are the same scene. With swap, Preview becomes the old Program scene when the transition ends.
	bool transition_to_preview(CatalogError &err);
	// True when edits of the Preview scene's items reach Program (Preview is Program, or nested in it).
	bool preview_is_live() const;
	// Names of the inputs both scenes show (their properties/filters/audio are one object: edits reach Program).
	std::vector<std::string> shared_with_program() const;
	// The scene (or an input) in `scene_id`, found through nested scenes.
	bool scene_shows(const std::string &scene_id, obs_source_t *source) const;

	// ---- scenes
	std::vector<SceneInfo> scenes() const;
	std::string current_scene_id() const;
	// What the outputs mostly carry: while the T-bar is held between two scenes this is still the
	// one it started from (current_scene_id() is already the destination).
	std::string on_air_scene_id() const { return tbar_ ? tbar_from_ : current_scene_id(); }
	// Starts the transition to the scene. While one is running the request is
	// kept (pending, last one wins) and started when it ends; asking for the
	// scene being transitioned to drops a pending request.
	bool select(const std::string &id);
	bool has_scene(const std::string &id) const;
	bool create_scene(const std::string &name, std::string &out_id, CatalogError &err);
	// Refused for the last scene and for a scene other scenes show as a source.
	bool remove_scene(const std::string &id, std::vector<std::string> &removed_sources, CatalogError &err);
	bool duplicate_scene(const std::string &id, const std::string &name, std::string &out_id, CatalogError &err);
	bool move_scene(const std::string &id, size_t index, CatalogError &err);

	// ---- sources and scene items
	std::vector<SceneItemInfo> items(const std::string &scene_id) const; // top first
	bool item(const std::string &scene_id, int64_t item_id, SceneItemInfo &out) const;
	std::vector<SourceInfo> sources() const; // inputs, then scenes
	static std::vector<SourceTypeInfo> source_types();
	// Scene or input. Names are unique among all sources and scenes.
	bool rename(const std::string &source_id, const std::string &name, CatalogError &err);
	// New input of an offered type. `settings` (may be null) is applied before
	// the source is shown. `validate` checks the settings against the new
	// source's properties (false = the source is discarded).
	using ValidateFn = std::function<bool(obs_source_t *, obs_data_t *, CatalogError &)>;
	// `initial` (optional): settings given to obs_source_create itself (checked by the caller).
	bool create_input(const std::string &scene_id, const std::string &type, const std::string &name, obs_data_t *settings,
			  const ValidateFn &validate, std::string &out_source_id, int64_t &out_item_id, CatalogError &err,
			  obs_data_t *initial = nullptr);
	// Existing input or scene (shared source). Nested scenes are checked for cycles.
	bool add_existing(const std::string &scene_id, const std::string &source_id, int64_t &out_item_id, CatalogError &err);
	// Removes the item; an input no scene shows any more is removed too.
	bool remove_item(const std::string &scene_id, int64_t item_id, std::vector<std::string> &removed_sources,
			 CatalogError &err);
	// independent=false: another item of the same source (shared);
	// true: a new input with a copy of the settings.
	bool duplicate_item(const std::string &scene_id, int64_t item_id, bool independent, const std::string &name,
			    std::string &out_source_id, int64_t &out_item_id, CatalogError &err);
	// ---- groups (WP2): a libobs group is a container like a scene, but not listed as one.
	// Items given in any order; they must belong to `scene_id` and not be groups.
	bool group_items(const std::string &scene_id, const std::vector<int64_t> &item_ids, const std::string &name,
			 std::string &out_group_id, int64_t &out_item_id, CatalogError &err);
	bool ungroup(const std::string &scene_id, int64_t item_id, std::vector<std::string> &removed_sources, CatalogError &err);
	// Moves an item of `scene_id` into a group shown there, or out of it again.
	bool move_into_group(const std::string &scene_id, int64_t group_item_id, int64_t item_id, CatalogError &err);
	bool move_out_of_group(const std::string &scene_id, int64_t group_item_id, int64_t item_id, CatalogError &err);
	bool is_group_id(const std::string &id) const;
	std::string group_of(obs_sceneitem_t *item) const; // id of the group an item shows, or empty
	// Every item of every scene that shows this group.
	std::vector<std::pair<std::string, int64_t>> group_uses(const std::string &group_id) const;
	// Undo of group operations: the items of a scene (ids, order, placement) with the groups it shows.
	obs_data_t *layout(const std::string &scene_id) const;
	static std::string layout_members(obs_data_t *layout); // which sources it places (restore needs the same ones)
	bool restore_layout(const std::string &scene_id, obs_data_t *layout);
	// layout() plus the saved state of every input it shows, so added or removed sources can be undone.
	obs_data_t *content(const std::string &scene_id) const;
	bool restore_content(const std::string &scene_id, obs_data_t *content, std::vector<std::string> &removed_sources);
	// A whole scene (content() plus its name, place, filters, transition and pairing), so deleting it can be undone.
	obs_data_t *scene_snapshot(const std::string &scene_id) const;
	bool restore_scene(obs_data_t *snapshot);
	// One input's saved state (settings, audio, filters); apply_input puts it back onto the same input.
	obs_data_t *input_state(const std::string &source_id) const;
	bool apply_input(obs_data_t *state);

	// ---- compositing (WP2): blend mode, blend method and scale filter of one item.
	// An empty string leaves that setting as it is.
	bool set_item_blend(const std::string &scene_id, int64_t item_id, const std::string &mode, const std::string &method,
			    const std::string &scale, CatalogError &err);

	// ---- clipboard (WP2), kept while the program runs.
	bool copy_item(const std::string &scene_id, int64_t item_id, CatalogError &err);
	bool has_copied_item() const { return !clip_source_.empty() && source(clip_source_) != nullptr; }
	// independent=false: another item of the copied source; true: a new source with its settings.
	bool paste_item(const std::string &scene_id, bool independent, std::string &out_source_id, int64_t &out_item_id,
			CatalogError &err);
	bool paste_transform(const std::string &scene_id, int64_t item_id, CatalogError &err);
	bool copy_filters(const std::string &source_id, CatalogError &err);
	bool paste_filters(const std::string &source_id, CatalogError &err);

	bool set_item_visible(const std::string &scene_id, int64_t item_id, bool visible);
	bool set_item_locked(const std::string &scene_id, int64_t item_id, bool locked);
	bool move_item(const std::string &scene_id, int64_t item_id, size_t index, CatalogError &err); // index: top first

	// True when showing `source_id` inside scene `scene_id` would make a scene contain itself.
	bool would_cycle(const std::string &scene_id, const std::string &source_id) const;

	obs_source_t *source(const std::string &id) const; // input or scene source (borrowed)
	obs_source_t *input_with_role(const char *role) const; // e.g. "clock" (borrowed)
	void for_each_item(const ItemFn &fn) const;              // every scene, bottom to top
	obs_sceneitem_t *find_item(const std::string &scene_id, int64_t item_id) const; // borrowed

	// Detaches channel 0 and releases scenes, inputs and the transition (D-18:
	// sources are obs_source_remove'd before the last release).
	void release_all();

private:
	struct Input {
		std::string id;
		OBSSource source;
	};
	struct Scene {
		std::string id;
		OBSScene scene;
		bool portrait = false;
		std::string portrait_id;
	};
	void make_portrait(obs_scene_t *scene, uint32_t width, uint32_t height); // on an empty scene
	std::string portrait_edit_;
	OBSSource portrait_edit_source_; // keeps the edited scene showing
	obs_scene_t *find(const std::string &id) const;
	std::string id_of(obs_source_t *source) const;
	int uses_of(obs_source_t *source) const;
	bool name_taken(const std::string &name, obs_source_t *except = nullptr) const;
	std::string free_name(const std::string &wanted) const; // wanted, or "wanted 2", "wanted 3", ...
	std::string new_id(const char *prefix) const;
	bool check_name(const std::string &raw, std::string &clean, CatalogError &err) const;
	void remove_orphans(const std::vector<obs_source_t *> &candidates, std::vector<std::string> &removed);
	SceneItemInfo describe(obs_sceneitem_t *item) const;

	std::vector<Input> inputs_;
	std::vector<Scene> scenes_;
	std::vector<Scene> groups_;
	std::string clip_source_; // id of the copied item's source
	OBSData clip_state_;      // its transform, crop, visibility, blending
	OBSDataArray clip_filters_;
	void add_group_entry(const std::string &id, obs_scene_t *scene);
	int64_t free_group_item_id(obs_scene_t *group, const obs_sceneitem_t *except);
	bool shows_group(obs_scene_t *scene, obs_source_t *source) const;
	int64_t next_group_item_id_ = 1000000, next_moved_item_id_ = 2000000;
	obs_sceneitem_t *add_item(obs_scene_t *scene, obs_source_t *source); // unique ids inside groups
	OBSSource copy_of(obs_source_t *source, const std::string &name, std::string &out_id, CatalogError &err);
	bool start_transition(const std::string &id);
	bool use_transition(const std::string &type); // puts an instance of the type on the output
	bool known_transition(const std::string &key) const;
	void cancel_tbar();
	std::vector<TransitionInstance> instances_;
	std::vector<QuickTransition> quick_{{"cut_transition", 300}, {"fade_transition", 300}};
	bool tbar_ = false;
	double tbar_value_ = 0;
	std::string tbar_from_;
	OBSSource tbar_from_source_;
	obs_data_t *save_input(const Input &input, const PathFn &unresolve) const;
	bool load_input(obs_data_t *state, const PathFn &resolve);
	std::string default_type_ = "fade_transition";
	uint32_t default_ms_ = 300;
	std::string next_type_;
	uint32_t next_ms_ = 0;
	void connect_transition(bool connect);
	static void on_transition_stop(void *data, calldata_t *cd);

	OBSSource transition_;
	std::string transition_type_ = "fade_transition";
	std::map<std::string, OBSData> transition_settings_; // by type (the current one is read from the source)
	uint32_t duration_ms_ = 300;
	std::string loaded_transition_type_ = "fade_transition"; // of the loaded document
	uint32_t loaded_duration_ms_ = 300;
	std::atomic<bool> transitioning_{false}; // set on start (main), cleared by "transition_stop" (graphics thread)
	std::string pending_;
	std::string current_;
	std::string loaded_current_; // currentSceneId of the loaded document (after id remapping)
	bool attached_ = false;

	// Studio mode. `preview_source_` keeps the Preview scene "showing" (libobs
	// shows and ticks its sources although it is not active) while studio mode is on.
	bool studio_ = false;
	bool swap_ = true;
	bool duplicate_ = false, duplicate_sources_ = false, vertical_ = false;
	// What the transition is given for `scene`: the scene itself, or in studio mode with duplication a copy
	// (kept alive by the transition).
	OBSSourceAutoRelease program_source(obs_scene_t *scene) const;
	std::string preview_;
	std::string swap_to_;      // Preview after the running transition ends (swap), or empty
	OBSSource preview_source_;
	bool loaded_studio_ = false;
	std::string loaded_preview_;
	bool loaded_swap_ = true;
	void show_preview(const std::string &id); // moves the "showing" reference (empty = none)
	void collect_inputs(obs_source_t *scene_source, std::vector<obs_source_t *> &out) const;
};
