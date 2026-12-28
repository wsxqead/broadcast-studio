#include "frontend_api.hpp"

#include <obs-frontend-internal.hpp>
#include <util/config-file.h>

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <mutex>
#include <vector>

class FrontendApi::Callbacks : public obs_frontend_callbacks {
public:
	explicit Callbacks(Host host) : host_(std::move(host)), main_(GetCurrentThreadId()) {}
	~Callbacks() override { close_config(); }

	struct State {
		std::vector<std::pair<std::string, std::string>> scenes; // id, name
		std::vector<std::pair<std::string, std::string>> transitions; // key, name
		std::string current, preview;
		bool studio = false, streaming = false, stream_busy = false, recording = false, paused = false, replay = false;
		bool camera = false;
		std::string transition;
		int duration = 0;
	};

	// Profiles and scene collections: names and ids only.
	struct Configs {
		std::vector<std::pair<std::string, std::string>> profiles, collections; // id, name
		std::string profile, collection;                                       // ids in use
	};

	// ---- main thread ----
	void loaded()
	{
		read(state_);
		read(configs_);
		ready_ = true;
		fire(OBS_FRONTEND_EVENT_FINISHED_LOADING);
	}
	void closing()
	{
		if (ready_)
			fire(OBS_FRONTEND_EVENT_EXIT);
		ready_ = false;
		close_config(); // before obs_shutdown counts what is left
	}
	void changed()
	{
		if (ready_ && !dirty_.exchange(true))
			host_.wake();
	}
	void config_changed()
	{
		if (ready_ && !config_dirty_.exchange(true))
			host_.wake();
	}
	void announce_configs()
	{
		Configs now;
		if (!read(now))
			return;
		Configs was;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			was = std::exchange(configs_, now);
		}
		if (now.profiles != was.profiles)
			fire(OBS_FRONTEND_EVENT_PROFILE_LIST_CHANGED);
		if (now.profile != was.profile)
			fire(OBS_FRONTEND_EVENT_PROFILE_CHANGED);
		if (now.collections != was.collections)
			fire(OBS_FRONTEND_EVENT_SCENE_COLLECTION_LIST_CHANGED);
		if (now.collection != was.collection)
			fire(OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGED);
	}
	void replay_saved()
	{
		saved_ = true;
		changed();
	}
	void process()
	{
		std::vector<std::function<void()>> todo;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			todo.swap(later_);
		}
		for (auto &f : todo)
			f();
		if (ready_ && config_dirty_.exchange(false))
			announce_configs();
		if (!ready_ || !dirty_.exchange(false))
			return;
		State now;
		if (!read(now))
			return; // the engine cannot answer (shutting down): no change is made up
		State was;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			was = std::exchange(state_, now);
		}
		if (now.scenes != was.scenes)
			fire(OBS_FRONTEND_EVENT_SCENE_LIST_CHANGED);
		if (now.transitions != was.transitions)
			fire(OBS_FRONTEND_EVENT_TRANSITION_LIST_CHANGED);
		if (now.studio != was.studio)
			fire(now.studio ? OBS_FRONTEND_EVENT_STUDIO_MODE_ENABLED : OBS_FRONTEND_EVENT_STUDIO_MODE_DISABLED);
		if (now.current != was.current)
			fire(OBS_FRONTEND_EVENT_SCENE_CHANGED);
		if (now.studio && now.preview != was.preview)
			fire(OBS_FRONTEND_EVENT_PREVIEW_SCENE_CHANGED);
		if (now.streaming != was.streaming) {
			if (now.streaming) {
				fire(OBS_FRONTEND_EVENT_STREAMING_STARTING);
				fire(OBS_FRONTEND_EVENT_STREAMING_STARTED);
			} else {
				fire(OBS_FRONTEND_EVENT_STREAMING_STOPPING);
				fire(OBS_FRONTEND_EVENT_STREAMING_STOPPED);
			}
		}
		if (now.recording != was.recording)
		{
			// OBS announces both halves; pages listen for either.
			fire(now.recording ? OBS_FRONTEND_EVENT_RECORDING_STARTING : OBS_FRONTEND_EVENT_RECORDING_STOPPING);
			fire(now.recording ? OBS_FRONTEND_EVENT_RECORDING_STARTED : OBS_FRONTEND_EVENT_RECORDING_STOPPED);
		}
		else if (now.paused != was.paused)
			fire(now.paused ? OBS_FRONTEND_EVENT_RECORDING_PAUSED : OBS_FRONTEND_EVENT_RECORDING_UNPAUSED);
		if (now.replay != was.replay)
		{
			fire(now.replay ? OBS_FRONTEND_EVENT_REPLAY_BUFFER_STARTING : OBS_FRONTEND_EVENT_REPLAY_BUFFER_STOPPING);
			fire(now.replay ? OBS_FRONTEND_EVENT_REPLAY_BUFFER_STARTED : OBS_FRONTEND_EVENT_REPLAY_BUFFER_STOPPED);
		}
		if (saved_.exchange(false))
			fire(OBS_FRONTEND_EVENT_REPLAY_BUFFER_SAVED);
		if (now.camera != was.camera)
			fire(now.camera ? OBS_FRONTEND_EVENT_VIRTUALCAM_STARTED : OBS_FRONTEND_EVENT_VIRTUALCAM_STOPPED);
		if (now.transition != was.transition)
			fire(OBS_FRONTEND_EVENT_TRANSITION_CHANGED);
		if (now.duration != was.duration)
			fire(OBS_FRONTEND_EVENT_TRANSITION_DURATION_CHANGED);
	}

	// ---- windows ----
	void *obs_frontend_get_main_window() override { return nullptr; } // no Qt main window
	void *obs_frontend_get_main_window_handle() override { return host_.window; }
	void *obs_frontend_get_system_tray() override { return nullptr; }

	// ---- scenes and transitions ----
	void obs_frontend_get_scenes(obs_frontend_source_list *sources) override
	{
		// Pages ask from the browser's thread: there the scenes of the last change are looked up by name
		// (the catalog belongs to the main thread; libobs' own lookup is thread safe).
		for (const auto &s : current_state().scenes)
			if (obs_source_t *ref = scene_ref(s.first))
				da_push_back(sources->sources, &ref);
	}
	obs_source_t *obs_frontend_get_current_scene() override { return scene_ref(snapshot().current); }
	void obs_frontend_set_current_scene(obs_source_t *scene) override { select(scene, "scene.select"); }
	obs_source_t *obs_frontend_get_current_preview_scene() override
	{
		const State s = snapshot();
		return s.studio ? scene_ref(s.preview) : nullptr;
	}
	void obs_frontend_set_current_preview_scene(obs_source_t *scene) override { select(scene, "studio.setPreview"); }
	// Callers only read the names (OBS lists every configured transition): one stand-in per entry.
	void obs_frontend_get_transitions(obs_frontend_source_list *sources) override
	{
		for (const auto &[key, name] : current_state().transitions) {
			obs_source_t *stand_in = obs_source_create_private("fade_transition", name.c_str(), nullptr);
			if (stand_in)
				da_push_back(sources->sources, &stand_in);
		}
	}
	// Never null: callers take its name at once (obs-browser crashes on a null one).
	obs_source_t *obs_frontend_get_current_transition() override
	{
		if (on_main())
			return host_.transition_ref();
		const State s = snapshot_copy();
		std::string name;
		for (const auto &[key, listed] : s.transitions)
			if (key == s.transition)
				name = listed;
		return obs_source_create_private("fade_transition", name.c_str(), nullptr); // a stand-in with the name
	}
	void obs_frontend_set_current_transition(obs_source_t *transition) override
	{
		const char *name = transition ? obs_source_get_name(transition) : nullptr;
		if (!name)
			return;
		for (const auto &[key, listed] : current_state().transitions)
			if (listed == name) {
				const std::string id = key;
				act("transition.set", [id](obs_data_t *p) { obs_data_set_string(p, "type", id.c_str()); });
				return;
			}
	}
	int obs_frontend_get_transition_duration() override { return snapshot().duration; }
	void obs_frontend_set_transition_duration(int ms) override
	{
		act("transition.set", [ms](obs_data_t *p) { obs_data_set_int(p, "durationMs", ms); });
	}
	void obs_frontend_release_tbar() override {}
	int obs_frontend_get_tbar_position() override { return 0; }
	void obs_frontend_set_tbar_position(int) override {}

	// ---- studio mode ----
	bool obs_frontend_preview_program_mode_active() override { return snapshot().studio; }
	void obs_frontend_set_preview_program_mode(bool enable) override
	{
		act("studio.set", [enable](obs_data_t *p) { obs_data_set_bool(p, "enabled", enable); });
	}
	void obs_frontend_preview_program_trigger_transition() override { act("studio.transition"); }
	bool obs_frontend_preview_enabled() override { return true; }
	void obs_frontend_set_preview_enabled(bool) override {}

	// ---- outputs ----
	void obs_frontend_streaming_start() override { act("output.startAll"); }
	void obs_frontend_streaming_stop() override { act("output.stopAll"); }
	bool obs_frontend_streaming_active() override { return snapshot().streaming; }
	void obs_frontend_recording_start() override { act("recording.start"); }
	void obs_frontend_recording_stop() override { act("recording.stop"); }
	bool obs_frontend_recording_active() override { return snapshot().recording; }
	void obs_frontend_recording_pause(bool pause) override { act(pause ? "recording.pause" : "recording.resume"); }
	bool obs_frontend_recording_paused() override { return snapshot().paused; }
	bool obs_frontend_recording_split_file() override
	{
		if (!snapshot().recording)
			return false;
		act("recording.split");
		return true;
	}
	bool obs_frontend_recording_add_chapter(const char *name) override
	{
		if (!snapshot().recording)
			return false;
		const std::string copy = name ? name : "";
		act("recording.addChapter", [copy](obs_data_t *d) { obs_data_set_string(d, "name", copy.c_str()); });
		return true;
	}
	void obs_frontend_replay_buffer_start() override { act("replay.start"); }
	void obs_frontend_replay_buffer_save() override { act("replay.save"); }
	void obs_frontend_replay_buffer_stop() override { act("replay.stop"); }
	bool obs_frontend_replay_buffer_active() override { return snapshot().replay; }
	// The outputs as libobs holds them; null while none runs (the program makes them per session).
	obs_output_t *obs_frontend_get_streaming_output() override { return output(Kind::stream); }
	obs_output_t *obs_frontend_get_recording_output() override { return output(Kind::record); }
	obs_output_t *obs_frontend_get_replay_buffer_output() override { return output(Kind::replay); }
	obs_service_t *obs_frontend_get_streaming_service() override { return nullptr; } // holds the stream key
	void obs_frontend_set_streaming_service(obs_service_t *) override {}
	void obs_frontend_save_streaming_service() override {}

	// ---- events ----
	void obs_frontend_add_event_callback(obs_frontend_event_cb callback, void *private_data) override
	{
		std::lock_guard<std::mutex> lock(mutex_);
		listeners_.emplace_back(callback, private_data);
	}
	void obs_frontend_remove_event_callback(obs_frontend_event_cb callback, void *private_data) override
	{
		std::lock_guard<std::mutex> lock(mutex_);
		std::erase(listeners_, std::make_pair(callback, private_data));
	}
	void on_event(enum obs_frontend_event event) override { fire(event); }

	// ---- texts and settings ----
	config_t *obs_frontend_get_profile_config() override { return config(); }
	config_t *obs_frontend_get_app_config() override { return config(); }
	config_t *obs_frontend_get_user_config() override { return config(); }
	const char *obs_frontend_get_locale_string(const char *string) override { return string; }
	bool obs_frontend_is_theme_dark() override { return true; }
	bool obs_frontend_is_safe_mode_enabled() override { return false; }

	// ---- profiles and scene collections ----
	void obs_frontend_get_scene_collections(std::vector<std::string> &names) override
	{
		for (const auto &c : configs().collections)
			names.push_back(c.second);
	}
	char *obs_frontend_get_current_scene_collection() override
	{
		const Configs c = configs();
		return bstrdup(name_of(c.collections, c.collection).c_str());
	}
	// As the program's own UI does it: the profile in use points at the chosen collection.
	void obs_frontend_set_current_scene_collection(const char *name) override
	{
		const Configs c = configs();
		const std::string collection = id_of(c.collections, name), profile = c.profile;
		if (collection.empty() || collection == c.collection || profile.empty())
			return;
		act("config.update", [profile, collection](obs_data_t *p) {
			obs_data_set_string(p, "kind", "profile");
			obs_data_set_string(p, "id", profile.c_str());
			OBSDataAutoRelease data = obs_data_create();
			obs_data_set_string(data, "sceneCollectionId", collection.c_str());
			obs_data_set_obj(p, "data", data);
		});
	}
	void obs_frontend_get_profiles(std::vector<std::string> &names) override
	{
		for (const auto &p : configs().profiles)
			names.push_back(p.second);
	}
	char *obs_frontend_get_current_profile() override
	{
		const Configs c = configs();
		return bstrdup(name_of(c.profiles, c.profile).c_str());
	}
	void obs_frontend_set_current_profile(const char *name) override
	{
		const Configs c = configs();
		const std::string id = id_of(c.profiles, name);
		if (!id.empty() && id != c.profile)
			act("profile.apply", [id](obs_data_t *p) { obs_data_set_string(p, "id", id.c_str()); });
	}

	// ---- the tools menu: listed in the program's plugin and script screens ----
	void obs_frontend_add_tools_menu_item(const char *name, obs_frontend_cb callback, void *private_data) override
	{
		if (!name || !*name || !callback)
			return;
		std::lock_guard<std::mutex> lock(mutex_);
		if (tools_.size() < 32)
			tools_.push_back({std::string(name).substr(0, 128), callback, private_data});
	}

	// ---- not provided ----
	bool obs_frontend_add_scene_collection(const char *) override { return false; }
	char *obs_frontend_get_current_profile_path() override { return bstrdup(""); }
	void obs_frontend_create_profile(const char *) override {}
	void obs_frontend_duplicate_profile(const char *) override {}
	void obs_frontend_delete_profile(const char *) override {}
	void *obs_frontend_add_tools_menu_qaction(const char *) override { return nullptr; }
	bool obs_frontend_add_dock_by_id(const char *, const char *, void *) override { return false; }
	void obs_frontend_remove_dock(const char *) override {}
	bool obs_frontend_add_custom_qdock(const char *, void *) override { return false; }
	void obs_frontend_open_projector(const char *, int, const char *, const char *) override {}
	void obs_frontend_save() override {}
	void obs_frontend_defer_save_begin() override {}
	void obs_frontend_defer_save_end() override {}
	void obs_frontend_add_save_callback(obs_frontend_save_cb, void *) override {}
	void obs_frontend_remove_save_callback(obs_frontend_save_cb, void *) override {}
	void obs_frontend_add_preload_callback(obs_frontend_save_cb, void *) override {}
	void obs_frontend_remove_preload_callback(obs_frontend_save_cb, void *) override {}
	void obs_frontend_push_ui_translation(obs_frontend_translate_ui_cb) override {}
	void obs_frontend_pop_ui_translation() override {}
	void on_load(obs_data_t *) override {}
	void on_preload(obs_data_t *) override {}
	void on_save(obs_data_t *) override {}
	// A script calling in a loop must not fill the disk: one picture a second.
	bool picture_due()
	{
		const uint64_t now = GetTickCount64();
		uint64_t last = last_picture_.load();
		return now - last >= 1000 && last_picture_.compare_exchange_strong(last, now);
	}
	void obs_frontend_take_screenshot() override
	{
		if (picture_due())
			act("screenshot.take");
	}
	void obs_frontend_take_source_screenshot(obs_source_t *source) override
	{
		const char *name = source ? obs_source_get_name(source) : nullptr;
		if (!name || !picture_due())
			return;
		const std::string copy = name;
		act("screenshot.take", [copy](obs_data_t *p) { obs_data_set_string(p, "source", copy.c_str()); });
	}
	obs_output_t *obs_frontend_get_virtualcam_output() override { return output(Kind::camera); }
	void obs_frontend_start_virtualcam() override { act("virtualcam.start"); }
	void obs_frontend_stop_virtualcam() override { act("virtualcam.stop"); }
	bool obs_frontend_virtualcam_active() override { return snapshot().camera; }
	void obs_frontend_reset_video() override {}
	void obs_frontend_open_source_properties(obs_source_t *) override {}
	void obs_frontend_open_source_filters(obs_source_t *) override {}
	void obs_frontend_open_source_interaction(obs_source_t *) override {}
	void obs_frontend_open_sceneitem_edit_transform(obs_sceneitem_t *) override {}
	char *obs_frontend_get_current_record_output_path() override { return bstrdup(""); } // paths are not handed out
	char *obs_frontend_get_last_recording() override { return bstrdup(""); }
	char *obs_frontend_get_last_screenshot() override { return bstrdup(""); }
	char *obs_frontend_get_last_replay() override { return bstrdup(""); }
	void obs_frontend_add_undo_redo_action(const char *, const undo_redo_cb, const undo_redo_cb, const char *, const char *,
					       bool) override
	{
	}
	obs_canvas_t *obs_frontend_add_canvas(const char *, obs_video_info *, int) override { return nullptr; }
	bool obs_frontend_remove_canvas(obs_canvas_t *) override { return false; }
	void obs_frontend_get_canvases(obs_frontend_canvas_list *) override {}
	void obs_frontend_copy_sceneitem(obs_sceneitem_t *) override {}
	bool obs_frontend_can_paste_sceneitem(bool) override { return false; }
	void obs_frontend_paste_sceneitem(obs_scene_t *, bool) override {}

