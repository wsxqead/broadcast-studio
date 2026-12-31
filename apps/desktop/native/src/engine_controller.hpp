#pragma once

#include "ffmpeg_custom.hpp"
#include "projector.hpp"

// Application-level engine controller (main thread only).
// Owns the bs_core engine objects, creates the default test content, executes
// protocol commands and turns real engine state changes into UI events.
// It contains no UI layout or styling: the UI decides how to show things.

#include "vertical_canvas.hpp"
#include "audio_mixer.hpp"
#include "audio_source.hpp"
#include "encoder_manager.hpp"
#include "event_queue.hpp"
#include "global_audio.hpp"
#include "multistream_controller.hpp"
#include "obs_runtime.hpp"
#include "protocol.hpp"
#include "remux.hpp"
#include "scene_catalog.hpp"
#include "scene_editor.hpp"

#include <functional>
#include <map>
#include <string>
#include <vector>

struct EngineConfig {
	uint32_t audio_sample_rate = 48000;
	int audio_speakers = 2; // speaker_layout
	bool audio_low_latency = false;
	bool audio_no_ducking = false; // tell Windows not to lower our volume for calls
	std::string assets_dir;
	std::string recordings_dir;
	std::string instance; // WP2: name of a named instance, put in front of its recording file names
	std::string module_config_dir = "../../config/desktop";
	bool browser = true; // load obs-browser if the runtime has it
	bool qt_app = false; // a QApplication exists (reported to the UI)
	std::string product_name;
	std::string product_version;
	std::string locale = "en-US"; // plugin texts (property labels, type names); from the UI language
};

// Global audio of the active audio preset (Phase 5.4). Device "disabled" =
// no source (nothing opened); "default" follows the Windows default device.
struct AudioSpec {
	std::string preset_id; // another preset = the global channels start from its saved state
	std::map<std::string, std::string> devices; // by GlobalAudio slot; absent = disabled
	std::string monitoring_device = "default";
	std::map<std::string, OBSData> states; // {volumeDb, muted, audio, filters} saved from the last run
};

// What the active profile asks the engine to run (Phase 5.1). Built by
// ConfigService from the settings files; the engine knows nothing about files,
// presets or keys storage.
struct ContentSpec {
	VideoSettings video;           // canvas (base = output)
	OBSData scene_collection;      // sources + scenes (docs/26), may contain "asset:" paths
	std::string scene_collection_id; // settings id of that collection (where edits are saved)
	std::vector<Destination> outputs; // kind rtmp; key filled from the Credential Manager (may be empty)
	std::map<std::string, std::string> output_blocked; // id -> reason it cannot start (e.g. no key)
	Destination recording;         // kind record (id "REC")
	std::string recording_pattern = "rec-%Y%m%d-%H%M%S"; // strftime, the format's extension added
	AudioSpec audio;
};

class EngineController {
public:
	using EmitFn = std::function<void(const char *event, obs_data_t *data)>;

	EngineController(EventQueue &queue, EmitFn emit) : queue_(queue), emit_(std::move(emit)) {}
	~EngineController();

	// libobs init + the profile content. Blocks the main thread ~1 s.
	bool start(const EngineConfig &config, const ContentSpec &content);

	// Phase 5.1 reconfiguration. All require the affected outputs to be settled
	// (idle or failed); they fail with a reason otherwise and change nothing.
	bool apply(const ContentSpec &content, std::string &error); // everything idle: video, scenes, outputs
	bool set_output(const Destination &d, const std::string &blocked_reason, std::string &error); // add or replace one
	bool remove_output(const std::string &id, std::string &error);
	bool set_recording(const Destination &d, const std::string &pattern, std::string &error);
	// Phase 5.4: global audio devices + monitoring device (allowed while on air).
	void set_audio(const AudioSpec &audio);
	// What the projectors show now; a scene or input by id (borrowed, may be null).
	projector::State projector_state() const;
	obs_source_t *projector_source(const std::string &id) const { return scenes_.source(id); }
	// A mixer channel's source ("global:mic" or an input), borrowed; may be null.
	obs_source_t *mixer_source(const std::string &id) const { return audio_target(id); }
	// Push-to-talk / push-to-mute: what each bound channel's mute should be now.
	// A channel that drops out of the map gets its earlier mute state back.
	void set_push_mutes(const std::map<std::string, bool> &wanted);
	void set_true_peak(bool on) { mixer_.set_true_peak(on); }
	// {desktop: state|null, mic: state|null} of the global channels (for the audio preset).
	obs_data_t *global_audio_state() const;
	// Recording folder (UTF-8). Empty = the default folder (--recordings / run folder).
	void set_recording_folder(const std::string &folder)
	{
		recording_folder_ = folder;
		Remuxer::remove_leftovers(recording_folder());
	}
	// A prefix for the file name itself: the pattern may start with sub-folders.
	static std::string prefixed(const std::string &pattern, const std::string &prefix)
	{
		const size_t slash = pattern.rfind('/');
		const size_t at = slash == std::string::npos ? 0 : slash + 1;
		return pattern.substr(0, at) + prefix + pattern.substr(at);
	}
	// File name pattern of recordings. All files (first, split, replay) are named by the libobs formatter.
	// A named instance marks its files, so two instances writing into one folder cannot pick the same name.
	std::string instance_pattern() const
	{
		return config_.instance.empty() ? recording_pattern_ : prefixed(recording_pattern_, config_.instance + "-");
	}
	// libobs overwrites an existing replay file: the name always carries the time of day.
	std::string replay_pattern() const
	{
		const std::string p = instance_pattern();
		const bool timed = p.find("%H") != std::string::npos && p.find("%M") != std::string::npos &&
				   p.find("%S") != std::string::npos;
		return timed ? p : p + "-%H%M%S";
	}
public:
	// What happens around streaming and recording without a further click.
	struct Automation {
		bool auto_record = false, auto_replay = false; // start with the first stream
		int stream_minutes = 0, record_minutes = 0;    // stop after this long (0 = never)
	};
	void set_automation(const Automation &a) { automation_ = a; }

