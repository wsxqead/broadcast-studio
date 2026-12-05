#pragma once

// Application-level engine controller (main thread only).
// Owns the bs_core engine objects, creates the default test content, executes
// protocol commands and turns real engine state changes into UI events.
// It contains no UI layout or styling: the UI decides how to show things.

#include "audio_mixer.hpp"
#include "encoder_manager.hpp"
#include "event_queue.hpp"
#include "multistream_controller.hpp"
#include "obs_runtime.hpp"
#include "protocol.hpp"
#include "scene_catalog.hpp"

#include <functional>
#include <map>
#include <string>
#include <vector>

struct EngineConfig {
	std::string assets_dir;
	std::string recordings_dir;
	std::string module_config_dir = "../../config/desktop";
	bool browser = true; // load obs-browser if the runtime has it
	bool qt_app = false; // a QApplication exists (reported to the UI)
	std::string product_name;
	std::string product_version;
	std::string locale = "en-US"; // plugin texts (property labels, type names); from the UI language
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
	std::string recording_pattern = "rec-%Y%m%d-%H%M%S"; // strftime, ".mp4" added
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

	// Engine events from libobs threads (via the event queue).
	void on_engine_event(const EngineEvent &event);
	void tick_100ms(); // watchdog, animation, state diff
	void tick_levels(); // audio.level (~20 Hz)
	void tick_1s();     // engine.stats, output.stats
	// Canvas-coordinate input from the preview; true when it went to the
	// browser source. The preview.pointer event is the host's (desktop_app).
	bool forward_pointer(const char *kind, int x, int y, int button);

	// Shutdown support
	std::vector<std::string> active_outputs() const;
	bool recording_active() const;
	void stop_everything();
	bool everything_settled() const;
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
	bool handle_scene_command(const protocol::Request &request, OBSDataAutoRelease &result, protocol::Error &error);
	void emit_state_changes();
	void emit_scene_changed();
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
	EncoderManager encoders_;
	MultistreamController streams_{queue_, encoders_};
	MultistreamController recording_{queue_, encoders_}; // one session "REC", kept out of start_all/stop_all
	SceneCatalog scenes_;
	AudioMixer mixer_;
	VideoSettings video_;
	std::string collection_id_;
	std::map<std::string, std::string> output_blocked_;
	std::string recording_pattern_ = "rec-%Y%m%d-%H%M%S";
	bool has_browser_ = false;

	bool ready_ = false;
	bool released_ = false;
	std::string start_error_;
	uint64_t ticks_ = 0;
	std::string last_clock_;
	const void *last_clock_source_ = nullptr; // identity only (a new clock source gets the text at once)
	struct Seen {
		uint64_t generation = 0;
		SessionState state = SessionState::Idle;
	};
	std::map<std::string, Seen> seen_;
};