public:
	std::vector<std::string> tool_names() const
	{
		std::lock_guard<std::mutex> lock(mutex_);
		std::vector<std::string> out;
		for (const auto &t : tools_)
			out.push_back(t.name);
		return out;
	}
	bool run_tool(size_t index) // main thread, as a menu click
	{
		Tool tool;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			if (index >= tools_.size())
				return false;
			tool = tools_[index];
		}
		tool.callback(tool.data);
		return true;
	}

private:
	struct Tool {
		std::string name;
		obs_frontend_cb callback = nullptr;
		void *data = nullptr;
	};
	enum class Kind { stream, record, replay, camera };

	static obs_output_t *output(Kind kind)
	{
		struct Search {
			Kind kind;
			obs_output_t *found = nullptr;
		} search{kind};
		obs_enum_outputs(
			[](void *p, obs_output_t *o) {
				auto &s = *static_cast<Search *>(p);
				const char *id = obs_output_get_id(o), *name = obs_output_get_name(o);
				const bool session = name && std::strncmp(name, "ms_", 3) == 0;
				const bool replay = id && std::strcmp(id, "replay_buffer") == 0;
				const bool match = s.kind == Kind::camera   ? id && std::strcmp(id, "onframe_virtualcam") == 0
						   : !session               ? false
						   : s.kind == Kind::replay ? replay
						   : s.kind == Kind::stream ? obs_output_get_service(o) != nullptr
									    : !replay && !obs_output_get_service(o);
				if (match && obs_output_active(o))
					s.found = obs_output_get_ref(o);
				return !s.found;
			},
			&search);
		return search.found;
	}

	static std::string name_of(const std::vector<std::pair<std::string, std::string>> &list, const std::string &id)
	{
		for (const auto &e : list)
			if (e.first == id)
				return e.second;
		return "";
	}
	static std::string id_of(const std::vector<std::pair<std::string, std::string>> &list, const char *name)
	{
		for (const auto &e : list)
			if (name && e.second == name)
				return e.first;
		return "";
	}
	bool read(Configs &out) const
	{
		OBSDataAutoRelease none = obs_data_create(), all;
		protocol::Error err;
		if (!host_.call("config.list", none, all, err))
			return false;
		Configs c;
		c.profile = obs_data_get_string(all, "activeProfileId");
		OBSDataAutoRelease items = obs_data_get_obj(all, "items");
		for (const char *kind : {"profile", "sceneCollection"}) {
			const bool profiles = std::strcmp(kind, "profile") == 0;
			OBSDataArrayAutoRelease arr = items ? obs_data_get_array(items, kind) : nullptr;
			for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
				OBSDataAutoRelease d = obs_data_array_item(arr, i);
				const std::string id = obs_data_get_string(d, "id");
				(profiles ? c.profiles : c.collections).emplace_back(id, obs_data_get_string(d, "name"));
				if (profiles && id == c.profile)
					c.collection = obs_data_get_string(d, "sceneCollectionId");
			}
		}
		out = std::move(c);
		return true;
	}
	Configs configs() const
	{
		Configs now;
		if (on_main() && read(now))
			return now;
		std::lock_guard<std::mutex> lock(mutex_);
		return configs_;
	}

	config_t *config() // plugins read settings from it; an empty one is safer than none
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (!config_)
			config_open_string(&config_, "");
		return config_;
	}
	void close_config()
	{
		std::lock_guard<std::mutex> lock(mutex_);
		if (config_)
			config_close(config_);
		config_ = nullptr;
	}
	bool on_main() const { return GetCurrentThreadId() == main_; }

	bool read(State &out) const
	{
		State s;
		OBSDataAutoRelease none = obs_data_create();
		OBSDataAutoRelease scenes, outputs, transition;
		protocol::Error err;
		if (!host_.call("scene.list", none, scenes, err))
			return false;
		{
			s.current = obs_data_get_string(scenes, "currentSceneId");
			OBSDataAutoRelease studio = obs_data_get_obj(scenes, "studio");
			s.studio = studio && obs_data_get_bool(studio, "enabled");
			s.preview = studio ? obs_data_get_string(studio, "previewSceneId") : "";
			OBSDataArrayAutoRelease arr = obs_data_get_array(scenes, "scenes");
			for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
				OBSDataAutoRelease d = obs_data_array_item(arr, i);
				s.scenes.emplace_back(obs_data_get_string(d, "id"), obs_data_get_string(d, "name"));
			}
		}
		const auto busy = [](obs_data_t *o) {
			const std::string st = o ? obs_data_get_string(o, "state") : "";
			return st == "Starting" || st == "Connecting" || st == "Streaming" || st == "Reconnecting" || st == "Stopping";
		};
		if (host_.call("output.list", none, outputs, err)) {
			OBSDataArrayAutoRelease arr = obs_data_get_array(outputs, "outputs");
			for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
				OBSDataAutoRelease d = obs_data_array_item(arr, i);
				s.streaming = s.streaming || busy(d);
			}
			OBSDataAutoRelease rec = obs_data_get_obj(outputs, "recording");
			OBSDataAutoRelease replay = obs_data_get_obj(outputs, "replay");
			s.recording = busy(rec);
			s.paused = rec && obs_data_get_bool(rec, "paused");
			s.replay = busy(replay);
		}
		s.duration = host_.transition_ms();
		OBSDataAutoRelease camera;
		if (host_.call("virtualcam.get", none, camera, err))
			s.camera = obs_data_get_bool(camera, "active");
		if (host_.call("transition.list", none, transition, err)) {
			s.transition = obs_data_get_string(transition, "type");
			// The types and the further instances of them, by the names shown.
			for (const char *key : {"types", "instances"}) {
				OBSDataArrayAutoRelease arr = obs_data_get_array(transition, key);
				for (size_t i = 0; arr && i < obs_data_array_count(arr); ++i) {
					OBSDataAutoRelease d = obs_data_array_item(arr, i);
					if (std::strcmp(key, "types") != 0 || obs_data_get_bool(d, "available"))
						s.transitions.emplace_back(obs_data_get_string(d, "id"), obs_data_get_string(d, "name"));
				}
			}
		}
		out = std::move(s);
		return true;
	}

	// The main thread reads the real state; other threads get the one of the last change.
	State current_state() const
	{
		State now;
		return on_main() && read(now) ? now : snapshot_copy();
	}
	State snapshot() const { return current_state(); }
	State snapshot_copy() const
	{
		std::lock_guard<std::mutex> lock(mutex_);
		return state_;
	}
	obs_source_t *scene_ref(const std::string &id) const
	{
		if (id.empty())
			return nullptr;
		if (on_main())
			return host_.source_ref(id);
		const State s = snapshot_copy();
		for (const auto &scene : s.scenes)
			if (scene.first == id)
				return obs_get_source_by_name(scene.second.c_str());
		return nullptr;
	}

	void run(std::function<void()> f)
	{
		{
			std::lock_guard<std::mutex> lock(mutex_);
			if (later_.size() >= 256)
				return; // a script calling in a loop
			later_.push_back(std::move(f));
		}
		host_.wake();
	}
	// Always later, so a call made while the program is handling an event never re-enters it.
	void act(const char *cmd, std::function<void(obs_data_t *)> fill = {})
	{
		run([this, cmd, fill] {
			if (!ready_)
				return;
			OBSDataAutoRelease p = obs_data_create(), result;
			if (fill)
				fill(p);
			protocol::Error err;
			host_.call(cmd, p, result, err);
		});
	}
	void select(obs_source_t *scene, const char *cmd)
	{
		const char *name = scene ? obs_source_get_name(scene) : nullptr;
		if (!name)
			return;
		for (const auto &s : current_state().scenes)
			if (s.second == name) {
				const std::string id = s.first;
				act(cmd, [id](obs_data_t *p) { obs_data_set_string(p, "sceneId", id.c_str()); });
				return;
			}
	}
	void fire(obs_frontend_event event)
	{
		std::vector<std::pair<obs_frontend_event_cb, void *>> list;
		{
			std::lock_guard<std::mutex> lock(mutex_);
			list = listeners_;
		}
		for (const auto &l : list) {
			{
				std::lock_guard<std::mutex> lock(mutex_);
				if (std::find(listeners_.begin(), listeners_.end(), l) == listeners_.end())
					continue; // removed by an earlier one
			}
			l.first(event, l.second);
		}
	}

	Host host_;
	DWORD main_;
	config_t *config_ = nullptr;
	mutable std::mutex mutex_; // state_, listeners_, later_
	State state_;
	Configs configs_;
	std::vector<Tool> tools_;
	std::vector<std::pair<obs_frontend_event_cb, void *>> listeners_;
	std::vector<std::function<void()>> later_;
	std::atomic<bool> ready_{false}, dirty_{false}, saved_{false}, config_dirty_{false};
	std::atomic<uint64_t> last_picture_{0};
};