	// Custom FFmpeg output (REC-11): one at a time, beside the stream and the recording.
	bool start_custom(const ffmpeg_custom::Settings &s, const ffmpeg_custom::Resolved &r, std::string &error);
	void stop_custom() { custom_.stop(); }
	ffmpeg_custom::Status custom_status() const { return custom_.status(); }

private:
	Automation automation_;
	bool streams_were_active_ = false;
	bool auto_recording_ = false; // started by us: stopped with the last stream
	std::chrono::steady_clock::time_point streams_since_{}, recording_since_{};
	void run_automation(); // once a second

public:
	bool remux_file(const std::wstring &path, protocol::Error &err); // to MP4 beside it, in the background
	std::string recording_folder() const { return recording_folder_.empty() ? config_.recordings_dir : recording_folder_; }
	// Folder check for the UI and before a recording: {folder, exists, writable, freeBytes, totalBytes}.
	static obs_data_t *check_folder(const std::string &folder); // caller releases
	bool output_settled(const std::string &id) const { return streams_.has(id) ? streams_.settled(id) : true; }
	// The loaded scene collection read back from libobs ({sources, scenes,
	// currentSceneId}, "asset:" paths restored), and the settings id it came from.
	obs_data_t *collection_json() const;
	const std::string &collection_id() const { return collection_id_; }
	// Commands that change the scene collection (saved by ConfigService).
	static bool mutates_collection(const std::string &cmd);
	bool ready() const { return ready_; }
	const std::string &start_error() const { return start_error_; }

	// Executes one request. Fills `result` on success, `error` otherwise.
	bool handle(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	// Runs during start(), after OBS's own modules and before the content is built (approved plugins).
	void set_module_loader(std::function<void()> load) { load_more_ = std::move(load); }
	// For the frontend API adapter: a scene (by id) or the transition, with a reference; null when there is none.
	obs_source_t *scene_source_ref(const std::string &id) const
	{
		return scenes_.has_scene(id) ? obs_source_get_ref(scenes_.source(id)) : nullptr;
	}
	// Whether starting output `id` ("" = start all) would stream to `server` (linked platform channel).
	bool starts_server(const std::string &server, const std::string &id)
	{
		for (const auto &each : streams_.ids()) {
			const OutputSession *s = streams_.session(each);
			if (s && (id.empty() ? s->destination().enabled : each == id) && s->destination().server == server)
				return true;
		}
		return false;
	}
	int transition_ms() const { return static_cast<int>(scenes_.transition_duration()); }
	obs_source_t *transition_ref() const { return obs_source_get_ref(scenes_.transition_source()); }

	// Engine events from libobs threads (via the event queue).
	void on_engine_event(const EngineEvent &event);
	void tick_100ms(); // watchdog, animation, state diff
	void tick_levels(); // audio.level (~20 Hz)
	void tick_1s();     // engine.stats, output.stats
	// Canvas-coordinate input from the preview; true when it went to the
	// browser source. The preview.pointer event is the host's (desktop_app).
	bool forward_pointer(const char *kind, int x, int y, int button);
	// Preview scene editor (Phase 5.3): pointer/keys/overlay from the host.
	SceneEditor &editor() { return editor_; }
	// Studio mode (Phase 6.1): called on the main thread whenever studio mode or the Preview
	// scene changes (the host shows the two-half preview window; source is borrowed, null = off).
	using StudioViewFn = std::function<void(bool enabled, obs_source_t *preview_scene, bool solo, int inset, bool vertical)>;
	void set_studio_view(StudioViewFn fn) { view_fn_ = std::move(fn); }
	// The preview shows one source alone (its filters are open): the editor takes no input then.
	bool filter_preview_active() const { return !filter_preview_.empty(); }

	// Shutdown support
	std::vector<std::string> active_outputs() const;
	bool recording_active() const;
	bool recording_only() const; // without the custom output // recording or replay buffer
	void stop_everything();
	bool everything_settled() const;
	bool remuxing() { return remux_.busy(); }
	void cancel_remux() { remux_.cancel(); } // the sources stay; only the unfinished copy is removed
	obs_data_t *shutdown_progress() const; // caller releases
	void release(); // engine objects; obs_shutdown happens in shutdown_runtime()
	long shutdown_runtime();

	std::string video_encoder_label() const;

private:
	bool build_content(obs_data_t *collection);
	void clear_content();
	std::string resolve_path(const std::string &value) const;
	std::string unresolve_path(const std::string &value) const;
	void sync_mixer(); // mixer channels follow the catalog's audio inputs
	bool handle_media_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	bool handle_scene_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	bool handle_audio_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	bool handle_filter_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	obs_data_t *transition_json() const; // {type, durationMs, min/max, types}
	obs_data_t *studio_json() const;     // {enabled, previewSceneId, programSceneId, swap, live, shared}
	bool handle_studio_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	void sync_studio_view();
	void set_filter_preview(const std::string &source_id, int inset); // "" stops
	bool start_recording(OBSDataAutoRelease &result, protocol::Error &error);
	// WP2: the folder checks shared by the recording and the replay buffer.
	bool prepare_folder(long long &free_bytes, protocol::Error &error);
	bool handle_recording_control(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	void add_recording_sessions(const Destination &d);
	void on_recording_finished();
	bool handle_recording_files(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error); // Phase 16
	obs_source_t *audio_target(const std::string &id) const; // global channel or catalog source (borrowed)
	obs_data_t *channel_json(const AudioChannelInfo &c) const;
	obs_data_t *devices_json() const;
	void refresh_devices(bool emit_changes);
	void emit_audio_list(); // audio.devicesChanged: channels + devices
	void emit_state_changes();
	void emit_scene_changed();
	std::vector<int64_t> item_ids(obs_data_t *params) const;
	void record_content(const std::string &scene, const char *label, obs_data_t *before);
	void record_input(const std::string &source, const char *label, obs_data_t *before);
	// One mixer channel's volume, mute and advanced settings, for undo.
	obs_data_t *audio_state(const std::string &id) const; // caller releases; null: no such channel
	bool apply_audio_state(const std::string &id, obs_data_t *state);
	void record_audio(const std::string &id, const char *label, obs_data_t *before);
	void record_layout(const std::string &scene, const char *label, obs_data_t *before); // undo step
	void emit_source_changed(const std::string &scene_id, int64_t item_id);
	void emit_audio_changed(const std::string &id);
	void emit_output_list();

	obs_data_t *engine_state() const;
	obs_data_t *video_info() const;
	obs_data_t *scenes_json() const;
	obs_data_t *sources_json(const std::string &scene_id) const;
	obs_data_t *audio_json() const;
	obs_data_t *outputs_json(bool advance_rate);
	obs_data_t *output_json(OutputSession &s, bool advance_rate);
	OutputSession *find_output(const std::string &id);

	EventQueue &queue_;
	EmitFn emit_;
	EngineConfig config_;

	// Destruction order matters (reverse of declaration): libobs runtime last.
	ObsRuntime runtime_;
	VerticalCanvases canvases_; // before the encoders that are bound to them
	EncoderManager encoders_;
	MultistreamController streams_{queue_, encoders_};
	MultistreamController recording_{queue_, encoders_}; // one session "REC", kept out of start_all/stop_all
	ffmpeg_custom::Runner custom_;
	MultistreamController replay_{queue_, encoders_};    // one session "REPLAY" (same encoders as the recording)
	Remuxer remux_{queue_};
	bool rec_was_active_ = false;
	uint64_t replay_seen_saved_ = 0;
	SceneCatalog scenes_;
	GlobalAudio global_; // after the catalog: released before it (reverse order)
	AudioMixer mixer_;
	SceneEditor editor_{scenes_, [this](const char *event, obs_data_t *data) { emit_(event, data); }};
	VideoSettings video_;
	bool color_blocked(const Destination &d) const;
	std::string collection_id_;
	std::map<std::string, std::string> output_blocked_;
	std::string recording_pattern_ = "rec-%Y%m%d-%H%M%S";
	std::string recording_folder_;
	AudioSpec audio_spec_;
	// A channel with a push key is muted when the user muted it or the key says so.
	struct Push {
		bool user = false, key = false;
	};
	std::map<std::string, Push> push_;
	std::vector<audio_source::Device> inputs_, outputs_, monitors_; // device lists (refreshed every 3 s)
	uint64_t device_ticks_ = 0;
	std::function<void()> load_more_;
	bool has_browser_ = false;
	std::string browser_block_error_; // empty: background requests of the browser component are turned off
	StudioViewFn view_fn_;
	std::string filter_preview_; // source shown alone for its filters
	OBSSource filter_preview_source_;
	int filter_preview_inset_ = 0;
	bool tbar_used_ = false;

	bool ready_ = false;
	bool released_ = false;
	std::string start_error_;
	uint64_t ticks_ = 0;
	bool last_transitioning_ = false;
	std::string last_clock_;
	const void *last_clock_source_ = nullptr; // identity only (a new clock source gets the text at once)
	struct Seen {
		uint64_t generation = 0;
		SessionState state = SessionState::Idle;
		bool paused = false;
	};
	std::map<std::string, Seen> seen_;
};