FrontendApi::FrontendApi(Host host) : callbacks_(new Callbacks(std::move(host)))
{
	obs_frontend_set_callbacks_internal(callbacks_);
}

FrontendApi::~FrontendApi()
{
	obs_frontend_set_callbacks_internal(nullptr); // deletes the callbacks
}

void FrontendApi::loaded()
{
	callbacks_->loaded();
}

void FrontendApi::closing()
{
	callbacks_->closing();
}

void FrontendApi::on_app_event(const char *event)
{
	static const char *const kWatched[] = {"scene.changed", "transition.changed", "output.stateChanged",
					       "replay.stateChanged", "recording.stateChanged", "virtualcam.stateChanged"};
	if (std::strcmp(event, "config.changed") == 0) {
		callbacks_->config_changed();
		return;
	}
	if (std::strcmp(event, "replay.saved") == 0) {
		callbacks_->replay_saved();
		return;
	}
	for (const char *w : kWatched)
		if (std::strcmp(event, w) == 0) {
			callbacks_->changed();
			return;
		}
}

std::vector<std::string> FrontendApi::tool_names() const
{
	return callbacks_->tool_names();
}

bool FrontendApi::run_tool(size_t index)
{
	return callbacks_->run_tool(index);
}

void FrontendApi::process()
{
	callbacks_->process();
}
